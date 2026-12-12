const { assert } = require('@stickyto/openbox-node-utils')
const Connection = require('../Connection')

async function eventHookLogic (config, connectionContainer) {
  const { user, application, thing, payment, createEvent } = connectionContainer
  const [token, locationId] = config
  const eventData = {
    userId: user.id,
    applicationId: application ? application.id : undefined,
    thingId: thing ? thing.id : undefined,
    sessionId: payment.sessionId,
    paymentId: payment.id
  }

  let result
  try {
    assert(typeof token === 'string' && token.trim(), 'GoHighLevel token is required.')
    assert(typeof locationId === 'string' && locationId.trim(), 'GoHighLevel location ID is required.')
    assert(typeof payment.userPaymentId === 'string' && payment.userPaymentId.trim(), 'GoHighLevel invoice ID is required in payment.userPaymentId.')
    assert(payment.total > 0, 'Payment total must be a positive amount in minor currency units.')

    const response = await fetch(`https://services.leadconnectorhq.com/invoices/${encodeURIComponent(payment.userPaymentId.trim())}/record-payment`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token.trim()}`,
        'Version': 'v3',
        'Content-Type': 'application/json',
        'Accept': 'application/json'
      },
      signal: AbortSignal.timeout(30 * 1000),
      body: JSON.stringify({
        altId: locationId.trim(),
        altType: 'location',
        mode: 'card',
        amount: payment.total / 100,
        notes: `Reference: ${payment.id}`,
        isPartialPayment: true
      })
    })
    const responseBody = await response.text()
    assert(response.ok, `GoHighLevel record-payment returned ${response.status}: ${responseBody}`)
    try {
      result = JSON.parse(responseBody)
    } catch (error) {
      throw new Error(`GoHighLevel record-payment returned invalid JSON (${error.message}): ${responseBody}`)
    }
    assert(result && result.success === true, `GoHighLevel record-payment did not return success: true: ${responseBody}`)
  } catch (error) {
    await createEvent({
      ...eventData,
      type: 'CONNECTION_BAD',
      customData: { id: 'CONNECTION_GOHIGHLEVEL', message: error.message }
    })
    return
  }

  const invoice = result.invoice || {}
  await createEvent({
    ...eventData,
    type: 'CONNECTION_GOOD',
    customData: {
      id: 'CONNECTION_GOHIGHLEVEL',
      theirId: [
        `Invoice ID: ${invoice._id || payment.userPaymentId}`,
        invoice.invoiceNumber && `Invoice number: ${invoice.invoiceNumber}`,
        invoice.status && `Status: ${invoice.status}`,
        invoice.currency && `Currency: ${invoice.currency}`,
        invoice.amountPaid !== undefined && `Amount paid: ${invoice.amountPaid}`,
        invoice.amountDue !== undefined && `Amount due: ${invoice.amountDue}`,
        result.traceId && `Trace ID: ${result.traceId}`
      ].filter(Boolean).join('\n\n')
    }
  })
}

module.exports = new Connection({
  id: 'CONNECTION_GOHIGHLEVEL',
  type: 'CONNECTION_TYPE_ERP',
  name: 'GoHighLevel',
  color: '#03101C',
  configNames: ['Token', 'Location ID'],
  configDefaults: ['', ''],
  eventHooks: {
    SESSION_CART_PAY: eventHookLogic
  }
})
