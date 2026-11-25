import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { ArrowDown, ArrowUp, GripVertical, Check } from "lucide-react";
import "../styles/engine.css";

type Opt = { text: string; id: number };

/**
 * Put-in-order answer. Works three ways: drag a row (mouse, pen or touch), press the arrow buttons, or focus a row's
 * handle and use the Up/Down keys. HTML drag-and-drop is blocked on the test page, so dragging uses pointer events.
 * `value` is the order in option ids (top first), or null while the candidate hasn't answered.
 */
export function RankInput({ options, value, onChange, label }: { options: Opt[]; value: number[] | null; onChange: (order: number[]) => void; label: string }) {
  const valid = !!value && value.length === options.length && options.every((o) => value.includes(o.id));
  const order = valid ? value! : options.map((o) => o.id);
  const [live, setLive] = useState<number[] | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [announce, setAnnounce] = useState("");
  const rows = useRef(new Map<number, HTMLLIElement>());
  const handles = useRef(new Map<number, HTMLButtonElement>());
  const mids = useRef<{ id: number; mid: number }[]>([]);
  const focusAfter = useRef<number | null>(null);
  const helpId = useId();
  const shown = live ?? order;
  const textOf = (id: number) => options.find((o) => o.id === id)?.text ?? "";
  const short = (t: string) => (t.length > 60 ? t.slice(0, 57) + "…" : t);

  useEffect(() => {
    if (focusAfter.current == null) return;
    handles.current.get(focusAfter.current)?.focus();
    focusAfter.current = null;
  });

  const commit = (next: number[], movedId: number) => {
    onChange(next);
    setAnnounce(`"${short(textOf(movedId))}" is now number ${next.indexOf(movedId) + 1} of ${next.length}.`);
  };

  const move = (id: number, delta: number) => {
    const from = order.indexOf(id);
    const to = from + delta;
    if (to < 0 || to >= order.length) return;
    const next = order.slice();
    next.splice(from, 1);
    next.splice(to, 0, id);
    focusAfter.current = id;
    commit(next, id);
  };

  const onKey = (id: number) => (e: KeyboardEvent) => {
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      move(id, e.key === "ArrowUp" ? -1 : 1);
    }
  };

  // ---------------- pointer dragging
  // Listeners go on the window: reordering moves the row elements, which would drop an element's pointer capture.
  const start = (id: number, touchOk: boolean) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || (!touchOk && e.pointerType === "touch")) return;
    e.preventDefault();
    const base = order;
    mids.current = base.map((oid) => {
      const r = rows.current.get(oid)?.getBoundingClientRect();
      return { id: oid, mid: r ? r.top + r.height / 2 : 0 };
    });
    let current = base;
    setDragId(id);
    setLive(base);
    const onMove = (ev: globalThis.PointerEvent) => {
      const others = mids.current.filter((m) => m.id !== id);
      const next = others.map((m) => m.id);
      next.splice(others.filter((m) => m.mid < ev.clientY).length, 0, id);
      if (next.join() !== current.join()) {
        current = next;
        setLive(next);
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDragId(null);
      setLive(null);
      if (current.join() !== base.join()) commit(current, id);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  return (
    <div className="rank" style={{ marginTop: 6 }}>
      <div className="dim" id={helpId}>
        Drag or use the arrows: first (1) to last.
      </div>
      <ol className="rank-list" aria-describedby={helpId} aria-label={label}>
        {shown.map((id, k) => (
          <li
            key={id}
            ref={(el) => {
              if (el) rows.current.set(id, el);
              else rows.current.delete(id);
            }}
            className={`rank-item${dragId === id ? " dragging" : ""}`}
          >
            <button
              type="button"
              className="rank-handle"
              ref={(el) => {
                if (el) handles.current.set(id, el);
                else handles.current.delete(id);
              }}
              aria-label={`${textOf(id)}. Number ${k + 1} of ${shown.length}. Use the Up and Down arrow keys to move it.`}
              onKeyDown={onKey(id)}
              onPointerDown={start(id, true)}
            >
              <GripVertical size={18} aria-hidden />
              <span className="rank-num" aria-hidden>
                {k + 1}
              </span>
            </button>
            <span className="rank-text" onPointerDown={start(id, false)}>
              {textOf(id)}
            </span>
            <span className="rank-btns">
              <button type="button" className="icon-btn" onClick={() => move(id, -1)} disabled={k === 0 || dragId != null} aria-label={`Move "${short(textOf(id))}" up`}>
                <ArrowUp size={17} />
              </button>
              <button type="button" className="icon-btn" onClick={() => move(id, 1)} disabled={k === shown.length - 1 || dragId != null} aria-label={`Move "${short(textOf(id))}" down`}>
                <ArrowDown size={17} />
              </button>
            </span>
          </li>
        ))}
      </ol>
      {!valid && (
        <button type="button" className="btn btn-sm btn-soft" style={{ marginTop: 10 }} onClick={() => onChange(order)}>
          <Check size={15} /> This order is my answer
        </button>
      )}
      <div className="sr-only" aria-live="polite">
        {announce}
      </div>
    </div>
  );
}
