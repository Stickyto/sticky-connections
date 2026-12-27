jest.mock('./oauth', () => ({ paymentContext: jest.fn() }))
const oauth = require('./oauth')
const connection = require('./index')
const UserCustomData = require('openbox-entities/entities/User/UserCustomData')

const invoiceId = '174d2cf3-9225-4300-8364-c992b040e6dc'
const accountId = '274d2cf3-9225-4300-8364-c992b040e6dc'
const xeroPaymentId = '374d2cf3-9225-4300-8364-c992b040e6dc'
const tenantId = '474d2cf3-9225-4300-8364-c992b040e6dc'
const paymentId = '574d2cf3-9225-4300-8364-c992b040e6dc'
let container, invoice, payment, existing

beforeEach(() => {
  jest.clearAllMocks()
  invoice = { InvoiceID: invoiceId, InvoiceNumber: 'INV-001', Type: 'ACCREC', Status: 'AUTHORISED', AmountDue: 100, CurrencyCode: 'GBP' }
  payment = { PaymentID: xeroPaymentId, Status: 'AUTHORISED' }
  existing = []
  container = {
    rdic: {}, user: { id: 'merchant', customData: new UserCustomData() }, createEvent: jest.fn(),
    payment: { id: paymentId, userPaymentId: 'INV-001', total: 2000, currency: 'GBP', sessionPaidAt: 1735689600 }
  }
  oauth.paymentContext.mockResolvedValue({ accessToken: 'shared-token', tenantId, accountId, identity: 'shared:tenant:merchant' })
  global.fetch = jest.fn(async (input, options) => {
    const url = new URL(input)
    let data
    if (url.pathname.endsWith('/token')) data = { access_token: 'legacy-token', expires_in: 1800 }
    else if (url.pathname.endsWith('/Accounts')) data = { Accounts: [{ AccountID: accountId, Name: 'Bank', Type: 'BANK', Status: 'ACTIVE' }] }
    else if (url.pathname.endsWith('/Invoices')) data = { Invoices: [invoice] }
    else if (options.method === 'GET') data = { Payments: existing }
    else data = { Payments: [payment] }
    return { ok: true, text: async () => JSON.stringify(data), headers: { get: () => 'application/json' } }
  })
})

it('keeps Custom Connections on client credentials without touching OAuth storage', async () => {
  await connection.eventHooks.SESSION_CART_PAY(['legacy-client', 'legacy-secret', 'Bank'], container)
  expect(oauth.paymentContext).not.toHaveBeenCalled()
  expect(fetch.mock.calls.some(([url, options]) => url.endsWith('/token') && options.body === 'grant_type=client_credentials')).toBe(true)
  const [, options] = fetch.mock.calls.find(([url, options]) => url.endsWith('/Payments') && options.method === 'POST')
  expect(options.headers['Xero-tenant-id']).toBeUndefined()
  expect(JSON.parse(options.body)).toMatchObject({ Amount: 20, Date: '2025-01-01', Reference: paymentId })
  expect(container.createEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'CONNECTION_GOOD' }))
})

it('uses the selected OAuth tenant on every accounting call and a stable idempotency key', async () => {
  container.user.customData.patchConnection({ '[Connection] Xero authentication (server)': 'oauth' })
  await connection.eventHooks.SESSION_CART_PAY(['', '', ''], container)
  await connection.eventHooks.SESSION_CART_PAY(['', '', ''], container)
  expect(fetch.mock.calls.every(([, options]) => options.headers['Xero-tenant-id'] === tenantId)).toBe(true)
  const posts = fetch.mock.calls.filter(([, options]) => options.method === 'POST')
  expect(posts).toHaveLength(2)
  expect(posts[0][1].headers['Idempotency-Key']).toBe(posts[1][1].headers['Idempotency-Key'])
})

it('recognises a previously posted payment even after the invoice has become paid', async () => {
  container.user.customData.patchConnection({ '[Connection] Xero authentication (server)': 'oauth' })
  invoice.Status = 'PAID'
  invoice.AmountDue = 0
  existing = [{ ...payment, Reference: paymentId, Invoice: { InvoiceID: invoiceId }, Account: { AccountID: accountId }, Amount: 20 }]
  await connection.eventHooks.SESSION_CART_PAY(['', '', ''], container)
  expect(fetch.mock.calls.some(([, options]) => options.method === 'POST')).toBe(false)
  expect(container.createEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'CONNECTION_GOOD' }))
})

it('does not fall back to legacy credentials when shared authorisation fails', async () => {
  container.user.customData.patchConnection({ '[Connection] Xero authentication (server)': 'oauth' })
  oauth.paymentContext.mockRejectedValue(new Error('Connect to Xero again'))
  await connection.eventHooks.SESSION_CART_PAY(['legacy-client', 'legacy-secret', 'Bank'], container)
  expect(fetch).not.toHaveBeenCalled()
  expect(container.createEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'CONNECTION_BAD' }))
})

it('does not report success for a response without a confirmed Xero payment', async () => {
  container.user.customData.patchConnection({ '[Connection] Xero authentication (server)': 'oauth' })
  payment = { HasValidationErrors: true }
  await connection.eventHooks.SESSION_CART_PAY(['', '', ''], container)
  expect(container.createEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'CONNECTION_BAD' }))
})
