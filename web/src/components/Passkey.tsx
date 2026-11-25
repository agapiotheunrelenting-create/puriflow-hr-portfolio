// Passkeys instead of the authorisation code (the owner, 7 Nov 2026: "add passkey so I don't have to always type the
// authorization code"): the browser asks the person's fingerprint, face or device PIN; the server's proof stands in for
// the code for one action (server/src/passkeys.ts). The code is always there as the backup.
import { browserSupportsWebAuthn, startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { api } from "../api";

export type Auth = { code?: string; proof?: string };
type AuthOptions = Parameters<typeof startAuthentication>[0]["optionsJSON"];
type RegOptions = Parameters<typeof startRegistration>[0]["optionsJSON"];

export const passkeysWork = () => typeof window !== "undefined" && window.isSecureContext && browserSupportsWebAuthn();

/** This login's passkey challenge on this address, or null when it has none here (or the browser can't use one). */
export async function passkeyOptions(): Promise<AuthOptions | null> {
  if (!passkeysWork()) return null;
  try {
    const r = await api.post<AuthOptions | { none: true }>("/api/passkeys/authorise/options", {});
    return "none" in r ? null : r;
  } catch {
    return null;
  }
}

/** Asks for the passkey and returns the proof that stands in for the authorisation code once. */
export async function passkeyProof(options: AuthOptions): Promise<string> {
  const response = await startAuthentication({ optionsJSON: options });
  const r = await api.post<{ proof: string }>("/api/passkeys/authorise/verify", { response });
  return r.proof;
}

/** Adds a passkey for this login on this device: the authorisation code (or a passkey already here) first. */
export async function addPasskey(auth: Auth): Promise<void> {
  const options = await api.post<RegOptions>("/api/passkeys/register/options", auth);
  const response = await startRegistration({ optionsJSON: options });
  await api.post("/api/passkeys/register/verify", { response, name: deviceName() });
}

/** The person closed the browser's passkey window, or it timed out: no message, the code box is there. */
export const passkeyCancelled = (e: unknown) => {
  const err = e as { name?: string; code?: string; cause?: { name?: string } };
  return err?.name === "NotAllowedError" || err?.name === "AbortError" || err?.cause?.name === "NotAllowedError" || err?.code === "ERROR_CEREMONY_ABORTED";
};

/** A name for the passkey, from the device it was made on ("Windows · Chrome"). */
export function deviceName(): string {
  const ua = navigator.userAgent;
  const os = /iPhone|iPad|iPod/.test(ua)
    ? /iPad/.test(ua) ? "iPad" : "iPhone"
    : /Android/.test(ua)
      ? "Android"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac OS X|Macintosh/.test(ua)
          ? "Mac"
          : /Linux/.test(ua)
            ? "Linux"
            : "This device";
  const browser = /Edg\//.test(ua) ? "Edge" : /OPR\//.test(ua) ? "Opera" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "";
  return browser ? `${os} · ${browser}` : os;
}
