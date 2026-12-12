const connection = require('./index')
const hook = connection.eventHooks.SESSION_CART_PAY
const config = ['pit-us-test-token', 'location-id']
const originalFetch = global.fetch

function response (body, status = 200) {
  return { ok: status >= 200 && status < 300, status, text: async () => typeof body === 'string' ? body : JSON.stringify(body) }
}

const success = {
  success: true,
  invoice: {
    _id: 'invoice-id', invoiceNumber: '000001', status: 'partially_paid', currency: 'GBP', amountPaid: 0.02, amountDue: 9.98,
    contactDetails: { email: 'private@example.com' }, remindersConfiguration: { reminders: ['unnecessary details'] }
  },
  traceId: 'trace-id'
}

let container
beforeEach(() => {
  global.fetch = jest.fn().mockResolvedValue(response(success))
  container = {
    user: { id: 'user' },
    application: { id: 'flow' },
    thing: { id: 'thing' },
    payment: { id: 'sticky-payment-id', sessionId: 'session', userPaymentId: 'invoice-id', total: 1, onSessionFail: jest.fn() },
    createEvent: jest.fn().mockResolvedValue()
  }
})
afterEach(() => { global.fetch = originalFetch })

it('records a card payment against the referenced invoice using the configured token and location', async () => {
  await hook(config, container)
  expect(fetch).toHaveBeenCalledTimes(1)
  const [url, request] = fetch.mock.calls[0]
  expect(url).toBe('https://services.leadconnectorhq.com/invoices/invoice-id/record-payment')
  expect(request).toMatchObject({
    method: 'POST',
    headers: { Authorization: 'Bearer pit-us-test-token', Version: 'v3', 'Content-Type': 'application/json', Accept: 'application/json' },
    signal: expect.any(AbortSignal)
  })
  expect(JSON.parse(request.body)).toEqual({
    altId: 'location-id', altType: 'location', mode: 'card', amount: 0.01, notes: 'Reference: sticky-payment-id', isPartialPayment: true
  })
  expect(container.createEvent).toHaveBeenCalledTimes(1)
  expect(container.createEvent).toHaveBeenCalledWith({
    type: 'CONNECTION_GOOD', userId: 'user', applicationId: 'flow', thingId: 'thing', sessionId: 'session', paymentId: 'sticky-payment-id',
    customData: {
      id: 'CONNECTION_GOHIGHLEVEL',
      theirId: 'Invoice ID: invoice-id\n\nInvoice number: 000001\n\nStatus: partially_paid\n\nCurrency: GBP\n\nAmount paid: 0.02\n\nAmount due: 9.98\n\nTrace ID: trace-id'
    }
  })
  expect(container.payment.onSessionFail).not.toHaveBeenCalled()
})

it('converts the full paid amount to major units and preserves a zero remaining balance', async () => {
  container.payment.total = 12345
  container.application = undefined
  container.thing = undefined
  fetch.mockResolvedValue(response({ ...success, invoice: { ...success.invoice, status: 'paid', amountPaid: 123.45, amountDue: 0 } }))
  await hook(config, container)
  expect(JSON.parse(fetch.mock.calls[0][1].body).amount).toBe(123.45)
  const event = container.createEvent.mock.calls[0][0]
  expect(event.type).toBe('CONNECTION_GOOD')
  expect(event.customData.theirId).toContain('Status: paid')
  expect(event.customData.theirId).toContain('Amount due: 0')
})

it('encodes the invoice ID as a path component', async () => {
  container.payment.userPaymentId = 'invoice/id?query'
  await hook(config, container)
  expect(fetch.mock.calls[0][0]).toBe('https://services.leadconnectorhq.com/invoices/invoice%2Fid%3Fquery/record-payment')
})

it.each([false, 'true', 1, undefined])('requires literal success: true (received %s) and logs the complete JSON on failure', async successValue => {
  const body = { success: successValue, error: { message: 'Not recorded', details: ['full details'] }, traceId: 'failure-trace' }
  fetch.mockResolvedValue(response(body))
  await hook(config, container)
  expect(container.createEvent).toHaveBeenCalledTimes(1)
  expect(container.createEvent).toHaveBeenCalledWith(expect.objectContaining({
    type: 'CONNECTION_BAD', paymentId: 'sticky-payment-id',
    customData: { id: 'CONNECTION_GOHIGHLEVEL', message: expect.stringContaining(JSON.stringify(body)) }
  }))
})

it.each([
  [{ success: true, error: 'Rejected', details: { reason: 'Not authorized' } }, 401],
  ['Service unavailable', 503],
  ['invalid JSON', 200],
  [null, 200]
])('reports unsuccessful HTTP and malformed responses with the complete response body', async (body, status) => {
  fetch.mockResolvedValue(response(body, status))
  await hook(config, container)
  expect(container.createEvent).toHaveBeenCalledTimes(1)
  expect(container.createEvent).toHaveBeenCalledWith(expect.objectContaining({
    type: 'CONNECTION_BAD',
    customData: { id: 'CONNECTION_GOHIGHLEVEL', message: expect.stringContaining(typeof body === 'string' ? body : JSON.stringify(body)) }
  }))
})

it.each([
  [['', 'location-id'], {}],
  [['pit-us-test-token', ' '], {}],
  [config, { userPaymentId: undefined }],
  [config, { userPaymentId: ' ' }],
  [config, { total: 0 }],
  [config, { total: -1 }],
  [config, { total: 1.5 }],
  [config, { total: NaN }]
])('rejects missing settings or invalid payment data before making a request', async (settings, payment) => {
  Object.assign(container.payment, payment)
  await hook(settings, container)
  expect(fetch).not.toHaveBeenCalled()
  expect(container.createEvent).toHaveBeenCalledTimes(1)
  expect(container.createEvent).toHaveBeenCalledWith(expect.objectContaining({ type: 'CONNECTION_BAD' }))
})

it('logs network failures without retrying or failing the original payment', async () => {
  fetch.mockRejectedValue(new Error('Network unavailable'))
  await hook(config, container)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(container.createEvent).toHaveBeenCalledTimes(1)
  expect(container.createEvent).toHaveBeenCalledWith(expect.objectContaining({
    type: 'CONNECTION_BAD', customData: { id: 'CONNECTION_GOHIGHLEVEL', message: 'Network unavailable' }
  }))
  expect(container.payment.onSessionFail).not.toHaveBeenCalled()
})

it('does not report an API failure when saving the success event fails', async () => {
  container.createEvent.mockRejectedValue(new Error('Database unavailable'))
  await expect(hook(config, container)).rejects.toThrow('Database unavailable')
  expect(container.createEvent).toHaveBeenCalledTimes(1)
  expect(container.createEvent.mock.calls[0][0].type).toBe('CONNECTION_GOOD')
})
