// Email to candidates from the careers mailbox (the owner, 15 Oct 2026: mail.puriflow.co.za, SMTP over SSL on 465).
// Off until SMTP_HOST, SMTP_USER and SMTP_PASSWORD are set in Render. Nothing goes out on its own: HR sees the
// message and presses Send. The password is only ever read from the environment, never logged or returned.
import dns from "node:dns/promises";
import net from "node:net";
import tls from "node:tls";
import { createTransport, type Transporter } from "nodemailer";

const env = process.env;
const val = (k: string) => (env[k] ?? "").trim();

export function emailSettings() {
  const port = Number(val("SMTP_PORT")) || 465;
  const user = val("SMTP_USER");
  return {
    host: val("SMTP_HOST"),
    port,
    user,
    pass: env.SMTP_PASSWORD ?? "",
    from: val("SMTP_FROM") || user,
    fromName: val("SMTP_FROM_NAME") || "Puriflow Careers",
    secure: val("SMTP_SECURE") ? val("SMTP_SECURE").toLowerCase() === "true" : port === 465,
  };
}

/** The settings still missing, by name only. */
export function missingEmailSettings() {
  const s = emailSettings();
  return [!s.host && "SMTP_HOST", !s.user && "SMTP_USER", !s.pass && "SMTP_PASSWORD"].filter(Boolean) as string[];
}

export const emailEnabled = () => missingEmailSettings().length === 0;

let transport: Transporter | null = null;
let transportKey = "";
/** Only the tests set this: their throwaway mail server's own certificate, trusted like a real one. */
let testCa: string | undefined;
export function trustTestCertificate(pem: string | null) {
  testCa = pem ?? undefined;
  transport = null;
}
function mailer() {
  const s = emailSettings();
  const key = `${s.host}|${s.port}|${s.secure}|${s.user}|${s.pass.length}|${testCa ? "test" : ""}`;
  if (!transport || key !== transportKey) {
    transport = createTransport({
      host: s.host,
      port: s.port,
      // 465 is SSL from the start; 587 upgrades with STARTTLS (SMTP_SECURE=true forces SSL on another port)
      secure: s.secure,
      requireTLS: !s.secure,
      ...(testCa ? { tls: { ca: testCa } } : {}),
      auth: { user: s.user, pass: s.pass },
      connectionTimeout: 15_000,
      greetingTimeout: 10_000,
      socketTimeout: 30_000,
    });
    transportKey = key;
  }
  return transport;
}

/** A plain reason for HR when sending fails; never the server's raw reply (it can echo the account). */
export function emailProblem(e: unknown): string {
  const err = e as { code?: string; responseCode?: number; message?: string };
  if (err.code === "EAUTH" || err.responseCode === 535) return "The careers mailbox refused the user name or password. Check SMTP_USER and SMTP_PASSWORD in Render.";
  if (err.code === "ECONNECTION" || err.code === "ETIMEDOUT" || err.code === "ESOCKET" || err.code === "EDNS")
    return "Couldn't reach the mail server. Check SMTP_HOST and SMTP_PORT in Render, or try again in a minute.";
  if (err.code === "EENVELOPE" || (err.responseCode && err.responseCode >= 550 && err.responseCode < 560)) return "The mail server refused the address. Check the candidate's email address.";
  return "The email couldn't be sent. Try again, or send it from your own email.";
}

export const plainAddress = (v: string) => v.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/i.test(v);

/** Send one plain-text email. Throws with a plain reason when it can't. */
export async function sendEmail(o: { to: string; subject: string; text: string; attachments?: { filename: string; content: Buffer; contentType?: string }[] }) {
  if (!emailEnabled()) throw new Error(`Email isn't set up yet: add ${missingEmailSettings().join(", ")} in Render.`);
  const to = o.to.trim();
  if (!plainAddress(to)) throw new Error("That email address doesn't look right.");
  const s = emailSettings();
  try {
    const info = await mailer().sendMail({
      from: { name: s.fromName, address: s.from },
      to,
      subject: o.subject.replace(/[\r\n]+/g, " ").slice(0, 300),
      text: o.text,
      ...(o.attachments?.length ? { attachments: o.attachments } : {}),
    });
    return { messageId: String(info.messageId ?? "") };
  } catch (e) {
    console.error("[email] send failed:", (e as { code?: string }).code ?? "error");
    throw new Error(emailProblem(e));
  }
}

// ------------------------------------------------------------------ the test email (Settings → Email)
// The owner, 17 Oct 2026: a test that says what worked and what didn't: the settings, the sender, the mail server,
// the port, the encryption, the sign-in, and whether the server took the email. Each step that fails says why in
// plain words, never the server's own reply (it can echo the account). The log line names the steps and error codes
// only: no user name, password or reply text.

export type EmailCheckId = "settings" | "sender" | "recipient" | "server" | "port" | "encryption" | "signin" | "accepted";
export type EmailCheck = { id: EmailCheckId; label: string; state: "ok" | "failed" | "skipped"; detail: string };
export type EmailTestResult = { ok: boolean; to: string; checks: EmailCheck[]; problem: string | null };

const STEP_MS = 10_000;

/** What security the connection uses, in the words the mail host's own settings page uses. */
export const securityLabel = (secure: boolean) => (secure ? "SSL/TLS" : "STARTTLS");

function tcpOpen(host: string, port: number) {
  return new Promise<void>((resolve, reject) => {
    const sock = net.connect({ host, port });
    const fail = (e: Error) => {
      sock.destroy();
      reject(e);
    };
    sock.setTimeout(STEP_MS, () => fail(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    sock.once("connect", () => {
      sock.destroy();
      resolve();
    });
    sock.once("error", fail);
  });
}

function tlsOpen(host: string, port: number) {
  return new Promise<string>((resolve, reject) => {
    const sock = tls.connect({ host, port, servername: net.isIP(host) ? undefined : host, ...(testCa ? { ca: testCa } : {}) });
    const fail = (e: Error) => {
      sock.destroy();
      reject(e);
    };
    sock.setTimeout(STEP_MS, () => fail(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    sock.once("secureConnect", () => {
      const version = sock.getProtocol() ?? "";
      sock.destroy();
      resolve(version);
    });
    sock.once("error", fail);
  });
}

type SmtpErr = { code?: string; responseCode?: number; command?: string; message?: string; reason?: string };
const isTlsError = (e: SmtpErr) =>
  e.code === "ETLS" ||
  /^(ERR_SSL_|ERR_TLS_|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)|HOSTNAME_MISMATCH)/.test(e.code ?? "") ||
  /wrong version number|ssl3_get_record|tls_validate_record_header|packet length too long|certificate|starttls/i.test(e.message ?? "");

/** Which step an SMTP error belongs to, and what to do about it. Never echoes the server's words. */
export function emailTestProblem(e: unknown, s: { host: string; port: number; secure: boolean; from: string }, to: string): { step: EmailCheckId; detail: string } {
  const err = (e ?? {}) as SmtpErr;
  const code = err.code ?? "";
  if (code === "ENOTFOUND" || code === "EAI_AGAIN" || code === "EDNS") return { step: "server", detail: `No mail server called ${s.host} was found. Check SMTP_HOST in Render.` };
  if (code === "ECONNREFUSED") return { step: "port", detail: `${s.host} turned away port ${s.port}. Check SMTP_PORT in Render: 465 for SSL/TLS, 587 for STARTTLS.` };
  if (code === "ETIMEDOUT" || code === "ECONNRESET" || code === "EHOSTUNREACH" || code === "ENETUNREACH")
    return { step: "port", detail: `No answer from ${s.host} on port ${s.port}. Check SMTP_PORT in Render, or try again in a minute.` };
  if (err.command === "STARTTLS")
    return { step: "encryption", detail: `The mail server doesn't offer STARTTLS on port ${s.port}. Use port 465 with SMTP_SECURE true, or ask the mail host which port to use.` };
  if (isTlsError(err)) {
    if (/wrong version number|ssl3_get_record|tls_validate_record_header|packet length too long/i.test(err.message ?? "") || code === "ERR_SSL_WRONG_VERSION_NUMBER")
      return {
        step: "encryption",
        detail: s.secure
          ? `Port ${s.port} doesn't start with SSL/TLS. Use port 465, or set SMTP_SECURE to false for STARTTLS on port 587.`
          : `The server and the app didn't agree on encryption on port ${s.port}. For SSL/TLS use port 465 with SMTP_SECURE true.`,
      };
    if (/^(CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_(GET|VERIFY)|ERR_TLS_CERT|HOSTNAME_MISMATCH)/.test(code) || /certificate/i.test(err.message ?? ""))
      return { step: "encryption", detail: `The mail server's security certificate isn't valid for ${s.host}. Ask the mail host for the right server name.` };
    return { step: "encryption", detail: `The secure connection to ${s.host} didn't work. Check SMTP_PORT and SMTP_SECURE in Render.` };
  }
  if (code === "EAUTH" || code === "ENOAUTH" || err.responseCode === 535 || err.responseCode === 534 || err.command === "AUTH PLAIN" || err.command === "AUTH LOGIN")
    return { step: "signin", detail: "The mailbox refused the user name or password. Check SMTP_USER and SMTP_PASSWORD in Render." };
  if (err.command === "MAIL FROM") return { step: "sender", detail: `The mail server won't send as ${s.from}. Set SMTP_FROM to the mailbox's own address.` };
  if (err.command === "RCPT TO" || code === "EENVELOPE") return { step: "recipient", detail: `The mail server refused ${to}. Check the address.` };
  if (code === "ECONNECTION" || code === "ESOCKET") return { step: "port", detail: `The connection to ${s.host} on port ${s.port} dropped. Check SMTP_PORT in Render, or try again in a minute.` };
  return { step: "accepted", detail: "The mail server didn't take the email. Try again, or ask the mail host." };
}

/** Run every step in order; stop at the first that fails and mark the rest as not checked. */
export async function testEmail(to: string): Promise<EmailTestResult> {
  const s = emailSettings();
  const missing = missingEmailSettings();
  const security = securityLabel(s.secure);
  const checks: EmailCheck[] = [
    { id: "settings", label: "Settings in Render", state: "skipped", detail: "" },
    { id: "sender", label: "Sender address", state: "skipped", detail: "" },
    { id: "recipient", label: "Recipient address", state: "skipped", detail: "" },
    { id: "server", label: "Mail server", state: "skipped", detail: "" },
    { id: "port", label: `Connection on port ${s.port}`, state: "skipped", detail: "" },
    { id: "encryption", label: `Encryption (${security})`, state: "skipped", detail: "" },
    { id: "signin", label: "Mailbox sign-in", state: "skipped", detail: "" },
    { id: "accepted", label: "Email accepted", state: "skipped", detail: "" },
  ];
  const at = (id: EmailCheckId) => checks.find((c) => c.id === id)!;
  const pass = (id: EmailCheckId, detail: string) => Object.assign(at(id), { state: "ok", detail });
  let problem: string | null = null;
  let errInfo: SmtpErr = {};
  const fail = (id: EmailCheckId, detail: string) => {
    Object.assign(at(id), { state: "failed", detail });
    problem = detail;
  };
  const target = to.trim();

  run: {
    if (missing.length) {
      fail("settings", `Add ${missing.join(", ")} in Render, then redeploy.`);
      break run;
    }
    if (!Number.isInteger(s.port) || s.port < 1 || s.port > 65535) {
      fail("settings", "SMTP_PORT must be a port number such as 465 or 587.");
      break run;
    }
    pass("settings", `${s.host}, port ${s.port}, ${security}.`);
    if (!plainAddress(s.from)) {
      fail("sender", val("SMTP_FROM") ? "SMTP_FROM isn't an email address." : "SMTP_USER isn't an email address, so set SMTP_FROM to the careers email address.");
      break run;
    }
    pass("sender", s.from);
    if (!plainAddress(target)) {
      fail("recipient", "That email address doesn't look right.");
      break run;
    }
    pass("recipient", target);
    try {
      if (!net.isIP(s.host)) await dns.lookup(s.host);
      pass("server", `${s.host} found.`);
    } catch (e) {
      errInfo = e as SmtpErr;
      fail("server", emailTestProblem({ code: "ENOTFOUND" }, s, target).detail);
      break run;
    }
    try {
      await tcpOpen(s.host, s.port);
      pass("port", `${s.host} answers on port ${s.port}.`);
    } catch (e) {
      errInfo = e as SmtpErr;
      const p = emailTestProblem(e, s, target);
      fail("port", p.detail);
      break run;
    }
    if (s.secure) {
      try {
        const version = await tlsOpen(s.host, s.port);
        pass("encryption", `Secure from the start${version ? ` (${version})` : ""}.`);
      } catch (e) {
        errInfo = e as SmtpErr;
        const p = emailTestProblem(e, s, target);
        fail(p.step === "port" ? "port" : "encryption", p.detail);
        break run;
      }
    }
    try {
      await mailer().verify();
      if (!s.secure) pass("encryption", "Upgraded with STARTTLS.");
      pass("signin", "The mailbox accepted the sign-in.");
    } catch (e) {
      errInfo = e as SmtpErr;
      const p = emailTestProblem(e, s, target);
      fail(p.step, p.detail);
      break run;
    }
    try {
      const info = await mailer().sendMail({
        from: { name: s.fromName, address: s.from },
        to: target,
        subject: "Puriflow HR: test email",
        text: "This is a test from Puriflow HR (Settings → Email). If you can read it, emails to candidates will work.\n\nNo need to reply.",
      });
      const rejected = (info.rejected ?? []).map(String);
      if (rejected.length) {
        fail("recipient", `The mail server refused ${target}. Check the address.`);
        break run;
      }
      pass("accepted", "The mail server accepted it for delivery.");
    } catch (e) {
      errInfo = e as SmtpErr;
      const p = emailTestProblem(e, s, target);
      // a step that passed earlier (the recipient's format) can still be refused by the server
      fail(p.step, p.detail);
      break run;
    }
  }

  const ok = checks.every((c) => c.state === "ok");
  // diagnostics for Render's log: the steps and the error codes, nothing that identifies the account
  console.log(
    "[email test]",
    JSON.stringify({
      ok,
      host: s.host || null,
      port: s.port,
      security,
      steps: checks.map((c) => `${c.id}:${c.state}`).join(" "),
      code: errInfo.code ?? null,
      responseCode: errInfo.responseCode ?? null,
      command: errInfo.command ?? null,
    }),
  );
  return { ok, to: target, checks, problem };
}

/** For Render's log at start-up: whether email is on, and the server it uses (no user name or password). */
export function emailStartupNote() {
  const s = emailSettings();
  const missing = missingEmailSettings();
  return missing.length ? `[email] off: ${missing.join(", ")} not set` : `[email] on: ${s.host}, port ${s.port}, ${securityLabel(s.secure)}, from ${s.from}`;
}
