// Job titles, departments and managers already in Puriflow HR (spec §21), as a list to choose from, with "Other: type a
// new one" for one that isn't there. The owner, 10 Nov 2026: "i want to change title to retail admin but does not provide
// the option to select it": the type-ahead it replaces only offered what matched the text already in the box.
import { useMemo, useState } from "react";
import { api } from "../api";
import { useLoad } from "../ui";

/** defaultHours: the company's usual working days and hours, for a new file */
export type StaffSuggestions = { titles: string[]; departments: string[]; managers: string[]; defaultHours?: string };

/** The three lists, loaded once by the form that uses them (empty until they arrive). */
export function useStaffSuggestions(): StaffSuggestions {
  const { data } = useLoad(() => api.get<StaffSuggestions>("/api/employees/suggestions"), []);
  return data ?? { titles: [], departments: [], managers: [] };
}

const NEW = "\u0000new";

/** A list to pick from; the value already saved is always on it, and "Other" opens a box for a new one. */
export function PickOrType({
  value,
  options,
  onChange,
  disabled,
  maxLength = 200,
  label,
}: {
  value: string;
  options: string[];
  onChange: (v: string) => void;
  disabled?: boolean;
  maxLength?: number;
  /** For the new-one box (screen readers): "New job title". */
  label: string;
}) {
  const [typing, setTyping] = useState(false);
  const list = useMemo(() => {
    const all = new Set(options.filter((o) => o.trim()));
    if (value && !typing) all.add(value);
    return [...all].sort((a, b) => a.localeCompare(b));
  }, [options, value, typing]);
  return (
    <div className="pick-or-type">
      <select
        className="select"
        value={typing ? NEW : value}
        disabled={disabled}
        onChange={(e) => {
          const v = e.target.value;
          setTyping(v === NEW);
          onChange(v === NEW ? "" : v);
        }}
      >
        <option value="">Choose…</option>
        {list.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
        <option value={NEW}>Other: type a new one…</option>
      </select>
      {typing && <input className="input" autoFocus aria-label={label} value={value} maxLength={maxLength} disabled={disabled} onChange={(e) => onChange(e.target.value)} />}
    </div>
  );
}
