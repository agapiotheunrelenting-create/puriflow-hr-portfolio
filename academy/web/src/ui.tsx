import { useEffect, useId, useRef, useState, type InputHTMLAttributes } from "react";
import { AlertCircle, Check, ClipboardList, Compass, Eye, EyeOff, Info, Siren, Sprout, Trophy } from "lucide-react";
import { pinProblem, PIN_MIN } from "@shared/academy";
import { AVATAR_SETS, avatarById, avatarPicture, avatarSetOf, DEFAULT_AVATAR } from "@shared/academy-avatars";

/** The Academy mark: a water drop holding an open book. A stand-in until the owner's final logo. */
/** The Puriflow Academy emblem (the owner's logo, 12 Oct 2026). On a dark background it gets a thin white ring. */
export function Mark({ size = 44, light = false }: { size?: number; light?: boolean }) {
  return (
    <img
      src="/brand/academy-emblem.png"
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      style={{ borderRadius: "50%", flex: "none", ...(light ? { boxShadow: "0 0 0 2px rgba(255,255,255,0.9)" } : {}) }}
    />
  );
}

const DROP_COLOURS: Record<string, [string, string]> = {
  "drop-blue": ["#5cb4e6", "#1d6fa5"],
  "drop-teal": ["#5fd3c4", "#14867a"],
  "drop-green": ["#9bd36a", "#4f8f1f"],
  "drop-navy": ["#4f7ca8", "#0d2137"],
  "drop-amber": ["#f6cf6b", "#c98a06"],
  "drop-coral": ["#f7a08f", "#cc4a3a"],
  "drop-violet": ["#b3a6f2", "#5044a8"],
  "drop-slate": ["#a9bccb", "#4b6074"],
};

/** The learner's avatar: one of the owner's pictures, or a drawn droplet (the Classics). */
export function Avatar({ avatar = DEFAULT_AVATAR, size = 64, lazy = false }: { avatar?: string; size?: number; lazy?: boolean }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const info = avatarById(avatar);
  if (info?.picture)
    return (
      <img
        className="avatar-pic"
        src={avatarPicture(info.id)}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        loading={lazy ? "lazy" : undefined}
        decoding="async"
      />
    );
  const [a, b] = DROP_COLOURS[avatar] ?? DROP_COLOURS[DEFAULT_AVATAR]!;
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <defs>
        <linearGradient id={`g${id}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={a} />
          <stop offset="1" stopColor={b} />
        </linearGradient>
      </defs>
      <path d="M32 5c8 11 20 22 20 34a20 20 0 0 1-40 0C12 27 24 16 32 5Z" fill={`url(#g${id})`} />
      <ellipse cx="24" cy="30" rx="4" ry="6" fill="#fff" opacity="0.35" />
      <circle cx="26" cy="40" r="2.6" fill="#0d2137" />
      <circle cx="38" cy="40" r="2.6" fill="#0d2137" />
      <path d="M26.5 47c3.4 3 7.6 3 11 0" stroke="#0d2137" strokeWidth="2.4" fill="none" strokeLinecap="round" />
    </svg>
  );
}

/** Avatars in named sets: one set at a time (tabs), so the list never becomes a long scroll. */
export function AvatarPicker({ value, onPick, dark = false }: { value: string; onPick: (id: string) => void; dark?: boolean }) {
  const [setId, setSetId] = useState(() => (avatarSetOf(value) ?? AVATAR_SETS[0]!).id);
  const shown = AVATAR_SETS.find((s) => s.id === setId) ?? AVATAR_SETS[0]!;
  const tabs = useRef<HTMLDivElement>(null);
  const tab = useRef<HTMLButtonElement>(null);
  // on a phone the tabs scroll sideways: keep the open set's tab in view (sideways only, never the page)
  useEffect(() => {
    const row = tabs.current, t = tab.current;
    if (!row || !t) return;
    if (t.offsetLeft < row.scrollLeft || t.offsetLeft + t.offsetWidth > row.scrollLeft + row.clientWidth) row.scrollLeft = t.offsetLeft - 16;
  }, [setId]);
  return (
    <div className={`avatar-picker ${dark ? "dark" : ""}`}>
      <div className="avatar-sets" ref={tabs} role="group" aria-label="Avatar sets">
        {AVATAR_SETS.map((s) => (
          <button key={s.id} ref={s.id === shown.id ? tab : undefined} type="button" aria-pressed={s.id === shown.id} onClick={() => setSetId(s.id)}>
            {s.title}
          </button>
        ))}
      </div>
      <div className="avatar-grid" role="radiogroup" aria-label={shown.title}>
        {shown.avatars.map((a) => (
          <button key={a.id} type="button" role="radio" aria-checked={value === a.id} className={value === a.id ? "on" : ""} onClick={() => onPick(a.id)}>
            <Avatar avatar={a.id} size={56} lazy />
            <span>{a.name}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export const SECTION_ICONS = { foundations: Sprout, compass: Compass, "admin-log": ClipboardList, "crisis-room": Siren, "proving-ground": Trophy } as const;

export function Alert({ kind = "bad", children }: { kind?: "bad" | "info" | "good"; children: React.ReactNode }) {
  return (
    <div className={`alert ${kind}`} role={kind === "bad" ? "alert" : "status"}>
      {kind === "bad" ? <AlertCircle size={18} /> : kind === "info" ? <Info size={18} /> : <Check size={18} />}
      <div>{children}</div>
    </div>
  );
}

type FieldProps = { label: string; hint?: string } & InputHTMLAttributes<HTMLInputElement>;

export function Field({ label, hint, id, className, ...rest }: FieldProps) {
  const auto = useId();
  const fid = id ?? auto;
  return (
    <div className="field">
      <label htmlFor={fid}>{label}</label>
      <input id={fid} className={`input ${className ?? ""}`} aria-describedby={hint ? `${fid}-h` : undefined} {...rest} />
      {hint && (
        <div className="hint" id={`${fid}-h`}>
          {hint}
        </div>
      )}
    </div>
  );
}

/** A PIN box with show/hide. Letters and numbers are allowed, so the phone shows its full keyboard. */
export function PinField({ label, hint, value, onChange, autoComplete = "current-password", autoFocus }: { label: string; hint?: string; value: string; onChange: (v: string) => void; autoComplete?: string; autoFocus?: boolean }) {
  const [shown, setShown] = useState(false);
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="input-wrap">
        <input
          id={id}
          className="input with-reveal"
          type={shown ? "text" : "password"}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          autoComplete={autoComplete}
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={32}
          autoFocus={autoFocus}
          aria-describedby={hint ? `${id}-h` : undefined}
        />
        <button type="button" className="reveal" onClick={() => setShown((s) => !s)} aria-label={shown ? "Hide PIN" : "Show PIN"}>
          {shown ? <EyeOff size={20} /> : <Eye size={20} />}
        </button>
      </div>
      {hint && (
        <div className="hint" id={`${id}-h`}>
          {hint}
        </div>
      )}
    </div>
  );
}

/** Live checklist under a new PIN, so nobody has to guess the rules. */
export function PinChecks({ pin, confirm, username }: { pin: string; confirm: string; username: string }) {
  const problem = pin ? pinProblem(pin, username) : "empty";
  const items = [
    { ok: pin.length >= PIN_MIN, text: `At least ${PIN_MIN} letters or numbers` },
    { ok: !!pin && pin.length >= PIN_MIN && !problem, text: problem && pin.length >= PIN_MIN && problem !== "empty" ? problem : "Not too easy to guess" },
    { ok: !!pin && pin === confirm, text: "Both PINs match" },
  ];
  return (
    <ul className="checks" aria-live="polite">
      {items.map((i) => (
        <li key={i.text} className={i.ok ? "ok" : ""}>
          <span className="dot">{i.ok && <Check size={12} strokeWidth={3} />}</span>
          {i.text}
        </li>
      ))}
    </ul>
  );
}

export const Spinner = () => (
  <div className="center">
    <div className="spinner" role="status" aria-label="Loading" />
  </div>
);

export function greeting(now = new Date()) {
  const h = now.getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}
