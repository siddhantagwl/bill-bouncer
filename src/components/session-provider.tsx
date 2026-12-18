"use client";

/**
 * Holds the visitor's SessionView for every screen (it lives in the root layout, so it survives
 * navigation), runs bill checks 3 at a time with live per-card progress, and exposes the actions.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { BillRun, CallOutcome, ScamFormFields, SessionView } from "@/lib/domain/types";
import {
  ApiRequestError,
  fetchSessionView,
  postCallSupplier,
  postCheckBill,
  postPdfBill,
  postResetSession,
  postScamFormBill,
  postSignDrafts,
  type SignResult,
} from "@/lib/ui/api-client";
import type { CheckProgress } from "@/lib/ui/format";

/** The browser sends at most this many checks at once (design section 2). */
export const MAX_PARALLEL_CHECKS = 3;
/** When the card moves from "Reading the bill" to "Checking" (the server doesn't stream stages). */
const READING_STAGE_MS = 1400;

export interface Notice {
  id: number;
  tone: "info" | "success" | "error";
  text: string;
}

interface SessionContextValue {
  view: SessionView | null;
  loadError: string | null;
  progress: Record<string, CheckProgress>;
  /** True while any check request is in flight or queued. */
  isChecking: boolean;
  notices: Notice[];
  openBillId: string | null;
  openBill: (billId: string) => void;
  closeBill: () => void;
  dismissNotice: (id: number) => void;
  reloadView: () => Promise<void>;
  checkBills: (billIds: string[]) => Promise<void>;
  addScamFormBill: (fields: ScamFormFields) => Promise<boolean>;
  addPdfBill: (file: File) => Promise<boolean>;
  signDrafts: (items: { draftId: string; token: string }[]) => Promise<SignResult[] | null>;
  callSupplier: (billId: string) => Promise<CallOutcome | null>;
  startOver: () => Promise<void>;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error("useSession() must be used inside <SessionProvider>.");
  return value;
}

function messageFromError(error: unknown): string {
  if (error instanceof ApiRequestError) return error.message;
  if (error instanceof Error) return error.message;
  return "Something went wrong. Please try again.";
}

/**
 * Responses to parallel checks can arrive out of order, so a later-arriving view may predate a run
 * we already showed. Keep every run this page has received on top until the next full reload.
 */
function overlayReceivedRuns(view: SessionView, receivedRuns: Map<string, BillRun>): SessionView {
  if (receivedRuns.size === 0) return view;
  const runs = { ...view.runs };
  for (const [billId, run] of receivedRuns) {
    const shown = runs[billId];
    if (!shown || shown.startedAt < run.startedAt) runs[billId] = run;
  }
  return { ...view, runs };
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [view, setView] = useState<SessionView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, CheckProgress>>({});
  const [activeChecks, setActiveChecks] = useState(0);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [openBillId, setOpenBillId] = useState<string | null>(null);
  const receivedRuns = useRef(new Map<string, BillRun>());
  const nextNoticeId = useRef(1);

  const pushNotice = useCallback((tone: Notice["tone"], text: string) => {
    const id = nextNoticeId.current++;
    setNotices((current) => [...current.slice(-2), { id, tone, text }]);
    window.setTimeout(() => setNotices((current) => current.filter((notice) => notice.id !== id)), tone === "error" ? 9000 : 5000);
  }, []);

  const dismissNotice = useCallback((id: number) => {
    setNotices((current) => current.filter((notice) => notice.id !== id));
  }, []);

  const acceptView = useCallback((next: SessionView) => {
    setView(overlayReceivedRuns(next, receivedRuns.current));
  }, []);

  const reloadView = useCallback(async () => {
    try {
      const fresh = await fetchSessionView();
      receivedRuns.current.clear();
      setView(fresh);
      setLoadError(null);
    } catch (error) {
      setLoadError(messageFromError(error));
    }
  }, []);

  // First load: state is only set from the promise callbacks, never synchronously in the effect.
  useEffect(() => {
    let cancelled = false;
    fetchSessionView().then(
      (fresh) => {
        if (cancelled) return;
        receivedRuns.current.clear();
        setView(fresh);
        setLoadError(null);
      },
      (error: unknown) => {
        if (!cancelled) setLoadError(messageFromError(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const setBillProgress = useCallback((billId: string, next: CheckProgress | null) => {
    setProgress((current) => {
      const copy = { ...current };
      if (next === null) delete copy[billId];
      else copy[billId] = next;
      return copy;
    });
  }, []);

  /** Checks one bill; returns false when it failed (the error is shown as a notice). */
  const checkOneBill = useCallback(
    async (billId: string): Promise<{ ok: boolean; stopBatch: boolean }> => {
      setBillProgress(billId, "reading");
      const stageTimer = window.setTimeout(() => {
        setProgress((current) => (current[billId] === "reading" ? { ...current, [billId]: "checking" } : current));
      }, READING_STAGE_MS);
      try {
        const result = await postCheckBill(billId);
        receivedRuns.current.set(billId, result.run);
        acceptView(result.view);
        setBillProgress(billId, "done");
        return { ok: true, stopBatch: false };
      } catch (error) {
        setBillProgress(billId, "failed");
        pushNotice("error", messageFromError(error));
        // Budget or rate limits apply to every remaining bill too: stop instead of failing each one.
        const stopBatch = error instanceof ApiRequestError && error.status === 429;
        return { ok: false, stopBatch };
      } finally {
        window.clearTimeout(stageTimer);
      }
    },
    [acceptView, pushNotice, setBillProgress],
  );

  const checkBills = useCallback(
    async (billIds: string[]) => {
      const queue = [...new Set(billIds)];
      if (queue.length === 0) return;
      setProgress((current) => ({ ...current, ...Object.fromEntries(queue.map((id) => [id, "waiting" as const])) }));
      setActiveChecks((count) => count + queue.length);

      let stopped = false;
      let failures = 0;
      const runWorker = async () => {
        for (let billId = queue.shift(); billId !== undefined; billId = queue.shift()) {
          if (stopped) {
            setBillProgress(billId, null);
            setActiveChecks((count) => count - 1);
            continue;
          }
          const outcome = await checkOneBill(billId);
          if (!outcome.ok) failures += 1;
          if (outcome.stopBatch) stopped = true;
          setActiveChecks((count) => count - 1);
        }
      };
      await Promise.all(Array.from({ length: Math.min(MAX_PARALLEL_CHECKS, queue.length) }, runWorker));

      // One consistent picture once everything is in (totals, drafts, audit).
      await reloadView();
      if (failures === 0) {
        window.setTimeout(() => setProgress((current) => Object.fromEntries(Object.entries(current).filter(([, p]) => p !== "done"))), 1200);
      }
    },
    [checkOneBill, reloadView, setBillProgress],
  );

  const addScamFormBill = useCallback(
    async (fields: ScamFormFields) => {
      try {
        const result = await postScamFormBill(fields);
        acceptView(result.view);
        pushNotice("info", "Your test bill is in the inbox. Checking it now…");
        // Show the verdict straight away: open the bill once its check is done.
        void checkBills([result.item.id]).then(() => setOpenBillId(result.item.id));
        return true;
      } catch (error) {
        pushNotice("error", messageFromError(error));
        return false;
      }
    },
    [acceptView, checkBills, pushNotice],
  );

  const addPdfBill = useCallback(
    async (file: File) => {
      try {
        const result = await postPdfBill(file);
        acceptView(result.view);
        pushNotice("info", "Your PDF is in the inbox. Checking it now…");
        void checkBills([result.item.id]).then(() => setOpenBillId(result.item.id));
        return true;
      } catch (error) {
        pushNotice("error", messageFromError(error));
        return false;
      }
    },
    [acceptView, checkBills, pushNotice],
  );

  const signDrafts = useCallback(
    async (items: { draftId: string; token: string }[]) => {
      try {
        const result = await postSignDrafts(items);
        acceptView(result.view);
        const signedCount = result.results.filter((r) => r.ok).length;
        const refused = result.results.filter((r) => !r.ok);
        if (signedCount > 0) {
          pushNotice("success", `${signedCount === 1 ? "Payment" : `${signedCount} payments`} scheduled in the sandbox bank. No real money moves.`);
        }
        for (const item of refused) pushNotice("error", item.reason ?? "That payment couldn't be signed.");
        return result.results;
      } catch (error) {
        pushNotice("error", messageFromError(error));
        return null;
      }
    },
    [acceptView, pushNotice],
  );

  const callSupplier = useCallback(
    async (billId: string) => {
      try {
        const result = await postCallSupplier(billId);
        receivedRuns.current.delete(billId);
        acceptView(result.view);
        return result.outcome;
      } catch (error) {
        pushNotice("error", messageFromError(error));
        return null;
      }
    },
    [acceptView, pushNotice],
  );

  const startOver = useCallback(async () => {
    try {
      const result = await postResetSession();
      receivedRuns.current.clear();
      setProgress({});
      setOpenBillId(null);
      setView(result.view);
      pushNotice("info", "Started over with a fresh inbox.");
    } catch (error) {
      pushNotice("error", messageFromError(error));
    }
  }, [pushNotice]);

  const value = useMemo<SessionContextValue>(
    () => ({
      view,
      loadError,
      progress,
      isChecking: activeChecks > 0,
      notices,
      openBillId,
      openBill: setOpenBillId,
      closeBill: () => setOpenBillId(null),
      dismissNotice,
      reloadView,
      checkBills,
      addScamFormBill,
      addPdfBill,
      signDrafts,
      callSupplier,
      startOver,
    }),
    [view, loadError, progress, activeChecks, notices, openBillId, dismissNotice, reloadView, checkBills, addScamFormBill, addPdfBill, signDrafts, callSupplier, startOver],
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}
