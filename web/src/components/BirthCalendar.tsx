// A date of birth picked from a calendar (the owner, 24 Nov 2026: "date of birth should open up the calendar so I can just
// click and it automatically fills in"). Not the phone's own calendar: that opened on today and read 11/22/2026 the
// American way (22 Nov 2026), so this one opens on a working age, has the year and month to jump to, and reads
// "15 June 1985" on every device.
import { useEffect, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const pad = (n: number) => String(n).padStart(2, "0");
const thisYear = () => Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Johannesburg", year: "numeric" }).format(new Date()));

/** "1985-06-15" → "15 June 1985". */
export const birthText = (v: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v) ? `${Number(v.slice(8))} ${MONTHS[Number(v.slice(5, 7)) - 1]} ${v.slice(0, 4)}` : "");

export function BirthCalendar({ value, onChange, label, minAge = 15, maxAge = 80, invalid }: { value: string; onChange: (v: string) => void; label: string; minAge?: number; maxAge?: number; invalid?: boolean }) {
  const now = thisYear();
  const years = Array.from({ length: maxAge - minAge + 1 }, (_, i) => now - minAge - i);
  const set = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const [open, setOpen] = useState(false);
  // where the calendar opens: the date chosen, else a working age
  const [view, setView] = useState(() => ({ y: set ? Number(value.slice(0, 4)) : now - 25, m: set ? Number(value.slice(5, 7)) - 1 : 0 }));
  useEffect(() => {
    if (set) setView({ y: Number(value.slice(0, 4)), m: Number(value.slice(5, 7)) - 1 });
  }, [value, set]);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent | TouchEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", away);
    document.addEventListener("touchstart", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("touchstart", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const first = (new Date(Date.UTC(view.y, view.m, 1)).getUTCDay() + 6) % 7;
  const count = new Date(Date.UTC(view.y, view.m + 1, 0)).getUTCDate();
  const step = (d: number) => {
    const m = view.m + d;
    const y = view.y + Math.floor(m / 12);
    if (y > years[0]! || y < years[years.length - 1]!) return;
    setView({ y, m: ((m % 12) + 12) % 12 });
  };
  const pick = (d: number) => {
    onChange(`${view.y}-${pad(view.m + 1)}-${pad(d)}`);
    setOpen(false);
  };
  return (
    <div className="birth-cal" ref={box}>
      <button type="button" className={`input birth-cal-field${invalid ? " is-invalid" : ""}`} onClick={() => setOpen((o) => !o)} aria-label={label} aria-expanded={open} data-testid="birth-cal">
        <span className={set ? "" : "dim"}>{set ? birthText(value) : "Choose the date"}</span>
        <CalendarDays size={16} />
      </button>
      {open && (
        <div className="birth-cal-pop" role="dialog" aria-label={label}>
          <div className="birth-cal-head">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => step(-1)} aria-label="Month before">
              <ChevronLeft size={16} />
            </button>
            <select className="select" value={view.m} onChange={(e) => setView({ ...view, m: Number(e.target.value) })} aria-label="Month">
              {MONTHS.map((m, i) => (
                <option key={m} value={i}>
                  {m}
                </option>
              ))}
            </select>
            <select className="select" value={view.y} onChange={(e) => setView({ ...view, y: Number(e.target.value) })} aria-label="Year" data-testid="birth-cal-year">
              {years.map((y) => (
                <option key={y} value={y}>
                  {y}
                </option>
              ))}
            </select>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => step(1)} aria-label="Month after">
              <ChevronRight size={16} />
            </button>
          </div>
          <div className="birth-cal-grid">
            {DAYS.map((d) => (
              <span key={d} className="birth-cal-dow">
                {d}
              </span>
            ))}
            {Array.from({ length: first }, (_, i) => (
              <span key={`b${i}`} />
            ))}
            {Array.from({ length: count }, (_, i) => i + 1).map((d) => {
              const iso = `${view.y}-${pad(view.m + 1)}-${pad(d)}`;
              return (
                <button key={d} type="button" className={`birth-cal-day${iso === value ? " on" : ""}`} onClick={() => pick(d)} data-testid="birth-cal-day">
                  {d}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
