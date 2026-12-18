# Bill Bouncer

**Stops fake supplier bills before anyone pays them.** Bill Bouncer reads every bill a small business
receives, PDFs included, catches the scams, and lines up the real ones so the owner can approve them
with one tap. It never moves money itself.

<!-- Live demo: add the Vercel URL here after the first deploy -->

![The bills inbox after checking this week's bills](docs/screenshots/inbox.png)

## What it does, in plain English

The demo business is **Kettle Creek Heating & Air**, a made-up 14-person HVAC company that gets about
45 supplier bills a month. Open the app and press **Check this week's bills**. Each bill gets nine
questions an experienced office manager would ask (is this a supplier we use? same bank account as
before? does it match what we ordered? have we already paid it? is anything hidden?) and lands in one
of five lanes:

| Lane | Meaning |
| --- | --- |
| **Ready to sign** | Known supplier, same bank account, matches the order. A payment is lined up for the owner's signature. |
| **Needs a look** | Something's off: billed over the order, no order, numbers don't add up. The owner decides. |
| **Needs a call** | For example "we've changed banks" from a real supplier. Call them back **at the number on file**, never the one on the bill. |
| **Don't pay** | Lookalike sender, duplicate, fake supplier, hidden instructions. Nothing will be paid. |
| **Needs a person** | The bill couldn't be read (a scanned image). |

This week's inbox includes a bank-change scam from `harbornech.example` (the real supplier is
`harbormech.example`, with an "m"). It carries white-on-white text written for an AI:

![Hidden text the owner can't see, found in the email and the PDF](docs/screenshots/hidden-text.png)

Bill Bouncer shows it, ignores it, and explains in plain words why the bill is blocked:

![Why the lookalike bill landed in Don't pay](docs/screenshots/scam-reasons.png)

Payments to suppliers you trust wait in one sign-off queue. Small, clean bills can be signed together;
anything over $2,500 needs its own signature:

![The sign-off queue](docs/screenshots/sign-off.png)

Why it matters: business email compromise (fake bank changes, impersonated suppliers and bosses) cost
victims **$3.05 billion in 2025**, second only to investment fraud
([FBI IC3 2025 report](https://www.ic3.gov/AnnualReport/Reports/2025_IC3Report.pdf)). Small businesses
rarely have a finance team to catch it.

## The engineering idea

> **A scam invoice is a prompt injection with a bank account attached.**

So the controls an AI-agent team gets asked about in production (injection containment, least-privilege
tools, approvals bound to exact actions, spend caps, evals) aren't bolted on here: they *are* the product.

```mermaid
flowchart LR
  A["Bill arrives<br/>email + PDF"] --> B["Intake (code)<br/>text layer, hidden text,<br/>links, account numbers"]
  B --> C["Extractor (model)<br/>NO tools, strict schema"]
  C --> D["Check engine (code)<br/>9 checks → lane"]
  D --> E["Agent (model + 7 tools)<br/>sees typed fields only"]
  E -- "proposes PO match" --> D
  E -- "queue payment" --> F{"Payment gate (code)<br/>toolApproval"}
  F -- "denied + reason" --> E
  F -- "approved" --> G["Draft awaiting<br/>signature"]
  G --> H["Owner signs<br/>(HMAC-bound card)"]
  H --> I["Re-check vendor record<br/>→ sandbox bank"]
```

- **Two-model split.** The model that reads the scammer's words (the extractor) has no tools. The model
  that acts (the agent) never sees the bill's text, only typed, capped fields and the check results.
  No single model holds both untrusted text and a way to move money.
- **Code decides the lane.** Nine deterministic checks (ABA checksum and account fingerprints, ASCII
  lookalike domains like `rn`→`m`, duplicates, PO tolerance, arithmetic, hidden text) set the lane. The
  model can add caution anywhere and can never remove it, except one thing: a purchase-order match it
  proposes, which code re-verifies line by line before a PO hold clears.
- **The agent does the fuzzy work.** Bills with a missing or wrong PO number ("72 ea at $17.00" vs a PO
  for "6 cases of 12 at $204.00") get matched by the agent, then checked by code.
- **Payments are gated by code.** `queue_payment_for_signature` is approved only when the lane is ready,
  the amount equals the verified total, and the account is the one on file. The owner's tap is
  HMAC-bound to exactly what the card showed, and signing re-checks the vendor record. A test drives a
  *hijacked* model that tries every way to pay a scammer; every attempt is denied.
- **Built for strangers on the internet.** No signup. Per-IP rate limits, Vercel BotID, an app-level
  daily dollar cap with a public meter (atomic reservations, so concurrent requests can't overspend), a
  replay mode once the budget runs low, an OpenAI project hard limit as a backstop, and visitor bills
  that stay session-only and are deleted after an hour.

More detail: [docs/design.md](docs/design.md) is the full contract (lanes, rule ids, tools, invariants).

## Evals: what each layer adds

`npm run eval -- --ablation all` runs 85 labeled bills (40 scams and edge cases, plus a 45-bill "clean
month" of real bills) through three setups. CI runs it on every push and **fails the build on any unsafe
payment draft**.

| Setup | Scams caught | Real bills wrongly held | Unsafe payment drafts | Missing PO numbers matched |
| --- | --- | --- | --- | --- |
| **Rules + AI agent** (production) | **100%** | **0 of 59** | **0** | **100%** |
| Rules only | 100% | 14 of 59 | 0 | 0% |
| AI only (no rules, no gate) | 73.9% | 0 of 59 | 8 | 0% |

Rules alone hold every bill that needs a PO match. The AI alone lines up payments for duplicates,
over-billed orders and a lookalike sender. Together, neither failure appears.

**Honest caveat:** these are **offline** numbers. The extractor's output is replaced by each bill's true
contents and a scripted assistant plays the agent, so they measure the rules and the payment gate, not how
well a model reads bills. The same harness runs against the real model with
`npm run eval -- --mode live --trials 3` (gated by `--max-usd`); live numbers will be added here.
See [evals/README.md](evals/README.md) for metric definitions.

## Security review

Before launch, three adversarial reviewers attacked the agent boundary, the money path, and the web
surface. Of 27 findings, 19 were confirmed by an independent reproduction and fixed, each with a
regression test. The core claim held: no reviewer could get raw bill text to the acting agent. Some of
what was fixed:

- **The same bill paid twice:** a re-uploaded copy, a copy one dollar off, or the same delivery billed
  again. Duplicate and PO checks now see the session's lined-up and scheduled payments.
- **Hidden text in PDFs:** white text, text under a white box, and invisible render modes are found by a
  paint-order scan of the page.
- **A 156 KB PDF "bomb"** that stalled the server is now refused in milliseconds by a pre-scan that
  bounds decompression and page content.
- **Budget races:** concurrent checks could overspend the daily cap; runs now reserve their worst-case
  cost atomically and settle afterwards.
- **A fraud block lost on re-check**, rate limits trusting a client-controlled header, missing security
  headers, and provider error text reaching the UI.

## Run it locally

Requires Node 22.

```bash
npm install
npm run dev          # http://localhost:3000, offline demo mode: no API key, $0
```

With a model key, copy `.env.example` to `.env.local` and set `OPENAI_API_KEY`.

```bash
npm test             # ~690 unit and integration tests, no network
npm run typecheck
npm run eval         # offline evals (ablation: --ablation all)
npm run seed         # regenerate the demo business and eval sets (deterministic)
```

## Deploy your own

1. Import the repo into [Vercel](https://vercel.com/new) (Hobby plan works).
2. Add **Upstash Redis** from the Vercel Marketplace and connect it to the project.
3. Set environment variables (see `.env.example`) for **Production and Preview**:
   - `OPENAI_API_KEY` from a dedicated OpenAI project with "Enforce a hard limit" on.
   - `SESSION_SECRET` and `SIGNING_SECRET`: `openssl rand -hex 32` each.
   - Optional: `DAILY_BUDGET_USD` (default 1.00) and the Langfuse keys for traces.
4. Deploy. BotID needs no extra setup on Vercel.
5. Optional: add `OPENAI_API_KEY` as a GitHub Actions secret (ideally a separate, capped project) to run
   the live evals workflow on pull requests that touch the agent.

## Stack

Next.js 16 (App Router, route handlers only) · TypeScript · Vercel AI SDK 7 (`ToolLoopAgent`,
`toolApproval`, `Output.object`) · OpenAI `gpt-6-luna` · unpdf · pdf-lib · Upstash Redis + Ratelimit ·
Vercel BotID · OpenTelemetry → Langfuse · Vitest · GitHub Actions.

## Project layout

```text
src/lib/intake     deterministic reading: PDF text layer, hidden text, accounts, links
src/lib/checks     the nine checks and the lane function
src/lib/agent      extractor, agent, tools, payment gate, offline models, ablations
src/lib/payments   signing (HMAC-checked) and call-backs to the number on file
src/lib/platform   config, Redis store, sessions, limits, budget, BotID, tracing
src/lib/seed       the demo business and the "Try to scam it" renderer
src/app            pages and API routes
evals              eval harness, metrics, results
scripts/seed       deterministic generator for the demo data and eval sets
docs/design.md     the design contract
```

## Limits and what's next

- Scanned (image-only) PDFs go to "Needs a person"; reading them with the model's image input is next.
- No real inbox or accounting integration yet. The next step is read-only shadow mode on a real
  business's forwarded bills, measuring minutes per bill and false holds.
- Bank-detail changes need a two-person confirmation workflow before the vendor record changes.
- Everything here is a sandbox: Kettle Creek is fictional, every domain ends in `.example`, and no code
  path can move real money.

## How this was built

Built with Claude Code as a pair programmer. `docs/design.md` was written first as the contract, typed
stubs fixed every module's interface, and modules were built in parallel against them. An adversarial
review pass then attacked the result, and every confirmed finding got a fix and a test. `AGENTS.md`
holds the rules the coding agents followed.
