// A row's less-used actions behind one ⋯ button (the owner, 10 Nov 2026: "too many icons, use the dots instead as
// collapsible"). The list opens below the button, or above it near the bottom of the screen, on top of everything (it
// is drawn on the page itself, so a card never cuts it off). Arrow keys move through it; Escape or a tap elsewhere
// closes it.
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { MoreHorizontal } from "lucide-react";

export type MoreItem = {
  label: string;
  icon: ReactNode;
  /** a button */
  onSelect?: () => void;
  /** a plain link (a download) */
  href?: string;
  /** a page in the app */
  to?: string;
  danger?: boolean;
  /** shown greyed: it says why it can't be done when chosen */
  dim?: boolean;
  disabled?: boolean;
  /** left out of the list */
  hidden?: boolean;
  testId?: string;
};

const ITEM_H = 40;

/** trigger: a labelled button ("Add a box") in place of the ⋯ */
export function MoreMenu({ label, items, testId, trigger }: { label: string; items: MoreItem[]; testId?: string; trigger?: { text: string; icon: ReactNode; primary?: boolean } }) {
  const [at, setAt] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const shown = items.filter((i) => !i.hidden);
  const close = (focusButton = false) => {
    setAt(null);
    if (focusButton) btn.current?.focus();
  };
  const open = () => {
    const r = btn.current!.getBoundingClientRect();
    const below = window.innerHeight - r.bottom;
    const up = below < ITEM_H * shown.length + 24 && r.top > below;
    setAt({ right: Math.max(8, window.innerWidth - r.right), ...(up ? { bottom: window.innerHeight - r.top + 6 } : { top: r.bottom + 6 }) });
  };
  useEffect(() => {
    if (!at) return;
    menu.current?.querySelector<HTMLElement>("[role=menuitem]:not([aria-disabled=true])")?.focus();
    const away = (e: Event) => !menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node) && close();
    const gone = (e: Event) => !menu.current?.contains(e.target as Node) && close();
    document.addEventListener("mousedown", away);
    document.addEventListener("touchstart", away, { passive: true });
    window.addEventListener("scroll", gone, true);
    window.addEventListener("resize", gone);
    return () => {
      document.removeEventListener("mousedown", away);
      document.removeEventListener("touchstart", away);
      window.removeEventListener("scroll", gone, true);
      window.removeEventListener("resize", gone);
    };
  }, [at]);
  const keys = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const list = [...(menu.current?.querySelectorAll<HTMLElement>("[role=menuitem]:not([aria-disabled=true])") ?? [])];
    const i = list.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      close(true);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      list[(i + (e.key === "ArrowDown" ? 1 : list.length - 1)) % list.length]?.focus();
    } else if (e.key === "Tab") close();
  };
  if (!shown.length) return null;
  return (
    <>
      <button
        ref={btn}
        type="button"
        className={trigger ? `btn btn-sm${trigger.primary ? " btn-primary" : ""}` : `icon-btn${at ? " is-on" : ""}`}
        title={trigger ? undefined : "More"}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={!!at}
        onClick={() => (at ? close() : open())}
        data-testid={testId}
      >
        {trigger ? (
          <>
            {trigger.icon} {trigger.text}
          </>
        ) : (
          <MoreHorizontal size={18} />
        )}
      </button>
      {at &&
        createPortal(
          <div ref={menu} className="more-menu" role="menu" aria-label={label} style={{ position: "fixed", ...at }} onKeyDown={keys}>
            {shown.map((i) => {
              const cls = `more-item${i.danger ? " is-danger" : ""}${i.dim ? " is-dim" : ""}`;
              const body = (
                <>
                  {i.icon}
                  <span>{i.label}</span>
                </>
              );
              if (i.href)
                return (
                  <a key={i.label} className={cls} role="menuitem" href={i.href} onClick={() => close()} data-testid={i.testId}>
                    {body}
                  </a>
                );
              if (i.to)
                return (
                  <Link key={i.label} className={cls} role="menuitem" to={i.to} onClick={() => close()} data-testid={i.testId}>
                    {body}
                  </Link>
                );
              return (
                <button
                  key={i.label}
                  type="button"
                  className={cls}
                  role="menuitem"
                  aria-disabled={i.disabled || undefined}
                  disabled={i.disabled}
                  onClick={() => {
                    close();
                    i.onSelect?.();
                  }}
                  data-testid={i.testId}
                >
                  {body}
                </button>
              );
            })}
          </div>,
          document.body,
        )}
    </>
  );
}
