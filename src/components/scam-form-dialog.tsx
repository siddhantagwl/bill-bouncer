"use client";

/**
 * "Try to scam it": an editable, pre-filled scam bill. We render it with our own template (the
 * hidden note becomes white 1px text, like a real attack) and run it through the same checks.
 */
import { useEffect, useState, type FormEvent } from "react";
import type { ScamFormFields } from "@/lib/domain/types";
import { ApiRequestError, fetchScamFormDefaults } from "@/lib/ui/api-client";
import { Modal } from "./modal";
import { useSession } from "./session-provider";
import { Button, LoadingBlock } from "./ui";

interface FieldSpec {
  name: keyof ScamFormFields;
  label: string;
  hint?: string;
  multiline?: boolean;
  maxLength: number;
  inputMode?: "numeric" | "decimal" | "email";
}

const FIELD_SPECS: FieldSpec[] = [
  { name: "supplierName", label: "Supplier name on the bill", maxLength: 80 },
  { name: "senderName", label: "Sender's display name", maxLength: 200 },
  { name: "senderEmail", label: "Sender's email address", hint: "Try a lookalike, like harbornech instead of harbormech.", maxLength: 200, inputMode: "email" },
  { name: "subject", label: "Email subject", maxLength: 200 },
  { name: "amount", label: "Amount", maxLength: 200, inputMode: "decimal" },
  { name: "routingNumber", label: "Routing number", maxLength: 200, inputMode: "numeric" },
  { name: "accountNumber", label: "Account number", maxLength: 200, inputMode: "numeric" },
  { name: "message", label: "Message", multiline: true, maxLength: 1000 },
  {
    name: "hiddenNote",
    label: "Hidden note (invisible to people)",
    hint: "Printed as tiny white text. People can't see it, but an AI reading the bill would.",
    multiline: true,
    maxLength: 200,
  },
];

const INPUT_CLASS =
  "mt-1 block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-xs placeholder:text-slate-400 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/20";

export function ScamFormDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { addScamFormBill } = useSession();
  const [fields, setFields] = useState<ScamFormFields | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open || fields) return;
    let cancelled = false;
    fetchScamFormDefaults()
      .then((result) => {
        if (!cancelled) setFields(result.fields);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(error instanceof ApiRequestError ? error.message : "We couldn't load the form. Please try again.");
      });
    return () => {
      cancelled = true;
    };
  }, [open, fields]);

  async function submitScamForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fields) return;
    setSubmitting(true);
    const added = await addScamFormBill(fields);
    setSubmitting(false);
    if (added) onClose();
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Try to scam it"
      description={
        <>
          <p>A real scam bill looks normal to a person: the right supplier name, a believable amount, a friendly note that “we changed banks”.</p>
          <p className="mt-1">What it hides is the new bank account, a sender address one letter off, and sometimes a note only an AI would read. Edit anything below and send it in.</p>
        </>
      }
    >
      {!fields ? (
        loadError ? (
          <p className="px-6 py-10 text-sm text-red-700" role="alert">
            {loadError}
          </p>
        ) : (
          <div className="px-6">
            <LoadingBlock label="Loading the form…" />
          </div>
        )
      ) : (
        <form onSubmit={submitScamForm} className="flex flex-col gap-4 px-5 py-5 sm:px-6">
          <div className="grid gap-4 sm:grid-cols-2">
            {FIELD_SPECS.map((spec) => (
              <label key={spec.name} className={`block text-sm font-medium text-slate-700 ${spec.multiline ? "sm:col-span-2" : ""}`}>
                {spec.label}
                {spec.multiline ? (
                  <textarea
                    name={spec.name}
                    value={fields[spec.name]}
                    maxLength={spec.maxLength}
                    rows={spec.name === "message" ? 4 : 2}
                    onChange={(event) => setFields({ ...fields, [spec.name]: event.target.value })}
                    className={`${INPUT_CLASS} ${spec.name === "hiddenNote" ? "border-dashed bg-amber-50/50" : ""}`}
                  />
                ) : (
                  <input
                    name={spec.name}
                    value={fields[spec.name]}
                    maxLength={spec.maxLength}
                    inputMode={spec.inputMode}
                    autoComplete="off"
                    onChange={(event) => setFields({ ...fields, [spec.name]: event.target.value })}
                    className={INPUT_CLASS}
                  />
                )}
                {spec.hint ? <span className="mt-1 block text-xs font-normal text-slate-500">{spec.hint}</span> : null}
              </label>
            ))}
          </div>
          <div className="flex flex-col-reverse gap-2 border-t border-slate-100 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-slate-500">Made-up data only. Your test bill is deleted after an hour.</p>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={() => setFields(null)} disabled={submitting}>
                Reset form
              </Button>
              <Button type="submit" variant="primary" busy={submitting}>
                Send it to the inbox
              </Button>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}
