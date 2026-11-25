import { useEffect, useLayoutEffect, useRef } from "react";
import { Check } from "lucide-react";
import { SIGNATURE_STYLES, type SignatureStyleKey } from "@shared/docmodel";
import { ensureSignatureFonts, signatureFont } from "./signatureFonts";
import "./docs.css";

/** The six professional signature styles, each showing the person's own name as it would be signed. */
export function SignatureStylePicker({
  name,
  value,
  onChange,
  disabled,
}: {
  name: string;
  value: string | null | undefined;
  onChange: (key: SignatureStyleKey) => void;
  disabled?: boolean;
}) {
  useEffect(ensureSignatureFonts, []);
  const text = name.trim() || "Your Name";
  return (
    <div className="sig-styles" role="radiogroup" aria-label="Signature style">
      {SIGNATURE_STYLES.map((s) => {
        const on = value === s.key;
        return (
          <button key={s.key} type="button" role="radio" aria-checked={on} className={`sig-style${on ? " on" : ""}`} disabled={disabled} onClick={() => onChange(s.key)}>
            <FitSignature text={text} styleKey={s.key} size={30} hidden />
            <div className="sig-style-label">
              <b>
                {on && <Check size={14} style={{ verticalAlign: -2, marginRight: 4 }} />}
                {s.label}
              </b>
              <span className="dim">{s.description}</span>
            </div>
          </button>
        );
      })}
    </div>
  );
}

/** One signature in a style (live preview in the browser). */
export function SignatureText({ name, styleKey, size = 32 }: { name: string; styleKey: string; size?: number }) {
  useEffect(ensureSignatureFonts, []);
  return <FitSignature text={name} styleKey={styleKey} size={size} />;
}

/** A signature line that shrinks its lettering until a long name fits the box (no cut-off names), once the font has loaded. */
function FitSignature({ text, styleKey, size, hidden }: { text: string; styleKey: string; size: number; hidden?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      let f = size;
      el.style.fontSize = `${f}px`;
      while (f > 12 && el.scrollWidth > el.clientWidth) el.style.fontSize = `${--f}px`;
    };
    fit();
    document.fonts?.addEventListener?.("loadingdone", fit);
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    ro?.observe(el);
    return () => {
      document.fonts?.removeEventListener?.("loadingdone", fit);
      ro?.disconnect();
    };
  }, [text, styleKey, size]);
  return (
    <div ref={ref} className="sig-paper" style={signatureFont(styleKey, size)} aria-hidden={hidden || undefined}>
      {text}
    </div>
  );
}
