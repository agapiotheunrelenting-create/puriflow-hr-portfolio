import { Link } from "react-router-dom";
import { Field } from "../ui";
import { signatureUrl, useSignatories, type Signatory } from "./hooks";
import "./docs.css";

/** The signature as it would be printed: the picture only for the signatory themselves, otherwise name and title only. */
export function SignaturePreview({ signatory, canSee }: { signatory: Signatory; canSee: boolean }) {
  return (
    <div className="sig-preview">
      {canSee ? (
        <div className="sig-paper sig-paper-img">
          <img src={signatureUrl(signatory)} alt={`Signature of ${signatory.name}`} />
        </div>
      ) : null}
      <div className="sig-preview-who">
        <b>{signatory.name}</b>
        <span className="dim">
          {signatory.designation} · initials {signatory.initials}
        </span>
      </div>
    </div>
  );
}

/**
 * Choose the authorised signatory for a document ("Yours sincerely" / "For and on behalf of the Employer").
 * Lists active signatories; a signatory chosen earlier who has since been deactivated stays visible, marked.
 */
export function SignatoryPicker({
  value,
  onChange,
  label = "Authorised signatory",
  hint,
  disabled,
  required,
}: {
  value: number | null | undefined;
  onChange: (id: number | null, signatory: Signatory | null) => void;
  label?: string;
  hint?: string;
  disabled?: boolean;
  required?: boolean;
}) {
  const { data, error } = useSignatories();
  const list = data?.signatories ?? [];
  const chosen = list.find((s) => s.id === value) ?? null;
  const missing = value && data && !chosen;
  return (
    <div className="docs-stack">
      <Field label={required ? `${label} *` : label} hint={hint}>
        <select
          className="select"
          value={value ?? ""}
          disabled={disabled || !data}
          aria-invalid={missing ? true : undefined}
          onChange={(e) => {
            const id = Number(e.target.value) || null;
            onChange(id, list.find((s) => s.id === id) ?? null);
          }}
        >
          <option value="">{data ? "Choose who signs…" : "Loading…"}</option>
          {list.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name} — {s.designation}
            </option>
          ))}
          {missing && <option value={value!}>No longer an active signatory</option>}
        </select>
      </Field>
      {error && <div className="callout t-bad">{error}</div>}
      {chosen && <SignaturePreview signatory={chosen} canSee={data?.me === chosen.id} />}
      {chosen && data && data.me !== chosen.id && (
        <div className="dim">{chosen.name} finalises and signs it from their own login.</div>
      )}
      {missing && <div className="callout t-warn">This signatory is no longer active. Choose another.</div>}
      {data && !list.length && (
        <div className="callout t-info">
          No authorised signatories yet. {data.canManage ? <Link to="/settings?tab=signatories">Add them in Settings → Signatories.</Link> : "Ask HR to add them."}
        </div>
      )}
    </div>
  );
}
