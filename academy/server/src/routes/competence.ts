// Competence (owner, 18 Oct 2026): HR sends each learner's latest marked knowledge-check result over the signed link,
// and the learner sees it on Home. A check HR voids is replaced by the one before it, or by nothing.
import { Router } from "express";
import { z } from "zod";
import { normaliseAcademyNumber } from "../../../../shared/academy.js";
import { parse } from "../../../../server/src/http.js";
import { q } from "../db.js";

export const competenceLink = Router();

competenceLink.put("/competence", async (req, res) => {
  const b = parse(
    z.object({ learners: z.array(z.object({ number: z.string().max(20), pct: z.number().int().min(0).max(100).nullable(), at: z.string().datetime({ offset: true }).nullable() })).max(5000) }),
    req.body,
  );
  let updated = 0;
  for (const l of b.learners) {
    const number = normaliseAcademyNumber(l.number);
    if (!number) continue;
    const r = await q(
      "update learners set competence_pct = $2, competence_at = $3 where academy_number = $1 and (competence_pct is distinct from $2 or competence_at is distinct from $3)",
      [number, l.pct, l.pct === null ? null : l.at],
    );
    updated += r.rowCount ?? 0;
  }
  res.json({ updated });
});
