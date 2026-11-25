import { useState, type ReactNode } from "react";
import { Save, Eye, Lock, FileText, FileDown, GitBranch, Ban } from "lucide-react";
import { HR_DOC_STATUS_LABEL, type HrDocStatus } from "@shared/docmodel";
import { Badge, Field, Modal, useToast, type Tone } from "../ui";
import "./docs.css";

const TONE: Record<HrDocStatus, Tone> = { draft: "info", final: "good", superseded: "dim", void: "bad" };

export function HrDocStatusBadge({ status, version }: { status: HrDocStatus | "new"; version?: number }) {
  if (status === "new") return <Badge tone="dim">New</Badge>;
  return (
    <Badge tone={TONE[status]}>
      {HR_DOC_STATUS_LABEL[status]}
      {version ? ` · v${version}` : ""}
    </Badge>
  );
}

type Busy = string | null | undefined;

/**
 * The actions of an HR document, in one place for every form: Save draft, Preview, Finalise (with a
 * clear warning that it locks the document), Download DOCX / PDF, Revise (reason required) and Void.
 * Buttons show only when they apply to the document's status and the person's rights.
 */
export function DocumentActions({
  status,
  version,
  canEdit = true,
  busy,
  draftStatus,
  onSaveDraft,
  onPreview,
  onView,
  onFinalise,
  onRevise,
  onVoid,
  downloads,
  finaliseNote,
  finaliseBlocked,
  canVoid = true,
  extra,
}: {
  status: HrDocStatus | "new";
  version?: number;
  canEdit?: boolean;
  busy?: Busy;
  /** e.g. <DraftStatus draft={…} /> */
  draftStatus?: ReactNode;
  onSaveDraft?: () => unknown;
  onPreview?: () => unknown;
  /** a finished document: read it in the app (the Word and PDF downloads are offered there) */
  onView?: () => unknown;
  onFinalise?: () => unknown;
  onRevise?: (reason: string) => unknown;
  onVoid?: (reason: string) => unknown;
  downloads?: { docx?: string | null; pdf?: string | null };
  /** what finalising does for this document (e.g. "The warning is filed on Thabo's personnel file.") */
  finaliseNote?: ReactNode;
  /** why this login can't finalise (the document carries someone else's signature); the button stays visible but disabled */
  finaliseBlocked?: string | null;
  /** false hides Void (a final document is voided only by a Director or the Senior Manager) */
  canVoid?: boolean;
  extra?: ReactNode;
}) {
  const toast = useToast();
  const [ask, setAsk] = useState<null | "finalise" | "revise" | "void">(null);
  const [reason, setReason] = useState("");
  const draft = status === "new" || status === "draft";
  const act = async (fn: (() => unknown) | undefined, done?: string) => {
    if (!fn) return;
    try {
      await fn();
      if (done) toast(done);
      setAsk(null);
      setReason("");
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  return (
    <div className="hrdoc-actions">
      <div className="doc-actions-state">
        <HrDocStatusBadge status={status} version={version} />
        {draft && draftStatus}
      </div>
      <div className="row doc-actions-buttons">
        {extra}
        {draft && canEdit && onSaveDraft && (
          <button className="btn" disabled={!!busy} onClick={() => void act(onSaveDraft, "Draft saved")}>
            <Save size={15} /> {busy === "saving" ? "Saving…" : "Save draft"}
          </button>
        )}
        {onPreview && (
          <button className="btn" disabled={!!busy} onClick={() => void act(onPreview)}>
            <Eye size={15} /> Preview
          </button>
        )}
        {status === "draft" && canEdit && onFinalise && (
          <button className="btn btn-primary" disabled={!!busy || !!finaliseBlocked} title={finaliseBlocked ?? undefined} onClick={() => setAsk("finalise")}>
            <Lock size={15} /> Finalise
          </button>
        )}
        {onView && (
          <button className="btn btn-primary" disabled={!!busy} onClick={() => void act(onView)}>
            <Eye size={15} /> View
          </button>
        )}
        {!onView && downloads?.docx && (
          <a className="btn" href={downloads.docx}>
            <FileText size={15} /> Download DOCX
          </a>
        )}
        {downloads?.pdf && (
          <a className="btn" href={downloads.pdf}>
            <FileDown size={15} /> Download PDF
          </a>
        )}
        {status === "final" && canEdit && onRevise && (
          <button className="btn" disabled={!!busy} onClick={() => setAsk("revise")}>
            <GitBranch size={15} /> Revise
          </button>
        )}
        {(status === "draft" || status === "final") && canEdit && canVoid && onVoid && (
          <button className="btn btn-danger" disabled={!!busy} onClick={() => setAsk("void")}>
            <Ban size={15} /> Void
          </button>
        )}
      </div>
      {status === "draft" && canEdit && finaliseBlocked && <div className="callout t-info">{finaliseBlocked}</div>}

      {ask === "finalise" && (
        <Modal
          title="Finalise this document?"
          onClose={() => setAsk(null)}
          footer={
            <>
              <button className="btn" onClick={() => setAsk(null)}>
                Cancel
              </button>
              <button className="btn btn-primary" disabled={!!busy} onClick={() => void act(onFinalise, "Finalised and filed")}>
                <Lock size={15} /> {busy === "finalising" ? "Finalising…" : "Finalise and lock"}
              </button>
            </>
          }
        >
          <div className="stack">
            <p style={{ margin: 0 }}>
              It is signed with the chosen signatory's signature and <b>locked</b>: nobody can change it or its signature afterwards. A correction is a new version
              (Revise).
            </p>
            {finaliseNote && <p className="muted" style={{ margin: 0 }}>{finaliseNote}</p>}
          </div>
        </Modal>
      )}

      {(ask === "revise" || ask === "void") && (
        <Modal
          title={ask === "revise" ? "Revise this document" : "Void this document"}
          onClose={() => setAsk(null)}
          footer={
            <>
              <button className="btn" onClick={() => setAsk(null)}>
                Cancel
              </button>
              <button
                className={ask === "revise" ? "btn btn-primary" : "btn btn-danger"}
                disabled={!!busy || reason.trim().length < 5}
                onClick={() => void act(() => (ask === "revise" ? onRevise : onVoid)?.(reason.trim()), ask === "revise" ? "New version started as a draft" : "Document voided")}
              >
                {ask === "revise" ? "Start the new version" : "Void it"}
              </button>
            </>
          }
        >
          <div className="stack">
            <p style={{ margin: 0 }}>
              {ask === "revise"
                ? `Version ${version ?? ""} stays on file exactly as signed. Version ${(version ?? 0) + 1} starts as a draft with the same details for you to correct and finalise; when it is finalised, this version is marked superseded.`
                : "The document stays on file, marked void, with your reason. It can't be used or changed again."}
            </p>
            <Field label="Reason">
              <textarea className="textarea" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} placeholder={ask === "revise" ? "e.g. The date of the incident was wrong" : "e.g. Issued to the wrong employee"} />
            </Field>
          </div>
        </Modal>
      )}
    </div>
  );
}
