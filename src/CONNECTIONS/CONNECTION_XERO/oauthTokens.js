const { createHash, randomBytes, createCipheriv, createDecipheriv } = require('node:crypto')

// Derive a server-only encryption key. Rotating the app secret requires reconnecting
// existing grants; never store this secret alongside the encrypted token records.
function key (config) {
  return createHash('sha256').update(`sticky-xero-oauth\0${config.clientId}\0${config.clientSecret}`).digest()
}

function seal (value, config, context = '') {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key(config), iv)
  cipher.setAAD(Buffer.from(`${config.clientId}:${context}`))
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')
}

function open (value, config, context = '') {
  const data = Buffer.from(value, 'base64')
  const decipher = createDecipheriv('aes-256-gcm', key(config), data.subarray(0, 12))
  decipher.setAAD(Buffer.from(`${config.clientId}:${context}`))
  decipher.setAuthTag(data.subarray(12, 28))
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString('utf8'))
}

module.exports = { seal, open }
