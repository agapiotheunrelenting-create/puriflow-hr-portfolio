// The regrets a vacancy still owes (the owner, 5 Nov 2026): everyone turned down and not told yet, each with the regret
// that fits how far they got. Email goes to all chosen at once; WhatsApp opens one by one, from your own phone.
import { useState } from "react";
import { Mail, MessageCircle, Send } from "lucide-react";
import { messageTemplate } from "@shared/candidate-messages";
import { api, fmtDate } from "../api";
import { useAuth } from "../auth";
import { Badge, Modal, useLoad, useToast } from "../ui";
import { fillSaved, useSavedTexts } from "../messages";

export type Owed = { id: number; name: string; firstName: string; stage: string; declinedAt: string; template: string; email: string | null; whatsapp: string | null };
type Data = { position: string; people: Owed[]; emailOn: boolean };

export function useRegretsOwed(vacancyId: number | null) {
  return useLoad(() => (vacancyId ? api.get<Data>(`/api/vacancies/${vacancyId}/regrets`) : Promise.resolve(null)), [vacancyId]);
}

export function RegretsModal({ vacancyId, onClose, onChanged }: { vacancyId: number; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const { me } = useAuth();
  useSavedTexts();
  const { data, error, reload } = useRegretsOwed(vacancyId);
  const [off, setOff] = useState<number[]>([]);
  const [done, setDone] = useState<number[]>([]);
  const [busy, setBusy] = useState(false);
  const people = (data?.people ?? []).filter((p) => !done.includes(p.id));
  const chosen = people.filter((p) => !off.includes(p.id));
  const byEmail = data?.emailOn ? chosen.filter((p) => p.email) : [];
  const fill = (p: Owed) => fillSaved(p.template, { firstName: p.firstName, position: data?.position ?? "", yourName: me?.name.split(" ")[0] });

  const emailAll = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ sent: number[]; failed: { id: number; name: string; error: string }[] }>(`/api/vacancies/${vacancyId}/regrets`, { ids: byEmail.map((p) => p.id) });
      setDone((d) => [...d, ...r.sent]);
      if (r.failed.length) toast(`Sent ${r.sent.length}. Not sent to ${r.failed.map((f) => f.name).join(", ")}: ${r.failed[0].error}`, true);
      else toast(`Regret sent to ${r.sent.length} ${r.sent.length === 1 ? "person" : "people"}`);
      onChanged();
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  // logging never gets in the way of sending: the link opens either way
  const logged = async (p: Owed, channel: "whatsapp" | "email") => {
    const m = fill(p);
    try {
      await api.post(`/api/candidates/${p.id}/messages`, { channel, template: p.template, subject: m.subject, body: m.body });
      setDone((d) => [...d, p.id]);
      onChanged();
    } catch (e) {
      toast(`Couldn't log the message: ${(e as Error).message}`, true);
    }
  };

  return (
    <Modal
      wide
      title={`Regrets owed${data ? ` · ${data.position}` : ""}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            {done.length ? "Done" : "Close"}
          </button>
          {data?.emailOn && (
            <button className="btn btn-primary" disabled={busy || !byEmail.length} onClick={() => void emailAll()} data-testid="regrets-email">
              <Send size={15} /> {busy ? "Sending…" : `Email ${byEmail.length || ""}`.trim()}
            </button>
          )}
        </>
      }
    >
      {error ? (
        <div className="callout t-bad">{error}</div>
      ) : !data ? (
        <div className="muted">Loading…</div>
      ) : !people.length ? (
        <div className="muted">Everyone turned down has been told.</div>
      ) : (
        <div className="regret-list" data-testid="regrets-list">
          {people.map((p) => {
            const m = fill(p);
            return (
              <div key={p.id} className="regret-row">
                <label className="check" style={{ flex: 1, minWidth: 0 }}>
                  <input type="checkbox" checked={!off.includes(p.id)} onChange={(e) => setOff((o) => (e.target.checked ? o.filter((x) => x !== p.id) : [...o, p.id]))} />
                  <span style={{ minWidth: 0 }}>
                    <b>{p.name}</b>
                    <span className="dim"> · {messageTemplate(p.template)?.label ?? p.template} · declined {fmtDate(p.declinedAt)}</span>
                    <span className="dim regret-to">{p.email && data.emailOn ? p.email : !p.whatsapp && !p.email ? "No email or cell number" : ""}</span>
                  </span>
                </label>
                <div className="row" style={{ gap: 6 }}>
                  {p.whatsapp && (
                    <a className="btn btn-sm" href={`https://wa.me/${p.whatsapp}?text=${encodeURIComponent(m.body)}`} target="_blank" rel="noreferrer" onClick={() => void logged(p, "whatsapp")}>
                      <MessageCircle size={14} /> WhatsApp
                    </a>
                  )}
                  {p.email && !data.emailOn && (
                    <a className="btn btn-sm" href={`mailto:${p.email}?subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`} onClick={() => void logged(p, "email")}>
                      <Mail size={14} /> Email
                    </a>
                  )}
                  {!p.email && !p.whatsapp && <Badge tone="warn">no contact</Badge>}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
