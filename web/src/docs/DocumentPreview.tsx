import { ExternalLink } from "lucide-react";
import { Modal } from "../ui";
import "./docs.css";

/** The PDF in a frame (served by the app; works on desktop and most tablets), with a new-tab link for phones. */
export function PdfFrame({ url, title }: { url: string; title: string }) {
  return (
    <div className="doc-preview">
      <iframe className="doc-preview-frame" src={url} title={title} />
      <div className="row" style={{ justifyContent: "flex-end" }}>
        <a className="btn btn-sm" href={url} target="_blank" rel="noopener">
          <ExternalLink size={14} /> Open in a new tab
        </a>
      </div>
    </div>
  );
}

/** A preview window over the page. Closes only with X, Close or Esc (never by clicking outside). */
export function DocumentPreview({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  return (
    <Modal
      title={title}
      onClose={onClose}
      wide
      footer={
        <button className="btn" onClick={onClose}>
          Close
        </button>
      }
    >
      <PdfFrame url={url} title={title} />
    </Modal>
  );
}
