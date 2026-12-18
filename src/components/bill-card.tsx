"use client";

/**
 * One bill on the inbox. Before it is checked the card is one compact row: who sent it, the
 * subject, when it arrived, "Not checked yet" (or live progress while it is being checked) and
 * "See the bill". The nine questions are explained once above the list, not on every card. When
 * the result arrives the card opens smoothly to show the amount, the lane, the assistant's summary
 * and the nine-question checklist; while a checked bill is checked again it keeps its size.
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
            className={`h-1.5 w-5 rounded-full transition-colors ${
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
      <span className={`whitespace-nowrap text-sm font-medium ${progress === "failed" ? "text-red-700" : "text-teal-800"}`}>
        {CHECK_PROGRESS_LABEL[progress]}
      </span>
    </div>
  );
}

function CardStatus({ run, progress }: { run: BillRun | undefined; progress: CheckProgress | undefined }) {
  if (progress && progress !== "done") return <ProgressSteps progress={progress} />;
  if (run) return <LaneBadge lane={run.report.decision.lane} />;
  return (
    <span className="inline-flex h-7 items-center whitespace-nowrap rounded-full bg-slate-100 px-2.5 text-sm font-medium text-slate-600">Not checked yet</span>
  );
}

function summaryText(run: BillRun, progress: CheckProgress | undefined): string {
  if (progress === "waiting") return "Waiting for a free slot. Bills are checked three at a time.";
  if (progress === "reading") return "Reading the email and the attached bill…";
  if (progress === "checking") return "Checking the supplier, the bank account, the order and past payments…";
  return run.agent.summary || "Checked.";
}

/** The amount, the summary and the nine checks: shown once the bill has a result. */
function CheckedDetails({ run, progress, inFlight }: { run: BillRun; progress: CheckProgress | undefined; inFlight: boolean }) {
  const rows = buildChecklistRows(inFlight ? undefined : run);
  const individual = run.report.decision.lane === "ready" && run.report.decision.signTier === "individual";
  return (
    <div className="mt-4 grid gap-5 border-t border-slate-100 pt-4 md:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <div className="flex min-w-0 flex-col gap-2">
        <p className="text-2xl font-semibold tabular-nums text-slate-900">{formatCents(run.report.amountCents)}</p>
        {individual ? <p className="text-xs text-slate-500">Needs its own signature, not signed together with small bills.</p> : null}
        <p className="text-sm leading-6 text-slate-700">{summaryText(run, progress)}</p>
      </div>
      <ul className="grid content-start gap-x-5 gap-y-2.5 sm:grid-cols-2" aria-label="Checklist">
        {rows.map((row) => (
          <li key={row.id} className="flex min-w-0 items-start gap-2.5">
            <CheckStatusIcon status={row.status} checking={inFlight && progress !== "waiting"} />
            <div className="min-w-0">
              <p className="text-sm font-medium leading-5 text-slate-800">{row.question}</p>
              {row.detail ? (
                <p className="truncate text-xs leading-4 text-slate-500" title={row.detail}>
                  {row.detail}
                </p>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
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
  const accent = run && !inFlight ? toneClassesForLane(run.report.decision.lane).accent : "border-l-slate-200";
  const sourceTag = describeBillSource(item);
  const titleId = `bill-${item.id}-title`;
  const hasResult = run !== undefined;

  return (
    <article
      aria-labelledby={titleId}
      aria-busy={inFlight || undefined}
      className={`rounded-2xl border border-l-4 border-slate-200 bg-white px-4 py-3.5 shadow-xs sm:px-5 ${accent}`}
    >
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:gap-4">
        <div className="min-w-0 flex-1">
          <h3 id={titleId} className="truncate text-base font-semibold text-slate-900">
            {run?.report.vendorName ?? item.fromName}
          </h3>
          <p className="truncate text-sm text-slate-500">
            {sourceTag ? <span className="mr-1.5 rounded bg-violet-50 px-1.5 py-px text-xs font-medium text-violet-700">{sourceTag}</span> : null}
            {item.fromAddress ?? "No email (PDF only)"}
          </p>
          <p className="truncate text-xs text-slate-500" title={item.subject}>
            Received {formatDateTime(item.receivedAt)} · {item.subject}
          </p>
        </div>
        <div className="flex shrink-0 items-center justify-between gap-3 sm:justify-end">
          <CardStatus run={run} progress={progress} />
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

      {/* Opens smoothly when the result arrives (grid rows 0fr -> 1fr), so the list doesn't jump. */}
      <div
        className={`grid transition-[grid-template-rows,opacity] duration-500 ease-out motion-reduce:transition-none ${
          hasResult ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0"
        }`}
      >
        <div className="min-h-0 overflow-hidden">{run ? <CheckedDetails run={run} progress={progress} inFlight={inFlight} /> : null}</div>
      </div>
    </article>
  );
}
