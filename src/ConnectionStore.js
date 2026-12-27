const { randomUUID } = require('node:crypto')

// Shared CustomData persistence for connector subclasses. Uses existing users only.
class ConnectionStore {
  constructor (rdic, connectionId, name) {
    Object.assign(this, { rdic, connectionId, name })
  }

  key (label) {
    return `[Connection] ${this.name} ${label}`
  }

  query (...args) {
    return this.rdic.get('datalayerRelational')._.sql(...args)
  }

  read (userId) {
    return this.rdic.dlGetUser(userId)
  }

  async update (userId, logic) {
    for (let attempt = 0; attempt < 10; attempt++) {
      const user = await this.read(userId)
      const before = user.customData.toDatalayerRelational()
      const result = await logic(user.customData)
      const after = user.customData.toDatalayerRelational()
      const { rowCount } = await this.query(`UPDATE users SET custom_data = $2 WHERE id = $1
        AND COALESCE(custom_data::jsonb, '{}'::jsonb) = $3::jsonb`, [userId, after, before])
      if (rowCount === 1) return result
    }
    throw new Error('Connection settings changed. Please try again.')
  }

  async find (label) {
    const { rows } = await this.query(`SELECT id FROM users
      WHERE custom_data::jsonb ->> $1 IS NOT NULL ORDER BY id`, [this.key(label)])
    return rows.map(row => row.id)
  }

  async ensureConfigured (userId, config = []) {
    await this.query(`UPDATE users SET connections = (COALESCE(connections::jsonb, '[]'::jsonb)
      || jsonb_build_array(jsonb_build_object('id', $2::text, 'config', $3::jsonb)))::text
      WHERE id = $1 AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(
        COALESCE(connections::jsonb, '[]'::jsonb)) AS item WHERE item->>'id' = $2)`,
    [userId, this.connectionId, JSON.stringify(config)])
  }

  async withLock (userId, label, logic) {
    const key = this.key(label)
    const owner = randomUUID()
    const deadline = Date.now() + 20000
    while (true) {
      const acquired = await this.update(userId, data => {
        const lock = data.get(key) && JSON.parse(data.get(key))
        if (lock && lock.expires > Date.now()) return false
        data.patchConnection({ [key]: JSON.stringify({ owner, expires: Date.now() + 60000 }) })
        return true
      })
      if (acquired) break
      if (Date.now() >= deadline) throw new Error('The connection is busy. Please try again shortly.')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    try {
      return await logic()
    } finally {
      await this.update(userId, data => {
        const lock = data.get(key) && JSON.parse(data.get(key))
        if (lock?.owner === owner) data.patchConnection({ [key]: undefined })
      })
    }
  }
}

module.exports = ConnectionStore
