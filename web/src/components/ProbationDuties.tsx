// The day-to-day probation agreement's position, period and duties (the owner, 23 Nov 2026: "when I'm selecting … a
// driver, a financial coordinator, a workshop, or inventory, the roles are already filled in … I can also add a few …
// make sure that it's convenient … I can also have AI suggestions to add and complement").
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, Plus, Sparkles, X } from "lucide-react";
import { PROBATION_WEEKS, dutiesText, dutyGroups, probationPeriodText, probationWeeksOf, type DutyGroup } from "@shared/probation";
import { api } from "../api";
import { Badge, useAppConfig, useLoad, useToast } from "../ui";
import { useAuth } from "../auth";

export type ProbationPosition = { key: string; position: string; status: "approved" | "draft"; source: string; assessment: string; duties: DutyGroup[]; approvedBy?: string };

const OTHER = "__other";

/** A text box as tall as its text (a long duty is read in full, never cut off). */
export function Grow({ value, onChange, label, className, disabled, testId }: { value: string; onChange: (v: string) => void; label: string; className?: string; disabled?: boolean; testId?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return <textarea ref={ref} rows={1} className={className} value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} disabled={disabled} data-testid={testId} />;
}

export function ProbationDuties({
  values,
  onChange,
  onWeeks,
  canEdit,
}: {
  values: Record<string, string>;
  /** the values that change: position, duties, what it's assessed on */
  onChange: (next: Record<string, string>) => void;
  /** one or two weeks chosen (the review and payment dates follow) */
  onWeeks: (weeks: number) => void;
  canEdit: boolean;
}) {
  const toast = useToast();
  const aiOn = !!useAppConfig()?.aiEnabled;
  const { can } = useAuth();
  const { data, reload } = useLoad(() => api.get<{ positions: ProbationPosition[] }>("/api/letters/probation-positions"), []);
  const [approving, setApproving] = useState(false);
  const positions = data?.positions ?? [];
  const position = values.Position ?? "";
  const preset = positions.find((p) => p.position.toLowerCase() === position.trim().toLowerCase());
  const [other, setOther] = useState(false);
  const weeks = probationWeeksOf(values["Probation period"]);

  // the list as it's being edited (an emptied line stays until it's typed into or taken away)
  const [groups, setGroups] = useState<DutyGroup[]>(() => dutyGroups(values.Duties));
  const sent = useRef(values.Duties ?? "");
  useEffect(() => {
    if ((values.Duties ?? "") !== sent.current) {
      sent.current = values.Duties ?? "";
      setGroups(dutyGroups(values.Duties));
    }
  }, [values.Duties]);
  const save = (next: DutyGroup[]) => {
    setGroups(next);
    sent.current = dutiesText(next);
    onChange({ Duties: sent.current });
  };
  const listed = groups.flatMap((g) => g.items).filter((x) => x.trim());

  const choose = (key: string) => {
    if (key === OTHER) {
      setOther(true);
      return;
    }
    const p = positions.find((x) => x.key === key);
    if (!p) return;
    setOther(false);
    setSuggested([]);
    onChange({ Position: p.position, Duties: dutiesText(p.duties), "Assessment criteria": p.assessment });
  };

  const [adding, setAdding] = useState("");
  const add = (text: string) => {
    const t = text.trim();
    if (!t) return;
    const next = groups.length ? groups.map((g, i) => (i === groups.length - 1 ? { ...g, items: [...g.items, t] } : g)) : [{ heading: "", items: [t] }];
    save(next);
  };

  const [suggested, setSuggested] = useState<string[]>([]);
  const [asking, setAsking] = useState(false);
  const suggest = async () => {
    if (!position.trim()) return toast("Choose the position first.", true);
    setAsking(true);
    try {
      const r = await api.post<{ duties: string[] }>("/api/letters/duty-suggestions", { position: position.trim(), duties: listed });
      setSuggested(r.duties);
      if (!r.duties.length) toast("Nothing to add: the list already covers it.");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setAsking(false);
    }
  };
  const take = (d: string) => {
    add(d);
    setSuggested((s) => s.filter((x) => x !== d));
  };

  return (
    <div className="pd stack" data-testid="probation-duties">
      <div className="grid grid-2">
        <div className="field">
          <span>Position</span>
          <select className="select" value={other || !preset ? OTHER : preset.key} onChange={(e) => choose(e.target.value)} disabled={!canEdit} data-testid="pd-position">
            {!preset && !other && !position && <option value={OTHER}>Choose…</option>}
            {positions.map((p) => (
              <option key={p.key} value={p.key}>
                {p.position}
              </option>
            ))}
            <option value={OTHER}>Other…</option>
          </select>
          {(other || (!preset && !!position)) && (
            <input className="input" style={{ marginTop: 6 }} value={position} onChange={(e) => onChange({ Position: e.target.value })} placeholder="Position" aria-label="Position" data-testid="pd-position-other" />
          )}
        </div>
        <div className="field">
          <span id="pd-weeks">Probation, paid day to day</span>
          <div className="seg" role="group" aria-labelledby="pd-weeks" style={{ alignSelf: "flex-start" }}>
            {PROBATION_WEEKS.map((w) => (
              <button
                key={w}
                aria-pressed={weeks === w}
                onClick={() => {
                  onChange({ "Probation period": probationPeriodText(w) });
                  onWeeks(w);
                }}
                disabled={!canEdit}
                data-testid={`pd-weeks-${w}`}
              >
                {w === 1 ? "1 week" : "2 weeks"}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="field">
        <span>
          Duties {preset?.status === "draft" && <Badge tone="warn">Draft wording</Badge>}
          {/* the owner approves the wording as it stands (O9); not once it's been changed here */}
          {preset?.status === "draft" && can("settings") && dutiesText(preset.duties) === (values.Duties ?? "") && (
            <button
              type="button"
              className="btn btn-sm"
              style={{ marginLeft: 8 }}
              disabled={approving}
              data-testid="pd-approve"
              onClick={async () => {
                setApproving(true);
                try {
                  await api.post(`/api/letters/probation-positions/${preset.key}/approve`, {});
                  toast(`${preset.position}: wording approved`);
                  reload();
                } catch (e) {
                  toast((e as Error).message, true);
                } finally {
                  setApproving(false);
                }
              }}
            >
              <CheckCircle2 size={14} /> Approve wording
            </button>
          )}
        </span>
        <div className="pd-list">
          {groups.map((g, gi) => (
            <div key={gi} className="pd-group">
              {g.heading !== "" && (
                <input
                  className="pd-heading"
                  value={g.heading}
                  onChange={(e) => save(groups.map((x, i) => (i === gi ? { ...x, heading: e.target.value } : x)))}
                  aria-label="Heading"
                  disabled={!canEdit}
                />
              )}
              {g.items.map((d, di) => (
                <div key={di} className="pd-row">
                  <span className="pd-dot" aria-hidden>
                    ▪
                  </span>
                  <Grow
                    className="pd-item"
                    value={d}
                    onChange={(v) => save(groups.map((x, i) => (i === gi ? { ...x, items: x.items.map((y, j) => (j === di ? v.replace(/\n/g, " ") : y)) } : x)))}
                    label={`Duty ${di + 1}`}
                    disabled={!canEdit}
                  />
                  {canEdit && (
                    <button
                      className="icon-btn"
                      aria-label="Take this duty off"
                      onClick={() => save(groups.map((x, i) => (i === gi ? { ...x, items: x.items.filter((_, j) => j !== di) } : x)).filter((x) => x.items.length))}
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          ))}
          {!groups.length && <div className="muted pd-empty">No duties yet</div>}
        </div>
        {canEdit && (
          <form
            className="row pd-add"
            onSubmit={(e) => {
              e.preventDefault();
              add(adding);
              setAdding("");
            }}
          >
            <input className="input" value={adding} onChange={(e) => setAdding(e.target.value)} placeholder="Add a duty" aria-label="Add a duty" data-testid="pd-add" />
            <button className="btn" type="submit" disabled={!adding.trim()}>
              <Plus size={15} /> Add
            </button>
            {aiOn && (
              <button className="btn" type="button" onClick={() => void suggest()} disabled={asking} data-testid="pd-suggest">
                {asking ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />} Suggest more
              </button>
            )}
          </form>
        )}
        {suggested.length > 0 && (
          <div className="pd-suggested" data-testid="pd-suggested">
            {suggested.map((d) => (
              <button key={d} className="pd-chip" onClick={() => take(d)} title="Add">
                <Plus size={13} /> {d}
              </button>
            ))}
            {suggested.length > 1 && (
              <button
                className="btn btn-sm"
                onClick={() => {
                  const all = [...suggested];
                  const next = groups.length ? groups.map((g, i) => (i === groups.length - 1 ? { ...g, items: [...g.items, ...all] } : g)) : [{ heading: "", items: all }];
                  save(next);
                  setSuggested([]);
                }}
              >
                Add all
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
