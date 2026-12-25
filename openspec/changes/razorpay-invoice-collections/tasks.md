## 1. Tracking and issuance

- [x] 1.1 Add the dedicated tracking migration, invoice references, payment uniqueness and concurrent issuance constraints.
- [x] 1.2 Implement invoice-scoped create and status operations with existing collection permissions and server-side balance validation.
- [x] 1.3 Integrate fixed-amount Standard Payment Links and single-use UPI QR creation, expiry, cancellation, and recovery from ambiguous provider responses.

## 2. Confirmation and billing

- [x] 2.1 Implement the signed raw-body webhook and provider verification for both channels.
- [x] 2.2 Atomically post matched captures to the correct receipt ledger and handle retries, out-of-order events and reconciliation exceptions.
- [x] 2.3 Integrate manual receipts and invoice cancellation with outstanding request closure.
- [x] 2.4 Add amount entry, copy-link, QR display and request history to the Telecaller and Head Office franchise invoice screens.

## 3. Verification and rollout

- [x] 3.1 Test both invoice types, authorization, invalid amounts, duplicate issuance and provider timeouts.
- [x] 3.2 Test valid and invalid signatures, mismatched captures, repeated notifications, cancellation races and invoice balances.
- [x] 3.3 Document merchant credentials, webhook subscriptions and secret setup.
- [ ] 3.4 Verify both channels and receipt histories in the configured merchant environment before rollout.
