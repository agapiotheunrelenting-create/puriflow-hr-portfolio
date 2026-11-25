import type { Request } from "express";
import { q } from "./db.js";

export async function audit(
  req: Request | null,
  action: string,
  entity?: string,
  entityId?: string | number | null,
  detail?: Record<string, unknown>,
  actor?: string,
) {
  try {
    await q(
      "insert into audit_log (user_id, actor, action, entity, entity_id, detail, ip) values ($1,$2,$3,$4,$5,$6,$7)",
      [
        req?.user?.id ?? null,
        actor ?? (req?.user ? null : "system"),
        action,
        entity ?? null,
        entityId == null ? null : String(entityId),
        detail ? JSON.stringify(detail) : null,
        req?.ip ?? null,
      ],
    );
  } catch (e) {
    console.error("audit failed", e);
  }
}
