import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { CalendarPlus } from "lucide-react";
import { LEAVE_LABELS, type Balance, type LeaveType } from "@shared/team";
import { saParts } from "@shared/sa-time";
import { api, fmtDate } from "../api";
import { useAuth } from "../auth";
import { Badge, Empty, Loading, PageHead, useLoad, useToast } from "../ui";
import { LeaveModal } from "../components/LeaveModal";
import { countOf } from "@shared/words";

type Data = {
  employees: { id: number; first_name: string; last_name: string; job_title: string | null; start_date: string | null; days_per_week: number | null; balances: { annual: Balance; sick: Balance; family: Balance } | null }[];
  upcoming: { id: number; employee_id: number; name: string; type: LeaveType; start_date: string; end_date: string; days: number; note: string | null }[];
};

export function Leave() {
  const nav = useNavigate();
  const { can } = useAuth();
  const toast = useToast();
  const [record, setRecord] = useState(false);
  const { data, error, reload } = useLoad(() => api.get<Data>("/api/leave"), []);
  if (error)
    return (
      <div className="content">
        <PageHead title="Leave" />
        <div className="callout t-bad">{error}</div>
      </div>
    );
  if (!data) return <Loading />;
  // today in South Africa (the device's UTC date is yesterday until 02:00)
  const today = saParts(new Date()).date;
  return (
    <div className="content">
      <PageHead
        title="Leave"
        sub={
          <>
            Who's away, and everyone's leave balances.
            <br />
            BCEA: annual 15 days a year (18 for a six-day week), sick 30 per 3 years (36), 3 family a year.
          </>
        }
        actions={
          can("team.edit") &&
          data.employees.length > 0 && (
            <button className="btn btn-primary" onClick={() => setRecord(true)}>
              <CalendarPlus size={16} /> Record leave
            </button>
          )
        }
      />
      <div className="grid grid-side">
        <div className="card">
          <div className="card-head">
            <h3>Balances</h3>
          </div>
          {!data.employees.length ? (
            <Empty title="No employees yet" />
          ) : (
            <table className="tbl stackable">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th className="num">Annual</th>
                  <th className="num">Sick</th>
                  <th className="num">Family</th>
                </tr>
              </thead>
              <tbody>
                {data.employees.map((e) => (
                  <tr key={e.id} className="clickable" onClick={() => nav(`/team/${e.id}`)}>
                    <td className="primary" data-label="Employee">
                      <Link to={`/team/${e.id}`} onClick={(ev) => ev.stopPropagation()} style={{ color: "inherit", textDecoration: "none" }}>
                        <b>
                          {e.first_name} {e.last_name}
                        </b>
                      </Link>
                      <div className="dim">{e.job_title}</div>
                    </td>
                    {(["annual", "sick", "family"] as const).map((k, i) => {
                      const b = e.balances?.[k];
                      return (
                        <td key={k} className="num tabular" data-label={LEAVE_LABELS[k]}>
                          {!b ? (
                            // said once, not in every column
                            <span className="dim">{i === 0 ? "No start date" : "—"}</span>
                          ) : b.entitled === 0 && b.taken === 0 && b.note ? (
                            // none yet by law (first months of service): the reason, not a puzzling "0 / 0"
                            <span className="dim" style={{ fontSize: 12.5 }}>
                              {b.note}
                            </span>
                          ) : (
                            <span style={{ color: b.balance < 0 ? "var(--bad-fg)" : undefined }} title={b.note}>
                              {b.balance} <span className="dim">/ {b.entitled}</span>
                            </span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <div className="card">
          <div className="card-head">
            <h3>On leave now & coming up</h3>
          </div>
          {!data.upcoming.length ? (
            <div className="card-body muted">Nobody is on leave.</div>
          ) : (
            data.upcoming.map((l) => (
              <div
                key={l.id}
                className="doc-row clickable"
                style={{ cursor: "pointer" }}
                role="link"
                tabIndex={0}
                onClick={() => nav(`/team/${l.employee_id}`)}
                onKeyDown={(e) => e.key === "Enter" && nav(`/team/${l.employee_id}`)}
              >
                <div style={{ flex: 1 }}>
                  <b>{l.name}</b>
                  <div className="dim">
                    {LEAVE_LABELS[l.type]} · {fmtDate(l.start_date)}
                    {l.end_date !== l.start_date ? ` – ${fmtDate(l.end_date)}` : ""} · {countOf(Number(l.days), "day")}
                  </div>
                </div>
                {l.start_date <= today ? <Badge tone="violet">Away now</Badge> : <Badge tone="info">Upcoming</Badge>}
              </div>
            ))
          )}
        </div>
      </div>
      {record && (
        <LeaveModal
          employees={data.employees.map((e) => ({ id: e.id, name: `${e.first_name} ${e.last_name}`, balances: e.balances, daysPerWeek: e.days_per_week }))}
          onClose={() => setRecord(false)}
          onDone={() => {
            setRecord(false);
            toast("Leave recorded");
            reload();
          }}
        />
      )}
    </div>
  );
}
