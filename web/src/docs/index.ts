// Reusable pieces for HR documents (contracts, warnings, grievances, reviews, terminations, D&R,
// knowledge assessments). See docs/DOCUMENTS.md.
import "./docs.css";

export { useServerDraft, sinceText, type ServerDraft, type DraftStatus as DraftState } from "./useServerDraft";
export { DraftStatus } from "./DraftStatus";
export { LongTextField } from "./LongTextField";
export { SignatureStylePicker, SignatureText } from "./SignatureStylePicker";
export { SignatoryPicker, SignaturePreview } from "./SignatoryPicker";
export { DocumentActions, HrDocStatusBadge } from "./DocumentActions";
export { DocumentPreview, PdfFrame } from "./DocumentPreview";
export { DocViewer, PdfPages, viewable, type ViewerFile } from "./DocViewer";
export { BeforeAfter, BeforeAfterButton, type CompareType } from "./BeforeAfter";
export { SignatoriesSettings } from "./SignatoriesSettings";
export {
  useSignatories,
  invalidateSignatories,
  signatureUrl,
  useHrDocument,
  hrDocFileUrl,
  previewUnsaved,
  type Signatory,
  type HrDocDetail,
  type HrDocEvent,
  type HrDocSigner,
  type HrDocVersion,
} from "./hooks";
