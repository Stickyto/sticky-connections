const ConnectionStore = require('../../ConnectionStore')
const { seal, open } = require('./oauthTokens')

class XeroOAuthStore extends ConnectionStore {
  constructor (rdic, config) {
    super(rdic, 'CONNECTION_XERO', 'Xero')
    this.config = config
    this.clientId = config.clientId
  }

  recordKey (label) {
    return this.key(`OAuth ${this.clientId} ${label} (server)`)
  }

  getRecord (data, label, userId = '') {
    const value = data.get(this.recordKey(label))
    return value ? open(value, this.config, `${label}:${userId}`) : undefined
  }

  setRecord (data, label, value, userId = '') {
    data.patchConnection({ [this.recordKey(label)]: value === undefined ? undefined : seal(value, this.config, `${label}:${userId}`) })
  }

  ensureConfigured (userId) {
    return super.ensureConfigured(userId, ['', '', ''])
  }

  async createState ({ stateHash, userId, redirectUri, returnUrl, verifier }) {
    await this.update(userId, data => {
      const prefix = this.recordKey('state ')
      Object.keys(data.getRaw()).filter(key => key.startsWith(prefix.replace(' (server)', ''))).forEach(key => {
        const label = key.slice(this.key(`OAuth ${this.clientId} `).length, -' (server)'.length)
        try { if (this.getRecord(data, label, userId).expires_at <= Date.now()) data.patchConnection({ [key]: undefined }) } catch { data.patchConnection({ [key]: undefined }) }
      })
      this.setRecord(data, `state ${stateHash}`, {
        user_id: userId, redirect_uri: redirectUri, return_url: returnUrl, verifier,
        expires_at: Date.now() + 600000
      }, userId)
      data.set(this.key('connection status'), 'Awaiting Xero authorisation')
    })
  }

  async changeState (stateHash, logic) {
    const label = `state ${stateHash}`
    const [userId] = await this.find(`OAuth ${this.clientId} ${label} (server)`)
    if (!userId) return undefined
    return this.update(userId, data => {
      const state = this.getRecord(data, label, userId)
      if (!state || state.expires_at <= Date.now()) return undefined
      return logic(state, data, label, userId)
    })
  }

  startState (stateHash, origin, browserHash) {
    return this.changeState(stateHash, (state, data, label, userId) => {
      if (state.browser_hash || new URL(state.return_url).origin !== origin) return undefined
      state.browser_hash = browserHash
      this.setRecord(data, label, state, userId)
      return state
    })
  }

  consumeState (stateHash, browserHash) {
    return this.changeState(stateHash, (state, data, label) => {
      if (state.browser_hash !== browserHash) return undefined
      this.setRecord(data, label, undefined)
      return state
    })
  }

  async getConnection (userId) {
    return this.getRecord((await this.read(userId)).customData, 'connection', userId)
  }

  savePending (userId, subjectId, tenants) {
    return this.update(userId, data => {
      const connection = this.getRecord(data, 'connection', userId) || { version: 0 }
      Object.assign(connection, { pending_subject_id: subjectId, pending_tenants: tenants, version: connection.version + 1 })
      this.setRecord(data, 'connection', connection, userId)
      data.set(this.key('connection status'), 'Choose an organisation and payment account')
    })
  }

  select (userId, expected, tenant, account) {
    return this.update(userId, data => {
      const connection = this.getRecord(data, 'connection', userId)
      if (!connection || connection.version !== expected.version) throw new Error('Xero setup changed. Refresh the page and try again.')
      Object.assign(connection, {
        subject_id: connection.pending_subject_id || connection.subject_id,
        tenant_id: tenant.tenantId, tenant_name: tenant.tenantName, connection_id: tenant.id,
        account_id: account.AccountID, account_name: account.Name,
        pending_subject_id: null, pending_tenants: [], version: connection.version + 1
      })
      this.setRecord(data, 'connection', connection, userId)
      data.set(this.key('organisation ID'), tenant.tenantId)
      data.set(this.key('organisation name'), tenant.tenantName)
      data.set(this.key('account ID'), account.AccountID)
      data.set(this.key('account name'), account.Name)
      data.set(this.key('connection status'), 'Connected')
    })
  }

  setMode (userId, enabled) {
    return this.update(userId, data => {
      data.patchConnection({ [this.key('authentication (server)')]: enabled ? 'oauth' : 'legacy' })
      data.set(this.key('authentication'), enabled ? 'Shared Sticky app' : 'Custom Connection')
    })
  }

  async disconnect (userId) {
    await this.update(userId, data => {
      const prefix = this.key(`OAuth ${this.clientId} `)
      Object.keys(data.getRaw()).filter(key => key.startsWith(prefix)).forEach(key => data.patchConnection({ [key]: undefined }))
      data.set(this.key('connection status'), 'Disconnected')
      for (const label of ['organisation ID', 'organisation name', 'account ID', 'account name']) data.set(this.key(label), undefined)
    })
  }

  async getGrant (subjectId) {
    const users = await this.find(`OAuth ${this.clientId} grant ${subjectId} (server)`)
    let latest
    for (const userId of users) {
      const grant = this.getRecord((await this.read(userId)).customData, `grant ${subjectId}`)
      if (grant && (!latest || grant.updated_at > latest.updated_at)) latest = grant
    }
    return latest
  }

  async saveGrant (subjectId, tokens, expiresAt, userId) {
    const users = await this.find(`OAuth ${this.clientId} grant ${subjectId} (server)`)
    const holders = [...new Set([...users, userId].filter(Boolean))].sort()
    if (!holders.length) throw new Error('Connect to Xero again to restore access.')
    const grant = { tokens, expires_at: expiresAt, updated_at: Date.now() }
    for (const holder of holders) {
      await this.update(holder, data => this.setRecord(data, `grant ${subjectId}`, grant))
    }
  }

  async withGrantLock (subjectId, logic, userId) {
    const users = await this.find(`OAuth ${this.clientId} grant ${subjectId} (server)`)
    const owner = [...new Set([...users, userId].filter(Boolean))].sort()[0]
    if (!owner) throw new Error('Connect to Xero again to restore access.')
    return this.withLock(owner, `OAuth ${this.clientId} grant ${subjectId} lock (server)`, logic)
  }
}

module.exports = (rdic, config) => new XeroOAuthStore(rdic, config)
