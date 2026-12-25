## Purpose

Let authorized billing staff collect a chosen amount against an issued invoice and trace each payment through confirmation.

## ADDED Requirements

### Requirement: Invoice-scoped collection

The system SHALL limit issuance and retrieval to authorized users in Telecaller and Digester franchise billing, enforce invoice ownership and collection permissions on the server, and accept positive INR amounts in whole paise up to the active invoice balance.

#### Scenario: Request an instalment

- **WHEN** an authorized user requests ₹3,000 against an invoice with ₹8,000 outstanding
- **THEN** the system provides the selected shareable link or single-use UPI QR for exactly ₹3,000 and the balance remains ₹8,000 until collection

#### Scenario: Ineligible request

- **WHEN** a user lacks collection access, the invoice is cancelled, or the amount exceeds the balance
- **THEN** the system rejects issuance before creating a provider request

### Requirement: Track collection requests

The system SHALL retain invoice-linked request history in a dedicated Razorpay table and expose the amount, channel and status to authorized billing staff.

#### Scenario: Reopen a pending request

- **WHEN** staff reopen an invoice with an active request
- **THEN** they can retrieve its link or QR and see its status without issuing a second request

#### Scenario: Expired request

- **WHEN** an unpaid request expires
- **THEN** history shows the expiry and staff may issue a new request against the current balance

### Requirement: Verified receipt posting

The system SHALL authenticate webhook deliveries and apply each matched, captured INR payment exactly once to its invoice ledger.

#### Scenario: Confirmed instalment and redelivery

- **WHEN** Razorpay sends a valid matching confirmation for the ₹3,000 request twice
- **THEN** the request is paid, the invoice contains one additional ₹3,000 receipt, and ₹5,000 remains due

#### Scenario: Invalid signature

- **WHEN** the webhook signature fails verification against the raw body
- **THEN** the endpoint rejects the delivery without changing any payment or invoice state

#### Scenario: Payment conflicts with invoice

- **WHEN** an authenticated capture has an unexpected amount or arrives after invoice cancellation
- **THEN** the discrepancy is retained for reconciliation and the invoice ledger is not automatically credited
