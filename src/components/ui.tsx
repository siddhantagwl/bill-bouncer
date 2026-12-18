/**
 * Small shared building blocks: buttons, lane badges, cards, checklist status icons.
 */
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { LANE_META } from "@/lib/domain/lanes";
import type { Lane } from "@/lib/domain/types";
import { CHECK_STATUS_LABEL, toneClassesForLane, type ChecklistStatus } from "@/lib/ui/format";
import { CheckIcon, CrossIcon, DotIcon, QuestionIcon, SpinnerIcon, WarnIcon } from "./icons";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-teal-700 text-white shadow-sm hover:bg-teal-800 disabled:bg-teal-700/50",
  secondary: "bg-white text-slate-800 ring-1 ring-inset ring-slate-300 shadow-xs hover:bg-slate-50 disabled:text-slate-400",
  ghost: "text-slate-700 hover:bg-slate-100 disabled:text-slate-400",
  danger: "bg-white text-red-700 ring-1 ring-inset ring-red-200 hover:bg-red-50",
};

export function Button({
  variant = "secondary",
  size = "md",
  busy = false,
  className = "",
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; size?: "sm" | "md" | "lg"; busy?: boolean }) {
  const sizeClass = size === "lg" ? "h-12 px-5 text-base" : size === "sm" ? "h-8 px-3 text-sm" : "h-10 px-4 text-sm";
  return (
    <button
      type="button"
      className={`inline-flex items-center justify-center gap-2 rounded-lg font-medium transition-colors disabled:cursor-not-allowed ${sizeClass} ${BUTTON_VARIANTS[variant]} ${className}`}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy ? <SpinnerIcon /> : null}
      {children}
    </button>
  );
}

export function LaneBadge({ lane, size = "md" }: { lane: Lane; size?: "sm" | "md" }) {
  const tone = toneClassesForLane(lane);
  const sizeClass = size === "sm" ? "px-2 py-0.5 text-xs" : "px-2.5 py-1 text-sm";
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full font-medium ring-1 ring-inset ${tone.badge} ${sizeClass}`}>
      <span className={`size-1.5 rounded-full ${tone.dot}`} aria-hidden />
      {LANE_META[lane].label}
    </span>
  );
}

export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`rounded-2xl border border-slate-200 bg-white shadow-xs ${className}`}>{children}</div>;
}

const STATUS_STYLE: Record<ChecklistStatus, { className: string; icon: (props: { className?: string }) => ReactNode }> = {
  pass: { className: "bg-emerald-100 text-emerald-700", icon: CheckIcon },
  fail: { className: "bg-red-100 text-red-700", icon: CrossIcon },
  warn: { className: "bg-amber-100 text-amber-700", icon: WarnIcon },
  unknown: { className: "bg-slate-100 text-slate-500", icon: QuestionIcon },
  pending: { className: "bg-slate-100 text-slate-300", icon: DotIcon },
};

export function CheckStatusIcon({ status, checking = false }: { status: ChecklistStatus; checking?: boolean }) {
  if (checking) {
    return (
      <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-teal-50 text-teal-600" aria-label="Checking">
        <SpinnerIcon className="size-3.5" />
      </span>
    );
  }
  const style = STATUS_STYLE[status];
  const Icon = style.icon;
  return (
    <span className={`inline-flex size-5 shrink-0 items-center justify-center rounded-full ${style.className}`} role="img" aria-label={CHECK_STATUS_LABEL[status]}>
      <Icon className="size-3.5" />
    </span>
  );
}

export function PageIntro({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="mb-8">
      <h1 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl">{title}</h1>
      {children ? <div className="mt-2 max-w-2xl text-base text-slate-600">{children}</div> : null}
    </div>
  );
}

export function LoadingBlock({ label = "Loading…" }: { label?: string }) {
  return (
    <div className="flex items-center gap-3 py-16 text-slate-500" role="status">
      <SpinnerIcon className="size-5" />
      <span>{label}</span>
    </div>
  );
}
