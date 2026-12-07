const { assert, services } = require('@stickyto/openbox-node-utils')
const { encode } = require('html-entities')
const Connection = require('../Connection')

function money (value) {
  return Number(((value || 0) / 100).toFixed(2))
}

async function eventHookLogic (config, connectionContainer) {
  const { rdic, user, application, thing, payment, customData, createEvent } = connectionContainer

  if (!application) {
    return
  }
  if (customData.cart.length === 0) {
    return
  }

  const [
    apiHost,
    _posId,
    connectSignature,
    encryptedKey,
    mediaNumber,
    memberId,
    orderType,
    paymentTypeId
  ] = config

  try {
    assert(encryptedKey, 'Connect encrypted key is not configured.')

    const tableId = (() => {
      if (!thing) {
        return ''
      }
      if (thing.theirId) {
        return thing.theirId.toString()
      }
      const numberFromName = (thing.name || '').match(/\d+/)
      return numberFromName ? numberFromName[0] : (thing.name || '')
    })()
    const customerName = typeof payment.name === 'string' ? payment.name.trim() : ''
    const payload = {
      comments: payment.extra || '',
      contactNumber: payment.phone || '',
      items: customData.cart
        .filter(item => item.productTheirId)
        .flatMap(item => {
          const options = (item.questions || []).flatMap(question => {
            const answers = Array.isArray(question.answer) ? question.answer : [question.answer]
            return answers
              .map(answer => (question.options || []).find(option => option.name === answer))
              .filter(option => option && option.theirId)
          })
          // The cart unit price already includes option deltas; split out only those sent separately.
          const optionPrice = options.reduce((total, option) => total + (option.delta || 0), 0)
          return [{
            menuItemID: Number(item.productTheirId),
            parentID: -1,
            price: money(item.productPrice - optionPrice),
            quantity: item.quantity
          }, ...options.map(option => ({
            menuItemID: Number(option.theirId),
            parentID: -1,
            price: money(option.delta),
            quantity: item.quantity
          }))]
        }),
      mediaNumber: Number(mediaNumber),
      memberID: memberId,
      orderName: [
        ...Object.values(payment.customDataPublic.getRaw()),
        ...[thing && thing.name, customerName].filter(Boolean)
      ].join(' - ') || payment.id,
      orderType,
      paymentAmount: 0,
      paymentTypeID: Number(paymentTypeId),
      payments: [
        {
          amount: money(payment.total),
          id: Number(paymentTypeId),
          tip: money(payment.tip)
        }
      ],
      receiptRequired: true,
      serviceChargeAmount: 0,
      tableID: tableId
    }
    assert(payload.items.length > 0, 'No bag items have "Your ID" set.')

    const httpResponse = await fetch(
      `${apiHost.replace(/\/$/, '')}/pos/${encodeURIComponent(application.theirId || 'NO_APPLICATION_THEIR_ID')}/orders`,
      {
        method: 'POST',
        headers: {
          'Connect-Signature': connectSignature,
          'Connect-Encrypted-Key': encryptedKey,
          'Authorization': 'Legacy',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      }
    )
    const responseBody = await httpResponse.text()
    assert(httpResponse.ok, `SwiftPOS returned ${httpResponse.status}: ${responseBody}`)

    let response
    try {
      response = JSON.parse(responseBody)
    } catch (_) {
      throw new Error(`SwiftPOS returned invalid JSON: ${responseBody}`)
    }
    assert(response && response.orderSuccessful !== false, `SwiftPOS rejected order: ${(response && response.message) || responseBody}`)
    assert(Number.isInteger(response.orderID) && response.orderID > 0, `SwiftPOS response does not contain a positive integer orderID.\n\n${responseBody}`)

    createEvent({
      type: 'CONNECTION_GOOD',
      userId: user.id,
      paymentId: payment.id,
      applicationId: application ? application.id : undefined,
      thingId: thing ? thing.id : undefined,
      customData: {
        id: 'CONNECTION_SWIFTPOS',
        theirId: JSON.stringify(response, null, 2)
      }
    })
  } catch (error) {
    const createdEvent = await createEvent({
      type: 'CONNECTION_BAD',
      userId: user.id,
      paymentId: payment.id,
      applicationId: application ? application.id : undefined,
      thingId: thing ? thing.id : undefined,
      customData: {
        id: 'CONNECTION_SWIFTPOS',
        message: error.message
      }
    })
    await services.mail.quickSend(rdic, {
      user,
      subject: `SwiftPOS injection failure at "${user.name}"`,
      message: `
<p>Event ID: ${encode(createdEvent.id)}</p>
<p>Payment ID: ${encode(payment.id)}</p>
<p>SwiftPOS said: ${encode(error.message)}</p>
      `,
      to: 'dev@sticky.to'
    })
  }
}

module.exports = new Connection({
  id: 'CONNECTION_SWIFTPOS',
  type: 'CONNECTION_TYPE_POINT_OF_SALE',
  name: 'SwiftPOS',
  color: '#273D8F',
  logo: cdn => `${cdn}/connections/CONNECTION_SWIFTPOS.svg`,
  configNames: [
    'API host',
    'POS ID (IGNORE)',
    'Connect signature',
    'Connect encrypted key',
    'Media number',
    'Member ID',
    'Order type',
    'Payment type ID'
  ],
  configDefaults: [
    'https://integration.verteda.com',
    '',
    'Swift-Levy',
    '',
    '3',
    '1',
    'EatIn',
    '3'
  ],
  eventHooks: {
    'SESSION_CART_PAY': eventHookLogic
  }
})
