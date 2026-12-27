jest.mock('../CONNECTIONS', () => new Map())
const registry = require('../CONNECTIONS')
const Connection = require('../CONNECTIONS/Connection')
const xero = require('../CONNECTIONS/CONNECTION_XERO')
const getConnection = require('./getConnection')

beforeEach(() => registry.clear())

it('uses the generic superclass when a connection has no implementation', () => {
  const connection = getConnection('FUTURE_CONNECTION')
  expect(connection).toBeInstanceOf(Connection)
  expect(connection.id).toBe('FUTURE_CONNECTION')
  expect(connection.getHookHttpMethod('inbound')).toBe('POST')
})

it('uses Xero overrides and inherits generic behaviour for unmatched methods', () => {
  registry.set('CONNECTION_XERO', xero)
  const connection = getConnection('CONNECTION_XERO')
  expect(connection).toBeInstanceOf(Connection)
  expect(connection.constructor.name).toBe('Xero')
  expect(connection.methods['private--oauth-begin'].private).toBe(true)
  expect(connection.methods['oauth-callback'].httpOnly).toBe(true)
  expect(connection.getHookHttpMethod('oauth-callback')).toBe('GET')
  expect(connection.getHookHttpMethod('future-method')).toBe('POST')
})
