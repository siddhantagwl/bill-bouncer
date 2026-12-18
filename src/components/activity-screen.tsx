"use client";

/**
 * Activity log: everything Bill Bouncer, the assistant and the owner did in this visit, newest first.
 */
import type { AuditEvent, SessionView } from "@/lib/domain/types";
import { AUDIT_ACTOR_LABEL, formatDateTime, humanizeAuditAction, sortAuditNewestFirst } from "@/lib/ui/format";
import { PenIcon, ShieldIcon, SparkIcon } from "./icons";
import { useSession } from "./session-provider";
import { Card, LoadingBlock, PageIntro } from "./ui";

const ACTOR_STYLE: Record<AuditEvent["actor"], { className: string; icon: typeof ShieldIcon }> = {
  system: { className: "bg-slate-100 text-slate-600", icon: ShieldIcon },
  assistant: { className: "bg-violet-50 text-violet-700", icon: SparkIcon },
  owner: { className: "bg-teal-50 text-teal-700", icon: PenIcon },
};

function billLabel(view: SessionView, billId: string | null): string | null {
  if (!billId) return null;
  const run = view.runs[billId];
  const item = view.inbox.find((entry) => entry.id === billId);
  return run?.report.vendorName ?? item?.fromName ?? null;
}

export function ActivityScreen() {
  const { view, openBill } = useSession();
  if (!view) return <LoadingBlock label="Loading the activity log…" />;
  const events = sortAuditNewestFirst(view.audit);

  return (
    <div>
      <PageIntro title="Activity">Everything that happened in this visit, newest first. Nothing here can be edited.</PageIntro>
      {events.length === 0 ? (
        <Card className="p-8 text-sm text-slate-600">Nothing yet. Check some bills on the inbox and every step will be recorded here.</Card>
      ) : (
        <Card>
          <ol className="divide-y divide-slate-100">
            {events.map((event, index) => {
              const style = ACTOR_STYLE[event.actor];
              const Icon = style.icon;
              const bill = billLabel(view, event.billId);
              const billStillListed = event.billId !== null && view.inbox.some((entry) => entry.id === event.billId);
              return (
                <li key={`${event.at}-${index}`} className="flex gap-4 px-5 py-4">
                  <span className={`mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full ${style.className}`} aria-hidden>
                    <Icon className="size-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                      <p className="text-sm font-medium text-slate-900">
                        {AUDIT_ACTOR_LABEL[event.actor]} · {humanizeAuditAction(event.action)}
                      </p>
                      <time dateTime={event.at} className="text-xs text-slate-500 tabular-nums">
                        {formatDateTime(event.at)}
                      </time>
                    </div>
                    <p className="mt-0.5 text-sm text-slate-700">{event.detail}</p>
                    {bill ? (
                      billStillListed ? (
                        <button type="button" onClick={() => openBill(event.billId!)} className="mt-1 text-xs font-medium text-teal-800 hover:underline">
                          {bill}
                        </button>
                      ) : (
                        <p className="mt-1 text-xs text-slate-500">{bill}</p>
                      )
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ol>
        </Card>
      )}
    </div>
  );
}
