// Reading a document in the app before deciding to open it in the browser or download it: the PDF's pages are drawn
// here (pdf.js), the same on a phone as on a computer, so nothing has to be downloaded just to have a look.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Download, ExternalLink, Minus, Plus } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Modal } from "../ui";
import "./docs.css";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let lib: Promise<PdfJs> | null = null;
/** pdf.js loads the first time a document is opened, not with the app. */
export function pdfjs() {
  lib ??= Promise.all([import("pdfjs-dist/legacy/build/pdf.mjs"), import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url")]).then(([m, worker]) => {
    m.GlobalWorkerOptions.workerSrc = worker.default;
    return m;
  });
  return lib;
}

/** The server's own explanation when a file can't be opened (no access, needs unlocking, missing). */
async function problemOf(r: Response) {
  try {
    const j = (await r.json()) as { error?: string };
    if (j.error) return j.error;
  } catch {
    /* not JSON */
  }
  return r.status === 404 ? "This file isn't there any more." : "This document couldn't be opened. Try again.";
}

const ZOOMS = [0.75, 1, 1.25, 1.5, 2];

/** Every page of a PDF, drawn to fit the width (and zoomed in or out); pages are drawn as they scroll into view. */
export function PdfPages({ url, title, onPages }: { url: string; title: string; onPages?: (n: number) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    let alive = true;
    let task: { destroy: () => Promise<void> } | null = null;
    setDoc(null);
    setError(null);
    void (async () => {
      try {
        const r = await fetch(url, { credentials: "same-origin" });
        if (!r.ok) throw new Error(await problemOf(r));
        const data = new Uint8Array(await r.arrayBuffer());
        const m = await pdfjs();
        if (!alive) return;
        const loading = m.getDocument({ data, useWasm: false, wasmUrl: "/pdfjs/wasm/", standardFontDataUrl: "/pdfjs/standard_fonts/", cMapUrl: "/pdfjs/cmaps/", cMapPacked: true });
        task = loading;
        const loaded = await loading.promise;
        if (!alive) return;
        setDoc(loaded);
        onPages?.(loaded.numPages);
      } catch (e) {
        if (alive) setError((e as Error).message || "This document couldn't be opened.");
      }
    })();
    return () => {
      alive = false;
      void task?.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url]);

  // the pages follow the space they have (turning a phone, a wider window)
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(Math.floor(el.clientWidth)));
    ro.observe(el);
    setWidth(Math.floor(el.clientWidth));
    return () => ro.disconnect();
  }, []);

  return (
    <div className="pdf-view">
      {doc && (
        <div className="pdf-zoom" role="group" aria-label="Zoom">
          <button className="icon-btn" aria-label="Zoom out" disabled={zoom <= ZOOMS[0]!} onClick={() => setZoom(ZOOMS[Math.max(0, ZOOMS.indexOf(zoom) - 1)]!)}>
            <Minus size={16} />
          </button>
          <span>{Math.round(zoom * 100)}%</span>
          <button className="icon-btn" aria-label="Zoom in" disabled={zoom >= ZOOMS[ZOOMS.length - 1]!} onClick={() => setZoom(ZOOMS[Math.min(ZOOMS.length - 1, ZOOMS.indexOf(zoom) + 1)]!)}>
            <Plus size={16} />
          </button>
        </div>
      )}
      <div className="pdf-pages" ref={box}>
        {error ? (
          <div className="callout t-bad" style={{ margin: 16 }}>
            {error}
          </div>
        ) : !doc ? (
          <div className="pdf-loading muted">Opening…</div>
        ) : (
          width > 0 && Array.from({ length: doc.numPages }, (_, i) => <PdfPage key={i} doc={doc} n={i + 1} width={Math.max(240, width - 24) * zoom} title={title} />)
        )}
      </div>
    </div>
  );
}

function PdfPage({ doc, n, width, title }: { doc: PDFDocumentProxy; n: number; width: number; title: string }) {
  const holder = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [seen, setSeen] = useState(n <= 2);
  const [ratio, setRatio] = useState(1.414);

  useEffect(() => {
    if (seen || !holder.current) return;
    const io = new IntersectionObserver((es) => es.some((e) => e.isIntersecting) && setSeen(true), { rootMargin: "600px 0px" });
    io.observe(holder.current);
    return () => io.disconnect();
  }, [seen]);

  useEffect(() => {
    if (!seen) return;
    let task: { cancel: () => void; promise: Promise<void> } | null = null;
    let alive = true;
    void doc.getPage(n).then((page) => {
      if (!alive || !canvas.current) return;
      const base = page.getViewport({ scale: 1 });
      setRatio(base.height / base.width);
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const vp = page.getViewport({ scale: (width / base.width) * dpr });
      const c = canvas.current;
      c.width = Math.floor(vp.width);
      c.height = Math.floor(vp.height);
      c.style.width = `${Math.floor(width)}px`;
      c.style.height = `${Math.floor(vp.height / dpr)}px`;
      task = page.render({ canvas: c, viewport: vp });
      task.promise.catch(() => {});
    });
    return () => {
      alive = false;
      task?.cancel();
    };
  }, [doc, n, width, seen]);

  return (
    <div className="pdf-page" ref={holder} style={{ width, minHeight: Math.floor(width * ratio) }}>
      <canvas ref={canvas} role="img" aria-label={`${title}, page ${n} of ${doc.numPages}`} />
    </div>
  );
}

export type ViewerFile = { label: string; href: string };

/**
 * A document on screen. `pdf` is what is drawn; Open PDF opens the same in a new tab (the browser's own viewer), and
 * the downloads are offered after it. An image is shown as it is.
 */
export function DocViewer({ title, pdf, image, downloads = [], extra, onClose }: { title: string; pdf?: string | null; image?: string | null; downloads?: ViewerFile[]; extra?: ReactNode; onClose: () => void }) {
  const [pages, setPages] = useState<number | null>(null);
  return (
    <Modal
      full
      title={title}
      onClose={onClose}
      footer={
        <div className="doc-viewer-foot">
          {pages !== null && <span className="dim">{pages === 1 ? "1 page" : `${pages} pages`}</span>}
          {extra}
          {pdf && (
            <a className="btn" href={pdf} target="_blank" rel="noopener">
              <ExternalLink size={15} /> Open PDF
            </a>
          )}
          {image && (
            <a className="btn" href={image} target="_blank" rel="noopener">
              <ExternalLink size={15} /> Open
            </a>
          )}
          {downloads.map((d) => (
            <a key={d.href} className="btn" href={d.href}>
              <Download size={15} /> {d.label}
            </a>
          ))}
          <button className="btn btn-primary" onClick={onClose}>
            Close
          </button>
        </div>
      }
    >
      {pdf ? (
        <PdfPages url={pdf} title={title} onPages={setPages} />
      ) : image ? (
        <div className="pdf-pages">
          <img className="doc-image" src={image} alt={title} />
        </div>
      ) : null}
    </Modal>
  );
}

/** Whether a filed document can be shown in the viewer, and how. */
export function viewable(d: { id: number; mime: string; filename: string }): { pdf?: string; image?: string } | null {
  if (d.mime === "application/pdf") return { pdf: `/api/documents/${d.id}/download?inline=1` };
  if (/^image\//.test(d.mime)) return { image: `/api/documents/${d.id}/download?inline=1` };
  if (/wordprocessingml/.test(d.mime) || /\.docx$/i.test(d.filename)) return { pdf: `/api/documents/${d.id}/pdf` };
  return null;
}
