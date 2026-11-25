// Resources: links to read more about water, treatment, standards and the industry, by topic, with a search. Each
// link says who it's from and whether it's an official body, a reference, a company or Puriflow. They open outside
// the Academy (a new tab, or the phone's browser when the Academy is installed).
import { useMemo, useState } from "react";
import { ExternalLink, Search } from "lucide-react";
import { KIND_LABELS, RESOURCE_CATEGORIES, RESOURCES, type Resource, type ResourceCategory } from "@shared/academy-resources";

const KEY = "academy.resources.topic";
const readTopic = (): ResourceCategory | "all" => {
  try {
    const v = localStorage.getItem(KEY);
    return RESOURCE_CATEGORIES.some((c) => c.id === v) ? (v as ResourceCategory) : "all";
  } catch {
    return "all";
  }
};

const host = (url: string) => new URL(url).hostname.replace(/^www\./, "");

export function ResourceItem({ r }: { r: Resource }) {
  return (
    <a className="card flat tap res-item" href={r.url} target="_blank" rel="noopener noreferrer">
      <span className="grow">
        <b>{r.title}</b>
        <span className="res-meta">
          <span className={`chip res-kind ${r.kind}`}>{KIND_LABELS[r.kind]}</span>
          <span className="small mid">{r.source === r.title ? host(r.url) : r.source}</span>
        </span>
        {r.note && <span className="small dim">{r.note}</span>}
      </span>
      <ExternalLink size={16} aria-label="Opens outside the Academy" className="res-out" />
    </a>
  );
}

export function Resources() {
  const [topic, setTopic] = useState<ResourceCategory | "all">(readTopic);
  const [q, setQ] = useState("");
  const pick = (t: ResourceCategory | "all") => {
    setTopic(t);
    try {
      localStorage.setItem(KEY, t);
    } catch {
      /* not kept: fine */
    }
  };

  const words = q.trim().toLowerCase();
  const found = useMemo(
    () =>
      RESOURCES.filter(
        (r) =>
          (words ? `${r.title} ${r.source} ${r.note ?? ""} ${host(r.url)}`.toLowerCase().includes(words) : true) &&
          (topic === "all" || words ? true : r.categories.includes(topic)),
      ),
    [words, topic],
  );
  // "All", not searching: grouped by topic; otherwise one list
  const groups = !words && topic === "all" ? RESOURCE_CATEGORIES.map((c) => ({ c, items: found.filter((r) => r.categories[0] === c.id) })).filter((g) => g.items.length) : null;

  return (
    <div className="stack-lg fade-in">
      <p className="res-note small">Outside sites. Where one differs from our lessons, follow the lessons.</p>

      <div className="res-search">
        <Search size={18} aria-hidden="true" />
        <input className="input" type="search" placeholder="Search" aria-label="Search resources" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>

      {!words && (
        <div className="res-topics" role="group" aria-label="Topics">
          {[{ id: "all" as const, label: "All" }, ...RESOURCE_CATEGORIES].map((c) => (
            <button key={c.id} className={`chip ${topic === c.id ? "" : "dim"}`} aria-pressed={topic === c.id} onClick={() => pick(c.id)}>
              {c.label}
            </button>
          ))}
        </div>
      )}

      {found.length === 0 ? (
        <p className="mid">Nothing found</p>
      ) : groups ? (
        groups.map((g) => (
          <section key={g.c.id} className="stack">
            <h2 className="res-h">{g.c.label}</h2>
            {g.items.map((r) => (
              <ResourceItem key={r.url} r={r} />
            ))}
          </section>
        ))
      ) : (
        <div className="stack">
          {found.map((r) => (
            <ResourceItem key={r.url} r={r} />
          ))}
        </div>
      )}
    </div>
  );
}
