// The decisions beyond multiple choice, for the case games: a figure to work out, lines to put in order, and tanks to
// fill from a tap. The phone shows them; the server judges them (the fill uses the same toy model on both sides).
import { useMemo } from "react";
import { ArrowDown, ArrowUp, Check, Droplets, RotateCcw, Trash2, Undo2, X } from "lucide-react";
import { simulateFill, type FillSpec } from "../../../../shared/case-game";
import { QUICK_SERVE_LITRES, SPRITES } from "./sprites";

export function NumberInput({ value, unit, onChange, disabled, onEnter }: { value: string; unit: string; onChange: (v: string) => void; disabled: boolean; onEnter: () => void }) {
  return (
    <label className="num-answer">
      <input
        inputMode="decimal"
        size={6}
        autoComplete="off"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value.replace(/[^\d.,-]/g, ""))}
        onKeyDown={(e) => e.key === "Enter" && onEnter()}
        aria-label={unit ? `Your answer, in ${unit}` : "Your answer"}
      />
      {unit && <span className="unit">{unit}</span>}
    </label>
  );
}
export const numberOf = (s: string) => {
  const v = Number(s.replace(",", ".").trim());
  return s.trim() && Number.isFinite(v) ? v : null;
};

/** Lines in the order the player has put them: arrangement[pos] = the shown line's index. */
export function OrderInput({ items, arrangement, onChange, placed, disabled }: { items: string[]; arrangement: number[]; onChange: (a: number[]) => void; placed: boolean[] | null; disabled: boolean }) {
  const move = (pos: number, d: -1 | 1) => {
    const a = [...arrangement];
    const to = pos + d;
    if (to < 0 || to >= a.length) return;
    [a[pos], a[to]] = [a[to]!, a[pos]!];
    onChange(a);
  };
  return (
    <ol className="order-list" aria-label="Put these in order">
      {arrangement.map((k, pos) => (
        <li key={k} className={placed ? (placed[pos] ? "good" : "bad") : ""}>
          <span className="order-no">{placed ? placed[pos] ? <Check size={14} /> : <X size={14} /> : pos + 1}</span>
          <span className="grow">{items[k]}</span>
          <span className="order-btns">
            <button type="button" className="icon-btn" onClick={() => move(pos, -1)} disabled={disabled || pos === 0} aria-label={`Move "${items[k]}" up`}>
              <ArrowUp size={16} />
            </button>
            <button type="button" className="icon-btn" onClick={() => move(pos, 1)} disabled={disabled || pos === arrangement.length - 1} aria-label={`Move "${items[k]}" down`}>
              <ArrowDown size={16} />
            </button>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** Tanks and a tap. moves = [vessel, litres] (0 litres = empty it to waste). */
export function FillBoard({ fill, moves, onChange, selected, onSelect, disabled }: { fill: FillSpec; moves: [number, number][]; onChange: (m: [number, number][]) => void; selected: number; onSelect: (v: number) => void; disabled: boolean }) {
  const st = useMemo(() => simulateFill(fill, moves) ?? { levels: fill.vessels.map(() => 0), spilled: 0, leaked: 0, poured: 0 }, [fill, moves]);
  const last = moves[moves.length - 1];
  const tallest = Math.max(...fill.vessels.map((v) => v.capacity));
  return (
    <div className="fill-board">
      <div className="fill-tanks">
        {fill.vessels.map((v, i) => {
          const pct = (st.levels[i]! / v.capacity) * 100;
          const h = 70 + (v.capacity / tallest) * 90;
          // a Quick Serve container is drawn as one, with its water level shown through the plastic
          const qs = /container/i.test(v.label) && QUICK_SERVE_LITRES.includes(v.capacity);
          const t = fill.target[i];
          const justPoured = last?.[0] === i && last[1] > 0;
          return (
            <button
              key={i}
              type="button"
              className={`fill-tank ${selected === i ? "on" : ""} ${v.leak && st.levels[i]! < v.capacity && justPoured ? "dripping" : ""}`}
              onClick={() => onSelect(i)}
              disabled={disabled}
              aria-pressed={selected === i}
              aria-label={`${v.label}, ${v.capacity} litres${v.marks ? `, holding ${st.levels[i]} litres` : ""}`}
            >
              <span
                className={`fill-glass ${qs ? "qs" : ""}`}
                style={qs ? { height: h, width: Math.round((h * SPRITES.quickServe.w) / SPRITES.quickServe.h), backgroundImage: `url(${SPRITES.quickServe.small})` } : { height: h }}
              >
                <span className="fill-body">
                  <span className="fill-water" style={{ height: `${pct}%` }} />
                  {v.marks &&
                    [0.25, 0.5, 0.75].map((f) => (
                      <span key={f} className="fill-mark" style={{ bottom: `${f * 100}%` }}>
                        {Math.round(v.capacity * f)}
                      </span>
                    ))}
                  {t !== null && <span className="fill-target" style={{ bottom: `${(t / v.capacity) * 100}%` }} aria-hidden="true" />}
                </span>
                {v.leak > 0 && <span className="fill-drip" aria-hidden="true" />}
              </span>
              <span className="fill-label">{v.label}</span>
              <span className="fill-level">{v.marks ? `${st.levels[i]} / ${v.capacity} L` : `${v.capacity} L`}</span>
            </button>
          );
        })}
      </div>
      <div className="fill-controls">
        {fill.pours.map((p) => (
          <button key={p} type="button" className="btn soft" disabled={disabled} onClick={() => onChange([...moves, [selected, p]])}>
            <Droplets size={16} /> +{p} L
          </button>
        ))}
        <button type="button" className="icon-btn" disabled={disabled || !moves.length} onClick={() => onChange(moves.slice(0, -1))} aria-label="Undo">
          <Undo2 size={18} />
        </button>
        <button type="button" className="icon-btn" disabled={disabled || !st.levels[selected]} onClick={() => onChange([...moves, [selected, 0]])} aria-label={`Empty the ${fill.vessels[selected]?.label}`}>
          <Trash2 size={18} />
        </button>
        <button type="button" className="icon-btn" disabled={disabled || !moves.length} onClick={() => onChange([])} aria-label="Start again">
          <RotateCcw size={18} />
        </button>
      </div>
      <p className="tiny dim fill-meta" aria-live="polite">
        Poured {st.poured} L{st.spilled ? ` · spilled ${st.spilled} L` : ""}
        {st.leaked ? ` · leaked ${st.leaked} L` : ""}
      </p>
    </div>
  );
}
