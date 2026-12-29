# Distributor Ledger Adjustments: Design

**Date:** 2026-12-29
**Status:** Approved in chat, waiting for spec review

## Why

A distributor's ledger is built only from invoices, returns, payments and refunds. There is no way to record an amount that has no invoice behind it, such as an old balance carried over from before the system, a settled dispute, or a write-off. The client wants to add such entries by hand, change or remove them later, have someone approve them, and print a voucher for each.

A second, smaller fix: the ledger print shows an "Account No" made from the digits in the distributor's name, with a fixed fallback number. It must show the distributor's own number instead: the first distributor is 1, the next is 2, and so on.

## Agreed rules

**Recording**
1. The distributor's ledger page has an "Add adjustment" button.
2. The form asks for: Debit (they owe more) or Credit (they owe less), the amount (more than 0, two decimals), the date, and a reason (required, up to 500 characters).
3. Each adjustment gets its own number, ADJ-0001, ADJ-0002 and so on, from a counter that never reuses a number.
4. Distributors only. Shopkeepers, retailers and wholesalers do not get this for now.

**Approval**
5. A new adjustment is **waiting**. It changes no balance and no ledger total until it is approved.
6. Waiting adjustments are listed in a new "Ledger adjustments" section of Finance → Income Approvals. The approver can approve, or reject with a required reason.
7. Nobody approves an adjustment they recorded themselves, except a super admin. This is the same rule as incoming money.
8. Waiting and rejected adjustments show on the ledger page in their own list, so the person who recorded one can see where it stands. They are not ledger lines and do not move the running balance.

**What an approved debit does**
9. The distributor's outstanding amount goes up by the amount. This is the figure used by the Distributors list, credit limit checks and totals.
10. It shows as a ledger line on its date, with its number and reason, and raises the running balance.
11. Payments and recovery are always made against an invoice, so they never settle a debit adjustment. Only a later credit adjustment clears it. Its open amount is tracked so this works.

**What an approved credit does**
12. It shows as a ledger line on its date, with its number and reason, and lowers the running balance.
13. It clears what the distributor owes, oldest first. This means open invoices and open debit adjustments together, ordered by their date.
14. Clearing invoices uses the existing store credit rules. The credit becomes a store credit note, which is then applied to open invoices oldest first as store-credit payments, approved at the same moment by the same approver. Invoice balances, recovery slips, paid status and credit limits update through the same code path that payments use today. These store-credit payments do not move the ledger balance a second time; the ledger already treats store-credit payments this way.
15. Clearing an open debit adjustment lowers that adjustment's open amount and the distributor's outstanding amount.
16. Anything left after everything owed is cleared stays as store credit for later invoices.

**Example.** Distributor owes Rs 3,000 on invoice INV-10 (1 Dec) and Rs 5,000 on debit ADJ-0001 (5 Dec). An approved credit ADJ-0002 of Rs 10,000 clears INV-10 (Rs 3,000) first, then ADJ-0001 (Rs 5,000), and leaves Rs 2,000 as store credit. The ledger balance falls by Rs 10,000 on the credit's date.

**Editing**
17. A waiting adjustment can be edited directly. It stays waiting.
18. Editing an approved adjustment first undoes everything it did (rules 9 to 16), then saves the new version as waiting. Approving it applies the new version.
19. A rejected adjustment can be edited, which sends it back to waiting.
20. Every version is kept: who changed it, when, and the old and new values.

**Deleting**
21. Deleting needs a reason. It undoes everything the adjustment did and marks it deleted. Nothing is erased: deleted adjustments remain in its history and in the activity log, and are not ledger lines.
22. Undoing is refused, with a message naming what is in the way, when:
    - a credit adjustment has already cleared part of this debit adjustment (undo that credit first), or
    - store credit from this credit adjustment has since been used on an invoice by someone else, or refunded (undo that first).
23. Undoing a credit reverses its store-credit payments and takes back its unused store credit. The invoices and debit adjustments it cleared become open again.

**Printable voucher**
24. Each adjustment has a "Print" action that opens a print view in the same style as the existing credit note print. It shows the company header, the voucher number, the distributor's name and account number, Debit or Credit, the amount in figures and words, the date, the reason, the status, who recorded it and who approved it, and for an approved one the balance before and after it.
25. A waiting adjustment prints with "Not approved" clearly on it.

**Permissions**
26. A new permission, "Record ledger adjustments", allows adding, editing and deleting adjustments and printing vouchers.
27. Approving and rejecting uses the existing "Approve incoming money" permission.
28. Viewing adjustments on the ledger follows the ledger's existing view rule.

**Ledger page, print and export**
29. Approved adjustments appear in the ledger table, the ledger print and the ledger export as their own line type "Adjustment", showing Debit or Credit, the number and the reason.
30. The opening balance for a date range includes approved adjustments dated before the range. Period totals list adjustment debits and credits separately from sales and payments, so sales and collection figures are unchanged.

**Activity log**
31. Recording, editing, approving, rejecting and deleting are each written to the system activity log with the amount and reason.

## Account No on the ledger print

32. Each distributor gets a stored account number. Existing distributors are numbered 1, 2, 3 and so on in the order they were created. On production today that makes Inayat Khan 1 and Al Mudasser Trader 12.
33. A new distributor gets the next number. A deleted distributor's number is never reused, so a printed ledger always keeps pointing to the same distributor.
34. The ledger print shows this number as "Account No". The digits-from-the-name logic and the fixed fallback number are removed.
35. The number is also shown on the distributor's detail page, so staff can match a print to a distributor.

Only distributors get an account number. The two non-distributor customers on production (Shahab Gul and Fazal Wadood) have none.

## Data

- **New table `distributor_ledger_adjustments`:**
  - `id`, `number` (unique, ADJ-0001), `customer_id`, `direction` (debit or credit), `amount`, `date`, `reason`
  - `status` (waiting, approved, rejected or deleted), `open_amount` (debits only: the part not yet cleared)
  - who recorded it and when, who approved or rejected it and when, rejection reason, who deleted it and when, delete reason
  - `credit_note_id` (credits: the store credit note it made)
- **New table `distributor_ledger_adjustment_allocations`:** which open debit adjustment each credit cleared, and how much.
- **New table `distributor_ledger_adjustment_versions`:** one row per change with old and new values, who and when.
- **New counter row** for adjustment numbers, the same way invoice and credit note numbers are counted.
- **Customers:** a new nullable `account_number` column, unique when set. A migration fills existing distributors in creation order. A counter gives new distributors the next number.
- **Migrations:** all generated by `bun run db:generate`, never written by hand. New columns are nullable or defaulted, so existing rows stay valid.
- **Filling existing account numbers:** generated migrations only change the schema, so the numbering of existing distributors is a one-off data step. It runs on production after the deploy succeeds, as a single SQL statement tested first on the local database, and sets the counter to the highest number given. Until it runs, the print shows no account number rather than a wrong one.

## Out of scope

- Adjustments for shopkeepers, retailers or wholesalers.
- Paying a debit adjustment through payments or recovery.
- A due date or recovery follow-up for debit adjustments.

## Testing

- Unit tests for the oldest-first split between invoices and debit adjustments, and for the account number fill order.
- Integration tests on the local test database for approve, edit, delete and reject, including the refused undo cases, checking invoice outstanding, customer outstanding, store credit and ledger balance after each step.
- Behaviour tests for the add form, the approvals section, the ledger lines and the voucher print.
- A browser walkthrough on the local app at the end.
