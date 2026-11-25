// Field- and file-level encryption (AES-256-GCM). The key comes from DATA_KEY and
// never leaves this service, so the database alone does not reveal ID numbers,
// pay figures or uploaded documents.
import crypto from "node:crypto";
import { config } from "./config.js";

const key = crypto.createHash("sha256").update(config.dataKey).digest();
const VERSION = 1;

export function encryptBuffer(plain: Buffer): Buffer {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([c.update(plain), c.final()]);
  return Buffer.concat([Buffer.from([VERSION]), iv, c.getAuthTag(), enc]);
}

export function decryptBuffer(blob: Buffer): Buffer {
  if (blob[0] !== VERSION) throw new Error("Unknown encryption version");
  const iv = blob.subarray(1, 13);
  const tag = blob.subarray(13, 29);
  const d = crypto.createDecipheriv("aes-256-gcm", key, iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(blob.subarray(29)), d.final()]);
}

/** Encrypt a JSON-able value to a compact string for a text column. */
export function seal(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  return encryptBuffer(Buffer.from(JSON.stringify(value), "utf8")).toString("base64");
}

export function unseal<T = unknown>(s: string | null | undefined): T | null {
  if (!s) return null;
  try {
    return JSON.parse(decryptBuffer(Buffer.from(s, "base64")).toString("utf8")) as T;
  } catch {
    return null;
  }
}

export function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function sha256(s: string) {
  return crypto.createHash("sha256").update(s).digest("hex");
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** Human-friendly access code, e.g. "K7QM-3XPA". */
export function accessCode() {
  const b = crypto.randomBytes(8);
  let s = "";
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[b[i] % CODE_ALPHABET.length];
  return s.slice(0, 4) + "-" + s.slice(4);
}

export function normaliseCode(s: string) {
  const c = s.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length === 8 ? c.slice(0, 4) + "-" + c.slice(4) : c;
}
