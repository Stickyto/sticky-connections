const { randomBytes, createHash } = require('node:crypto')
const { assert, isUuid } = require('@stickyto/openbox-node-utils')
const getOAuthConfig = require('./getOAuthConfig')
const oauthStore = require('./oauthStore')
const { seal, open } = require('./oauthTokens')

const AUTHORIZE_URL = 'https://login.xero.com/identity/connect/authorize'
const TOKEN_URL = 'https://identity.xero.com/connect/token'
const CONNECTIONS_URL = 'https://api.xero.com/connections'
const SCOPES = 'offline_access accounting.invoices.read accounting.payments accounting.settings.read'
const hash = value => createHash('sha256').update(value).digest('hex')
const random = () => randomBytes(32).toString('base64url')
const cookieName = state => `sticky_xero_${hash(state).slice(0, 16)}`

async function request (url, options = {}) {
  try {
    const response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000) })
    const data = response.status === 204 ? {} : await response.json()
    if (!response.ok) {
      const error = new Error(response.status === 401 || data.error === 'invalid_grant'
        ? 'Xero access has expired or been revoked. Connect to Xero again.'
        : `Xero request failed (${response.status}). Please try again.`)
      error.status = response.status
      throw error
    }
    return data
  } catch (error) {
    if (error.status) throw error
    throw new Error('Could not contact Xero. Please try again.')
  }
}

async function exchange (config, parameters) {
  return request(TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json'
    },
    body: new URLSearchParams(parameters).toString()
  })
}

function validateTokens (tokens) {
  assert(typeof tokens.access_token === 'string' && tokens.access_token, 'Xero did not return an access token.')
  assert(typeof tokens.refresh_token === 'string' && tokens.refresh_token, 'Xero did not return a refresh token.')
  assert(Number.isFinite(Number(tokens.expires_in)) && Number(tokens.expires_in) > 0, 'Xero returned an invalid token expiry.')
}

async function accessToken (store, subjectId, config) {
  return store.withGrantLock(subjectId, async () => {
    const grant = await store.getGrant(subjectId)
    assert(grant?.tokens, 'Connect to Xero again to restore access.')
    let tokens
    try { tokens = open(grant.tokens, config) } catch { throw new Error('Connect to Xero again to restore access.') }
    if (Number(grant.expires_at) > Date.now() + 60000) return tokens.access_token
    const refreshed = await exchange(config, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token })
    validateTokens(refreshed)
    await store.saveGrant(subjectId, seal(refreshed, config), Date.now() + Number(refreshed.expires_in) * 1000)
    return refreshed.access_token
  })
}

function context (rdic) {
  const config = getOAuthConfig()
  return { config, store: oauthStore(rdic, config) }
}

async function begin ({ rdic, user, body = {} }) {
  const { config, store } = context(rdic)
  assert(isUuid(user?.id), 'An authenticated merchant is required.')
  const { dashboardUrl } = rdic.get('environment')
  const dashboardOrigin = new URL(dashboardUrl).origin
  const returnUrl = new URL(body.returnUrl || '/my/account/connections', body.dashboardUrl || dashboardUrl)
  assert(returnUrl.origin === dashboardOrigin, 'Start Xero setup from the dashboard.')
  await store.ensureConfigured(user.id)
  const state = random()
  await store.createState({
    stateHash: hash(state), userId: user.id, redirectUri: config.redirectUri,
    returnUrl: returnUrl.toString(), verifier: seal(random(), config)
  })
  return { state, startUrl: config.redirectUri.replace(/oauth-callback$/, 'oauth-start') }
}

async function start ({ rdic, body, origin }) {
  const { config, store } = context(rdic)
  assert(typeof body.state === 'string' && /^[\w-]{43}$/.test(body.state), 'Invalid Xero setup link.')
  assert(typeof origin === 'string' && origin, 'Start Xero setup from the dashboard.')
  const browser = random()
  const state = await store.startState(hash(body.state), origin, hash(browser))
  assert(state, 'This Xero setup link has expired or was already used.')
  assert(state.redirect_uri === config.redirectUri, 'The Xero callback configuration has changed. Start again.')
  const url = new URL(AUTHORIZE_URL)
  url.search = new URLSearchParams({
    response_type: 'code', client_id: config.clientId, redirect_uri: state.redirect_uri,
    scope: SCOPES, state: body.state,
    code_challenge: createHash('sha256').update(open(state.verifier, config)).digest('base64url'),
    code_challenge_method: 'S256'
  }).toString()
  const secure = new URL(config.redirectUri).protocol === 'https:' ? '; Secure' : ''
  return {
    redirectUrl: url.toString(),
    cookie: `${cookieName(body.state)}=${browser}; Path=${new URL(config.redirectUri).pathname}; HttpOnly; SameSite=Lax; Max-Age=600${secure}`
  }
}

async function callback ({ rdic, query, cookies = '' }) {
  const { config, store } = context(rdic)
  assert(typeof query.state === 'string' && /^[\w-]{43}$/.test(query.state), 'Invalid Xero authorisation state.')
  const browser = cookies.split(';').map(part => part.trim()).find(part => part.startsWith(`${cookieName(query.state)}=`))?.split('=')[1]
  assert(typeof browser === 'string' && /^[\w-]{43}$/.test(browser), 'Start Xero setup again in this browser.')
  const state = await store.consumeState(hash(query.state), hash(browser))
  assert(state, 'This Xero authorisation has expired or was already used.')
  assert(state.redirect_uri === config.redirectUri, 'The Xero callback configuration has changed. Start again.')
  const url = new URL(state.return_url)
  const result = { redirectUrl: '', cookie: `${cookieName(query.state)}=; Path=${new URL(config.redirectUri).pathname}; HttpOnly; SameSite=Lax; Max-Age=0` }
  try {
    if (query.error) {
      url.searchParams.set('xero', 'cancelled')
    } else {
      assert(typeof query.code === 'string' && query.code, 'Xero did not return an authorisation code.')
      const tokens = await exchange(config, {
        grant_type: 'authorization_code', code: query.code,
        redirect_uri: state.redirect_uri, code_verifier: open(state.verifier, config)
      })
      validateTokens(tokens)
      // These claims come only from Xero's HTTPS token response, never from a caller's JWT.
      const claims = JSON.parse(Buffer.from(tokens.access_token.split('.')[1], 'base64url').toString('utf8'))
      assert(isUuid(claims.xero_userid) && isUuid(claims.authentication_event_id), 'Xero returned an invalid authorisation identity.')
      // Reauthorising supersedes this user's previous grant. Persist the new
      // tokens before another network call can fail and leave older tenants stranded.
      await store.withGrantLock(claims.xero_userid, async () => {
        await store.saveGrant(claims.xero_userid, seal(tokens, config), Date.now() + Number(tokens.expires_in) * 1000, state.user_id)
      }, state.user_id)
      const connections = await request(`${CONNECTIONS_URL}?authEventId=${claims.authentication_event_id}`, {
        headers: { Authorization: `Bearer ${tokens.access_token}`, Accept: 'application/json' }
      })
      const tenants = Array.isArray(connections) ? connections.filter(item =>
        item.tenantType === 'ORGANISATION' && isUuid(item.tenantId) && isUuid(item.id) &&
        item.authEventId === claims.authentication_event_id) : []
      assert(tenants.length, 'Xero did not authorise an organisation. Connect again.')
      const user = await rdic.dlGetUser(state.user_id)
      assert(user.connections.some(item => item.id === 'CONNECTION_XERO'), 'Add the Xero connection to this dashboard first.')
      await store.savePending(user.id, claims.xero_userid, tenants.map(({ id, tenantId, tenantName }) => ({ id, tenantId, tenantName })))
      url.searchParams.set('xero', 'authorised')
    }
  } catch {
    // No provider payloads, codes or tokens in redirects, browser responses or logs.
    url.searchParams.set('xero', 'error')
  }
  result.redirectUrl = url.toString()
  return result
}

async function status ({ rdic, user }) {
  if (!process.env.XERO_OAUTH_CLIENT_ID || !process.env.XERO_OAUTH_CLIENT_SECRET) return { available: false, connected: false, tenants: [] }
  const { store } = context(rdic)
  const connection = await store.getConnection(user.id)
  return {
    available: true,
    connected: user.customData.get('[Connection] Xero authentication (server)') === 'oauth' && Boolean(connection?.tenant_id && connection?.account_id),
    tenantId: connection?.tenant_id, tenantName: connection?.tenant_name,
    accountId: connection?.account_id, accountName: connection?.account_name,
    tenants: connection?.pending_subject_id ? connection.pending_tenants : connection?.tenant_id
      ? [{ id: connection.connection_id, tenantId: connection.tenant_id, tenantName: connection.tenant_name }] : []
  }
}

function selectedTenant (connection, tenantId) {
  assert(connection, 'Connect to Xero first.')
  const tenants = connection.pending_subject_id ? connection.pending_tenants : [{
    id: connection.connection_id, tenantId: connection.tenant_id, tenantName: connection.tenant_name
  }]
  const tenant = tenants.find(item => item.tenantId === tenantId)
  assert(tenant && isUuid(tenant.tenantId), 'Choose an organisation authorised for this merchant.')
  return tenant
}

async function getAccounts (store, connection, tenant, config) {
  const token = await accessToken(store, connection.pending_subject_id || connection.subject_id, config)
  const response = await request('https://api.xero.com/api.xro/2.0/Accounts', {
    headers: { Authorization: `Bearer ${token}`, 'Xero-tenant-id': tenant.tenantId, Accept: 'application/json' }
  })
  return (response.Accounts || []).filter(account =>
    account.Status === 'ACTIVE' && (account.Type === 'BANK' || account.EnablePaymentsToAccount === true))
}

async function accounts ({ rdic, user, body }) {
  const { config, store } = context(rdic)
  const connection = await store.getConnection(user.id)
  const tenant = selectedTenant(connection, body.tenantId)
  return (await getAccounts(store, connection, tenant, config)).map(account => ({ id: account.AccountID, name: account.Name }))
}

async function select ({ rdic, user, body }) {
  const { config, store } = context(rdic)
  const connection = await store.getConnection(user.id)
  const tenant = selectedTenant(connection, body.tenantId)
  const eligible = await getAccounts(store, connection, tenant, config)
  const account = eligible.find(item => item.AccountID === body.accountId)
  assert(account && isUuid(account.AccountID), 'Choose an active payment account from this Xero organisation.')
  await store.select(user.id, connection, tenant, account)
  await store.setMode(user.id, true)
  return { connected: true, tenantName: tenant.tenantName, accountName: account.Name }
}

async function disconnect ({ rdic, user }) {
  if (!process.env.XERO_OAUTH_CLIENT_ID || !process.env.XERO_OAUTH_CLIENT_SECRET) {
    assert(user.customData.get('[Connection] Xero authentication (server)') !== 'oauth', 'Restore the shared Xero app credentials before disconnecting.')
    return { connected: false }
  }
  const { store } = context(rdic)
  await store.setMode(user.id, false)
  await store.disconnect(user.id)
  return { connected: false }
}

async function paymentContext (rdic, user) {
  const { config, store } = context(rdic)
  const connection = await store.getConnection(user.id)
  assert(isUuid(connection?.tenant_id) && isUuid(connection?.account_id) && isUuid(connection?.subject_id), 'Finish connecting this merchant to Xero.')
  return {
    accessToken: await accessToken(store, connection.subject_id, config),
    tenantId: connection.tenant_id, accountId: connection.account_id,
    identity: `${config.clientId}:${connection.tenant_id}:${user.id}`
  }
}

module.exports = { begin, start, callback, status, accounts, select, disconnect, paymentContext }
