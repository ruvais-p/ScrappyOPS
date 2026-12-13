## Context

Telecaller billing uses kwd_tc_sales and its receipt ledger. Digester franchise billing uses kwd_fr_sales and a separate receipt ledger. The manual Telecaller rule checks ownership and the franchise collection rule requires Head Office.

## Goals / Non-Goals

Preserve ledger attribution, balance checks and access control across asynchronous payments. Automatic refunds, settlement reporting and additional billing roles are outside this change.

## Decisions

- Add kwd_razorpay_payment_requests with two nullable invoice foreign keys and a constraint requiring exactly one. Store issuer, amount in paise, INR currency, channel, unique local reference, provider resource and payment IDs, share URL or QR image URL, expiry, timestamps, status and receipt linkage. Use unique constraints on provider identifiers and one unresolved request per invoice.
- Lock the invoice and reserve a creating row before making a server-side API call. For links send the local reference and disable partial payments. For QR use single_use and fixed_amount, with the local reference in notes. Return the existing request on duplicate submission. On an ambiguous provider timeout retain the reservation and reconcile before retrying.
- Use statuses creating, pending, paid, expired, cancelled, failed and needs_review. A failed customer payment attempt can leave a usable request pending. Close or cancel open requests when the invoice is cancelled or a manual receipt reduces available balance below the requested amount.
- Verify X-Razorpay-Signature with HMAC-SHA256 over the unmodified request bytes and the configured webhook secret using constant-time comparison. Handle link payment and QR credit notifications. Match the provider resource, payment ID, captured state, amount and currency, fetching provider details server-side when needed.
- Lock invoice and request in consistent order. Atomically insert the appropriate receipt, update amount received, associate the unique provider payment ID and mark paid. Attribute issuance to the employee and confirmation to Razorpay. Preserve actual payment method separately from the request channel. Duplicate or older events cannot reverse a posted receipt.

## Risks / Trade-offs

A manual receipt, cancellation or delayed provider confirmation can race with a capture. Persist conflicting authenticated payments for review, including additional distinct payments on a request, and avoid crediting above the current balance. Reconcile stale or ambiguous requests with Razorpay. Use separate test and live credentials and verify merchant QR access before enabling issuance.
