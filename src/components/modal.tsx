"use client";

/**
 * A native <dialog> opened with showModal(): focus is trapped, Escape closes it, and the rest of
 * the page is inert. Used for the forms ("modal") and the bill detail ("drawer").
 */
import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from "react";
import { CloseIcon } from "./icons";

export function Modal({
  open,
  onClose,
  title,
  description,
  variant = "modal",
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  variant?: "modal" | "drawer";
  children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  // Routes stay mounted (hidden) after navigation; close the dialog when that happens.
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    return () => dialog?.close();
  }, []);

  const frameClass =
    variant === "drawer"
      ? "drawer bg-[#f7f7f4] p-0 shadow-2xl"
      : "modal m-auto w-[min(640px,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] rounded-2xl bg-white p-0 shadow-2xl";

  return (
    <dialog
      ref={dialogRef}
      className={frameClass}
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(event) => {
        // A click on the backdrop lands on the <dialog> element itself.
        if (event.target === dialogRef.current) onClose();
      }}
    >
      {open ? (
        <div className="flex h-full flex-col">
          <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-slate-200 bg-white px-5 py-4 sm:px-6">
            <div className="min-w-0">
              <h2 id={titleId} className="text-lg font-semibold text-slate-900">
                {title}
              </h2>
              {description ? <div className="mt-1 text-sm text-slate-600">{description}</div> : null}
            </div>
            <button type="button" onClick={onClose} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800" aria-label="Close">
              <CloseIcon className="size-5" />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto">{children}</div>
        </div>
      ) : null}
    </dialog>
  );
}
