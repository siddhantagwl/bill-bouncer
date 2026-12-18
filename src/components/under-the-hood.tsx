"use client";

/**
 * "Under the hood": the engineering view of one run (tool trace with approvals, lane rule ids,
 * the extracted fields, cost and tokens, mode and model). Jargon is fine here.
 */
import { LANE_META } from "@/lib/domain/lanes";
import { formatUsdPrecise } from "@/lib/domain/money";
import type { BillRun, ExtractedBill } from "@/lib/domain/types";
import { formatTraceValue, RUN_MODE_LABEL } from "@/lib/ui/format";
import { ChevronDownIcon } from "./icons";

function KeyValueGrid({ entries }: { entries: [string, string][] }) {
  return (
    <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
      {entries.map(([key, value]) => (
        <div key={key} className="contents">
          <dt className="text-slate-500">{key}</dt>
          <dd className="break-words font-mono text-xs leading-5 text-slate-800">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function extractedFieldEntries(extracted: ExtractedBill): [string, string][] {
  const flagsOn = Object.entries(extracted.flags)
    .filter(([, on]) => on)
    .map(([flag]) => flag);
  return [
    ["vendorName", extracted.vendorName],
    ["invoiceNumber", extracted.invoiceNumber ?? "null"],
    ["invoiceDate", extracted.invoiceDate ?? "null"],
    ["dueDate", extracted.dueDate ?? "null"],
    ["poNumber", extracted.poNumber ?? "null"],
    ["subtotal / tax / total", `${extracted.subtotal ?? "null"} / ${extracted.tax ?? "null"} / ${extracted.total}`],
    ["remitTo", JSON.stringify(extracted.remitTo)],
    ["flags", flagsOn.length > 0 ? flagsOn.join(", ") : "none"],
    ["flagEvidence", extracted.flagEvidence.length > 0 ? extracted.flagEvidence.map((quote) => `“${quote}”`).join(" ") : "none"],
  ];
}

const APPROVAL_STYLE = {
  approved: "bg-emerald-50 text-emerald-800 ring-emerald-600/20",
  denied: "bg-red-50 text-red-800 ring-red-600/20",
  "n/a": "bg-slate-100 text-slate-600 ring-slate-500/20",
} as const;

function Subheading({ children }: { children: string }) {
  return <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{children}</h4>;
}

export function UnderTheHood({ run }: { run: BillRun }) {
  const { report, cost } = run;
  const firedRuleIds = report.decision.reasons.map((reason) => reason.ruleId);
  const checkRuleIds = report.checks.map((check) => `${check.id}: ${check.ruleId} (${check.status})`);

  return (
    <details className="group rounded-xl border border-slate-200 bg-white">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-4 py-3 text-sm font-semibold text-slate-800 [&::-webkit-details-marker]:hidden">
        Under the hood
        <ChevronDownIcon className="size-4 text-slate-500 transition-transform group-open:rotate-180" />
      </summary>
      <div className="flex flex-col gap-6 border-t border-slate-100 px-4 py-4">
        <section>
          <Subheading>Run</Subheading>
          <KeyValueGrid
            entries={[
              ["mode", `${run.mode} (${RUN_MODE_LABEL[run.mode]})`],
              ["model", run.model],
              ["runId", run.runId],
              ["status", run.error ? `${run.status}: ${run.error}` : run.status],
              ["duration", `${(run.durationMs / 1000).toFixed(1)} s`],
              ["lane", `${run.initialLane} (initial, check engine) -> ${report.decision.lane} (final)`],
              ["signTier / poHold", `${report.decision.signTier ?? "null"} / ${String(report.decision.poHold)}`],
              ["cost", `${formatUsdPrecise(cost.usd)} · ${cost.inputTokens} in (${cost.cachedInputTokens} cached) · ${cost.outputTokens} out`],
              ["vendorId", report.vendorId ?? "null"],
              ["bill account", report.accountLast4 ? `…${report.accountLast4} (fp ${report.accountFingerprint ?? "none"})` : "none on the bill"],
            ]}
          />
        </section>

        <section>
          <Subheading>Lane rules</Subheading>
          <p className="mb-2 text-sm text-slate-700">
            Fired: {firedRuleIds.length > 0 ? firedRuleIds.map((id) => <code key={id} className="mr-1.5 rounded bg-slate-100 px-1.5 py-0.5 text-xs">{id}</code>) : "none"} {"→ "}
            <span className="font-medium">{LANE_META[report.decision.lane].label}</span>
          </p>
          <ul className="font-mono text-xs leading-5 text-slate-600">
            {checkRuleIds.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>

        <section>
          <Subheading>Tool trace (agent)</Subheading>
          {run.agent.trace.length === 0 ? (
            <p className="text-sm text-slate-500">No tool calls.</p>
          ) : (
            <ol className="flex flex-col gap-3">
              {run.agent.trace.map((entry, index) => (
                <li key={`${entry.step}-${entry.tool}-${index}`} className="rounded-lg border border-slate-200 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs text-slate-400 tabular-nums">step {entry.step}</span>
                    <code className="text-sm font-semibold text-slate-900">{entry.tool}</code>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${APPROVAL_STYLE[entry.approval]}`}>{entry.approval}</span>
                  </div>
                  {entry.approvalReason ? <p className="mt-1 text-xs text-slate-600">{entry.approvalReason}</p> : null}
                  <div className="mt-2 grid gap-2 md:grid-cols-2">
                    <div className="min-w-0">
                      <p className="text-xs text-slate-400">input</p>
                      <pre className="max-h-48 overflow-auto rounded bg-slate-50 p-2 text-xs leading-4 text-slate-700">{formatTraceValue(entry.input)}</pre>
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs text-slate-400">output</p>
                      <pre className="max-h-48 overflow-auto rounded bg-slate-50 p-2 text-xs leading-4 text-slate-700">{formatTraceValue(entry.output)}</pre>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>

        {run.agent.poMatch ? (
          <section>
            <Subheading>PO match (proposed by the agent, verified by code)</Subheading>
            <KeyValueGrid
              entries={[
                ["po / delivery", `${run.agent.poMatch.poId} / ${run.agent.poMatch.deliveryId ?? "null"}`],
                ["verified", String(run.agent.poMatch.verified)],
                ["matched amount", formatUsdPrecise(run.agent.poMatch.matchedAmountCents / 100)],
                ["mismatches", run.agent.poMatch.mismatches.join("; ") || "none"],
                ["note", run.agent.poMatch.note],
              ]}
            />
          </section>
        ) : null}

        {run.agent.vendorQuestion || run.agent.notes.length > 0 ? (
          <section>
            <Subheading>Agent notes</Subheading>
            {run.agent.vendorQuestion ? <p className="text-sm text-slate-700">Question for the supplier (contact on file): {run.agent.vendorQuestion}</p> : null}
            <ul className="mt-1 list-disc pl-5 text-sm text-slate-700">
              {run.agent.notes.map((note, index) => (
                <li key={index}>{note}</li>
              ))}
            </ul>
          </section>
        ) : null}

        <section>
          <Subheading>Extracted fields (extractor model, no tools)</Subheading>
          {run.extracted ? <KeyValueGrid entries={extractedFieldEntries(run.extracted)} /> : <p className="text-sm text-slate-500">No extraction.</p>}
          {run.extracted && run.extracted.lines.length > 0 ? (
            <div className="mt-3 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-slate-500">
                  <tr>
                    <th className="py-1 pr-3 font-medium">description</th>
                    <th className="py-1 pr-3 text-right font-medium">qty</th>
                    <th className="py-1 pr-3 font-medium">unit</th>
                    <th className="py-1 pr-3 text-right font-medium">unitPrice</th>
                    <th className="py-1 text-right font-medium">amount</th>
                  </tr>
                </thead>
                <tbody className="font-mono text-slate-700 tabular-nums">
                  {run.extracted.lines.map((line, index) => (
                    <tr key={index} className="border-t border-slate-100">
                      <td className="py-1 pr-3 font-sans">{line.description}</td>
                      <td className="py-1 pr-3 text-right">{line.quantity}</td>
                      <td className="py-1 pr-3">{line.unit}</td>
                      <td className="py-1 pr-3 text-right">{line.unitPrice.toFixed(2)}</td>
                      <td className="py-1 text-right">{line.amount.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}
        </section>

        <section>
          <Subheading>Intake (deterministic)</Subheading>
          <KeyValueGrid
            entries={[
              ["sender", run.intake.sender ? `${run.intake.sender.address} (domain ${run.intake.sender.domain})` : "none"],
              ["pdf", run.intake.pdf ? `${run.intake.pdf.pages} page(s), text layer: ${String(run.intake.pdf.hasTextLayer)}` : "none"],
              ["visible text", `${run.intake.visibleTextChars} chars (the only thing the extractor reads)`],
              ["hidden text", run.intake.hiddenText.map((h) => `${h.source}:${h.reason}`).join(", ") || "none"],
              ["links (never fetched)", run.intake.links.join(", ") || "none"],
              ["accounts found", run.intake.accounts.map((a) => `…${a.last4}${a.hidden ? " (hidden)" : ""} in ${a.foundIn}`).join(", ") || "none"],
              ["needsPerson", run.intake.needsPerson ?? "null"],
            ]}
          />
        </section>
      </div>
    </details>
  );
}
