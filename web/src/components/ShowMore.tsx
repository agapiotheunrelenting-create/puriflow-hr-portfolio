// Long lists start short (the owner, 15 Oct 2026: finished and cancelled interviews kept growing down the page):
// the first few, then "Show N more", with a filter to narrow them when there are many.
import { useState } from "react";
import "../styles/pipeline.css";

/** The first `first` items, and all of them once opened. */
export function useShowMore<T>(items: T[], first = 3) {
  const [open, setOpen] = useState(false);
  const hidden = Math.max(0, items.length - first);
  return { shown: open ? items : items.slice(0, first), open, hidden, toggle: () => setOpen((o) => !o) };
}

export function ShowMoreButton({ hidden, open, onToggle }: { hidden: number; open: boolean; onToggle: () => void }) {
  if (!hidden) return null;
  return (
    <button type="button" className="btn btn-ghost btn-sm show-more" onClick={onToggle} aria-expanded={open} data-testid="show-more">
      {open ? "Show fewer" : `Show ${hidden} more`}
    </button>
  );
}

/** A row of choices (All · Completed · Cancelled), each with its count. */
export function FilterPills<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { id: T; label: string; count?: number }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="pl-pills" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={value === o.id} onClick={() => onChange(o.id)}>
          {o.label}
          {o.count != null ? ` (${o.count})` : ""}
        </button>
      ))}
    </div>
  );
}
