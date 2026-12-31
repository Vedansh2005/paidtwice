# PaidTwice

Finds invoices a company paid twice, shows why it thinks so, and drafts the email asking for the money back. It runs entirely in the customer's browser: there is no server, no API and no upload.

**Try it:** double-click `site/index.html`, then choose "Try it with a sample ledger".

| Folder | What it is |
|---|---|
| `site/` | The product. This is the only folder you put online. |
| `seller/` | Makes licence keys. The secret key, `private-key.json`, is never committed. Back it up and never put this folder online: anyone with that file can make free keys, and without it no new keys will work with the live site. |
| `test/` | Checks. Run `node --test` from the main folder after any change. |

## What it does

- **Finds bills already paid twice**, including ones with a retyped invoice number, a misspelled vendor or swapped digits, and drafts the refund email.
- **Checks a payment run before it goes out.** Load past payments, add the next run, and it lists which bills to hold.
- **Warns about likely fraud:** changed bank details, and a new vendor whose name imitates one you already pay.
- **Looks across systems.** Load card, bank and bill payment exports together to catch a bill paid through two of them. Payments that appear in two overlapping exports are counted once.
- **Reads real exports:** CSV and Excel, bank statements with separate money in and money out, several currencies (never added together), title rows, and cancelled or failed payments, which are left out.
- **Shows how it happened** and what would stop each cause, and tracks which refunds have come back.
- **Shares experience, not data.** A learning file carries what the model learned from your answers to another computer. It holds only patterns, never names, amounts or dates.

## How the AI works

- It compares pairs of payments on vendor name, invoice number, amount, timing, payment rhythm, how unusual the amount is, and bank account.
- A statistical model (Fellegi-Sunter record linkage, fitted by expectation-maximisation) learns from each ledger how often those things match by coincidence, so a landlord's monthly rent teaches it that monthly rent is normal.
- "Paid twice" and "Not a duplicate" answers are fed back in. They are saved in the browser as file fingerprints, row numbers and clue codes, never as ledger data.

## How well it works

Measured on 30 **invented** ledgers with known mistakes hidden inside:

| | Double payments found | Flags that were right |
|---|---|---|
| PaidTwice | 96% | 99% |
| Exact match on vendor, invoice and amount | 28% | 100% |

On 30 invented payment runs (630 payments, 90 of them already paid) it held all 90 and nothing else, and flagged every planted impostor and changed bank account. Those cases are simpler than real ones.

47,000 payments scan in about half a second on this laptop.

**It has not been run on a real company's ledger yet.** I wrote both the engine and the invented ledgers, so real results will be lower.

Known limits:

- Payments more than 400 days apart are only compared when the vendor and full invoice number are the same.
- When two files overlap, rows found in both are counted once if at least half of the overlapping dates' payments repeat. Below that, they are treated as bills paid through two systems.
- Amounts are never converted between currencies, so a bill paid once in dollars and once in euros is missed.
- Cancelled payments are recognised from a status column with English words such as void, cancelled, failed or reversed.
- A bill paid in two equal instalments under one invoice number looks the same as a double payment. Three or more monthly ones are recognised.
- Without an invoice number column, matches are listed for checking and not counted. In tests that surfaced 77% of double payments, and about 6 in 10 of the matches listed were right.
- The licence check runs in the browser, so a skilled person could bypass it.
