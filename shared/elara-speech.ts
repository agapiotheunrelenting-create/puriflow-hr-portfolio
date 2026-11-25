// What Elara says aloud of an answer. She starts with its opening as soon as that's written, while the rest is still
// coming, so she speaks within about a second (the owner, 14 Oct 2026); then she reads on to the end, in parts, so
// she never stops half way (the owner, 15 Oct 2026). Tables stay on the screen.

const MAX_ITEMS = 4;
const SHORT = 25;

const paragraphs = (text: string) => text.replace(/\r/g, "").split(/\n[ \t]*\n/);
const plain = (s: string) => s.replace(/[*#>`_\-\s|]/g, "");
const isItem = (line: string) => /^\s*(?:[-*•]|\d+[.)])\s+/.test(line);

/**
 * How many paragraphs the opening takes: the first; the next too when the first is only a word or two ("Sure.");
 * and the list after a lead-in that ends in a colon.
 */
function openingSize(paras: string[]): number {
  let n = 1;
  if (plain(paras[0] ?? "").length < SHORT && paras.length > 1) n = 2;
  const last = (paras[n - 1] ?? "").trim();
  const lines = last.split("\n");
  // "Three are waiting:" with the list in the next paragraph
  if (/:$/.test(last) && lines.length === 1 && paras.length > n && paras[n].split("\n").some(isItem)) n += 1;
  return n;
}

/** The opening of an answer, with at most `maxItems` items of a list it introduces. */
export function spokenOpening(answer: string, maxItems = MAX_ITEMS): string {
  const paras = paragraphs(answer.trim());
  const n = openingSize(paras);
  const lines = paras.slice(0, n).join("\n\n").split("\n");
  let items = 0;
  const kept: string[] = [];
  for (const line of lines) {
    if (isItem(line)) {
      if (items >= maxItems) continue;
      items += 1;
    }
    kept.push(line);
  }
  return kept.join("\n").trim();
}

/**
 * The opening once it's complete while the answer is still being written, or null until then. A paragraph is complete
 * once the next one has begun, so a sentence or a list is never cut off half way.
 */
export function openingWhenReady(sofar: string, finished: boolean, maxItems = MAX_ITEMS): string | null {
  if (!sofar.trim()) return null;
  if (finished) return spokenOpening(sofar, maxItems);
  const paras = paragraphs(sofar.replace(/^\s+/, ""));
  const complete = paras.slice(0, -1);
  if (!complete.length) return null;
  let n = 1;
  if (plain(complete[0]).length < SHORT) {
    if (complete.length < 2) return null;
    n = 2;
  }
  const last = complete[n - 1].trim();
  if (/:$/.test(last) && last.split("\n").length === 1) {
    // the list it introduces is the next paragraph: wait until that's complete too
    if (complete.length < n + 1) return null;
    if (complete[n].split("\n").some(isItem)) n += 1;
  }
  return spokenOpening(complete.slice(0, n).join("\n\n"), maxItems);
}

/** What comes after an opening that was said (whole paragraphs, so nothing is said twice or skipped). */
export function afterOpening(answer: string, opening: string): string {
  return paragraphs(answer.trim()).slice(paragraphs(opening.trim()).length).join("\n\n");
}

const PART = 600;

/**
 * Words as they're read aloud, in parts of up to about 600 characters (each made into speech on its own, the next
 * while she says this one): split between paragraphs, then a list's items, then sentences, so no part ends mid-sentence.
 */
export function spokenParts(text: string, max = PART): string[] {
  const out: string[] = [];
  let cur = "";
  const add = (piece: string, sep: string) => {
    if (!piece.trim()) return;
    if (cur && cur.length + sep.length + piece.length > max) {
      out.push(cur);
      cur = "";
    }
    cur = cur ? cur + sep + piece : piece;
  };
  const words = (s: string) => {
    if (s.length <= max) return add(s, " ");
    let w = "";
    for (const x of s.split(/\s+/)) {
      if (w && w.length + 1 + x.length > max) {
        add(w, " ");
        w = "";
      }
      w = w ? `${w} ${x}` : x;
    }
    add(w, " ");
  };
  const kept = text.replace(/\r/g, "").split("\n").filter((l) => !/^\s*\|/.test(l)).join("\n"); // table rows stay on screen
  for (const para of paragraphs(kept)) {
    const p = para.trim();
    if (p.length <= max) {
      add(p, "\n\n");
      continue;
    }
    for (const line of p.split("\n")) {
      if (line.length <= max) add(line, "\n");
      else for (const sentence of line.match(/[^.!?]+(?:[.!?]+|$)/g) ?? [line]) words(sentence.trim());
    }
  }
  if (cur.trim()) out.push(cur);
  return out.filter((x) => /[\p{L}\p{N}]/u.test(x));
}
