// On the employee page (the owner, 5 Nov 2026): where probation stands, when it needs a decision, and the onboarding
// checklist for someone new. What the file shows ticks itself; the rest HR ticks.
import { Link, useNavigate } from "react-router-dom";
import { useState } from "react";
import { CheckCircle2, Circle, ClipboardCheck, Link2, Wallet } from "lucide-react";
import { api, fmtDate, fmtRand } from "../../api";
import { Badge, useLoad, useToast } from "../../ui";
import { useAuth } from "../../auth";
import type { ProbationStatus } from "@shared/people";
import type { ProRata } from "@shared/team";

type Item = { key: string; label: string; auto?: string; goTo?: "contracts" | "documents" | "details" | "academy" | "duties" | "pay" | "letters"; field?: string; category?: string; done: boolean; at: string | null; by: string | null };
/** Where a checklist step's Open lands on the employee page: a tab, and the field or kind of document there. */
export type OpenTarget = { tab: "contracts" | "documents" | "details"; field?: string; category?: string };
export type People = {
  onboarding: { items: Item[]; done: number; total: number; show: boolean } | null;
  /** on notice, or left in the last 60 days: the leaving checklist */
  offboarding?: { items: Item[]; done: number; total: number; endDate: string | null } | null;
  probation: ProbationStatus | null;
  /** a month not worked in full (started or left in it): what the salary comes to, for people who see pay */
  proRata?: (ProRata & { period: string; full?: boolean })[];
};

export function useEmployeePeople(id: number) {
  return useLoad(() => api.get<People>(`/api/employees/${id}/people`), [id]);
}

const reviewLink = (id: number) => `/hr-documents/new?kind=probation_review&employee=${id}`;

/** Only when a decision is due: from two weeks before probation ends, and after it if none was made. */
export function ProbationLine({ id, p, canEdit }: { id: number; p: ProbationStatus | null | undefined; canEdit: boolean }) {
  if (!p || (p.state !== "due" && p.state !== "overdue")) return null;
  const overdue = p.state === "overdue";
  return (
    <div className={`callout ${overdue ? "t-bad" : "t-warn"} row-between`} style={{ marginBottom: 16, gap: 10, flexWrap: "wrap" }} data-testid="probation-line">
      <span>
        <b>
          {overdue ? `Probation ended ${fmtDate(p.lastDay)} with no review.` : `Probation ends ${fmtDate(p.lastDay)}${p.daysLeft ? ` (in ${p.daysLeft} day${p.daysLeft === 1 ? "" : "s"})` : " (today)"}.`}
        </b>{" "}
        {overdue ? "Confirm, extend or end it in writing." : "Hold the probation review before then."}
      </span>
      {canEdit && (
        <Link className="btn btn-sm btn-primary" to={reviewLink(id)}>
          <ClipboardCheck size={14} /> Probation review
        </Link>
      )}
    </div>
  );
}

/** A tick shows at once and goes back if the save fails. */
function useTicks(id: number, onChanged: () => void) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [over, setOver] = useState<Record<string, boolean>>({});
  const isDone = (i: Item) => (i.key in over ? over[i.key]! : i.done);
  const tick = async (i: Item) => {
    const next = !isDone(i);
    setOver((m) => ({ ...m, [i.key]: next }));
    setBusy(i.key);
    try {
      await api.put(`/api/employees/${id}/onboarding/${i.key}`, { done: next });
      onChanged();
    } catch (e) {
      setOver((m) => {
        const { [i.key]: _gone, ...rest } = m;
        return rest;
      });
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  return { busy, isDone, tick };
}

function TickList({ items, isDone, busy, canEdit, onTick, opens, onOpen }: { items: Item[]; isDone: (i: Item) => boolean; busy: string | null; canEdit: boolean; onTick: (i: Item) => void; opens: (i: Item) => boolean; onOpen: (i: Item) => void }) {
  return (
    <div className="onb-list">
      {items.map((i) => (
        <div key={i.key} className={`onb-row${isDone(i) ? " done" : ""}`}>
          {i.auto ? (
            <span className="onb-mark" aria-label={i.done ? "done" : "not yet"}>
              {i.done ? <CheckCircle2 size={18} /> : <Circle size={18} />}
            </span>
          ) : (
            <input type="checkbox" className="onb-check" checked={isDone(i)} disabled={!canEdit || busy === i.key} onChange={() => void onTick(i)} aria-label={i.label} />
          )}
          <span className="onb-label">
            {i.label}
            {i.done && i.at && <span className="dim"> · {i.by ? `${i.by.split(" ")[0]}, ` : ""}{fmtDate(i.at)}</span>}
          </span>
          {!isDone(i) && opens(i) && (
            <button className="btn btn-ghost btn-sm" onClick={() => onOpen(i)}>
              Open
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

/**
 * The leaving checklist (the owner, 23 Nov 2026: A6), while on notice and for 60 days after the last day; gone once
 * everything is done. Final pay, the final payslip and the Certificate of Service tick themselves.
 */
export function OffboardingCard({ id, o, canEdit, onChanged }: { id: number; o: People["offboarding"]; canEdit: boolean; onChanged: () => void }) {
  const nav = useNavigate();
  const { can } = useAuth();
  const { busy, isDone, tick } = useTicks(id, onChanged);
  if (!o || o.done === o.total) return null;
  const doneNow = o.items.filter(isDone).length;
  const go = (i: Item) => {
    if (i.goTo === "pay") return nav(o.endDate ? `/pay?period=${o.endDate.slice(0, 7)}` : "/pay");
    if (i.goTo === "letters") return nav(`/letters?employee=${id}&template=certificate-of-service`);
  };
  const opens = (i: Item) => canEdit && (i.goTo === "letters" || (i.goTo === "pay" && can("pay")));
  return (
    <div className="card" data-testid="offboarding">
      <div className="card-head">
        <h3>Leaving{o.endDate ? ` · last day ${fmtDate(o.endDate)}` : ""}</h3>
        <Badge tone="warn">
          {doneNow} of {o.total}
        </Badge>
      </div>
      <div className="progress" aria-hidden="true" style={{ margin: "0 20px" }}>
        <i style={{ width: `${Math.round((doneNow / o.total) * 100)}%` }} />
      </div>
      <TickList items={o.items} isDone={isDone} busy={busy} canEdit={canEdit} onTick={tick} opens={opens} onOpen={go} />
    </div>
  );
}

/** The checklist for someone new (their first 90 days); gone once everything is done. */
export function OnboardingCard({
  id,
  o,
  canEdit,
  onOpen,
  onChanged,
  onDetailsLink,
}: {
  id: number;
  o: People["onboarding"];
  canEdit: boolean;
  onOpen: (t: OpenTarget) => void;
  onChanged: () => void;
  /** the details they give themselves: one link instead of each field (the owner, 23 Nov 2026) */
  onDetailsLink?: () => void;
}) {
  const nav = useNavigate();
  const { can } = useAuth();
  const { busy, isDone, tick } = useTicks(id, onChanged);
  // a details link already out: not offered again (a new one would stop it)
  const { data: link } = useLoad(() => api.get<{ live: { expires_at: string } | null }>(`/api/employees/${id}/details-link`).catch(() => ({ live: null })), [id]);
  if (!o || !o.show || o.done === o.total) return null;
  // each Open lands where the step is done: the field to fill in, the kind of document, their Academy invite, Pay
  const go = (i: Item) => {
    if (i.goTo === "duties") return nav(`/hr-documents/new?kind=duties_responsibilities&employee=${id}`);
    if (i.goTo === "academy") return nav(`/academy?invite=${id}`);
    if (i.goTo === "pay") return nav("/pay");
    if (i.goTo === "letters") return nav(`/letters?employee=${id}`);
    if (i.goTo) onOpen({ tab: i.goTo, field: i.field, category: i.category });
  };
  const opens = (i: Item) => !!i.goTo && (i.goTo !== "pay" || can("pay")) && (i.goTo !== "academy" || can("academy"));
  const doneNow = o.items.filter(isDone).length;
  // what the details link asks them for: their ID, tax number, bank and emergency contact
  const theirs = o.items.filter((i) => ["id", "tax", "bank", "emergency"].includes(i.key) && !isDone(i));
  const offerLink = canEdit && !!onDetailsLink && theirs.length > 0 && link && !link.live;
  const pct = Math.round((doneNow / o.total) * 100);
  return (
    <div className="card" data-testid="onboarding">
      <div className="card-head">
        <h3>Onboarding</h3>
        <span className="row" style={{ gap: 8 }}>
          {offerLink && (
            <button className="btn btn-sm btn-primary" onClick={onDetailsLink} data-testid="onboarding-details-link">
              <Link2 size={14} /> Send details link
            </button>
          )}
          {link?.live && theirs.length > 0 && <Badge tone="dim">Details link out</Badge>}
          <Badge tone="info">
            {doneNow} of {o.total}
          </Badge>
        </span>
      </div>
      <div className="progress" aria-hidden="true" style={{ margin: "0 20px" }}>
        <i style={{ width: `${pct}%` }} />
      </div>
      <TickList items={o.items} isDone={isDone} busy={busy} canEdit={canEdit} onTick={tick} opens={(i) => opens(i) && canEdit} onOpen={go} />
    </div>
  );
}

const monthName = (period: string) => new Date(`${period}-15T12:00:00Z`).toLocaleDateString("en-ZA", { month: "long", year: "numeric", timeZone: "UTC" });
const dayMonth = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString("en-ZA", { day: "numeric", month: "short", timeZone: "UTC" });

/**
 * Pay for a month not worked in full (the owner, 11 Nov 2026: "on their file how much they need to get paid for the
 * month"): the salary for the hours scheduled from the start date (or to the last day), as Pay and the payslip work it out.
 */
export function ProRataLine({ rows }: { rows: People["proRata"] }) {
  if (!rows?.length) return null;
  return (
    <div className="callout t-info pro-rata" style={{ marginBottom: 16 }} data-testid="pro-rata">
      {rows.map((r) => (
        <div key={r.period} className="row-between" style={{ gap: 10, flexWrap: "wrap" }}>
          <span>
            <Wallet size={15} style={{ verticalAlign: -2 }} /> <b>{monthName(r.period)}: {fmtRand(r.amount)}</b>{" "}
            <span className="dim">
              {r.full ? (
                "full month"
              ) : (
                <>
                  pro rata · {r.workedHours} of {r.monthHours} hours{r.started ? ` from ${dayMonth(r.from)}` : ""}
                  {r.left ? ` to ${dayMonth(r.to)}` : ""}
                </>
              )}
            </span>
          </span>
          <Link to={`/pay?period=${r.period}`}>Pay</Link>
        </div>
      ))}
    </div>
  );
}
