// Reminders (the owner, 5 Nov 2026): what needs doing to look after people and stay compliant, most urgent first.
// Probation reviews, fixed-term contracts ending, licences and permits running out, onboarding, payslips, and the
// SARS and Compensation Fund dates. Each has the button that does it; the dated duties are marked done here.
import { Link } from "react-router-dom";
import { BellRing, Check } from "lucide-react";
import { useState } from "react";
import { api, fmtDate } from "../api";
import { useAuth } from "../auth";
import { Empty, Loading, PageHead, useLoad, useToast } from "../ui";
import type { Reminder } from "@shared/people";

export function Reminders() {
  const toast = useToast();
  const { can } = useAuth();
  const { data, error, reload } = useLoad(() => api.get<{ reminders: Reminder[] }>("/api/reminders"), []);
  const [busy, setBusy] = useState<string | null>(null);
  const done = async (r: Reminder) => {
    setBusy(r.key);
    try {
      await api.post("/api/reminders/done", { key: r.key });
      toast("Marked done");
      reload();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="content">
      <PageHead title="Reminders" />
      {error ? (
        <div className="callout t-bad">{error}</div>
      ) : !data ? (
        <Loading />
      ) : !data.reminders.length ? (
        <div className="card">
          <Empty icon={<BellRing size={34} />} title="Nothing due" />
        </div>
      ) : (
        <div className="card">
          <div className="rem-list" data-testid="reminders">
            {data.reminders.map((r) => (
              <div key={r.key} className="rem-row">
                <span className={`rem-dot ${r.tone}`} aria-label={r.tone === "bad" ? "overdue" : r.tone === "warn" ? "soon" : "coming up"} />
                <div className="rem-main">
                  <b>{r.title}</b>
                  {r.detail && <span className="dim">{r.detail}</span>}
                  {!r.detail && r.due && <span className="dim">{fmtDate(r.due)}</span>}
                </div>
                <div className="rem-actions">
                  <Link className={`btn btn-sm${r.tone === "info" ? "" : " btn-primary"}`} to={r.link}>
                    {r.action}
                  </Link>
                  {r.canMarkDone && can(r.doneCap ?? "pay") && (
                    <button className="btn btn-sm btn-ghost" disabled={busy === r.key} onClick={() => void done(r)} data-testid="reminder-done">
                      <Check size={14} /> Done
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
