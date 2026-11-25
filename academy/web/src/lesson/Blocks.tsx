// Renders a lesson's content. Text is turned into React elements from parsed spans (never raw HTML), so a lesson
// file can't inject markup.
import { Fragment, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  AlertTriangle,
  Ban,
  BookMarked,
  Check,
  ChevronDown,
  ClipboardCheck,
  ClipboardCopy,
  Gavel,
  Info,
  Lightbulb,
  Mail,
  MessageSquareQuote,
  ScrollText,
  ShieldCheck,
  Sparkles,
  Theater,
  UserCheck,
  X,
} from "lucide-react";
import { trackById } from "@shared/academy";
import { CALLOUT_KINDS, inline, plain, type Block, type CalloutKind, type Option } from "@shared/lesson-format";
import { DecideBlock, OrderBlock } from "./Scenario";

const CALLOUT_ICONS: Record<CalloutKind, typeof Info> = {
  key: Sparkles,
  rule: ShieldCheck,
  tip: Lightbulb,
  warning: AlertTriangle,
  example: BookMarked,
  scenario: Theater,
  say: MessageSquareQuote,
  dont: Ban,
  law: Gavel,
  note: Info,
  who: UserCheck,
};

/** Who a ":::for" part is written for. Learners never see this (their lessons arrive already filtered); the owner's
 *  review shows every part, labelled. */
function forLabel(tracks: string[]) {
  const name = (id: string) => trackById(id)?.title ?? id;
  const only = tracks.filter((t) => !t.startsWith("-")).map(name);
  const not = tracks.filter((t) => t.startsWith("-")).map((t) => name(t.slice(1)));
  return only.length ? `Only for ${only.join(", ")}` : `For everyone except ${not.join(", ")}`;
}

/** Inline text: bold, italic, code, links (internal links stay in the app). Square-bracket placeholders like [Name]
 *  are highlighted in email templates. */
export function Text({ s, placeholders = false }: { s: string; placeholders?: boolean }) {
  const spans = useMemo(() => inline(s), [s]);
  return (
    <>
      {spans.map((x, i) => {
        if (x.k === "b") return <strong key={i}>{x.text}</strong>;
        if (x.k === "i") return <em key={i}>{x.text}</em>;
        if (x.k === "c") return <code key={i}>{x.text}</code>;
        if (x.k === "a") {
          if (x.href.startsWith("https://"))
            return (
              <a key={i} href={x.href} target="_blank" rel="noopener noreferrer">
                {x.text}
              </a>
            );
          if (x.href.startsWith("#"))
            return (
              <a key={i} href={x.href} onClick={(e) => (e.preventDefault(), document.getElementById(x.href.slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" }))}>
                {x.text}
              </a>
            );
          return (
            <Link key={i} to={x.href}>
              {x.text}
            </Link>
          );
        }
        if (!placeholders) return <Fragment key={i}>{x.text}</Fragment>;
        return <Fragment key={i}>{x.text.split(/(\[[^\]\n]{1,60}\])/).map((part, j) => (/^\[.+\]$/.test(part) ? <mark key={j} className="ph">{part}</mark> : part))}</Fragment>;
      })}
    </>
  );
}

function CheckBlock({ b }: { b: Extract<Block, { t: "check" }> }) {
  const [picked, setPicked] = useState<number[]>([]);
  const [shown, setShown] = useState(false);
  const right = b.options.map((o, i) => (o.correct ? i : -1)).filter((i) => i >= 0);
  const correct = shown && picked.length === right.length && picked.every((i) => right.includes(i));
  const choose = (i: number) => {
    if (b.multi) {
      setShown(false);
      setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i]));
    } else {
      setPicked([i]);
      setShown(true);
    }
  };
  return (
    <div className="lb-check" role="group" aria-label="Quick check">
      <div className="lb-check-head">
        <span className="lb-tag">Quick check</span>
        {b.multi && <span className="tiny dim">Choose all that apply</span>}
      </div>
      <p className="lb-q">
        <Text s={b.q} />
      </p>
      <div className="opts">
        {b.options.map((o: Option, i) => {
          const on = picked.includes(i);
          const state = shown && on ? (o.correct ? "right" : "wrong") : shown && b.multi && o.correct ? "missed" : "";
          return (
            <button key={i} className={`opt ${on ? "on" : ""} ${state}`} aria-pressed={on} onClick={() => choose(i)}>
              <span className={`mark ${b.multi ? "sq" : ""}`}>{shown && on ? o.correct ? <Check size={14} /> : <X size={14} /> : null}</span>
              <span className="grow">
                <Text s={o.text} />
                {shown && on && (
                  <span className="why">
                    <Text s={o.why} />
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      {b.multi && !shown && (
        <button className="btn ghost sm" disabled={!picked.length} onClick={() => setShown(true)}>
          Check my answer
        </button>
      )}
      {shown && <p className={`lb-verdict ${correct ? "good" : "bad"}`}>{correct ? "That's right." : b.multi ? "Not quite: look again at the options marked." : "Not quite. Try another option."}</p>}
    </div>
  );
}

function EmailBlock({ b }: { b: Extract<Block, { t: "email" }> }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    const text = `Subject: ${b.subject}\n\n${b.body.replace(/\*\*(.+?)\*\*/g, "$1")}`;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const t = document.createElement("textarea");
      t.value = text;
      document.body.appendChild(t);
      t.select();
      document.execCommand("copy");
      t.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2200);
  }
  return (
    <figure className="lb-email">
      <figcaption>
        <span className="row" style={{ gap: 8 }}>
          <Mail size={17} />
          <b>{b.title}</b>
        </span>
        <button className="btn ghost sm" onClick={copy} aria-label={`Copy the email: ${b.title}`}>
          {copied ? <Check size={15} /> : <ClipboardCopy size={15} />} {copied ? "Copied" : "Copy"}
        </button>
      </figcaption>
      {b.when && (
        <p className="lb-email-when">
          <b>Use when:</b> <Text s={b.when} />
        </p>
      )}
      <div className="lb-email-subject">
        <span>Subject</span>
        <Text s={b.subject} placeholders />
      </div>
      <div className="lb-email-body">
        {b.body.split(/\n{2,}/).map((para, i) => (
          <p key={i}>
            {para.split("\n").map((line, j, all) => (
              <Fragment key={j}>
                {/^\s*[-•]\s+/.test(line) ? "• " : ""}
                <Text s={line.replace(/^\s*[-•]\s+/, "")} placeholders />
                {j < all.length - 1 && <br />}
              </Fragment>
            ))}
          </p>
        ))}
      </div>
    </figure>
  );
}

function Deeper({ b }: { b: Extract<Block, { t: "deeper" }> }) {
  return (
    <details className="lb-deeper">
      <summary>
        <ScrollText size={17} />
        <span className="grow">
          <span className="tiny">Go deeper</span>
          <b>{b.title}</b>
        </span>
        <ChevronDown size={18} className="chev" />
      </summary>
      <div className="lb-deeper-body">
        <Blocks blocks={b.blocks} />
      </div>
    </details>
  );
}

export function Blocks({ blocks }: { blocks: Block[] }) {
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.t) {
          case "h":
            return b.level === 2 ? (
              <h2 key={i} id={b.id} className="lb-h2">
                <Text s={b.text} />
              </h2>
            ) : (
              <h3 key={i} id={b.id} className="lb-h3">
                <Text s={b.text} />
              </h3>
            );
          case "p":
            return (
              <p key={i} className="lb-p">
                <Text s={b.text} />
              </p>
            );
          case "ul":
          case "ol": {
            const L = b.t;
            return (
              <L key={i} className={`lb-list ${b.t}`}>
                {b.items.map((x, j) => (
                  <li key={j}>
                    <Text s={x} />
                  </li>
                ))}
              </L>
            );
          }
          case "callout": {
            const Icon = CALLOUT_ICONS[b.kind];
            return (
              <aside key={i} className={`lb-callout ${b.kind}`}>
                <div className="lb-callout-title">
                  <Icon size={18} />
                  <span>{b.title === CALLOUT_KINDS[b.kind] ? b.title : <Text s={b.title} />}</span>
                </div>
                <div className="lb-callout-body">
                  <Blocks blocks={b.blocks} />
                </div>
              </aside>
            );
          }
          case "table":
            return (
              <div key={i} className={`lb-table ${b.head.length === 2 ? "two" : ""}`} tabIndex={0} role="region" aria-label="Table (scrolls sideways)">
                <table>
                  <thead>
                    <tr>
                      {b.head.map((h, j) => (
                        <th key={j} scope="col">
                          <Text s={h} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j}>
                        {r.map((c, k) =>
                          k === 0 ? (
                            <th key={k} scope="row" data-label={plain(b.head[k] ?? "")}>
                              {c ? <Text s={c} /> : null}
                            </th>
                          ) : (
                            <td key={k} data-label={plain(b.head[k] ?? "")}>
                              {c ? <Text s={c} /> : null}
                            </td>
                          ),
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "check":
            return <CheckBlock key={i} b={b} />;
          case "flow":
            return (
              <ol key={i} className="lb-flow">
                {b.steps.map((s, j) => (
                  <li key={j}>
                    <span className="n">{j + 1}</span>
                    <div>
                      <b>
                        {/* the step's number is drawn beside it; a "1 · " typed in the title would repeat it */}
                        <Text s={s.title.replace(/^\d+\s*·\s*/, "")} />
                      </b>
                      <p>
                        <Text s={s.text} />
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            );
          case "terms":
            return (
              <dl key={i} className="lb-terms">
                {b.items.map((x, j) => (
                  <div key={j}>
                    <dt>
                      <Text s={x.term} />
                    </dt>
                    <dd>
                      <Text s={x.def} />
                    </dd>
                  </div>
                ))}
              </dl>
            );
          case "email":
            return <EmailBlock key={i} b={b} />;
          case "deeper":
            return <Deeper key={i} b={b} />;
          case "observe":
            return (
              <section key={i} className="lb-observe" aria-labelledby={`observe-${i}`}>
                <h3 id={`observe-${i}`}>
                  <ClipboardCheck size={19} aria-hidden="true" /> What your manager signs off
                </h3>
                <ul>
                  {b.items.map((x, j) => (
                    <li key={j}>
                      <Check size={16} aria-hidden="true" />
                      <span>
                        <Text s={x} />
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            );
          case "decide":
            return <DecideBlock key={i} b={b} />;
          case "order":
            return <OrderBlock key={i} b={b} />;
          case "for":
            return (
              <div key={i} className="lb-for">
                <span className="lb-for-label">{forLabel(b.tracks)}</span>
                <Blocks blocks={b.blocks} />
              </div>
            );
          case "figure":
            return (
              <figure key={i} className="lb-figure">
                <img src={b.src} alt={b.alt} loading="lazy" decoding="async" />
                {b.caption && (
                  <figcaption>
                    <Text s={b.caption} />
                  </figcaption>
                )}
              </figure>
            );
        }
      })}
    </>
  );
}
