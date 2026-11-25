// Send for signing (the owner, 1 Nov 2026): one or more of an employee's documents as Puriflow Forms links, in one
// message. Each document goes as the copy they sign online (their signature and date are boxes to fill in); the
// links are made in this browser (components of web/src/forms/inbox.ts), so the documents stay encrypted end to end.
// Before the links are made, each document is prepared (signing/Prepare.tsx, the owner, 10 Nov 2026): boxes for the
// employee to choose, tick, initial and sign, boxes for a witness, and HR's own answers (a date, a witness's name, a
// signature) drawn into the document.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Check, ChevronRight, CloudCheck, Copy, Link2, Loader2, Mail, MessageCircle, PenLine, RefreshCw, Save } from "lucide-react";
import { api, fetchFile, fmtDateTime } from "../api";
import { useAuth } from "../auth";
import { Badge, Field, Loading, Modal, useLoad, useToast } from "../ui";
import { fillSaved, useSavedTexts } from "../messages";
import { makeLink, newRid, wakeForms, type Session } from "../forms/inbox";
import { FormsConnect, useFormsSession } from "./FormsConnect";
import { PrepareForSigning, type PreparedDoc } from "../signing/Prepare";
import { sinceText, useServerDraft } from "../docs/useServerDraft";
import type { Box } from "@shared/signing";
import { reservedIn, type Reserved } from "../signing/reserve";
import { updateContract } from "./ContractChoice";

/** A Day-to-Day Probation Agreement's terms, for the message that goes with it (the owner, 24 Nov 2026). */
type Brief = { position: string; startDate: string; probationPeriod: string; reviewDate: string; dailyRate: string; monthlySalary: string };
type Option = { kind: "contract" | "hrdoc" | "letter" | "file" | "form"; refId: number; title: string; detail: string; ticked: boolean; missing?: string[]; layoutKey: string; differs?: string[]; brief?: Brief; viaDetails?: boolean };
/** A document the employee can be asked to upload (HR's upload link, routes/docrequests.ts). */
type Wanted = { key: string; label: string; onFile: boolean };
/** Asked for when it isn't in the personnel file yet: the ones onboarding needs. */
const ASK_FIRST = ["id", "bank", "tax"];
type Sent = {
  id: number;
  kind: string;
  ref_id: number;
  title: string;
  link: string | null;
  sent_at: string;
  sent_by_name: string | null;
  filed_at: string | null;
  /** the link stops working (a week after it was made) */
  expires_at: string | null;
  /** came back incomplete and was sent back to be corrected */
  returned_at: string | null;
};

/** "23 November 2026" */
const longDate = (iso: string) => new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "long", year: "numeric" });
/** "23 Nov" */
const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short" });
type Data = {
  employee: { id: number; firstName: string; lastName: string; phone: string | null; email: string | null; position: string | null; status: string };
  options: Option[];
  sent: Sent[];
  /** what HR's own boxes can be filled with (signing/Prepare.tsx) */
  fileValues: Record<string, string>;
};

const key = (o: Pick<Option, "kind" | "refId">) => `${o.kind}:${o.refId}`;
/** Its link has stopped working. */
const expired = (s: { expires_at: string | null }) => !!s.expires_at && new Date(s.expires_at).getTime() <= Date.now();

/**
 * A send saved as it goes (the owner, 11 Nov 2026: "I want to save it and go and get the correct one and come back"):
 * what was ticked, what was asked for and every box with HR's answers, per document. `layouts` says which kind of
 * document each was, so a corrected letter (a new version) takes over the boxes put on the one it replaces.
 */
type SendDraft = { v: 1; picked: string[] | null; ask: string[] | null; boxes: Record<string, Box[]>; layouts: Record<string, string>; reserved?: Reserved[] };
const NO_DRAFT: SendDraft = { v: 1, picked: null, ask: null, boxes: {}, layouts: {} };
/** Drawn signatures make a draft large: past this, they're left out (Sign all puts a saved one back in a tap). */
const DRAFT_ROOM = 300_000;
const slim = (d: SendDraft): SendDraft =>
  JSON.stringify(d).length < DRAFT_ROOM
    ? d
    : { ...d, boxes: Object.fromEntries(Object.entries(d.boxes).map(([k, bs]) => [k, bs.map((b) => (b.kind === "signature" ? { ...b, value: undefined } : b))])) };
/** forPrepare: a draft contract as it will be sent (it's marked sent only when its link is made). */
const pdfUrl = (o: Pick<Option, "kind" | "refId">, forPrepare = false) =>
  o.kind === "contract"
    ? `/api/contracts/${o.refId}/pdf?sign=1${forPrepare ? "&preview=sent" : ""}`
    : o.kind === "hrdoc"
      ? `/api/docs/hr-documents/${o.refId}/file/pdf?sign=1`
      : o.kind === "file"
        ? // a file in the personnel file, as a PDF (a Word file laid out as one)
          `/api/documents/${o.refId}/pdf`
        : o.kind === "form"
          ? // a company form from Settings (the payroll form), to fill in
            `/api/company-forms/${o.refId}/pdf`
          : `/api/letters/${o.refId}/pdf?sign=1`;

/** "010 000 0000" → "27688189555" for wa.me (South African numbers without a country code). */
function waNumber(phone: string) {
  let d = phone.replace(/[^\d+]/g, "");
  if (d.startsWith("+")) d = d.slice(1);
  else if (d.startsWith("00")) d = d.slice(2);
  else if (d.startsWith("0") && d.length === 10) d = `27${d.slice(1)}`;
  return /^\d{8,15}$/.test(d) ? d : "";
}

/**
 * preselect: "kind:refId" of a document to tick besides the usual pack (opened from a file or a contract); with `only`,
 * that document alone (opened from Letters). A candidate's letters and files go the same way (candidateId).
 */
export function SendForSigning({
  employeeId,
  candidateId,
  onClose,
  preselect,
  only,
  correction,
  again,
}: {
  employeeId?: number;
  candidateId?: number;
  onClose: () => void;
  preselect?: string;
  only?: boolean;
  /** from a "not signed yet" reminder: what was sent shows open, and the ones whose link ran out are ticked to go again */
  again?: boolean;
  /** sent again because the copy that came back was incomplete: what they must correct (from the Inbox) */
  correction?: string;
}) {
  const toast = useToast();
  useSavedTexts();
  const forCandidate = !!candidateId;
  const { me } = useAuth();
  const [subject, setSubject] = useState("");
  const ownerId = (candidateId ?? employeeId)!;
  // the documents follow the employee file first (draft contracts, letters not yet sent: the owner, 12 Nov 2026), so
  // what's offered is up to date; what changed is said at the top
  const [synced, setSynced] = useState<{ contracts: number; letters: string[] } | null>(null);
  const { data, error, reload } = useLoad(async () => {
    if (forCandidate) return api.get<Data>(`/api/candidates/${candidateId}/to-sign`);
    const s = await api.post<{ contracts: number; letters: string[] }>(`/api/employees/${employeeId}/documents/sync`).catch(() => null);
    if (s && (s.contracts || s.letters.length)) setSynced(s);
    return api.get<Data>(`/api/employees/${employeeId}/to-sign`);
  }, [employeeId, candidateId]);
  // Correct it, in place: the corrected version takes the old one's place in what's ticked
  const [fixing, setFixing] = useState<string | null>(null);
  const [fixed, setFixed] = useState<Record<string, string>>({});
  const session = useFormsSession();
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [made, setMade] = useState<{ title: string; link: string }[] | null>(null);
  const [message, setMessage] = useState("");
  // the documents ticked, open to prepare before their links are made
  const [preparing, setPreparing] = useState(false);
  const finish = useRef<() => void>(() => {});
  const nextBox = useRef<() => void>(() => {});
  const snapshot = useRef<() => Record<string, Box[]>>(() => ({}));
  const draft = useServerDraft<SendDraft>("signing-send", `${forCandidate ? "candidate" : "employee"}:${ownerId}`, NO_DRAFT);
  // documents to ask for with the links (the owner, 11 Nov 2026: "an option for them to attach any other documents I may
  // request"), through HR's own upload link so each lands in the personnel file under its kind
  // (a candidate's are asked for with "Ask for details and documents" on their page)
  const { data: asking } = useLoad(
    () => (forCandidate ? Promise.resolve({ offered: [] as Wanted[] }) : api.get<{ offered: Wanted[] }>(`/api/employees/${employeeId}/document-request`)),
    [employeeId, candidateId],
  );
  const [ask, setAsk] = useState<Set<string> | null>(null);
  useEffect(() => {
    if (!asking || draft.status === "loading") return;
    const saved = draft.value.ask;
    setAsk((a) => a ?? (saved && !only ? new Set(saved.filter((k) => asking.offered.some((w) => w.key === k))) : askDefaults()));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asking, draft.status]);
  const asked = asking && ask ? asking.offered.filter((w) => ask.has(w.key)) : [];
  const [prep, setPrep] = useState({ todo: 0, ready: false });
  const draftReady = draft.status !== "loading";
  /** The saved send's document for this option: itself, or the one of the same kind it replaced (a corrected letter). */
  const savedKeyFor = (o: Option, d: SendDraft = draft.value) => (d.boxes[key(o)] || d.picked?.includes(key(o)) ? key(o) : Object.keys(d.layouts).find((k) => k.startsWith(`${o.kind}:`) && d.layouts[k] === o.layoutKey && !data?.options.some((x) => key(x) === k)));
  const defaults = () => {
    // the usual pack (contract, Duties & Responsibilities, Letter of Employment) is ticked, and the one it was opened for
    if (only && preselect && data!.options.some((o) => key(o) === preselect)) return new Set([preselect]);
    const pack = data!.options.filter((o) => o.ticked).map(key);
    return new Set(preselect && data!.options.some((o) => key(o) === preselect) ? [...pack, preselect] : pack);
  };
  /** The documents kept ready to send that are here: itself, or the newest version of the same letter. */
  const readyKeys = (options: Option[]) =>
    reservedIn(draft.value)
      .map((r) => options.find((o) => key(o) === r.key) ?? options.find((o) => `${o.kind}:` === r.key.slice(0, r.key.indexOf(":") + 1) && o.title === r.title))
      .filter((o): o is Option => !!o)
      .map(key);
  // sending one document (from Letters, or again to be corrected): nothing else is asked for unless HR ticks it
  const askDefaults = () => new Set(only ? [] : asking!.offered.filter((w) => ASK_FIRST.includes(w.key) && !w.onFile).map((w) => w.key));
  useEffect(() => {
    if (!data || !draftReady) return;
    const saved = draft.value.picked;
    // carrying on: what was ticked before (a corrected letter in place of the one it replaced), and the one it was opened for
    const carried = saved && !only ? data.options.filter((o) => { const k = savedKeyFor(o); return !!k && saved.includes(k); }).map(key) : null;
    // kept ready to send (saved on Letters to go with the others): ticked too
    const ready = only ? [] : readyKeys(data.options);
    // sent before and not back (the link ran out, or it was sent back to correct): ticked to go again
    const newest = (x: Sent) => data.sent.find((y) => y.kind === x.kind && y.ref_id === x.ref_id)?.id === x.id;
    const redo = again ? data.sent.filter((x) => !x.filed_at && (x.returned_at || expired(x)) && newest(x)).map((x) => `${x.kind}:${x.ref_id}`).filter((k) => data.options.some((o) => key(o) === k)) : [];
    setPicked((p) => p ?? new Set([...(carried ? (preselect && data.options.some((o) => key(o) === preselect) ? [...carried, preselect] : carried) : defaults()), ...ready, ...redo]));
    setPhone((v) => v || data.employee.phone || "");
    setEmail((v) => v || data.employee.email || "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, draftReady]);
  useEffect(() => void wakeForms(), []);

  const chosen = useMemo(() => (data && picked ? data.options.filter((o) => picked.has(key(o))) : []), [data, picked]);
  // the accountants' Employee Particulars goes as the details link, which fills every box of it (the owner, 24 Nov 2026:
  // as a PDF it came back without the date of birth, ID and tax numbers); the rest are signed on Forms links
  const toSign = useMemo(() => chosen.filter((o) => !o.viaDetails), [chosen]);
  const viaDetails = chosen.some((o) => o.viaDetails);
  /** Saved with the send: what's ticked and asked for now, and which kind of document each is. */
  const remember = (p: Partial<SendDraft>) =>
    draft.setValue((d) => slim({ ...d, picked: picked ? [...picked] : d.picked, ask: ask ? [...ask] : d.ask, ...p, layouts: { ...d.layouts, ...Object.fromEntries((data?.options ?? []).map((o) => [key(o), o.layoutKey])) } }));
  const togglePick = (o: Option, on: boolean) => {
    const n = new Set(picked ?? []);
    if (on) n.add(key(o));
    else n.delete(key(o));
    setPicked(n);
    // unticked: no longer kept ready to send either
    remember({ picked: [...n], ...(on ? {} : { reserved: reservedIn(draft.value).filter((r) => r.key !== key(o) && !(r.key.startsWith(`${o.kind}:`) && r.title === o.title)) }) });
  };
  const toggleAsk = (k: string, on: boolean) => {
    const n = new Set(ask ?? []);
    if (on) n.add(k);
    else n.delete(k);
    setAsk(n);
    remember({ ask: [...n] });
  };
  const startAgain = async () => {
    await draft.discard();
    setPicked(defaults());
    if (asking) setAsk(askDefaults());
  };
  const correctIt = async (o: Option) => {
    setFixing(key(o));
    try {
      let next: string;
      let said: string;
      if (o.kind === "letter") {
        const r = await api.post<{ letterId: number; labels: string[] }>(`/api/letters/${o.refId}/correct-from-file`);
        next = `letter:${r.letterId}`;
        said = `Corrected from the file: ${r.labels.join(", ")}`;
      } else {
        // a contract already sent: updated (the same version, the link already sent stops), from the file as it is now
        const r = await updateContract(o.refId, session.value);
        next = `contract:${r.id}`;
        said = r.unstopped ? "Updated from the file. The link sent before couldn't be stopped here." : "Updated from the file; the link sent before stops";
      }
      // one of each: the corrected version goes, and no other version of the same document stays ticked
      const n = new Set([...(picked ?? [])].filter((k) => !(data?.options ?? []).some((x) => key(x) === k && x.kind === o.kind && x.layoutKey === o.layoutKey)));
      n.add(next);
      setPicked(n);
      remember({ picked: [...n] });
      setFixed((f) => ({ ...f, [next]: said }));
      reload();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setFixing(null);
    }
  };
  /** The documents in three groups: to sign (the newest of each), forms to fill in, and the rest of the file. */
  const groups = useMemo(() => {
    const main: Option[] = [];
    const forms: Option[] = [];
    const more: Option[] = [];
    const seen = new Set<string>();
    for (const o of data?.options ?? []) {
      if (o.kind === "form") forms.push(o);
      else if (o.kind === "file") more.push(o);
      else if (o.kind !== "hrdoc" && seen.has(`${o.kind}|${o.layoutKey}`)) more.push(o); // an older one of the same kind
      else {
        main.push(o);
        seen.add(`${o.kind}|${o.layoutKey}`);
      }
    }
    return { main, forms, more };
  }, [data]);
  // Save (the owner, 12 Nov 2026: "add a save button for other users so they know"): it's saved as it goes; the button
  // saves everything now, the boxes that came back from last time too, and says so
  const [saving, setSaving] = useState(false);
  const saveNow = async () => {
    setSaving(true);
    try {
      remember(preparing ? { boxes: { ...draft.value.boxes, ...snapshot.current() } } : {});
      await draft.saveNow();
      toast("Saved. Close it and carry on later from Send for signing.");
    } finally {
      setSaving(false);
    }
  };
  /** Each chosen document's boxes as they were left (its own, or the replaced version's). */
  const leftBoxes = Object.fromEntries(chosen.map((o) => [key(o), draft.value.boxes[savedKeyFor(o) ?? key(o)]]).filter(([, v]) => v));
  if (!data) return <Modal title="Send for signing" onClose={onClose}>{error ? <div className="callout t-bad">{error}</div> : <Loading />}</Modal>;
  const e = data.employee;
  const person = `${e.firstName} ${e.lastName}`.trim();

  /** The upload link for the documents asked for, and the lines that go in the message. */
  const uploadLink = async () => {
    if (!asked.length) return null;
    return api.post<{ link: string; expires: string; missing: string }>(`/api/employees/${employeeId}/document-request`, { wanted: asked.map((w) => w.key) });
  };
  const askLines = (u: { link: string; expires: string; missing: string }) => `Please also send us:\n${u.missing}\nUpload them here (the link works until ${u.expires}): ${u.link}`;
  const detailsLines = (u: { link: string; expires: string }) =>
    `Please also fill in your details for the payroll and upload your ID and bank confirmation letter here (the link works until ${u.expires}): ${u.link}`;

  /** Only the payroll particulars ticked: the details link on its own. */
  const makeDetailsOnly = async () => {
    setBusy("Making the link…");
    try {
      const r = await api.post<{ link: string; message: string }>(`/api/employees/${employeeId}/details-link`);
      void draft.discard();
      setMade([{ title: "Details link", link: r.link }]);
      setMessage(r.message);
      setSubject("Your details for Puriflow's payroll");
      reload();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  /** Only documents asked for, nothing to sign: the upload link on its own. */
  const makeAskOnly = async () => {
    setBusy("Making the link…");
    try {
      const u = (await uploadLink())!;
      void draft.discard();
      setMade([{ title: "Upload link", link: u.link }]);
      setMessage(fillSaved("employee_documents", { firstName: e.firstName, missingDocuments: u.missing, uploadLink: u.link, linkExpires: u.expires }).body);
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  /**
   * All or nothing (the owner's review, 16 Nov 2026): the Forms links are made first, which changes nothing in HR; then
   * one call records them, marks draft contracts sent and makes the upload link together. If that fails nothing has
   * changed and nothing has gone to them: the links are never shown.
   */
  const make = async (s: Session, prepared: Record<string, PreparedDoc>) => {
    setBusy("Making the links…");
    try {
      const { stampPdf } = await import("../signing/stamp");
      const items: { kind: Option["kind"]; refId: number; title: string; rid: string; linkId: string; link: string; expiresAt: string }[] = [];
      const markSent: number[] = [];
      for (const o of toSign) {
        // a contract still being prepared goes out as it will be once sent (signed for Puriflow); marked sent below
        const draftContract = o.kind === "contract" && /draft/.test(o.detail);
        if (draftContract) markSent.push(o.refId);
        setBusy(`Preparing “${o.title}”…`);
        // the copy as it goes out, with HR's answers drawn in where they were placed
        const { blob } = await fetchFile(pdfUrl(o, draftContract));
        const p = prepared[key(o)];
        const pdf = await stampPdf(new Uint8Array(await blob.arrayBuffer()), p?.stamps ?? []);
        const rid = newRid();
        const r = await makeLink(s, { pdf: pdf as Uint8Array<ArrayBuffer>, title: o.title, fileName: `${o.title} - ${person}.pdf`, person, rid, custom: p?.custom });
        items.push({ kind: o.kind, refId: o.refId, title: o.title, rid, ...r });
      }
      setBusy("Saving…");
      const saved = await api.post<{ upload: { link: string; expires: string; missing: string } | null; warnings?: string[] }>(
        "/api/signing",
        forCandidate ? { candidateId, items } : { employeeId, items, markSent, ask: asked.map((w) => w.key), ...(viaDetails ? { details: true } : {}) },
      );
      for (const w of saved.warnings ?? []) toast(w, true);
      const u = (saved.upload ?? null) as { link: string; expires: string; missing: string; details?: boolean } | null;
      // sent: nothing left to carry on with
      void draft.discard();
      const links = items.map((i) => ({ title: i.title, link: i.link }));
      // the documents asked for go in the same message, under the documents to sign
      setMade(u ? [...links, { title: u.details ? "Details link" : "Upload link", link: u.link }] : links);
      setPreparing(false);
      // the links work a week: the message says until when (the earliest, when there are several)
      const until = longDate(items.map((i) => i.expiresAt).sort()[0]!);
      const documentLinks = [links.map((l) => `${l.link} - ${l.title}`).join("\n"), u ? (u.details ? detailsLines(u) : askLines(u)) : ""].filter(Boolean).join("\n\n");
      // the day-to-day probation agreement goes with its terms (the owner, 24 Nov 2026)
      const brief = chosen.find((o) => o.brief)?.brief;
      const filledIn = correction
        ? fillSaved("documents_to_correct", { firstName: e.firstName, correction, documentLinks, linkExpires: until })
        : brief
          ? fillSaved("probation_to_sign", {
              firstName: e.firstName,
              position: brief.position || e.position || undefined,
              yourName: me?.name,
              startDate: brief.startDate,
              probationPeriod: brief.probationPeriod,
              reviewDate: brief.reviewDate,
              dailyRate: brief.dailyRate,
              monthlySalary: brief.monthlySalary,
              documentLinks,
              linkExpires: until,
            })
          : fillSaved(forCandidate ? "candidate_documents_to_sign" : "documents_to_sign", {
            firstName: e.firstName,
            position: e.position ?? undefined,
            yourName: me?.name,
            documentLinks,
            linkExpires: until,
          });
      setMessage(filledIn.body);
      setSubject(filledIn.subject ?? "");
      reload();
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(null);
    }
  };

  const wa = waNumber(phone);
  /** The newest link for this document (Send again is offered once, on it). */
  const newestOf = (s: Sent) => data.sent.find((x) => x.kind === s.kind && x.ref_id === s.ref_id)?.id === s.id;
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${what} copied`);
    } catch {
      toast("Couldn't copy here. Select the text and copy it.", true);
    }
  };

  return (
    <Modal
      title={made ? `Send to ${e.firstName}` : preparing ? `Prepare for signing · ${person}` : `Send for signing · ${person}`}
      onClose={onClose}
      wide
      full={preparing && !made}
      footer={
        preparing && !made ? (
          <>
            <button className="btn" onClick={() => setPreparing(false)} disabled={!!busy}>
              Back
            </button>
            <SaveButton status={draft.status} savedAt={draft.savedAt} saving={saving} onSave={() => void saveNow()} />
            <span className="spacer" />
            {prep.todo > 0 && (
              // the next of your boxes still to fill in, as Forms' Next does
              <button className="btn" onClick={() => nextBox.current()} disabled={!!busy} data-testid="prep-next">
                Next ({prep.todo})
              </button>
            )}
            <button className="btn btn-primary" disabled={!prep.ready || !!busy} onClick={() => finish.current()} data-testid="prep-done">
              {busy ? <Loader2 size={16} className="spin" /> : <Link2 size={16} />} {busy ?? `Make ${chosen.length === 1 ? "the link" : `${chosen.length} links`}`}
            </button>
          </>
        ) : made ? (
          <>
            <button className="btn" onClick={() => void copy(message, "Message")}>
              <Copy size={16} /> Copy message
            </button>
            <a className={`btn${email ? "" : " disabled"}`} href={email ? `mailto:${email}?subject=${encodeURIComponent(subject || "Your Puriflow documents to sign")}&body=${encodeURIComponent(message)}` : undefined}>
              <Mail size={16} /> Email
            </a>
            <a className="btn btn-primary" href={`https://wa.me/${wa}?text=${encodeURIComponent(message)}`} target="_blank" rel="noopener noreferrer">
              <MessageCircle size={16} /> WhatsApp
            </a>
          </>
        ) : (
          <>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <SaveButton status={draft.status} savedAt={draft.savedAt} saving={saving} onSave={() => void saveNow()} />
            <span className="spacer" />
            {!toSign.length && viaDetails ? (
              <button className="btn btn-primary" disabled={!!busy} onClick={() => void makeDetailsOnly()} data-testid="details-only">
                {busy ? <Loader2 size={16} className="spin" /> : <Link2 size={16} />} {busy ?? "Make the details link"}
              </button>
            ) : !chosen.length && asked.length ? (
              <button className="btn btn-primary" disabled={!!busy} onClick={() => void makeAskOnly()} data-testid="ask-only">
                {busy ? <Loader2 size={16} className="spin" /> : <Link2 size={16} />} {busy ?? "Make the upload link"}
              </button>
            ) : (
              <button className="btn btn-primary" disabled={!toSign.length || !session.value || !!busy} onClick={() => setPreparing(true)} data-testid="sign-prepare">
                {busy ? <Loader2 size={16} className="spin" /> : <Link2 size={16} />} {busy ?? `Prepare ${toSign.length === 1 ? "the document" : `${toSign.length || ""} documents`}`}
              </button>
            )}
          </>
        )
      }
    >
      {preparing && !made ? (
        <PrepareForSigning
          items={toSign.map((o) => ({ key: key(o), title: o.title, pdfUrl: pdfUrl(o, true), layoutKey: o.layoutKey }))}
          fileValues={data.fileValues ?? {}}
          initialBoxes={leftBoxes}
          onBoxes={(all) => remember({ boxes: { ...draft.value.boxes, ...all } })}
          bind={(fn) => (finish.current = fn)}
          bindNext={(fn) => (nextBox.current = fn)}
          bindSnapshot={(fn) => (snapshot.current = fn)}
          onState={setPrep}
          onReady={(out) => session.value && void make(session.value, out)}
        />
      ) : made ? (
        <div className="stack">
          <Field label="Message">
            <textarea className="textarea" rows={12} value={message} onChange={(ev) => setMessage(ev.target.value)} />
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
          {draft.restored && (
            <div className="sign-note" data-testid="sign-carry">
              <span>Carried on from {sinceText(draft.restored.at)}</span>
              <button className="btn btn-sm btn-ghost" onClick={() => void startAgain()}>
                Start again
              </button>
            </div>
          )}
          {synced && (
            <div className="sign-note t-good" data-testid="sign-synced">
              <span>
                <RefreshCw size={14} /> Brought up to date with the file:{" "}
                {[synced.contracts ? `the draft contract${synced.contracts === 1 ? "" : "s"}` : "", ...[...new Set(synced.letters)].map((t) => `the ${t}`)].filter(Boolean).join(", ")}
              </span>
            </div>
          )}
          {!data.options.length ? (
            forCandidate ? (
              <div className="empty" data-testid="sign-none">
                <h3>Nothing to sign yet</h3>
                <Link className="btn btn-primary" to={`/letters?candidate=${candidateId}`} onClick={onClose}>
                  Make a letter
                </Link>
              </div>
            ) : (
              <div className="callout t-info">Nothing to sign yet. Make the contract, Duties & Responsibilities or letter first.</div>
            )
          ) : (
            <>
              <SignGroup title="Documents to sign" options={groups.main} picked={picked} fixing={fixing} fixed={fixed} fileHref={forCandidate ? `/candidates/${candidateId}` : `/team/${employeeId}?tab=documents`} onPick={togglePick} onCorrect={correctIt} />
              {groups.forms.length > 0 && <SignGroup title="Forms to fill in" options={groups.forms} picked={picked} fixing={fixing} fixed={fixed} fileHref={forCandidate ? `/candidates/${candidateId}` : `/team/${employeeId}?tab=documents`} onPick={togglePick} onCorrect={correctIt} />}
              {groups.more.length > 0 && (
                <details className="sign-more" open={groups.more.some((o) => picked?.has(key(o))) || undefined}>
                  <summary>
                    <ChevronRight size={15} className="sign-more-icon" /> More from the personnel file ({groups.more.length})
                  </summary>
                  <SignGroup options={groups.more} picked={picked} fixing={fixing} fixed={fixed} fileHref={forCandidate ? `/candidates/${candidateId}` : `/team/${employeeId}?tab=documents`} onPick={togglePick} onCorrect={correctIt} />
                </details>
              )}
            </>
          )}
          {asking && ask && asking.offered.length > 0 && (
            <div className="sign-group" data-testid="sign-ask">
              <div className="sign-group-head">
                <span className="label">Ask for documents</span>
                {asked.length > 0 && <span className="dim">{asked.length} asked</span>}
              </div>
              <div className="sign-ask-list">
                {asking.offered.map((w) => (
                  <label key={w.key} className={`chip-btn${ask.has(w.key) ? " on" : ""}`}>
                    <input type="checkbox" checked={ask.has(w.key)} onChange={(ev) => toggleAsk(w.key, ev.target.checked)} data-testid={`ask-${w.key}`} />
                    {w.label}
                    {w.onFile && <span className="dim"> · on file</span>}
                  </label>
                ))}
              </div>
            </div>
          )}
          {!session.value && !session.loading && chosen.length > 0 && <FormsConnect onConnected={session.set} />}
          {data.sent.length > 0 && (
            <details className="sign-more" open={again || undefined}>
              <summary>
                <ChevronRight size={15} className="sign-more-icon" /> Sent before ({data.sent.length})
              </summary>
              <div className="sign-list">
                {data.sent.slice(0, 12).map((s) => (
                  <div key={s.id} className="sign-row is-static">
                    <span className="sign-row-main">
                      <span className="sign-row-title">{s.title}</span>
                      <span className="sign-row-meta">
                        {fmtDateTime(s.sent_at)}
                        {!s.filed_at && !s.returned_at && s.expires_at && !expired(s) ? ` · link works until ${shortDate(s.expires_at)}` : ""}
                      </span>
                    </span>
                    <span className="row" style={{ gap: 6 }}>
                      {s.filed_at ? (
                        <Badge tone="good">
                          <Check size={12} /> Signed
                        </Badge>
                      ) : s.returned_at ? (
                        <Badge tone="dim">Sent back</Badge>
                      ) : expired(s) ? (
                        <Badge tone="bad">Expired</Badge>
                      ) : (
                        <Badge tone="warn">
                          <PenLine size={12} /> Waiting
                        </Badge>
                      )}
                      {!s.filed_at && (s.returned_at || expired(s)) && newestOf(s) && data.options.some((o) => key(o) === `${s.kind}:${s.ref_id}`) && (
                        // a new link for it: ticked above, ready to prepare
                        <button className="btn btn-xs" data-testid="sign-again" onClick={() => togglePick(data.options.find((o) => key(o) === `${s.kind}:${s.ref_id}`)!, true)}>
                          <RefreshCw size={13} /> Send again
                        </button>
                      )}
                      {s.link && !s.filed_at && !s.returned_at && !expired(s) && (
                        <button className="icon-btn" title="Copy link" aria-label={`Copy the link to ${s.title}`} onClick={() => void copy(s.link!, "Link")}>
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

/** One group of documents: a compact list, each row ticked to send, with what needs doing before it goes. */
function SignGroup({
  title,
  options,
  picked,
  fixing,
  fixed,
  fileHref,
  onPick,
  onCorrect,
}: {
  title?: string;
  options: Option[];
  picked: Set<string> | null;
  fixing: string | null;
  fixed: Record<string, string>;
  fileHref: string;
  onPick: (o: Option, on: boolean) => void;
  onCorrect: (o: Option) => void;
}) {
  const n = options.filter((o) => picked?.has(key(o))).length;
  return (
    <div className="sign-group">
      {title && (
        <div className="sign-group-head">
          <span className="label">{title}</span>
          {n > 0 && <span className="dim">{n} chosen</span>}
        </div>
      )}
      <div className="sign-list">
        {options.map((o) => {
          const blocked = !!o.missing?.length;
          const on = !blocked && !!picked?.has(key(o));
          return (
            <label key={key(o)} className={`sign-row${blocked ? " is-blocked" : ""}${on ? " on" : ""}`} data-testid="sign-option">
              <input type="checkbox" disabled={blocked} checked={on} onChange={(ev) => onPick(o, ev.target.checked)} />
              <span className="sign-row-main">
                <span className="sign-row-title">{o.title}</span>
                <span className="sign-row-meta">{o.viaDetails ? "Goes as the details link: every box filled from their answers" : o.detail}</span>
                {blocked && (
                  <span className="sign-row-note">
                    Fill in first: {o.missing!.join(", ")}. <Link to={`/contracts/${o.refId}`}>Open the contract</Link>
                  </span>
                )}
                {!blocked && !!o.differs?.length && !fixed[key(o)] && (
                  <span className="sign-row-note" data-testid="sign-differs">
                    Differs from the file: {o.differs.join(", ")}.
                    {o.kind === "letter" || o.kind === "contract" ? (
                      <button
                        type="button"
                        className="btn btn-xs"
                        disabled={fixing === key(o)}
                        onClick={(ev) => {
                          ev.preventDefault();
                          onCorrect(o);
                        }}
                        data-testid="sign-correct"
                      >
                        {fixing === key(o) ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />} {fixing === key(o) ? "Correcting…" : "Correct it"}
                      </button>
                    ) : (
                      <Link to={fileHref}>Open the file</Link>
                    )}
                  </span>
                )}
                {fixed[key(o)] && (
                  <span className="sign-row-note is-good" data-testid="sign-fixed">
                    <Check size={13} /> {fixed[key(o)]}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}

/** Save, with what's saved: "Saved · 2 min ago", "Saving…", or that it isn't saved yet and will try again. */
function SaveButton({ status, savedAt, saving, onSave }: { status: string; savedAt: string | null; saving: boolean; onSave: () => void }) {
  const state =
    saving || status === "saving" ? "Saving…" : status === "dirty" ? "Saving…" : status === "saved" && savedAt ? `Saved · ${sinceText(savedAt)}` : status === "offline" || status === "error" ? "Not saved yet: trying again" : "";
  return (
    <span className="sign-save">
      <button className="btn" onClick={onSave} disabled={saving} data-testid="sign-save">
        {saving ? <Loader2 size={16} className="spin" /> : <Save size={16} />} Save
      </button>
      {state && (
        <span className={`sign-save-state${status === "offline" || status === "error" ? " is-bad" : ""}`} data-testid="sign-save-state">
          {status === "saved" && !saving && <CloudCheck size={14} />} {state}
        </span>
      )}
    </span>
  );
}
