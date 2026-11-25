import { SA_TZ } from "@shared/sa-time";
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    /** Refused only because protected details are locked (the unlock dialog has been opened). */
    public locked = false,
    /** The rest of the server's reply, e.g. { scored: true } (25 Oct 2026). */
    public data: Record<string, unknown> | null = null,
  ) {
    super(message);
  }
}

/* Only registered devices: this device was taken off Settings → Devices (or never on it) and the lock is on, so the
   server's "Sorry, you don't have access." replaces the app (a reload, once a minute at most). */
function deviceRefused() {
  try {
    const at = Number(sessionStorage.getItem("phr-device-refused") || 0);
    if (Date.now() - at < 60_000) return;
    sessionStorage.setItem("phr-device-refused", String(Date.now()));
  } catch {
    /* no storage: reload anyway */
  }
  window.location.reload();
}

async function request<T>(method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: "same-origin",
      headers: { ...(body !== undefined && !(body instanceof FormData) ? { "content-type": "application/json" } : {}), ...headers },
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your internet connection.");
  }
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    if (res.status === 403 && (data as { code?: string } | null)?.code === "device_not_registered") deviceRefused();
    const msg = (data as { error?: string } | null)?.error ?? (res.status === 502 || res.status === 503 ? "The server is starting up. Try again in a moment." : `Request failed (${res.status})`);
    if (res.status === 401 && !url.startsWith("/api/test") && !url.startsWith("/api/auth")) window.dispatchEvent(new Event("phr:unauthorised"));
    // protected details are locked: ask for the password (components/Protected.tsx) rather than just failing
    if (res.status === 403 && (data as { locked?: boolean } | null)?.locked) {
      window.dispatchEvent(new Event("phr:unlock"));
      throw new ApiError(res.status, "Protected details are locked. Enter your password to see them, then try again.", true);
    }
    throw new ApiError(res.status, msg, false, data && typeof data === "object" ? (data as Record<string, unknown>) : null);
  }
  return data as T;
}

/**
 * Download a file the server makes (a PDF of a contract or letter) without leaving the page: a refusal shows as a
 * message (or the unlock box for protected details) instead of opening the server's error as a page.
 */
export async function downloadFile(url: string, fallbackName = "document.pdf") {
  const { blob, name } = await fetchFile(url, fallbackName);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000);
}

/** A file the server makes, with the same handling of refusals and locked protected details. */
export async function fetchFile(url: string, fallbackName = "document.pdf") {
  let res: Response;
  try {
    res = await fetch(url, { credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "Can't reach the server. Check your internet connection.");
  }
  if (!res.ok) {
    const data = (await res.json().catch(() => null)) as { error?: string; locked?: boolean } | null;
    if (res.status === 403 && data?.locked) {
      window.dispatchEvent(new Event("phr:unlock"));
      throw new ApiError(403, "Protected details are locked. Enter your password, then download again.", true);
    }
    throw new ApiError(res.status, data?.error ?? `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallbackName;
  return { blob, name };
}

export const api = {
  get: <T>(url: string, headers?: Record<string, string>) => request<T>("GET", url, undefined, headers),
  post: <T>(url: string, body?: unknown, headers?: Record<string, string>) => request<T>("POST", url, body ?? {}, headers),
  put: <T>(url: string, body?: unknown, headers?: Record<string, string>) => request<T>("PUT", url, body ?? {}, headers),
  patch: <T>(url: string, body?: unknown) => request<T>("PATCH", url, body ?? {}),
  del: <T>(url: string) => request<T>("DELETE", url),
};

// dates and times in South African time, whatever the device's clock is set to (shared/sa-time.ts)
export const fmtDate = (s?: string | null) =>
  s ? new Date(s).toLocaleDateString("en-ZA", { timeZone: SA_TZ, day: "numeric", month: "short", year: "numeric" }) : "—";
export const fmtDateTime = (s?: string | null) =>
  s ? new Date(s).toLocaleString("en-ZA", { timeZone: SA_TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—";
export const fmtRand = (n?: number | null) =>
  n == null || isNaN(n) ? "—" : "R " + n.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const pct = (n?: number | null) => (n == null ? "—" : `${Math.round(n * 10) / 10}%`);
export const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
