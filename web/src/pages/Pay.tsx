import { useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ChevronLeft, ChevronRight, Copy, Download, AlertTriangle, CheckCircle2, Plus, Trash2, FileText, Send } from "lucide-react";
import { payTotals, type PayFigures, type PaySettings, type ProRata } from "@shared/team";
import { api, fmtRand } from "../api";
import { AmountInput, Badge, Empty, Field, Loading, Modal, PageHead, useAppConfig, useLoad, useToast } from "../ui";
import { SA_TZ, saMonth } from "@shared/sa-time";
import { countOf, parseAmount } from "@shared/words";

type Row = {
  employee: { id: number; name: string; employee_no: string; job_title: string | null; salary: number | null };
  figures: PayFigures | null;
  totals: ReturnType<typeof payTotals> | null;
  proRata: ProRata | null;
  updated_at: string | null;
  hasHistory: boolean;
  /** the month's payslip: issued when, emailed when, and whether the figures changed after it */
  payslip: { issued_at: string; emailed_at: string | null; changed: boolean } | null;
};

const shift = (p: string, d: number) => {
  const [y, m] = p.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + d, 1));
  return dt.toISOString().slice(0, 7);
};
const fmtHours = (h: number) => `${Number(h.toFixed(2))} h`;
const dayMonth = (iso: string) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-ZA", { timeZone: SA_TZ, day: "numeric", month: "short" });
const monthName = (p: string) => new Date(p + "-01T12:00:00Z").toLocaleDateString("en-ZA", { timeZone: SA_TZ, month: "long", year: "numeric" });

export function Pay() {
  const toast = useToast();
  // a reminder can open a month (?period=2026-10)
  const [sp] = useSearchParams();
  const [period, setPeriod] = useState(() => (/^\d{4}-\d{2}$/.test(sp.get("period") ?? "") ? sp.get("period")! : saMonth()));
  const [issuing, setIssuing] = useState(false);
  const { data, error, reload } = useLoad(() => api.get<{ period: string; settings: PaySettings; rows: Row[] }>(`/api/pay?period=${period}`), [period]);
  const [edit, setEdit] = useState<Row | null>(null);
  const [copying, setCopying] = useState(false);
  if (error)
    return (
      <div className="content">
        <PageHead title="Pay" />
        <div className="callout t-bad">{error}</div>
      </div>
    );
  if (!data) return <Loading />;
  const done = data.rows.filter((r) => r.figures);
  const sum = (k: "gross" | "net" | "uifEmployer" | "sdl" | "ctc" | "deductions") => done.reduce((s, r) => s + (r.totals?.[k] ?? 0), 0);
  const sumF = (k: "paye" | "uifEmployee") => done.reduce((s, r) => s + (r.figures?.[k] ?? 0), 0);
  const warnings = done.filter((r) => r.totals?.warnings.length);

  const exportCsv = () => {
    const head = ["Employee no", "Name", "Basic", "Overtime", "Commission", "Allowances", "Gross", "PAYE", "UIF employee", "Other deductions", "Net", "UIF employer", "SDL", "Cost to company"];
    const lines = done.map((r) => [
      r.employee.employee_no,
      r.employee.name,
      r.figures!.basic,
      r.figures!.overtime ?? 0,
      r.figures!.commission ?? 0,
      r.figures!.allowances ?? 0,
      r.totals!.gross,
      r.figures!.paye,
      r.figures!.uifEmployee,
      r.totals!.otherDed,
      r.totals!.net,
      r.totals!.uifEmployer,
      r.totals!.sdl,
      r.totals!.ctc,
    ]);
    // text that a spreadsheet would run as a formula (=, +, -, @ at the start) is kept as text
    const cell = (c: unknown) => {
      const v = typeof c === "number" ? String(c) : String(c ?? "").replace(/^([=+\-@\t\r])/, "'$1");
      return `"${v.replace(/"/g, '""')}"`;
    };
    const csv = [head, ...lines].map((l) => l.map(cell).join(",")).join("\r\n");
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    a.download = `Puriflow pay ${period}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };

  return (
    <div className="content">
      <PageHead
        title="Pay"
        sub="Each month's pay from the accountant's figures, with UIF checked."
        actions={
          <>
            <button
              className="btn"
              disabled={copying}
              onClick={async () => {
                setCopying(true);
                try {
                  const r = await api.post<{ filled: number; skipped: { name: string; reason: string }[] }>(`/api/pay/${period}/fill`);
                  const names = r.skipped.slice(0, 3).map((x) => `${x.name} (${x.reason.toLowerCase()})`);
                  const skipped = r.skipped.length ? ` · not ${names.join(", ")}${r.skipped.length > 3 ? ` and ${r.skipped.length - 3} more` : ""}` : "";
                  toast(r.filled ? `Filled for ${countOf(r.filled, "employee")} from their files: check PAYE, overtime and commission${skipped}` : `Everyone already has figures${skipped}`);
                  reload();
                } catch (e) {
                  toast((e as Error).message, true);
                } finally {
                  setCopying(false);
                }
              }}
            >
              <Copy size={16} /> {copying ? "Filling…" : "Fill this month"}
            </button>
            <button className="btn" onClick={exportCsv} disabled={!done.length}>
              <Download size={16} /> Export CSV
            </button>
            <button className="btn btn-primary" onClick={() => setIssuing(true)} disabled={!done.length} data-testid="issue-payslips">
              <FileText size={16} /> Payslips
            </button>
          </>
        }
      />
      <div className="row" style={{ marginBottom: 16 }}>
        <button className="icon-btn" onClick={() => setPeriod(shift(period, -1))} aria-label="Previous month">
          <ChevronLeft size={20} />
        </button>
        <h2 style={{ minWidth: 170, textAlign: "center" }}>{monthName(period)}</h2>
        <button className="icon-btn" onClick={() => setPeriod(shift(period, 1))} aria-label="Next month">
          <ChevronRight size={20} />
        </button>
        <span className="dim">
          {done.length} of {data.rows.length} entered
        </span>
      </div>

      <div className="grid grid-4 stats" style={{ marginBottom: 16 }}>
        {[
          ["Gross pay", sum("gross")],
          ["Net pay to staff", sum("net")],
          [data.settings.sdlEnabled ? "PAYE, UIF and SDL to SARS" : "PAYE + UIF to SARS", sumF("paye") + sumF("uifEmployee") + sum("uifEmployer") + sum("sdl")],
          ["Total cost to company", sum("ctc")],
        ].map(([l, v]) => (
          <div key={l as string} className="card stat">
            <div>
              <div className="val" style={{ fontSize: 20 }}>
                {fmtRand(v as number)}
              </div>
              <div className="lbl">{l}</div>
            </div>
          </div>
        ))}
      </div>
      {warnings.length > 0 && (
        <div className="callout t-warn" style={{ marginBottom: 16 }}>
          <b>
            <AlertTriangle size={14} style={{ verticalAlign: -2 }} /> {warnings.length} to check
          </b>
          {warnings.map((w) => (
            <div key={w.employee.id}>
              {w.employee.name}: {w.totals!.warnings.join(" ")}
            </div>
          ))}
        </div>
      )}

      <div className="card">
        {!data.rows.length ? (
          <Empty title="No employees yet" />
        ) : (
          <div className="table-wrap">
            <table className="tbl stackable">
              <thead>
                <tr>
                  <th>Employee</th>
                  <th className="num">Gross</th>
                  <th className="num">PAYE</th>
                  <th className="num">UIF</th>
                  <th className="num">Other</th>
                  <th className="num">Net</th>
                  <th className="num">Cost to company</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr
                    key={r.employee.id}
                    className="clickable"
                    tabIndex={0}
                    aria-label={`${r.employee.name}: ${r.figures ? "change" : "enter"} ${monthName(period)} pay`}
                    onClick={() => setEdit(r)}
                    onKeyDown={(ev) => ev.key === "Enter" && ev.target === ev.currentTarget && setEdit(r)}
                  >
                    <td className="primary" data-label="Employee">
                      <b>{r.employee.name}</b>
                      <div className="dim">{r.employee.job_title}</div>
                      {r.payslip && (
                        <Badge tone={r.payslip.changed ? "warn" : "good"}>{r.payslip.changed ? "Changed since payslip" : r.payslip.emailed_at ? "Payslip emailed" : "Payslip issued"}</Badge>
                      )}
                      {r.proRata && (
                        <Badge tone="info">
                          Pro rata · {r.proRata.started ? `from ${dayMonth(r.proRata.from)}` : ""}
                          {r.proRata.started && r.proRata.left ? " " : ""}
                          {r.proRata.left ? `to ${dayMonth(r.proRata.to)}` : ""}
                        </Badge>
                      )}
                    </td>
                    {r.figures && r.totals ? (
                      <>
                        <td className="num tabular" data-label="Gross">{fmtRand(r.totals.gross)}</td>
                        <td className="num tabular" data-label="PAYE">{fmtRand(r.figures.paye)}</td>
                        <td className="num tabular" data-label="UIF">{fmtRand(r.figures.uifEmployee)}</td>
                        <td className="num tabular" data-label="Other">{fmtRand(r.totals.otherDed)}</td>
                        <td className="num tabular" data-label="Net"><b>{fmtRand(r.totals.net)}</b></td>
                        <td className="num tabular" data-label="Cost to company">{fmtRand(r.totals.ctc)}</td>
                        <td className="num">
                          {r.totals.warnings.length ? <AlertTriangle size={16} color="var(--warn-fg)" /> : <CheckCircle2 size={16} color="var(--good-fg)" />}
                        </td>
                      </>
                    ) : (
                      <td colSpan={7} className="dim" data-label="Status">
                        <span className="row" style={{ gap: 8, display: "inline-flex" }}>
                          <Badge tone="warn">Not entered</Badge>
                          <button className="btn btn-sm btn-soft" onClick={(ev) => (ev.stopPropagation(), setEdit(r))}>
                            Enter figures
                          </button>
                        </span>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <p className="dim" style={{ marginTop: 12 }}>
        UIF {Number((data.settings.uifRate * 100).toFixed(2))}% + {Number((data.settings.uifRate * 100).toFixed(2))}% up to R{data.settings.uifCeiling.toLocaleString("en-US")} a month · SDL {data.settings.sdlEnabled ? "on" : "off"}
      </p>
      {edit && <PayModal row={edit} period={period} settings={data.settings} onClose={() => setEdit(null)} onSaved={() => { setEdit(null); reload(); toast("Saved"); }} />}
      {issuing && <PayslipsModal rows={data.rows} period={period} onClose={() => setIssuing(false)} onDone={reload} />}
    </div>
  );
}

function PayModal({ row, period, settings, onClose, onSaved }: { row: Row; period: string; settings: PaySettings; onClose: () => void; onSaved: () => void }) {
  // a starter's or leaver's first entry starts at the pro rata basic (contract clause 6.5)
  const pro = row.proRata;
  const fresh: PayFigures = { basic: pro ? pro.amount : (row.employee.salary ?? 0), paye: 0, uifEmployee: 0, other: [] };
  // UIF worked out from the start (it started at 0 and needed "Use the calculated UIF")
  const init: PayFigures = row.figures ?? { ...fresh, uifEmployee: payTotals(fresh, settings).uifExpected };
  const [f, setF] = useState<PayFigures>({ ...init, other: init.other ?? [] });
  const [netText, setNetText] = useState(init.netAccountant != null ? String(init.netAccountant) : "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const t = payTotals({ ...f, netAccountant: parseAmount(netText) }, settings);
  const num = (k: keyof PayFigures) => (
    <AmountInput className="input tabular" value={(f[k] as number | undefined) ?? null} onValue={(n) => setF((cur) => ({ ...cur, [k]: n ?? 0 }))} />
  );
  // hours for the payslip (BCEA s33): whole or part hours
  const hoursInput = (k: "overtimeHours" | "sundayHours") => (
    <input
      className="input tabular"
      inputMode="decimal"
      value={f[k] ? String(f[k]) : ""}
      onChange={(e) => {
        const n = Number(e.target.value.replace(",", "."));
        setF((cur) => ({ ...cur, [k]: e.target.value.trim() === "" || !(n >= 0) ? 0 : Math.min(744, n) }));
      }}
    />
  );
  const save = async () => {
    if (busy) return;
    setError(null);
    const net = netText.trim() ? parseAmount(netText) : null;
    if (netText.trim() && net === null) return setError("Enter the accountant's net pay as a number, for example 8450 or 8 450,00.");
    // a deduction needs a name to make sense on the CSV and the payslip check; empty lines are dropped
    const other = (f.other ?? []).filter((o) => o.label.trim() || o.amount);
    if (other.some((o) => !o.label.trim())) return setError("Name each other deduction, for example Staff loan.");
    setBusy(true);
    try {
      // when these figures were opened (none yet: null), so a newer save by someone else is never overwritten
      await api.put(`/api/pay/${period}/${row.employee.id}`, { ...f, other, netAccountant: net, expectedUpdatedAt: row.updated_at });
      onSaved();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      wide
      title={`${row.employee.name} — ${monthName(period)}`}
      onClose={onClose}
      footer={
        <>
          {row.figures && (
            <a className="btn btn-ghost" href={`/api/pay/${period}/${row.employee.id}/payslip`} target="_blank" rel="noreferrer" data-testid="payslip-view">
              <FileText size={15} /> Payslip
            </a>
          )}
          <button className="btn" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            {busy ? "Saving…" : "Save"}
          </button>
        </>
      }
    >
      {pro && row.employee.salary != null && (
        <div className="callout t-info row-between" style={{ marginBottom: 12, gap: 12, flexWrap: "wrap" }}>
          <span>
            <b>Pro rata {fmtRand(pro.amount)}</b>
            <span style={{ display: "block" }}>
              {[pro.started ? `Started ${dayMonth(pro.from)}` : "", pro.left ? `last day ${dayMonth(pro.to)}` : ""].filter(Boolean).join(", ")} · {fmtRand(row.employee.salary)} ×{" "}
              {fmtHours(pro.workedHours)} of {fmtHours(pro.monthHours)} scheduled
            </span>
          </span>
          {f.basic !== pro.amount && (
            <button className="btn btn-sm" onClick={() => setF((cur) => ({ ...cur, basic: pro.amount }))}>
              Use as basic
            </button>
          )}
        </div>
      )}
      <div className="grid grid-2" style={{ alignItems: "start" }}>
        <div className="stack">
          <div className="label">Earnings</div>
          <div className="grid grid-2">
            <Field label="Basic salary" hint={row.employee.salary != null && f.basic !== row.employee.salary ? `on file: ${fmtRand(row.employee.salary)}` : undefined}>
              {num("basic")}
            </Field>
            <Field label="Overtime">{num("overtime")}</Field>
            <Field label="Overtime hours" hint="for the payslip">{hoursInput("overtimeHours")}</Field>
            <Field label="Sunday / public holiday hours">{hoursInput("sundayHours")}</Field>
            <Field label="Commission / bonus">{num("commission")}</Field>
            <Field label="Allowances">{num("allowances")}</Field>
          </div>
          <div className="label">Deductions (from the accountant)</div>
          <div className="grid grid-2">
            <Field label="PAYE">{num("paye")}</Field>
            <Field label="UIF (employee)" hint={`should be ≈ R${t.uifExpected.toFixed(2)}`}>
              <div className="row" style={{ flexWrap: "nowrap", gap: 6 }}>
                {num("uifEmployee")}
                <button className="btn btn-sm" type="button" onClick={() => setF({ ...f, uifEmployee: t.uifExpected })} title="Use the calculated UIF">
                  Use
                </button>
              </div>
            </Field>
          </div>
          {(f.other ?? []).map((o, i) => (
            <div key={i} className="row" style={{ flexWrap: "nowrap" }}>
              <input className="input" placeholder="e.g. Staff loan" value={o.label} onChange={(e) => setF({ ...f, other: f.other!.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
              <AmountInput
                className="input tabular"
                style={{ maxWidth: 130 }}
                aria-label={`${o.label || "Other deduction"} amount`}
                value={o.amount}
                onValue={(n) => setF((cur) => ({ ...cur, other: cur.other!.map((x, j) => (j === i ? { ...x, amount: n ?? 0 } : x)) }))}
              />
              <button className="icon-btn" onClick={() => setF({ ...f, other: f.other!.filter((_, j) => j !== i) })} aria-label="Remove">
                <Trash2 size={15} />
              </button>
            </div>
          ))}
          <button className="btn btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => setF({ ...f, other: [...(f.other ?? []), { label: "", amount: 0 }] })}>
            <Plus size={14} /> Other deduction
          </button>
          <Field label="Net pay on the accountant's payslip" hint="optional — used to check">
            <input className="input tabular" inputMode="decimal" value={netText} onChange={(e) => setNetText(e.target.value)} />
          </Field>
          <Field label="Notes">
            <input className="input" value={f.notes ?? ""} onChange={(e) => setF({ ...f, notes: e.target.value })} />
          </Field>
        </div>
        <div className="card card-pad" style={{ background: "var(--surface-2)" }}>
          <div className="label" style={{ marginBottom: 10 }}>
            Summary
          </div>
          <dl className="kv">
            <dt className="muted">Gross pay</dt>
            <dd className="tabular" style={{ margin: 0 }}>{fmtRand(t.gross)}</dd>
            <dt className="muted">Deductions</dt>
            <dd className="tabular" style={{ margin: 0 }}>– {fmtRand(t.deductions)}</dd>
            <dt><b>Net pay</b></dt>
            <dd className="tabular" style={{ margin: 0 }}><b>{fmtRand(t.net)}</b></dd>
            <dt className="muted">UIF (company)</dt>
            <dd className="tabular" style={{ margin: 0 }}>{fmtRand(t.uifEmployer)}</dd>
            <dt className="muted">SDL</dt>
            <dd className="tabular" style={{ margin: 0 }}>{fmtRand(t.sdl)}</dd>
            <dt><b>Cost to company</b></dt>
            <dd className="tabular" style={{ margin: 0 }}><b>{fmtRand(t.ctc)}</b></dd>
          </dl>
          {t.warnings.length > 0 ? (
            <div className="callout t-warn" style={{ marginTop: 14 }}>
              {t.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          ) : (
            <div className="callout t-good" style={{ marginTop: 14 }}>Figures check out.</div>
          )}
          {error && <div className="callout t-bad" style={{ marginTop: 10 }}>{error}</div>}
        </div>
      </div>
    </Modal>
  );
}

/** Issue the month's payslips (the owner, 5 Nov 2026): filed in each personnel file, and emailed when chosen. */
function PayslipsModal({ rows, period, onClose, onDone }: { rows: Row[]; period: string; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const emailOn = !!useAppConfig()?.emailEnabled;
  const withFigures = rows.filter((r) => r.figures);
  // first time, or the figures changed since: ticked; already issued and unchanged: not
  const [chosen, setChosen] = useState<number[]>(withFigures.filter((r) => !r.payslip || r.payslip.changed).map((r) => r.employee.id));
  const [email, setEmail] = useState(emailOn);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ issued: number[]; emailed: number[]; skipped: { id: number; name: string; reason: string }[] } | null>(null);
  const issue = async () => {
    setBusy(true);
    try {
      const r = await api.post<NonNullable<typeof result>>(`/api/pay/${period}/payslips`, { employeeIds: chosen, email: emailOn && email });
      setResult(r);
      toast(`${countOf(r.issued.length, "payslip")} issued${r.emailed.length ? `, ${r.emailed.length} emailed` : ""}`);
      onDone();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Payslips · ${monthName(period)}`}
      onClose={onClose}
      footer={
        result ? (
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        ) : (
          <>
            <button className="btn" onClick={onClose}>
              Cancel
            </button>
            <button className="btn btn-primary" disabled={busy || !chosen.length} onClick={() => void issue()} data-testid="payslips-issue">
              <Send size={15} /> {busy ? "Issuing…" : `Issue ${chosen.length || ""}`.trim()}
            </button>
          </>
        )
      }
    >
      {result ? (
        <div className="stack" style={{ gap: 10 }} data-testid="payslips-result">
          <div className="callout t-good">
            {countOf(result.issued.length, "payslip")} filed in the personnel files{result.emailed.length ? `; ${result.emailed.length} emailed` : ""}.
          </div>
          {result.skipped.map((x) => (
            <div key={`${x.id}-${x.reason}`} className="callout t-warn">
              <b>{x.name}:</b> {x.reason}
            </div>
          ))}
        </div>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {withFigures.map((r) => (
            <div key={r.employee.id} className="row-between" style={{ gap: 10 }}>
              <label className="check" style={{ flex: 1, minWidth: 0 }}>
                <input type="checkbox" checked={chosen.includes(r.employee.id)} onChange={(e) => setChosen((c) => (e.target.checked ? [...c, r.employee.id] : c.filter((x) => x !== r.employee.id)))} />
                <span>
                  {r.employee.name}
                  {r.payslip && <span className="dim"> · {r.payslip.changed ? "changed since issued" : "issued"}</span>}
                </span>
              </label>
              <a className="btn btn-sm btn-ghost" href={`/api/pay/${period}/${r.employee.id}/payslip`} target="_blank" rel="noreferrer">
                View
              </a>
            </div>
          ))}
          {emailOn && (
            <label className="check" style={{ marginTop: 6 }}>
              <input type="checkbox" checked={email} onChange={(e) => setEmail(e.target.checked)} />
              <span>Email each person their payslip</span>
            </label>
          )}
        </div>
      )}
    </Modal>
  );
}
