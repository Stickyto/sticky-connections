# GoHighLevel

Configure **Token** (the private integration token, starting with `pit-us-`) and **Location ID** in that order.

On `SESSION_CART_PAY`, this connection records a card payment against the GoHighLevel invoice identified by `payment.userPaymentId`. It converts `payment.total` from minor currency units to major units and sends `Reference: <payment.id>` as the payment note. `isPartialPayment` is always `true`.

An HTTP success response with `success: true` emits `CONNECTION_GOOD` containing the invoice ID, number, status, currency, paid amount, remaining balance and trace ID when available. API failures emit `CONNECTION_BAD` with the full response body; configuration and network errors emit their error message. Both events link to the Sticky payment. Requests are not automatically retried.

Run the focused tests without the unrelated shared entity setup:

```sh
npm test -- --runInBand --config '{"testEnvironment":"node"}' src/CONNECTIONS/CONNECTION_GOHIGHLEVEL/index.test.js
```
