// Ready to send (the owner, 22 Nov 2026: "save that document … keep it on reserve, then … fill in the other ones and
// send them all together"): a letter saved on Letters waits in the person's send (the same saved send Send for signing
// carries on from), and is ticked there when it opens, with whatever else is chosen. Sent, they're cleared.
import { ApiError, api } from "../api";

export type Reserved = { key: string; title: string };
type Stored = { data: Record<string, unknown> | null; revision: number } | null;

/** The saved send of an employee ("employee:12") or candidate ("candidate:4"). */
const url = (who: string) => `/api/docs/drafts/signing-send/${encodeURIComponent(who)}`;
const NO_SEND = { v: 1, picked: null, ask: null, boxes: {}, layouts: {} };

export const reservedIn = (d: Record<string, unknown> | null | undefined): Reserved[] =>
  Array.isArray(d?.reserved) ? (d!.reserved as unknown[]).filter((r): r is Reserved => !!r && typeof (r as Reserved).key === "string" && typeof (r as Reserved).title === "string") : [];

export async function readReserve(who: string): Promise<Reserved[]> {
  const r = await api.get<{ draft: Stored }>(url(who));
  return reservedIn(r.draft?.data);
}

/** Change the list (inside the saved send, keeping what else it holds); tried again once if it moved meanwhile. */
async function change(who: string, f: (list: Reserved[]) => Reserved[]): Promise<Reserved[]> {
  for (let attempt = 0; ; attempt++) {
    const cur = (await api.get<{ draft: Stored }>(url(who))).draft;
    const data = { ...NO_SEND, ...(cur?.data ?? {}) };
    const next = f(reservedIn(data));
    try {
      await api.put(url(who), { data: { ...data, reserved: next }, baseRevision: cur ? cur.revision : null });
      return next;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409) || attempt > 0) throw e;
    }
  }
}

/** Kept ready to send. A newer version of the same letter takes the earlier one's place. */
export const reserve = (who: string, item: Reserved) =>
  change(who, (list) => [...list.filter((r) => r.key !== item.key && !(r.key.split(":")[0] === item.key.split(":")[0] && r.title === item.title)), item]);

export const unreserve = (who: string, key: string) => change(who, (list) => list.filter((r) => r.key !== key));
