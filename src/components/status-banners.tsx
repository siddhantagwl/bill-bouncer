"use client";

import { useSession } from "./session-provider";
import { SparkIcon } from "./icons";

/** Slim banners for demo mode (no AI key) and replay mode (budget nearly used up). */
export function StatusBanners() {
  const { view } = useSession();
  if (!view) return null;
  const replaying = !view.offline && (view.budget.replayMode || view.budget.exhausted);

  return (
    <div className="flex flex-col">
      {view.offline ? (
        <p className="border-b border-sky-200 bg-sky-50 px-4 py-2 text-center text-sm text-sky-900">
          <SparkIcon className="mr-1.5 inline size-4 align-[-3px]" />
          Demo mode: no AI key is set, so a scripted assistant runs the same checks for free.
        </p>
      ) : null}
      {replaying ? (
        <p className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-center text-sm text-amber-900">
          Today&apos;s free AI budget is nearly used up, so these results replay an earlier live run.
        </p>
      ) : null}
    </div>
  );
}
