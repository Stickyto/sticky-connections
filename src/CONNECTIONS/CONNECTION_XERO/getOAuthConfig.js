const { assert } = require('@stickyto/openbox-node-utils')

module.exports = function getOAuthConfig () {
  const { apiUrl } = global.rdic.get('environment')
  const clientId = process.env.XERO_OAUTH_CLIENT_ID
  const clientSecret = process.env.XERO_OAUTH_CLIENT_SECRET

  assert(typeof clientId === 'string' && clientId.trim(), 'XERO_OAUTH_CLIENT_ID must be set')
  assert(typeof clientSecret === 'string' && clientSecret.trim(), 'XERO_OAUTH_CLIENT_SECRET must be set')

  return {
    clientId,
    clientSecret,
    redirectUri: `${apiUrl}/v2/connectionhook/---/CONNECTION_XERO/oauth-callback`
  }
}
