# Xero shared app

Set `XERO_OAUTH_CLIENT_ID` and `XERO_OAUTH_CLIENT_SECRET` on the API and cron
services. Keep their values in ignored `.env` files or deployment secrets.

The redirect URI derives from `global.rdic.get('environment').apiUrl`, appending
`/v2/connectionhook/---/CONNECTION_XERO/oauth-callback`. Register each environment's
resulting URI in the Xero app. No redirect environment variable is required.

## Storage

No migrations, connector tables or datalayer-relational changes are required.
`XeroOAuthStore` extends the generic `ConnectionStore` and reads/writes the
existing User's `customData` using `.get()`, `.set()` for ordinary fields, and
`.patchConnection()` for connection-owned fields ending in ` (server)`.

Keys are flat and visible in the dashboard for debugging:

- `[Connection] Xero authentication`
- `[Connection] Xero connection status`
- `[Connection] Xero organisation ID`
- `[Connection] Xero organisation name`
- `[Connection] Xero account ID`
- `[Connection] Xero account name`

OAuth records also start with `[Connection] Xero ` and use full keys containing
the app ID and record identity, ending
in ` (server)`. These keys remain visible. `UserCustomData` preserves them during
normal patches, sets and clears; only `.patchConnection()` can change them.
Tokens and callback records use authenticated encryption
with the app secret. The app secret itself stays in the environment. Rotating
that secret requires reconnecting existing grants.

CustomData writes use optimistic concurrency to preserve unrelated edits.
Refreshes use a short-lived CustomData lease, and updated grants are copied to
other merchants authorised by the same Xero user. This keeps accountants'
connections working when a token rotates or one merchant disconnects.

## Setup

Add Xero in the dashboard, click Connect to Xero, then confirm the organisation
and bank or clearing account. Browser-bound, single-use callback state protects
setup. The weekly cron keeps enabled authorisations alive between payments.

Existing Custom Connections retain their original Client ID, Client secret and
Account name. The shared app activates only when setup is saved and never falls
back silently after an OAuth failure. The dashboard offers an explicit switch
back to existing Custom Connection credentials.

Disconnecting removes the local binding without revoking other merchants'
shared authorisation. Unused remote connections can be removed in Xero's portal.
Test with a demo company before enabling live merchants. Recording invoice
payments and reconciling bank statements are separate operations.
