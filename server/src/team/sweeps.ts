// Things the file does by itself once their day comes (the owner, 23 Nov 2026: "Notice → Has left on last day …
// Academy invite on start date": both automatic). Each is recorded in the history and the audit log as done by the
// app, and can be undone by hand ("back at work").
import { q, tx } from "../db.js";
import { seal } from "../crypto.js";
import { endContracts, todaySA } from "./contracts.js";
import { syncAcademyLearner } from "../academy/routes.js";

/**
 * Serving notice past their last day: Has left. Their contracts end and Academy access goes, as when HR records it.
 * Returns who.
 */
export async function leaveAfterNotice(now = new Date()): Promise<number[]> {
  const today = todaySA(now);
  const { rows } = await q<{ id: number; end_date: string; end_reason: string | null }>(
    "select id, end_date::text, end_reason from employees where status = 'notice' and end_date is not null and end_date < $1::date and not is_demo",
    [today],
  );
  const done: number[] = [];
  for (const r of rows) {
    const moved = await tx(async (cl) => {
      const cur = (await cl.query<{ status: string }>("select status from employees where id = $1 for update", [r.id])).rows[0];
      if (cur?.status !== "notice") return false;
      await cl.query("update employees set status = 'left', updated_at = now() where id = $1", [r.id]);
      await cl.query(
        "insert into record_changes (entity, entity_id, field, old_enc, new_enc, sensitive, by_user, source) values ('employee', $1, 'status', $2, $3, false, null, 'system:notice-ended')",
        [r.id, seal("notice"), seal("left")],
      );
      await endContracts(cl, r.id, { by: null, note: `Left on ${r.end_date}, at the end of their notice${r.end_reason ? `: ${r.end_reason}` : ""}` });
      await cl.query("insert into audit_log (actor, action, entity, entity_id, detail) values ('system', 'employee.left', 'employee', $1, $2)", [
        String(r.id),
        JSON.stringify({ endDate: r.end_date, reason: r.end_reason, automatic: "the last day of notice passed" }),
      ]);
      return true;
    });
    if (moved) {
      done.push(r.id);
      await syncAcademyLearner(r.id).catch((e) => console.warn("Academy access not updated", (e as Error).message));
    }
  }
  if (done.length) console.log(`Notice ended: ${done.length} recorded as having left`);
  return done;
}
