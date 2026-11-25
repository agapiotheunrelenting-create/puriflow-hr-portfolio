import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ChevronRight, Droplets, Gift, KeyRound, LogOut, PlayCircle, UserRound, ShieldCheck, X } from "lucide-react";
import { pinProblem } from "@shared/academy";
import { api, errorText, type RewardsView, type XpView } from "../api";
import { readTheme, useSession } from "../session";
import { shownTheme, ThemeShot, themeName } from "./Themes";
import { Alert, Avatar, AvatarPicker, PinChecks, PinField } from "../ui";
import { InstallApp } from "../install";

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="sheet-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="spread">
          <h2>{title}</h2>
          <button className="btn quiet" onClick={onClose} aria-label="Close">
            <X size={20} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

/** Picks save straight away; the sheet stays open so they can try a few. */
function AvatarSheet({ current, onSaved, onClose }: { current: string; onSaved: () => Promise<unknown>; onClose: () => void }) {
  const [value, setValue] = useState(current);
  const [failed, setFailed] = useState(false);
  async function pick(id: string) {
    const was = value;
    setValue(id);
    setFailed(false);
    try {
      await api.put("/api/me/profile", { avatar: id });
      await onSaved();
    } catch {
      setValue(was);
      setFailed(true);
    }
  }
  return (
    <Sheet title="Your avatar" onClose={onClose}>
      <AvatarPicker value={value} onPick={(id) => void pick(id)} />
      {failed && <Alert>That didn't save. Check your connection and try again.</Alert>}
    </Sheet>
  );
}

export function Me({ onReplayTour }: { onReplayTour: () => void }) {
  const { me, refresh, signOut } = useSession();
  const [sheet, setSheet] = useState<"avatar" | "pin" | "privacy" | null>(null);
  const theme = readTheme();
  const [xp, setXp] = useState<XpView | null>(null);
  const [rewards, setRewards] = useState<RewardsView | null>(null);
  useEffect(() => {
    api.get<XpView>("/api/xp").then(setXp).catch(() => {});
    api.get<RewardsView>("/api/rewards").then(setRewards).catch(() => {});
  }, []);
  if (!me) return null;

  return (
    <div className="stack-lg fade-in">
      <section className="card">
        <div className="row" style={{ gap: 14 }}>
          <button className="btn quiet" style={{ padding: 0, minHeight: 0 }} onClick={() => setSheet("avatar")} aria-label="Change your avatar">
            <Avatar avatar={me.avatar} size={68} />
          </button>
          <div className="grow">
            <h2>{me.displayName}</h2>
            <p className="mid small">@{me.username}</p>
          </div>
        </div>
        <dl className="kv" style={{ marginTop: 16 }}>
          <dt>Track</dt>
          <dd>{me.track.title}</dd>
          {me.branch && (
            <>
              <dt>Branch</dt>
              <dd>{me.branch}</dd>
            </>
          )}
          <dt>Academy no.</dt>
          <dd style={{ fontFamily: "ui-monospace, Menlo, monospace" }}>{me.academyNumber}</dd>
        </dl>
      </section>

      <Link to="/me/theme" className="card flat tap row theme-row" style={{ textDecoration: "none", color: "inherit", padding: 12, gap: 14 }}>
        <span className="theme-row-shot">
          <ThemeShot id={shownTheme(theme)} />
        </span>
        <span className="grow">
          <b style={{ display: "block" }}>Theme</b>
          <span className="small mid">{themeName(theme)}</span>
        </span>
        <ChevronRight size={18} color="var(--text-dim)" />
      </Link>

      {xp && (
        <section className="card">
          <div className="spread">
            <h3 className="row" style={{ gap: 8 }}>
              <Droplets size={20} color="var(--brand)" /> Water XP
            </h3>
            <b style={{ fontSize: 22, color: "var(--ink)" }}>{xp.total.toLocaleString("en-ZA")}</b>
          </div>
          {rewards && (
            <div className="bar-line">
              <div className="spread small">
                <b>{rewards.level}</b>
                <span className="mid">
                  {rewards.next.remaining.toLocaleString("en-ZA")} XP to {rewards.next.titles.join(" + ")}
                </span>
              </div>
              <div className="track" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(rewards.next.progress * 100)} aria-label="Towards the next reward">
                <i style={{ width: `${Math.round(rewards.next.progress * 100)}%` }} />
              </div>
            </div>
          )}
          {xp.recent.length > 0 && (
            <ul className="xp-list">
              {xp.recent.slice(0, 5).map((r, i) => (
                <li key={i}>
                  <span className="grow">{r.label}</span>
                  <b>+{r.amount}</b>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {rewards && <RewardsCard r={rewards} />}

      <section className="card" style={{ padding: "6px 16px" }}>
        <div className="list">
          <button onClick={() => setSheet("avatar")}>
            <UserRound size={20} color="var(--brand)" />
            <span className="grow">Avatar</span>
            <ChevronRight size={18} color="var(--text-dim)" />
          </button>
          <button onClick={() => setSheet("pin")}>
            <KeyRound size={20} color="var(--brand)" />
            <span className="grow">Change my PIN</span>
            <ChevronRight size={18} color="var(--text-dim)" />
          </button>
          <button onClick={onReplayTour}>
            <PlayCircle size={20} color="var(--brand)" />
            <span className="grow">Watch the welcome tour again</span>
            <ChevronRight size={18} color="var(--text-dim)" />
          </button>
          <button onClick={() => setSheet("privacy")}>
            <ShieldCheck size={20} color="var(--brand)" />
            <span className="grow">What the Academy keeps about me</span>
            <ChevronRight size={18} color="var(--text-dim)" />
          </button>
        </div>
      </section>


      <InstallApp />
      <button className="btn ghost block" onClick={signOut}>
        <LogOut size={18} /> Sign out
      </button>

      {sheet === "avatar" && <AvatarSheet current={me.avatar} onSaved={refresh} onClose={() => setSheet(null)} />}
      {sheet === "pin" && <ChangePin username={me.username} onClose={() => setSheet(null)} />}
      {sheet === "privacy" && (
        <Sheet title="What we keep" onClose={() => setSheet(null)}>
          <div className="stack small mid">
            <p>
              <b>Kept:</b> your name, Academy number, username, track and branch (from Puriflow HR), your progress, your answers to practice questions, your Arcade results and your Water XP.
            </p>
            <p>
              <b>Never kept here:</b> your ID number, address, phone, email, pay, contract or any customer's details.
            </p>
            <p>
              <b>Your PIN</b> is stored scrambled; nobody can read it, not even a manager. A manager can only give you a code to choose a new one.
            </p>
            <p>
              <b>Your manager sees</b> how far you are, when you were last active, and your formal two-monthly check results (in Puriflow HR). They don't see your practice answers.
            </p>
          </div>
        </Sheet>
      )}
    </div>
  );
}

function ChangePin({ username, onClose }: { username: string; onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [pin, setPin] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const p = pinProblem(pin, username);
    if (p) return setError(p);
    if (pin !== confirm) return setError("The two new PINs don't match.");
    setBusy(true);
    setError("");
    try {
      await api.post("/api/auth/change-pin", { current, pin });
      setDone(true);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title="Change my PIN" onClose={onClose}>
      {done ? (
        <>
          <Alert kind="good">Your PIN is changed. Use the new one next time you sign in.</Alert>
          <button className="btn block" onClick={onClose}>
            Done
          </button>
        </>
      ) : (
        <form className="stack" onSubmit={submit} noValidate>
          <input type="text" name="username" autoComplete="username" value={username} readOnly hidden />
          <PinField label="Current PIN" value={current} onChange={setCurrent} />
          <PinField label="New PIN" value={pin} onChange={setPin} autoComplete="new-password" />
          <PinField label="Type the new PIN again" value={confirm} onChange={setConfirm} autoComplete="new-password" />
          <PinChecks pin={pin} confirm={confirm} username={username} />
          {error && <Alert>{error}</Alert>}
          <button className="btn block" disabled={busy || !current || !pin || pin !== confirm}>
            {busy ? "Saving…" : "Save new PIN"}
          </button>
        </form>
      )}
    </Sheet>
  );
}

const shortDate = (iso: string) => new Date(iso).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric" });
const every = (m: number) => (m === 1 ? "one a month" : m === 3 ? "one a quarter" : "one a year");

type Claim = RewardsView["claims"][number];

function claimState(c: Claim) {
  if (c.state === "given") return { text: "Given", tone: "leaf" };
  if (c.state === "approved") return { text: "Approved", tone: "leaf" };
  if (c.state === "declined") return { text: "Not approved", tone: "dim" };
  if (c.readyFrom) return { text: `From ${shortDate(c.readyFrom)}`, tone: "dim" };
  return { text: "With your manager", tone: "" };
}

/** One row per reward: the one being decided now, and how many more are waiting behind it. */
function rewardRows(r: RewardsView) {
  return r.rewards.flatMap((def) => {
    const mine = r.claims.filter((c) => c.reward === def.id).sort((a, b) => a.n - b.n);
    if (!mine.length) return [];
    const open = mine.filter((c) => c.state === "earned" || c.state === "approved");
    const shown = open[0] ?? mine[mine.length - 1]!;
    return [{ def, shown, earned: mine.length, later: Math.max(0, open.length - 1) }];
  });
}

function RewardsCard({ r }: { r: RewardsView }) {
  const rows = rewardRows(r);
  return (
    <section className="card">
      <h3 className="row" style={{ gap: 8 }}>
        <Gift size={20} color="var(--brand)" /> Rewards
      </h3>
      {rows.length > 0 && (
        <ul className="reward-list">
          {rows.map(({ def, shown, earned, later }) => {
            const s = claimState(shown);
            return (
              <li key={def.id}>
                <span>
                  {def.title}
                  {earned > 1 && <span className="mid"> ×{earned}</span>}
                </span>
                <span className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                  <span className={`chip ${s.tone}`}>{s.text}</span>
                  {later > 0 && <span className="small mid">{later} more to come, {every(def.capMonths)}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <details className="reward-ladder">
        <summary>Every reward</summary>
        <ul>
          {r.rewards.map((x) => (
            <li key={x.id}>
              <span className="grow">{x.title}</span>
              <span className="mid small">
                every {x.every.toLocaleString("en-ZA")} XP · {every(x.capMonths)}
              </span>
            </li>
          ))}
        </ul>
      </details>
    </section>
  );
}
