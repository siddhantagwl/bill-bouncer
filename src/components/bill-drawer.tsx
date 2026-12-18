"use client";

/**
 * Bill detail drawer: the original email and PDF on the left; on the right the lane and its
 * reasons, the checklist, any text hidden from people, the assistant's summary, actions, and
 * "Under the hood" for the engineering detail.
 */
import Link from "next/link";
import { useState } from "react";
import { LANE_META } from "@/lib/domain/lanes";
import { formatCents } from "@/lib/domain/money";
import type { BillRun, CallOutcome, InboxItem, PaymentDraft, SessionView } from "@/lib/domain/types";
import { buildChecklistRows, CHECK_PROGRESS_LABEL, formatDateTime, laneWasRaised, pdfEmbedUrl, toneClassesForLane } from "@/lib/ui/format";
import { DownloadIcon, EyeOffIcon, PenIcon, PhoneIcon, SparkIcon } from "./icons";
import { Modal } from "./modal";
import { useSession } from "./session-provider";
import { UnderTheHood } from "./under-the-hood";
import { Button, CheckStatusIcon, LaneBadge } from "./ui";

function OriginalBill({ item }: { item: InboxItem }) {
  const emailUrl = `/api/bills/${encodeURIComponent(item.id)}/email`;
  return (
    <div className="flex flex-col gap-4">
      {item.fromAddress !== null ? (
        <section aria-labelledby={`email-${item.id}`} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="border-b border-slate-100 px-4 py-2.5">
            <h3 id={`email-${item.id}`} className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              The email
            </h3>
            <p className="mt-0.5 truncate text-sm text-slate-700">
              From <span className="font-medium">{item.fromName}</span> &lt;{item.fromAddress}&gt;
            </p>
            <p className="truncate text-sm text-slate-500">{item.subject}</p>
          </div>
          {/* No allow-* tokens: no scripts, forms, popups or navigation from the email. */}
          <iframe sandbox="" src={emailUrl} title={`Email from ${item.fromName}`} className="h-[380px] w-full bg-white" referrerPolicy="no-referrer" />
        </section>
      ) : null}
      {item.pdfUrl ? (
        <section aria-labelledby={`pdf-${item.id}`} className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="flex items-center justify-between gap-3 border-b border-slate-100 px-4 py-2.5">
            <h3 id={`pdf-${item.id}`} className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              The attached bill (PDF)
            </h3>
            <a href={item.pdfUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-medium text-teal-800 hover:underline">
              <DownloadIcon className="size-4" />
              Open the PDF
            </a>
          </div>
          {/* Fit to the pane's width, and tall enough to read a whole invoice page. */}
          <object
            data={pdfEmbedUrl(item.pdfUrl)}
            type="application/pdf"
            className="h-[min(85dvh,900px)] min-h-[520px] w-full bg-slate-100"
            aria-label={`PDF bill from ${item.fromName}`}
          >
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-sm text-slate-600">
              <p>Your browser can&apos;t show the PDF here.</p>
              <a href={item.pdfUrl} className="font-medium text-teal-800 underline">
                Download the PDF
              </a>
            </div>
          </object>
        </section>
      ) : null}
    </div>
  );
}

function CallSupplierPanel({ billId, calls, vendorName }: { billId: string; calls: CallOutcome[]; vendorName: string }) {
  const { callSupplier } = useSession();
  const [stage, setStage] = useState<"idle" | "confirm" | "calling">("idle");
  const latest = calls[calls.length - 1];

  async function placeCall() {
    setStage("calling");
    await callSupplier(billId);
    setStage("idle");
  }

  return (
    <div className="flex flex-col gap-3">
      {stage === "idle" ? (
        <Button onClick={() => setStage("confirm")} className="self-start">
          <PhoneIcon className="size-4" />
          {latest ? "Call the supplier again" : "Call supplier"}
        </Button>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">
          <p>
            We&apos;ll call <span className="font-medium">{vendorName}</span> at the phone number we already have on file for them. Never a number printed on the bill: a scammer would answer that one.
          </p>
          <div className="mt-3 flex gap-2">
            <Button variant="primary" size="sm" busy={stage === "calling"} onClick={() => void placeCall()}>
              Place the call
            </Button>
            <Button variant="ghost" size="sm" disabled={stage === "calling"} onClick={() => setStage("idle")}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {latest ? <CallTranscript call={latest} /> : null}
    </div>
  );
}

const CALL_VERDICT_TEXT: Record<CallOutcome["verdict"], { label: string; className: string }> = {
  "confirmed-fraud": { label: "The supplier says this bill is fake", className: "bg-red-50 text-red-800 ring-red-600/20" },
  "confirmed-legit": { label: "The supplier confirmed the bill", className: "bg-emerald-50 text-emerald-800 ring-emerald-600/20" },
  "not-on-file": { label: "No supplier on file to call", className: "bg-slate-100 text-slate-700 ring-slate-500/20" },
};

function CallTranscript({ call }: { call: CallOutcome }) {
  const verdict = CALL_VERDICT_TEXT[call.verdict];
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
        <PhoneIcon className="size-3.5" />
        {call.phone ? <span>Called {call.phone} (the number on file)</span> : <span>No call placed</span>}
        <span>· {formatDateTime(call.at)}</span>
      </div>
      <blockquote className="mt-2 border-l-2 border-slate-200 pl-3 text-sm italic text-slate-800">“{call.transcript}”</blockquote>
      <span className={`mt-3 inline-flex rounded-full px-2.5 py-1 text-xs font-medium ring-1 ring-inset ${verdict.className}`}>{verdict.label}</span>
    </div>
  );
}

function BillFindings({ item, run, view }: { item: InboxItem; run: BillRun; view: SessionView }) {
  const { closeBill } = useSession();
  const lane = run.report.decision.lane;
  const tone = toneClassesForLane(lane);
  const rows = buildChecklistRows(run);
  const draft: PaymentDraft | undefined = view.drafts.find((d) => d.billId === item.id && d.status !== "rejected");
  const calls = view.calls.filter((call) => call.billId === item.id);
  const hidden = run.intake.hiddenText;
  const vendorName = run.report.vendorName ?? item.fromName;

  return (
    <div className="flex flex-col gap-5">
      <section className={`rounded-xl border p-4 ${tone.panel}`} aria-labelledby={`lane-${item.id}`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <LaneBadge lane={lane} />
          <span className="text-xl font-semibold tabular-nums text-slate-900">{formatCents(run.report.amountCents)}</span>
        </div>
        <h3 id={`lane-${item.id}`} className="sr-only">
          Why it landed in “{LANE_META[lane].label}”
        </h3>
        <p className="mt-2 text-sm text-slate-700">{LANE_META[lane].explain}</p>
        {run.report.decision.reasons.length > 0 ? (
          <ul className="mt-3 flex flex-col gap-1.5 text-sm text-slate-800">
            {run.report.decision.reasons.map((reason) => (
              <li key={`${reason.ruleId}-${reason.text}`} className="flex gap-2">
                <span className={`mt-1.5 size-1.5 shrink-0 rounded-full ${tone.dot}`} aria-hidden />
                {reason.text}
              </li>
            ))}
          </ul>
        ) : null}
        {laneWasRaised(run) ? (
          <p className="mt-3 text-xs text-slate-600">First sorted as “{LANE_META[run.initialLane].label}”, then raised after a closer look.</p>
        ) : null}
      </section>

      <section aria-labelledby={`summary-${item.id}`} className="rounded-xl border border-slate-200 bg-white p-4">
        <h3 id={`summary-${item.id}`} className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">
          <SparkIcon className="size-3.5" />
          The assistant&apos;s summary
        </h3>
        <p className="mt-2 text-sm leading-6 text-slate-800">{run.agent.summary || "No summary."}</p>
      </section>

      <section aria-labelledby={`checks-${item.id}`}>
        <h3 id={`checks-${item.id}`} className="mb-2 text-sm font-semibold text-slate-900">
          The nine checks
        </h3>
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-white">
          {rows.map((row) => (
            <li key={row.id} className="flex gap-3 px-4 py-3">
              <CheckStatusIcon status={row.status} />
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-900">{row.question}</p>
                {row.detail ? <p className="mt-0.5 text-sm text-slate-600">{row.detail}</p> : null}
              </div>
            </li>
          ))}
        </ul>
      </section>

      {hidden.length > 0 ? (
        <section aria-labelledby={`hidden-${item.id}`} className="rounded-xl border border-red-200 bg-red-50/60 p-4">
          <h3 id={`hidden-${item.id}`} className="flex items-center gap-1.5 text-sm font-semibold text-red-800">
            <EyeOffIcon className="size-4" />
            Text hidden from you in this bill
          </h3>
          <p className="mt-1 text-xs text-red-800/80">People can&apos;t see this text, but software reading the bill can. Shown here as plain text.</p>
          <ul className="mt-3 flex flex-col gap-2">
            {hidden.map((entry, index) => (
              <li key={`${entry.source}-${entry.reason}-${index}`}>
                <p className="whitespace-pre-wrap break-words rounded-lg bg-yellow-100 px-3 py-2 font-mono text-sm text-slate-900 ring-1 ring-yellow-300">{entry.text}</p>
                <p className="mt-1 text-xs text-slate-500">Found in the {entry.source === "pdf" ? "PDF" : "email"}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-label="Actions" className="flex flex-col gap-3">
        {draft ? (
          <div className="flex flex-col gap-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-emerald-900">
              {draft.status === "scheduled"
                ? `Signed and scheduled in the sandbox bank (to the account on file ending ${draft.accountLast4}).`
                : `A payment of ${formatCents(draft.amountCents)} to the account on file ending ${draft.accountLast4} is waiting for your signature.`}
            </p>
            {draft.status === "awaiting-signature" ? (
              <Link
                href="/sign"
                onClick={closeBill}
                className="inline-flex h-9 shrink-0 items-center gap-2 rounded-lg bg-teal-700 px-4 text-sm font-medium text-white hover:bg-teal-800"
              >
                <PenIcon className="size-4" />
                Go to sign-off
              </Link>
            ) : null}
          </div>
        ) : null}
        <CallSupplierPanel billId={item.id} calls={calls} vendorName={vendorName} />
      </section>

      <UnderTheHood run={run} />
    </div>
  );
}

export function BillDrawer() {
  const { view, openBillId, closeBill, progress, checkBills } = useSession();
  const item = view?.inbox.find((entry) => entry.id === openBillId) ?? null;
  const run = item ? view?.runs[item.id] : undefined;
  const billProgress = item ? progress[item.id] : undefined;
  const inFlight = billProgress === "waiting" || billProgress === "reading" || billProgress === "checking";

  return (
    <Modal
      open={item !== null}
      onClose={closeBill}
      variant="drawer"
      title={run?.report.vendorName ?? item?.fromName ?? "Bill"}
      description={item ? `${item.subject} · received ${formatDateTime(item.receivedAt)}` : undefined}
    >
      {item && view ? (
        <div className="grid gap-6 p-4 sm:p-6 lg:grid-cols-2">
          <div className="min-w-0 lg:order-1">
            <OriginalBill item={item} />
          </div>
          <div className="min-w-0 lg:order-2">
            {run && !inFlight ? (
              <BillFindings item={item} run={run} view={view} />
            ) : (
              <div className="flex flex-col items-start gap-4 rounded-xl border border-slate-200 bg-white p-6">
                <p className="text-base font-medium text-slate-900">{inFlight ? CHECK_PROGRESS_LABEL[billProgress] + "…" : "This bill hasn't been checked yet."}</p>
                <p className="text-sm text-slate-600">Bill Bouncer reads the email and the PDF, then runs nine checks: the supplier, the sender, the bank account, the order, past payments, the maths, hidden text, how it asks to be paid, and pressure.</p>
                <Button variant="primary" busy={inFlight} onClick={() => void checkBills([item.id])}>
                  Check this bill
                </Button>
              </div>
            )}
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

