// Before & after: any two points of a contract, letter, HR form or template side by side in one place. The details
// that changed (old struck through, new highlighted), and the whole wording with removed words struck through and new
// ones highlighted; by default only the changed lines, with the rest folded away.
import { Fragment, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { ChevronDown, ChevronUp, GitCompare, Lock } from "lucide-react";
import type { FieldDiff, LineDiff } from "@shared/redline";
import { api, fmtDateTime } from "../api";
import { Empty, Loading, Modal, useLoad } from "../ui";
import "./docs.css";

export type CompareType = "form" | "contract" | "letter" | "template" | "wording";
type Point = { key: string; label: string; at: string | null; by: string | null };
type Data = { title: string; tabs: ("changes" | "document")[]; points: Point[]; before: string | null; after: string; changes: FieldDiff[]; lines: LineDiff[] };

const pointText = (p: Point) => [p.label, p.at ? fmtDateTime(p.at) : null, p.by].filter(Boolean).join(" · ");

/** Lines kept on each side of a change when only the changes are shown. */
const CONTEXT = 1;

export function BeforeAfter({ type, id, onClose }: { type: CompareType; id: string | number; onClose: () => void }) {
  const [pick, setPick] = useState<{ before?: string; after?: string }>({});
  const qs = new URLSearchParams();
  if (pick.before !== undefined) qs.set("before", pick.before);
  if (pick.after !== undefined) qs.set("after", pick.after);
  const { data, error } = useLoad(() => api.get<Data>(`/api/compare/${type}/${encodeURIComponent(String(id))}${qs.size ? `?${qs}` : ""}`), [type, id, pick.before, pick.after]);
  const [tab, setTab] = useState<"changes" | "document" | null>(null);
  const shown = tab && data?.tabs.includes(tab) ? tab : data ? (data.tabs.includes("changes") && (data.changes.length || !data.tabs.includes("document")) ? "changes" : "document") : null;
  const changedLines = data ? data.lines.filter((l) => l.op !== "same").length : 0;

  return (
    <Modal full title="Before & after" onClose={onClose}>
      {error ? (
        <div className="callout t-bad" style={{ margin: 16 }}>
          {error}
        </div>
      ) : !data ? (
        <Loading />
      ) : (
        <div className="ba">
          <div className="ba-head">
            <b className="ba-title">{data.title}</b>
            <div className="ba-picks">
              <label>
                <span>Before</span>
                <select className="select" value={data.before ?? ""} onChange={(e) => setPick({ ...pick, before: e.target.value, after: data.after })}>
                  <option value="">—</option>
                  {data.points.map((p) => (
                    <option key={p.key} value={p.key} disabled={p.key === data.after}>
                      {pointText(p)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>After</span>
                <select className="select" value={data.after} onChange={(e) => setPick({ before: data.before ?? "", after: e.target.value })}>
                  {data.points.map((p) => (
                    <option key={p.key} value={p.key}>
                      {pointText(p)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {data.tabs.length > 1 && (
              <div className="seg" role="tablist">
                <button role="tab" aria-pressed={shown === "changes"} aria-selected={shown === "changes"} onClick={() => setTab("changes")}>
                  Changes{data.before ? ` (${data.changes.length})` : ""}
                </button>
                <button role="tab" aria-pressed={shown === "document"} aria-selected={shown === "document"} onClick={() => setTab("document")}>
                  Document{data.before && changedLines ? ` (${changedLines})` : ""}
                </button>
              </div>
            )}
          </div>
          {!data.before ? (
            <>
              <Empty icon={<GitCompare size={28} />} title="No earlier version" />
              {shown === "document" && <Redline lines={data.lines} onlyChanges={false} />}
            </>
          ) : shown === "changes" ? (
            <Changes changes={data.changes} />
          ) : (
            <DocumentDiff lines={data.lines} />
          )}
        </div>
      )}
    </Modal>
  );
}

function Changes({ changes }: { changes: FieldDiff[] }) {
  if (!changes.length) return <Empty icon={<GitCompare size={28} />} title="No differences" />;
  return (
    <div className="ba-changes">
      {changes.map((c) => (
        <div key={c.key} className="ba-change">
          <div className="ba-label">{c.label}</div>
          {c.hidden ? (
            <div className="ba-lock">
              <Lock size={13} /> changed (restricted)
            </div>
          ) : (
            <div className="ba-values">
              <div className="ba-old">{c.old ?? <span className="ba-blank">blank</span>}</div>
              <div className="ba-new">{c.new ?? <span className="ba-blank">blank</span>}</div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function DocumentDiff({ lines }: { lines: LineDiff[] }) {
  const [only, setOnly] = useState(true);
  const changed = useMemo(() => lines.flatMap((l, i) => (l.op === "same" ? [] : [i])), [lines]);
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState(-1);
  useEffect(() => setAt(-1), [lines]);
  const go = (step: 1 | -1) => {
    if (!changed.length) return;
    const next = at < 0 ? (step > 0 ? 0 : changed.length - 1) : (at + step + changed.length) % changed.length;
    setAt(next);
    box.current?.querySelector(`[data-line="${changed[next]}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" });
  };
  if (!changed.length) return <Empty icon={<GitCompare size={28} />} title="The wording is the same" />;
  return (
    <>
      <div className="ba-doc-tools">
        <label className="check">
          <input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} />
          <span>Only what changed</span>
        </label>
        <span className="ba-nav">
          <button className="icon-btn" aria-label="Previous change" onClick={() => go(-1)}>
            <ChevronUp size={16} />
          </button>
          <span>{at < 0 ? (changed.length === 1 ? "1 change" : `${changed.length} changes`) : `${at + 1} of ${changed.length}`}</span>
          <button className="icon-btn" aria-label="Next change" onClick={() => go(1)}>
            <ChevronDown size={16} />
          </button>
        </span>
      </div>
      <div ref={box}>
        <Redline lines={lines} onlyChanges={only} current={at >= 0 ? changed[at] : undefined} />
      </div>
    </>
  );
}

/** The wording, line by line: removed lines struck through, new ones highlighted, edited ones word by word. */
function Redline({ lines, onlyChanges, current }: { lines: LineDiff[]; onlyChanges: boolean; current?: number }) {
  const [open, setOpen] = useState<Set<number>>(new Set());
  useEffect(() => setOpen(new Set()), [lines, onlyChanges]);
  // which unchanged lines stay in view: near a change, or in a run someone opened
  const near = useMemo(() => {
    const keep = new Set<number>();
    lines.forEach((l, i) => {
      if (l.op !== "same") for (let k = i - CONTEXT; k <= i + CONTEXT; k++) keep.add(k);
    });
    return keep;
  }, [lines]);
  const out: ReactElement[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (onlyChanges && lines[i]!.op === "same" && !near.has(i)) {
      // a run of unchanged lines, folded
      let j = i;
      while (j < lines.length && lines[j]!.op === "same" && !near.has(j)) j++;
      if (!open.has(i)) {
        const start = i;
        out.push(
          <button key={`fold-${i}`} className="ba-fold" onClick={() => setOpen(new Set([...open, start]))}>
            {j - i === 1 ? "1 line the same" : `${j - i} lines the same`}
          </button>,
        );
        i = j - 1;
        continue;
      }
      for (let k = i; k < j; k++) out.push(<Line key={k} n={k} l={lines[k]!} />);
      i = j - 1;
      continue;
    }
    out.push(<Line key={i} n={i} l={lines[i]!} current={current === i} />);
  }
  return <div className="ba-doc">{out}</div>;
}

function Line({ l, n, current }: { l: LineDiff; n: number; current?: boolean }) {
  const cls = `ba-line k-${l.kind} op-${l.op}${current ? " current" : ""}`;
  if (l.op === "change")
    return (
      <div className={cls} data-line={n}>
        {l.parts.map((p, i) => (p.op === "same" ? <Fragment key={i}>{p.text}</Fragment> : p.op === "del" ? <del key={i}>{p.text}</del> : <ins key={i}>{p.text}</ins>))}
      </div>
    );
  return (
    <div className={cls} data-line={n}>
      {l.op === "del" ? <del>{l.text}</del> : l.op === "add" ? <ins>{l.text}</ins> : l.text}
    </div>
  );
}

/** A button that opens Before & after. */
export function BeforeAfterButton({ type, id, className = "btn", label = "Before & after" }: { type: CompareType; id: string | number; className?: string; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className={className} onClick={() => setOpen(true)}>
        <GitCompare size={15} /> {label}
      </button>
      {open && <BeforeAfter type={type} id={id} onClose={() => setOpen(false)} />}
    </>
  );
}
