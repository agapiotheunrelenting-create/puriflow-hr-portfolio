import { config } from "./config.js";

/*
 * HR's own address (the owner, 4 November 2026: the Puriflow apps on puriflow.co.za, the DNS at Afrihost).
 *
 * CUSTOM_DOMAIN_URL names it (https://hr.puriflow.co.za). Nobody is sent there, and no link is made with it, until it is
 * known to reach this service: every five minutes the server asks that address for /health and looks for its own answer
 * (X-Puriflow-App: hr). Then a page opened on puriflow-hr.onrender.com goes to the same page on the new one, and
 * candidates' links use it; links already sent keep working on the old address.
 */
export const APP_MARK = "hr";
export const ownAddress = () => (process.env.CUSTOM_DOMAIN_URL ?? "").trim().replace(/\/+$/, "");
let ready = false;
export const addressReady = () => ready;
/** The address links are made with: the own address once it answers, else PUBLIC_URL (or Render's). */
export const publicBase = () => (ready && ownAddress()) || config.publicUrl;

export async function checkAddress(): Promise<boolean> {
  const to = ownAddress();
  if (!to) return (ready = false);
  try {
    const r = await fetch(`${to}/health`, { redirect: "manual", signal: AbortSignal.timeout(10_000) });
    const was = ready;
    ready = r.ok && r.headers.get("x-puriflow-app") === APP_MARK;
    if (ready !== was) console.log(`[address] ${to} ${ready ? "reaches this service: pages opened elsewhere go there" : "does not reach this service yet"}`);
  } catch (e) {
    if (ready) console.warn(`[address] ${to} stopped answering (${(e as Error).message}): pages stay where they are opened`);
    ready = false;
  }
  return ready;
}

export function startAddressCheck() {
  if (!ownAddress()) return;
  console.log(`[address] own address: ${ownAddress()} (checked every five minutes)`);
  setTimeout(() => void checkAddress(), 15_000).unref();
  setInterval(() => void checkAddress(), 5 * 60_000).unref();
}
