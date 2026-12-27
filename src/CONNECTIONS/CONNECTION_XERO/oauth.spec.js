const { createHash } = require('node:crypto')
const oauth = require('./oauth')
const { seal, open } = require('./oauthTokens')
const getOAuthConfig = require('./getOAuthConfig')
const oauthStore = require('./oauthStore')

jest.mock('./oauthStore', () => jest.fn())

const userId = '174d2cf3-9225-4300-8364-c992b040e6dc'
const subject = '274d2cf3-9225-4300-8364-c992b040e6dc'
const tenantId = '374d2cf3-9225-4300-8364-c992b040e6dc'
const eventId = '474d2cf3-9225-4300-8364-c992b040e6dc'
const connectionId = '574d2cf3-9225-4300-8364-c992b040e6dc'
const accountId = '674d2cf3-9225-4300-8364-c992b040e6dc'
const state = 'a'.repeat(43)
const browser = 'b'.repeat(43)
const hash = value => createHash('sha256').update(value).digest('hex')
const cookies = `sticky_xero_${hash(state).slice(0, 16)}=${browser}`
const dashboardReturnUrl = 'https://dashboard.sticky.to/my/account/connections?userPrivateKey=private-test&userPublicKey=public-test&view=payments#xero'
let store, rdic, config, savedState

beforeEach(() => {
  jest.clearAllMocks()
  process.env.XERO_OAUTH_CLIENT_ID = 'shared-client'
  process.env.XERO_OAUTH_CLIENT_SECRET = 'server-only-secret'
  rdic = {
    get: () => ({ apiUrl: 'https://sticky.to', dashboardUrl: 'https://dashboard.sticky.to' }),
    dlGetUser: jest.fn(async () => ({ id: userId, connections: [{ id: 'CONNECTION_XERO', config: ['', '', ''] }] }))
  }
  global.rdic = rdic
  config = getOAuthConfig()
  savedState = { user_id: userId, redirect_uri: config.redirectUri, return_url: 'https://dashboard.sticky.to/my/account/connections', verifier: seal('code-verifier', config) }
  store = {
    ensureConfigured: jest.fn(), createState: jest.fn(), startState: jest.fn(async () => savedState),
    consumeState: jest.fn(async () => savedState), getConnection: jest.fn(),
    savePending: jest.fn(), saveGrant: jest.fn(), getGrant: jest.fn(),
    withGrantLock: jest.fn(async (id, logic) => logic()), select: jest.fn(), setMode: jest.fn(), disconnect: jest.fn()
  }
  oauthStore.mockReturnValue(store)
  global.fetch = jest.fn()
})

afterAll(() => {
  delete process.env.XERO_OAUTH_CLIENT_ID
  delete process.env.XERO_OAUTH_CLIENT_SECRET
})

function respond (data, status = 200) {
  fetch.mockResolvedValueOnce({ ok: status < 400, status, json: async () => data })
}

it('derives runtime callback URLs and keeps secrets out of setup responses', async () => {
  const result = await oauth.begin({ rdic, user: { id: userId } })
  expect(result.startUrl).toBe('https://sticky.to/v2/connectionhook/---/CONNECTION_XERO/oauth-start')
  expect(store.createState.mock.calls[0][0].stateHash).toBe(hash(result.state))
  expect(JSON.stringify(result)).not.toContain('server-only-secret')
  rdic.get = () => ({ apiUrl: 'https://test.eu.ngrok.io', dashboardUrl: 'https://dashboard-test.eu.ngrok.io' })
  expect((await oauth.begin({ rdic, user: { id: userId } })).startUrl).toContain('https://test.eu.ngrok.io/')
})

it('binds the dashboard POST to a browser cookie and requests granular scopes with PKCE', async () => {
  const result = await oauth.start({ rdic, body: { state }, origin: 'https://dashboard.sticky.to' })
  expect(store.startState).toHaveBeenCalledWith(hash(state), 'https://dashboard.sticky.to', expect.any(String))
  const url = new URL(result.redirectUrl)
  expect(url.searchParams.get('scope')).toContain('accounting.payments')
  expect(url.searchParams.get('scope')).not.toContain('accounting.transactions')
  expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  expect(result.cookie).toContain('HttpOnly; SameSite=Lax; Max-Age=600; Secure')
})

it('requires the configured dashboard origin with the ngrok API too', async () => {
  const environment = { apiUrl: 'https://test.eu.ngrok.io', dashboardUrl: 'https://dashboard-test.eu.ngrok.io' }
  rdic.get = key => key === 'NODE_ENV' ? 'ngrok' : environment
  const returnUrl = `${environment.dashboardUrl}/my/account/connections?userPrivateKey=private-test`
  await oauth.begin({ rdic, user: { id: userId }, body: { returnUrl } })
  expect(store.createState).toHaveBeenCalledWith(expect.objectContaining({ returnUrl }))
  await expect(oauth.begin({ rdic, user: { id: userId }, body: { returnUrl: 'http://localhost:3003/my/account/connections' } })).rejects.toThrow('from the dashboard')
})

it('rejects the local dashboard in production before changing connection state', async () => {
  await expect(oauth.begin({ rdic, user: { id: userId }, body: { dashboardUrl: 'http://localhost:3003' } })).rejects.toThrow('from the dashboard')
  expect(store.ensureConfigured).not.toHaveBeenCalled()
  expect(store.createState).not.toHaveBeenCalled()
})

it('saves the full frontend return URL and validates its origin', async () => {
  const result = await oauth.begin({ rdic, user: { id: userId }, body: { returnUrl: dashboardReturnUrl } })
  expect(store.createState).toHaveBeenCalledWith(expect.objectContaining({ returnUrl: dashboardReturnUrl }))
  expect(JSON.stringify(result)).not.toContain('private-test')
  await expect(oauth.begin({ rdic, user: { id: userId }, body: { returnUrl: 'https://unrelated.example/my/account/connections' } })).rejects.toThrow('from the dashboard')
})

it.each(['cancelled', 'error'])('preserves frontend credentials and hash when authorisation ends with %s', async outcome => {
  savedState.return_url = dashboardReturnUrl
  const query = outcome === 'cancelled' ? { state, error: 'access_denied' } : { state }
  const result = await oauth.callback({ rdic, query, cookies })
  const expected = new URL(dashboardReturnUrl)
  expected.searchParams.set('xero', outcome)
  expect(result.redirectUrl).toBe(expected.toString())
})

it('rejects callbacks without the initiating browser or with replayed state before exchanging codes', async () => {
  await expect(oauth.callback({ rdic, query: { state, code: 'code' } })).rejects.toThrow('this browser')
  expect(store.consumeState).not.toHaveBeenCalled()
  store.consumeState.mockResolvedValue(undefined)
  await expect(oauth.callback({ rdic, query: { state, code: 'code' }, cookies })).rejects.toThrow('already used')
  expect(fetch).not.toHaveBeenCalled()
})

it('handles declined consent without changing any merchant connection', async () => {
  const result = await oauth.callback({ rdic, query: { state, error: 'access_denied' }, cookies })
  expect(result.redirectUrl).toContain('xero=cancelled')
  expect(fetch).not.toHaveBeenCalled()
  expect(store.savePending).not.toHaveBeenCalled()
})

it('stores encrypted tokens and only offers organisations authorised in this flow', async () => {
  savedState.return_url = dashboardReturnUrl
  const token = `header.${Buffer.from(JSON.stringify({ xero_userid: subject, authentication_event_id: eventId })).toString('base64url')}.signature`
  respond({ access_token: token, refresh_token: 'refresh-secret', expires_in: 1800 })
  respond([
    { id: connectionId, tenantId, tenantName: 'Demo', tenantType: 'ORGANISATION', authEventId: eventId },
    { id: connectionId, tenantId: subject, tenantName: 'Other client', tenantType: 'ORGANISATION', authEventId: subject }
  ])
  const result = await oauth.callback({ rdic, query: { state, code: 'code' }, cookies })
  const expected = new URL(dashboardReturnUrl)
  expected.searchParams.set('xero', 'authorised')
  expect(result.redirectUrl).toBe(expected.toString())
  expect(store.savePending).toHaveBeenCalledWith(userId, subject, [{ id: connectionId, tenantId, tenantName: 'Demo' }])
  const encrypted = store.saveGrant.mock.calls[0][1]
  expect(encrypted).not.toContain('refresh-secret')
  expect(open(encrypted, config).refresh_token).toBe('refresh-secret')
  expect(JSON.stringify(result)).not.toContain(token)
  expect(store.setMode).not.toHaveBeenCalled()
})

it('refreshes and persists rotated tokens under a cross-worker grant lock', async () => {
  store.getConnection.mockResolvedValue({ tenant_id: tenantId, subject_id: subject, account_id: accountId })
  store.getGrant.mockResolvedValue({ tokens: seal({ access_token: 'old', refresh_token: 'old-refresh' }, config), expires_at: 0 })
  respond({ access_token: 'new', refresh_token: 'new-refresh', expires_in: 1800 })
  expect(await oauth.paymentContext(rdic, { id: userId })).toMatchObject({ accessToken: 'new', tenantId, accountId })
  expect(store.withGrantLock).toHaveBeenCalledWith(subject, expect.any(Function))
  expect(open(store.saveGrant.mock.calls[0][1], config).refresh_token).toBe('new-refresh')
})

it('rejects a tenant not authorised for this merchant before making an API call', async () => {
  store.getConnection.mockResolvedValue({ pending_subject_id: subject, pending_tenants: [{ tenantId }] })
  await expect(oauth.select({ rdic, user: { id: userId }, body: { tenantId: subject, accountId } })).rejects.toThrow('authorised for this merchant')
  expect(fetch).not.toHaveBeenCalled()
  expect(store.setMode).not.toHaveBeenCalled()
})

it('confirms the payment account against Xero before explicitly enabling OAuth', async () => {
  store.getConnection.mockResolvedValue({ pending_subject_id: subject, pending_tenants: [{ tenantId }], version: 1 })
  store.getGrant.mockResolvedValue({ tokens: seal({ access_token: 'token', refresh_token: 'refresh' }, config), expires_at: Date.now() + 1800000 })
  respond({ Accounts: [{ AccountID: accountId, Name: 'Clearing', Type: 'CURRENT', Status: 'ACTIVE', EnablePaymentsToAccount: true }] })
  await oauth.select({ rdic, user: { id: userId }, body: { tenantId, accountId } })
  expect(fetch.mock.calls[0][1].headers['Xero-tenant-id']).toBe(tenantId)
  expect(store.setMode).toHaveBeenCalledWith(userId, true)
})
