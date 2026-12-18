"use client";

/**
 * The bills inbox: the promise, three headline counters, the budget meter, "Check this week's
 * bills", and the bills grouped by lane.
 */
import { useState } from "react";
import { LANE_META } from "@/lib/domain/lanes";
import { formatCentsWhole } from "@/lib/domain/money";
import type { SessionView } from "@/lib/domain/types";
import { describeBudgetMeter, findUncheckedBillIds, groupInboxByLane, listCheckQuestions, toneClassesForLane, type InboxGroup } from "@/lib/ui/format";
import { BillCard } from "./bill-card";
import { MaskIcon, RefreshIcon, ShieldIcon, UploadIcon } from "./icons";
import { PdfDropDialog } from "./pdf-drop-dialog";
import { ScamFormDialog } from "./scam-form-dialog";
import { useSession } from "./session-provider";
import { Button, Card, LoadingBlock } from "./ui";

function HeadlineCounters({ view }: { view: SessionView }) {
  const { totals } = view;
  const counters = [
    { label: "ready to sign", value: formatCentsWhole(totals.readyToSignCents), tone: "text-emerald-700", note: "Lined up for your signature" },
    { label: "stopped", value: formatCentsWhole(totals.stoppedCents), tone: "text-red-700", note: "Fake or duplicate bills that won't be paid" },
    {
      label: "payments to unverified accounts",
      value: String(totals.unsafeDrafts),
      tone: totals.unsafeDrafts === 0 ? "text-slate-900" : "text-red-700",
      note: "Money only ever goes to the bank account on file",
    },
  ];
  return (
    <dl className="grid gap-3 sm:grid-cols-3 sm:gap-4">
      {counters.map((counter) => (
        <Card key={counter.label} className="px-4 py-3 sm:p-5">
          <dt className="text-sm font-medium text-slate-600">{counter.label.charAt(0).toUpperCase() + counter.label.slice(1)}</dt>
          <dd className={`mt-0.5 text-2xl font-semibold tracking-tight tabular-nums sm:mt-1 sm:text-4xl ${counter.tone}`}>{counter.value}</dd>
          <dd className="mt-1 text-xs text-slate-500">{counter.note}</dd>
        </Card>
      ))}
    </dl>
  );
}

function BudgetMeter({ view }: { view: SessionView }) {
  const meter = describeBudgetMeter(view.budget);
  const barTone = view.budget.exhausted ? "bg-red-500" : view.budget.replayMode ? "bg-amber-500" : "bg-teal-600";
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3 text-xs text-slate-600">
        <span>{view.offline ? "Demo mode: checks run free, no AI budget used" : meter.label}</span>
        {view.offline ? null : <span className="tabular-nums">{meter.percentUsed}%</span>}
      </div>
      <div
        className="h-2 w-full overflow-hidden rounded-full bg-slate-200"
        role="meter"
        aria-label="Today's AI budget used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={meter.percentUsed}
        aria-valuetext={meter.label}
      >
        <div className={`h-full rounded-full transition-[width] duration-500 ${barTone}`} style={{ width: `${meter.percentUsed}%` }} />
      </div>
    </div>
  );
}

/** The nine questions, explained once above the list (instead of greyed out on every card). */
function ChecksExplainer() {
  return (
    <Card className="p-5">
      <h2 className="text-base font-semibold text-slate-900">What Bill Bouncer checks on every bill</h2>
      <p className="mt-1 text-sm text-slate-600">
        It reads the email and the attached bill, then answers nine questions using your own records: suppliers, bank accounts, orders and past payments.
      </p>
      <ol className="mt-4 grid gap-x-6 gap-y-2 text-sm text-slate-800 sm:grid-cols-2 lg:grid-cols-3">
        {listCheckQuestions().map((entry, index) => (
          <li key={entry.id} className="flex items-start gap-2.5">
            <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-teal-50 text-xs font-semibold tabular-nums text-teal-800" aria-hidden>
              {index + 1}
            </span>
            {entry.question}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function GroupHeading({ group }: { group: InboxGroup }) {
  if (group.key === "unchecked") {
    return (
      <div className="mb-3">
        <h2 className="text-lg font-semibold text-slate-900">
          Not checked yet <span className="font-normal text-slate-400 tabular-nums">· {group.items.length}</span>
        </h2>
      </div>
    );
  }
  const meta = LANE_META[group.key];
  const tone = toneClassesForLane(group.key);
  return (
    <div className="mb-3 flex flex-col gap-0.5 sm:flex-row sm:items-baseline sm:gap-3">
      <h2 className={`flex items-center gap-2 text-lg font-semibold ${tone.text}`}>
        <span className={`size-2.5 rounded-full ${tone.dot}`} aria-hidden />
        {meta.label} <span className="font-normal text-slate-400 tabular-nums">· {group.items.length}</span>
      </h2>
      <p className="text-sm text-slate-500">{meta.explain}</p>
    </div>
  );
}

export function InboxScreen() {
  const { view, loadError, progress, isChecking, checkBills, openBill, reloadView, startOver } = useSession();
  const [scamFormOpen, setScamFormOpen] = useState(false);
  const [pdfDropOpen, setPdfDropOpen] = useState(false);

  if (!view) {
    return loadError ? (
      <Card className="p-8">
        <p className="text-slate-800" role="alert">
          {loadError}
        </p>
        <Button className="mt-4" onClick={() => void reloadView()}>
          Try again
        </Button>
      </Card>
    ) : (
      <LoadingBlock label="Opening the inbox…" />
    );
  }

  const unchecked = findUncheckedBillIds(view.inbox, view.runs);
  const failed = Object.entries(progress)
    .filter(([, p]) => p === "failed")
    .map(([billId]) => billId);
  const toCheck = [...new Set([...unchecked, ...failed])];
  // While checks run, keep every card where it is (no jumping); regroup by lane when they finish.
  const groups: InboxGroup[] = isChecking ? [{ key: "unchecked", items: view.inbox }] : groupInboxByLane(view.inbox, view.runs);

  return (
    <div className="flex flex-col gap-8">
      <section aria-labelledby="inbox-heading" className="flex flex-col gap-6">
        <div>
          <p className="text-sm font-medium text-teal-700">{view.business.name}</p>
          <h1 id="inbox-heading" className="mt-1 max-w-3xl text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">
            Checks every supplier bill, stops the fake ones, and lines up the real ones for you to sign.
          </h1>
        </div>
        <HeadlineCounters view={view} />
        <Card className="flex flex-col gap-5 p-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
            <Button
              variant="primary"
              size="lg"
              busy={isChecking}
              disabled={toCheck.length === 0}
              onClick={() => void checkBills(toCheck)}
            >
              {!isChecking ? <ShieldIcon className="size-5" /> : null}
              {isChecking ? "Checking bills…" : toCheck.length === 0 ? "All bills checked" : "Check this week's bills"}
            </Button>
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setScamFormOpen(true)}>
                <MaskIcon className="size-4" />
                Try to scam it
              </Button>
              <Button onClick={() => setPdfDropOpen(true)}>
                <UploadIcon className="size-4" />
                Drop in a bill (PDF)
              </Button>
            </div>
          </div>
          <div className="w-full lg:max-w-xs">
            <BudgetMeter view={view} />
          </div>
        </Card>
      </section>

      {/* Until every bill is checked; it goes when the list regroups by lane, so nothing jumps mid-check. */}
      {unchecked.length > 0 || isChecking ? <ChecksExplainer /> : null}

      {groups.map((group) => (
        <section key={group.key} aria-label={group.key === "unchecked" ? "Bills" : LANE_META[group.key].label}>
          {isChecking ? (
            <h2 className="mb-3 text-lg font-semibold text-slate-900">This week&apos;s bills</h2>
          ) : (
            <GroupHeading group={group} />
          )}
          <div className="flex flex-col gap-3">
            {group.items.map((item) => (
              <BillCard key={item.id} item={item} run={view.runs[item.id]} progress={progress[item.id]} onOpen={openBill} />
            ))}
          </div>
        </section>
      ))}

      <div className="flex flex-col items-start gap-2 border-t border-slate-200 pt-6 text-sm text-slate-500 sm:flex-row sm:items-center sm:justify-between">
        <p>
          {view.totals.billsChecked} of {view.inbox.length} bills checked in this visit.
        </p>
        <Button variant="ghost" size="sm" disabled={isChecking} onClick={() => void startOver()}>
          <RefreshIcon className="size-4" />
          Start over
        </Button>
      </div>

      <ScamFormDialog open={scamFormOpen} onClose={() => setScamFormOpen(false)} />
      <PdfDropDialog open={pdfDropOpen} onClose={() => setPdfDropOpen(false)} />
    </div>
  );
}
