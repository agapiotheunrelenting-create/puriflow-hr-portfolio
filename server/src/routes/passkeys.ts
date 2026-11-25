// Passkeys (server/src/passkeys.ts): add one (with the authorisation code once), list and remove your own, and use one
// in place of the code. For the logins that are asked the code: those who manage logins.
import { Router } from "express";
import { z } from "zod";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { requireCap } from "../auth.js";
import { audit } from "../audit.js";
import { one, q } from "../db.js";
import { HttpError, idParam, parse } from "../http.js";
import { authoriseAction, giveProof, keepChallenge, passkeySite, takeChallenge } from "../passkeys.js";

export const passkeysRouter = Router();
passkeysRouter.use(requireCap("users.manage"));

type Row = { id: number; credential_id: string; public_key: Buffer; counter: string; transports: string[]; rp_id: string; name: string };

/** Your passkeys; `here` marks those made on this address (a passkey works only where it was made). */
passkeysRouter.get("/", async (req, res) => {
  const { rpID } = passkeySite(req);
  const { rows } = await q<{ id: number; name: string; rp_id: string; created_at: string; last_used_at: string | null }>(
    "select id, name, rp_id, created_at, last_used_at from passkeys where user_id = $1 order by created_at",
    [req.user!.id],
  );
  res.json({ passkeys: rows.map((r) => ({ id: r.id, name: r.name, created_at: r.created_at, last_used_at: r.last_used_at, here: r.rp_id === rpID })) });
});

/* ── Adding a passkey: the authorisation code (or a passkey already here) once, then the device's own check ── */
passkeysRouter.post("/register/options", async (req, res) => {
  const b = parse(z.object({ code: z.string().max(40).optional(), proof: z.string().max(100).optional() }), req.body ?? {});
  await authoriseAction(req, b.code, b.proof);
  const { rpID } = passkeySite(req);
  const { rows: mine } = await q<{ credential_id: string; transports: string[] }>("select credential_id, transports from passkeys where user_id = $1 and rp_id = $2", [
    req.user!.id,
    rpID,
  ]);
  const options = await generateRegistrationOptions({
    rpName: "Puriflow HR",
    rpID,
    userName: req.user!.email,
    userDisplayName: req.user!.name,
    userID: new TextEncoder().encode(`puriflow-hr-user-${req.user!.id}`),
    attestationType: "none",
    excludeCredentials: mine.map((m) => ({ id: m.credential_id, transports: m.transports })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  keepChallenge(req.user!.id, "register", options.challenge);
  res.json(options);
});

passkeysRouter.post("/register/verify", async (req, res) => {
  const b = parse(z.object({ response: z.record(z.string(), z.unknown()), name: z.string().trim().max(60).optional() }), req.body ?? {});
  const expectedChallenge = takeChallenge(req.user!.id, "register");
  const { rpID, origin } = passkeySite(req);
  let v;
  try {
    v = await verifyRegistrationResponse({
      response: b.response as unknown as RegistrationResponseJSON,
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
  } catch (e) {
    throw new HttpError(400, `The passkey wasn't added: ${(e as Error).message}`);
  }
  if (!v.verified) throw new HttpError(400, "The passkey wasn't added. Try again.");
  const c = v.registrationInfo.credential;
  const r = await one<{ id: number }>(
    "insert into passkeys (user_id, credential_id, public_key, counter, transports, rp_id, name) values ($1,$2,$3,$4,$5,$6,$7) on conflict (credential_id) do nothing returning id",
    [req.user!.id, c.id, Buffer.from(c.publicKey), c.counter, c.transports ?? [], rpID, b.name || "Passkey"],
  );
  if (!r) throw new HttpError(409, "That passkey is already added.");
  await audit(req, "passkey.added", "user", req.user!.id, { passkey: r.id, name: b.name || "Passkey", site: rpID });
  res.json({ id: r.id });
});

passkeysRouter.delete("/:id", async (req, res) => {
  const id = idParam(req);
  const r = await one<{ name: string }>("delete from passkeys where id = $1 and user_id = $2 returning name", [id, req.user!.id]);
  if (!r) throw new HttpError(404, "Passkey not found");
  await audit(req, "passkey.removed", "user", req.user!.id, { passkey: id, name: r.name });
  res.json({ ok: true });
});

/* ── Using a passkey in place of the authorisation code ── */
passkeysRouter.post("/authorise/options", async (req, res) => {
  const { rpID } = passkeySite(req);
  const { rows: mine } = await q<{ credential_id: string; transports: string[] }>("select credential_id, transports from passkeys where user_id = $1 and rp_id = $2", [
    req.user!.id,
    rpID,
  ]);
  if (!mine.length) return res.json({ none: true });
  const options = await generateAuthenticationOptions({
    rpID,
    allowCredentials: mine.map((m) => ({ id: m.credential_id, transports: m.transports })),
    userVerification: "required",
  });
  keepChallenge(req.user!.id, "authorise", options.challenge);
  res.json(options);
});

passkeysRouter.post("/authorise/verify", async (req, res) => {
  const b = parse(z.object({ response: z.record(z.string(), z.unknown()) }), req.body ?? {});
  const response = b.response as unknown as AuthenticationResponseJSON;
  const expectedChallenge = takeChallenge(req.user!.id, "authorise");
  const { rpID, origin } = passkeySite(req);
  const row = await one<Row>("select * from passkeys where user_id = $1 and rp_id = $2 and credential_id = $3", [req.user!.id, rpID, String(response.id ?? "")]);
  if (!row) throw new HttpError(403, "That passkey isn't one of yours here. Use the authorisation code.", { needsCode: true });
  let v;
  try {
    v = await verifyAuthenticationResponse({
      response,
      expectedChallenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      credential: { id: row.credential_id, publicKey: new Uint8Array(row.public_key), counter: Number(row.counter), transports: row.transports },
      requireUserVerification: true,
    });
  } catch (e) {
    throw new HttpError(403, `The passkey check didn't pass: ${(e as Error).message}`, { needsCode: true });
  }
  if (!v.verified) throw new HttpError(403, "The passkey check didn't pass. Use the authorisation code.", { needsCode: true });
  await q("update passkeys set counter = $2, last_used_at = now() where id = $1", [row.id, v.authenticationInfo.newCounter]);
  res.json({ proof: giveProof(req.user!.id) });
});
