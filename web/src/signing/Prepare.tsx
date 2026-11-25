// Prepare documents for signing, one or several at once (the owner, 10 Nov 2026: "some section i want candidates to
// choose and sign but i can select as well as for me to select what i want to fill in e.g. date, witness … take Puriflow
// Forms and implement those key features to Puriflow HR … before i send final contract either single or in bulk").
// Each document opens on its pages with the boxes already in it (the signature and date the app adds) and the boxes
// remembered for that kind of document; HR adds more the way Forms does (+ Add, then tap the page), says who fills each
// (the employee, a witness with them, or HR now) and fills in its own. Asked, the owner chose: a witness per document,
// remembered layouts that HR checks, and any PDF in the file.
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from "react";
import type { PDFDocumentProxy, PDFPageProxy, PageViewport } from "pdfjs-dist";
import { CalendarDays, ListChecks, Loader2, PenLine, Plus, Signature, Sparkles, SquareCheck, Trash2, Type, Undo2, Users, X } from "lucide-react";
import {
  BOX_KINDS,
  PAGE_SIGN,
  WHO_LABEL,
  answers,
  boxSize,
  defaultLabel,
  fillFromFile,
  formsCustomDefs,
  longDate,
  rememberable,
  rememberedAnswer,
  restoreLayout,
  signAllBoxes,
  signAllCount,
  slotOf,
  unfilled,
  mustFill,
  pageSignBoxes,
  pageSignFor,
  pageSignSpot,
  withMyDetails,
  type MyDetails,
  type Box,
  type BoxKind,
  type FormsCustomDef,
  type Who,
} from "@shared/signing";
import { initialsOf } from "@shared/docmodel";
import { saToday } from "@shared/sa-time";
import { api, fetchFile } from "../api";
import { useAuth } from "../auth";
import { Loading, useAppConfig, useToast } from "../ui";
import { pdfjs } from "../docs/DocViewer";
import { SignaturePad } from "./SignaturePad";
import { MoreMenu } from "../components/MoreMenu";
import type { Stamp } from "./stamp";
import "./prepare.css";

export type PrepItem = { key: string; title: string; pdfUrl: string; layoutKey: string };
/** What sending needs: HR's answers to draw (in PDF space) and the boxes for the link. */
export type PreparedDoc = { stamps: Stamp[]; custom: FormsCustomDef[] };

type Page = { page: PDFPageProxy; vp: PageViewport; w: number; h: number };
/** A box already in the PDF (the app's own signature and date for the employee): shown, not changed. */
type Fixed = { page: number; x: number; y: number; w: number; h: number; label: string };
type Loaded = { pdf: PDFDocumentProxy; pages: Page[]; fixed: Fixed[] };

/** A form's own box named by its program, not by what it asks ("untitled12", "Text3", "Check Box 4"): shown unnamed. */
const GENERIC_NAME = /^(untitled|text|check ?box|field|fill|button|radio|choice|combo|list|undefined)[\s_.-]*\d*$/i;
function fixedLabel(a: { fieldName?: string; alternativeText?: string }) {
  const tip = (a.alternativeText ?? "").trim();
  if (tip) return tip;
  const name = (a.fieldName ?? "").trim();
  return name && !GENERIC_NAME.test(name.split(".").pop()!.trim()) ? name : "";
}
/**
 * One of the form's own boxes with one of HR's on it: it goes when the document is sent and HR's answer shows instead
 * (web/src/signing/stamp.ts, the same rule: its middle inside HR's box).
 */
const answeredByMe = (f: Fixed, boxes: Box[]) => boxes.some((b) => b.who === "me" && b.page === f.page && answers(f, b));

type Tool = { kind: BoxKind; every?: boolean; witness?: boolean };

/** A box of HR's still waiting for its answer. */
const emptyBox = (b: Box) => b.value === undefined || b.value === "" || b.value === false;

/** Plain answers HR typed before, by box name, kept on this device only (never ID, tax, bank or pay details). */
const memoryKey = (userId: number | undefined) => `phr-prep-answers:${userId ?? 0}`;
function readMemory(userId: number | undefined): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(memoryKey(userId)) ?? "{}");
    return v && typeof v === "object" ? (v as Record<string, string>) : {};
  } catch {
    return {};
  }
}
function writeMemory(userId: number | undefined, m: Record<string, string>) {
  try {
    if (Object.keys(m).length) localStorage.setItem(memoryKey(userId), JSON.stringify(m));
    else localStorage.removeItem(memoryKey(userId));
  } catch {
    /* private window: nothing remembered */
  }
}

/** A picture fetched as a data URL (the signatory's signature, for Sign all). */
async function dataUrlOf(url: string) {
  const { blob } = await fetchFile(url);
  return new Promise<string>((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => no(r.error);
    r.readAsDataURL(blob);
  });
}

type Signer = { id: number; name: string; initials: string; designation: string };

/** A box the AI suggested (routes/signing.ts find-boxes), in page points from the top-left. */
type FoundBox = { page: number; kind: BoxKind; who: Who; label: string; x: number; y: number; w: number; h: number };
/** A page as the AI reads it: its printed words with where each is, or (a scan) a picture of it. */
async function pageForAi(pg: Page, pictures: { left: number }) {
  const tc = await pg.page.getTextContent();
  const items = (tc.items as { str?: string; transform?: number[]; width?: number; height?: number }[])
    .filter((it) => it.str && it.str.trim() && it.transform)
    .map((it) => {
      const [x, base] = pg.vp.convertToViewportPoint(it.transform![4]!, it.transform![5]!);
      const h = Math.abs(it.height || it.transform![3] || 10);
      return { t: it.str!.trim().slice(0, 400), x: Math.round(x * 10) / 10, y: Math.round((base - h) * 10) / 10, w: Math.round((it.width ?? 0) * 10) / 10, h: Math.round(h * 10) / 10 };
    });
  const page = { w: pg.w, h: pg.h, items: items.slice(0, 1500) } as { w: number; h: number; items: typeof items; image?: string };
  // a page with no words to read (a scan): its picture, at a size the AI reads well
  if (items.filter((i) => /\p{L}/u.test(i.t)).length < 3 && pictures.left > 0) {
    pictures.left--;
    const scale = Math.min(2, 1100 / pg.w);
    const vp = pg.page.getViewport({ scale });
    const c = document.createElement("canvas");
    c.width = Math.ceil(vp.width);
    c.height = Math.ceil(vp.height);
    await pg.page.render({ canvas: c, canvasContext: c.getContext("2d")!, viewport: vp }).promise;
    page.image = c.toDataURL("image/jpeg", 0.6).split(",")[1];
  }
  return page;
}
const TOOLS: { label: string; tool: Tool; icon: ReactElement }[] = [
  { label: "Signature", tool: { kind: "signature" }, icon: <Signature size={15} /> },
  { label: "Initials", tool: { kind: "initials" }, icon: <Type size={15} /> },
  { label: "Initials on every page", tool: { kind: "initials", every: true }, icon: <Type size={15} /> },
  { label: "Date", tool: { kind: "date" }, icon: <CalendarDays size={15} /> },
  { label: "Text", tool: { kind: "text" }, icon: <Type size={15} /> },
  { label: "Tick box", tool: { kind: "checkbox" }, icon: <SquareCheck size={15} /> },
  { label: "Choice", tool: { kind: "choice" }, icon: <ListChecks size={15} /> },
  { label: "Witness", tool: { kind: "signature", witness: true }, icon: <Users size={15} /> },
];

/**
 * What a page draws (text, the letterhead, the footer and its wave, page numbers, lines), as cells of `cell` points: 1
 * where anything is there. For placing the employee's signature on every page on clear paper only.
 */
async function inkOf(pg: Page, cell = 2) {
  // fine enough to see the spray at the top of the letterhead's footer wave (pale, but branding)
  const scale = 2;
  const vp = pg.page.getViewport({ scale });
  const c = document.createElement("canvas");
  c.width = Math.ceil(vp.width);
  c.height = Math.ceil(vp.height);
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  await pg.page.render({ canvas: c, canvasContext: ctx, viewport: vp }).promise;
  const { data } = ctx.getImageData(0, 0, c.width, c.height);
  const cols = Math.ceil(pg.w / cell);
  const rows = Math.ceil(pg.h / cell);
  const ink = new Uint8Array(cols * rows);
  const px = cell * scale;
  for (let y = 0; y < c.height; y++)
    for (let x = 0; x < c.width; x++) {
      const i = (y * c.width + x) * 4;
      const r = data[i]!;
      const g = data[i + 1]!;
      const bl = data[i + 2]!;
      // anything not white: pale tints and colours count (branding), so the signature only goes on clear paper
      if (0.299 * r + 0.587 * g + 0.114 * bl < 245 || Math.max(r, g, bl) - Math.min(r, g, bl) > 12) ink[Math.min(rows - 1, Math.floor(y / px)) * cols + Math.min(cols - 1, Math.floor(x / px))] = 1;
    }
  c.width = 0;
  c.height = 0;
  return { ink, cols, rows, cell };
}

let seq = 0;
const newId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));

/** A box's place in PDF space (bottom-left origin) from its place on the page as shown at scale 1. */
function toPdfRect(vp: PageViewport, b: Pick<Box, "x" | "y" | "w" | "h">) {
  const [ax, ay] = vp.convertToPdfPoint(b.x, b.y);
  const [bx, by] = vp.convertToPdfPoint(b.x + b.w, b.y + b.h);
  return { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) };
}

function stampOf(b: Box, vp: PageViewport): Stamp | null {
  const rect = toPdfRect(vp, b);
  if (b.omit) return { page: b.page, rect, omit: true };
  if (b.kind === "signature") return typeof b.value === "string" && b.value.startsWith("data:image/png") ? { page: b.page, rect, image: b.value } : null;
  if (b.kind === "checkbox") return b.value === true ? { page: b.page, rect, tick: true } : null;
  const text = b.kind === "date" && typeof b.value === "string" ? longDate(b.value) : typeof b.value === "string" ? b.value.trim() : "";
  return text ? { page: b.page, rect, text } : null;
}

/** One page: drawn once for the width it is shown at, with its boxes on top. */
function PageView({
  pg,
  index,
  scale,
  boxes,
  fixed,
  selected,
  placing,
  onPlace,
  onSelect,
  onMove,
  onFixed,
  fixedOn,
}: {
  pg: Page;
  index: number;
  scale: number;
  boxes: Box[];
  fixed: Fixed[];
  selected: string | null;
  placing: boolean;
  onPlace: (page: number, x: number, y: number) => void;
  onSelect: (id: string) => void;
  onMove: (id: string, patch: Partial<Box>) => void;
  /** one of the document's own boxes tapped: filled in now, or left out */
  onFixed?: (f: Fixed) => void;
  fixedOn?: Fixed | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let cancelled = false;
    const c = canvas.current!;
    const dpr = window.devicePixelRatio || 1;
    const vp = pg.page.getViewport({ scale: scale * dpr });
    c.width = Math.round(vp.width);
    c.height = Math.round(vp.height);
    const task = pg.page.render({ canvas: c, viewport: vp });
    task.promise.catch(() => {
      if (!cancelled) c.getContext("2d")!.clearRect(0, 0, c.width, c.height);
    });
    return () => {
      cancelled = true;
      task.cancel();
    };
  }, [pg, scale]);

  // a box follows the pointer while it's dragged (or its corner while it's resized), kept on the page
  const drag = (e: ReactPointerEvent, b: Box, resize: boolean) => {
    e.stopPropagation();
    e.preventDefault();
    onSelect(b.id);
    const start = { x: e.clientX, y: e.clientY, bx: b.x, by: b.y, bw: b.w, bh: b.h };
    const el = e.currentTarget as HTMLElement;
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      /* not a live pointer (a click from a screen reader): selected, nothing to drag */
    }
    const move = (ev: PointerEvent) => {
      const dx = (ev.clientX - start.x) / scale;
      const dy = (ev.clientY - start.y) / scale;
      if (resize) onMove(b.id, { w: clamp(start.bw + dx, 10, pg.w - b.x), h: clamp(start.bh + dy, 8, pg.h - b.y) });
      else onMove(b.id, { x: clamp(start.bx + dx, 0, pg.w - b.w), y: clamp(start.by + dy, 0, pg.h - b.h) });
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  return (
    <div
      ref={sheet}
      className={`prep-page${placing ? " is-placing" : ""}`}
      style={{ width: pg.w * scale, height: pg.h * scale }}
      onPointerDown={(e) => {
        if (!placing) return;
        const r = sheet.current!.getBoundingClientRect();
        onPlace(index, (e.clientX - r.left) / scale, (e.clientY - r.top) / scale);
      }}
      data-testid={`prep-page-${index}`}
    >
      <canvas ref={canvas} style={{ width: pg.w * scale, height: pg.h * scale }} />
      {fixed
        .filter((f) => !answeredByMe(f, boxes))
        .map((f, i) => (
          <div
            key={`f${i}`}
            className={`prep-box who-her is-fixed${fixedOn === f ? " is-on" : ""}`}
            style={{ left: f.x * scale, top: f.y * scale, width: f.w * scale, height: f.h * scale }}
            title={f.label ? `${f.label} · for the employee` : "For the employee"}
            role="button"
            aria-label={`${f.label || "Box"} · the document's own, for the employee`}
            onPointerDown={(e) => {
              if (placing) return;
              e.stopPropagation();
              onFixed?.(f);
            }}
            data-testid="prep-fixed-box"
          >
            {f.label && <span>{f.label}</span>}
          </div>
        ))}
      {boxes.map((b) => (
        <div
          key={b.id}
          className={`prep-box who-${b.who}${b.omit ? " is-omit" : ""}${selected === b.id ? " is-on" : ""}`}
          style={{ left: b.x * scale, top: b.y * scale, width: b.w * scale, height: b.h * scale }}
          onPointerDown={(e) => drag(e, b, false)}
          data-box={b.id}
          role="button"
          aria-label={`${b.label} · ${WHO_LABEL[b.who]}`}
          data-testid="prep-box"
        >
          {b.omit ? (
            <span>Left out</span>
          ) : b.who === "me" && b.kind === "signature" && typeof b.value === "string" && b.value ? (
            <img src={b.value} alt="" draggable={false} />
          ) : b.who === "me" && b.kind === "checkbox" ? (
            <span>{b.value === true ? "✓" : ""}</span>
          ) : (
            <span>{b.who === "me" && typeof b.value === "string" && b.value ? (b.kind === "date" ? longDate(b.value) : b.value) : b.label}</span>
          )}
          {selected === b.id && <i className="prep-resize" onPointerDown={(e) => drag(e, b, true)} aria-hidden="true" />}
        </div>
      ))}
    </div>
  );
}

/**
 * The window's footer holds the button that finishes (always in sight): bind gives it the finish step, and state says
 * how many of HR's boxes are still empty and whether every document has opened.
 */
export function PrepareForSigning({
  items,
  onReady,
  bind,
  onState,
  fileValues = {},
  initialBoxes,
  onBoxes,
  bindNext,
  bindSnapshot,
}: {
  items: PrepItem[];
  /** a send saved part-way (SendForSigning's draft): each document's boxes and answers as they were left */
  initialBoxes?: Record<string, unknown>;
  /** every change HR makes to the boxes, to save the send as it goes */
  onBoxes?: (boxes: Record<string, Box[]>) => void;
  /** the footer's Next button: to the next of HR's boxes still empty */
  bindNext?: (next: () => void) => void;
  /** the footer's Save button: every document's boxes as they are now (those that came back from last time too) */
  bindSnapshot?: (snapshot: () => Record<string, Box[]>) => void;
  /** what HR's boxes can be filled with from the employee file (routes/signing.ts to-sign) */
  fileValues?: Record<string, string>;
  onReady: (out: Record<string, PreparedDoc>) => void;
  bind?: (finish: () => void) => void;
  onState?: (s: { todo: number; ready: boolean }) => void;
}) {
  const toast = useToast();
  const { me } = useAuth();
  const aiOn = !!useAppConfig()?.aiEnabled;
  const [finding, setFinding] = useState(false);
  const [loaded, setLoaded] = useState<Record<string, Loaded>>({});
  const [boxes, setBoxes] = useState<Record<string, Box[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [tool, setTool] = useState<Tool | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // one of the document's own boxes chosen (the employee's signature, date, initials printed as boxes in it)
  const [fixedOn, setFixedOn] = useState<Fixed | null>(null);
  const [signing, setSigning] = useState<string | null>(null);
  const [width, setWidth] = useState(720);
  const area = useRef<HTMLDivElement>(null);
  const today = saToday();

  // Who HR is when signing: the signatory profile (with its saved signature), else the user. HR's boxes fill with it as
  // they're placed (the owner, 22 Nov 2026: "it would automatically put my name, date").
  const [myDetails, setMyDetails] = useState<MyDetails | null>(null);
  useEffect(() => {
    let live = true;
    (async () => {
      const s = await api.get<{ signatory: Signer | null }>("/api/docs/signatories/me").then((r) => r.signatory).catch(() => null);
      const signature = s ? await dataUrlOf(`/api/docs/signatories/${s.id}/signature.png`).catch(() => null) : null;
      const name = s?.name || me?.name || "";
      const parts = name.trim().split(/\s+/);
      if (live)
        setMyDetails({
          name,
          designation: s?.designation ?? "",
          initials: s?.initials || (parts.length ? initialsOf(parts.slice(0, -1).join(" ") || parts[0]!, parts.length > 1 ? parts[parts.length - 1]! : "") : ""),
          signature,
          today,
        });
    })();
    return () => {
      live = false;
    };
  }, [me?.id]);

  // the documents and the boxes remembered for each kind
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const m = await pdfjs();
        const saved = await api
          .get<{ layouts: Record<string, unknown> }>(`/api/signing/layouts?keys=${encodeURIComponent(items.map((i) => i.layoutKey).join(","))}`)
          .catch(() => ({ layouts: {} as Record<string, unknown> }));
        for (const it of items) {
          const { blob } = await fetchFile(it.pdfUrl);
          const pdf = await m.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), useWasm: false, wasmUrl: "/pdfjs/wasm/", standardFontDataUrl: "/pdfjs/standard_fonts/", cMapUrl: "/pdfjs/cmaps/", cMapPacked: true }).promise;
          const pages: Page[] = [];
          const fixed: Fixed[] = [];
          for (let i = 0; i < pdf.numPages; i++) {
            const page = await pdf.getPage(i + 1);
            const vp = page.getViewport({ scale: 1 });
            pages.push({ page, vp, w: vp.width, h: vp.height });
            for (const a of (await page.getAnnotations({ intent: "display" })) as { subtype?: string; rect?: number[]; fieldName?: string; alternativeText?: string }[]) {
              if (a.subtype !== "Widget" || !a.rect) continue;
              const [x1, y1] = vp.convertToViewportPoint(a.rect[0]!, a.rect[1]!);
              const [x2, y2] = vp.convertToViewportPoint(a.rect[2]!, a.rect[3]!);
              fixed.push({ page: i, x: Math.min(x1, x2), y: Math.min(y1, y2), w: Math.abs(x2 - x1), h: Math.abs(y2 - y1), label: fixedLabel(a) });
            }
          }
          if (!live) return;
          setLoaded((l) => ({ ...l, [it.key]: { pdf, pages, fixed } }));
          // where it was left (a send saved part-way), else where the boxes went on the last document of this kind
          const left = initialBoxes?.[it.key];
          const start = Array.isArray(left) ? restoreLayout(left, pages.length, today, { keep: true }) : restoreLayout(saved.layouts[it.layoutKey], pages.length, today);
          let first = fillFromFile(start, fileValues);
          // the employee's signature at the bottom right of every page (the owner, 21 Nov 2026), placed afresh in each
          // page's clear space; a send carried on keeps what HR left (they may have removed it)
          if (!Array.isArray(left) && pageSignFor(it.key)) {
            const others = first.filter((b) => b.group !== PAGE_SIGN.group);
            const spots = [];
            for (let p = 0; p < pages.length; p++) {
              const g = await inkOf(pages[p]!);
              spots.push(pageSignSpot(g.ink, g.cols, g.rows, g.cell, pages[p]!, [...fixed.filter((f) => f.page === p), ...others.filter((b) => b.page === p)]));
            }
            if (!live) return;
            first = [...others, ...pageSignBoxes(spots)];
            const none = spots.flatMap((s, p) => (s ? [] : [p + 1]));
            if (none.length) toast(`${it.title}: no clear space at the bottom of page ${none.join(", ")}. Add the signature there yourself.`, true);
          }
          setBoxes((b) => ({ ...b, [it.key]: b[it.key] ?? first }));
        }
      } catch (e) {
        if (live) setError((e as Error).message || "That document couldn't be opened.");
      }
    })();
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the pages fit the space they have
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.max(260, Math.min(900, el.clientWidth - 24))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const item = items[at];
  const doc = item ? loaded[item.key] : undefined;
  const mine = item ? (boxes[item.key] ?? []) : [];
  // the list: a box on every page (the employee's signature, initials) is one line
  const listed = mine.filter((b, i) => !b.group || mine.findIndex((x) => x.group === b.group) === i).map((b) => ({ b, pages: b.group ? mine.filter((x) => x.group === b.group).length : 1 }));
  const sel = mine.find((b) => b.id === selected) ?? null;
  const scale = doc ? width / Math.max(...doc.pages.map((p) => p.w)) : 1;

  // what HR changed is saved with the send as it goes (opening the documents alone saves nothing)
  const touched = useRef(false);
  useEffect(() => {
    if (touched.current) onBoxes?.(boxes);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [boxes]);
  // each document's remembered boxes of HR's, once it's open: filled with my details where still empty (not saved as a
  // change on its own: opening the documents alone saves nothing)
  const autoDone = useRef(new Set<string>());
  useEffect(() => {
    if (!myDetails) return;
    const fresh = Object.keys(boxes).filter((k) => !autoDone.current.has(k));
    if (!fresh.length) return;
    for (const k of fresh) autoDone.current.add(k);
    setBoxes((all) => {
      const out = { ...all };
      for (const k of fresh) if (out[k]) out[k] = withMyDetails(out[k]!, myDetails);
      return out;
    });
  }, [boxes, myDetails]);

  const setMine = (fn: (bs: Box[]) => Box[]) => {
    if (!item) return;
    touched.current = true;
    setBoxes((all) => ({ ...all, [item.key]: fn(all[item.key] ?? []) }));
  };
  const patch = (id: string, p: Partial<Box>) => setMine((bs) => bs.map((b) => (b.id === id ? { ...b, ...p } : b)));

  /** HR's answer (in every place of a box on every page). The same answer elsewhere is offered, not assumed. */
  const answer = (b: Box, value: string | boolean) => {
    touched.current = true;
    setUndo(null);
    setMine((bs) => bs.map((x) => (x.id === b.id || (b.group && x.group === b.group) ? { ...x, value } : x)));
  };

  /** Answers put in several places at once (Sign all, "Use … in N more places?"), with what they replaced, for Undo. */
  const [undo, setUndo] = useState<{ before: Record<string, Box[]>; n: number; text?: string } | null>(null);
  const fillMany = (targets: { key: string; id: string; value: string | boolean }[], keepUndo = true) => {
    if (!targets.length) return;
    touched.current = true;
    setBoxes((all) => {
      if (keepUndo) setUndo({ before: all, n: targets.length });
      const out: Record<string, Box[]> = { ...all };
      for (const t of targets) {
        const g = (out[t.key] ?? []).find((x) => x.id === t.id)?.group;
        out[t.key] = (out[t.key] ?? []).map((x) => (x.id === t.id || (g && x.group === g) ? { ...x, value: t.value } : x));
      }
      return out;
    });
  };
  const undoFill = () => {
    if (!undo) return;
    touched.current = true;
    setBoxes(undo.before);
    setUndo(null);
  };

  /** HR's empty boxes in every document of this send. */
  const everyMine = items.flatMap((i) => (boxes[i.key] ?? []).filter((b) => b.who === "me").map((b) => ({ key: i.key, b })));
  /** Where the same answer as `b` still belongs ("Use these initials in 8 more places?"): other documents too. */
  const sameElsewhere = (b: Box) => {
    const slot = slotOf(b);
    if (!slot || slot === "date" || !item) return [];
    return everyMine.filter(({ key, b: x }) => !(key === item.key && (x.id === b.id || (b.group && x.group === b.group))) && emptyBox(x) && slotOf(x) === slot);
  };

  // Sign all (as Puriflow Forms does): the signatory's saved signature, initials, name, designation and today's date in
  // every place of HR's; a signature is drawn once when there's none saved
  const signer = useRef<Signer | null | undefined>(undefined);
  const pendingSignAll = useRef(false);
  const signAllWith = (sig: string | null, s: Signer | null) => {
    const initials = myDetails?.initials || s?.initials || (me ? initialsOf(me.name.split(" ").slice(0, -1).join(" ") || me.name, me.name.split(" ").slice(-1)[0]) : "");
    const name = myDetails?.name || s?.name || me?.name || "";
    const targets = items.flatMap((i) =>
      signAllBoxes(boxes[i.key] ?? []).flatMap((b) => {
        const slot = slotOf(b);
        const value = slot === "signature" ? sig : slot === "initials" ? initials : slot === "name" ? name : slot === "designation" ? (myDetails?.designation || s?.designation || "") : slot === "date" ? today : "";
        return value ? [{ key: i.key, id: b.id, value }] : [];
      }),
    );
    fillMany(targets);
  };
  const signAll = async () => {
    if (signer.current === undefined) signer.current = await api.get<{ signatory: Signer | null }>("/api/docs/signatories/me").then((r) => r.signatory).catch(() => null);
    const s = signer.current;
    const needsSig = items.some((i) => signAllBoxes(boxes[i.key] ?? []).some((b) => slotOf(b) === "signature"));
    if (!needsSig) return signAllWith(null, s);
    const saved = s ? await dataUrlOf(`/api/docs/signatories/${s.id}/signature.png`).catch(() => null) : null;
    if (saved) return signAllWith(saved, s);
    // no saved signature: drawn once, then used everywhere
    pendingSignAll.current = true;
    setSigning("*all*");
  };

  // remembered answers (on this device only): offered again on a box with the same name
  const [memory, setMemory] = useState<Record<string, string>>(() => readMemory(me?.id));
  const recalled = (b: Box) => {
    const slot = slotOf(b);
    return b.who === "me" && b.kind === "text" && !b.source && emptyBox(b) && slot?.startsWith("label:") ? memory[slot.slice(6)] : undefined;
  };
  const ready = everyMine.filter(({ b }) => recalled(b));
  const fillRemembered = () => fillMany(ready.map(({ key, b }) => ({ key, id: b.id, value: recalled(b)! })));
  const forget = () => {
    writeMemory(me?.id, {});
    setMemory({});
  };

  // the AI suggests where to sign on this document; HR checks the boxes (Undo takes them all off again)
  const findWithAi = async () => {
    if (!item || !doc || finding) return;
    setFinding(true);
    try {
      const pictures = { left: 6 };
      const pages = [];
      for (const pg of doc.pages) pages.push(await pageForAi(pg, pictures));
      const { boxes: found } = await api.post<{ boxes: FoundBox[] }>("/api/signing/find-boxes", { title: item.title, pages });
      const taken = (f: FoundBox) => doc.fixed.some((x) => x.page === f.page && answers(x, f)) || mine.some((x) => x.page === f.page && answers(x, f));
      const fresh: Box[] = withMyDetails(
        found.filter((f) => !taken(f)).map((f) => ({ id: newId(), ...f, ...(f.kind === "choice" ? { options: ["Yes", "No"] } : {}), ...(f.who === "me" && f.kind === "date" ? { value: today } : {}) })),
        myDetails,
      );
      if (!fresh.length) {
        toast(found.length ? "Every place to sign already has a box." : "The AI found no places to sign. Add the boxes yourself.");
        return;
      }
      touched.current = true;
      setBoxes((all) => {
        setUndo({ before: all, n: fresh.length, text: `Added ${fresh.length} box${fresh.length === 1 ? "" : "es"}: check them` });
        return { ...all, [item.key]: [...(all[item.key] ?? []), ...fresh] };
      });
      setSelected(null);
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setFinding(false);
    }
  };

  // Next: the next of HR's boxes still empty, after the one open
  const next = () => {
    const todoNow = items.flatMap((i) => unfilled(boxes[i.key] ?? []).map((b) => ({ i, b })));
    if (!todoNow.length) return;
    const here = todoNow.findIndex((t) => t.i.key === item?.key && t.b.id === selected);
    const t = todoNow[(here + 1) % todoNow.length]!;
    setAt(items.indexOf(t.i));
    setTool(null);
    setSelected(t.b.id);
    window.setTimeout(() => area.current?.querySelector(`[data-box="${t.b.id}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" }), 60);
  };
  bindNext?.(next);
  bindSnapshot?.(() => boxes);

  const place = (page: number, cx: number, cy: number) => {
    if (!tool || !doc) return;
    const make = (kind: BoxKind, who: Who, label: string, p: number, x: number, y: number): Box => {
      const { w, h } = boxSize(kind);
      const pg = doc.pages[p]!;
      return {
        id: newId(),
        kind,
        who,
        label,
        page: p,
        x: clamp(x - w / 2, 0, pg.w - w),
        y: clamp(y - h / 2, 0, pg.h - h),
        w,
        h,
        ...(kind === "choice" ? { options: ["Yes", "No"] } : {}),
        ...(who === "me" && kind === "date" ? { value: today } : {}),
      };
    };
    let added: Box[];
    if (tool.witness) {
      // a witness: their name and signature, signed with the employee on the link (switch to "Me, now" to fill them in here)
      added = [make("text", "witness", "Witness name", page, cx, cy - 26), make("signature", "witness", "Witness signature", page, cx, cy + 14)];
    } else if (tool.every) {
      const group = newId();
      added = doc.pages.map((_, p) => ({ ...make("initials", "her", "Initials", p, cx, cy), group }));
    } else {
      // put on one of the form's own boxes (the payroll form's "For office use"): HR fills that box, in its place
      const own = doc.fixed.find((f) => f.page === page && cx >= f.x && cx <= f.x + f.w && cy >= f.y && cy <= f.y + f.h);
      // a one-line box is filled whole; in a bigger one (a job description) HR's goes where it was put
      added = own && own.h > 28
        ? [make(tool.kind, "me", defaultLabel(tool.kind, "me"), page, cx, cy)]
        : own
        ? [
            {
              ...make(tool.kind, "me", own.label || defaultLabel(tool.kind, "me"), page, cx, cy),
              x: own.x,
              y: own.y,
              w: own.w,
              h: Math.max(own.h, 10),
            },
          ]
        : [make(tool.kind, "her", defaultLabel(tool.kind, "her"), page, cx, cy)];
    }
    added = withMyDetails(added, myDetails);
    setMine((bs) => [...bs, ...added]);
    setSelected(added[added.length - 1]!.id);
    setTool(null);
  };

  /**
   * One of the document's own boxes (the employee's): filled in now on this screen (the employee signing here with HR,
   * a date chosen on the calendar), or left out of what's sent. Either is a box of HR's over it; Remove undoes it.
   */
  const fixedNow = (f: Fixed, omit: boolean) => {
    const l = f.label.toLowerCase();
    const kind: BoxKind = /signature|sign\b/.test(l) ? "signature" : /initial/.test(l) ? "initials" : /\bdate\b|signed on/.test(l) ? "date" : "text";
    const box: Box = {
      id: newId(),
      kind: omit ? "text" : kind,
      who: "me",
      // the employee's answer, never HR's own (Sign all and the automatic name leave a box called "Employee …" alone)
      label: omit ? "Left out" : `Employee · ${f.label || defaultLabel(kind, "her")}`,
      page: f.page,
      x: f.x,
      y: f.y,
      w: f.w,
      h: Math.max(f.h, 10),
      ...(omit ? { omit: true } : kind === "date" ? { value: today } : {}),
    };
    setMine((bs) => [...bs, box]);
    setFixedOn(null);
    setSelected(box.id);
    if (!omit && kind === "signature") setSigning(box.id);
  };

  const remove = (b: Box, everyPage = false) => {
    setUndo(null);
    setMine((bs) => bs.filter((x) => (everyPage && b.group ? x.group !== b.group : x.id !== b.id)));
    setSelected(null);
  };

  const changeWho = (b: Box, who: Who) => {
    // a witness's box filled in by HR is still the witness's ("Witness name"), so its name stays
    const witnessBox = /^witness\b/i.test(b.label) && (who === "me" || who === "witness");
    const generic = !witnessBox && (!b.label.trim() || b.label === defaultLabel(b.kind, b.who));
    const change = { who, ...(generic ? { label: defaultLabel(b.kind, who) } : {}), ...(who === "me" && b.kind === "date" && !b.value ? { value: today } : {}), ...(who !== "me" ? { value: undefined } : {}) };
    // initials on every page are one box: all of them change together
    setMine((bs) => {
      const changed = bs.map((x) => (x.id === b.id || (b.group && x.group === b.group) ? { ...x, ...change } : x));
      return who === "me" ? changed.map((x) => (x.id === b.id || (b.group && x.group === b.group) ? withMyDetails([x], myDetails)[0]! : x)) : changed;
    });
  };

  const allLoaded = items.every((i) => loaded[i.key]);
  const todo = useMemo(() => items.flatMap((i) => unfilled(boxes[i.key] ?? []).map((b) => ({ item: i, b }))), [items, boxes]);
  useEffect(() => onState?.({ todo: todo.length, ready: allLoaded }), [todo.length, allLoaded]);

  const finish = () => {
    if (todo.length) {
      const first = todo[0]!;
      setAt(items.indexOf(first.item));
      setSelected(first.b.id);
      toast(`Fill in ${first.b.label}${items.length > 1 ? ` (${first.item.title})` : ""}, or remove it.`, true);
      return;
    }
    // plain answers offered again next time (this device only)
    const learnt = { ...memory };
    for (const { b } of everyMine) {
      const a = rememberedAnswer(b);
      if (a) learnt[a.label] = a.value;
    }
    writeMemory(me?.id, Object.fromEntries(Object.entries(learnt).slice(-60)));
    const out: Record<string, PreparedDoc> = {};
    for (const it of items) {
      const d = loaded[it.key]!;
      const bs = boxes[it.key] ?? [];
      out[it.key] = {
        stamps: bs.filter((b) => b.who === "me").map((b) => stampOf(b, d.pages[b.page]!.vp)).filter((s): s is Stamp => !!s),
        custom: formsCustomDefs(bs),
      };
      // the next document of this kind starts with these boxes (HR's plain text kept, never a signature)
      void api.put(`/api/signing/layouts/${encodeURIComponent(it.layoutKey)}`, { boxes: rememberable(bs) }).catch(() => {});
    }
    onReady(out);
  };
  // the footer's button always runs the latest finish (with the boxes as they are now)
  bind?.(finish);

  if (error) return <div className="callout t-bad">{error}</div>;

  return (
    <div className="prep" data-testid="prepare">
      {items.length > 1 && (
        <div className="prep-docs" role="tablist" aria-label="Documents">
          {items.map((it, i) => {
            const left = unfilled(boxes[it.key] ?? []).length;
            return (
              <button key={it.key} role="tab" aria-selected={i === at} className={`prep-doc${i === at ? " is-on" : ""}`} onClick={() => (setAt(i), setSelected(null), setTool(null))}>
                <b>{i + 1}</b> {it.title}
                {left > 0 && <span className="prep-left" aria-label={`${left} to fill in`}>{left}</span>}
              </button>
            );
          })}
        </div>
      )}
      <div className="prep-tools" role="toolbar" aria-label="Add a box">
        {tool ? (
          <div className="prep-placing">
            <span>Tap the page where the {tool.witness ? "witness" : TOOLS.find((t) => t.tool.kind === tool.kind && !!t.tool.every === !!tool.every && !t.tool.witness)?.label.toLowerCase()} goes</span>
            <button className="btn btn-sm" onClick={() => setTool(null)}>
              <X size={14} /> Cancel
            </button>
          </div>
        ) : (
          // one menu for the kinds of box (the owner prefers the less used behind one button)
          <>
            <MoreMenu
              label="Add a box"
              testId="prep-add"
              trigger={{ text: "Add a box", icon: <Plus size={15} />, primary: true }}
              items={TOOLS.map((t) => ({ label: t.label, icon: t.icon, disabled: !doc, onSelect: () => (setTool(t.tool), setSelected(null)), testId: `prep-add-${t.label.toLowerCase().replace(/\s+/g, "-")}` }))}
            />
            {aiOn && (
              <button className="btn btn-sm" disabled={!doc || finding} onClick={() => void findWithAi()} data-testid="prep-ai">
                {finding ? <Loader2 size={15} className="spin" /> : <Sparkles size={15} />} {finding ? "Reading…" : "Find boxes with AI"}
              </button>
            )}
          </>
        )}
      </div>
      <div className="prep-body">
        <div className="prep-pages" ref={area}>
          {!doc ? (
            <Loading />
          ) : (
            doc.pages.map((pg, i) => (
              <PageView
                key={`${item!.key}-${i}`}
                pg={pg}
                index={i}
                scale={scale}
                boxes={mine.filter((b) => b.page === i)}
                fixed={doc.fixed.filter((f) => f.page === i)}
                selected={selected}
                placing={!!tool}
                onPlace={place}
                onSelect={(id) => {
                  setFixedOn(null);
                  setSelected(id);
                }}
                onMove={patch}
                onFixed={(f) => {
                  setSelected(null);
                  setFixedOn(f);
                }}
                fixedOn={fixedOn}
              />
            ))
          )}
        </div>
        <aside className="prep-side">
          {undo && (
            <div className="prep-card" data-testid="prep-undo">
              <span>{undo.text ?? `Filled ${undo.n} place${undo.n === 1 ? "" : "s"}`}</span>
              <button className="btn btn-sm" onClick={undoFill}>
                <Undo2 size={14} /> Undo
              </button>
            </div>
          )}
          {sel ? (
            <div className="prep-edit" data-testid="prep-edit">
              <div className="row-between">
                <b>{BOX_KINDS.find((k) => k.kind === sel.kind)?.label}</b>
                <button className="icon-btn" aria-label="Close" onClick={() => setSelected(null)}>
                  <X size={16} />
                </button>
              </div>
              {sel.omit && <div className="prep-filler">Left out of what's sent. Remove brings the box back.</div>}
              {!sel.omit && (
              <div className="prep-who" role="radiogroup" aria-label="Who fills it">
                {(["her", "witness", "me"] as Who[]).map((w) => (
                  <button key={w} role="radio" aria-checked={sel.who === w} className={`chip-btn${sel.who === w ? " on" : ""}`} onClick={() => changeWho(sel, w)} data-testid={`prep-who-${w}`}>
                    {WHO_LABEL[w]}
                  </button>
                ))}
              </div>
              )}
              {/* the owner, 22 Nov 2026: typing into the box's name looked like the answer; say who answers, and offer to answer now */}
              {sel.who !== "me" && (
                <div className="prep-filler" data-testid="prep-filler">
                  <span>{sel.who === "witness" ? "The witness fills this in on the link." : "The employee fills this in on the link."}</span>
                  <button className="btn btn-sm btn-primary" style={{ alignSelf: "flex-start" }} onClick={() => changeWho(sel, "me")} data-testid="prep-fill-now">
                    Fill it in now
                  </button>
                </div>
              )}
              {sel.who !== "me" && (
                <label className="check-row" data-testid="prep-required">
                  <input
                    type="checkbox"
                    checked={mustFill(sel)}
                    onChange={(e) => setMine((bs) => bs.map((x) => (x.id === sel.id || (sel.group && x.group === sel.group) ? { ...x, required: e.target.checked } : x)))}
                  />{" "}
                  Required
                </label>
              )}
              {!sel.omit && (
                <label className="field">
                  <span>Label on the box</span>
                  <input className="input" value={sel.label} maxLength={80} onChange={(e) => patch(sel.id, { label: e.target.value })} data-testid="prep-label" />
                </label>
              )}
              {sel.kind === "choice" && (
                <label className="field">
                  <span>Options · one per line</span>
                  <textarea className="textarea" rows={3} value={(sel.options ?? []).join("\n")} onChange={(e) => patch(sel.id, { options: e.target.value.split("\n").slice(0, 10) })} />
                </label>
              )}
              {sel.who === "me" && !sel.omit && (
                <div className="prep-answer">
                  {sel.kind === "signature" ? (
                    <div className="row" style={{ gap: 8 }}>
                      {typeof sel.value === "string" && sel.value && <img className="prep-sig" src={sel.value} alt="Signature" />}
                      <button className="btn btn-sm btn-primary" onClick={() => setSigning(sel.id)} data-testid="prep-sign">
                        <Signature size={14} /> {sel.value ? "Sign again" : "Sign"}
                      </button>
                    </div>
                  ) : sel.kind === "checkbox" ? (
                    <label className="check-row">
                      <input type="checkbox" checked={sel.value === true} onChange={(e) => answer(sel, e.target.checked)} /> Ticked
                    </label>
                  ) : sel.kind === "choice" ? (
                    <select className="select" value={typeof sel.value === "string" ? sel.value : ""} onChange={(e) => answer(sel, e.target.value)}>
                      <option value="">Choose…</option>
                      {(sel.options ?? []).filter(Boolean).map((o) => (
                        <option key={o}>{o}</option>
                      ))}
                    </select>
                  ) : (
                    <>
                      {sel.kind === "text" && Object.keys(fileValues).length > 0 && (
                        // from the employee file: filled in again for the next employee (the layout keeps the choice)
                        <select
                          className="select"
                          value={sel.source ?? ""}
                          onChange={(e) => {
                            const source = e.target.value || undefined;
                            // a box still called what every box starts as is named by what fills it ("Start date")
                            const named = source && (sel.label === defaultLabel(sel.kind, sel.who) || Object.keys(fileValues).includes(sel.label));
                            patch(sel.id, { source, value: source ? fileValues[source] : "", ...(named ? { label: source } : {}) });
                          }}
                          aria-label="From the file"
                          data-testid="prep-source"
                        >
                          <option value="">Type it in</option>
                          {Object.keys(fileValues).map((k) => (
                            <option key={k} value={k}>
                              From the file: {k}
                            </option>
                          ))}
                        </select>
                      )}
                      <input
                        className="input"
                        type={sel.kind === "date" ? "date" : "text"}
                        // a date is chosen on the calendar, which opens on a tap (the owner, 22 Nov 2026)
                        onClick={(e) => {
                          if (sel.kind === "date") (e.currentTarget as HTMLInputElement & { showPicker?: () => void }).showPicker?.();
                        }}
                        value={typeof sel.value === "string" ? sel.value : ""}
                        maxLength={sel.kind === "initials" ? 8 : 120}
                        onChange={(e) => {
                          // typing over a value from the file makes it this box's own
                          if (sel.source) patch(sel.id, { source: undefined });
                          answer(sel, sel.kind === "initials" ? e.target.value.toUpperCase() : e.target.value);
                        }}
                        placeholder={sel.kind === "date" ? undefined : "Type it in"}
                        data-testid="prep-value"
                      />
                    </>
                  )}
                </div>
              )}
              {sel.who === "me" && recalled(sel) && (
                <button className="chip-btn prep-recall" onClick={() => answer(sel, recalled(sel)!)} data-testid="prep-recall">
                  Use “{recalled(sel)}”
                </button>
              )}
              {sel.who === "me" && !emptyBox(sel) && <SameElsewhere box={sel} more={sameElsewhere(sel)} onUse={(more) => fillMany(more.map(({ key, b }) => ({ key, id: b.id, value: sel.value! })))} />}
              <div className="row" style={{ gap: 8 }}>
                <button className="btn btn-sm btn-ghost btn-danger" onClick={() => remove(sel)}>
                  <Trash2 size={14} /> Remove
                </button>
                {sel.group && (
                  <button className="btn btn-sm btn-ghost btn-danger" onClick={() => remove(sel, true)}>
                    Remove from every page
                  </button>
                )}
              </div>
            </div>
          ) : fixedOn ? (
            <div className="prep-edit" data-testid="prep-fixed-edit">
              <div className="row-between">
                <b>{fixedOn.label || "The employee's box"}</b>
                <button className="icon-btn" aria-label="Close" onClick={() => setFixedOn(null)}>
                  <X size={16} />
                </button>
              </div>
              <div className="prep-filler">The employee fills this in on the link.</div>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <button className="btn btn-sm btn-primary" onClick={() => fixedNow(fixedOn, false)} data-testid="prep-fixed-fill">
                  Fill it in now
                </button>
                <button className="btn btn-sm" onClick={() => fixedNow(fixedOn, true)} data-testid="prep-fixed-omit">
                  Leave it out
                </button>
              </div>
            </div>
          ) : (
            <div className="prep-list">
              {signAllCount(everyMine.map((x) => x.b)) >= 1 && (
                <div className="prep-card" data-testid="prep-signall">
                  <span>{signAllCount(everyMine.map((x) => x.b))} places to sign or initial</span>
                  <button className="btn btn-sm btn-primary" onClick={() => void signAll()} data-testid="prep-signall-go">
                    <PenLine size={14} /> Sign all
                  </button>
                </div>
              )}
              {ready.length >= 2 && (
                <div className="prep-card" data-testid="prep-remembered">
                  <span>{ready.length} answers you gave before</span>
                  <span className="row" style={{ gap: 6 }}>
                    <button className="btn btn-sm" onClick={fillRemembered} data-testid="prep-remembered-fill">
                      Fill them
                    </button>
                    <button className="btn btn-sm btn-ghost" onClick={forget}>
                      Forget
                    </button>
                  </span>
                </div>
              )}
              <div className="label">{listed.length ? `${listed.length} box${listed.length === 1 ? "" : "es"} added` : "Boxes"}</div>
              {doc && doc.fixed.length > 0 && <FixedNote fixed={doc.fixed} mine={mine} />}
              {listed.map(({ b, pages: n }) => (
                <button key={b.id} className={`prep-item who-${b.who}`} onClick={() => setSelected(b.id)} data-testid={b.group === PAGE_SIGN.group ? "prep-every-sign" : undefined}>
                  <span>{b.label}</span>
                  <small>
                    {WHO_LABEL[b.who]} · {n > 1 ? `every page (${n})` : `page ${b.page + 1}`}
                    {b.who === "me" && unfilled([b]).length ? " · to fill in" : ""}
                    {b.who !== "me" && !mustFill(b) ? " · optional" : ""}
                  </small>
                </button>
              ))}
            </div>
          )}
        </aside>
      </div>
      {signing && (
        <SignaturePad
          title="Sign"
          name={(() => {
            const b = signing === "*all*" ? null : mine.find((x) => x.id === signing);
            // HR's own: their name; the employee's or a witness's signed here: typed by them
            return !b || slotOf(b) === "signature" ? (myDetails?.name ?? "") : "";
          })()}
          own={(() => {
            const b = signing === "*all*" ? null : mine.find((x) => x.id === signing);
            return !b || slotOf(b) === "signature";
          })()}
          onClose={() => {
            pendingSignAll.current = false;
            setSigning(null);
          }}
          onDone={(png) => {
            if (signing === "*all*" && pendingSignAll.current) {
              pendingSignAll.current = false;
              signAllWith(png, signer.current ?? null);
            } else {
              const b = mine.find((x) => x.id === signing);
              // signed once: every empty place of HR's in this send gets the signature, initials, name and date (Undo
              // takes them off); signing again over one keeps to that box
              // (only HR's own signature goes on to HR's other places: never the employee's or a witness's signed here)
              if (b && !b.value && slotOf(b) === "signature") signAllWith(png, signer.current ?? null);
              else if (b) answer(b, png);
            }
            setSigning(null);
          }}
        />
      )}
    </div>
  );
}

/** The document's own boxes, for the employee: named when they are few and named, else counted. */
function FixedNote({ fixed, mine }: { fixed: Fixed[]; mine: Box[] }) {
  const open = fixed.filter((f) => !answeredByMe(f, mine));
  if (!open.length) return null;
  const named = open.length <= 6 && open.every((f) => f.label);
  return (
    <div className="dim" data-testid="prep-fixed">
      {named ? `${open.map((f) => f.label).join(", ")}: in the document, for the employee.` : `${open.length} boxes in the document are for the employee.`} Put one of yours on a box to fill it in yourself.
    </div>
  );
}

/** "Use these initials in 8 more places?": one answer of HR's offered for the other places it belongs. */
function SameElsewhere({ box, more, onUse }: { box: Box; more: { key: string; b: Box }[]; onUse: (more: { key: string; b: Box }[]) => void }) {
  if (!more.length) return null;
  const slot = slotOf(box);
  const what = slot === "signature" ? "this signature" : slot === "initials" ? "these initials" : `“${String(box.value)}”`;
  return (
    <div className="prep-card" data-testid="prep-same">
      <span>
        Use {what} in {more.length} more place{more.length === 1 ? "" : "s"}?
      </span>
      <button className="btn btn-sm btn-primary" onClick={() => onUse(more)} data-testid="prep-same-use">
        Use
      </button>
    </div>
  );
}
