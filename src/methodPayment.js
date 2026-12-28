const { assert, isUuid, getNow, formatPrice } = require('@stickyto/openbox-node-utils')
const { Payment, Application } = require('openbox-entities')
const assertIsCartValid = require('./isCartValid/isCartValid')
const connectionGo = require('./connectionGo')

function handleTime (_) {
  if (typeof _ === 'number') {
    return _
  }
  if (typeof _ === 'string') {
    return stringToUnixTime(_)
  }
  return getNow()
}

function stringToUnixTime (_) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(_)
  assert(match, `Invalid date format: '${_}'; expected YYYY-MM-DD.`)

  const [, yString, mString, dString] = match
  const y = Number(yString), m = Number(mString), d = Number(dString)

  const date = new Date(Date.UTC(y, m - 1, d, 12, 0, 0))

  assert(
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d,
    `Invalid calendar date: '${_}'.`
  )

  return Math.floor(date.getTime() / 1000)
}

module.exports = async function methodPayment (connection, { connectionContainer, body }) {
  const { user, partner, rdic, createEvent, getProducts } = connectionContainer
  global.rdic.logger.log({ user }, '[methodPayment]', { connection, body })
  const dlr = rdic.get('datalayerRelational')

  let {
    cart,
    sessionId,
    applicationId,
    thingId,
    total,
    discount,
    paymentGatewayId,
    gateway,
    sessionPaidAt
  } = body

  let foundApplication
  if (isUuid(applicationId)) {
    const foundApplicationRaw = await rdic.get('datalayerRelational').readOne(
      'applications',
      {
        user_id: user.id,
        id: applicationId
      }
    )
    assert(foundApplicationRaw, `You have provided a flow ID (${applicationId}) but there is no flow with this ID.`)
    foundApplication = new Application({}).fromDatalayerRelational(foundApplicationRaw)
  }

  const payRejectCartEmpty = (() => {
    if (!foundApplication) {
      return false
    }
    if (typeof foundApplication.stickyretail.get('payRejectCartEmpty') !== 'boolean') {
      return false
    }
    return foundApplication.stickyretail.get('payRejectCartEmpty')
  })()

  if (typeof cart === 'string') {
    user.assertCan('magic')
    const magicConnections = user.connections
      .map(possibleConnection => {
        const foundConnection = require(`./CONNECTIONS/${possibleConnection.id}`)
        return foundConnection.type === 'CONNECTION_TYPE_AI' ? foundConnection : undefined
      })
      .filter(_ => _)
    assert(magicConnections.length > 0, 'Please connect an AI by going to Account > Connections. Choose AI Simulator to get started.')
    assert(magicConnections.length === 1, 'You are connected to more than one AI in Account > Connections.')

    const messageAsString = await connectionGo(
      magicConnections[0],
      'magic',
      {
        user,
        partner,
        body: {
          systemMessage: `
You are a robot that parses paper receipts strictly into JSON. Respond with JSON only. Do not include markdown, backticks, or explanations. Your response must be valid JSON that can be parsed by JSON.parse().

The JSON must always contain:
 - total: the receipt total as a number.
 - products: an array of objects. Each object has:
 - theirId: the product name exactly as printed on the receipt (string).
 - quantity: the quantity of that product (integer).

Ignore any modifiers, options, or sub-items that are not standalone purchased products.
          `,
          userMessage: cart
        },
        rdic
      }
    )

    const messageAsObject = JSON.parse(messageAsString)

    global.rdic.logger.log({ user }, '[methodPayment]', { messageAsString, messageAsObject })

    assert(messageAsObject.products.length > 0, 'This payment doesn\'t have any products in it.')

    total = parseInt(parseFloat(messageAsObject.total) * 100, 10)

    const allProducts = await getProducts(rdic, user)
    cart = []
    messageAsObject.products.forEach(p => {
      const foundProduct = allProducts.find(_p => _p.theirId && _p.theirId.toUpperCase() === p.theirId.trim().toUpperCase())
      assert(foundProduct, `"${p.theirId}" is not recognised.`)
      cart.push({
        productId: foundProduct.id,
        productName: foundProduct.name,
        productPrice: foundProduct.price,
        productTheirId: foundProduct.theirId,
        quantity: p.quantity
      })
    })
  }

  assert(isUuid(sessionId) || sessionId === undefined, 'sessionId is not a UUID or undefined!')
  assert(isUuid(applicationId) || applicationId === undefined, 'applicationId is not a UUID or undefined!')
  assert(isUuid(thingId) || thingId === undefined, 'thingId is not a UUID or undefined!')
  assert(typeof total === 'number', 'total is not a number!')
  assert(typeof discount === 'number' || discount === undefined, 'discount is not a number or undefined!')
  assert(typeof paymentGatewayId === 'string' || paymentGatewayId === undefined, 'paymentGatewayId is not a string or undefined!')

  if (!Array.isArray(cart)) {
    cart = []
  }

  assertIsCartValid(cart)
  payRejectCartEmpty && assert(Array.isArray(cart) && cart.length > 0, 'Sorry; please try again.\n\n"Reject payments with empty bag" is on and this payment has an empty bag.')

  const finalCart = cart.map(_ => {
    return {
      ..._,
      productCurrency: user.currency,
      questions: []
    }
  })
  const finalGateway = gateway || 'GATEWAY_NOOP'
  const payment = new Payment(
    {
      sessionId,
      applicationId,
      thingId,
      type: finalGateway !== 'GATEWAY_NOOP' ? 'sticky' : 'external',
      userId: user.id,
      total,
      discount,
      paymentGatewayId,
      paymentGatewayExtra: connection,
      sessionPaidAt: handleTime(sessionPaidAt),
      gateway: finalGateway,
      cart: finalCart,
      newStatusDone: false
    },
    user
  )
  const asDlr = payment.toDatalayerRelational()
  await dlr.create('payments', asDlr)

  const event = await createEvent(
    {
      type: 'SESSION_CART_PAY',
      userId: user.id,
      applicationId,
      thingId,
      sessionId,
      paymentId: payment.id,
      customData: {
        total: payment.total,
        discount: payment.discount,
        currency: payment.currency,
        gateway: payment.gateway,
        cart: finalCart,
        tip: 0
      }
    },
    handleTime(sessionPaidAt)
  )

  return {
    asPlainText: `
${cart.map(ci => (`${ci.quantity} × ${ci.productName}`)).join('\n\n')}

${formatPrice(total, user.currency)}
    `.trim(),
    payment: payment.toJsonPrivate(),
    event: event.toJsonPrivate()
  }
}
