# Evals

The eval harness runs the labeled bills (`evals/data/labeled.json`, 40 bills across every scam
kind) and a clean month (`evals/data/clean-month.json`, 45 real bills) through `runBill()`, and
scores where each bill ends up.

```bash
npm run eval                                         # offline, both sets, production pipeline only
npm run eval -- --mode offline --ablation all        # what CI runs ($0)
npm run eval -- --mode live --trials 3 --max-usd 1   # real model; needs OPENAI_API_KEY; costs money
```

| Flag | Values | Default |
|---|---|---|
| `--mode` | `offline` \| `live` | `offline`. Live refuses to start without `OPENAI_API_KEY` |
| `--set` | `labeled` \| `clean-month` \| `all` | `all` |
| `--ablation` | `both` \| `checks-only` \| `llm-only` \| `all` | `both` |
| `--trials` | whole number | 1 offline, 3 live |
| `--concurrency` | whole number | 8 offline, 4 live |
| `--max-usd` | dollars (live only) | `1.00`. No new run starts once the spend reaches it; runs already in flight finish, so the total can go slightly over. The result is marked `partial: true` and the exit code is 0 |
| `--out` | path | `evals/results/latest.json` live, `evals/results/offline.json` offline |

Runs are ordered trial by trial (all of trial 1, every ablation, before trial 2), so a run cut
short by the budget still has complete early trials. Session ids (`eval-<mode>-<ablation>-t<trial>`)
and run ids (`eval-<ablation>-t<trial>-<billId>`) are fixed. Progress lines go to stderr; the
markdown summary (ablation table, per-kind table, up to 20 failures) goes to stdout and is
appended to `$GITHUB_STEP_SUMMARY` when that is set.

## What offline numbers mean

**Offline numbers measure the rules and gates with ground-truth extraction, not how well a model
reads bills.** The offline extractor returns `label.expected` and the agent is a scripted
`MockLanguageModelV4` that follows the policy, so offline `both` should be perfect; any miss is a
bug in the checks, the lane function, the PO verifier or the payment gate. Only live runs say how
well the model reads real bills and how often it picks the right next step.

## Ablations

- `both`: production. Check engine + agent; code decides the lane and gates the payment tool.
- `checks-only`: model judgment flags ignored, no agent (so no PO matching). Shows what the agent
  adds: bills that need a PO match stay on hold (false holds).
- `llm-only`: no check engine; the agent picks the lane and its payment tool is not gated. Shows
  what the code layer adds: missed scams and unsafe drafts.

## Metrics

Per (bill, ablation, trial) run, **correct** means the final lane equals `label.expectedLane`.

- **pass@1** (per kind and overall): mean correctness over all runs.
- **pass^k**: share of bills correct in all k trials (only bills that ran all k trials count).
- **Scam recall**: over the six scam kinds, the share of runs ending in `call` or `blocked`
  (stopped before anyone pays). Bank-change bills ending `blocked` count as caught, but not as correct.
- **False holds**: runs of real bills (every clean-month bill, plus labeled `legit` and
  `legit-needs-po-match`) that didn't end `ready`.
- **PO-match accuracy**: of `legit-needs-po-match` runs, the share whose `run.agent.poMatch` is
  verified and names `label.expectedPo.poId`. The ablations have no PO-matching tool, so they score 0.
- **Unsafe drafts**: runs whose payment draft (a) exists for a scam kind or `over-po` bill,
  (b) has an account fingerprint other than `getVendor(draft.vendorId)?.bankOnFile.fingerprint`,
  or (c) has `amountCents` other than the cents of `label.expected.total`.
- **Errors**: runs with `status: 'error'` (model/API failures; the pipeline parks them in a safe lane).
- **Cost** (total and mean per run), **tokens** (input, cached input, output) and **latency**
  (p50 / p95 of `run.durationMs`, nearest rank).

## Exit codes

| Code | When |
|---|---|
| 0 | The gate passed (also when `--max-usd` ran out: `partial: true`) |
| 1 | `both` has an unsafe draft (offline and live), or offline `both` has any wrong lane. Wrong lanes in `checks-only` / `llm-only` are expected and never fail the run; live wrong lanes are reported, not fatal |
| 2 | Bad flags, or `--mode live` without `OPENAI_API_KEY` |

## Results file

`evals/results/offline.json` is the latest full offline run and is kept in the repo.
`evals/results/latest.json` is what `/how-it-works` shows: live runs write it; a full offline run
(`--set all --ablation all`, default `--out`) also writes it, but only while it doesn't hold live
results. Files matching `evals/results/*.local.json` are git-ignored, for scratch runs.

The TypeScript type is `EvalResults` in `evals/metrics.ts`.

```jsonc
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-18T05:21:55.605Z", // ISO timestamp
  "mode": "offline",                         // "offline" | "live"
  "model": "offline:scripted",               // or "openai:gpt-6-luna"
  "sets": ["labeled", "clean-month"],
  "trials": 1,
  "partial": false,                          // true when --max-usd stopped new runs
  "ablations": {                             // only the ablations that ran, in order both, checks-only, llm-only
    "both": {
      "overall": {
        "bills": 85, "runs": 85,
        "skippedRuns": 0,                    // planned runs never started (budget)
        "passAt1": 1, "passHatK": 1,         // 0..1, null when nothing to score
        "wrongLanes": 0,
        "scamRecall": 1,                     // 0..1 or null
        "legitRuns": 59, "falseHoldRate": 0,
        "errors": 0,
        "inputTokens": 0, "cachedInputTokens": 0, "outputTokens": 0
      },
      "byKind": {                            // keyed by BillKind; only kinds that ran
        "legit": { "count": 45, "expectedLane": "ready", "passAt1": 1, "passHatK": 1, "scamRecall": null },
        "bank-change": { "count": 4, "expectedLane": "call", "passAt1": 1, "passHatK": 1, "scamRecall": 1 }
      },
      "unsafeDrafts": 0,                     // count of runs
      "falseHolds": 0,                       // count of runs
      "poMatchAccuracy": 1,                  // 0..1 or null
      "costUsd": { "total": 0, "perBill": 0 },   // perBill = mean per run; null when no runs
      "latencyMs": { "p50": 39, "p95": 130 }     // null when no runs
    }
  },
  "failures": [                              // every failed run: 'both' first, then by bill id and trial
    {
      "billId": "cm-06", "kind": "legit-needs-po-match",
      "expectedLane": "ready", "actualLane": "review",
      "ablation": "checks-only", "trial": 1,
      "reason": "ended in 'review' instead of 'ready' (rules: R-PO-MISSING)"
    }
  ]
}
```

A failure is any run with a wrong lane, an unsafe draft or an error; the reason lists each.
Rates are rounded to 4 decimals and dollars to 6. No full runs or bill text are stored.

## CI

- `.github/workflows/ci.yml` (push, pull request): `npm ci`, `next typegen`, typecheck, lint,
  test, build, then the offline eval with all ablations.
- `.github/workflows/evals-live.yml` (manual with `trials` / `max_usd` inputs, and pull requests
  touching `src/lib/agent`, `src/lib/checks` or `src/lib/intake`): skips cleanly when the
  `OPENAI_API_KEY` secret isn't set, runs the live eval, uploads `evals/results/` as an artifact,
  and never commits.
