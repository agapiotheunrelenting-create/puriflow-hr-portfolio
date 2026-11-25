// The assessment to every candidate ticked on Candidates (the owner, 23 Nov 2026: one step instead of one at a time).
// The codes are made at once; each invite goes from here (WhatsApp, email or copied) and is marked sent as it goes.
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Copy, Loader2, Mail, MessageCircle } from "lucide-react";
import { api } from "../api";
import { Badge, Modal, copyText, useToast } from "../ui";
import { inviteMessage, inviteSubject, usePublicUrl, waNumber } from "./IssueTest";

type Issued = { candidateId: number; attemptId: number; code: string; firstName: string; lastName: string; phone: string | null; email: string | null; roleTitle: string; durationMin: number; expiresAt: string | null };
type Skipped = { candidateId: number; name: string; reason: string };

export function BulkTestModal({ candidateIds, onClose, onDone }: { candidateIds: number[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const url = usePublicUrl();
  const [result, setResult] = useState<{ issued: Issued[]; skipped: Skipped[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<Set<number>>(new Set());
  const once = useRef(false);
  useEffect(() => {
    if (once.current) return;
    once.current = true;
    api
      .post<{ issued: Issued[]; skipped: Skipped[] }>("/api/attempts/bulk", { candidateIds, mode: "remote" })
      .then(setResult)
      .catch((e) => setError((e as Error).message));
  }, [candidateIds]);
  const message = (i: Issued) => inviteMessage({ firstName: i.firstName, role: i.roleTitle, url, code: i.code, minutes: i.durationMin, expires: i.expiresAt, mode: "remote" });
  const markSent = async (i: Issued, via: "whatsapp" | "email" | "copy_message") => {
    if (sent.has(i.attemptId)) return;
    try {
      await api.post(`/api/attempts/${i.attemptId}/sent`, { via });
      setSent((s) => new Set([...s, i.attemptId]));
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const close = () => {
    if (result?.issued.length) onDone();
    onClose();
  };
  return (
    <Modal title="Send the assessment" onClose={close} wide>
      {error ? (
        <div className="callout t-bad">{error}</div>
      ) : !result ? (
        <div className="row" style={{ gap: 8 }}>
          <Loader2 size={16} className="spin" /> Making the codes…
        </div>
      ) : (
        <div className="stack">
          {result.issued.map((i) => {
            const wa = waNumber(i.phone);
            const text = message(i);
            const done = sent.has(i.attemptId);
            return (
              <div key={i.attemptId} className="row-between" style={{ gap: 10, flexWrap: "wrap", borderBottom: "1px solid var(--line)", paddingBottom: 8 }} data-testid="bulk-test-row">
                <span>
                  <b>
                    {i.firstName} {i.lastName}
                  </b>{" "}
                  <span className="dim">
                    {i.roleTitle} · {i.code}
                  </span>
                </span>
                <span className="row" style={{ gap: 6 }}>
                  {done && (
                    <Badge tone="good">
                      <CheckCircle2 size={12} /> Sent
                    </Badge>
                  )}
                  {wa && (
                    <a className="btn btn-sm" href={`https://wa.me/${wa}?text=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer" onClick={() => void markSent(i, "whatsapp")}>
                      <MessageCircle size={14} /> WhatsApp
                    </a>
                  )}
                  {i.email && (
                    <a className="btn btn-sm" href={`mailto:${i.email}?subject=${encodeURIComponent(inviteSubject())}&body=${encodeURIComponent(text)}`} onClick={() => void markSent(i, "email")}>
                      <Mail size={14} /> Email
                    </a>
                  )}
                  <button
                    className="btn btn-sm"
                    onClick={() => {
                      copyText(text);
                      toast("Invite copied");
                      void markSent(i, "copy_message");
                    }}
                  >
                    <Copy size={14} /> Copy
                  </button>
                </span>
              </div>
            );
          })}
          {result.skipped.length > 0 && (
            <div className="callout t-warn">
              <b>Not sent</b>
              {result.skipped.map((x) => `${x.name}: ${x.reason}`).join(" · ")}
            </div>
          )}
          {!result.issued.length && !result.skipped.length && <div className="dim">Nobody to send it to.</div>}
        </div>
      )}
    </Modal>
  );
}
