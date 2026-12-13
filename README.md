# Payme

Payme pays a small business's supplier invoices in USDC (dollar invoices) or EURC (euro invoices) on [Arc](https://www.arc.io), Circle's stablecoin chain. Suppliers email invoices to the business's Payme address; an AI agent reads each one, checks it against what the owner has approved, and pays it, holds it until it is due, or asks the owner. The owner never hands over the money: it sits in a vault contract the owner's wallet controls, and the contract refuses any payment outside the rules the owner signed.

Every payment also has to explain itself. Before the vault pays, Payme stores a public record of the payment on [Walrus](https://www.walrus.xyz), and the vault won't pay without that record's ID. The agent's decision about each invoice is a public Walrus record too, and the invoice file itself is stored on Walrus encrypted with [Seal](https://github.com/MystenLabs/seal). Anyone holding an Arc transaction can check it at [/verify](https://payme.deplace.space/verify): who was paid, how much, under which rule, and why.

> **Status:** working end to end, with payments on **Arc testnet** and everything it stores on **Walrus mainnet**. It is not ready for real funds; see [Limits](#limits).

Hosted at [payme.deplace.space](https://payme.deplace.space). Try the [demo](https://payme.deplace.space/demo) without signing in: it uses synthetic invoices and scripted chat, and can't send payments. To see a real testnet payment checked against its Walrus records, open [this verification](https://payme.deplace.space/verify/0xe26d1cab3df48831f77eb94f7b13d34a19f055077047dae03461caf8af18904f).

## How it works

The public landing page is `/`. **Get started** and **Sign in** lead to `/login`; successful sign-in opens `/dashboard`, with first-time owners completing `/onboarding` first.

```
supplier ──email──▶ Cloudflare Email Routing ──▶ email Worker ──▶ Payme
                                                                  │
                              invoice file ──encrypted (Seal)──▶ Walrus
                                    agent reads the invoice (LLM) │
                                    hard checks in code           │
                                    decision: pay · hold · ask ──▶ Walrus (public decision record)
                                                                  │
                                    payment record ─────────────▶ Walrus (public)
                                                                  ▼
            owner's dashboard ◀── conversation ── vault contract on Arc ──▶ supplier paid in USDC or EURC
                                                  (pays only with a record ID,
                                                   and emits it in the Paid event)
```

1. **Setup.** The owner signs in with an email code. Circle creates the owner a wallet, and Payme creates a fresh **vault** for the business: a contract the owner's wallet owns, with a total spending cap.
2. **Rules.** For each supplier, the owner signs a rule in their wallet: pay this address, up to this much per week or month (or once), until this date. Payme's agent submits the signed rule; the contract checks the signature is the owner's.
3. **Invoices.** Invoices arrive by email (or upload). Payme stores the file on Walrus, encrypted with Seal, and the agent reads it, extracting the supplier, payout address, invoice number, amount, currency and due date.
4. **Checks.** Code, not the model, checks the invoice: a known supplier, the approved address, no change of payment details, no text aimed at the agent, a rule in force, currency, budget left this period, the vault's cap and balance, not already paid, and a waiting period for addresses the vault has never paid.
5. **Decision.** The model chooses **pay**, **hold** (until the due date or until a new address clears), or **ask**, with one sentence of reasoning. It can be stricter than the checks but never looser: a failed check always becomes *ask*. If the model is unavailable, coded rules decide. The decision, with every check and the invoice's SHA-256, goes to Walrus as a public **decision record**.
6. **Payment.** Just before paying, Payme writes a **payment record** to Walrus: the vault, rule, supplier, token, amount, who authorised it, and a pointer to the decision record. The agent's Circle wallet then calls the vault's `pay` with that record's Walrus blob ID. The vault refuses a payment without one (`MissingRecord`) and puts the ID in its `Paid` event, so the record is tied to the payment on chain. A scheduler pays held invoices when they come due.
7. **Verification.** [/verify](https://payme.deplace.space/verify) takes an Arc transaction hash, reads the vault's `Paid` event, fetches the record it names from a Walrus aggregator, and compares them field by field. It only vouches for vaults Payme created and payments Payme's agent sent. It links the decision record and the encrypted invoice on Walrus, and checks a copy of the invoice against the record's SHA-256 in the browser, without uploading it.
8. **The workspace.** Three separate tabs: **Dashboard** for balances, confirmed-payment charts, searchable invoice history, CSV export, funding and supplier rules; **Chat** for typed conversations with Payme and invoice approvals; **Emails** for received messages and attachments. For an *ask*, the owner can approve (sign a one-off rule for exactly that invoice, after which the agent pays it) or reject. The owner opens an invoice's original file through Payme, which decrypts the Walrus copy for them.
9. **Funding.** Dashboard **Manage funds** shows the owner's USDC/EURC balances and address, with **Add to vault** and **Withdraw** confirmed in Circle's window.

Typed chat uses the existing OpenRouter configuration and saves conversations per business. It explains and suggests next steps; typed messages do not execute payments or approve rules.

## What goes on Walrus

| | Public? | Contents |
|---|---|---|
| **Invoice file** | Encrypted with Seal | The PDF or image as received. Only Payme's server, holding the publication's publisher capability, can decrypt it, and it does so only for the signed-in owner. |
| **Decision record** | Public JSON | When and how the invoice arrived, the invoice's dates, currency, total and payout address, each check and its result, the decision with a reason in Payme's own words, the invoice's SHA-256 and the encrypted file's Walrus ID. |
| **Payment record** | Public JSON | Chain, vault, rule, invoice ID, the supplier's wallet, token and amount, who authorised the payment, and the IDs of the decision record and the invoice. Its blob ID is the `record` the vault requires. |

Records never contain the business's name, the supplier's name, the invoice number, any email address, or file paths, so they don't reveal who the business buys from. The model's own sentence about an invoice is shown only to the owner, since it can repeat the items or the agreed terms; the public reason is Payme's fixed wording. Where a failed check would quote the invoice's own words (bank details, text aimed at the agent), the public record says what was found and the words stay in the encrypted file. Anyone holding the invoice can still check it against the record's SHA-256.

Payme writes through the [Morse SDK](https://www.npmjs.com/package/@arcadiasystems/morse-sdk) for Walrus and Seal: one publication with two collections, `invoices` (encrypted) and `records` (public). The details that keep this dependable:

- **No payment without a record, but no invoice waits on Walrus.** If storing the invoice or its decision fails, the agent still decides and the receipt says what couldn't be stored. Payment is different: the vault itself refuses one without a record.
- **One write at a time.** All writes spend from one Sui key, and two transactions using the same coin at once can lock it for an epoch. Writes go through a queue in each process and a lock file shared by the web server and the scheduler.
- **No paying twice for storage.** A record written for an attempt is kept under a key, so the scheduler's retry of an unpaid invoice reuses it instead of buying new storage.
- **Short retries for network blips only.** DNS misses, dropped connections and busy Sui or Seal nodes are retried; anything else fails at once.
- **Its own Seal key server on mainnet.** The public ones there each need an account with their operator, so Payme runs Mysten's `key-server` itself. It's registered on Sui, only Payme's server can reach it, and it answers for Morse's package only. Morse's contract on Sui still decides who may unlock a file: a wallet without Payme's publisher capability is refused.

## Safety model

- **The business keeps custody.** Payme never holds customer funds. The vault belongs to the owner's wallet; Payme's agent can only pay within rules that wallet signed.
- **The contract is the limit, not the prompt.** Each payment must go to the rule's address, fit the rule's budget for the period and the vault's cap, arrive while the rule and vault are live, use an invoice that has not been paid, and carry a Walrus record ID. Anything else reverts with a named reason.
- **New addresses wait.** An address the vault has never paid cannot be paid for 24 hours, which blunts the "our bank details changed" fraud.
- **Untrusted input stays untrusted.** Invoices and emails are data. Text in them aimed at the agent is reported and blocks payment.
- **Every payment can be checked by anyone.** The Arc transaction leads to its Walrus payment record, which leads to the decision record and the encrypted invoice.

## Repository layout

| Path | What it is |
|---|---|
| `contracts/` | `PayerVault` (owner-signed rules, budgets, cap, expiry, pay-once, new-address delay, required Walrus record) and `VaultFactory` (one vault per business) |
| `src/agent/` | The agent: reading invoices, checks, decisions, payment, and the Walrus records (`records.ts`, `walrus-intake.ts`) |
| `src/walrus*.ts` | Walrus and Seal storage through Morse, the write queue and lock, write-once keys, retries, and blob ID conversion to and from `bytes32` |
| `src/web/` | Server code for the app: sessions, Circle user wallets, approvals, email intake, scheduler, payment verification |
| `src/` | Shared clients for Arc, Circle and OpenRouter, and owner-signed rules (EIP-712) |
| `app/` | The Next.js web app and its API routes, including `/verify` |
| `workers/email/` | Cloudflare Email Worker that hands incoming mail to Payme |
| `scripts/` | Deploy the contracts, set up Circle wallets, set up Walrus storage, run the scheduler, run the agent on one file |
| `test/` | Contract tests (Solidity) and agent tests (Node) |
| `deployments/` | Addresses of the deployed contracts |

## What it uses

- **Arc testnet** for settlement; USDC and EURC through their ERC-20 interfaces (6 decimals). Each rule names the token it pays in; a EUR invoice is paid in EURC and a USD invoice in USDC. Payme never converts between them (vault v4, factory `0xd04314ccda75cb3038d6166ab33a92610ff24942`; businesses on an older vault are offered a move).
- **Walrus mainnet** for the invoice files and records, **Seal** for encrypting invoices, **Sui mainnet** for their transactions (SUI pays gas, WAL pays storage), through the **Morse SDK**, `@mysten/walrus` and `@mysten/seal`. A new setup starts on testnet.
- **Circle Wallets:** user-controlled wallets for owners (email sign-in, signing rules), a developer-controlled wallet for the agent.
- **OpenRouter** for the model (default `anthropic/claude-sonnet-5.5`, configurable).
- **Next.js 16**, **viem**, **Hardhat 3** for the contracts.
- **Cloudflare** Email Routing, an Email Worker, and a tunnel for receiving email.

## Setup

Requirements: Node.js 24 or later (scripts run TypeScript directly), accounts with Circle (developer console) and OpenRouter, and, for email, a domain on Cloudflare.

```bash
npm install
cp .env.example .env    # then fill it in; every setting is explained in the file
npm test                # contract and agent tests
```

1. **Contracts.** Fund `DEPLOYER_ADDRESS` with testnet USDC from [faucet.circle.com](https://faucet.circle.com), then run `npm run deploy:testnet`. It deploys the factory and writes its address to `deployments/arc-testnet.json`. (The address of an existing deployment is already there.)
2. **Agent wallet.** With `CIRCLE_API_KEY` set, run `npm run circle:setup`. It registers the Circle entity secret (keep the recovery file it writes to `secrets/`), creates the agent's wallet, and funds it with testnet gas.
3. **Walrus storage.** Run `npm run walrus:setup`. The first run creates a Sui key, adds it to `.env` as `MORSE_PRIVATE_KEY` and prints its address. Send that address testnet SUI (for gas) and WAL (for storage), then run it again: it creates the Morse publication and its `invoices` and `records` collections and writes their IDs to `.env`. Each environment needs its own key and publication. `MORSE_EPOCHS` sets how many Walrus epochs each upload buys (one testnet epoch is a day; the default is 35). To store on mainnet instead, paid for in real SUI and WAL, run `npm run walrus:setup -- mainnet`, register a Seal key server with `npm run seal:register` (the steps are at the top of `scripts/seal-register.ts`), and set `WALRUS_NETWORK=mainnet`.
4. **Owner sign-in.** In the Circle console, enable **email** under Wallets → User Controlled → Configurator, configure SMTP for the sign-in emails, and copy the App ID to `NEXT_PUBLIC_CIRCLE_APP_ID`. SMTP credentials belong in Circle's console, not in the repository.
5. **Run it.**

   ```bash
   npm run dev                       # compiles the contracts, then the app on http://localhost:3000
   npm run scheduler                 # pays held and approved invoices when due; leave it running
   ```

For production, build with `npm run build` and serve with `npm start`, and run the scheduler as a long-running service (or call `/api/cron/scheduler` with `CRON_SECRET` from a cron job). Set `SITE_URL` to the site's public address.

## Receiving invoices by email

Each business has an address of the form `<business-name>-<key>@<INBOUND_DOMAIN>`, shown on its dashboard.

1. Put the domain on Cloudflare and set `INBOUND_DOMAIN` (for example `invoices.example.com`).
2. Make the app reachable at a public HTTPS address (for example a Cloudflare tunnel). Only `/api/inbound/email` needs to be public for email.
3. Deploy the Worker from `workers/email/`: set `WEBHOOK_URL` in `wrangler.toml` to that public address, then `npx wrangler deploy`, and set its secrets: `WEBHOOK_SECRET` (the same value as `INBOUND_WEBHOOK_SECRET`) and `FALLBACK_ADDRESS` (a verified Email Routing destination that receives mail if Payme is unreachable).
4. In Cloudflare **Email Routing**, add the subdomain, and set its **catch-all** rule to **Send to a Worker** → `payer-email`.

The Worker passes each raw email to Payme, which keeps the invoice attachments (PDFs, or scans and text files when there is no PDF), ignores spam and duplicates, and queues them for the agent, up to 20 emailed invoices a day per business. Uploads on the dashboard have their own limit of 20 a day. Postmark is supported as an alternative (`/api/inbound/postmark`, see `.env.example`).

## Tests

```bash
npm test               # both suites
npx hardhat test solidity
npm run test:agent
```

The contract tests cover every refusal (including a payment without a Walrus record), signatures (forged, altered, reused, wrong vault, smart-account owners), budgets per period, and a fuzz test that a period's payments never exceed its budget. The agent tests cover the checks, the coded decisions, waiting for new addresses and due dates, email parsing, and the Walrus side: what records contain and leave out, blob ID conversion, the write queue and lock, write-once reuse, retries, storage at intake, and /verify matching a record to a payment.

Latest verification: **13 December 2026**, the Linux production build, **40 contract tests and 242 agent tests** passed, and /verify matched a hosted test payment whose invoice, decision and payment record are all on Walrus mainnet.

## Limits

- **Payments are on testnet only.** Contracts have not been independently reviewed; do not use real funds. Only the storage is on a main network, and Payme pays for it.
- **Walrus storage is rented.** Each upload buys a fixed time, about two years on mainnet (53 epochs, the most Walrus sells at once) and 35 days by default on testnet, and Morse stores blobs as deletable. A record that expires or is deleted shows as missing on /verify; the payment on Arc stays. Renewing storage for older records is not built yet.
- **One key decrypts invoices.** Seal access is through Payme's publisher capability, so owners open their invoices through Payme rather than with their own key. On mainnet Payme also runs the only key server; if its seed were lost, the copies on Walrus could not be opened.
- **File storage.** Businesses, decisions and the email queue are files under `data/` and `receipts/` on one server. A database is needed before more than a few businesses.
- **One server process.** Rate limits and sign-in state live in memory.
- **Invoice authenticity.** An approved payout address constrains where funds can go; it does not prove that an email is a genuine supplier obligation. Sender/business verification remains needed.
- **Payouts are USDC or EURC on Arc** only, to suppliers with a wallet. Converting between them and paying bank accounts are not built.

## License

MIT. See [LICENSE](LICENSE).
