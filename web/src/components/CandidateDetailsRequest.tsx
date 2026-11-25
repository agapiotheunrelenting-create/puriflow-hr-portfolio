// Ask a candidate for their details and documents through one Puriflow Forms link (the owner, 16 Nov 2026: "they open
// Puriflow Forms and then it asks them to submit the ID, the bank letter … I can pick and choose … I need like an ID,
// emergency contact"). HR ticks the documents to attach and the details to type in; the form is made here in the
// browser (forms/detailsForm.ts), the link made with HR's Forms connection, and what comes back to the Inbox is filed on
// the candidate (protected, read by the AI) and moves to the employee file on hire.
import { useEffect, useState } from "react";
import { Check, Copy, Link2, Loader2, Mail, MessageCircle, PenLine } from "lucide-react";
import { CANDIDATE_ASK_DETAILS, CANDIDATE_ASK_DOCUMENTS, docsLine } from "@shared/candidate-ask";
import { api, fmtDateTime } from "../api";
import { Badge, Field, Loading, Modal, useLoad, useToast } from "../ui";
import { fillSaved, useSavedTexts } from "../messages";
import { makeLink, newRid, wakeForms } from "../forms/inbox";
import { FormsConnect, useFormsSession } from "./FormsConnect";
import { waNumber } from "./IssueTest";

type Data = {
  candidate: { firstName: string; lastName: string; phone: string | null; email: string | null };
  sent: { id: number; asked: { documents?: string[]; details?: string[] }; sent_at: string; filed_at: string | null; link: string | null; sent_by_name: string | null }[];
};

/** again: sent back from the Inbox because the form came back incomplete; what they were asked, and what to correct. */
export function CandidateDetailsRequest({
  candidateId,
  position,
  onClose,
  again,
}: {
  candidateId: number;
  position?: string | null;
  onClose: () => void;
  again?: { asked: { documents?: string[]; details?: string[] }; correction: string };
}) {
  const toast = useToast();
  useSavedTexts();
  const session = useFormsSession();
  const { data, error } = useLoad(() => api.get<Data>(`/api/candidates/${candidateId}/details-request`), [candidateId]);
  // what the owner asked for most: their ID and an emergency contact
  const [docs, setDocs] = useState<Set<string>>(new Set(again ? (again.asked.documents ?? []) : ["id"]));
  const [details, setDetails] = useState<Set<string>>(new Set(again ? (again.asked.details ?? []) : ["emergency"]));
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<{ link: string; message: string } | null>(null);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  useEffect(() => void wakeForms(), []);
  useEffect(() => {
    if (!data) return;
    setPhone((v) => v || data.candidate.phone || "");
    setEmail((v) => v || data.candidate.email || "");
  }, [data]);
  if (!data) return <Modal title="Ask for details and documents" onClose={onClose}>{error ? <div className="callout t-bad">{error}</div> : <Loading />}</Modal>;
  const c = data.candidate;
  const person = `${c.firstName} ${c.lastName}`.trim();
  const toggle = (set: Set<string>, put: (s: Set<string>) => void, k: string, on: boolean) => {
    const n = new Set(set);
    if (on) n.add(k);
    else n.delete(k);
    put(n);
  };
  const asked = (d: Data["sent"][number]) =>
    [
      ...CANDIDATE_ASK_DOCUMENTS.filter((x) => d.asked.documents?.includes(x.key)).map((x) => x.label),
      ...CANDIDATE_ASK_DETAILS.filter((x) => d.asked.details?.includes(x.key)).map((x) => x.label),
    ].join(", ");

  const make = async () => {
    if (!session.value) return;
    setBusy(true);
    try {
      const { detailsFormPdf } = await import("../forms/detailsForm");
      const documents = CANDIDATE_ASK_DOCUMENTS.filter((d) => docs.has(d.key)).map((d) => d.key);
      const want = CANDIDATE_ASK_DETAILS.filter((d) => details.has(d.key)).map((d) => d.key);
      const { pdf } = await detailsFormPdf({ person, details: want, documents });
      const rid = newRid();
      const r = await makeLink(session.value, {
        pdf: pdf as Uint8Array<ArrayBuffer>,
        title: "Your details for Puriflow",
        fileName: `Personal details - ${person}.pdf`,
        person,
        rid,
        docs: documents.length ? docsLine(documents) : undefined,
      });
      await api.post(`/api/candidates/${candidateId}/details-request`, { rid, linkId: r.linkId, link: r.link, documents, details: want, expiresAt: r.expiresAt });
      const lines = [
        ...CANDIDATE_ASK_DETAILS.filter((d) => want.includes(d.key)).map((d) => `- your ${d.label.toLowerCase()}`),
        ...CANDIDATE_ASK_DOCUMENTS.filter((d) => documents.includes(d.key)).map((d) => `- ${d.ask}`),
      ].join("\n");
      const until = new Date(r.expiresAt).toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric" });
      setMade({
        link: r.link,
        message: again
          ? fillSaved("documents_to_correct", { firstName: c.firstName, correction: again.correction, documentLinks: `${r.link} - Your details for Puriflow`, linkExpires: until }).body
          : fillSaved("candidate_details", { firstName: c.firstName, position: position ?? undefined, missingDocuments: lines, uploadLink: r.link, linkExpires: until }).body,
      });
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${what} copied`);
    } catch {
      toast("Couldn't copy here. Select the text and copy it.", true);
    }
  };
  const nothing = !docs.size && !details.size;
  const wa = waNumber(phone);

  return (
    <Modal
      title={made ? `Send to ${c.firstName}` : `Ask ${c.firstName} for details and documents`}
      onClose={onClose}
      wide
      footer={
        made ? (
          <>
            <button className="btn" onClick={() => void copy(made.message, "Message")}>
              <Copy size={16} /> Copy message
            </button>
            <a className={`btn${email ? "" : " disabled"}`} href={email ? `mailto:${email}?subject=${encodeURIComponent("Your details and documents for Puriflow")}&body=${encodeURIComponent(made.message)}` : undefined}>
              <Mail size={16} /> Email
            </a>
            <a className={`btn btn-primary${wa ? "" : " disabled"}`} href={wa ? `https://wa.me/${wa}?text=${encodeURIComponent(made.message)}` : undefined} target="_blank" rel="noopener noreferrer">
              <MessageCircle size={16} /> WhatsApp
            </a>
          </>
        ) : (
          <>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <span className="spacer" />
            <button className="btn btn-primary" disabled={nothing || !session.value || busy} onClick={() => void make()} data-testid="cand-make">
              {busy ? <Loader2 size={16} className="spin" /> : <Link2 size={16} />} {busy ? "Making the link…" : "Make the link"}
            </button>
          </>
        )
      }
    >
      {made ? (
        <div className="stack">
          <Field label="Message">
            <textarea className="textarea" rows={12} value={made.message} onChange={(ev) => setMade({ ...made, message: ev.target.value })} data-testid="cand-message" />
          </Field>
          <div className="grid grid-2">
            <Field label="WhatsApp number">
              <input className="input" value={phone} onChange={(ev) => setPhone(ev.target.value)} inputMode="tel" />
            </Field>
            <Field label="Email">
              <input className="input" value={email} onChange={(ev) => setEmail(ev.target.value)} inputMode="email" />
            </Field>
          </div>
        </div>
      ) : (
        <div className="stack sign-step">
          <div className="sign-group">
            <div className="sign-group-head">
              <span className="label">Documents to attach</span>
            </div>
            <div className="sign-ask-list">
              {CANDIDATE_ASK_DOCUMENTS.map((d) => (
                <label key={d.key} className={`chip-btn${docs.has(d.key) ? " on" : ""}`}>
                  <input type="checkbox" checked={docs.has(d.key)} onChange={(ev) => toggle(docs, setDocs, d.key, ev.target.checked)} data-testid={`cand-doc-${d.key}`} />
                  {d.label}
                </label>
              ))}
            </div>
          </div>
          <div className="sign-group">
            <div className="sign-group-head">
              <span className="label">Details to fill in</span>
            </div>
            <div className="sign-ask-list">
              {CANDIDATE_ASK_DETAILS.map((d) => (
                <label key={d.key} className={`chip-btn${details.has(d.key) ? " on" : ""}`}>
                  <input type="checkbox" checked={details.has(d.key)} onChange={(ev) => toggle(details, setDetails, d.key, ev.target.checked)} data-testid={`cand-detail-${d.key}`} />
                  {d.label}
                </label>
              ))}
            </div>
          </div>
          {!session.value && !session.loading && <FormsConnect onConnected={session.set} />}
          {data.sent.length > 0 && (
            <details className="sign-more">
              <summary>Sent before ({data.sent.length})</summary>
              <div className="sign-list">
                {data.sent.map((s) => (
                  <div key={s.id} className="sign-row is-static">
                    <span className="sign-row-main">
                      <span className="sign-row-title">{asked(s)}</span>
                      <span className="sign-row-meta">{fmtDateTime(s.sent_at)}</span>
                    </span>
                    <span className="row" style={{ gap: 6 }}>
                      {s.filed_at ? (
                        <Badge tone="good">
                          <Check size={12} /> Received
                        </Badge>
                      ) : (
                        <Badge tone="warn">
                          <PenLine size={12} /> Waiting
                        </Badge>
                      )}
                      {s.link && !s.filed_at && (
                        <button className="icon-btn" title="Copy link" aria-label="Copy the link" onClick={() => void copy(s.link!, "Link")}>
                          <Copy size={15} />
                        </button>
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </details>
          )}
        </div>
      )}
    </Modal>
  );
}
