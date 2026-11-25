import type { ReactNode } from "react";

// Tiny renderer for the handout text in interview packs and Elara's answers: headings, lists,
// tables, bold, and (only when the caller says how to render them) links.
type LinkRender = (label: string, href: string, key: number) => ReactNode;

function inline(s: string, link?: LinkRender): ReactNode[] {
  const out: ReactNode[] = [];
  const re = link ? /\*\*(.+?)\*\*|\[([^\]\n]+)\]\(([^)\s]+)\)/g : /\*\*(.+?)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    if (m[1] !== undefined) out.push(<b key={k++}>{m[1]}</b>);
    else out.push(link!(m[2], m[3], k++));
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

export function Markdown({ text, link }: { text: string; link?: LinkRender }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const blocks: ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^\s*\|/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) {
        const cells = lines[i].trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      const [head, ...body] = rows;
      blocks.push(
        <div className="md-table table-wrap" key={k++}>
          <table>
            <thead>
              <tr>{head?.map((c, j) => <th key={j}>{inline(c, link)}</th>)}</tr>
            </thead>
            <tbody>
              {body.map((r, ri) => (
                <tr key={ri}>{r.map((c, j) => <td key={j}>{inline(c, link)}</td>)}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*•]\s+/, ""));
      blocks.push(
        <ul key={k++} style={{ margin: "6px 0", paddingLeft: 20 }}>
          {items.map((t, j) => (
            <li key={j}>{inline(t, link)}</li>
          ))}
        </ul>,
      );
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (h) {
      blocks.push(
        <h4 key={k++} style={{ margin: "12px 0 6px" }}>
          {inline(h[2], link)}
        </h4>,
      );
      i++;
      continue;
    }
    if (line.trim()) blocks.push(<p key={k++}>{inline(line, link)}</p>);
    i++;
  }
  return <div>{blocks}</div>;
}
