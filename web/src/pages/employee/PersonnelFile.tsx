// The employee's personnel file (spec §10): the sections it holds, in the spec's order, and the HR documents being
// prepared for it. Finalised HR documents are filed into these sections automatically (Word and PDF).
import { Link } from "react-router-dom";
import { FilePlus2 } from "lucide-react";
import { hrForm } from "@shared/hrforms";
import { api, fmtDate } from "../../api";
import { Badge, useLoad } from "../../ui";
import type { FileSection } from "../../components/Documents";

/**
 * The personnel file (spec §10) in seven groups, so there are fewer places to click. `core` lists what every employee
 * should have; a group says which of those is still missing.
 */
export const PERSONNEL_FILE: (FileSection & { upload: string })[] = [
  { label: "Employment", categories: ["contract", "appointment", "letter", "verification", "undertaking"], upload: "contract", core: [{ category: "contract", label: "signed contract" }] },
  { label: "Duties & performance", categories: ["duties", "review", "knowledge"], upload: "duties", core: [{ category: "duties", label: "Duties & Responsibilities" }] },
  { label: "Discipline & grievances", categories: ["warning", "final_warning", "disciplinary", "grievance"], upload: "warning" },
  { label: "Termination", categories: ["termination", "final_pay"], upload: "termination" },
  {
    label: "Identity, tax & banking",
    categories: ["id", "tax", "work_permit", "bank", "address", "payroll", "particulars"],
    upload: "id",
    core: [
      { category: "id", label: "ID" },
      { category: "tax", label: "tax number" },
      { category: "bank", label: "bank letter" },
    ],
  },
  { label: "Qualifications & certificates", categories: ["qualification", "certificate"], upload: "qualification" },
  { label: "Other records", categories: ["supporting", "other", "licence", "prdp", "payslip", "medical", "cv"], upload: "other" },
];

/** Every kind of document the file takes, group by group. */
export const PERSONNEL_UPLOADS = PERSONNEL_FILE.flatMap((s) => s.categories);

type HrDoc = { id: number; kind: string; title: string; status: string; version: number; updated_at: string; finalised_at: string | null };

/** HR documents not yet final (drafts) — the finals are already in the sections above. */
export function HrDocsInProgress({ employeeId, canEdit }: { employeeId: number; canEdit: boolean }) {
  const { data } = useLoad(() => api.get<{ documents: HrDoc[] }>(`/api/hr-forms/documents?employee=${employeeId}&status=draft`), [employeeId]);
  const drafts = (data?.documents ?? []).filter((d) => hrForm(d.kind));
  if (!canEdit && !drafts.length) return null;
  return (
    <div className="card-body stack" style={{ gap: 8, borderBottom: "1px solid var(--line-soft)" }}>
      <div className="row-between">
        <div className="dim">
          {drafts.length ? `${drafts.length} HR document${drafts.length === 1 ? "" : "s"} being drafted` : ""}
        </div>
        {canEdit && (
          <Link className="btn btn-sm" to={`/hr-documents?new=1&employee=${employeeId}`}>
            <FilePlus2 size={14} /> New HR document
          </Link>
        )}
      </div>
      {drafts.map((d) => (
        <Link key={d.id} to={`/hr-documents/${d.id}`} className="row" style={{ gap: 8 }}>
          <Badge tone="warn">Draft</Badge>
          <span>{d.title}</span>
          <span className="dim">· updated {fmtDate(d.updated_at)}</span>
        </Link>
      ))}
    </div>
  );
}
