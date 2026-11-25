// Data hooks for HR documents: the signatory list, one versioned document with its actions, and
// previews of unsaved forms.
import { useCallback, useEffect, useState } from "react";
import type { DataChange, HrDocStatus } from "@shared/docmodel";
import { api } from "../api";

export type Signatory = {
  id: number;
  first_name: string;
  last_name: string;
  name: string;
  designation: string;
  initials: string;
  active: boolean;
  user_id: number | null;
  // only for HR (team.edit) and the signatory themself
  email?: string | null;
  phone?: string | null;
  signature_style?: string;
  signature_mode?: "style" | "image";
  has_image?: boolean;
  signature_image_at?: string | null;
  updated_at?: string;
};

export type SignatoriesResponse = { signatories: Signatory[]; canManage: boolean; canLink?: boolean; me: number | null };

// one request per page view, shared by every picker on the page
let cache: { all: boolean; at: number; p: Promise<SignatoriesResponse> } | null = null;
const listeners = new Set<() => void>();

/** Reload every signatory list on the page (after an edit). */
export function invalidateSignatories() {
  cache = null;
  for (const l of listeners) l();
}

export function useSignatories(opts: { all?: boolean } = {}) {
  const all = !!opts.all;
  const [data, setData] = useState<SignatoriesResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const l = () => setTick((t) => t + 1);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
  useEffect(() => {
    let live = true;
    if (!cache || cache.all !== all || Date.now() - cache.at > 60_000) {
      cache = { all, at: Date.now(), p: api.get<SignatoriesResponse>(`/api/docs/signatories${all ? "?all=1" : ""}`) };
    }
    cache.p.then(
      (d) => live && (setData(d), setError(null)),
      (e: Error) => {
        cache = null;
        if (live) setError(e.message);
      },
    );
    return () => {
      live = false;
    };
  }, [all, tick]);
  return { data, error, reload: invalidateSignatories };
}

/** The picture URL of a signatory's signature as it would be printed now (changes when they update it). */
export const signatureUrl = (s: Pick<Signatory, "id" | "updated_at">) => `/api/docs/signatories/${s.id}/signature.png?v=${encodeURIComponent(s.updated_at ?? "")}`;

// ---------------------------------------------------------------- one versioned document

export type HrDocSigner = { party: string; role: string; name: string; designation: string | null; initials: string | null; date: string | null; mode: string | null; style: string | null; hasImage: boolean };
export type HrDocEvent = { id: number; at: string; action: string; from_status: string | null; to_status: string | null; note: string | null; by: string | null; changes: DataChange[] };
export type HrDocVersion = { id: number; version: number; status: HrDocStatus; title: string; created_at: string; finalised_at: string | null; revision_reason: string | null; void_reason: string | null; finalised_by: string | null };

export type HrDocDetail<T = Record<string, unknown>> = {
  document: {
    id: number;
    familyId: number;
    version: number;
    supersedesId: number | null;
    kind: string;
    kindLabel: string;
    employeeId: number;
    status: HrDocStatus;
    title: string;
    data: T;
    signers: HrDocSigner[];
    revisionReason: string | null;
    voidReason: string | null;
    createdAt: string;
    createdBy: string | null;
    updatedAt: string;
    finalisedAt: string | null;
    finalisedBy: string | null;
    voidedAt: string | null;
    voidedBy: string | null;
    files: { docx: number | null; pdf: number | null };
    intact: boolean | null;
  };
  versions: HrDocVersion[];
  events: HrDocEvent[];
  /** the printed wording (labels, notices, signing lines) */
  wording?: Record<string, string>;
  can: { edit: boolean; finalise: boolean; finaliseBlocked?: string | null; revise: boolean; void: boolean };
  existed?: boolean;
};

export const hrDocFileUrl = (id: number, format: "pdf" | "docx", inline = false) => `/api/docs/hr-documents/${id}/file/${format}${inline ? "?inline=1" : ""}`;

/**
 * Load and act on one HR document. `create` starts a new draft (then the hook follows it); `save`
 * refuses to overwrite a newer save by someone else (409). Revise moves the hook to the new version.
 */
export function useHrDocument<T = Record<string, unknown>>(initialId: number | null) {
  const [id, setId] = useState<number | null>(initialId);
  const [doc, setDoc] = useState<HrDocDetail<T> | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => setId(initialId), [initialId]);
  useEffect(() => {
    if (!id) {
      setDoc(null);
      return;
    }
    let live = true;
    api.get<HrDocDetail<T>>(`/api/docs/hr-documents/${id}`).then(
      (d) => live && (setDoc(d), setError(null)),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [id]);

  const run = useCallback(async (label: string, fn: () => Promise<HrDocDetail<T>>) => {
    setBusy(label);
    try {
      const d = await fn();
      setDoc(d);
      setId(d.document.id);
      setError(null);
      return d;
    } finally {
      setBusy(null);
    }
  }, []);

  return {
    id,
    doc,
    error,
    busy,
    open: setId,
    reload: () => id && run("loading", () => api.get(`/api/docs/hr-documents/${id}`)),
    create: (kind: string, employeeId: number, data: T) => run("saving", () => api.post(`/api/docs/hr-documents`, { kind, employeeId, data })),
    save: (data: T) => run("saving", () => api.patch(`/api/docs/hr-documents/${id}`, { data, baseUpdatedAt: doc?.document.updatedAt ?? null })),
    finalise: () => run("finalising", () => api.post(`/api/docs/hr-documents/${id}/finalise`)),
    revise: (reason: string) => run("revising", () => api.post(`/api/docs/hr-documents/${id}/revise`, { reason })),
    voidDoc: (reason: string) => run("voiding", () => api.post(`/api/docs/hr-documents/${id}/void`, { reason })),
  };
}

/** Render unsaved form data as a PDF preview (marked DRAFT); returns the URL to show. */
export async function previewUnsaved(kind: string, employeeId: number | null, data: unknown) {
  return api.post<{ url: string; title: string }>("/api/docs/preview", { kind, employeeId, data });
}
