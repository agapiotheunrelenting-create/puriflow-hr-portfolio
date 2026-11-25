// Employee details links (the owner, 22 Nov 2026): one link per employee that asks for their details (the accountants'
// payroll form), their documents and their signature, sent once. Made for one person from their page, or for several
// at once from Employees; each goes out by WhatsApp, email or a copy.
import { useState } from "react";
import { Copy, Mail, MessageCircle } from "lucide-react";
import { api, fmtDate } from "../api";
import { Modal, useLoad, useToast } from "../ui";

type Made = { employeeId: number; firstName: string; phone: string | null; email: string | null; link: string; expires: string; message: string };

/** 072 555 0101 → 27725550101 (WhatsApp's form of a South African number). */
export function waNumber(phone: string | null) {
  const d = (phone ?? "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("27")) return d;
  if (d.startsWith("0")) return `27${d.slice(1)}`;
  return d;
}

function Sharing({ m, name, anyEmail }: { m: Made; name?: string; anyEmail?: boolean }) {
  const toast = useToast();
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${what} copied`);
    } catch {
      toast("Couldn't copy: select the link and copy it", true);
    }
  };
  const wa = waNumber(m.phone);
  return (
    <div className="details-made" data-testid="details-made">
      {name && <b>{name}</b>}
      <input className="input" readOnly value={m.link} onFocus={(e) => e.currentTarget.select()} aria-label="The link" />
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <a className="btn btn-sm btn-primary" href={`https://wa.me/${wa}?text=${encodeURIComponent(m.message)}`} target="_blank" rel="noopener noreferrer">
          <MessageCircle size={14} /> WhatsApp
        </a>
        {(m.email || anyEmail) && (
          <a className="btn btn-sm" href={`mailto:${m.email ?? ""}?subject=${encodeURIComponent("Your details for Puriflow")}&body=${encodeURIComponent(m.message)}`}>
            <Mail size={14} /> Email
          </a>
        )}
        <button className="btn btn-sm" onClick={() => void copy(m.message, "Message")}>
          <Copy size={14} /> Copy message
        </button>
      </div>
    </div>
  );
}

/** One employee: the link they have (or sent back), and a new one. */
export function DetailsLinkModal({ employeeId, name, onClose }: { employeeId: number; name: string; onClose: () => void }) {
  const { data } = useLoad(() => api.get<{ live: { made_at: string; expires_at: string; details_at: string | null } | null; sent: { details_at: string } | null }>(`/api/employees/${employeeId}/details-link`), [employeeId]);
  const [made, setMade] = useState<Made | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      setMade(await api.post<Made>(`/api/employees/${employeeId}/details-link`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Details link · ${name}`}
      onClose={onClose}
      footer={
        !made && (
          <button className="btn btn-primary" onClick={() => void make()} disabled={busy || !data} data-testid="details-make">
            {busy ? "Making…" : data?.live ? "Make a new link" : "Make the link"}
          </button>
        )
      }
    >
      <div className="stack">
        {data?.sent && <div className="callout t-good">Sent back on {fmtDate(data.sent.details_at)}: on their file.</div>}
        {data?.live && !made && <div className="dim">A link made {fmtDate(data.live.made_at)} works until {fmtDate(data.live.expires_at)}. A new one stops it.</div>}
        {made ? <Sharing m={made} /> : <div>Their details, ID, bank letter, CV and qualifications, and the payroll form, in one link.</div>}
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}

/**
 * The general link (22 Nov 2026: "a general link like how it works in render … employees that are not on file"):
 * one link for anyone; what comes back waits under Employees to be added or filed. A new one stops the old.
 */
function GeneralLink() {
  const toast = useToast();
  const { data, setData } = useLoad(() => api.get<{ link: string | null; madeAt: string | null; message: string | null }>("/api/details-intake/link"), []);
  const [busy, setBusy] = useState(false);
  const make = async () => {
    if (data?.link && !confirm("Make a new general link? The one you sent before stops working.")) return;
    setBusy(true);
    try {
      setData(await api.post<{ link: string; madeAt: string; message: string }>("/api/details-intake/link"));
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="details-general" data-testid="details-general">
      <div className="row-between" style={{ gap: 8, flexWrap: "wrap" }}>
        <b>General link · for anyone, on file or not</b>
        <button className="btn btn-sm" onClick={() => void make()} disabled={busy || !data} data-testid="details-general-make">
          {data?.link ? "New link" : "Make the link"}
        </button>
      </div>
      {data?.link && <Sharing m={{ employeeId: 0, firstName: "", phone: null, email: null, link: data.link, expires: "", message: data.message ?? "" }} anyEmail />}
    </div>
  );
}

/** Several employees at once (Employees page). */
export function DetailsLinksModal({ people, onClose }: { people: { id: number; name: string }[]; onClose: () => void }) {
  const toast = useToast();
  const [chosen, setChosen] = useState<Set<number>>(new Set());
  const [made, setMade] = useState<Made[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameOf = (id: number) => people.find((p) => p.id === id)?.name ?? "";
  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      setMade((await api.post<{ links: Made[] }>("/api/employees/details-links", { ids: [...chosen] })).links);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const all = people.length > 0 && chosen.size === people.length;
  return (
    <Modal
      title="Details links"
      onClose={onClose}
      wide
      footer={
        made ? (
          <button
            className="btn"
            onClick={() =>
              void navigator.clipboard.writeText(made.map((m) => `${nameOf(m.employeeId)}: ${m.link}`).join("\n")).then(
                () => toast("Links copied"),
                () => toast("Couldn't copy", true),
              )
            }
          >
            <Copy size={14} /> Copy all links
          </button>
        ) : (
          <button className="btn btn-primary" onClick={() => void make()} disabled={busy || !chosen.size} data-testid="details-make-all">
            {busy ? "Making…" : chosen.size ? `Make ${chosen.size} link${chosen.size === 1 ? "" : "s"}` : "Choose who to send it to"}
          </button>
        )
      }
    >
      {made ? (
        <div className="stack">
          {made.map((m) => (
            <Sharing key={m.employeeId} m={m} name={nameOf(m.employeeId)} />
          ))}
        </div>
      ) : (
        <div className="stack" style={{ gap: 6 }}>
          <GeneralLink />
          <b style={{ marginTop: 8 }}>Or a link for each employee on file</b>
          <label className="check-row">
            <input type="checkbox" checked={all} onChange={() => setChosen(all ? new Set() : new Set(people.map((p) => p.id)))} /> <b>Everyone ({people.length})</b>
          </label>
          {people.map((p) => (
            <label key={p.id} className="check-row">
              <input
                type="checkbox"
                checked={chosen.has(p.id)}
                onChange={() =>
                  setChosen((s) => {
                    const n = new Set(s);
                    if (n.has(p.id)) n.delete(p.id);
                    else n.add(p.id);
                    return n;
                  })
                }
              />{" "}
              {p.name}
            </label>
          ))}
          {error && <div className="callout t-bad">{error}</div>}
        </div>
      )}
    </Modal>
  );
}
