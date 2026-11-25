import type { Request } from "express";
import { q } from "./db.js";

export type ActorType = "learner" | "manager_via_hr" | "system" | "ai_suggested" | "owner";

/** Append to the audit log; never fails the request that caused it. */
export async function audit(req: Request | null, actorType: ActorType, actor: string | null, action: string, target?: string | null, details?: Record<string, unknown>) {
  try {
    await q("insert into audit_log (actor_type, actor, action, target, details, ip) values ($1,$2,$3,$4,$5,$6)", [
      actorType,
      actor,
      action,
      target ?? null,
      details ? JSON.stringify(details) : null,
      req?.ip ?? null,
    ]);
  } catch (e) {
    console.error("audit failed", (e as Error).message);
  }
}
