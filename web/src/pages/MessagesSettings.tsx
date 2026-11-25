// Settings › Messages: the wording of every message HR sends, changed in one place (the owner, 25 Oct 2026). The
// details each message fills in are buttons that put {Name} where the cursor is; the preview shows it filled in.
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, RotateCcw } from "lucide-react";
import { useSearchParams } from "react-router-dom";
import { FIELDS, MESSAGES, fillMessage, messageDef, sampleValues, textProblems, type MessageDef } from "@shared/messages";
import { api, fmtDate } from "../api";
import { useAuth } from "../auth";
import { Badge, Field, useToast } from "../ui";
import { useConfirm } from "../components/TemplateParts";
import { useUnsavedChanges } from "../unsaved";
import { loadSavedTexts, useSavedTexts, type SavedRow } from "../messages";

const GROUPS = ["Candidates", "Assessments", "Academy", "Employees"] as const;

export function MessagesSettings() {
  const saved = useSavedTexts() as Record<string, SavedRow>;
  const [sp, setSp] = useSearchParams();
  const chosen = messageDef(sp.get("m") ?? "");
  const { confirm, dialog } = useConfirm();
  const [dirty, setDirty] = useState(false);
  const { dialog: leave } = useUnsavedChanges(dirty, "your changes to this message");
  const pick = async (id: string | null) => {
    if (dirty && !(await confirm({ title: "Leave without saving?", body: "Your changes to this message will be lost.", confirm: "Leave without saving", danger: true }))) return;
    setDirty(false);
    setSp((p) => (id ? p.set("m", id) : p.delete("m"), p), { replace: true });
  };
  return (
    <div className={`msg-settings${chosen ? " has-pick" : ""}`}>
      <div className="card msg-list" role="list">
        {GROUPS.map((g) => (
          <div key={g}>
            <div className="msg-group label">{g}</div>
            {MESSAGES.filter((m) => m.group === g).map((m) => (
              <button
                key={m.id}
                role="listitem"
                className={`msg-item${chosen?.id === m.id ? " on" : ""}`}
                aria-current={chosen?.id === m.id}
                onClick={() => void pick(m.id)}
                data-testid={`msg-${m.id}`}
              >
                <span>{m.label}</span>
                {m.auto && <Badge tone="violet">Automatic</Badge>}
                {saved[m.id] && <Badge tone="info">Edited</Badge>}
              </button>
            ))}
          </div>
        ))}
      </div>
      {chosen ? (
        <Editor key={`${chosen.id}|${saved[chosen.id]?.updated_at ?? ""}`} def={chosen} row={saved[chosen.id] ?? null} onDirty={setDirty} onBack={() => void pick(null)} />
      ) : (
        <div className="card card-pad msg-none">
          <h3>Choose a message</h3>
        </div>
      )}
      {dialog}
      {leave}
    </div>
  );
}

/** An automatic message: on or off (the owner, 5 Nov 2026). */
function AutoSwitch({ def, mayEdit }: { def: MessageDef; mayEdit: boolean }) {
  const toast = useToast();
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    api
      .get<{ auto?: Record<string, boolean> }>("/api/messages")
      .then((r) => setOn(r.auto?.[def.id] ?? true))
      .catch(() => setOn(null));
  }, [def.id]);
  const flip = async (next: boolean) => {
    const was = on;
    setOn(next);
    try {
      await api.put(`/api/messages/${def.id}/auto`, { on: next });
      toast(next ? "It will be sent by itself" : "It won't be sent by itself");
    } catch (e) {
      setOn(was);
      toast((e as Error).message, true);
    }
  };
  if (on === null) return null;
  return (
    <label className="check" data-testid="msg-auto">
      <input type="checkbox" checked={on} disabled={!mayEdit} onChange={(e) => void flip(e.target.checked)} />
      <span>{def.auto}</span>
    </label>
  );
}

function Editor({ def, row, onDirty, onBack }: { def: MessageDef; row: SavedRow | null; onDirty: (d: boolean) => void; onBack: () => void }) {
  const toast = useToast();
  const { can } = useAuth();
  const mayEdit = can("recruit.manage");
  const { confirm, dialog } = useConfirm();
  const base = { subject: row ? (row.subject ?? "") : (def.subject ?? ""), body: row?.body ?? def.body };
  const [f, setF] = useState(base);
  const [busy, setBusy] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const changed = f.subject !== base.subject || f.body !== base.body;
  const problems = useMemo(() => textProblems(def, { subject: def.subject === undefined ? null : f.subject, body: f.body }), [def, f]);
  const preview = useMemo(() => fillMessage(def.id, sampleValues(def), { subject: f.subject, body: f.body }), [def, f]);
  const set = (next: typeof f) => {
    setF(next);
    onDirty(next.subject !== base.subject || next.body !== base.body);
  };

  /** Puts {Name} where the cursor is in the message (or at the end). */
  const insert = (label: string) => {
    const el = area.current;
    const tok = `{${label}}`;
    const at = el ? el.selectionStart : f.body.length;
    const to = el ? el.selectionEnd : f.body.length;
    set({ ...f, body: f.body.slice(0, at) + tok + f.body.slice(to) });
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at + tok.length, at + tok.length);
    });
  };

  const save = async () => {
    setBusy(true);
    try {
      await api.put(`/api/messages/${def.id}`, { subject: def.subject === undefined ? null : f.subject, body: f.body, since: row?.updated_at ?? null });
      onDirty(false);
      await loadSavedTexts(true);
      toast("Saved. New messages use this wording.");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const reset = async () => {
    if (!(await confirm({ title: `Put back the original ${def.label.toLowerCase()}?`, body: "Your wording is replaced by the original.", confirm: "Put back the original", danger: true })))
      return;
    setBusy(true);
    try {
      await api.del(`/api/messages/${def.id}`);
      onDirty(false);
      await loadSavedTexts(true);
      toast("The original wording is back");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack msg-editor" data-testid="msg-editor">
      <div className="card card-pad stack" style={{ gap: 12 }}>
        <div className="row-between" style={{ flexWrap: "wrap", gap: 8 }}>
          <div className="row" style={{ gap: 6 }}>
            <button className="btn btn-ghost btn-sm msg-back" onClick={onBack} aria-label="All messages">
              <ArrowLeft size={15} />
            </button>
            <h3>{def.label}</h3>
          </div>
          {row && (
            <span className="dim">
              Changed{row.by_name ? ` by ${row.by_name}` : ""}, {fmtDate(row.updated_at)}
            </span>
          )}
        </div>
        {def.auto && <AutoSwitch def={def} mayEdit={mayEdit} />}
        {def.subject !== undefined && (
          <Field label="Email subject">
            <input className="input" value={f.subject} onChange={(e) => set({ ...f, subject: e.target.value })} readOnly={!mayEdit} maxLength={200} data-testid="msg-subject" />
          </Field>
        )}
        <Field label="Message">
          <textarea
            ref={area}
            className="textarea"
            rows={11}
            value={f.body}
            onChange={(e) => set({ ...f, body: e.target.value })}
            readOnly={!mayEdit}
            maxLength={4000}
            data-testid="msg-body"
          />
        </Field>
        {mayEdit && (
          <div className="msg-fields" aria-label="Details to put in">
            {def.fields.map((k) => (
              <button
                key={k}
                type="button"
                className="btn btn-sm"
                onClick={() => insert(FIELDS[k].label)}
                title={FIELDS[k].optional ? "Its sentence is left out when there's none" : undefined}
              >
                {`{${FIELDS[k].label}}`}
              </button>
            ))}
          </div>
        )}
        {problems.length > 0 && (
          <div className="callout t-bad" data-testid="msg-problems">
            {problems.map((p) => (
              <div key={p}>{p}</div>
            ))}
          </div>
        )}
        {mayEdit && (
          <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
            <button className="btn btn-primary" onClick={() => void save()} disabled={busy || !changed || problems.length > 0} data-testid="msg-save">
              {busy ? "Saving…" : "Save"}
            </button>
            {changed && (
              <button className="btn" onClick={() => set(base)} disabled={busy}>
                Undo changes
              </button>
            )}
            {row && (
              <button className="btn btn-ghost" onClick={() => void reset()} disabled={busy} data-testid="msg-reset">
                <RotateCcw size={14} /> Put back the original
              </button>
            )}
          </div>
        )}
      </div>
      <div className="card card-pad stack" style={{ gap: 8 }} data-testid="msg-preview">
        <div className="label">Preview</div>
        {preview.subject && <b>{preview.subject}</b>}
        <div className="msg-preview-body">{preview.body}</div>
      </div>
      {dialog}
    </div>
  );
}
