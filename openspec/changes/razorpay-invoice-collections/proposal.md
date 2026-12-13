## Why

Telecallers and Digester franchise billing staff already record receipts against issued invoices. Generating a payment request directly from the invoice gives the customer the correct amount and lets billing staff see when Razorpay confirms payment.

## What Changes

- Add a collection action to the Telecaller and Digester franchise invoice screens, using each flow's existing collection permissions.
- Let staff request all or part of the outstanding balance through a shareable Standard Payment Link or a single-use, fixed-amount UPI QR.
- Track each request and its status in a dedicated database table linked to the invoice.
- Validate Razorpay webhook signatures and post each confirmed payment to the appropriate receipt ledger exactly once.

## Capabilities

### New Capabilities

- `razorpay-invoice-collections` covers invoice-scoped issuance, request history and verified collection.

### Modified Capabilities

## Impact

The change affects the two KWD billing screens, their Django billing rules, database migrations, and a new public webhook endpoint. Deployment requires merchant API credentials, a webhook secret and QR access for the merchant account.
