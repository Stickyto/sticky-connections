const CONNECTIONS = require('../CONNECTIONS')
const Connection = require('../CONNECTIONS/Connection')

module.exports = function getConnection (id) {
  return CONNECTIONS.get(id) || new Connection({ id, name: 'Unknown connection' })
}
