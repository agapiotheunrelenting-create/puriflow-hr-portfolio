// Candidate email from the careers mailbox: off until set up, plain reasons when it fails. Run: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { emailProblem, missingEmailSettings, sendEmail } from "../src/email.js";

test("email stays off, and names what is missing, until the mailbox is set up", async () => {
  for (const k of ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD"]) delete process.env[k];
  assert.deepEqual(missingEmailSettings(), ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD"]);
  await assert.rejects(sendEmail({ to: "a@b.co.za", subject: "x", text: "y" }), /Email isn't set up yet: add SMTP_HOST, SMTP_USER, SMTP_PASSWORD in Render/);
});

test("a failure gives HR a plain reason, never the server's reply", () => {
  assert.match(emailProblem({ code: "EAUTH", message: "535 5.7.8 auth failed for careers@x" }), /refused the user name or password/);
  assert.match(emailProblem({ code: "ETIMEDOUT" }), /Couldn't reach the mail server/);
  assert.match(emailProblem({ responseCode: 550 }), /refused the address/);
  assert.doesNotMatch(emailProblem({ code: "EAUTH", message: "careers@x" }), /careers@/);
});

test("a bad address is refused before anything is sent", async () => {
  process.env.SMTP_HOST = "mail.example.invalid";
  process.env.SMTP_USER = "careers@example.invalid";
  process.env.SMTP_PASSWORD = "not-a-real-password";
  try {
    await assert.rejects(sendEmail({ to: "not an email", subject: "x", text: "y" }), /doesn't look right/);
  } finally {
    for (const k of ["SMTP_HOST", "SMTP_USER", "SMTP_PASSWORD"]) delete process.env[k];
  }
});

// ---------------------------------------------------------------- the test email in Settings (17 Oct 2026)

import { after, before, describe } from "node:test";
import { closedPort, fakeSmtp, testCertificate } from "./fake-smtp.js";
import { emailStartupNote, testEmail, trustTestCertificate, type EmailTestResult } from "../src/email.js";

const KEYS = ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD", "SMTP_FROM", "SMTP_FROM_NAME", "SMTP_SECURE"];
const PASS = "Sup3r-Secret-Mailbox-Pw!";
const USER = "careers.login@puriflow.test";
const setEnv = (v: Record<string, string>) => {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, v);
};
const stateOf = (r: EmailTestResult) => Object.fromEntries(r.checks.map((c) => [c.id, c.state]));
const failed = (r: EmailTestResult) => r.checks.find((c) => c.state === "failed");
/** Run the test and keep what it wrote to the log, to prove no secret goes there either. */
async function run(to: string) {
  const lines: string[] = [];
  const log = console.log;
  console.log = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  try {
    const r = await testEmail(to);
    return { r, log: lines.join("\n") };
  } finally {
    console.log = log;
  }
}
const assertSafe = (r: EmailTestResult, log: string) => {
  const out = JSON.stringify(r) + log;
  assert.doesNotMatch(out, /Sup3r-Secret/, "the password never comes back or goes in the log");
  assert.doesNotMatch(out, /careers\.login/, "nor does the user name");
  assert.doesNotMatch(out, /authentication failed|Recipient address rejected|not owned by/i, "nor the server's own words");
};

const cert = testCertificate();
describe("the test email", { skip: cert ? false : "openssl isn't installed" }, () => {
  let ssl: Awaited<ReturnType<typeof fakeSmtp>>;
  let starttls: Awaited<ReturnType<typeof fakeSmtp>>;
  before(async () => {
    ssl = await fakeSmtp({ tlsFromStart: true, key: cert!.key, cert: cert!.cert });
    starttls = await fakeSmtp({ startTls: true, key: cert!.key, cert: cert!.cert });
  });
  after(async () => {
    trustTestCertificate(null);
    setEnv({});
    await ssl?.close();
    await starttls?.close();
  });
  const good = (port: number, secure: boolean) => ({
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String(port),
    SMTP_SECURE: secure ? "true" : "false",
    SMTP_USER: USER,
    SMTP_PASSWORD: PASS,
    SMTP_FROM: "careers@puriflow.test",
  });

  test("the right settings over SSL/TLS (port 465 style): every step passes and the email arrives", async () => {
    trustTestCertificate(cert!.cert);
    setEnv(good(ssl.port, true));
    const before = ssl.messages.length;
    const { r, log } = await run("owner@puriflow.test");
    assert.equal(r.ok, true, JSON.stringify(r.checks));
    assert.deepEqual(Object.values(stateOf(r)), Array(8).fill("ok"));
    assert.equal(r.problem, null);
    assert.equal(ssl.messages.length, before + 1);
    const m = ssl.messages.at(-1)!;
    assert.equal(m.from, "careers@puriflow.test");
    assert.deepEqual(m.to, ["owner@puriflow.test"]);
    assert.match(m.data, /Subject: Puriflow HR: test email/);
    assert.match(r.checks.find((c) => c.id === "encryption")!.detail, /TLSv1\.[23]/);
    assert.match(log, /\[email test\] .*"ok":true/);
    assertSafe(r, log);
  });

  test("the right settings over STARTTLS (port 587 style) work too", async () => {
    trustTestCertificate(cert!.cert);
    setEnv(good(starttls.port, false));
    const { r, log } = await run("owner@puriflow.test");
    assert.equal(r.ok, true, JSON.stringify(r.checks));
    assert.equal(r.checks.find((c) => c.id === "encryption")!.detail, "Upgraded with STARTTLS.");
    assertSafe(r, log);
  });

  test("a wrong password: the sign-in step fails with a plain reason, and nothing is sent", async () => {
    const refusing = await fakeSmtp({ tlsFromStart: true, key: cert!.key, cert: cert!.cert, refuseLogin: true });
    try {
      trustTestCertificate(cert!.cert);
      setEnv(good(refusing.port, true));
      const { r, log } = await run("owner@puriflow.test");
      assert.equal(r.ok, false);
      assert.equal(failed(r)!.id, "signin");
      assert.match(r.problem!, /refused the user name or password\. Check SMTP_USER and SMTP_PASSWORD in Render/);
      assert.equal(stateOf(r).accepted, "skipped");
      assert.equal(refusing.messages.length, 0);
      assertSafe(r, log);
    } finally {
      await refusing.close();
    }
  });

  test("a wrong host: the mail server step fails", async () => {
    setEnv({ ...good(465, true), SMTP_HOST: "no-such-mail-server.invalid" });
    const { r, log } = await run("owner@puriflow.test");
    assert.equal(failed(r)!.id, "server");
    assert.match(r.problem!, /No mail server called no-such-mail-server\.invalid was found\. Check SMTP_HOST/);
    assert.deepEqual([stateOf(r).port, stateOf(r).signin], ["skipped", "skipped"]);
    assertSafe(r, log);
  });

  test("a wrong port: the connection step fails and says which ports to use", async () => {
    setEnv(good(await closedPort(), true));
    const { r, log } = await run("owner@puriflow.test");
    assert.equal(failed(r)!.id, "port");
    assert.match(r.problem!, /Check SMTP_PORT in Render: 465 for SSL\/TLS, 587 for STARTTLS/);
    assertSafe(r, log);
  });

  test("SSL/TLS on a port that only does STARTTLS: the encryption step fails and says what to change", async () => {
    trustTestCertificate(cert!.cert);
    setEnv(good(starttls.port, true));
    const { r, log } = await run("owner@puriflow.test");
    assert.equal(failed(r)!.id, "encryption");
    assert.match(r.problem!, /doesn't start with SSL\/TLS\. Use port 465, or set SMTP_SECURE to false/);
    assertSafe(r, log);
  });

  test("STARTTLS on a server that doesn't offer it: the encryption step fails straight away", async () => {
    const plain = await fakeSmtp({});
    try {
      setEnv(good(plain.port, false));
      const t0 = Date.now();
      const { r, log } = await run("owner@puriflow.test");
      assert.equal(failed(r)!.id, "encryption");
      assert.match(r.problem!, /doesn't offer STARTTLS on port \d+\. Use port 465 with SMTP_SECURE true/);
      assert.ok(Date.now() - t0 < 5000, "no waiting for a time-out");
      assertSafe(r, log);
    } finally {
      await plain.close();
    }
  });

  test("a certificate the app can't trust: the encryption step fails", async () => {
    trustTestCertificate(null);
    setEnv(good(ssl.port, true));
    const { r, log } = await run("owner@puriflow.test");
    assert.equal(failed(r)!.id, "encryption");
    assert.match(r.problem!, /security certificate isn't valid for 127\.0\.0\.1/);
    assertSafe(r, log);
  });

  test("no sender: a user name that isn't an address and no SMTP_FROM", async () => {
    setEnv({ ...good(ssl.port, true), SMTP_FROM: "", SMTP_USER: "careers" });
    const { r } = await run("owner@puriflow.test");
    assert.equal(failed(r)!.id, "sender");
    assert.match(r.problem!, /set SMTP_FROM to the careers email address/);
    assert.equal(stateOf(r).server, "skipped", "nothing is sent to the server");
  });

  test("a sender the server won't send as", async () => {
    const strict = await fakeSmtp({ tlsFromStart: true, key: cert!.key, cert: cert!.cert, refuseFrom: true });
    try {
      trustTestCertificate(cert!.cert);
      setEnv(good(strict.port, true));
      const { r, log } = await run("owner@puriflow.test");
      assert.equal(failed(r)!.id, "sender");
      assert.match(r.problem!, /won't send as careers@puriflow\.test\. Set SMTP_FROM/);
      assertSafe(r, log);
    } finally {
      await strict.close();
    }
  });

  test("a recipient that isn't an address, or one the server refuses", async () => {
    setEnv(good(ssl.port, true));
    const typo = await run("owner@puriflow");
    assert.equal(failed(typo.r)!.id, "recipient");
    assert.equal(typo.r.problem, "That email address doesn't look right.");
    assert.equal(stateOf(typo.r).server, "skipped");
    const fussy = await fakeSmtp({ tlsFromStart: true, key: cert!.key, cert: cert!.cert, refuseRcpt: true });
    try {
      trustTestCertificate(cert!.cert);
      setEnv(good(fussy.port, true));
      const { r, log } = await run("nobody@puriflow.test");
      assert.equal(failed(r)!.id, "recipient");
      assert.match(r.problem!, /refused nobody@puriflow\.test\. Check the address/);
      assertSafe(r, log);
    } finally {
      await fussy.close();
    }
  });

  test("missing settings are named, and start-up says whether email is on (no secrets)", async () => {
    setEnv({ SMTP_HOST: "mail.puriflow.test" });
    const { r } = await run("owner@puriflow.test");
    assert.equal(failed(r)!.id, "settings");
    assert.match(r.problem!, /Add SMTP_USER, SMTP_PASSWORD in Render/);
    assert.equal(emailStartupNote(), "[email] off: SMTP_USER, SMTP_PASSWORD not set");
    setEnv(good(465, true));
    assert.equal(emailStartupNote(), "[email] on: 127.0.0.1, port 465, SSL/TLS, from careers@puriflow.test");
    assert.doesNotMatch(emailStartupNote(), /Sup3r|careers\.login/);
  });
});
