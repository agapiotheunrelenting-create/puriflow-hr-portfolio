// A message ready to send, with the link and the password or code in it (the owner, 24 Nov 2026: "a message I can
// copy and paste, which includes a friendly message, the link … log into Puriflow with the link and the password or
// the code"). The wording is in Settings › Messages; it can be changed here before it goes.
import { useState } from "react";
import { Copy, Mail, MessageCircle } from "lucide-react";
import type { MessageValues } from "@shared/messages";
import { fillSaved, useSavedTexts } from "../messages";
import { copyText, useToast } from "../ui";
import { waNumber } from "./IssueTest";

export function ShareMessage({ messageId, values, phone, email, testId }: { messageId: string; values: MessageValues; phone?: string | null; email?: string | null; testId?: string }) {
  useSavedTexts();
  const toast = useToast();
  const filled = fillSaved(messageId, values);
  const [text, setText] = useState(filled.body);
  const wa = waNumber(phone ?? null);
  return (
    <div className="stack" style={{ gap: 8 }} data-testid={testId}>
      <textarea className="textarea" rows={9} value={text} onChange={(e) => setText(e.target.value)} aria-label="Message" />
      <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
        <button className="btn btn-primary" onClick={() => copyText(text).then(() => toast("Message copied"), () => toast("Copy did not work here", true))} data-testid={testId ? `${testId}-copy` : undefined}>
          <Copy size={15} /> Copy message
        </button>
        <a className="btn" href={`https://wa.me/${wa ?? ""}?text=${encodeURIComponent(text)}`} target="_blank" rel="noopener noreferrer">
          <MessageCircle size={15} /> WhatsApp
        </a>
        <a className="btn" href={`mailto:${email ?? ""}?subject=${encodeURIComponent(filled.subject)}&body=${encodeURIComponent(text)}`}>
          <Mail size={15} /> Email
        </a>
      </div>
    </div>
  );
}
