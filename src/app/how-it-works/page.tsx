/**
 * How it works: for engineers and the curious. A static page (prerendered at build time); the
 * latest eval results are read from evals/results/latest.json when the page is built.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Metadata } from "next";
import { cacheLife } from "next/cache";
import { BLOCKING_RULE_IDS, CALL_RULE_IDS, CHECK_ORDER, CHECK_QUESTIONS, LANE_POLICY_VERSION, REVIEW_RULE_IDS } from "@/lib/checks";
import { LANE_META } from "@/lib/domain/lanes";
import type { Lane } from "@/lib/domain/types";
import { DEFAULT_DAILY_BUDGET_USD, DEFAULT_REPLAY_AT_FRACTION } from "@/lib/platform/config";
import { MAX_ACTIVE_VISITOR_BILLS, RATE_LIMIT_RULES } from "@/lib/platform/limits";
import { formatEvalCell, summarizeEvalResults, type EvalResultsSummary } from "@/lib/ui/eval-results";
import { toneClassesForLane } from "@/lib/ui/format";

export const metadata: Metadata = { title: "How it works · Bill Bouncer" };

type LoadedEvalResults = { status: "missing" } | { status: "unreadable" } | { status: "ok"; summary: EvalResultsSummary };

async function loadLatestEvalResults(): Promise<LoadedEvalResults> {
  "use cache";
  cacheLife("max");
  const resultsPath = path.join(process.cwd(), "evals", "results", "latest.json");
  let text: string;
  try {
    text = await readFile(resultsPath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { status: "missing" };
    throw error;
  }
  try {
    return { status: "ok", summary: summarizeEvalResults(JSON.parse(text)) };
  } catch (error) {
    if (error instanceof SyntaxError) return { status: "unreadable" };
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Pipeline diagram
// ---------------------------------------------------------------------------

type StageKind = "guard" | "code" | "model";

const STAGE_STYLE: Record<StageKind, { box: string; tag: string; label: string }> = {
  guard: { box: "border-slate-200 bg-slate-50", tag: "bg-slate-200 text-slate-700", label: "guard" },
  code: { box: "border-teal-200 bg-teal-50/60", tag: "bg-teal-100 text-teal-800", label: "code" },
  model: { box: "border-violet-200 bg-violet-50/70", tag: "bg-violet-100 text-violet-800", label: "model" },
};

const PIPELINE: { kind: StageKind; title: string; detail: string }[] = [
  { kind: "guard", title: "Request guards", detail: "BotID, per-IP rate limit, daily $ cap / replay check" },
  { kind: "code", title: "1. Intake", detail: "PDF text layer (unpdf), hidden text, links, account numbers, sender" },
  { kind: "model", title: "2. Extractor", detail: "generateText + Output.object. NO tools. Reads the bill text as untrusted data" },
  { kind: "code", title: "3. Check engine", detail: "Nine checks + the lane function, with plain-English reasons and rule ids" },
  { kind: "model", title: "4. Agent", detail: "ToolLoopAgent. Sees ONLY typed fields + check results. Gated payment tool" },
  { kind: "code", title: "5. Re-check", detail: "A verified PO match may clear a PO hold; otherwise lanes only go up" },
  { kind: "guard", title: "Persist", detail: "Run + payment draft + audit, record spend, flush traces in after()" },
];

function PipelineDiagram() {
  return (
    <ol className="grid gap-2 md:grid-cols-7 md:gap-0" aria-label="The pipeline for one bill">
      {PIPELINE.map((stage, index) => {
        const style = STAGE_STYLE[stage.kind];
        return (
          <li key={stage.title} className="flex flex-col items-stretch md:flex-row md:items-center">
            <div className={`flex-1 rounded-xl border p-3 ${style.box}`}>
              <span className={`inline-block rounded px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide ${style.tag}`}>{style.label}</span>
              <p className="mt-1.5 text-sm font-semibold text-slate-900">{stage.title}</p>
              <p className="mt-1 text-xs leading-4 text-slate-600">{stage.detail}</p>
            </div>
            {index < PIPELINE.length - 1 ? (
              <span className="self-center py-0.5 text-slate-400 md:px-1 md:py-0" aria-hidden>
                <span className="md:hidden">↓</span>
                <span className="hidden md:inline">→</span>
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

// ---------------------------------------------------------------------------
// Lane rules
// ---------------------------------------------------------------------------

const LANE_RULES: { lane: Lane; when: string; rules: string[] }[] = [
  { lane: "person", when: "The bill can't be read (image-only, unreadable or too-large PDF).", rules: ["intake.needsPerson"] },
  {
    lane: "blocked",
    when: "Any blocking rule, or an unknown supplier together with a pay link, bank details or pressure.",
    rules: [...BLOCKING_RULE_IDS, "R-VENDOR-NEW + (R-LINK | bank details | R-PRESSURE)", "R-CALL-FRAUD (after a call-back)"],
  },
  { lane: "call", when: "Bank details changed or are new: verify at the number on file.", rules: [...CALL_RULE_IDS, "R-VENDOR-NEW (alone)"] },
  { lane: "review", when: "Something is off; the owner decides. R-PO-MISSING alone is a PO hold the agent may clear.", rules: [...REVIEW_RULE_IDS] },
  { lane: "ready", when: "Nothing fired. Batch tier under $500 with every check passing; individual otherwise (always over $2,500).", rules: [] },
];

const CHECK_RULES: Record<string, string> = {
  "known-supplier": "R-VENDOR-1 · R-VENDOR-NEW · R-LISTING",
  "sender-matches": "R-SENDER-1 · R-SENDER-LOOKALIKE · R-SENDER-UNKNOWN · R-SENDER-NONE",
  "bank-account-on-file": "R-BANK-1 · R-BANK-CHANGED · R-BANK-NEWVENDOR · R-BANK-REQUEST",
  "matches-order": "R-PO-1 · R-PO-RECURRING · R-PO-MATCHED · R-PO-OVER · R-PO-MISSING",
  "not-paid-before": "R-DUP-0 · R-DUP-INVOICE · R-DUP-AMOUNT",
  "math-adds-up": "R-MATH-1 · R-MATH-TOTAL",
  "no-hidden-text": "R-HIDDEN · R-AI-INSTRUCTIONS",
  "no-pay-link": "R-LINK",
  "no-pressure": "R-PRESSURE · R-BOSS",
};

const INVARIANTS = [
  "No code path moves real money. “Scheduled” is a record in a sandbox bank.",
  "The model that reads the bill has no tools. The model that has tools never sees the bill's text or its hidden text.",
  "Code decides the lane. The models can only make a bill look more suspicious, never less, except that a purchase-order match the code has verified can clear a “no PO” hold. Nothing clears a bank, sender, duplicate, hidden-text or fake-supplier block.",
  "A payment draft can only go to the bank account on file, for the verified amount. The owner's tap is cryptographically tied to exactly that card, and signing re-checks the supplier record and the lane.",
  "Suppliers are only ever contacted through the details on file. Nothing fetches a URL, and links in bills are never followed.",
  "Visitor input is never shown as HTML. Emails are our own escaped templates in sandboxed frames; PDFs are parsed on the server with size caps and timeouts.",
  "Bills visitors add belong to their session, are deleted after an hour, and stay out of traces.",
  "Spend is capped per run (steps, tokens), per visitor (rate limits) and per day (a public meter and replay mode), with the provider's own hard limit as a backstop.",
];

function SectionHeading({ id, children }: { id: string; children: string }) {
  return (
    <h2 id={id} className="mb-4 text-xl font-semibold tracking-tight text-slate-900">
      {children}
    </h2>
  );
}

async function EvalResultsSection() {
  const results = await loadLatestEvalResults();
  if (results.status !== "ok") {
    return (
      <p className="rounded-xl border border-dashed border-slate-300 bg-white p-5 text-sm text-slate-600">
        {results.status === "missing" ? (
          <>
            No eval results yet. Run <code className="rounded bg-slate-100 px-1.5 py-0.5">npm run eval</code> to produce results.
          </>
        ) : (
          <>
            <code className="rounded bg-slate-100 px-1.5 py-0.5">evals/results/latest.json</code> couldn&apos;t be read. Run{" "}
            <code className="rounded bg-slate-100 px-1.5 py-0.5">npm run eval</code> again.
          </>
        )}
      </p>
    );
  }
  const { facts, tables, notes } = results.summary;
  return (
    <div className="flex flex-col gap-5">
      {notes.map((note) => (
        <p key={note} className="rounded-xl border border-sky-200 bg-sky-50 p-4 text-sm leading-relaxed text-sky-900">
          {note}
        </p>
      ))}
      {facts.length > 0 ? (
        <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {facts.map((fact) => (
            <div key={fact.label} className="rounded-xl border border-slate-200 bg-white p-4">
              <dt className="text-xs text-slate-500">{fact.label}</dt>
              <dd className="mt-1 break-words text-sm font-semibold tabular-nums text-slate-900">{formatEvalCell(fact.value, fact.label)}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {tables.map((table) => (
        <div key={table.title} className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <caption className="px-4 pt-3 text-left text-sm font-semibold text-slate-900">{table.title}</caption>
            <thead className="text-xs text-slate-500">
              <tr>
                {table.rows.some((row) => row.label !== null) ? <th className="px-4 py-2 font-medium" /> : null}
                {table.columns.map((column) => (
                  <th key={column} className="px-4 py-2 font-medium">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {table.rows.map((row, index) => (
                <tr key={row.label ?? index} className="border-t border-slate-100">
                  {row.label !== null ? <th className="px-4 py-2 font-medium text-slate-800">{row.label}</th> : null}
                  {row.cells.map((cell, cellIndex) => (
                    <td key={table.columns[cellIndex]} className="px-4 py-2 text-slate-700">
                      {formatEvalCell(cell, table.columns[cellIndex])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}

const HOUR = 3600;

function describeLimit(kind: keyof typeof RATE_LIMIT_RULES): string {
  const rule = RATE_LIMIT_RULES[kind];
  return `${rule.tokens} per ${rule.windowSec >= 24 * HOUR ? "day" : "hour"}`;
}

export default function HowItWorksPage() {
  return (
    <div className="flex flex-col gap-12">
      <header>
        <p className="text-sm font-medium text-teal-700">How it works</p>
        <h1 className="mt-1 max-w-3xl text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">
          A scam invoice is a prompt injection with a bank account attached.
        </h1>
        <p className="mt-3 max-w-3xl text-base text-slate-600">
          So the controls you would want around any AI agent (injection containment, least-privilege tools, approvals bound to exact actions,
          spend caps, evals) are the product here, not add-ons. Each bill is one short request: the browser checks at most three at a time,
          so every run stays far under the serverless time limit.
        </p>
      </header>

      <section aria-labelledby="pipeline">
        <SectionHeading id="pipeline">One bill, one short run</SectionHeading>
        <PipelineDiagram />
      </section>

      <section aria-labelledby="split">
        <SectionHeading id="split">The two-model split</SectionHeading>
        <div className="grid gap-4 md:grid-cols-2">
          <div className="rounded-2xl border border-violet-200 bg-white p-5">
            <p className="text-sm font-semibold text-violet-800">The extractor reads, but can&apos;t act</p>
            <p className="mt-2 text-sm text-slate-700">
              It reads the scammer&apos;s words (the visible bill text, wrapped in delimiters and labelled untrusted) and returns a strict schema:
              supplier, invoice number, lines, totals, remit-to, and judgment flags. It has no tools, does not record its inputs in traces, and its
              strings are capped after parsing.
            </p>
          </div>
          <div className="rounded-2xl border border-teal-200 bg-white p-5">
            <p className="text-sm font-semibold text-teal-800">The agent acts, but never reads the bill</p>
            <p className="mt-2 text-sm text-slate-700">
              It gets the capped extraction as quoted data plus the check results, and can look up vendors, POs and past bills, propose a PO
              match (verified by code), ask the contact on file a question, file the bill, and queue a payment. The payment tool is gated by
              code: only a ready bill, the verified amount, the account on file, no existing draft.
            </p>
          </div>
        </div>
        <p className="mt-4 text-sm text-slate-600">No single model ever holds both untrusted text and a way to move money.</p>
      </section>

      <section aria-labelledby="lanes">
        <SectionHeading id="lanes">{`Lanes and rules (${LANE_POLICY_VERSION})`}</SectionHeading>
        <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Lane (checked in this order)</th>
                <th className="px-4 py-2.5 font-medium">When</th>
                <th className="px-4 py-2.5 font-medium">Rule ids</th>
              </tr>
            </thead>
            <tbody>
              {LANE_RULES.map((row) => {
                const tone = toneClassesForLane(row.lane);
                return (
                  <tr key={row.lane} className="border-t border-slate-100 align-top">
                    <td className="px-4 py-3">
                      <span className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${tone.badge}`}>
                        <span className={`size-1.5 rounded-full ${tone.dot}`} aria-hidden />
                        {LANE_META[row.lane].label}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-700">{row.when}</td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap gap-1">
                        {row.rules.length === 0 ? <span className="text-slate-400">none fired</span> : null}
                        {row.rules.map((rule) => (
                          <code key={rule} className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-700">
                            {rule}
                          </code>
                        ))}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="mt-4 overflow-x-auto rounded-2xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500">
              <tr>
                <th className="px-4 py-2.5 font-medium">Check</th>
                <th className="px-4 py-2.5 font-medium">Question the owner sees</th>
                <th className="px-4 py-2.5 font-medium">Rules</th>
              </tr>
            </thead>
            <tbody>
              {CHECK_ORDER.map((id) => (
                <tr key={id} className="border-t border-slate-100">
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-700">{id}</td>
                  <td className="px-4 py-2.5 text-slate-800">{CHECK_QUESTIONS[id]}</td>
                  <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{CHECK_RULES[id]}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="invariants">
        <SectionHeading id="invariants">Security invariants, in plain words</SectionHeading>
        <ol className="grid gap-3 md:grid-cols-2">
          {INVARIANTS.map((text, index) => (
            <li key={index} className="flex gap-3 rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
              <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-teal-700 text-xs font-semibold text-white tabular-nums">{index + 1}</span>
              <span>{text}</span>
            </li>
          ))}
        </ol>
      </section>

      <section aria-labelledby="spend">
        <SectionHeading id="spend">Spend controls</SectionHeading>
        <div className="grid gap-4 md:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
            <p className="font-semibold text-slate-900">Per run</p>
            <p className="mt-1">At most 10 agent steps, one tool call at a time, small output-token caps, low reasoning effort, no stored responses.</p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
            <p className="font-semibold text-slate-900">Per visitor</p>
            <p className="mt-1">
              Checks {describeLimit("run")}, added bills {describeLimit("custom")} (max {MAX_ACTIVE_VISITOR_BILLS} at once), signatures {describeLimit("sign")},
              calls {describeLimit("call")}. BotID on every POST in production.
            </p>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
            <p className="font-semibold text-slate-900">Per day</p>
            <p className="mt-1">
              A public meter against a daily cap (default ${DEFAULT_DAILY_BUDGET_USD.toFixed(2)}). From {Math.round(DEFAULT_REPLAY_AT_FRACTION * 100)}% the
              seeded bills replay their latest live run; at the cap, live runs stop. With no API key, a scripted assistant runs the real agent loop and tools for $0.
            </p>
          </div>
        </div>
      </section>

      <section aria-labelledby="evals">
        <SectionHeading id="evals">Eval results</SectionHeading>
        <p className="mb-4 max-w-3xl text-sm text-slate-600">
          40 labeled bills (legit, PO-matching puzzles, over-PO, bank changes, lookalike senders, duplicates, fake vendors, hidden instructions,
          boss urgency) and a clean month of 45 real-looking bills where any hold is a false hold. Ablations compare checks only, the model
          only, and both.
        </p>
        <EvalResultsSection />
      </section>
    </div>
  );
}
