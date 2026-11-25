import { useId, useLayoutEffect, useRef, type ReactNode } from "react";
import "./docs.css";

/**
 * A text box for long paragraphs: grows with what is typed or pasted (up to most of the screen, then
 * scrolls), keeps line breaks, and never cuts a paste short. Over the limit it says so instead.
 */
export function LongTextField({
  label,
  hint,
  value,
  onChange,
  maxLength = 20_000,
  minRows = 4,
  placeholder,
  disabled,
  required,
  help,
}: {
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  maxLength?: number;
  minRows?: number;
  placeholder?: string;
  disabled?: boolean;
  required?: boolean;
  help?: ReactNode;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    const max = Math.max(240, window.innerHeight * 0.6);
    const want = el.scrollHeight + 2;
    el.style.height = `${Math.min(want, max)}px`;
    el.style.overflowY = want > max ? "auto" : "hidden";
  }, [value]);
  const n = value.length;
  const over = n > maxLength;
  return (
    <div className="field long-text">
      <label htmlFor={id}>
        {label}
        {required && <span className="docs-req"> *</span>} {hint && <span className="hint">· {hint}</span>}
      </label>
      <textarea
        id={id}
        ref={ref}
        className="textarea"
        rows={minRows}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        aria-invalid={over || undefined}
        aria-describedby={`${id}-count`}
        onChange={(e) => onChange(e.target.value)}
      />
      <div className="long-text-foot" id={`${id}-count`}>
        <span className="dim">{help}</span>
        {n > maxLength * 0.8 && (
          <span className={over ? "long-text-over" : "dim"}>
            {n.toLocaleString("en-ZA")} of {maxLength.toLocaleString("en-ZA")} characters{over ? ": shorten this before saving" : ""}
          </span>
        )}
      </div>
    </div>
  );
}
