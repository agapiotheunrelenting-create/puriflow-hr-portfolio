// The hiring report (the owner, 5 Nov 2026): how many applied and got how far, how long hiring takes, how soon
// applicants hear back, where the people hired came from, and each vacancy's funnel. Counted by the date people applied.
import { useState } from "react";
import { Link } from "react-router-dom";
import { BarChart3 } from "lucide-react";
import { api } from "../api";
import { Empty, Loading, PageHead, useLoad } from "../ui";
import { FilterPills } from "../components/ShowMore";

type Funnel = { applications: number; shortlisted: number; interviewed: number; offered: number; hired: number };
type Report = {
  days: number;
  totals: Funnel;
  rates: { shortlisted: number | null; interviewed: number | null; hired: number | null };
  timeToHire: { medianDays: number | null; averageDays: number | null; hires: number };
  firstReply: { medianHours: number | null; answered: number; waiting: number };
  regretsOwed: number;
  sources: (Funnel & { source: string; hiredRate: number | null; shortlistRate: number | null })[];
  vacancies: (Funnel & { id: number; title: string; status: string | null; medianDaysToHire: number | null; regretsOwed: number })[];
};

const PERIODS = [
  { id: "30", label: "30 days" },
  { id: "90", label: "90 days" },
  { id: "365", label: "12 months" },
  { id: "0", label: "All time" },
] as const;
type Period = (typeof PERIODS)[number]["id"];

const STEPS: { key: keyof Funnel; label: string }[] = [
  { key: "applications", label: "Applied" },
  { key: "shortlisted", label: "Shortlisted" },
  { key: "interviewed", label: "Interviewed" },
  { key: "offered", label: "Offered" },
  { key: "hired", label: "Hired" },
];

const pct = (n: number | null) => (n == null ? "—" : `${n}%`);
const days = (n: number | null) => (n == null ? "—" : `${n} ${n === 1 ? "day" : "days"}`);
const hours = (n: number | null) => (n == null ? "—" : n < 1 ? "under 1 h" : n < 48 ? `${Math.round(n)} h` : `${Math.round((n / 24) * 10) / 10} days`);

export function HiringReport() {
  const [period, setPeriod] = useState<Period>("90");
  const { data, error } = useLoad(() => api.get<Report>(`/api/reports/hiring?days=${period}`), [period]);
  return (
    <div className="content">
      <PageHead title="Hiring report" actions={<FilterPills label="Period" value={period} onChange={setPeriod} options={PERIODS.map((p) => ({ id: p.id, label: p.label }))} />} />
      {error ? (
        <div className="callout t-bad">{error}</div>
      ) : !data ? (
        <Loading />
      ) : !data.totals.applications ? (
        <div className="card">
          <Empty icon={<BarChart3 size={34} />} title="No applications in this period" />
        </div>
      ) : (
        <div className="stack" style={{ gap: 16 }} data-testid="hiring-report">
          <div className="grid grid-4 stats">
            <Tile value={String(data.totals.applications)} label="Applications" />
            <Tile value={`${data.totals.hired}`} label={`Hired · ${pct(data.rates.hired)}`} />
            <Tile value={days(data.timeToHire.medianDays)} label="Time to hire" />
            <Tile
              value={hours(data.firstReply.medianHours)}
              label={`First reply${data.firstReply.waiting ? ` · ${data.firstReply.waiting} waiting` : ""}`}
              warn={data.firstReply.waiting > 0}
            />
          </div>

          <div className="card card-pad stack" style={{ gap: 10 }}>
            <h2>How far people got</h2>
            <div className="funnel" role="list">
              {STEPS.map((s) => {
                const n = data.totals[s.key];
                const w = Math.max(2, Math.round((n / data.totals.applications) * 100));
                return (
                  <div key={s.key} className="funnel-row" role="listitem">
                    <span className="funnel-label">{s.label}</span>
                    <span className="funnel-bar" aria-hidden="true">
                      <i style={{ width: `${w}%` }} />
                    </span>
                    <b className="tabular">{n}</b>
                  </div>
                );
              })}
            </div>
            {data.regretsOwed > 0 && (
              <div className="callout t-warn">
                {data.regretsOwed} {data.regretsOwed === 1 ? "person" : "people"} turned down haven't been told. Open the vacancy and choose Regrets owed.
              </div>
            )}
          </div>

          <div className="card">
            <div className="card-head">
              <h2>Where they came from</h2>
            </div>
            <table className="tbl stackable">
              <thead>
                <tr>
                  <th>Source</th>
                  <th className="num">Applied</th>
                  <th className="num">Shortlisted</th>
                  <th className="num">Interviewed</th>
                  <th className="num">Hired</th>
                  <th className="num">Hired of applied</th>
                </tr>
              </thead>
              <tbody>
                {data.sources.map((s) => (
                  <tr key={s.source}>
                    <td className="primary" data-label="Source">
                      <b>{s.source}</b>
                    </td>
                    <td className="num tabular" data-label="Applied">{s.applications}</td>
                    <td className="num tabular" data-label="Shortlisted">{s.shortlisted}</td>
                    <td className="num tabular" data-label="Interviewed">{s.interviewed}</td>
                    <td className="num tabular" data-label="Hired">{s.hired}</td>
                    <td className="num tabular" data-label="Hired of applied">{pct(s.hiredRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {data.vacancies.length > 0 && (
            <div className="card">
              <div className="card-head">
                <h2>By vacancy</h2>
              </div>
              <table className="tbl stackable">
                <thead>
                  <tr>
                    <th>Vacancy</th>
                    <th className="num">Applied</th>
                    <th className="num">Shortlisted</th>
                    <th className="num">Interviewed</th>
                    <th className="num">Offered</th>
                    <th className="num">Hired</th>
                    <th className="num">Time to hire</th>
                    <th className="num">Regrets owed</th>
                  </tr>
                </thead>
                <tbody>
                  {data.vacancies.map((v) => (
                    <tr key={v.id}>
                      <td className="primary" data-label="Vacancy">
                        <Link to={`/vacancies/${v.id}`}>
                          <b>{v.title}</b>
                        </Link>
                        {v.status === "closed" && <span className="dim"> · closed</span>}
                      </td>
                      <td className="num tabular" data-label="Applied">{v.applications}</td>
                      <td className="num tabular" data-label="Shortlisted">{v.shortlisted}</td>
                      <td className="num tabular" data-label="Interviewed">{v.interviewed}</td>
                      <td className="num tabular" data-label="Offered">{v.offered}</td>
                      <td className="num tabular" data-label="Hired">{v.hired}</td>
                      <td className="num tabular" data-label="Time to hire">{days(v.medianDaysToHire)}</td>
                      <td className="num tabular" data-label="Regrets owed">
                        {v.regretsOwed ? <Link to={`/vacancies/${v.id}`}>{v.regretsOwed}</Link> : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Tile({ value, label, warn }: { value: string; label: string; warn?: boolean }) {
  return (
    <div className="card stat">
      <div>
        <div className="val" style={warn ? { color: "var(--warn-fg)" } : undefined}>
          {value}
        </div>
        <div className="lbl">{label}</div>
      </div>
    </div>
  );
}
