# PaidTwice

Finds invoices a company paid twice, shows why it thinks so, and drafts the email asking for the money back. It runs entirely in the customer's browser: there is no server, no API and no upload.

**Try it:** double-click `site/index.html`, then choose "Try it with a sample ledger".

| Folder | What it is |
|---|---|
| `site/` | The product. This is the only folder you put online. |
| `seller/` | Makes licence keys. The secret key, `private-key.json`, is never committed. Back it up and never put this folder online: anyone with that file can make free keys, and without it no new keys will work with the live site. |
| `test/` | Checks. Run `node --test` from the main folder after any change. |

## How the AI works

- It compares pairs of payments on vendor name, invoice number, amount, timing, payment rhythm, how unusual the amount is, and bank account.
- A statistical model (Fellegi-Sunter record linkage, fitted by expectation-maximisation) learns from each ledger how often those things match by coincidence, so a landlord's monthly rent teaches it that monthly rent is normal.
- "Paid twice" and "Not a duplicate" answers are fed back in. They are saved in the browser as row numbers and clue codes, never as ledger data.

## How well it works

Measured on 30 **invented** ledgers with known mistakes hidden inside:

| | Double payments found | Flags that were right |
|---|---|---|
| PaidTwice | 96% | 99% |
| Exact match on vendor, invoice and amount | 28% | 100% |

47,000 payments scan in about half a second on this laptop.

**It has not been run on a real company's ledger yet.** I wrote both the engine and the invented ledgers, so real results will be lower.

Known limits:

- A bill paid in two equal instalments under one invoice number looks the same as a double payment. Three or more monthly ones are recognised.
- Without an invoice number column, matches are listed for checking and not counted. In tests that surfaced 77% of double payments, and about 6 in 10 of the matches listed were right.
- The licence check runs in the browser, so a skilled person could bypass it.
