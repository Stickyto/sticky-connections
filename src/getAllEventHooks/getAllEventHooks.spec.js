jest.mock('../CONNECTIONS', () => new Map())
const registry = require('../CONNECTIONS')
const Connection = require('../CONNECTIONS/Connection')
const xero = require('../CONNECTIONS/CONNECTION_XERO')
const getAllEventHooks = require('./getAllEventHooks')

beforeEach(() => registry.clear())

it('keeps generic connection hooks in the background', () => {
  const logic = jest.fn(() => Promise.resolve())
  registry.set('GENERIC', new Connection({ id: 'GENERIC', eventHooks: { TEST: logic } }))
  const [hook] = getAllEventHooks()
  expect(hook).toMatchObject({ connectionId: 'GENERIC', type: 'TEST' })
  expect(hook.logic(['config'], {})).toBeUndefined()
  expect(logic).toHaveBeenCalledWith(['config'], {})
})

it('lets the Xero subclass return the task that event creation must await', async () => {
  const original = xero.eventHooks
  const task = Promise.resolve('recorded')
  xero.eventHooks = { TEST: () => task }
  registry.set(xero.id, xero)
  try {
    const [hook] = getAllEventHooks()
    expect(hook.logic([], {})).toBe(task)
    await expect(task).resolves.toBe('recorded')
  } finally {
    xero.eventHooks = original
  }
})
