// Settings → Email: whether candidate emails can go from the careers mailbox, and a test that shows each step
// (the owner, 17 Oct 2026): the settings, the sender, the mail server, the port, the encryption, the sign-in and
// whether the server took the email. The password and user name never reach this page.
import { useState, type FormEvent } from "react";
import { CheckCircle2, Circle, Mail, Send, XCircle } from "lucide-react";
import { api } from "../api";
import { useAuth } from "../auth";
import { Badge, useLoad, useToast } from "../ui";

const EXAMPLE: Record<string, string> = {
  SMTP_HOST: "mail.puriflow.co.za",
  SMTP_USER: "the careers email address",
  SMTP_PASSWORD: "the mailbox password",
};

type Status = { enabled: boolean; missing: string[]; from: string | null; server: { host: string; port: number; security: string } | null };
type Check = { id: string; label: string; state: "ok" | "failed" | "skipped"; detail: string };
type Result = { ok: boolean; to: string; checks: Check[]; problem: string | null };

export function EmailSettings() {
  const toast = useToast();
  const { me } = useAuth();
  const { data, pending } = useLoad(() => api.get<Status>("/api/email/status"), []);
  const [to, setTo] = useState(me?.email ?? "");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  if (!data) return pending;

  const test = async (e?: FormEvent) => {
    e?.preventDefault();
    if (busy) return;
    setBusy(true);
    setResult(null);
    try {
      setResult(await api.post<Result>("/api/email/test", { to: to.trim() || undefined }));
    } catch (err) {
      toast((err as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card card-pad stack" style={{ maxWidth: 640 }}>
      <div className="row" style={{ gap: 8 }}>
        <Mail size={18} color="var(--brand)" />
        <h3>Candidate email</h3>
        {data.enabled ? <Badge tone="good">On</Badge> : <Badge tone="dim">Off</Badge>}
      </div>
      {data.enabled ? (
        <>
          <dl className="kv">
            <dt>Sends from</dt>
            <dd>{data.from}</dd>
            {data.server && (
              <>
                <dt>Mail server</dt>
                <dd>
                  {data.server.host}, port {data.server.port}, {data.server.security}
                </dd>
              </>
            )}
          </dl>
          <form className="email-test" onSubmit={test}>
            <label className="label" htmlFor="email-test-to">
              Send a test to
            </label>
            <div className="email-test-row">
              <input
                id="email-test-to"
                className="input"
                type="email"
                inputMode="email"
                autoComplete="email"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                placeholder="name@example.co.za"
                maxLength={254}
                disabled={busy}
                data-testid="email-test-to"
              />
              <button className="btn" type="submit" disabled={busy || !to.trim()} data-testid="email-test">
                <Send size={15} /> {busy ? "Sending…" : "Send test email"}
              </button>
            </div>
            {(me?.email || data.from) && (
              <div className="email-test-picks">
                {me?.email && me.email !== to && (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTo(me.email)} disabled={busy}>
                    Mine
                  </button>
                )}
                {data.from && data.from !== to && (
                  <button type="button" className="btn btn-sm btn-ghost" onClick={() => setTo(data.from!)} disabled={busy}>
                    The careers mailbox
                  </button>
                )}
              </div>
            )}
          </form>
          {result && <TestResult r={result} />}
        </>
      ) : (
        <>
          <div>In Render, add these to Puriflow HR's environment, then redeploy:</div>
          <ul style={{ margin: 0 }}>
            {data.missing.map((k) => (
              <li key={k}>
                <code>{k}</code>
                {EXAMPLE[k] ? <span className="dim"> — {EXAMPLE[k]}</span> : null}
              </li>
            ))}
          </ul>
          <div className="dim">The port is 465 unless the mail host says otherwise (SMTP_PORT).</div>
        </>
      )}
    </div>
  );
}

function TestSteps({ checks }: { checks: Check[] }) {
  return (
    <ol className="email-checks">
      {checks.map((c) => (
        <li key={c.id} className={c.state}>
          {c.state === "ok" ? <CheckCircle2 size={16} /> : c.state === "failed" ? <XCircle size={16} /> : <Circle size={16} />}
          <div>
            <div className="email-check-label">{c.label}</div>
            {c.detail && <div className="email-check-detail">{c.detail}</div>}
            {c.state === "skipped" && <div className="email-check-detail">Not checked</div>}
          </div>
        </li>
      ))}
    </ol>
  );
}

function TestResult({ r }: { r: Result }) {
  return (
    <div className="stack" style={{ gap: 10 }} data-testid="email-test-result" aria-live="polite">
      {r.ok ? (
        <div className="callout t-good">
          <b>Test email sent to {r.to}.</b> If it isn't in the inbox in a few minutes, check the spam folder.
        </div>
      ) : (
        <div className="callout t-bad">
          <b>The test email wasn't sent.</b> {r.problem}
        </div>
      )}
      <TestSteps checks={r.checks} />
    </div>
  );
}
