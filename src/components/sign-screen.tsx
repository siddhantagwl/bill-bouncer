"use client";

/**
 * Sign-off queue: small, fully-checked bills can be ticked and signed together; bigger ones
 * (over $2,500, or anything with a warning) each get their own card and their own Sign button.
 */
import Link from "next/link";
import { useState } from "react";
import { formatCents, formatCentsWhole } from "@/lib/domain/money";
import type { BillRun, PaymentDraft, SessionView } from "@/lib/domain/types";
import { buildChecklistRows, formatDateTime } from "@/lib/ui/format";
import { CheckIcon, PenIcon, ShieldIcon } from "./icons";
import { useSession } from "./session-provider";
import { Button, Card, CheckStatusIcon, LoadingBlock, PageIntro } from "./ui";

const SANDBOX_NOTE = "Scheduled in the sandbox bank. No real money moves.";

function Payee({ draft }: { draft: PaymentDraft }) {
  return (
    <div className="min-w-0">
      <p className="truncate font-semibold text-slate-900">{draft.vendorName}</p>
      <p className="text-sm text-slate-600">to the account on file ending {draft.accountLast4}</p>
    </div>
  );
}

function BatchQueue({ drafts }: { drafts: PaymentDraft[] }) {
  const { signDrafts } = useSession();
  const [selected, setSelected] = useState<Set<string>>(() => new Set(drafts.map((d) => d.id)));
  const [signing, setSigning] = useState(false);
  const chosen = drafts.filter((d) => selected.has(d.id));
  const chosenTotal = chosen.reduce((sum, d) => sum + d.amountCents, 0);

  function toggleDraft(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function signSelected() {
    setSigning(true);
    await signDrafts(chosen.map((d) => ({ draftId: d.id, token: d.token })));
    setSigning(false);
  }

  return (
    <section aria-labelledby="batch-heading">
      <h2 id="batch-heading" className="text-lg font-semibold text-slate-900">
        Small bills you can sign together
      </h2>
      <p className="mb-3 text-sm text-slate-600">Under $500, every check passed.</p>
      <Card>
        <ul className="divide-y divide-slate-100">
          {drafts.map((draft) => (
            <li key={draft.id}>
              <label className="flex cursor-pointer items-center gap-4 px-5 py-4 hover:bg-slate-50">
                <input
                  type="checkbox"
                  checked={selected.has(draft.id)}
                  onChange={() => toggleDraft(draft.id)}
                  className="size-5 shrink-0 rounded border-slate-300 accent-teal-700"
                  aria-label={`Select ${draft.vendorName}, ${formatCents(draft.amountCents)}`}
                />
                <div className="flex flex-1 items-center justify-between gap-4">
                  <Payee draft={draft} />
                  <span className="text-lg font-semibold tabular-nums text-slate-900">{formatCents(draft.amountCents)}</span>
                </div>
              </label>
            </li>
          ))}
        </ul>
        <div className="flex flex-col gap-3 border-t border-slate-100 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-sm text-slate-600">
            {chosen.length} selected · <span className="font-semibold tabular-nums text-slate-900">{formatCents(chosenTotal)}</span>
          </p>
          <Button variant="primary" busy={signing} disabled={chosen.length === 0} onClick={() => void signSelected()}>
            <PenIcon className="size-4" />
            Sign selected
          </Button>
        </div>
      </Card>
    </section>
  );
}

function IndividualDraftCard({ draft, run }: { draft: PaymentDraft; run: BillRun | undefined }) {
  const { signDrafts, openBill } = useSession();
  const [signing, setSigning] = useState(false);
  const evidence = buildChecklistRows(run).filter((row) => row.status !== "pending");

  async function signThisDraft() {
    setSigning(true);
    await signDrafts([{ draftId: draft.id, token: draft.token }]);
    setSigning(false);
  }

  return (
    <Card className="flex flex-col gap-4 p-5">
      <div className="flex items-start justify-between gap-4">
        <Payee draft={draft} />
        <span className="text-2xl font-semibold tabular-nums text-slate-900">{formatCents(draft.amountCents)}</span>
      </div>
      {run?.agent.summary ? <p className="text-sm text-slate-700">{run.agent.summary}</p> : null}
      {evidence.length > 0 ? (
        <ul className="grid gap-x-5 gap-y-2 sm:grid-cols-2" aria-label="What was checked">
          {evidence.map((row) => (
            <li key={row.id} className="flex items-start gap-2">
              <CheckStatusIcon status={row.status} />
              <div className="min-w-0">
                <p className="text-sm font-medium text-slate-800">{row.question}</p>
                <p className="text-xs text-slate-500">{row.detail}</p>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-col gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
        <button type="button" className="self-start text-sm font-medium text-teal-800 hover:underline" onClick={() => openBill(draft.billId)}>
          See the bill
        </button>
        <Button variant="primary" busy={signing} onClick={() => void signThisDraft()}>
          <PenIcon className="size-4" />
          Sign {formatCentsWhole(draft.amountCents)}
        </Button>
      </div>
    </Card>
  );
}

function ScheduledList({ drafts }: { drafts: PaymentDraft[] }) {
  return (
    <section aria-labelledby="scheduled-heading">
      <h2 id="scheduled-heading" className="text-lg font-semibold text-slate-900">
        Signed
      </h2>
      <p className="mb-3 flex items-center gap-1.5 text-sm text-emerald-800">
        <ShieldIcon className="size-4" />
        {SANDBOX_NOTE}
      </p>
      <Card>
        <ul className="divide-y divide-slate-100">
          {drafts.map((draft) => (
            <li key={draft.id} className="flex items-center justify-between gap-4 px-5 py-4">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                  <CheckIcon className="size-4" />
                </span>
                <div className="min-w-0">
                  <p className="truncate font-medium text-slate-900">{draft.vendorName}</p>
                  <p className="text-xs text-slate-500">
                    Ending {draft.accountLast4}
                    {draft.signedAt ? ` · signed ${formatDateTime(draft.signedAt)}` : ""}
                  </p>
                </div>
              </div>
              <span className="font-semibold tabular-nums text-slate-900">{formatCents(draft.amountCents)}</span>
            </li>
          ))}
        </ul>
      </Card>
    </section>
  );
}

function EmptyQueue({ view }: { view: SessionView }) {
  const nothingChecked = view.totals.billsChecked === 0;
  return (
    <Card className="flex flex-col items-start gap-3 p-8">
      <span className="flex size-10 items-center justify-center rounded-full bg-teal-50 text-teal-700">
        <PenIcon className="size-5" />
      </span>
      <h2 className="text-lg font-semibold text-slate-900">Nothing waiting for your signature</h2>
      <p className="max-w-xl text-sm text-slate-600">
        {nothingChecked
          ? "Bills show up here once Bill Bouncer has checked them and found nothing wrong. Start by checking this week's bills."
          : "Every bill that passed its checks has been signed. Bills that need a look, a call, or were stopped never come here."}
      </p>
      <Link href="/" className="mt-1 inline-flex h-10 items-center rounded-lg bg-teal-700 px-4 text-sm font-medium text-white hover:bg-teal-800">
        {nothingChecked ? "Go to the inbox" : "Back to the inbox"}
      </Link>
    </Card>
  );
}

export function SignScreen() {
  const { view } = useSession();
  if (!view) return <LoadingBlock label="Loading the sign-off queue…" />;

  const waiting = view.drafts.filter((d) => d.status === "awaiting-signature");
  const batch = waiting.filter((d) => d.signTier === "batch");
  const individual = waiting.filter((d) => d.signTier === "individual");
  const scheduled = view.drafts.filter((d) => d.status === "scheduled");

  return (
    <div className="flex flex-col gap-8">
      <PageIntro title="Sign-off queue">
        Payments Bill Bouncer has lined up. Each one goes only to the supplier&apos;s bank account on file, for the checked amount, and only after you sign.
      </PageIntro>
      {waiting.length === 0 ? <EmptyQueue view={view} /> : null}
      {batch.length > 0 ? <BatchQueue key={batch.map((d) => d.id).join(",")} drafts={batch} /> : null}
      {individual.length > 0 ? (
        <section aria-labelledby="individual-heading">
          <h2 id="individual-heading" className="text-lg font-semibold text-slate-900">
            Bills that need their own signature
          </h2>
          <p className="mb-3 text-sm text-slate-600">Over $2,500, or something worth a second look. Sign each one on its own.</p>
          <div className="flex flex-col gap-4">
            {individual.map((draft) => (
              <IndividualDraftCard key={draft.id} draft={draft} run={view.runs[draft.billId]} />
            ))}
          </div>
        </section>
      ) : null}
      {scheduled.length > 0 ? <ScheduledList drafts={scheduled} /> : null}
    </div>
  );
}
