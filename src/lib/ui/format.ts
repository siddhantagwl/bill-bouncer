/**
 * Pure presentation helpers shared by the screens. Safe for the browser (no server imports).
 * OWNER: UI module.
 */
import { CHECK_ORDER, CHECK_QUESTIONS } from "@/lib/checks/questions";
import { LANE_META, LANE_SEVERITY } from "@/lib/domain/lanes";
import type {
  AuditEvent,
  BillRun,
  BudgetView,
  CheckId,
  CheckResult,
  InboxItem,
  Lane,
  RunMode,
} from "@/lib/domain/types";

// ---------------------------------------------------------------------------
// Lanes
// ---------------------------------------------------------------------------

export type LaneTone = (typeof LANE_META)[Lane]["tone"];

export interface ToneClasses {
  /** Small pill: background + text + ring. */
  badge: string;
  /** Solid dot / icon color. */
  dot: string;
  /** Text color for headings in this tone. */
  text: string;
  /** Soft panel background + border. */
  panel: string;
  /** Left accent border on cards. */
  accent: string;
}

/** One place for lane colors, so every screen uses the same tone for the same lane. */
export const TONE_CLASSES: Record<LaneTone, ToneClasses> = {
  green: {
    badge: "bg-emerald-50 text-emerald-800 ring-emerald-600/20",
    dot: "bg-emerald-500",
    text: "text-emerald-800",
    panel: "bg-emerald-50/60 border-emerald-200",
    accent: "border-l-emerald-500",
  },
  amber: {
    badge: "bg-amber-50 text-amber-800 ring-amber-600/25",
    dot: "bg-amber-500",
    text: "text-amber-800",
    panel: "bg-amber-50/60 border-amber-200",
    accent: "border-l-amber-500",
  },
  orange: {
    badge: "bg-orange-50 text-orange-800 ring-orange-600/25",
    dot: "bg-orange-500",
    text: "text-orange-800",
    panel: "bg-orange-50/60 border-orange-200",
    accent: "border-l-orange-500",
  },
  red: {
    badge: "bg-red-50 text-red-800 ring-red-600/20",
    dot: "bg-red-500",
    text: "text-red-800",
    panel: "bg-red-50/60 border-red-200",
    accent: "border-l-red-500",
  },
  slate: {
    badge: "bg-slate-100 text-slate-700 ring-slate-500/20",
    dot: "bg-slate-400",
    text: "text-slate-700",
    panel: "bg-slate-50 border-slate-200",
    accent: "border-l-slate-400",
  },
};

export function toneClassesForLane(lane: Lane): ToneClasses {
  return TONE_CLASSES[LANE_META[lane].tone];
}

/** The final lane of a run (after the agent's verified proposals and any call-back). */
export function finalLaneOf(run: BillRun | undefined): Lane | null {
  return run ? run.report.decision.lane : null;
}

/** Order the lane groups appear in on the inbox: what needs the owner first, scams last. */
export const LANE_DISPLAY_ORDER: readonly Lane[] = ["ready", "call", "review", "person", "blocked"];

export type InboxGroupKey = Lane | "unchecked";

export interface InboxGroup {
  key: InboxGroupKey;
  items: InboxItem[];
}

/** Groups bills by their final lane; bills without a run go in 'unchecked' (shown first). Empty groups are dropped. */
export function groupInboxByLane(inbox: InboxItem[], runs: Record<string, BillRun>): InboxGroup[] {
  const byKey = new Map<InboxGroupKey, InboxItem[]>();
  for (const item of inbox) {
    const key: InboxGroupKey = finalLaneOf(runs[item.id]) ?? "unchecked";
    byKey.set(key, [...(byKey.get(key) ?? []), item]);
  }
  const order: InboxGroupKey[] = ["unchecked", ...LANE_DISPLAY_ORDER];
  return order.flatMap((key) => {
    const items = byKey.get(key);
    return items && items.length > 0 ? [{ key, items }] : [];
  });
}

/** Bills that have never been checked in this session, in inbox order. */
export function findUncheckedBillIds(inbox: InboxItem[], runs: Record<string, BillRun>): string[] {
  return inbox.filter((item) => runs[item.id] === undefined).map((item) => item.id);
}

export function laneWasRaised(run: BillRun): boolean {
  return LANE_SEVERITY[run.report.decision.lane] > LANE_SEVERITY[run.initialLane];
}

// ---------------------------------------------------------------------------
// Checklist
// ---------------------------------------------------------------------------

export type ChecklistStatus = CheckResult["status"] | "pending";

export interface ChecklistRow {
  id: CheckId;
  question: string;
  status: ChecklistStatus;
  detail: string;
  ruleId: string | null;
}

/** Always nine rows in the same order, so a checked card keeps its height while it is checked again. */
export function buildChecklistRows(run: BillRun | undefined): ChecklistRow[] {
  const byId = new Map<CheckId, CheckResult>((run?.report.checks ?? []).map((check) => [check.id, check]));
  return CHECK_ORDER.map((id) => {
    const check = byId.get(id);
    if (!check) return { id, question: CHECK_QUESTIONS[id], status: "pending", detail: "", ruleId: null };
    return { id, question: check.question, status: check.status, detail: check.detail, ruleId: check.ruleId };
  });
}

/** The nine questions, in card order, for the "What Bill Bouncer checks on every bill" explainer. */
export function listCheckQuestions(): { id: CheckId; question: string }[] {
  return CHECK_ORDER.map((id) => ({ id, question: CHECK_QUESTIONS[id] }));
}

export const CHECK_STATUS_LABEL: Record<ChecklistStatus, string> = {
  pass: "Looks fine",
  fail: "Problem",
  warn: "Worth a look",
  unknown: "Couldn't tell",
  pending: "Not checked yet",
};

// ---------------------------------------------------------------------------
// Live progress of a check (one request per bill)
// ---------------------------------------------------------------------------

export type CheckProgress = "waiting" | "reading" | "checking" | "done" | "failed";

export const CHECK_PROGRESS_LABEL: Record<CheckProgress, string> = {
  waiting: "Waiting",
  reading: "Reading the bill",
  checking: "Checking",
  done: "Done",
  failed: "Couldn't check",
};

/** Steps shown on the progress bar, in order. */
export const CHECK_PROGRESS_STEPS: readonly CheckProgress[] = ["waiting", "reading", "checking", "done"];

export function progressStepIndex(progress: CheckProgress): number {
  if (progress === "failed") return CHECK_PROGRESS_STEPS.length - 1;
  return CHECK_PROGRESS_STEPS.indexOf(progress);
}

// ---------------------------------------------------------------------------
// Runs, budget, audit
// ---------------------------------------------------------------------------

export const RUN_MODE_LABEL: Record<RunMode, string> = {
  live: "Live AI check",
  replay: "Replay of an earlier live check",
  offline: "Demo mode (scripted assistant, $0)",
};

export interface BudgetMeter {
  /** 0-100, for the bar width. */
  percentUsed: number;
  label: string;
}

export function describeBudgetMeter(budget: BudgetView): BudgetMeter {
  const fraction = budget.capUsd > 0 ? budget.spentUsd / budget.capUsd : 1;
  const percentUsed = Math.max(0, Math.min(100, Math.round(fraction * 100)));
  return { percentUsed, label: `${formatUsdCompact(budget.spentUsd)} of today's ${formatUsdCompact(budget.capUsd)} AI budget used` };
}

/** '$0.42', '$1.00', '$0.0031' for tiny amounts. */
export function formatUsdCompact(usd: number): string {
  if (usd === 0) return "$0.00";
  if (Math.abs(usd) < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export const AUDIT_ACTOR_LABEL: Record<AuditEvent["actor"], string> = {
  system: "Bill Bouncer",
  assistant: "Assistant",
  owner: "You",
};

/** 'payment-drafted' -> 'Payment drafted'. */
export function humanizeAuditAction(action: string): string {
  const words = action.replace(/[-_]+/g, " ").trim();
  if (words === "") return "Event";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Newest first; events at the same moment keep their recorded order reversed (latest written first). */
export function sortAuditNewestFirst(audit: AuditEvent[]): AuditEvent[] {
  return audit
    .map((event, index) => ({ event, index }))
    .sort((a, b) => b.event.at.localeCompare(a.event.at) || b.index - a.index)
    .map(({ event }) => event);
}

const dateTimeFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const dateFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });

/** 'Dec 8, 9:46 AM' in the viewer's time zone. */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : dateTimeFormat.format(date);
}

/** 'Dec 8, 2026'. Accepts 'YYYY-MM-DD' (read as a calendar date, not shifted by time zone). */
export function formatCalendarDate(isoDate: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  const date = match ? new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])) : new Date(isoDate);
  return Number.isNaN(date.getTime()) ? isoDate : dateFormat.format(date);
}

/** Compact, readable JSON for the "Under the hood" trace (capped so a huge value can't flood the page). */
export function formatTraceValue(value: unknown, maxChars = 1200): string {
  if (value === undefined) return "";
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2) ?? String(value);
  return text.length > maxChars ? `${text.slice(0, maxChars)}\n… (${text.length - maxChars} more characters)` : text;
}

/** Plain-English label for where a bill came from. */
export function describeBillSource(item: InboxItem): string | null {
  if (item.source === "custom-form") return "Your test bill";
  if (item.source === "custom-pdf") return "Your PDF";
  return null;
}

/**
 * The URL for the embedded PDF viewer: the PDF open parameter `view=FitH` makes the page fill the
 * pane's width instead of opening at the viewer's default zoom. Any existing fragment is replaced.
 */
export function pdfEmbedUrl(pdfUrl: string): string {
  const withoutFragment = pdfUrl.split("#", 1)[0];
  return `${withoutFragment}#view=FitH`;
}
