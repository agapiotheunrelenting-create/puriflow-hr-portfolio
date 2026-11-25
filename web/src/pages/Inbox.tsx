// The Inbox (the owner, 1 Nov 2026): forms and documents sent back through Puriflow Forms, opened here in this browser
// (they are encrypted to HR's inbox key) and filed on the employee in one tap. A document HR sent to sign is matched to
// what was sent: a contract is marked signed with its signed copy; a form or letter's signed copy goes on their file.
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Check, Eye, FolderInput, Inbox as InboxIcon, Loader2, LogOut, RefreshCw, Undo2 } from "lucide-react";
import { api, fmtDateTime } from "../api";
import { Badge, Empty, Field, Loading, Modal, PageHead, useToast } from "../ui";
import { DocViewer } from "../docs";
import { FormsConnect, useFormsSession } from "../components/FormsConnect";
import { CATEGORY_LABELS } from "../components/Documents";
import { PERSONNEL_UPLOADS } from "./employee/PersonnelFile";
import { cancelLink, forgetSession, listInbox, markFiled, openInboxItem, type InboxItem, type Session } from "../forms/inbox";
import { SendForSigning } from "../components/SendForSigning";
import { CandidateDetailsRequest } from "../components/CandidateDetailsRequest";

/** What a returned form belongs to: a document sent to an employee to sign, or a candidate's details and documents. */
type Match = {
  id: number;
  rid: string;
  kind: "contract" | "hrdoc" | "letter" | "file" | "form" | "candidate";
  ref_id: number;
  title: string;
  employee_id: number | null;
  candidate_id: number | null;
  first_name: string;
  last_name: string;
  filed_at: string | null;
  /** sent back to be corrected (not filed) */
  returned_at: string | null;
  link_id: string | null;
};
/** What opens to send it again, once it's been sent back. */
type Again =
  | { kind: "sign"; employeeId?: number; candidateId?: number; preselect: string; correction: string }
  | { kind: "details"; candidateId: number; asked: { documents?: string[]; details?: string[] }; correction: string };
type Emp = { id: number; first_name: string; last_name: string; employee_no: string; status: string };

const pdfBlob = (bytes: Uint8Array) => new Blob([bytes as BlobPart], { type: "application/pdf" });

export function Inbox() {
  const session = useFormsSession();
  return (
    <div className="content">
      <PageHead
        title="Inbox"
        actions={
          session.value && (
            <button className="btn btn-ghost" onClick={() => void forgetSession()} title="Disconnect this device from the Forms inbox">
              <LogOut size={16} /> Disconnect
            </button>
          )
        }
      />
      {session.loading ? <Loading /> : session.value ? <InboxList session={session.value} /> : <div className="card card-pad"><FormsConnect onConnected={session.set} /></div>}
    </div>
  );
}

function InboxList({ session }: { session: Session }) {
  const toast = useToast();
  const [items, setItems] = useState<InboxItem[] | null>(null);
  const [matches, setMatches] = useState<Record<string, Match>>({});
  const [filingAll, setFilingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [show, setShow] = useState<"todo" | "filed">("todo");
  const [busy, setBusy] = useState<string | null>(null);
  const [viewing, setViewing] = useState<{ title: string; url: string } | null>(null);
  const [filing, setFiling] = useState<InboxItem | null>(null);
  // came back incomplete: sent back to be corrected (the owner, 16 Nov 2026)
  const [sendingBack, setSendingBack] = useState<{ it: InboxItem; m: Match } | null>(null);
  const [again, setAgain] = useState<Again | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const r = await listInbox(session);
      const rids = r.items.map((i) => i.meta?.rid).filter((x): x is string => !!x && x.startsWith("hr-"));
      const m = rids.length ? (await api.post<{ items: Match[] }>("/api/signing/match", { rids })).items : [];
      setMatches(Object.fromEntries(m.map((x) => [x.rid, x])));
      setItems(r.items);
    } catch (err) {
      setError((err as Error).message);
    }
  }, [session]);
  useEffect(() => void load(), [load]);

  const shown = useMemo(() => (items ?? []).filter((i) => (show === "filed" ? !!i.filedAt : !i.filedAt)), [items, show]);
  if (error) return <Loading error={error} onRetry={() => void load()} />;
  if (!items) return <Loading label="Opening the inbox… (Puriflow Forms may take a minute to wake up)" />;

  const view = async (it: InboxItem) => {
    setBusy(it.id);
    try {
      const url = URL.createObjectURL(pdfBlob(await openInboxItem(session, it)));
      setViewing({ title: it.meta?.title ?? "Form", url });
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  // a document HR sent to sign: straight onto the contract, form or letter it came from, in one step on the server.
  // Already filed there (the inbox couldn't be told last time): only the inbox is told now, never filed twice.
  const fileMatched = async (it: InboxItem, m: Match, quiet = false) => {
    setBusy(it.id);
    try {
      if (!m.filed_at) {
        const bytes = await openInboxItem(session, it);
        const fd = new FormData();
        fd.append("file", pdfBlob(bytes), `${m.title} - ${m.first_name} ${m.last_name} (signed).pdf`);
        // a candidate's details and documents: protected and read by the AI, on the employee once they're hired
        await api.post(m.kind === "candidate" ? `/api/candidate-requests/${m.id}/file` : `/api/signing/${m.id}/file`, fd).catch((err: Error) => {
          // filed by someone else meanwhile: carry on and tell the inbox
          if (!/already (filed|on their file)/i.test(err.message)) throw err;
        });
      }
      await markFiled(session, it.id);
      if (!quiet) {
        toast(m.kind === "contract" ? `Contract marked signed for ${m.first_name}` : m.candidate_id ? `Filed on ${m.first_name}'s candidate file` : `Filed on ${m.first_name}'s personnel file`);
        await load();
      }
      return true;
    } catch (err) {
      if (quiet) throw err;
      toast((err as Error).message, true);
      return false;
    } finally {
      setBusy(null);
    }
  };

  // every copy that matched what was sent, filed in one go (the owner, 23 Nov 2026); one that came back incomplete is
  // still looked at and sent back on its own row
  const matched = items.filter((it) => !it.filedAt && it.meta?.rid && matches[it.meta.rid]);
  const fileAll = async () => {
    setFilingAll(true);
    let ok = 0;
    const failed: string[] = [];
    for (const it of matched) {
      const m = matches[it.meta!.rid!]!;
      try {
        await fileMatched(it, m, true);
        ok++;
      } catch (err) {
        failed.push(`${m.first_name} ${m.last_name}: ${(err as Error).message}`);
      }
    }
    setFilingAll(false);
    await load();
    toast(failed.length ? `Filed ${ok}; not filed: ${failed.join("; ")}` : `Filed ${ok}`, failed.length > 0);
  };

  return (
    <>
      <div className="row-between" style={{ marginBottom: 12, gap: 8, flexWrap: "wrap" }}>
        <div className="seg">
          <button aria-pressed={show === "todo"} onClick={() => setShow("todo")}>
            To file ({items.filter((i) => !i.filedAt).length})
          </button>
          <button aria-pressed={show === "filed"} onClick={() => setShow("filed")}>
            Filed
          </button>
        </div>
        <div className="row" style={{ gap: 8 }}>
          {show === "todo" && matched.length > 1 && (
            <button className="btn btn-primary" onClick={() => void fileAll()} disabled={filingAll || busy !== null} data-testid="file-all">
              {filingAll ? <Loader2 size={16} className="spin" /> : <FolderInput size={16} />} File all {matched.length}
            </button>
          )}
          <button className="btn btn-ghost" onClick={() => void load()}>
            <RefreshCw size={16} /> Refresh
          </button>
        </div>
      </div>
      {!shown.length ? (
        <div className="card">
          <Empty icon={<InboxIcon size={34} />} title={show === "todo" ? "Nothing to file" : "Nothing filed yet"} />
        </div>
      ) : (
        <div className="card">
          {shown.map((it) => {
            const m = it.meta?.rid ? matches[it.meta.rid] : undefined;
            const who = m ? `${m.first_name} ${m.last_name}` : it.meta?.person || it.meta?.to || "Someone";
            return (
              <div key={it.id} className="inbox-row">
                <div className="inbox-main">
                  <b>{it.meta?.title ?? "A form (sent to an earlier inbox key)"}</b>
                  <div className="dim">
                    {m ? <Link to={m.candidate_id ? `/candidates/${m.candidate_id}` : `/team/${m.employee_id}`}>{who}</Link> : who} · {fmtDateTime(it.createdAt)}
                    {(it.meta?.docs ?? 0) > 0 && ` · ${it.meta!.docs} document${it.meta!.docs === 1 ? "" : "s"} attached`}
                  </div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  {it.filedAt && m?.returned_at && !m.filed_at ? (
                    <Badge tone="dim">
                      <Undo2 size={12} /> Sent back
                    </Badge>
                  ) : it.filedAt ? (
                    <Badge tone="good">
                      <Check size={12} /> Filed
                    </Badge>
                  ) : m ? (
                    <Badge tone="info">{m.kind === "candidate" ? "Candidate details" : m.kind === "contract" ? "Contract" : m.kind === "hrdoc" || m.kind === "form" ? "Form" : m.kind === "file" ? "Document" : "Letter"} sent from HR</Badge>
                  ) : null}
                  {it.meta && (
                    <button className="icon-btn" title="View" aria-label={`View ${it.meta.title ?? "the form"}`} disabled={busy === it.id} onClick={() => void view(it)}>
                      {busy === it.id ? <Loader2 size={16} className="spin" /> : <Eye size={16} />}
                    </button>
                  )}
                  {!it.filedAt && m && !m.filed_at && (
                    <button className="btn btn-sm" disabled={busy === it.id} onClick={() => setSendingBack({ it, m })} data-testid="send-back">
                      <Undo2 size={15} /> Send back
                    </button>
                  )}
                  {!it.filedAt && it.meta && (
                    <button
                      className="btn btn-sm btn-primary"
                      disabled={busy === it.id}
                      onClick={() => (m ? void fileMatched(it, m) : setFiling(it))}
                    >
                      <FolderInput size={15} /> {m ? (m.kind === "contract" && !m.filed_at ? "Mark signed" : "File") : "File on…"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
      {viewing && (
        <DocViewer
          title={viewing.title}
          pdf={viewing.url}
          downloads={[{ label: "Download PDF", href: viewing.url }]}
          onClose={() => {
            URL.revokeObjectURL(viewing.url);
            setViewing(null);
          }}
        />
      )}
      {filing && <FileOn item={filing} session={session} onClose={() => setFiling(null)} onDone={() => void load()} />}
      {sendingBack && (
        <SendBack
          {...sendingBack}
          session={session}
          onClose={() => setSendingBack(null)}
          onSent={(a) => {
            setSendingBack(null);
            setAgain(a);
            void load();
          }}
        />
      )}
      {again?.kind === "sign" && (
        <SendForSigning
          {...(again.employeeId ? { employeeId: again.employeeId } : { candidateId: again.candidateId! })}
          preselect={again.preselect}
          only
          correction={again.correction}
          onClose={() => setAgain(null)}
        />
      )}
      {again?.kind === "details" && <CandidateDetailsRequest candidateId={again.candidateId} again={{ asked: again.asked, correction: again.correction }} onClose={() => setAgain(null)} />}
    </>
  );
}

/**
 * Back incomplete (the owner, 16 Nov 2026: a contract signed but not dated): not filed. Its link stops working, it moves
 * to Filed marked "Sent back", and a new link goes out with what to correct.
 */
function SendBack({ it, m, session, onClose, onSent }: { it: InboxItem; m: Match; session: Session; onClose: () => void; onSent: (a: Again) => void }) {
  const toast = useToast();
  const [note, setNote] = useState("Please add the date next to your signature.");
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const details = m.kind === "candidate";
      const r = await api.post<{ linkId: string | null; preselect?: string; employeeId: number | null; candidateId: number | null; asked?: { documents?: string[]; details?: string[] } }>(
        details ? `/api/candidate-requests/${m.id}/return` : `/api/signing/${m.id}/return`,
        { note },
      );
      // the old link stops opening (already gone after a week: nothing to stop)
      if (r.linkId) await cancelLink(session, r.linkId).catch(() => {});
      await markFiled(session, it.id);
      const correction = note.trim();
      onSent(
        details && !r.employeeId
          ? { kind: "details", candidateId: r.candidateId!, asked: r.asked ?? {}, correction }
          : details
            ? // hired since: their documents are asked for from the employee file
              { kind: "sign", employeeId: r.employeeId!, preselect: "", correction }
            : { kind: "sign", employeeId: r.employeeId ?? undefined, candidateId: r.candidateId ?? undefined, preselect: r.preselect!, correction },
      );
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Send back to ${m.first_name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={busy || note.trim().length < 3} onClick={() => void go()} data-testid="send-back-go">
            {busy ? <Loader2 size={16} className="spin" /> : <Undo2 size={16} />} Send back
          </button>
        </>
      }
    >
      <Field label="What to correct">
        <textarea className="textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} data-testid="send-back-note" />
      </Field>
    </Modal>
  );
}

/** A form that didn't come from a link HR sent (e.g. the new-employee details): choose whose file and what it is. */
function FileOn({ item, session, onClose, onDone }: { item: InboxItem; session: Session; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [emps, setEmps] = useState<Emp[] | null>(null);
  const [emp, setEmp] = useState<number | "">("");
  const [cat, setCat] = useState("other");
  // the new-employee details form carries ID, tax and bank details
  const [prot, setProt] = useState(/details/i.test(item.meta?.title ?? ""));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api.get<{ employees: Emp[] }>("/api/employees?status=all").then((r) => {
      setEmps(r.employees);
      const person = (item.meta?.person || item.meta?.to || "").toLowerCase();
      const hit = r.employees.find((e) => person && person.includes(e.first_name.toLowerCase()) && person.includes(e.last_name.toLowerCase()));
      if (hit) setEmp(hit.id);
    });
  }, [item]);
  const go = async () => {
    if (!emp) return;
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append("employeeId", String(emp));
      fd.append("category", cat);
      fd.append("sensitive", prot ? "1" : "0");
      fd.append("file", pdfBlob(await openInboxItem(session, item)), `${item.meta?.fileName || item.meta?.title || "Form"}${/\.pdf$/i.test(item.meta?.fileName ?? "") ? "" : ".pdf"}`);
      await api.post("/api/signing/inbox-file", fd);
      await markFiled(session, item.id);
      toast("Filed on their personnel file");
      onDone();
      onClose();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`File “${item.meta?.title ?? "form"}”`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" disabled={!emp || busy} onClick={() => void go()}>
            {busy ? "Filing…" : "File"}
          </button>
        </>
      }
    >
      <div className="stack">
        <Field label="Employee">
          <select className="select" value={emp} onChange={(e) => setEmp(e.target.value ? Number(e.target.value) : "")}>
            <option value="">Choose…</option>
            {(emps ?? []).map((e) => (
              <option key={e.id} value={e.id}>
                {e.first_name} {e.last_name} · {e.employee_no}
                {e.status === "left" ? " (left)" : ""}
              </option>
            ))}
          </select>
        </Field>
        <Field label="It is">
          <select className="select" value={cat} onChange={(e) => setCat(e.target.value)}>
            {[...new Set([...PERSONNEL_UPLOADS, "other"])].map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c] ?? c}
              </option>
            ))}
          </select>
        </Field>
        <label className="row" style={{ gap: 8 }}>
          <input type="checkbox" checked={prot} onChange={(e) => setProt(e.target.checked)} /> Contains ID, tax or bank details
        </label>
      </div>
    </Modal>
  );
}
