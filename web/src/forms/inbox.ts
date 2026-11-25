// Puriflow Forms from inside HR (the owner, 1 Nov 2026: "connect Puriflow Forms to HR … send those contracts or letters
// as links", and an Inbox in HR). The same scheme as Forms' own src/inbox.js, so both apps read the same inbox:
//  · a document to sign is encrypted here with a fresh key that is only in the link, after the "#";
//  · a signed form comes back encrypted to HR's public key; HR's private key is kept on the Forms server encrypted with
//    a key derived from the inbox passphrase, and is opened here with it.
// The passphrase never leaves this device; the private key is kept in this browser as a key that can be used but not
// read out. Neither server ever sees a document, a name or the passphrase.

import type { FormsCustomDef } from "@shared/signing";

export const FORMS_INBOX = (import.meta.env.VITE_FORMS_INBOX_URL || "https://puriflow-forms-inbox.onrender.com").replace(/\/+$/, "");
export const FORMS_APP = (import.meta.env.VITE_FORMS_URL || "https://puriflow-forms.onrender.com").replace(/\/+$/, "");

const EC = { name: "ECDH", namedCurve: "P-256" } as const;
const AAD = new TextEncoder().encode("pf.inbox.v1");

export class FormsError extends Error {
  constructor(
    message: string,
    public status = 0,
  ) {
    super(message);
  }
}

export type Session = { kid: string; token: string; priv: CryptoKey };
type Envelope = { epk: string; metaIv: string; iv: string };
export type InboxMeta = { title?: string; person?: string; fileName?: string; docs?: number; from?: string; linkId?: string; rid?: string; to?: string; sentAt?: number };
export type InboxItem = { id: string; form: string; size: number; createdAt: string; filedAt: string | null; envelope: Envelope; meta: InboxMeta | null };

const rand = (n: number) => crypto.getRandomValues(new Uint8Array(n));
function b64(bytes: Uint8Array) {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function unb64(s: string) {
  const bin = atob(String(s).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const b64url = (bytes: Uint8Array) => b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

// The free server sleeps when unused and takes up to a minute to wake.
async function call<T>(path: string, o: { method?: string; body?: unknown; token?: string; timeout?: number; binary?: boolean } = {}): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.timeout ?? 75_000);
  let res: Response;
  try {
    res = await fetch(`${FORMS_INBOX}${path}`, {
      method: o.method ?? "GET",
      signal: ctl.signal,
      headers: { ...(o.body ? { "Content-Type": "application/json" } : {}), ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) },
      body: o.body ? JSON.stringify(o.body) : undefined,
    });
  } catch {
    throw new FormsError(navigator.onLine === false ? "You're offline." : "Couldn't reach Puriflow Forms. It may be waking up: try again in a minute.");
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let msg = "";
    try {
      msg = ((await res.json()) as { error?: string }).error ?? "";
    } catch {
      /* not JSON */
    }
    if (res.status === 401) await forgetSession();
    throw new FormsError(res.status === 401 ? "Signed out of the Forms inbox. Connect again with its passphrase." : msg || "Puriflow Forms didn't accept that.", res.status);
  }
  if (res.status === 204) return null as T;
  return (o.binary ? new Uint8Array(await res.arrayBuffer()) : await res.json()) as T;
}

/** Wakes the server (the first request after a while takes up to a minute). */
export const wakeForms = () => call<{ ok: boolean }>("/health", { timeout: 90_000 }).catch(() => null);

const aesKey = (priv: CryptoKey, pub: CryptoKey) => crypto.subtle.deriveKey({ name: "ECDH", public: pub }, priv, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
type Bytes = Uint8Array<ArrayBuffer>;
const open = (key: CryptoKey, iv: Bytes, bytes: Bytes) => crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, bytes);

/** Signs in with the inbox passphrase (the one set up in Puriflow Forms). */
export async function connect(passphrase: string): Promise<Session> {
  const info = await call<{ ready: boolean; salt: string; iterations: number }>("/api/inbox", { timeout: 90_000 });
  if (!info?.ready) throw new FormsError("The Forms inbox isn't set up yet. Set it up in Puriflow Forms first.", 409);
  const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(passphrase.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: unb64(info.salt), iterations: info.iterations }, base, 512));
  const wrapKey = await crypto.subtle.importKey("raw", bits.slice(0, 32), "AES-GCM", false, ["decrypt"]);
  const token = b64url(bits.slice(32));
  let wrapped: { kid: string; wrapped: { iv: string; ct: string } };
  try {
    wrapped = await call("/api/inbox/key", { token });
  } catch (err) {
    if ((err as FormsError).status === 401 || (err as FormsError).status === 403) throw new FormsError("That passphrase isn't right.", 401);
    throw err;
  }
  let jwk: JsonWebKey;
  try {
    jwk = JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(wrapped.wrapped.iv), additionalData: AAD }, wrapKey, unb64(wrapped.wrapped.ct))));
  } catch {
    throw new FormsError("That passphrase isn't right.", 401);
  }
  const priv = await crypto.subtle.importKey("jwk", jwk, EC, false, ["deriveKey"]);
  const s = { kid: wrapped.kid, token, priv };
  await saveSession(s);
  return s;
}

// --- documents to sign --------------------------------------------------------------------

async function pipe(bytes: Bytes, stream: CompressionStream | DecompressionStream) {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

/** A request as Forms' src/request.js packs it: [version][flags][json length][json][pdf], deflated. */
export async function packRequest(config: object, pdf: Bytes) {
  const json = new TextEncoder().encode(JSON.stringify(config));
  const head = new Uint8Array(6);
  head[0] = 1;
  head[1] = 1;
  new DataView(head.buffer).setUint32(2, json.length);
  const raw = new Uint8Array(head.length + json.length + pdf.length);
  raw.set(head, 0);
  raw.set(json, head.length);
  raw.set(pdf, head.length + json.length);
  if (typeof CompressionStream === "function") return `z${b64url(await pipe(raw, new CompressionStream("deflate-raw")))}`;
  return `r${b64url(raw)}`;
}

export const newRid = () => `hr-${b64url(rand(9))}`;

/** One document as a Forms link that opens straight into it: the employee fills in their boxes and sends it back. */
/**
 * custom: the boxes HR placed for the employee and a witness (shared/signing.ts formsCustomDefs), as Forms' own added
 * boxes; HR's own answers are already drawn into the PDF.
 */
export async function makeLink(session: Session, o: { pdf: Bytes; title: string; fileName: string; person: string; rid: string; custom?: FormsCustomDef[]; docs?: string }) {
  const config = {
    v: 1,
    rid: o.rid,
    title: o.title,
    from: "Puriflow HR Department",
    msg: "",
    wa: "",
    em: "",
    name: o.fileName,
    ask: null,
    lock: true,
    inbox: true,
    // what the document marks as required (signature, date signed, initials) must be filled before it comes back
    strict: true,
    at: Date.now(),
    to: { name: o.person },
    ...(o.custom?.length ? { custom: o.custom } : {}),
    // documents to attach at the end of the form (Forms shows "Documents: …")
    ...(o.docs ? { docs: o.docs.slice(0, 300) } : {}),
  };
  const packed = await packRequest(config, o.pdf);
  const raw = rand(32);
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const iv = rand(12);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: AAD }, key, new TextEncoder().encode(packed)));
  const blob = new Uint8Array(iv.length + ct.length);
  blob.set(iv, 0);
  blob.set(ct, iv.length);
  const { id, expiresAt } = await call<{ id: string; expiresAt?: string }>("/api/requests", { method: "POST", token: session.token, body: { body: b64(blob), days: LINK_DAYS }, timeout: 300_000 });
  // the link works a week (the owner, 16 Nov 2026); Forms says until when
  return { linkId: id, link: `${FORMS_APP}/?r=${id}#k=${b64url(raw)}`, expiresAt: expiresAt ?? new Date(Date.now() + LINK_DAYS * 86_400_000).toISOString() };
}

/** How long a link to fill in or sign works (the owner, 16 Nov 2026: "links work for 1 week"). */
export const LINK_DAYS = 7;

/** A link that shouldn't be used any more (sent back to be corrected): it stops opening. */
export const cancelLink = (session: Session, linkId: string) => call<null>(`/api/requests/${encodeURIComponent(linkId)}`, { method: "DELETE", token: session.token });

/** Which links have been opened (and how far filled in: counts only), cancelled or run out. */
export const linkStatus = (session: Session, ids: string[]) =>
  ids.length ? call<{ links: Record<string, { opened?: boolean; status?: string; progress?: { answered?: number; total?: number } }> }>("/api/requests/status", { method: "POST", token: session.token, body: { ids } }).then((r) => r.links ?? {}) : Promise.resolve({});

// --- the inbox ---------------------------------------------------------------------------------

const itemKey = async (session: Session, e: Envelope) => aesKey(session.priv, await crypto.subtle.importKey("raw", unb64(e.epk), EC, false, []));

/** The forms sent back, newest first, with their details opened. */
export async function listInbox(session: Session): Promise<{ items: InboxItem[]; keepDays: number }> {
  const r = await call<{ items: (Omit<InboxItem, "meta"> & { meta: string })[]; keepDays: number }>("/api/inbox/submissions", { token: session.token });
  const items: InboxItem[] = [];
  for (const it of r.items) {
    let meta: InboxMeta | null = null;
    try {
      meta = JSON.parse(new TextDecoder().decode(await open(await itemKey(session, it.envelope), unb64(it.envelope.metaIv), unb64(it.meta))));
    } catch {
      meta = null; // sent to keys that were replaced
    }
    items.push({ ...it, meta });
  }
  return { items, keepDays: r.keepDays };
}

/** A sent-back form's PDF. */
export async function openInboxItem(session: Session, item: InboxItem) {
  const ct = await call<Bytes>(`/api/inbox/submissions/${encodeURIComponent(item.id)}`, { token: session.token, binary: true, timeout: 300_000 });
  return new Uint8Array(await open(await itemKey(session, item.envelope), unb64(item.envelope.iv), ct));
}

/** Filed (shared with Puriflow Forms' own inbox, so it shows as done there too). */
export const markFiled = (session: Session, id: string, filed = true) =>
  call(`/api/inbox/submissions/${encodeURIComponent(id)}`, { method: "PATCH", token: session.token, body: { filed } });

// --- staying connected on this device -------------------------------------------------------

const DB = "phr-forms";
function sessionDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("session");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function op<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest | void): Promise<T | undefined> {
  const db = await sessionDb();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const t = db.transaction("session", mode);
      const req = fn(t.objectStore("session"));
      t.oncomplete = () => resolve(req ? (req.result as T) : undefined);
      t.onerror = () => reject(t.error);
    });
  } finally {
    db.close();
  }
}
const CHANGED = "phr:forms-session";
export const saveSession = (s: Session) => op("readwrite", (st) => st.put({ kid: s.kid, token: s.token, priv: s.priv }, "current")).then(() => void window.dispatchEvent(new Event(CHANGED)), () => {});
export const loadSession = () => op<Session>("readonly", (st) => st.get("current")).catch(() => undefined);
export const forgetSession = () => op("readwrite", (st) => st.delete("current")).then(() => void window.dispatchEvent(new Event(CHANGED)), () => {});
export const onSessionChange = (fn: () => void) => {
  window.addEventListener(CHANGED, fn);
  return () => window.removeEventListener(CHANGED, fn);
};
