"use client";

/**
 * "Drop in a bill (PDF)": drag and drop or pick a PDF (up to 500 KB). It is checked like any other
 * bill and deleted after an hour.
 */
import { useId, useRef, useState, type DragEvent } from "react";
import { describeUploadProblem } from "@/lib/ui/pdf-upload";
import { UploadIcon } from "./icons";
import { Modal } from "./modal";
import { useSession } from "./session-provider";
import { Button } from "./ui";

export function PdfDropDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { addPdfBill } = useSession();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);

  async function uploadChosenFile(file: File | undefined) {
    if (!file) return;
    const issue = describeUploadProblem(file);
    setProblem(issue);
    if (issue) return;
    setUploading(true);
    const added = await addPdfBill(file);
    setUploading(false);
    if (inputRef.current) inputRef.current.value = "";
    if (added) onClose();
  }

  function handleDrop(event: DragEvent<HTMLLabelElement>) {
    event.preventDefault();
    setDragging(false);
    void uploadChosenFile(event.dataTransfer.files[0]);
  }

  return (
    <Modal open={open} onClose={onClose} title="Drop in a bill (PDF)" description="Bill Bouncer reads it and runs the same nine checks as every other bill.">
      <div className="flex flex-col gap-4 px-5 py-5 sm:px-6">
        <label
          htmlFor={inputId}
          onDragOver={(event) => {
            event.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          className={`flex cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl border-2 border-dashed px-6 py-12 text-center transition-colors ${
            dragging ? "border-teal-600 bg-teal-50" : "border-slate-300 bg-slate-50 hover:border-slate-400"
          }`}
        >
          <span className="flex size-12 items-center justify-center rounded-full bg-white text-teal-700 shadow-xs ring-1 ring-slate-200">
            <UploadIcon className="size-6" />
          </span>
          <span className="text-base font-medium text-slate-800">{uploading ? "Uploading…" : "Drag a PDF here, or click to choose one"}</span>
          <span className="text-sm text-slate-500">PDF only, up to 500 KB</span>
          <input
            id={inputId}
            ref={inputRef}
            type="file"
            accept="application/pdf,.pdf"
            className="sr-only"
            disabled={uploading}
            onChange={(event) => void uploadChosenFile(event.target.files?.[0])}
          />
        </label>
        {problem ? (
          <p className="text-sm text-red-700" role="alert">
            {problem}
          </p>
        ) : null}
        <p className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Please don&apos;t upload a real invoice with personal or bank details. Use a sample or a made-up bill. Files are deleted after an hour.
        </p>
        <div className="flex justify-end">
          <Button variant="ghost" onClick={onClose} disabled={uploading}>
            Cancel
          </Button>
        </div>
      </div>
    </Modal>
  );
}
