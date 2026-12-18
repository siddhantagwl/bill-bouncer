"use client";

/**
 * One bill on the inbox: who sent it, the amount, the lane (or live progress while it is being
 * checked), the assistant's one-line summary and the nine-question checklist. The card keeps the
 * same size from "waiting" to "done", so nothing jumps while bills are checked.
 */
import { formatCents } from "@/lib/domain/money";
import type { BillRun, InboxItem } from "@/lib/domain/types";
import {
  buildChecklistRows,
  CHECK_PROGRESS_LABEL,
  CHECK_PROGRESS_STEPS,
  describeBillSource,
  formatDateTime,
  progressStepIndex,
  toneClassesForLane,
  type CheckProgress,
} from "@/lib/ui/format";
import { ChevronRightIcon } from "./icons";
import { CheckStatusIcon, LaneBadge } from "./ui";

function ProgressSteps({ progress }: { progress: CheckProgress }) {
  const current = progressStepIndex(progress);
  return (
    <div className="flex h-7 items-center gap-2" role="status" aria-live="polite">
      <ol className="flex items-center gap-1" aria-hidden>
        {CHECK_PROGRESS_STEPS.map((step, index) => (
          <li
            key={step}
            className={`h-1.5 w-6 rounded-full transition-colors ${
              progress === "failed" && index === current
                ? "bg-red-400"
                : index < current || (index === current && progress === "done")
                  ? "bg-teal-600"
                  : index === current
                    ? "animate-pulse bg-teal-400"
                    : "bg-slate-200"
            }`}
          />
        ))}
      </ol>
      <span className={`text-sm font-medium ${progress === "failed" ? "text-red-700" : "text-teal-800"}`}>{CHECK_PROGRESS_LABEL[progress]}</span>
    </div>
  );
}

function CardStatus({ run, progress }: { run: BillRun | undefined; progress: CheckProgress | undefined }) {
  if (progress && progress !== "done") return <ProgressSteps progress={progress} />;
  if (run) {
    return (
      <div className="flex h-7 items-center gap-2">
        <LaneBadge lane={run.report.decision.lane} />
        {run.report.decision.lane === "ready" && run.report.decision.signTier === "individual" ? (
          <span className="text-xs text-slate-500">needs its own signature</span>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex h-7 items-center">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-sm font-medium text-slate-600">Not checked yet</span>
    </div>
  );
}

function summaryText(run: BillRun | undefined, progress: CheckProgress | undefined): string {
  if (progress === "waiting") return "Waiting for a free slot. Bills are checked three at a time.";
  if (progress === "reading") return "Reading the email and the attached bill…";
  if (progress === "checking") return "Checking the supplier, the bank account, the order and past payments…";
  if (progress === "failed" && !run) return "We couldn't check this bill. You can try again.";
  if (run) return run.agent.summary || "Checked.";
  return "Press “Check this week’s bills” to run the nine checks below.";
}

export function BillCard({
  item,
  run,
  progress,
  onOpen,
}: {
  item: InboxItem;
  run: BillRun | undefined;
  progress: CheckProgress | undefined;
  onOpen: (billId: string) => void;
}) {
  const inFlight = progress === "waiting" || progress === "reading" || progress === "checking";
  const rows = buildChecklistRows(inFlight ? undefined : run);
  const accent = run && !inFlight ? toneClassesForLane(run.report.decision.lane).accent : "border-l-slate-200";
  const sourceTag = describeBillSource(item);
  const titleId = `bill-${item.id}-title`;

  return (
    <article
      aria-labelledby={titleId}
      aria-busy={inFlight || undefined}
      className={`grid gap-5 rounded-2xl border border-l-4 border-slate-200 bg-white p-5 shadow-xs md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)] ${accent}`}
    >
      <div className="flex min-w-0 flex-col gap-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 id={titleId} className="truncate text-base font-semibold text-slate-900">
              {run?.report.vendorName ?? item.fromName}
            </h3>
            <p className="truncate text-sm text-slate-500">
              {sourceTag ? <span className="mr-1.5 rounded bg-violet-50 px-1.5 py-px text-xs font-medium text-violet-700">{sourceTag}</span> : null}
              {item.fromAddress ?? "No email (PDF only)"}
            </p>
          </div>
          <p className="shrink-0 text-right text-lg font-semibold tabular-nums text-slate-900">
            {run ? formatCents(run.report.amountCents) : <span className="text-slate-300" aria-label="Amount not known yet">$—</span>}
          </p>
        </div>
        <CardStatus run={run} progress={progress} />
        <p className="line-clamp-3 min-h-[3.75rem] text-sm leading-5 text-slate-700">{summaryText(run, progress)}</p>
        <div className="mt-auto flex items-center justify-between gap-3 text-xs text-slate-500">
          <span className="truncate" title={item.subject}>
            {formatDateTime(item.receivedAt)} · {item.subject}
          </span>
          <button
            type="button"
            onClick={() => onOpen(item.id)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-sm font-medium text-teal-800 hover:bg-teal-50"
          >
            See the bill
            <ChevronRightIcon className="size-4" />
          </button>
        </div>
      </div>

      <ul className="grid content-start gap-x-5 gap-y-2.5 sm:grid-cols-2" aria-label="Checklist">
        {rows.map((row) => (
          <li key={row.id} className="flex min-w-0 items-start gap-2.5">
            <CheckStatusIcon status={row.status} checking={inFlight && progress !== "waiting"} />
            <div className="min-w-0">
              <p className="text-sm font-medium leading-5 text-slate-800">{row.question}</p>
              <p className="truncate text-xs leading-4 text-slate-500" title={row.detail || undefined}>
                {row.detail || " "}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </article>
  );
}
