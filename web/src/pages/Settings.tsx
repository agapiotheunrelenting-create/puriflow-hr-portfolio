import { useEffect, useRef, useState } from "react";
import { UserPlus, KeyRound, Copy, Monitor, Sun, Moon, Plus, AlertTriangle, ShieldCheck, Lock, PenLine, Search, GraduationCap, FingerprintPattern, UserRound, UsersRound, MonitorSmartphone, ClipboardList, Building, Signature, LayoutTemplate, MessageSquareText, Mail, ScrollText, ChevronLeft, ChevronRight, Power, FileInput, Trash2 } from "lucide-react";
import { addPasskey, passkeyCancelled, passkeyOptions, passkeyProof, passkeysWork, type Auth } from "../components/Passkey";
import { Link, useSearchParams } from "react-router-dom";
import { useConfirm } from "../components/TemplateParts";
import { TemplatesList } from "./templates/Templates";
import { FormsSettings } from "./FormsSettings";
import { initialsOf } from "@shared/docmodel";
import { HANDS_ON_BLUEPRINT, STANDARD_BLUEPRINT, passBands, type Blueprint } from "@shared/assess";
import { api, fmtDateTime } from "../api";
import { useAuth } from "../auth";
import { AmountInput, Badge, Empty, Field, Loading, Modal, PageHead, copyText, useLoad, useToast } from "../ui";
import "../styles/engine.css";
import { ChangePassword } from "./Login";
import { InstallApp } from "../components/InstallApp";
import { SignatoriesSettings } from "../docs/SignatoriesSettings";
import { InviteModal, ResetModal, type AcademySetup, type Invitee } from "./academy/Academy";
import { LEARNER_STATE_LABELS, trackForLogin, type LearnerState } from "@shared/academy";
import { saMonth } from "@shared/sa-time";
import { minutesText } from "@shared/web/page-session";
import { EmailSettings } from "./EmailSettings";
import { MessagesSettings } from "./MessagesSettings";
import { ShareMessage } from "../components/ShareMessage";

type UserRow = {
  id: number;
  email: string;
  name: string;
  first_name?: string;
  surname?: string | null;
  phone?: string | null;
  role: string;
  active: boolean;
  is_owner?: boolean;
  must_change_password: boolean;
  last_login_at: string | null;
  /** the login's signatory record: designation, initials and signature for documents */
  signatory_id?: number | null;
  designation?: string | null;
  initials?: string | null;
  signature_style?: string | null;
  signature_mode?: string | null;
  /** the login's own Academy number (Settings → Logins), if it has one */
  academy_number?: string | null;
  academy_state?: LearnerState | null;
  academy_track?: string | null;
};

/** Senior Manager and Director logins: the owner's alone to add, change, switch off or reset (as in Puriflow Ops). */
const MANAGEMENT = ["senior_manager", "director"];
const isManagement = (role: string) => MANAGEMENT.includes(role);

/*
 * Settings (the owner, 7 Nov 2026: "let the view be a left panel view like how it is on desktop for settings with
 * suitable icons"): the sections down a panel on the left, the open one beside it. On a phone or tablet Settings opens
 * as the list of sections; tapping one opens it, with a way back to the list.
 */
export function Settings() {
  const { can } = useAuth();
  const tabs = [
    { id: "account", label: "My account", icon: UserRound, show: true },
    { id: "protection", label: "Data protection", icon: ShieldCheck, show: true },
    { id: "users", label: "Logins", icon: UsersRound, show: can("users.manage") },
    { id: "devices", label: "Devices", icon: MonitorSmartphone, show: can("users.manage") },
    { id: "roles", label: "Roles & assessment setup", icon: ClipboardList, show: can("assess.bank") },
    { id: "company", label: "Company & pay rules", icon: Building, show: can("settings") },
    { id: "signatories", label: "Signatories", icon: Signature, show: can("team") },
    { id: "templates", label: "Templates", icon: LayoutTemplate, show: can("settings") },
    { id: "forms", label: "Forms to send", icon: FileInput, show: can("team.edit") },
    { id: "messages", label: "Messages", icon: MessageSquareText, show: can("recruit.manage") },
    { id: "email", label: "Email", icon: Mail, show: can("settings") },
    { id: "audit", label: "Activity log", icon: ScrollText, show: can("audit.view") },
  ].filter((t) => t.show);
  // the section is in the address (/settings?tab=signatories): a link opens it even from another one, and coming back
  // to Settings finds the same one
  const [sp, setSp] = useSearchParams();
  const want = sp.get("tab");
  const open = tabs.some((t) => t.id === want);
  const tab = open ? want! : tabs[0].id;
  const narrow = () => window.matchMedia("(max-width: 1023px)").matches;
  // on a phone a section opens as a page of its own, so the browser's Back returns to the list
  const setTab = (id: string) => setSp((p) => (p.set("tab", id), p), { replace: !narrow() });
  const toList = () => setSp((p) => (p.delete("tab"), p), { replace: true });
  return (
    <div className="content settings-page" data-open={open}>
      <PageHead title="Settings" />
      <div className="settings" data-open={open}>
        <nav className="settings-nav" aria-label="Settings sections">
          {tabs.map((t) => (
            <button key={t.id} type="button" className="settings-link" aria-current={tab === t.id ? "page" : undefined} onClick={() => setTab(t.id)} data-testid={`settings-${t.id}`}>
              <t.icon size={18} aria-hidden="true" />
              <span>{t.label}</span>
              <ChevronRight className="settings-chev" size={18} aria-hidden="true" />
            </button>
          ))}
        </nav>
        <div className="settings-body">
          <button type="button" className="settings-back" onClick={toList}>
            <ChevronLeft size={18} aria-hidden="true" /> Settings
          </button>
          {tab === "account" && <Account />}
          {tab === "protection" && <DataProtection />}
          {tab === "users" && <Users />}
          {tab === "devices" && <Devices />}
          {tab === "roles" && <Roles />}
          {tab === "audit" && <Audit />}
          {tab === "company" && <CompanySettings />}
          {tab === "templates" && <Templates />}
          {tab === "signatories" && <SignatoriesSettings />}
          {tab === "forms" && <FormsSettings />}
          {tab === "email" && <EmailSettings />}
          {tab === "messages" && <MessagesSettings />}
        </div>
      </div>
    </div>
  );
}

/* Only registered devices (the owner, 4 November 2026; Ops, HR and Expansion alike): the phones and computers that may
   open HR. With the lock on, any other sees only "Sorry, you don't have access." until a one-time code from here is
   typed on it. Candidates' tests and the careers pages are never locked. */
type DevicesDto = {
  on: boolean;
  forcedOff: boolean;
  rescue: boolean;
  mayLock: boolean;
  thisDevice: number | null;
  missing: string[];
  devices: { id: number; name: string; kind: string; via: string; last_seen_at: string; registered_by: string | null; used_by: string[] }[];
  codes: { id: number; name: string; expires_at: string; made_by: string }[];
};
function Devices() {
  const toast = useToast();
  const { me } = useAuth();
  const { data, reload } = useLoad(() => api.get<DevicesDto>("/api/devices"), []);
  const [naming, setNaming] = useState<string | null>(null);
  const [made, setMade] = useState<{ code: string; name: string; expiresAt: string } | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (!data) return <Loading />;
  const howIn = (d: DevicesDto["devices"][number]) => (d.via === "code" ? `Code from ${d.registered_by ?? "a Senior Manager"}` : d.via === "rescue" ? "Emergency code" : "");
  return (
    <div className="card card-pad stack" data-testid="devices-settings">
      <h2>Devices</h2>
      {err && (
        <div className="error" role="alert">
          {err}
        </div>
      )}
      <div className="stack" style={{ gap: 6 }}>
        <b>Only registered devices</b>
        <div className="row" role="radiogroup" aria-label="Only registered devices">
          {([[false, "Off"], [true, "On"]] as const).map(([on, l]) => (
            <button
              key={l}
              type="button"
              role="radio"
              aria-checked={data.on === on}
              data-testid={`devices-lock-${l.toLowerCase()}`}
              className={`btn btn-sm${data.on === on ? " btn-primary" : ""}`}
              disabled={!data.mayLock || data.forcedOff || busy}
              onClick={() =>
                data.on !== on &&
                run(async () => {
                  await api.put("/api/devices/lock", { on });
                  reload();
                  toast(on ? "Only registered devices from now on" : "Any device may sign in");
                })
              }
            >
              {l}
            </button>
          ))}
        </div>
        {data.forcedOff && <div className="error">Off in Render (DEVICE_GATE=off).</div>}
        {data.mayLock && !data.rescue && <div className="error">No emergency code in Render (DEVICE_RESCUE_CODE).</div>}
        {data.missing.length > 0 && (
          <div data-testid="devices-missing">
            <b>No registered device yet:</b> {data.missing.join(", ")}
          </div>
        )}
      </div>
      {naming === null && !made && (
        <div>
          <button className="btn" data-testid="devices-add" onClick={() => setNaming("")}>
            <Plus size={16} /> Add a device
          </button>
        </div>
      )}
      {naming !== null && (
        <form
          className="row"
          data-testid="devices-naming"
          onSubmit={(e) => {
            e.preventDefault();
            if (naming.trim())
              void run(async () => {
                setMade(await api.post("/api/devices/codes", { name: naming.trim() }));
                setNaming(null);
                reload();
              });
          }}
        >
          <Field label="Who is it for?">
            <input className="input" data-testid="devices-name" autoFocus maxLength={80} placeholder="Thandi's phone" value={naming} onChange={(e) => setNaming(e.target.value)} />
          </Field>
          <button className="btn btn-primary" type="submit" data-testid="devices-make" disabled={busy || !naming.trim()}>
            {busy ? "Making…" : "Make code"}
          </button>
          <button className="btn" type="button" onClick={() => setNaming(null)}>
            Cancel
          </button>
        </form>
      )}
      {made && (
        <div className="stack" style={{ gap: 6 }} data-testid="devices-made">
          <b>{made.name}</b>
          <span data-testid="devices-code" style={{ fontFamily: "ui-monospace, Menlo, Consolas, monospace", fontSize: 28, fontWeight: 700, letterSpacing: ".08em" }}>
            {made.code}
          </span>
          <span className="muted">Works once, until {fmtDateTime(made.expiresAt)}.</span>
          <ShareMessage messageId="device_code" values={{ signInLink: `${location.origin}/login`, deviceCode: made.code, codeExpires: fmtDateTime(made.expiresAt), yourName: me?.name }} testId="devices-share" />
          <div className="row">
            <button className="btn" data-testid="devices-copy" onClick={() => copyText(made.code).then(() => toast("Code copied"), () => toast("Copy did not work here", true))}>
              <Copy size={16} /> Copy the code only
            </button>
            <button className="btn" data-testid="devices-done" onClick={() => setMade(null)}>
              Done
            </button>
          </div>
        </div>
      )}
      {data.codes.length > 0 && (
        <table className="tbl stackable" data-testid="devices-codes">
          <thead>
            <tr>
              <th>Codes not used yet</th>
              <th>Until</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {data.codes.map((k) => (
              <tr key={k.id}>
                <td>
                  {k.name}
                  <div className="muted">{k.made_by}</div>
                </td>
                <td>{fmtDateTime(k.expires_at)}</td>
                <td>
                  <button
                    className="btn"
                    data-testid="devices-code-cancel"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await api.post(`/api/devices/codes/${k.id}/cancel`, {});
                        reload();
                      })
                    }
                  >
                    Cancel
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <table className="tbl stackable" data-testid="devices-list">
        <thead>
          <tr>
            <th>Registered · {data.devices.length}</th>
            <th>Last used</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {data.devices.map((d) => (
            <tr key={d.id} data-testid="devices-row">
              <td>
                {d.name || d.kind || "Device"} {d.id === data.thisDevice && <Badge tone="info">This device</Badge>}
                <div className="muted">{[d.kind, d.used_by.slice(0, 3).join(", "), howIn(d)].filter(Boolean).join(" · ")}</div>
              </td>
              <td>{fmtDateTime(d.last_seen_at)}</td>
              <td>
                {removing === d.id ? (
                  <div className="row">
                    <button
                      className="btn btn-danger btn-sm"
                      data-testid="devices-remove-yes"
                      disabled={busy}
                      onClick={() =>
                        run(async () => {
                          await api.post(`/api/devices/${d.id}/remove`, {});
                          setRemoving(null);
                          reload();
                          toast(`${d.name || d.kind || "Device"} removed`);
                        })
                      }
                    >
                      Remove
                    </button>
                    <button className="btn btn-sm" onClick={() => setRemoving(null)}>
                      Keep
                    </button>
                  </div>
                ) : (
                  <button className="btn btn-sm" data-testid="devices-remove" onClick={() => setRemoving(d.id)}>
                    Remove
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Account() {
  const { me, theme, setTheme, can, refresh } = useAuth();
  const [pw, setPw] = useState(false);
  const [rename, setRename] = useState(false);
  return (
    <div className="grid grid-2">
      <div className="card card-pad stack">
        <h3>{me?.name}</h3>
        <div className="muted">
          {me?.email} · {me?.roleLabel}
        </div>
        <div className="row">
          <button className="btn" onClick={() => setPw(true)}>
            <KeyRound size={16} /> Change password
          </button>
          {can("users.manage") && (
            <button className="btn" onClick={() => setRename(true)}>
              <PenLine size={16} /> Change my name
            </button>
          )}
        </div>
        {!can("users.manage") && <div className="dim">To change your name, ask the Senior Manager.</div>}
      </div>
      <div className="card card-pad stack">
        <h3>Appearance</h3>
        <div className="seg" role="group">
          {(
            [
              ["system", "Match device", Monitor],
              ["light", "Light", Sun],
              ["dark", "Dark", Moon],
            ] as const
          ).map(([v, l, I]) => (
            <button key={v} aria-pressed={theme === v} onClick={() => setTheme(v)}>
              <I size={14} style={{ verticalAlign: -2, marginRight: 5 }} />
              {l}
            </button>
          ))}
        </div>
        <InstallApp />
      </div>
      <SignOutTime />
      {can("users.manage") && <Passkeys />}
      {pw && (
        <Modal title="Change password" onClose={() => setPw(false)}>
          <ChangePassword />
        </Modal>
      )}
      {rename && me && <RenameLogin user={{ id: me.id, name: me.name, email: me.email }} self onClose={() => setRename(false)} onDone={() => { setRename(false); refresh(); }} />}
    </div>
  );
}

/**
 * Passkeys (the owner, 7 Nov 2026: "add passkey so I don't have to always type the authorization code"): this login's
 * fingerprint, face or device PIN in place of the authorisation code. Adding one asks for the code once.
 */
type PasskeyRow = { id: number; name: string; created_at: string; last_used_at: string | null; here: boolean };
function Passkeys() {
  const toast = useToast();
  const { confirm, dialog } = useConfirm();
  const { data, reload, pending } = useLoad(() => api.get<{ passkeys: PasskeyRow[] }>("/api/passkeys"), []);
  const [adding, setAdding] = useState(false);
  const works = passkeysWork();
  const remove = async (p: PasskeyRow) => {
    if (!(await confirm({ title: `Remove the passkey "${p.name}"?`, body: "HR will ask for the authorisation code on that device again.", confirm: "Remove", danger: true }))) return;
    try {
      await api.del(`/api/passkeys/${p.id}`);
      reload();
      toast("Passkey removed");
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  return (
    <div className="card card-pad stack" data-testid="passkeys">
      <h3>Passkey</h3>
      {!data ? (
        pending
      ) : (
        <>
          {data.passkeys.length > 0 && (
            <div className="pk-list">
              {data.passkeys.map((p) => (
                <div key={p.id} className="pk-row" data-testid={`passkey-${p.id}`}>
                  <FingerprintPattern size={18} aria-hidden="true" />
                  <div className="pk-text">
                    <b>{p.name}</b>
                    <span className="dim">
                      {p.last_used_at ? `Last used ${fmtDateTime(p.last_used_at)}` : `Added ${fmtDateTime(p.created_at)}`}
                      {!p.here && " · on HR's other address"}
                    </span>
                  </div>
                  <button className="btn btn-sm btn-ghost" onClick={() => remove(p)} aria-label={`Remove the passkey ${p.name}`}>
                    Remove
                  </button>
                </div>
              ))}
            </div>
          )}
          {works ? (
            <div className="row">
              <button className="btn" onClick={() => setAdding(true)} data-testid="add-passkey">
                <FingerprintPattern size={16} /> {data.passkeys.some((p) => p.here) ? "Add another passkey" : "Add a passkey"}
              </button>
            </div>
          ) : (
            <div className="dim">This browser can't use passkeys.</div>
          )}
        </>
      )}
      {adding && (
        <AskCode
          title="Add a passkey"
          confirm="Continue"
          run={async (auth) => {
            await addPasskey(auth);
            reload();
            toast("Passkey added");
          }}
          onClose={() => setAdding(false)}
        />
      )}
      {dialog}
    </div>
  );
}

/**
 * How long without activity before this login is signed out (15 minutes to 2 hours), and, for Directors and the
 * Senior Manager, the longest anyone may choose (the owner, 25 Oct 2026).
 */
function SignOutTime() {
  const { me, can, refresh } = useAuth();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const so = me?.signOut;
  if (!so) return null;
  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      await refresh();
      toast(done);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="card card-pad stack" data-testid="sign-out-time">
      <h3>Sign out after</h3>
      <div className="seg" role="group" aria-label="Sign out after">
        {so.choices.map((m) => (
          <button
            key={m}
            aria-pressed={so.minutes === m}
            disabled={busy || m > so.max}
            onClick={() => m !== so.minutes && run(() => api.put("/api/auth/idle", { minutes: m }), `You'll be signed out after ${minutesText(m)} without activity`)}
          >
            {minutesText(m)}
          </button>
        ))}
      </div>
      {so.max < Math.max(...so.choices) && <div className="dim">Up to {minutesText(so.max)}, set by a Director.</div>}
      {can("settings") && (
        <label className="row" style={{ gap: 8 }}>
          <span className="label" style={{ margin: 0 }}>
            Longest for everyone
          </span>
          <select
            className="select"
            style={{ width: "auto" }}
            value={so.max}
            disabled={busy}
            onChange={(e) => {
              const m = Number(e.target.value);
              void run(() => api.put("/api/auth/signout-limit", { maxMinutes: m }), `No one stays signed in longer than ${minutesText(m)} without activity`);
            }}
            data-testid="sign-out-max"
          >
            {so.choices.map((m) => (
              <option key={m} value={m}>
                {minutesText(m)}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  );
}

/** Change the name a login shows (greeting, menu, activity log). The email used to sign in stays the same. */
function RenameLogin({ user, self, onClose, onDone }: { user: { id: number; name: string; email: string }; self?: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [name, setName] = useState(user.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    if (name.trim().length < 2) return setError("Enter the full name (at least 2 letters).");
    setBusy(true);
    try {
      await api.patch(`/api/users/${user.id}`, { name: name.trim() });
      toast(self ? "Your name is updated" : `Renamed to ${name.trim()}`);
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={self ? "Change my name" : `Rename ${user.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <div className="stack">
        <Field label="Full name">
          <input className="input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
        </Field>
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}

/** Everything about a login (spec §28): name, contact, role, status, and the designation and initials documents use. */
function EditLogin({ user, roles, self, onClose, onDone }: { user: UserRow; roles: Record<string, string>; self: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    firstName: user.first_name ?? user.name,
    surname: user.surname ?? "",
    email: user.email,
    phone: user.phone ?? "",
    role: user.role,
    active: user.active,
    designation: user.designation ?? "",
    initials: user.initials ?? "",
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<{ field: string; old: string | null; new: string | null; at: string; by: string | null }[] | null>(null);
  const set = (k: keyof typeof f, v: string | boolean) => setF((p) => ({ ...p, [k]: v }));
  const save = async () => {
    if (!f.firstName.trim()) return setError("Enter the first name.");
    setBusy(true);
    setError(null);
    try {
      await api.patch(`/api/users/${user.id}`, {
        firstName: f.firstName.trim(),
        surname: f.surname.trim(),
        email: f.email.trim(),
        phone: f.phone.trim(),
        ...(self ? {} : { role: f.role, active: f.active }),
        ...(f.designation.trim() || user.signatory_id ? { designation: f.designation.trim(), initials: f.initials.trim().toUpperCase() } : {}),
      });
      toast("Login saved. Every change is kept in its history.");
      onDone();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      wide
      title={self ? "My login" : `Edit ${user.name}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="grid grid-2">
          <Field label="First name">
            <input className="input" value={f.firstName} maxLength={80} onChange={(e) => set("firstName", e.target.value)} />
          </Field>
          <Field label="Surname">
            <input className="input" value={f.surname} maxLength={80} onChange={(e) => set("surname", e.target.value)} />
          </Field>
          <Field label="Email" hint="used to sign in">
            <input className="input" type="email" value={f.email} onChange={(e) => set("email", e.target.value)} />
          </Field>
          <Field label="Contact number">
            <input className="input" inputMode="tel" value={f.phone} onChange={(e) => set("phone", e.target.value)} />
          </Field>
          <Field label="Access level" hint={self ? "you can't change your own" : undefined}>
            <select className="select" value={f.role} disabled={self} onChange={(e) => set("role", e.target.value)}>
              {Object.entries(roles).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </Field>
          <label className="check" style={{ alignSelf: "end" }}>
            <input type="checkbox" checked={f.active} disabled={self} onChange={(e) => set("active", e.target.checked)} />
            <span>Active (switched-off logins can't sign in)</span>
          </label>
        </div>
        <div className="label">For documents</div>
        <div className="grid grid-2">
          <Field label="Designation" hint="e.g. Operations Director">
            <input className="input" value={f.designation} maxLength={120} onChange={(e) => set("designation", e.target.value)} />
          </Field>
          <Field label="Initials" hint="printed in document footers">
            <input className="input" value={f.initials} maxLength={6} onChange={(e) => set("initials", e.target.value.toUpperCase())} placeholder={initialsOf(f.firstName, f.surname)} />
          </Field>
        </div>
        <div className="dim">
          {user.signatory_id
            ? `Signature: ${user.signature_mode === "image" ? "uploaded picture" : "typed"}. Only ${self ? "you" : user.name} can change it.`
            : "A designation makes them a signatory."}
        </div>
        {error && <div className="callout t-bad">{error}</div>}
        {history === null ? (
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            style={{ alignSelf: "flex-start" }}
            onClick={async () => {
              try {
                setHistory((await api.get<{ changes: NonNullable<typeof history> }>(`/api/users/${user.id}/history`)).changes);
              } catch (e) {
                setError((e as Error).message);
              }
            }}
          >
            Show change history
          </button>
        ) : (
          <div className="stack" style={{ gap: 4 }}>
            <div className="label">Change history</div>
            {history.length === 0 && <div className="dim">No changes recorded yet.</div>}
            {history.map((h, i) => (
              <div key={i} className="dim">
                {fmtDateTime(h.at)} · {h.by ?? "system"} · {h.field}: {h.old || "—"} → {h.new || "—"}
              </div>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}

function Users() {
  const toast = useToast();
  const { me, refresh } = useAuth();
  const { data, reload, pending } = useLoad(() => api.get<{ users: UserRow[]; roles: Record<string, string> }>("/api/users"), []);
  const [add, setAdd] = useState(false);
  const [rename, setRename] = useState<UserRow | null>(null);
  const [temp, setTemp] = useState<{ email: string; pw: string; name?: string; phone?: string | null } | null>(null);
  const [ask, setAsk] = useState<{ title: string; confirm: string; run: (auth: Auth) => Promise<void> } | null>(null);
  const [academy, setAcademy] = useState<{ l: Invitee; setup: AcademySetup; reset: boolean } | null>(null);
  const { confirm, dialog } = useConfirm();
  if (!data) return <div className="card">{pending}</div>;
  const owner = !!me?.owner;
  const patch = async (id: number, body: Record<string, unknown>) => {
    await api.patch(`/api/users/${id}`, body);
    reload();
  };
  const tryPatch = (id: number, body: Record<string, unknown>) =>
    patch(id, body)
      .then(() => true)
      .catch((e) => (toast((e as Error).message, true), false));
  const setRole = (u: UserRow, role: string) =>
    isManagement(u.role) || isManagement(role)
      ? setAsk({ title: `Make ${u.name} ${data.roles[role]}`, confirm: "Change access", run: (auth) => patch(u.id, { role, ...auth }) })
      : tryPatch(u.id, { role }).then((ok) => ok && toast(`${u.name} is now ${data.roles[role]}`));
  const setActive = async (u: UserRow) => {
    if (isManagement(u.role))
      return setAsk({ title: `${u.active ? "Switch off" : "Switch on"} ${u.name}'s login`, confirm: u.active ? "Switch off" : "Switch on", run: (auth) => patch(u.id, { active: !u.active, ...auth }) });
    // switching off signs them out at once
    if (u.active && !(await confirm({ title: `Switch off ${u.name}'s login?`, body: "They're signed out now and can't sign in until it's switched on again.", confirm: "Switch off", danger: true })))
      return;
    if (await tryPatch(u.id, { active: !u.active })) toast(u.active ? `${u.name}'s login is switched off` : `${u.name}'s login is switched on`);
  };
  const resetPassword = (u: UserRow) =>
    setAsk({
      title: `Reset ${u.name}'s password`,
      confirm: "Reset password",
      run: async (auth) => {
        const r = await api.post<{ tempPassword: string }>(`/api/users/${u.id}/reset-password`, auth);
        setTemp({ email: u.email, pw: r.tempPassword, name: u.name, phone: u.phone ?? null });
      },
    });
  const openAcademy = async (u: UserRow) => {
    try {
      const setup = await api.get<AcademySetup & { configured: boolean; problem: string | null }>("/api/academy/setup");
      if (!setup.configured) return toast(`The Academy isn't connected yet. ${setup.problem ?? ""}`.trim(), true);
      const suggested = trackForLogin(u.role);
      setAcademy({
        l: { employeeId: null, userId: u.id, name: u.name, track: u.academy_track ?? suggested, trackSuggested: !u.academy_track && !!suggested, academyNumber: u.academy_number ?? null },
        setup,
        reset: u.academy_state === "active" || u.academy_state === "locked",
      });
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  // the owner alone changes Senior Manager and Director logins, and the owner's own
  const ownerOnlyRow = (u: UserRow) => !owner && (!!u.is_owner || isManagement(u.role));
  const roleOptions = (u: UserRow) => Object.entries(data.roles).filter(([k]) => owner || !isManagement(k) || k === u.role);
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>Who can log in</h2>
        </div>
        <button className="btn btn-primary" onClick={() => setAdd(true)}>
          <UserPlus size={16} /> Add login
        </button>
      </div>
      <table className="tbl stackable logins">
        <thead>
          <tr>
            <th>Name</th>
            <th>Access</th>
            <th>Last login</th>
            <th>Status</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {data.users.map((u) => (
            <tr key={u.id}>
              <td className="primary" data-label="Name">
                <b>{u.name}</b> {u.is_owner && <Badge tone="info">Owner</Badge>}
                <div className="dim">{[u.email, u.phone, u.designation].filter(Boolean).join(" · ")}</div>
                {u.academy_number && (
                  <div className="dim">
                    Academy {u.academy_number}
                    {u.academy_state ? ` · ${LEARNER_STATE_LABELS[u.academy_state]}` : ""}
                  </div>
                )}
              </td>
              <td data-label="Access">
                <select className="select" style={{ width: "auto" }} aria-label={`Access for ${u.name}`} value={u.role} disabled={u.id === me?.id || ownerOnlyRow(u)} onChange={(e) => setRole(u, e.target.value)}>
                  {roleOptions(u).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </td>
              <td data-label="Last login" className="dim">
                {u.last_login_at ? fmtDateTime(u.last_login_at) : "Never"}
              </td>
              <td data-label="Status">
                {!u.active ? <Badge tone="dim">Switched off</Badge> : u.must_change_password ? <Badge tone="warn">Waiting for first login</Badge> : <Badge tone="good">Active</Badge>}
              </td>
              <td className="num" data-label="">
                {/* one place for each action, so every row lines up; a blank keeps the place of one this row hasn't */}
                <div className="login-acts">
                  <button className="btn btn-sm btn-icon" onClick={() => setRename(u)} aria-label={`Edit ${u.name}`} title="Edit">
                    <PenLine size={15} aria-hidden="true" />
                    <span className="act-label">Edit</span>
                  </button>
                  {u.active && (!u.is_owner || owner) ? (
                    <button
                      className="btn btn-sm btn-icon"
                      onClick={() => openAcademy(u)}
                      data-testid={`academy-${u.id}`}
                      aria-label={`${u.academy_state === "active" || u.academy_state === "locked" ? "Academy PIN" : u.academy_number ? "Academy number" : "Academy"} for ${u.name}`}
                      title={u.academy_state === "active" || u.academy_state === "locked" ? "Academy PIN" : u.academy_number ? "Academy number" : "Academy"}
                    >
                      <GraduationCap size={15} aria-hidden="true" />
                      <span className="act-label">Academy</span>
                    </button>
                  ) : (
                    <span className="act-blank" aria-hidden="true" />
                  )}
                  {u.id !== me?.id && !ownerOnlyRow(u) ? (
                    <button className="btn btn-sm btn-icon" onClick={() => resetPassword(u)} data-testid={`reset-${u.id}`} aria-label={`Reset ${u.name}'s password`} title="Reset password">
                      <KeyRound size={15} aria-hidden="true" />
                      <span className="act-label">Reset password</span>
                    </button>
                  ) : (
                    <span className="act-blank" aria-hidden="true" />
                  )}
                  {u.id !== me?.id && !ownerOnlyRow(u) ? (
                    <button
                      className={`btn btn-sm btn-icon${u.active ? " act-off" : ""}`}
                      onClick={() => setActive(u)}
                      aria-label={`${u.active ? "Switch off" : "Switch on"} ${u.name}'s login`}
                      title={u.active ? "Switch off" : "Switch on"}
                    >
                      <Power size={15} aria-hidden="true" />
                      <span className="act-label">{u.active ? "Switch off" : "Switch on"}</span>
                    </button>
                  ) : (
                    <span className="act-blank" aria-hidden="true" />
                  )}
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {rename && (
        <EditLogin
          user={rename}
          roles={data.roles}
          self={rename.id === me?.id}
          onClose={() => setRename(null)}
          onDone={() => {
            if (rename.id === me?.id) refresh();
            setRename(null);
            reload();
          }}
        />
      )}
      {add && (
        <AddUser
          roles={Object.fromEntries(Object.entries(data.roles).filter(([k]) => owner || !isManagement(k)))}
          onClose={() => setAdd(false)}
          onDone={(email, pw, name, phone) => {
            setAdd(false);
            setTemp({ email, pw, name, phone });
            reload();
          }}
        />
      )}
      {ask && <AskCode {...ask} onClose={() => setAsk(null)} />}
      {dialog}
      {academy &&
        (academy.reset ? (
          <ResetModal l={academy.l} data={academy.setup} onClose={() => (setAcademy(null), reload())} />
        ) : (
          <InviteModal l={academy.l} data={academy.setup} onClose={() => setAcademy(null)} onDone={reload} />
        ))}
      {temp && (
        <Modal title="One-time password" onClose={() => setTemp(null)} footer={<button className="btn btn-primary" onClick={() => setTemp(null)}>Done</button>}>
          <p className="dim">It won't be shown again.</p>
          <ShareMessage
            messageId="sign_in_details"
            values={{ firstName: (temp.name ?? "").split(/\s+/)[0] || undefined, signInLink: `${location.origin}/login`, signInEmail: temp.email, oneTimePassword: temp.pw, yourName: me?.name }}
            phone={temp.phone}
            email={temp.email}
            testId="signin-share"
          />
        </Modal>
      )}
    </div>
  );
}

/**
 * The authorisation code, asked before a password reset or a Senior Manager or Director change (as in Puriflow Ops). With
 * a passkey on this device the browser asks for it at once (fingerprint, face or device PIN) and the code isn't needed;
 * the code box stays as the backup (the owner, 7 Nov 2026).
 */
function AskCode({ title, confirm, run, onClose }: { title: string; confirm: string; run: (auth: Auth) => Promise<void>; onClose: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [passkey, setPasskey] = useState<"checking" | "ready" | "none">(passkeysWork() ? "checking" : "none");
  const ready = useRef<{ options: NonNullable<Awaited<ReturnType<typeof passkeyOptions>>>; at: number } | null>(null);
  const go = async (auth: Auth) => {
    await run(auth);
    onClose();
  };
  const withCode = async () => {
    if (!code.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await go({ code });
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const withPasskey = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      // a challenge lasts five minutes on the server: an older one is asked for again
      const held = ready.current && Date.now() - ready.current.at < 4 * 60_000 ? ready.current.options : await passkeyOptions();
      ready.current = null;
      if (!held) {
        setPasskey("none");
        setBusy(false);
        return;
      }
      const proof = await passkeyProof(held);
      await go({ proof });
    } catch (e) {
      if (!passkeyCancelled(e)) setError((e as Error).message);
      setBusy(false);
    }
  };
  useEffect(() => {
    if (passkey !== "checking") return;
    let live = true;
    void passkeyOptions().then((options) => {
      if (!live) return;
      if (!options) return setPasskey("none");
      ready.current = { options, at: Date.now() };
      setPasskey("ready");
      void withPasskey();
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={withCode} disabled={busy || !code.trim()} data-testid="code-confirm">
            {confirm}
          </button>
        </>
      }
    >
      <div className="stack">
        {passkey === "ready" && (
          <button className="btn btn-primary btn-lg btn-block" onClick={withPasskey} disabled={busy} data-testid="use-passkey">
            <FingerprintPattern size={18} /> Use passkey
          </button>
        )}
        <Field label="Authorisation code">
          <input
            className="input"
            autoFocus={passkey === "none"}
            autoComplete="off"
            inputMode="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && withCode()}
            data-testid="auth-code"
          />
        </Field>
        {error && <div className="callout t-bad">{error}</div>}
      </div>
    </Modal>
  );
}

function AddUser({ roles, onClose, onDone }: { roles: Record<string, string>; onClose: () => void; onDone: (email: string, pw: string, name: string, phone: string) => void }) {
  const [name, setName] = useState("");
  const [surname, setSurname] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("hr_manager");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // a Senior Manager or Director login needs the authorisation code, or a passkey in its place
  const [asking, setAsking] = useState(false);
  const create = async (auth: Auth = {}) => {
    const r = await api.post<{ tempPassword: string }>("/api/users", { firstName: name.trim(), surname: surname.trim(), phone: phone.trim(), email, role, ...(isManagement(role) ? auth : {}) });
    onDone(email, r.tempPassword, name, phone);
  };
  const submit = async () => {
    if (busy) return;
    if (isManagement(role)) return setAsking(true);
    setBusy(true);
    try {
      await create();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Add login"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? "Creating…" : "Create login"}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="grid grid-2">
          <Field label="First name">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Surname">
            <input className="input" value={surname} onChange={(e) => setSurname(e.target.value)} />
          </Field>
        </div>
        <Field label="Contact number" hint="optional">
          <input className="input" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
        </Field>
        <Field label="Email">
          <input className="input" type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Access level">
          <select className="select" value={role} onChange={(e) => setRole(e.target.value)}>
            {Object.entries(roles).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </Field>
        {error && <div className="callout t-bad">{error}</div>}
      </div>
      {asking && <AskCode title={`Add ${name.trim() || "this"} as ${roles[role]}`} confirm="Create login" run={create} onClose={() => setAsking(false)} />}
    </Modal>
  );
}

type RoleRow = {
  id: number;
  slug: string;
  title: string;
  department: string | null;
  active: boolean;
  blueprint: Blueprint;
  question_count: number;
  own_count: number;
  general_count: number;
  by_section: Partial<Record<string, number>> | null;
  shortfall: { section: string; title: string; need: number; have: number }[];
};

const BAND_ROWS = [
  { k: "strong", label: "Strong candidate from", c: "var(--leaf)" },
  { k: "recommended", label: "Recommended from", c: "var(--good-fg)" },
  { k: "consider", label: "Consider from", c: "var(--info-fg)" },
  { k: "review", label: "Needs further review from", c: "var(--warn-fg)" },
] as const;

/** The score scale split into the recommendation bands, as a bar. */
function BandBar({ pass }: { pass: Blueprint["pass"] }) {
  const b = passBands(pass);
  const segs = [
    { w: b.review, c: "var(--bad-fg)", l: `Not recommended below ${b.review}%` },
    { w: b.consider - b.review, c: "var(--warn-fg)", l: `Needs further review ${b.review}%+` },
    { w: b.recommended - b.consider, c: "var(--info-fg)", l: `Consider ${b.consider}%+` },
    { w: b.strong - b.recommended, c: "var(--good-fg)", l: `Recommended ${b.recommended}%+` },
    { w: 100 - b.strong, c: "var(--leaf)", l: `Strong ${b.strong}%+` },
  ];
  return (
    <div>
      <div className="band-bar" role="img" aria-label={segs.map((x) => x.l).join(", ")}>
        {segs.map((x, i) => (
          <i key={i} style={{ width: `${Math.max(0, x.w)}%`, background: x.c }} />
        ))}
      </div>
      <div className="band-legend">
        {segs
          .slice()
          .reverse()
          .map((x) => (
            <span key={x.l} style={{ ["--c" as string]: x.c }}>
              {x.l}
            </span>
          ))}
      </div>
    </div>
  );
}

function Roles() {
  const { data, error, reload } = useLoad(() => api.get<{ roles: RoleRow[] }>("/api/roles"), []);
  const [edit, setEdit] = useState<RoleRow | null>(null);
  const [adding, setAdding] = useState(false);
  if (error) return <div className="callout t-bad">{error}</div>;
  if (!data) return <Loading />;
  // the bands most positions share are said once, above the list; a position with its own shows them in its row
  const bandsOf = (r: RoleRow) => JSON.stringify(passBands(r.blueprint.pass));
  const tally = new Map<string, number>();
  for (const r of data.roles) tally.set(bandsOf(r), (tally.get(bandsOf(r)) ?? 0) + 1);
  const common = [...tally.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const shared = common ? (JSON.parse(common) as ReturnType<typeof passBands>) : null;
  const bandText = (b: ReturnType<typeof passBands>) =>
    `Strong ${b.strong}% · Recommended ${b.recommended}% · Consider ${b.consider}% · Review ${b.review}% · Strong also needs ${b.scenarioMin}% on written scenarios`;
  return (
    <div className="card">
      <div className="card-head" style={{ flexWrap: "wrap" }}>
        <div>
          <h2>Positions</h2>
          {shared && <div className="dim">{bandText(shared)}</div>}
        </div>
        <button className="btn btn-primary" onClick={() => setAdding(true)}>
          <Plus size={16} /> New position
        </button>
      </div>
      {!data.roles.length ? (
        <Empty title="No positions yet" />
      ) : (
        <table className="tbl stackable">
          <thead>
            <tr>
              <th>Position</th>
              <th>Assessment</th>
              <th className="num">Questions</th>
              <th>
                <span className="sr-only">Edit</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.roles.map((r) => {
              const b = passBands(r.blueprint.pass);
              const warn = !r.question_count ? "No questions yet" : r.shortfall.length ? "Not enough for a full assessment" : !r.own_count ? "General questions only" : null;
              return (
                <tr key={r.id}>
                  {/* one block per cell, so the stacked phone layout keeps the label on the left and the value together */}
                  <td className="primary" data-label="Position">
                    <div>
                      <b>{r.title}</b>
                      <div className="dim" style={{ fontWeight: 400, fontSize: 13 }}>
                        {r.department || "No department"}
                        {!r.active && " · closed for assessments"}
                      </div>
                      {bandsOf(r) !== common && (
                        <div className="dim" style={{ fontWeight: 400, fontSize: 13 }}>
                          Own bands: {bandText(b)}
                        </div>
                      )}
                    </div>
                  </td>
                  <td data-label="Assessment">
                    <div>
                      {r.blueprint.sections.reduce((n, s) => n + s.count, 0)} questions · {r.blueprint.durationMin} min
                      <div className="dim">
                        {r.blueprint.sections
                          .filter((s) => s.count > 0)
                          .map((s) => `${s.count} ${s.title.split(/[\s&]/)[0].toLowerCase()}`)
                          .join(" · ")}
                      </div>
                    </div>
                  </td>
                  <td data-label="Questions" className="num tabular">
                    <div>
                      {r.question_count}
                      <div className="dim">
                        {r.own_count} own · {r.general_count} general
                      </div>
                      {warn && (
                        <div style={{ marginTop: 4 }}>
                          <Badge tone="warn">
                            <AlertTriangle size={11} /> {warn}
                          </Badge>
                          {!!r.shortfall.length && r.question_count > 0 && <div className="dim">{r.shortfall.map((x) => `${x.title}: ${x.have} of ${x.need}`).join(" · ")}</div>}
                        </div>
                      )}
                    </div>
                  </td>
                  <td className="num">
                    <button className="btn btn-sm" onClick={() => setEdit(r)} aria-label={`Edit assessment setup for ${r.title}`}>
                      Edit
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {edit && (
        <RoleEditor
          role={edit}
          onClose={() => setEdit(null)}
          onSaved={() => {
            setEdit(null);
            reload();
          }}
        />
      )}
      {adding && (
        <NewRole
          roles={data.roles}
          onClose={() => setAdding(false)}
          onCreated={async (id) => {
            setAdding(false);
            const fresh = await api.get<{ roles: RoleRow[] }>("/api/roles").catch(() => null);
            reload();
            const r = fresh?.roles.find((x) => x.id === id);
            if (r) setEdit(r);
          }}
        />
      )}
    </div>
  );
}

function NewRole({ roles, onClose, onCreated }: { roles: RoleRow[]; onClose: () => void; onCreated: (id: number) => void }) {
  const toast = useToast();
  const [title, setTitle] = useState("");
  const [department, setDepartment] = useState("");
  const [base, setBase] = useState("standard");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const departments = Array.from(new Set(roles.map((r) => r.department).filter((d): d is string => !!d))).sort();
  const submit = async () => {
    if (title.trim().length < 2) return setError("Give the position a title.");
    const copy = roles.find((r) => String(r.id) === base);
    const blueprint = copy ? copy.blueprint : base === "hands-on" ? HANDS_ON_BLUEPRINT : STANDARD_BLUEPRINT;
    setBusy(true);
    setError(null);
    try {
      const r = await api.post<{ id: number }>("/api/roles", { title: title.trim(), department: department.trim() || undefined, blueprint });
      toast(`${title.trim()} added. Check its assessment setup, then add its own questions in the Question bank.`);
      onCreated(r.id);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="New position"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            {busy ? "Adding…" : "Add position"}
          </button>
        </>
      }
    >
      <div className="stack">
        <Field label="Position title">
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Store Manager" />
        </Field>
        <Field label="Department" hint="optional">
          <input className="input" list="role-departments" value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="e.g. Retail" />
          <datalist id="role-departments">
            {departments.map((d) => (
              <option key={d} value={d} />
            ))}
          </datalist>
        </Field>
        <Field label="Start the assessment setup from">
          <select className="select" value={base} onChange={(e) => setBase(e.target.value)}>
            <option value="standard">Standard: 40 questions, mostly written scenarios</option>
            <option value="hands-on">Hands-on role: more quick checks, fewer scenarios</option>
            {roles.map((r) => (
              <option key={r.id} value={String(r.id)}>
                Copy of {r.title}
              </option>
            ))}
          </select>
        </Field>
        <div className="dim">Uses the general questions until it has its own.</div>
        {error && (
          <div className="callout t-bad" role="alert">
            {error}
          </div>
        )}
      </div>
    </Modal>
  );
}

function RoleEditor({ role, onClose, onSaved }: { role: RoleRow; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [bp, setBp] = useState<Blueprint>(() => {
    const c = JSON.parse(JSON.stringify(role.blueprint)) as typeof role.blueprint;
    return { ...c, pass: { ...c.pass, ...passBands(c.pass) } };
  });
  const [title, setTitle] = useState(role.title);
  const [department, setDepartment] = useState(role.department ?? "");
  const [active, setActive] = useState(role.active);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const weightSum = bp.sections.reduce((n, s) => n + s.weight, 0);
  const bands = passBands(bp.pass);
  const save = async () => {
    if (title.trim().length < 2) return setError("Give the position a title.");
    if (weightSum !== 100) return setError(`Section weights add up to ${weightSum}%. They must add up to 100%.`);
    if (!(bands.strong >= bands.recommended && bands.recommended >= bands.consider && bands.consider >= bands.review))
      return setError("The bands must go down in order: Strong, then Recommended, then Consider, then Needs further review.");
    if (bp.sections.every((s) => s.count === 0)) return setError("The assessment needs at least one question.");
    setBusy(true);
    setError(null);
    try {
      await api.put(`/api/roles/${role.id}`, {
        title: title.trim(),
        department: department.trim(),
        active,
        blueprint: bp,
        // as this window showed it: a change someone made meanwhile is never overwritten
        was: { title: role.title, department: role.department, active: role.active, blueprint: role.blueprint },
      });
      toast(`Assessment setup saved for ${title.trim()}`);
      onSaved();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };
  const num = (v: string) => Math.max(0, Number(v) || 0);
  const pct = (v: string) => Math.min(100, num(v));
  const setPass = (k: string, v: number) => setBp({ ...bp, pass: { ...bp.pass, [k]: v } });
  return (
    <Modal
      wide
      title={`Assessment setup: ${role.title}`}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="grid grid-2">
          <Field label="Position title">
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Department">
            <input className="input" value={department} onChange={(e) => setDepartment(e.target.value)} placeholder="e.g. Operations" />
          </Field>
        </div>
        <div className="grid grid-3">
          <Field label="Time allowed (minutes)">
            <input className="input" type="number" min={10} max={240} value={bp.durationMin} onChange={(e) => setBp({ ...bp, durationMin: num(e.target.value) })} />
          </Field>
          <Field label="Warnings before auto-submit">
            <input className="input" type="number" min={1} max={20} value={bp.maxViolations} onChange={(e) => setBp({ ...bp, maxViolations: num(e.target.value) })} />
          </Field>
          <Field label="Remote code valid (hours)">
            <input className="input" type="number" min={1} max={720} value={bp.remoteExpiryHours} onChange={(e) => setBp({ ...bp, remoteExpiryHours: num(e.target.value) })} />
          </Field>
        </div>
        <div>
          <div className="label" style={{ marginBottom: 4 }}>
            Sections
          </div>
          <table className="sec-edit">
            <thead>
              <tr>
                <th>Section</th>
                <th>Questions</th>
                <th>Counts for (%)</th>
                <th>Suggested minutes</th>
              </tr>
            </thead>
            <tbody>
              {bp.sections.map((s, i) => {
                const have = role.by_section?.[s.section] ?? 0;
                return (
                  <tr key={s.section}>
                    <td>
                      {s.title}
                      <div className="dim">{have < s.count ? <span style={{ color: "var(--warn-fg)" }}>Only {have} in the bank</span> : `${have} in the bank`}</div>
                    </td>
                    {(
                      [
                        ["count", "Questions"],
                        ["weight", "Counts for (%)"],
                        ["suggestedMin", "Suggested minutes"],
                      ] as const
                    ).map(([k, l]) => (
                      <td key={k} data-label={l}>
                        <input
                          className="input"
                          type="number"
                          min={0}
                          aria-label={`${s.title}: ${l}`}
                          value={s[k]}
                          onChange={(e) => setBp({ ...bp, sections: bp.sections.map((x, j) => (j === i ? { ...x, [k]: num(e.target.value) } : x)) })}
                        />
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="dim" style={{ marginTop: 6, color: weightSum !== 100 ? "var(--bad-fg)" : undefined }}>
            Total: {bp.sections.reduce((n, s) => n + s.count, 0)} questions · weights {weightSum}%{weightSum !== 100 ? " (must be 100%)" : ""} · suggested{" "}
            {bp.sections.reduce((n, s) => n + s.suggestedMin, 0)} of {bp.durationMin} minutes
          </div>
        </div>
        <div>
          <div className="label" style={{ marginBottom: 4 }}>
            Recommendation bands (overall score)
          </div>
          <div className="bands">
            {BAND_ROWS.map((r) => (
              <Field key={r.k} label={`${r.label} (%)`}>
                <input className="input" type="number" min={0} max={100} value={bands[r.k]} onChange={(e) => setPass(r.k, pct(e.target.value))} />
              </Field>
            ))}
            <Field label="Strong also needs on scenarios (%)">
              <input className="input" type="number" min={0} max={100} value={bands.scenarioMin} onChange={(e) => setPass("scenarioMin", pct(e.target.value))} />
            </Field>
          </div>
          <div style={{ marginTop: 10 }}>
            <BandBar pass={bp.pass} />
          </div>
          <div className="dim" style={{ marginTop: 6 }}>
            A knock-out answer caps the suggestion at Needs further review.
          </div>
        </div>
        <label className="check">
          <input type="checkbox" checked={active} onChange={(e) => setActive(e.target.checked)} /> Position is open for assessments
        </label>
        {error && (
          <div className="callout t-bad" role="alert">
            {error}
          </div>
        )}
      </div>
    </Modal>
  );
}

type AuditEntry = { id: number; at: string; action: string; entity: string | null; entity_id: string | null; user_name: string | null; actor: string | null; label: string | null };

// Plain words for the logged actions; anything not listed is shown from its code ("candidate.note_added" → "note added").
const AUDIT_AREA: Record<string, string> = {
  candidate: "Candidates",
  test: "Assessments",
  template: "Templates",
  interview: "Interviews",
  reference: "References",
  vacancy: "Vacancies",
  employee: "Employees",
  contract: "Contracts",
  letter: "Letters",
  leave: "Leave",
  pay: "Pay",
  document: "Documents",
  question: "Question bank",
  role: "Roles",
  user: "Logins",
  password: "Passwords",
  login: "Sign-in",
  settings: "Settings",
  demo: "Sample data",
  elara: "Elara",
  ai: "AI",
};
const AUDIT_WORDS: Record<string, string> = {
  "candidate.viewed_sensitive": "viewed the ID number",
  "employee.viewed_sensitive": "viewed protected details",
  "contract.viewed_sensitive": "viewed protected contract details",
  "document.viewed_sensitive": "opened a protected document",
  "elara.viewed_sensitive": "asked Elara for protected details",
  "letter.values_viewed": "viewed protected letter details",
  "pay.viewed": "opened the Pay page",
  "test.issued": "sent an assessment",
  "test.confirmed": "confirmed the assessment result",
  "test.unconfirmed": "reopened the assessment result",
  "candidate.updated": "updated the candidate",
  "login.failed": "failed sign-in",
};
const auditWhat = (action: string) => AUDIT_WORDS[action] ?? (action.split(".").slice(1).join(" ").replace(/_/g, " ") || action);

/** Where an entry's record lives in the app, when it has a page. */
function auditLink(e: AuditEntry): string | null {
  if (!e.entity_id) return null;
  const id = e.entity_id;
  switch (e.entity) {
    case "candidate":
      return `/candidates/${id}`;
    case "employee":
      return `/team/${id}`;
    case "vacancy":
      return `/vacancies/${id}`;
    case "attempt":
      return `/tests/${id}`;
    case "interview":
      return `/interviews/${id}`;
    case "contract":
      return `/contracts/${id}`;
    case "assessment_template":
      return `/assessments/templates/${id}`;
    default:
      return null;
  }
}
function auditRecord(e: AuditEntry) {
  if (e.entity === "pay" && e.entity_id && /^\d{4}-\d{2}$/.test(e.entity_id))
    return `Pay for ${new Date(e.entity_id + "-01T12:00:00").toLocaleDateString("en-ZA", { month: "long", year: "numeric" })}`;
  if (e.label) return e.entity === "attempt" ? `Assessment: ${e.label}` : e.entity === "interview" ? `Interview: ${e.label}` : e.label;
  if (!e.entity) return "";
  return e.entity_id ? `${e.entity.replace(/_/g, " ")} #${e.entity_id} (removed)` : e.entity.replace(/_/g, " ");
}

/** Repeats of the same thing by the same person on the same record and day become one line with a count. */
export function groupAudit(entries: AuditEntry[]) {
  const out: (AuditEntry & { times: number })[] = [];
  for (const e of entries) {
    const last = out[out.length - 1];
    if (
      last &&
      last.action === e.action &&
      last.entity === e.entity &&
      last.entity_id === e.entity_id &&
      (last.user_name ?? last.actor) === (e.user_name ?? e.actor) &&
      new Date(last.at).toDateString() === new Date(e.at).toDateString()
    )
      last.times++;
    else out.push({ ...e, times: 1 });
  }
  return out;
}

function Audit() {
  const [f, setF] = useState({ user: "", area: "", kind: "changes", from: "", to: "", q: "" });
  const [search, setSearch] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => setF((x) => (x.q === search.trim() ? x : { ...x, q: search.trim() })), 300);
    return () => window.clearTimeout(t);
  }, [search]);
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString();
  const { data, pending } = useLoad(
    () => api.get<{ entries: AuditEntry[]; people: { id: number; name: string }[]; areas: string[] }>(`/api/audit?${qs}`),
    [qs],
  );
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const rows = data ? groupAudit(data.entries) : [];
  const filtered = !!(f.user || f.area || f.from || f.to || f.q || f.kind !== "changes");
  // the newest 50 first, more on request: 300 rows on one page was a long scroll
  const [shown, setShown] = useState(50);
  useEffect(() => setShown(50), [qs]);
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>Activity log</h2>
        </div>
      </div>
      <div className="qb-filters" role="search" aria-label="Filter the activity log">
        <div className="search">
          <Search size={16} />
          <input className="input" placeholder="Search a name or record" aria-label="Search the activity log" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        <select className="select" aria-label="Show" value={f.kind} onChange={(e) => set("kind", e.target.value)}>
          <option value="changes">Changes</option>
          <option value="sensitive">Views of protected details</option>
          <option value="all">Everything, including page views</option>
        </select>
        <select className="select" aria-label="Person" value={f.user} onChange={(e) => set("user", e.target.value)}>
          <option value="">Everyone</option>
          {(data?.people ?? []).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value="system">The system and candidates</option>
        </select>
        <select className="select" aria-label="Area" value={f.area} onChange={(e) => set("area", e.target.value)}>
          <option value="">Every area</option>
          {(data?.areas ?? []).map((a) => (
            <option key={a} value={a}>
              {AUDIT_AREA[a] ?? a}
            </option>
          ))}
        </select>
        <label className="row" style={{ gap: 6 }}>
          <span className="dim">From</span>
          <input className="input" type="date" style={{ width: "auto", minHeight: 36 }} value={f.from} onChange={(e) => set("from", e.target.value)} aria-label="From date" />
        </label>
        <label className="row" style={{ gap: 6 }}>
          <span className="dim">to</span>
          <input className="input" type="date" style={{ width: "auto", minHeight: 36 }} value={f.to} onChange={(e) => set("to", e.target.value)} aria-label="To date" />
        </label>
        {filtered && (
          <button
            className="btn btn-sm btn-ghost"
            onClick={() => {
              setSearch("");
              setF({ user: "", area: "", kind: "changes", from: "", to: "", q: "" });
            }}
          >
            Clear filters
          </button>
        )}
      </div>
      {!data ? (
        pending
      ) : !rows.length ? (
        <Empty title={filtered ? "Nothing matches these filters" : "Nothing logged yet"} />
      ) : (
        <table className="tbl stackable">
          <thead>
            <tr>
              <th>When</th>
              <th>Who</th>
              <th>What</th>
              <th>Record</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, shown).map((e) => {
              const link = auditLink(e);
              const record = auditRecord(e);
              return (
                <tr key={e.id}>
                  <td data-label="When" className="dim nowrap">
                    {fmtDateTime(e.at)}
                  </td>
                  <td data-label="Who">{e.user_name ?? (e.actor?.startsWith("candidate:") ? "Candidate" : e.actor) ?? "System"}</td>
                  <td data-label="What">
                    <span className="dim">{AUDIT_AREA[e.action.split(".")[0]] ?? e.action.split(".")[0]} · </span>
                    {auditWhat(e.action)}
                    {e.times > 1 && <span className="dim"> ×{e.times}</span>}
                  </td>
                  <td data-label="Record">{link && record ? <Link to={link}>{record}</Link> : <span className="dim">{record}</span>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {data && rows.length > shown && (
        <div className="card-body row" style={{ justifyContent: "center" }}>
          <button className="btn btn-sm" onClick={() => setShown((n) => n + 100)}>
            Show more ({rows.length - shown})
          </button>
        </div>
      )}
      {data && rows.length > 0 && rows.length <= shown && data.entries.length >= 300 && (
        <div className="card-body dim">The latest 300. Choose dates to see older activity.</div>
      )}
    </div>
  );
}

type PayRules = { uifCeiling: number; uifRate: number; sdlEnabled: boolean; sdlRate: number };

/** Only what was changed, with what the screen showed for it: the server refuses it if someone changed the same thing meanwhile. */
function changesFrom<T extends Record<string, unknown>>(base: T, now: T) {
  const set: Partial<T> = {};
  const was: Partial<T> = {};
  for (const k of Object.keys(now) as (keyof T)[])
    if ((now[k] ?? "") !== (base[k] ?? "")) {
      set[k] = now[k];
      was[k] = base[k];
    }
  return { set, was };
}

function CompanySettings() {
  const toast = useToast();
  // `base`: the values as loaded or last saved
  const { data: c, setData: setC, pending: cPending } = useLoad(
    () => api.get<{ company: Record<string, string> }>("/api/settings/company").then((r) => ({ company: r.company, base: r.company })),
    [],
  );
  // who signs letters for Puriflow, from Settings › Signatories (the owner, 21 Nov 2026: one configured profile)
  const { data: signerList } = useLoad(() => api.get<{ signatories: { id: number; name: string; designation: string; active: boolean }[] }>("/api/docs/signatories").catch(() => ({ signatories: [] })), []);
  const { data: p, setData: setP, pending: pPending } = useLoad(
    () => api.get<{ settings: PayRules }>(`/api/pay?period=${saMonth()}`).then((r) => ({ settings: r.settings, base: r.settings })),
    [],
  );
  if (!c) return cPending;
  if (!p) return pPending;
  const co = c.company;
  const setCo = (k: string, v: string) => setC({ ...c, company: { ...co, [k]: v } });
  const ps = p.settings;
  const setPs = (next: PayRules) => setP({ ...p, settings: next });
  const saveCo = () =>
    api.put<{ company: Record<string, string> }>("/api/settings/company", changesFrom(c.base, co)).then(
      (r) => {
        setC({ company: r.company, base: r.company });
        toast("Saved");
      },
      (e) => toast(e.message, true),
    );
  const savePs = () =>
    api.put<{ settings: PayRules }>("/api/settings/payroll", changesFrom(p.base, ps)).then(
      (r) => {
        setP({ settings: r.settings, base: r.settings });
        toast("Saved");
      },
      (e) => toast(e.message, true),
    );
  return (
    <div className="grid grid-2" style={{ alignItems: "start" }}>
      <div className="card card-pad stack">
        <h3>Letters & contracts</h3>
        <Field label="Signs letters for Puriflow">
          <select className="select" value={co.signatoryId ?? ""} onChange={(e) => setCo("signatoryId", e.target.value)} data-testid="co-signatory">
            <option value="">Whoever prepares the letter</option>
            {(signerList?.signatories ?? [])
              .filter((x) => x.active)
              .map((x) => (
                <option key={x.id} value={String(x.id)}>
                  {x.name}
                  {x.designation ? `, ${x.designation}` : ""}
                </option>
              ))}
          </select>
        </Field>
        <Field label="Reporting to (usual manager)">
          <input className="input" value={co.reportingManager ?? ""} onChange={(e) => setCo("reportingManager", e.target.value)} placeholder="Name, title" data-testid="co-manager" />
        </Field>
        <Field label="Usual branch">
          <input className="input" value={co.defaultBranch ?? ""} onChange={(e) => setCo("defaultBranch", e.target.value)} list="co-branches" data-testid="co-branch" />
          <datalist id="co-branches">
            <option value="Fourways" />
            <option value="Ferndale/Bryanston" />
            <option value="Both stores" />
          </datalist>
        </Field>
        <Field label="Usual working days and hours">
          <input className="input" value={co.defaultHours ?? ""} onChange={(e) => setCo("defaultHours", e.target.value)} />
        </Field>
        <Field label="Usual ordinary hours per week">
          <input className="input" value={co.defaultWeeklyHours ?? ""} onChange={(e) => setCo("defaultWeeklyHours", e.target.value)} />
        </Field>
        <Field label="Contracts signed at">
          <input className="input" value={co.place ?? ""} onChange={(e) => setCo("place", e.target.value)} />
        </Field>
        <button
          className="btn btn-primary"
          style={{ alignSelf: "flex-start" }}
          onClick={saveCo}
        >
          Save
        </button>
      </div>
      <div className="card card-pad stack">
        <h3>Pay rules</h3>
        <Field label="UIF earnings ceiling per month (R)" hint="set by the Minister; check each year">
          <AmountInput value={ps.uifCeiling} onValue={(n) => setPs({ ...ps, uifCeiling: n ?? 0 })} />
        </Field>
        <Field label="UIF rate, each side (%)">
          <AmountInput value={Math.round(ps.uifRate * 1e6) / 1e4} onValue={(n) => setPs({ ...ps, uifRate: (n ?? 0) / 100 })} />
        </Field>
        <label className="check">
          <input type="checkbox" checked={ps.sdlEnabled} onChange={(e) => setPs({ ...ps, sdlEnabled: e.target.checked })} />
          <span>Pay SDL (1% of payroll) — required once the yearly payroll is over R500,000</span>
        </label>
        <button
          className="btn btn-primary"
          style={{ alignSelf: "flex-start" }}
          onClick={savePs}
        >
          Save
        </button>
      </div>
      <PayRates />
    </div>
  );
}

type Wage = { from: string; hourly: number };
type Threshold = { from: string; under65: number; from65: number; from75: number };

/** The national minimum wage and the tax threshold by the date each applies from (End Probation Early uses them). */
function PayRates() {
  const toast = useToast();
  const { data, setData, pending } = useLoad(() => api.get<{ minimumWages: Wage[]; taxThresholds: Threshold[] }>("/api/settings/pay-rates"), []);
  if (!data) return pending;
  const setW = (i: number, patch: Partial<Wage>) => setData({ ...data, minimumWages: data.minimumWages.map((w, j) => (j === i ? { ...w, ...patch } : w)) });
  const setT = (i: number, patch: Partial<Threshold>) => setData({ ...data, taxThresholds: data.taxThresholds.map((t, j) => (j === i ? { ...t, ...patch } : t)) });
  const save = () =>
    api.put<{ minimumWages: Wage[]; taxThresholds: Threshold[] }>("/api/settings/pay-rates", data).then(
      (r) => {
        setData(r);
        toast("Saved");
      },
      (e) => toast(e.message, true),
    );
  const num = (v: number, on: (n: number) => void, label: string) => <input className="input" type="number" min={0} step="0.01" aria-label={label} value={v || ""} onChange={(e) => on(+e.target.value || 0)} style={{ minWidth: 0 }} />;
  return (
    <div className="card card-pad stack" data-testid="pay-rates">
      <h3>Minimum wage and tax threshold</h3>
      <div className="dim">Add each new rate from the date it applies; past periods keep theirs.</div>
      <b>National minimum wage (R per hour)</b>
      {data.minimumWages.map((w, i) => (
        <div key={i} style={{ display: "grid", gridTemplateColumns: "1fr 1fr auto", gap: 6 }}>
          <input className="input" type="date" aria-label="From" value={w.from} onChange={(e) => setW(i, { from: e.target.value })} />
          {num(w.hourly, (n) => setW(i, { hourly: n }), "Rand per hour")}
          <button className="btn btn-ghost btn-sm" aria-label="Remove" onClick={() => setData({ ...data, minimumWages: data.minimumWages.filter((_, j) => j !== i) })}>
            <Trash2 size={14} />
          </button>
        </div>
      ))}
      <button className="btn btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => setData({ ...data, minimumWages: [...data.minimumWages, { from: "", hourly: 0 }] })}>
        <Plus size={14} /> Add minimum wage
      </button>
      <b>Tax threshold a year (R): under 65 · 65 to 74 · 75 and older</b>
      {data.taxThresholds.map((t, i) => (
        <div key={i} style={{ display: "grid", gridTemplateColumns: "1.2fr 1fr 1fr 1fr auto", gap: 6 }}>
          <input className="input" type="date" aria-label="Tax year from" value={t.from} onChange={(e) => setT(i, { from: e.target.value })} />
          {num(t.under65, (n) => setT(i, { under65: n }), "Under 65")}
          {num(t.from65, (n) => setT(i, { from65: n }), "65 to 74")}
          {num(t.from75, (n) => setT(i, { from75: n }), "75 and older")}
          <button className="btn btn-ghost btn-sm" aria-label="Remove" onClick={() => setData({ ...data, taxThresholds: data.taxThresholds.filter((_, j) => j !== i) })}>
            <Trash2 size={14} />
          </button>
        </div>
      ))}
      <button className="btn btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => setData({ ...data, taxThresholds: [...data.taxThresholds, { from: "", under65: 0, from65: 0, from75: 0 }] })}>
        <Plus size={14} /> Add tax year
      </button>
      <button className="btn btn-primary" style={{ alignSelf: "flex-start" }} onClick={save}>
        Save
      </button>
    </div>
  );
}

/** Settings › Templates: the same list as Document templates (Word templates and the forms' wording). */
function Templates() {
  return <TemplatesList />;
}

// ---------------------------------------------------------------- data protection

type ProtectionInfo = {
  unlockRoles: string[];
  unlockMinutes: number;
  retention?: { unsuccessfulMonths: number; keptOnFileMonths: number };
  isOwner: boolean;
  owner: {
    limits: { min: number; max: number };
    keySet: boolean;
    adminPasswordSet: boolean;
    recent: { at: string; who: string; what: string; about: string | null }[];
  } | null;
};


/** How protected details are kept. Everyone sees the short version; only the owner changes it and sees who looked. */
function DataProtection() {
  const toast = useToast();
  const { refresh } = useAuth();
  const { data, reload } = useLoad(() => api.get<ProtectionInfo>("/api/auth/protected"), []);
  const [minutes, setMinutes] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [allRecent, setAllRecent] = useState(false);
  if (!data) return <Loading />;
  const o = data.owner;
  const m = minutes ?? data.unlockMinutes;
  const choices = o ? [...new Set([5, 10, 15, 20, 30, 45, 60, data.unlockMinutes])].filter((x) => x >= o.limits.min && x <= o.limits.max).sort((a, b) => a - b) : [];
  const save = async () => {
    setBusy(true);
    try {
      await api.put("/api/auth/protected/settings", { unlockMinutes: m });
      await refresh();
      toast(`An unlock now lasts ${m} minutes`);
      setMinutes(null);
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  const lockAll = async () => {
    if (!confirm("Lock protected details for everyone now? Anyone who unlocked them (you too) must enter their password again.")) return;
    setBusy(true);
    try {
      const r = await api.post<{ sessions: number }>("/api/auth/protected/lock-all");
      await refresh();
      window.dispatchEvent(new Event("phr:protected"));
      toast(r.sessions ? `Locked for everyone (${r.sessions} unlocked session${r.sessions === 1 ? "" : "s"})` : "Locked for everyone");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid grid-2" style={{ alignItems: "start" }}>
      <div className="card card-pad stack">
        <h3>
          <ShieldCheck size={17} style={{ verticalAlign: -3, marginRight: 6 }} />
          Protected details
        </h3>
        <div>All personal details are encrypted. An unlock lasts {data.unlockMinutes} minutes.</div>
        {data.retention && (
          <div>
            Unsuccessful applicants, and applicants left waiting on a closed vacancy, are anonymised {data.retention.unsuccessfulMonths} months after
            their last activity; those who asked to be kept on file, {data.retention.keptOnFileMonths} months after they agreed.
          </div>
        )}
      </div>
      {o && (
        <div className="card card-pad stack">
          <h3>Owner</h3>
          {!o.keySet && (
            <div className="callout t-bad">
              <b>The encryption key isn't set on the server.</b> Add DATA_KEY in Render before real details are entered.
            </div>
          )}
          {o.adminPasswordSet && (
            <div className="callout t-warn">
              <b>ADMIN_PASSWORD is still set in Render.</b> Remove it under puriflow-hr → Environment.
            </div>
          )}
          <div className="label">How long an unlock lasts</div>
          <div className="row" style={{ gap: 8 }}>
            <select className="select" style={{ width: "auto" }} value={m} onChange={(e) => setMinutes(Number(e.target.value))} aria-label="Unlock lasts (minutes)">
              {choices.map((x) => (
                <option key={x} value={x}>
                  {x} minutes
                </option>
              ))}
            </select>
            <button className="btn btn-primary" onClick={save} disabled={busy || m === data.unlockMinutes}>
              Save
            </button>
          </div>
          <button className="btn btn-danger" style={{ alignSelf: "flex-start" }} onClick={lockAll} disabled={busy}>
            <Lock size={15} /> Lock everyone now
          </button>
        </div>
      )}
      {o && (
        <div className="card" style={{ gridColumn: "1 / -1" }}>
          <div className="card-head">
            <h2>Recent unlocks and protected views</h2>
            {o.recent.length > 6 && (
              <button className="btn btn-sm btn-ghost" onClick={() => setAllRecent((v) => !v)}>
                {allRecent ? "Show fewer" : `Show all ${o.recent.length}`}
              </button>
            )}
          </div>
          {!o.recent.length ? (
            <Empty title="Nothing yet" />
          ) : (
            <table className="tbl stackable">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Who</th>
                  <th>What</th>
                  <th>Whose</th>
                </tr>
              </thead>
              <tbody>
                {(allRecent ? o.recent : o.recent.slice(0, 6)).map((r, i) => (
                  <tr key={i}>
                    <td data-label="When" className="dim nowrap">
                      {fmtDateTime(r.at)}
                    </td>
                    <td data-label="Who">{r.who}</td>
                    <td data-label="What">{r.what}</td>
                    <td data-label="Whose" className="dim">
                      {r.about ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
