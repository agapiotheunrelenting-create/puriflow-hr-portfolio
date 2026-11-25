// Before & after for contracts, letters, HR forms (warnings, hearings, reviews…) and templates. Each kind lists its
// points in time (every version, and for drafts every saved correction) and can rebuild what the document said at any
// of them; two points are compared detail by detail and word by word. Restricted details stay hidden from people who
// may not see them, in the details and in the wording alike.
import type { Request } from "express";
import {
  contractFamily,
  contractStatusInfo,
  maskChanges,
  placeholderLabel,
  placeholderRestriction,
  type ViewerCaps,
} from "../../../shared/team.js";
import { RATING_LABELS, hrForm, selectValue, type DutySection, type FormDef, type Person, type Rating } from "../../../shared/hrforms.js";
import { longDate, type DataChange } from "../../../shared/docmodel.js";
import { diffLines, linesOfBlocks, type DocLine, type FieldDiff, type LineDiff } from "../../../shared/redline.js";
import { one, q } from "../db.js";
import { decryptBuffer, unseal } from "../crypto.js";
import { HttpError } from "../http.js";
import { can } from "../auth.js";
import { audit } from "../audit.js";
import { allowedValues, capsOf, loadTemplate, renderTemplate } from "../team/letters.js";
import { compareContracts, contractValues, SIGNATURE_FIELD, type ContractRow } from "../team/contracts.js";
import { assertView, kindOf, loadEmployee, loadRow, maskData, parseData, prepareModel, wordingOfRow, type HrDocRow } from "./hrdocs.js";
import { docxToBlocks } from "./wordtemplates.js";
import { loadVersion } from "./templates.js";
import { wordingDetail, wordingItems } from "./wording.js";

/** A moment the document can be compared at. Keys are opaque to the web; oldest first. */
export type Point = { key: string; label: string; at: string | Date | null; by: string | null };
type Snapshot = { fields: { key: string; label: string; value: string | null; restricted?: "sensitive" | "pay" | null }[]; lines: DocLine[] };
type Provider = {
  title(req: Request, id: string): Promise<string>;
  points(req: Request, id: string): Promise<{ points: Point[]; after: string; before: string | null }>;
  snapshot(req: Request, id: string, key: string): Promise<Snapshot>;
  tabs: ("changes" | "document")[];
};

// ---------------------------------------------------------------- rewinding saved changes

type Path = (string | number)[];
const parsePath = (p: string): Path => [...p.matchAll(/([^.[\]]+)|\[(\d+)\]/g)].map((m) => (m[2] !== undefined ? Number(m[2]) : m[1]!));

function getAt(o: unknown, path: Path): unknown {
  let cur = o;
  for (const k of path) cur = cur == null ? undefined : (cur as Record<string | number, unknown>)[k];
  return cur;
}

function setAt(o: Record<string, unknown>, path: Path, value: unknown) {
  let cur: Record<string | number, unknown> = o;
  path.forEach((k, i) => {
    if (i === path.length - 1) cur[k] = value;
    else {
      if (cur[k] == null || typeof cur[k] !== "object") cur[k] = typeof path[i + 1] === "number" ? [] : {};
      cur = cur[k] as Record<string | number, unknown>;
    }
  });
}

/** What a value looked like: the same kind of thing as the value now there (or as its neighbour in the same list). */
function shapeLike(state: Record<string, unknown>, path: Path): unknown {
  const here = getAt(state, path);
  if (here !== undefined) return here;
  const at = path.findIndex((k) => typeof k === "number");
  if (at < 0) return undefined;
  for (let i = 0; i < 5; i++) {
    const v = getAt(state, [...path.slice(0, at), i, ...path.slice(at + 1)]);
    if (v !== undefined) return v;
  }
  return undefined;
}

function typed(old: string | null, like: unknown): unknown {
  if (old === null) return Array.isArray(like) ? [] : like !== null && typeof like === "object" ? {} : typeof like === "number" ? null : typeof like === "boolean" ? false : "";
  if (typeof like === "number") return Number.isFinite(Number(old)) ? Number(old) : old;
  if (typeof like === "boolean") return old === "true";
  return old;
}

const blank = (v: unknown): boolean =>
  v == null || v === "" || (Array.isArray(v) ? v.every(blank) : typeof v === "object" ? Object.values(v as object).every(blank) : false);

function dropBlankItems(v: unknown): unknown {
  if (Array.isArray(v)) return v.filter((x) => !(x !== null && typeof x === "object" && blank(x))).map(dropBlankItems);
  if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v as object).map(([k, x]) => [k, dropBlankItems(x)]));
  return v;
}

/** Undo saved field changes, newest first: the form as it was before them. */
export function rewind(data: Record<string, unknown>, changes: DataChange[][]): Record<string, unknown> {
  let state = structuredClone(data);
  for (const set of changes) {
    for (const c of set) {
      const path = parsePath(c.field);
      if (!path.length) continue;
      setAt(state, path, typed(c.old, shapeLike(state, path)));
    }
    state = dropBlankItems(state) as Record<string, unknown>;
  }
  return state;
}

// ---------------------------------------------------------------- HR forms

type FormState = { at: Date; by: string | null; action: string; changes: DataChange[]; dataEnc: string | null };

async function formFamily(req: Request, id: number) {
  const row = await loadRow(id);
  const def = kindOf(row.kind);
  assertView(req, def);
  const rows = (await q<HrDocRow>("select * from hr_documents where family_id = $1 order by version", [row.family_id])).rows;
  return { row, def, rows };
}

async function formStates(rowId: number): Promise<FormState[]> {
  return (
    await q<{ at: Date; by: string | null; action: string; changes_enc: string | null; data_enc: string | null }>(
      `select e.at, u.name as by, e.action, e.changes_enc, e.data_enc from hr_document_events e left join users u on u.id = e.by_user
        where e.document_id = $1 and e.action in ('created', 'revision_created', 'edited') order by e.at, e.id`,
      [rowId],
    )
  ).rows.map((e) => ({ at: e.at, by: e.by, action: e.action, changes: unseal<DataChange[]>(e.changes_enc) ?? [], dataEnc: e.data_enc }));
}

/** The form's data after its k-th save. */
async function formDataAt(row: HrDocRow, k: number) {
  const states = await formStates(row.id);
  if (!states.length) return unseal<Record<string, unknown>>(row.data_enc) ?? {};
  const last = states.length - 1;
  const at = Math.max(0, Math.min(k, last));
  // the nearest exact copy at or after it (the document itself is the newest), then the corrections in between undone
  let j = at;
  while (j < last && !states[j]!.dataEnc) j++;
  const from = j === last && !states[j]!.dataEnc ? (unseal<Record<string, unknown>>(row.data_enc) ?? {}) : (unseal<Record<string, unknown>>(states[j]!.dataEnc) ?? {});
  return rewind(
    from,
    states
      .slice(at + 1, j + 1)
      .reverse()
      .map((s) => s.changes),
  );
}

const STATUS_WORD: Record<string, string> = { draft: "now", final: "final", superseded: "final (replaced)", void: "void" };

const formProvider: Provider = {
  tabs: ["changes", "document"],
  async title(req, id) {
    const { row } = await formFamily(req, Number(id));
    const e = await loadEmployee(row.employee_id);
    return `${row.title} · ${e.first_name} ${e.last_name}`;
  },
  async points(req, id) {
    const { row, rows } = await formFamily(req, Number(id));
    const points: Point[] = [];
    let after = "";
    let before: string | null = null;
    for (const r of rows) {
      const states = await formStates(r.id);
      const n = Math.max(1, states.length);
      for (let k = 0; k < n; k++) {
        const s = states[k];
        const stage = k === 0 ? (r.version > 1 ? "started" : "first saved") : `correction ${k}`;
        const end = k === n - 1 ? ` · ${STATUS_WORD[r.status] ?? r.status}` : "";
        points.push({ key: `${r.id}.${k}`, label: `v${r.version} · ${stage}${end}`, at: s?.at ?? r.created_at, by: s?.by ?? null });
      }
      if (r.id === row.id) {
        after = `${r.id}.${n - 1}`;
        const prev = rows.find((x) => x.version === r.version - 1);
        // corrections since the last final version; otherwise since this one was first saved
        if (prev) before = `${prev.id}.${Math.max(1, (await formStates(prev.id)).length) - 1}`;
        else if (n > 1) before = `${r.id}.0`;
      }
    }
    return { points, after, before };
  },
  async snapshot(req, id, key) {
    const { rows } = await formFamily(req, Number(id));
    const [rid, k] = key.split(".").map(Number);
    const r = rows.find((x) => x.id === rid);
    if (!r || !Number.isInteger(k)) throw new HttpError(404, "That version isn't there any more.");
    const def = kindOf(r.kind);
    const raw = await formDataAt(r, k!);
    let data: Record<string, unknown>;
    try {
      data = parseData(def, raw, false) as Record<string, unknown>;
    } catch {
      data = raw; // an old save that no longer passes today's checks is shown as it was
    }
    data = maskData(def, data, req);
    const emp = await loadEmployee(r.employee_id);
    const wording = await wordingOfRow(r);
    const prep = await prepareModel(def, data, emp, { status: r.status === "draft" ? "draft" : r.status, version: r.version, familyId: r.family_id, forFinal: false, userId: req.user?.id, wording });
    const form = hrForm(r.kind);
    return {
      fields: form ? await formFields(form, data, wording.wording) : genericFields(data),
      lines: linesOfBlocks(prep.model.blocks, { title: prep.model.title, subtitle: prep.model.subtitle, date: prep.model.date }),
    };
  },
};

/** A form's details as people read them (dates written out, dropdowns with their "Other", who signs by name). */
async function formFields(def: FormDef, d: Record<string, unknown>, wording: Record<string, string>): Promise<Snapshot["fields"]> {
  const out: Snapshot["fields"] = [];
  const label = (key: string, fallback: string) => wording[`label.${key}`] || fallback;
  for (const f of def.fields) {
    const v = d[f.key];
    const name = label(f.key, f.label);
    switch (f.type) {
      case "text":
      case "long":
        out.push({ key: f.key, label: name, value: String(v ?? "").trim() || null });
        break;
      case "date":
        out.push({ key: f.key, label: name, value: v ? longDate(String(v)) : null });
        break;
      case "select":
        out.push({ key: f.key, label: name, value: v ? selectValue(d, f.key) : null });
        break;
      case "people":
        out.push({ key: f.key, label: name, value: ((v as Person[] | undefined) ?? []).map((p) => p.name).join(", ") || null });
        break;
      case "duties":
        ((v as DutySection[] | undefined) ?? []).forEach((s, i) =>
          out.push({ key: `${f.key}[${i}]`, label: `Duty ${i + 1}`, value: [s.title.trim(), ...s.items.map((x) => x.trim())].filter(Boolean).join("\n") || null }),
        );
        break;
      case "ratings":
        for (const r of (v as Rating[] | undefined) ?? [])
          if (r.area.trim()) out.push({ key: `${f.key}:${r.area.trim()}`, label: r.area.trim(), value: `${r.rating ? RATING_LABELS[r.rating - 1] : "Not rated"}${r.comment?.trim() ? ` · ${r.comment.trim()}` : ""}` });
        break;
      case "signatory": {
        const s = typeof v === "number" ? await one<{ first_name: string; last_name: string }>("select first_name, last_name from signatories where id = $1", [v]) : null;
        out.push({ key: f.key, label: name, value: s ? `${s.first_name} ${s.last_name}` : null });
        break;
      }
      case "notice":
        break;
    }
  }
  if (def.witness) out.push({ key: "witnessName", label: label("witnessName", "Witness"), value: String(d.witnessName ?? "").trim() || null });
  return out;
}

function genericFields(d: Record<string, unknown>): Snapshot["fields"] {
  return Object.entries(d).map(([k, v]) => ({ key: k, label: k, value: v == null || v === "" ? null : typeof v === "object" ? JSON.stringify(v) : String(v) }));
}

// ---------------------------------------------------------------- contracts

type ContractState = { at: Date; by: string | null; action: string; changes: { field: string; meta?: boolean; old: string | null; new: string | null }[] };

async function contractRow(id: number) {
  const c = await one<ContractRow>("select * from employment_contracts where id = $1", [id]);
  if (!c) throw new HttpError(404, "Contract not found");
  return c;
}

async function contractVersions(c: ContractRow) {
  const all = (await q<ContractRow>("select * from employment_contracts where employee_id = $1 order by id", [c.employee_id])).rows;
  const fam = new Set(contractFamily(all, c.id).map((x) => x.id));
  return all.filter((x) => fam.has(x.id)).sort((a, b) => a.version - b.version);
}

async function contractStates(id: number): Promise<ContractState[]> {
  return (
    await q<{ at: Date; by: string | null; action: string; changes: { field: string; meta?: boolean; old: string | null; new: string | null }[] | null }>(
      `select e.at, u.name as by, e.action, e.changes from contract_events e left join users u on u.id = e.by_user
        where e.contract_id = $1 and e.action in ('created', 'edited') order by e.at, e.id`,
      [id],
    )
  ).rows.map((e) => ({ ...e, changes: (e.changes ?? []).map((x) => ({ field: x.field, meta: x.meta, old: unseal<string>(x.old), new: unseal<string>(x.new) })) }));
}

type ContractContent = { values: Record<string, string>; title: string; effective_date: string | null; notes: string | null };

/** The contract after its k-th save: today's values with the later corrections undone. */
async function contractAt(c: ContractRow, k: number): Promise<ContractContent> {
  const states = await contractStates(c.id);
  const out: ContractContent = { values: { ...contractValues(c) }, title: c.title, effective_date: c.effective_date ? String(c.effective_date).slice(0, 10) : null, notes: c.notes };
  for (const s of states.slice(Math.max(0, k) + 1).reverse()) {
    for (const ch of s.changes) {
      if (ch.meta) (out as unknown as Record<string, string | null>)[ch.field] = ch.old;
      else if (ch.old === null) delete out.values[ch.field];
      else out.values[ch.field] = ch.old;
    }
  }
  return out;
}

const contractLabel = (s: string) => contractStatusInfo(s).label.toLowerCase();

const contractProvider: Provider = {
  tabs: ["changes", "document"],
  async title(_req, id) {
    const c = await contractRow(Number(id));
    const e = await one<{ first_name: string; last_name: string }>("select first_name, last_name from employees where id = $1", [c.employee_id]);
    return `${c.title} · ${e?.first_name ?? ""} ${e?.last_name ?? ""}`.trim();
  },
  async points(_req, id) {
    const c = await contractRow(Number(id));
    const points: Point[] = [];
    let after = "";
    let before: string | null = null;
    const versions = await contractVersions(c);
    for (const v of versions) {
      const states = await contractStates(v.id);
      const n = Math.max(1, states.length);
      for (let k = 0; k < n; k++) {
        const stage = k === 0 ? (v.version > 1 ? "started" : "first saved") : `correction ${k}`;
        points.push({ key: `${v.id}.${k}`, label: `v${v.version} · ${stage}${k === n - 1 ? ` · ${contractLabel(v.status)}` : ""}`, at: states[k]?.at ?? v.created_at, by: states[k]?.by ?? null });
      }
      if (v.id === c.id) {
        after = `${v.id}.${n - 1}`;
        const prev = versions.filter((x) => x.version < v.version && x.status !== "cancelled").pop();
        if (prev) before = `${prev.id}.${Math.max(1, (await contractStates(prev.id)).length) - 1}`;
        else if (n > 1) before = `${v.id}.0`;
      }
    }
    return { points, after, before };
  },
  async snapshot(req, id, key) {
    const c = await contractRow(Number(id));
    const [vid, k] = key.split(".").map(Number);
    const v = (await contractVersions(c)).find((x) => x.id === vid);
    if (!v || !Number.isInteger(k)) throw new HttpError(404, "That version isn't there any more.");
    const caps = capsOf(req);
    const content = await contractAt(v, k!);
    const tpl = v.template_key ? await loadTemplate(v.template_key) : undefined;
    const states = await contractStates(v.id);
    const isLast = k! >= Math.max(1, states.length) - 1;
    let docx: Buffer | null = null;
    // what was sent, as it was filed (only for someone who may see everything in it)
    if (isLast && v.document_frozen && v.document_id && caps.sensitive && caps.pay) {
      const d = await one<{ data: Buffer }>("select data from documents where id = $1", [v.document_id]);
      if (d) docx = decryptBuffer(d.data);
    }
    if (!docx && tpl) docx = renderTemplate(tpl.data, { ...allowedValues(content.values, caps), [SIGNATURE_FIELD]: "" });
    const order = tpl?.placeholders ?? Object.keys(content.values);
    return {
      fields: [
        { key: "title", label: "Title", value: content.title || null },
        { key: "effective_date", label: "In force from", value: content.effective_date ? longDate(content.effective_date) : null },
        { key: "notes", label: "Notes", value: content.notes || null },
        ...order
          .filter((p) => p !== SIGNATURE_FIELD)
          .map((p) => ({ key: p, label: placeholderLabel(p), value: content.values[p] || null, restricted: placeholderRestriction(p) })),
      ],
      lines: docx ? linesOfBlocks(docxToBlocks(docx, { skipTitle: /^[A-Z ()\-–]*CONTRACT[A-Z ()\-–]*$/ }), { title: content.title }) : [],
    };
  },
};

// ---------------------------------------------------------------- letters

type LetterRow = { id: number; family_id: number; version: number; owner_type: string; owner_id: number; template_key: string; title: string; values_enc: string | null; document_id: number; created_at: Date; created_by: string | null; reason: string | null };

async function letterFamily(req: Request, id: number) {
  const g = await one<LetterRow>("select g.*, null as created_by from generated_letters g where g.id = $1", [id]);
  if (!g) throw new HttpError(404, "Letter not found");
  if (g.owner_type === "candidate" && !can(req.user, "recruit")) throw new HttpError(403, "You don't have access to candidates");
  const rows = (
    await q<LetterRow>("select g.*, u.name as created_by from generated_letters g left join users u on u.id = g.created_by where g.family_id = $1 order by g.version, g.id", [g.family_id])
  ).rows;
  return { g, rows };
}

const letterProvider: Provider = {
  tabs: ["changes", "document"],
  async title(req, id) {
    const { g } = await letterFamily(req, Number(id));
    const p = await one<{ first_name: string; last_name: string }>(`select first_name, last_name from ${g.owner_type === "candidate" ? "candidates" : "employees"} where id = $1`, [g.owner_id]);
    return `${g.title} · ${p?.first_name ?? ""} ${p?.last_name ?? ""}`.trim();
  },
  async points(req, id) {
    const { g, rows } = await letterFamily(req, Number(id));
    const at = rows.findIndex((r) => r.id === g.id);
    return {
      points: rows.map((r) => ({ key: String(r.id), label: `v${r.version} · ${r.version === 1 ? "first letter" : `correction${r.reason ? `: ${r.reason}` : ""}`}`, at: r.created_at, by: r.created_by })),
      after: String(g.id),
      before: at > 0 ? String(rows[at - 1]!.id) : null,
    };
  },
  async snapshot(req, id, key) {
    const { rows } = await letterFamily(req, Number(id));
    const r = rows.find((x) => String(x.id) === key);
    if (!r) throw new HttpError(404, "That letter isn't there any more.");
    const caps = capsOf(req);
    const values = unseal<Record<string, string>>(r.values_enc) ?? {};
    const doc = await one<{ data: Buffer; sensitive: boolean }>("select data, sensitive from documents where id = $1", [r.document_id]);
    let docx: Buffer | null = null;
    if (doc && (!doc.sensitive || caps.sensitive)) docx = decryptBuffer(doc.data);
    else {
      const tpl = await loadTemplate(r.template_key);
      if (tpl) docx = renderTemplate(tpl.data, allowedValues(values, caps));
    }
    const tpl = await loadTemplate(r.template_key);
    const order = [...new Set([...(tpl?.placeholders ?? []), ...Object.keys(values)])];
    return {
      fields: order.map((p) => ({ key: p, label: placeholderLabel(p), value: values[p] || null, restricted: placeholderRestriction(p) })),
      lines: docx ? linesOfBlocks(docxToBlocks(docx), { title: r.title }) : [],
    };
  },
};

// ---------------------------------------------------------------- templates and form wording

const VSTATUS: Record<string, string> = { draft: "draft", final: "final", superseded: "replaced" };

const templateProvider: Provider = {
  tabs: ["document"],
  async title(_req, key) {
    const v = (await loadVersion(key, "draft")) ?? (await loadVersion(key, "final"));
    if (!v) throw new HttpError(404, "Template not found");
    return v.title;
  },
  async points(_req, key) {
    const rows = (
      await q<{ version: number; status: string; note: string | null; updated_at: Date; finalised_at: Date | null; by: string | null }>(
        `select v.version, v.status, v.note, v.updated_at, v.finalised_at, coalesce(fu.name, uu.name) as by from doc_template_versions v
           left join users fu on fu.id = v.finalised_by left join users uu on uu.id = v.updated_by where v.template_key = $1 order by v.version`,
        [key],
      )
    ).rows;
    if (!rows.length) throw new HttpError(404, "Template not found");
    const draft = rows.find((r) => r.status === "draft");
    const fin = rows.find((r) => r.status === "final");
    const after = draft ?? fin ?? rows[rows.length - 1]!;
    const before = draft ? fin : rows.filter((r) => r.version < after.version).pop();
    return {
      points: rows.map((r) => ({ key: String(r.version), label: `v${r.version} · ${VSTATUS[r.status] ?? r.status}${r.note ? ` · ${r.note}` : ""}`, at: r.finalised_at ?? r.updated_at, by: r.by })),
      after: String(after.version),
      before: before ? String(before.version) : null,
    };
  },
  async snapshot(_req, key, v) {
    const row = await loadVersion(key, Number(v));
    if (!row) throw new HttpError(404, "That version isn't there.");
    return { fields: [], lines: linesOfBlocks(docxToBlocks(row.data), { title: row.title }) };
  },
};

const wordingProvider: Provider = {
  tabs: ["changes"],
  async title(_req, kind) {
    const def = hrForm(kind);
    if (!def) throw new HttpError(404, "That form isn't there.");
    return `${def.label} · wording`;
  },
  async points(_req, kind) {
    const d = await wordingDetail(kind);
    const rows = [...(d.versions as { version: number; status: string; note: string | null; updated_at: Date; finalised_at: Date | null; finalised_by: string | null; updated_by: string | null }[])].reverse();
    const points: Point[] = [{ key: "0", label: "Built-in wording", at: null, by: null }, ...rows.map((r) => ({ key: String(r.version), label: `v${r.version} · ${VSTATUS[r.status] ?? r.status}${r.note ? ` · ${r.note}` : ""}`, at: r.finalised_at ?? r.updated_at, by: r.finalised_by ?? r.updated_by }))];
    const draft = rows.find((r) => r.status === "draft");
    const fin = rows.find((r) => r.status === "final");
    const after = draft ?? fin;
    return { points, after: after ? String(after.version) : "0", before: draft ? (fin ? String(fin.version) : "0") : fin ? String(rows.filter((r) => r.version < fin.version).pop()?.version ?? 0) : null };
  },
  async snapshot(_req, kind, v) {
    const d = Number(v) ? await wordingDetail(kind, Number(v)) : null;
    const def = hrForm(kind)!;
    const items = d?.items ?? wordingItems(def).map((i) => ({ ...i, text: i.default }));
    return { fields: items.map((i) => ({ key: i.key, label: `${i.group} · ${i.what}`, value: i.text })), lines: [] };
  },
};

const PROVIDERS: Record<string, Provider> = { form: formProvider, contract: contractProvider, letter: letterProvider, template: templateProvider, wording: wordingProvider };
export const COMPARE_TYPES = Object.keys(PROVIDERS);

function fieldDiffs(a: Snapshot["fields"], b: Snapshot["fields"], caps: ViewerCaps): FieldDiff[] {
  const before = new Map(a.map((f) => [f.key, f]));
  const after = new Map(b.map((f) => [f.key, f]));
  const keys = [...new Set([...b.map((f) => f.key), ...a.map((f) => f.key)])];
  const raw = keys
    .map((k) => ({ field: k, label: after.get(k)?.label ?? before.get(k)?.label ?? k, restricted: after.get(k)?.restricted ?? before.get(k)?.restricted ?? null, old: before.get(k)?.value ?? null, new: after.get(k)?.value ?? null }))
    .filter((c) => c.old !== c.new);
  return maskChanges(raw, (c) => c.restricted ?? null, caps).map((c) => ({ key: c.field, label: c.label, old: c.old, new: c.new, ...(c.hidden ? { hidden: true } : {}) }));
}

/** Two points of a document compared: the details that differ, and the whole wording line by line. */
export async function compare(req: Request, type: string, id: string, pick: { before?: string | null; after?: string | null }) {
  const p = PROVIDERS[type];
  if (!p) throw new HttpError(404, "Not found");
  if (!can(req.user, "team")) throw new HttpError(403, "You don't have access to documents");
  const { points, after: defAfter, before: defBefore } = await p.points(req, id);
  const has = (k?: string | null) => !!k && points.some((x) => x.key === k);
  const after = has(pick.after) ? pick.after! : defAfter;
  const before = pick.before === "" ? null : has(pick.before) ? pick.before! : defBefore;
  const caps = capsOf(req);
  const b = await p.snapshot(req, id, after);
  const a = before && before !== after ? await p.snapshot(req, id, before) : null;
  const changes = a ? fieldDiffs(a.fields, b.fields, caps) : [];
  const lines: LineDiff[] = a ? diffLines(a.lines, b.lines) : b.lines.map((l) => ({ op: "same", kind: l.kind, text: l.text }));
  if (caps.sensitive && changes.some((c) => !c.hidden && [...(a?.fields ?? []), ...b.fields].some((f) => f.key === c.key && f.restricted === "sensitive")))
    await audit(req, "document.compared_sensitive", type, null, { id, before, after });
  return { title: await p.title(req, id), tabs: p.tabs, points, before, after, changes, lines };
}

