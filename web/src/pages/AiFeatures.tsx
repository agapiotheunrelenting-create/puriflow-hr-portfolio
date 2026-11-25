// AI Features: is the AI connected, what it costs, the switches, and how to set it up in Render.
import { useState } from "react";
import { Sparkles, PlugZap, KeyRound, CheckCircle2, AlertTriangle, Copy, Mic, Loader2, RefreshCw } from "lucide-react";
import { api, fmtDateTime } from "../api";
import { useAuth } from "../auth";
import { Badge, Loading, PageHead, copyText, useLoad, useToast, type Tone } from "../ui";
import { ElaraLinesCard } from "../components/elara/LinesCard";
import "../styles/ai.css";

type Status = {
  enabled: boolean;
  key: { set: boolean; looksValid: boolean; hint: string | null };
  model: string;
  modelFromEnv: boolean;
  features: { id: string; label: string; effort: string; defaultEffort: string; envVar: string }[];
  lastOkAt: string | null;
  lastError: { at: string; message: string; feature: string | null } | null;
  settings: { autoMarkOnSubmit: boolean; autoReadCvOnApply: boolean; elaraVoice: boolean };
  canEdit: boolean;
  canTest: boolean;
  voice: { keySet: boolean; enabled: boolean; listen?: boolean };
};
type UsageRow = { feature: string; label: string; calls: number; failures: number; input: number; output: number; cost: number };
type Usage = {
  days: number;
  features: UsageRow[];
  totals: Omit<UsageRow, "feature" | "label">;
  errors: { at: string; feature: string; label: string; error: string | null; user_name: string | null }[];
  /** Whether the errors say who made the call (only for people who manage settings). */
  showsWho?: boolean;
};
type Settings = Status["settings"];

/** Who may open this page (the same list as the server): not interviewers; Finance sees the cost read-only. */
export { AI_PAGE_CAPS } from "../aiAccess";

const EFFORT_TONE: Record<string, Tone> = { low: "dim", medium: "info", high: "violet", xhigh: "violet", max: "warn" };
const num = (n: number) => (n ? n.toLocaleString("en-ZA") : "—");
const usd = (n: number) => (n ? `US$ ${n < 0.01 ? n.toFixed(4) : n.toFixed(2)}` : "—");

export function AiFeatures() {
  const { can } = useAuth();
  const { data: status, error, reload } = useLoad(() => api.get<Status>("/api/ai/status"), []);
  const usage = useLoad(() => api.get<Usage>("/api/ai/usage?days=30"), []);
  // the switches as saved, shared by the Switches and Voice cards so both follow a flip at once
  const [saved, setSaved] = useState<Settings | null>(null);
  if (error) return <div className="content"><PageHead title="AI features" /><div className="callout t-bad">{error}</div></div>;
  if (!status) return <Loading />;
  const settings = saved ?? status.settings;
  const usageCard = <UsageCard s={status} usage={usage.data} error={usage.error} onRefresh={usage.reload} />;
  const guide = <SetupGuide s={status} />;
  return (
    <div className="content">
      <PageHead
        title="AI features"
      />
      {/* on narrow screens the cards go in one column: status, switches, voice, then usage / guide (guide first while AI is off) */}
      <div className="grid grid-side ai-layout">
        <div className="stack">
          <div className="ai-o1">
            <StatusCard s={status} onTested={() => { reload(); usage.reload(); }} />
          </div>
          {status.enabled ? (
            <>
              <div className="ai-o4">{usageCard}</div>
              <div className="ai-o5">{guide}</div>
            </>
          ) : (
            <>
              <div className="ai-o4">{guide}</div>
              <div className="ai-o5">{usageCard}</div>
            </>
          )}
        </div>
        <div className="stack">
          <div className="ai-o2">
            <Switches s={status} values={settings} onSaved={setSaved} />
          </div>
          <div className="ai-o3">
            <VoiceCard s={status} values={settings} />
          </div>
          {can("settings") && (
            <div className="ai-o3">
              <ElaraLinesCard />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * The key is set but the AI service or its set-up failed since the last good call with this key
 * (e.g. the key was rejected). The server only reports those failures, not a declined answer or a
 * person pressing Stop, and only for the key in use now.
 */
const isFailing = (s: Status) => s.enabled && !!s.lastError && (!s.lastOkAt || s.lastError.at > s.lastOkAt);

function StatusCard({ s, onTested }: { s: Status; onTested: () => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const failing = isFailing(s);
  const state = !s.enabled ? (s.key.set ? "bad" : "off") : failing ? "bad" : "on";
  const title = !s.enabled
    ? s.key.set
      ? "AI is off: the key looks incomplete"
      : "AI is off"
    : failing
      ? "AI is on, but the last call failed"
      : s.lastOkAt
        ? "AI is on"
        : "AI is on: the key hasn't been checked yet";
  const sub = !s.enabled
    ? s.key.set
      ? "ANTHROPIC_API_KEY is set in Render but is too short to be a real key. Paste the whole key again (see the guide below)."
      : "ANTHROPIC_API_KEY isn't set in Render. AI buttons show “AI is off”; everything else works as normal."
    : failing
      ? "See the last error below. Fix it (usually the key in Render), then press Test connection."
      : s.lastOkAt
        ? "The key works. Everything the AI writes is a suggestion for a person to check."
        : s.canTest
          ? "The key is set, but no AI call has used it since the app last started. Press Test connection to check that Anthropic accepts it."
          : "The key is set, but no AI call has used it since the app last started. This shows whether it works after the next AI call.";

  const test = async () => {
    setBusy(true);
    setResult(null);
    try {
      const r = await api.post<{ ok: boolean; ms: number; model: string }>("/api/ai/test");
      setResult({ ok: true, text: `Connected. Anthropic answered in ${(r.ms / 1000).toFixed(1)} s using ${r.model}.` });
      toast("AI connection works");
    } catch (e) {
      setResult({ ok: false, text: (e as Error).message });
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
      onTested();
    }
  };

  return (
    <div className="card card-pad stack" style={{ gap: 14 }}>
      <div className="ai-status">
        <div className={`ai-orb ${state}`} aria-hidden="true">
          {s.enabled ? <Sparkles size={22} /> : <PlugZap size={22} />}
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h2>{title}</h2>
          <div className="muted" style={{ marginTop: 2 }}>{sub}</div>
        </div>
      </div>
      <dl className="kv ai-kv">
        <dt>API key</dt>
        <dd>
          {s.key.set ? (
            <span className="row" style={{ gap: 6 }}>
              <KeyRound size={14} /> Set{s.key.hint ? <span className="dim">(ends {s.key.hint})</span> : null}
              {!s.key.looksValid && <Badge tone="bad">incomplete</Badge>}
            </span>
          ) : (
            <Badge tone="warn">Not set</Badge>
          )}
        </dd>
        <dt>Model</dt>
        <dd>
          <span className="ai-code">{s.model}</span> <span className="dim">{s.modelFromEnv ? "from ANTHROPIC_MODEL" : "default"}</span>
        </dd>
        <dt>Last successful call</dt>
        <dd>{s.lastOkAt ? fmtDateTime(s.lastOkAt) : <span className="dim">None yet</span>}</dd>
        <dt>Last error</dt>
        <dd>
          {s.lastError ? (
            <>
              <span className="dim">{fmtDateTime(s.lastError.at)}{s.lastError.feature ? ` · ${s.lastError.feature}` : ""}</span>
              <div>{s.lastError.message}</div>
            </>
          ) : (
            <span className="dim">None</span>
          )}
        </dd>
      </dl>
      {s.canTest && (
        <div className="row">
          <button className="btn btn-primary" onClick={test} disabled={busy || !s.enabled} aria-describedby="test-hint">
            {busy ? <Loader2 size={15} className="spin" /> : <PlugZap size={15} />} {busy ? "Testing…" : "Test connection"}
          </button>
          <span id="test-hint" className="dim">{s.enabled ? "Costs a fraction of a cent." : "Add the key first."}</span>
        </div>
      )}
      {result && (
        <div className={`callout ${result.ok ? "t-good" : "t-bad"}`} role="status">
          <b>{result.ok ? "It works" : "The test failed"}</b>
          {result.text}
        </div>
      )}
    </div>
  );
}

function UsageCard({ s, usage, error, onRefresh }: { s: Status; usage: Usage | null; error: string | null; onRefresh: () => void }) {
  const byId = new Map((usage?.features ?? []).map((f) => [f.feature, f]));
  const rows = s.features.map((f) => ({ ...f, u: byId.get(f.id) }));
  return (
    <div className="card">
      <div className="card-head">
        <h2>Usage and cost · last 30 days</h2>
        <button className="btn btn-sm btn-ghost" onClick={onRefresh} aria-label="Refresh usage">
          <RefreshCw size={14} /> Refresh
        </button>
      </div>
      {error ? (
        <div className="card-body"><div className="callout t-bad">{error}</div></div>
      ) : !usage ? (
        <Loading />
      ) : (
        <>
          {usage.totals.calls === 0 && <div className="card-body muted" style={{ paddingBottom: 0 }}>No AI calls in the last 30 days.</div>}
          <div className="table-wrap">
            <table className="tbl stackable">
              <thead>
                <tr>
                  <th>Feature</th>
                  <th>Effort</th>
                  <th className="num">Calls</th>
                  <th className="num">Failed</th>
                  <th className="num">Tokens in / out</th>
                  <th className="num">Est. cost</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((f) => (
                  <tr key={f.id} className={f.u?.calls ? undefined : "ai-idle"}>
                    <td className="primary" data-label="Feature">{f.label}</td>
                    <td data-label="Effort">
                      <span>
                        <Badge tone={EFFORT_TONE[f.effort] ?? "dim"}>{f.effort}</Badge>
                        {f.effort !== f.defaultEffort && <span className="dim"> (set in Render)</span>}
                        {!f.u?.calls && <span className="dim ai-idle-note"> · no calls</span>}
                      </span>
                    </td>
                    <td className="num" data-label="Calls">{num(f.u?.calls ?? 0)}</td>
                    <td className="num" data-label="Failed">{f.u?.failures ? <Badge tone="bad">{f.u.failures}</Badge> : "—"}</td>
                    <td className="num" data-label="Tokens in / out">{f.u ? `${num(f.u.input)} / ${num(f.u.output)}` : "—"}</td>
                    <td className="num" data-label="Est. cost">{usd(f.u?.cost ?? 0)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td className="primary">Total</td>
                  <td data-label="" />
                  <td className="num" data-label="Calls">{num(usage.totals.calls)}</td>
                  <td className="num" data-label="Failed">{num(usage.totals.failures)}</td>
                  <td className="num" data-label="Tokens in / out">{`${num(usage.totals.input)} / ${num(usage.totals.output)}`}</td>
                  <td className="num" data-label="Est. cost">{usd(usage.totals.cost)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <div className="ai-foot">The cost is an estimate from token counts at Anthropic's list prices. Your Anthropic invoice is the final figure.</div>
          <div className="card-head" style={{ borderTop: "1px solid var(--line-soft)" }}>
            <h3>Recent errors</h3>
          </div>
          {!usage.errors.length ? (
            <div className="card-body muted">No AI errors in the last 30 days.</div>
          ) : (
            <ErrorList errors={usage.errors} showsWho={!!usage.showsWho} />
          )}
        </>
      )}
    </div>
  );
}

/** Repeats of the same error (same feature, same message, one after another) are shown once with a count. */
function ErrorList({ errors, showsWho }: { errors: Usage["errors"]; showsWho: boolean }) {
  const [all, setAll] = useState(false);
  const groups: (Usage["errors"][number] & { n: number; firstAt: string })[] = [];
  for (const e of errors) {
    const last = groups[groups.length - 1];
    if (last && last.feature === e.feature && last.error === e.error) {
      last.n++;
      last.firstAt = e.at;
    } else groups.push({ ...e, n: 1, firstAt: e.at });
  }
  const shown = all ? groups : groups.slice(0, 3);
  return (
    <>
      <ul className="err-list">
        {shown.map((e, i) => (
          <li key={i}>
            <div className="dim">
              {e.n > 1 ? `${e.n} times, ${fmtDateTime(e.firstAt)} to ${fmtDateTime(e.at)}` : fmtDateTime(e.at)} · {e.label}
              {e.n > 1 || !showsWho ? "" : e.user_name ? ` · ${e.user_name}` : " · automatic"}
            </div>
            <div>{e.error ?? "Failed"}</div>
          </li>
        ))}
      </ul>
      {groups.length > shown.length && (
        <div className="ai-foot">
          <button className="btn btn-sm btn-ghost" onClick={() => setAll(true)}>
            Show {groups.length - shown.length} more
          </button>
        </div>
      )}
    </>
  );
}

const SWITCHES: { key: keyof Status["settings"]; label: string; help: string }[] = [
  { key: "autoReadCvOnApply", label: "Read CVs automatically", help: "When someone applies, or HR uploads a CV, the AI reads it in the background and compares it with the vacancy." },
  { key: "autoMarkOnSubmit", label: "Suggest marks when a test is submitted", help: "The AI suggests marks for written answers straight away. HR still checks and confirms every result." },
  { key: "elaraVoice", label: "Elara speaks her answers", help: "Uses the ElevenLabs voice when ELEVENLABS_API_KEY is set." },
];

/** Why a switch can't do anything yet, or null when it can. */
function unavailable(s: Status, key: keyof Settings) {
  if (key !== "elaraVoice") return null;
  if (!s.voice.keySet) return "Unavailable: needs ELEVENLABS_API_KEY in Render.";
  if (!s.enabled) return "Unavailable until AI is on.";
  return null;
}

function Switches({ s, values, onSaved }: { s: Status; values: Settings; onSaved: (v: Settings) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const flip = async (key: keyof Settings, on: boolean) => {
    const before = values;
    onSaved({ ...values, [key]: on });
    setBusy(key);
    try {
      const r = await api.put<{ settings: Settings }>("/api/ai/settings", { [key]: on });
      onSaved(r.settings);
      toast(`${SWITCHES.find((x) => x.key === key)?.label}: ${on ? "on" : "off"}`);
    } catch (e) {
      onSaved(before);
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="card card-pad">
      <h3 style={{ marginBottom: 12 }}>Switches</h3>
      {SWITCHES.map((sw) => {
        const off = unavailable(s, sw.key);
        // a switch that can't work is shown off, whatever is saved, so it never looks on when it isn't
        const checked = !off && values[sw.key];
        return (
          <div key={sw.key} className="switch-row">
            <label htmlFor={`sw-${sw.key}`}>
              <b>{sw.label}</b>
              <span className="dim">{off ?? sw.help}</span>
            </label>
            <input
              id={`sw-${sw.key}`}
              type="checkbox"
              role="switch"
              className="switch"
              checked={checked}
              aria-checked={checked}
              disabled={!s.canEdit || busy === sw.key || !!off}
              onChange={(e) => flip(sw.key, e.target.checked)}
            />
          </div>
        );
      })}
      {!s.canEdit && <div className="dim" style={{ marginTop: 8 }}>View only.</div>}
      {s.canEdit && !s.enabled && <div className="dim" style={{ marginTop: 8 }}>These take effect once AI is on.</div>}
    </div>
  );
}

function VoiceCard({ s, values }: { s: Status; values: Settings }) {
  const on = s.voice.enabled && values.elaraVoice;
  const reason = !s.enabled
    ? "Needs AI to be on first."
    : !s.voice.keySet
      ? "ELEVENLABS_API_KEY isn't set in Render, so Elara answers in text only."
      : !values.elaraVoice
        ? "Switched off above, so Elara answers in text only."
        : "Elara can read her answers aloud.";
  return (
    <div className="card card-pad stack" style={{ gap: 6 }}>
      <div className="row-between">
        <h3 className="row" style={{ gap: 8 }}>
          <Mic size={17} /> Elara's voice
        </h3>
        <Badge tone={on ? "good" : "dim"}>{on ? "On" : "Off"}</Badge>
      </div>
      <div className="muted">{reason}</div>
      <div className="row-between" style={{ marginTop: 6 }}>
        <span>Microphone</span>
        <Badge tone={s.voice.listen ? "good" : "dim"}>{s.voice.listen ? "Whisper" : "Browser's own"}</Badge>
      </div>
      {!s.voice.listen && <div className="muted">Add GROQ_API_KEY in Render so she hears the same on every phone.</div>}
    </div>
  );
}

function EnvName({ name }: { name: string }) {
  const toast = useToast();
  return (
    <span className="name">
      <code className="ai-code">{name}</code>
      <button className="copy-mini" onClick={() => copyText(name).then(() => toast(`Copied ${name}`))} aria-label={`Copy ${name}`} title="Copy name">
        <Copy size={13} />
      </button>
    </span>
  );
}

function SetupGuide({ s }: { s: Status }) {
  const efforts = s.features.filter((f) => f.id !== "test");
  // once AI is on, the guide folds into one line (the owner, 14 Oct 2026): it's only needed again if the key changes
  const Wrap = s.enabled ? "details" : "div";
  const Head = s.enabled ? "summary" : "div";
  return (
    <Wrap className="card ai-guide">
      <Head className="card-head">
        <h2>Anthropic setup guide</h2>
        {!s.enabled ? (
          <Badge tone="warn">To do</Badge>
        ) : isFailing(s) ? (
          <Badge tone="bad">Check the key</Badge>
        ) : s.lastOkAt ? (
          <Badge tone="good">Done</Badge>
        ) : (
          <Badge tone="info">Test it</Badge>
        )}
      </Head>
      <div className="card-body stack">
        <ol className="ai-steps">
          <li>
            <b>Create a key.</b> In the Anthropic Console (console.anthropic.com) go to <b>API keys</b> → <b>Create key</b>. Copy the whole key; it starts with{" "}
            <code className="ai-code">sk-ant-</code>. While you're there, set a monthly spend limit under <b>Limits</b>.
          </li>
          <li>
            <b>Open Render.</b> Go to the web service <b>puriflow-hr</b> → <b>Environment</b>.
          </li>
          <li>
            <b>Add the key.</b> Click <b>Add environment variable</b>. Key: <EnvName name="ANTHROPIC_API_KEY" /> (required). Value: paste the key, with no spaces before or after.
          </li>
          <li>
            <b>Optional settings</b> (leave them out to use the defaults):
            <div className="ai-env">
              <div className="ai-env-row">
                <EnvName name="ANTHROPIC_MODEL" />
                <span className="muted">Default: <code className="ai-code">claude-opus-5-5</code>.</span>
              </div>
              <div className="ai-env-row ai-env-block">
                <span className="muted">
                  Effort per task: <code className="ai-code">low</code> to <code className="ai-code">max</code>. Higher is slower and costs more.
                </span>
                <div className="ai-effort-list">
                  {efforts.map((f) => (
                    <div key={f.id} className="ai-effort-row">
                      <EnvName name={f.envVar} />
                      <span className="dim">
                        {f.label} · default {f.defaultEffort}
                        {f.effort !== f.defaultEffort ? `, now ${f.effort}` : ""}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="ai-env-row">
                <EnvName name="ELEVENLABS_API_KEY" />
                <span className="muted">Optional: Elara's voice.</span>
              </div>
            </div>
          </li>
          <li>
            <b>Save.</b> Click <b>Save, rebuild, and deploy</b> and wait about 3 minutes.
          </li>
          <li>
            <b>Check it.</b> Come back to this page: it should say <b>AI is on</b>. Press <b>Test connection</b>; “Connected” with the model name means everything is ready.
          </li>
        </ol>
        <div className="row" style={{ gap: 8, alignItems: "flex-start", flexWrap: "nowrap" }}>
          {s.enabled ? <CheckCircle2 size={16} color="var(--good-fg)" style={{ flexShrink: 0, marginTop: 2 }} /> : <AlertTriangle size={16} color="var(--warn-fg)" style={{ flexShrink: 0, marginTop: 2 }} />}
          <div className="muted">
            Keep the key in Render only. If it's ever exposed, replace it.
          </div>
        </div>
      </div>
    </Wrap>
  );
}
