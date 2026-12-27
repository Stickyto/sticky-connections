const connectionGo = require('./connectionGo')

it('rejects private connection methods through the public dispatcher', async () => {
  const logic = jest.fn()
  const connection = { id: 'CONNECTION_XERO', isAMatch: () => true, methods: { setup: { private: true, allowUnconfigured: true, logic } } }
  await expect(connectionGo(connection, 'setup', { user: { connections: [] } })).rejects.toThrow('private authentication')
  expect(logic).not.toHaveBeenCalled()
})

it('rejects callback methods outside the HTTP callback route', async () => {
  const connection = { isAMatch: () => true, methods: { callback: { httpOnly: true, logic: jest.fn() } } }
  await expect(connectionGo(connection, 'callback', {})).rejects.toThrow('browser callback route')
})
