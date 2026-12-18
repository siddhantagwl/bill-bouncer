"use client";

/**
 * Toasts, announced to screen readers. The container is a manual popover that is re-shown whenever
 * a notice arrives, so it sits in the top layer above an open dialog (the drawer or a form).
 */
import { useEffect, useRef } from "react";
import { useSession } from "./session-provider";
import { CloseIcon } from "./icons";

const NOTICE_TONE = {
  info: "border-slate-200 bg-white text-slate-800",
  success: "border-emerald-200 bg-emerald-50 text-emerald-900",
  error: "border-red-200 bg-red-50 text-red-900",
} as const;

export function Notices() {
  const { notices, dismissNotice } = useSession();
  const containerRef = useRef<HTMLDivElement>(null);
  const newestId = notices[notices.length - 1]?.id ?? null;

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (container.matches(":popover-open")) container.hidePopover();
    // Showing it again moves it to the top of the top layer (above any dialog opened since).
    if (newestId !== null) container.showPopover();
  }, [newestId]);

  return (
    <div
      ref={containerRef}
      popover="manual"
      className="pointer-events-none inset-x-0 top-auto bottom-4 m-0 w-full flex-col [&:popover-open]:flex items-center gap-2 overflow-visible border-0 bg-transparent p-0 px-4"
      aria-live="polite"
      aria-atomic="false"
    >
      {notices.map((notice) => (
        <div
          key={notice.id}
          role={notice.tone === "error" ? "alert" : "status"}
          className={`pointer-events-auto flex w-full max-w-md items-start gap-3 rounded-xl border px-4 py-3 text-sm shadow-lg ${NOTICE_TONE[notice.tone]}`}
        >
          <p className="flex-1">{notice.text}</p>
          <button type="button" onClick={() => dismissNotice(notice.id)} className="rounded p-0.5 opacity-60 hover:opacity-100" aria-label="Dismiss">
            <CloseIcon className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
