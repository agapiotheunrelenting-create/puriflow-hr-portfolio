// Small talk, answered at once (the owner, 14 Oct 2026): a message that is only a greeting, thanks, "how are you",
// "are you there", "who are you", "okay" or goodbye gets Elara's reply straight away, without asking the AI, so "hi"
// never waits on a server or gets "Let me check that for you". Anything with a real question in it ("hi, who's on
// leave?") still goes to the AI. Greetings are recognised in English, Afrikaans and the main South African languages,
// typed or spoken. Each reply is one of her recorded lines (ELARA_PROMPTS) so she can say it at once too; the commonest
// have a second wording so she doesn't sound like a recording, and never says the same one twice in a row. The written
// reply may add the person's first name; the recording never does.

export type SmallTalkKind = "hi" | "morning" | "afternoon" | "evening" | "fine" | "here" | "who" | "welcome" | "bye" | "ok";

/** What she says, without a name: each is also a recorded line (prompt-<kind>, then prompt-<kind>-2). */
export const SMALL_TALK_LINES: Record<SmallTalkKind, string[]> = {
  hi: ["Hi! What can I help you with?", "Hello! How can I help?"],
  morning: ["Good morning! What can I help you with?"],
  afternoon: ["Good afternoon! What can I help you with?"],
  evening: ["Good evening! What can I help you with?"],
  fine: ["I'm very well, thank you. What can I help you with?", "All good here, thanks for asking. How can I help?"],
  here: ["Yes, I'm here. What can I help you with?"],
  who: ["I'm Elara, Puriflow's HR assistant. I look things up, explain and draft. Just ask me in your own words."],
  welcome: ["You're welcome. Anything else?", "My pleasure. Anything else?"],
  bye: ["Bye for now. I'm here whenever you need me."],
  ok: ["Great. Anything else I can help with?"],
};

/** A recorded line's id: the first wording is prompt-<kind>, the second prompt-<kind>-2. */
export const smallTalkLineId = (kind: SmallTalkKind, i: number) => (i ? `${kind}-${i + 1}` : kind);

// hello in English, Afrikaans, isiZulu, isiXhosa, Sesotho/Setswana, Xitsonga and township slang
const HELLO = "(?:hi|hello|hey|hiya|howdy|yo|sup|what'?s up|wassup|howzit|heita|sho|hallo|haai|sawubona|sanibonani|molo|molweni|dumela|dumelang|avuxeni|ndaa|ola|hola|greetings|hi hi|hey hey|hello hello)";
const DAYPART =
  "(?:good (?:morning|afternoon|evening|day)|morning|afternoon|evening|goeie (?:more|middag|naand|dag)|goeiemore|goeiemiddag|goeienaand)";
const GREET = `(?:${HELLO}|${DAYPART})`;
const HOW =
  "(?:how are you(?: doing)?(?: today)?|how are things|how'?s it going|how is it going|how you doing|how do you do|how'?s your day(?: going)?|how is your day(?: going)?|how has your day been|how have you been|you good|you alright|all good|are you (?:ok|okay|well|good|alright)|hoe gaan dit|unjani|kunjani|o kae|le kae|o phela joang|u njhani)";
const HERE = "(?:are you there|you there|can you hear me|do you hear me|anybody there|anyone there|is anyone there|testing(?: testing)?(?: one two(?: three)?)?|test|mic test|hello hello hello)";
const WHO =
  "(?:who are you|who'?s this|what'?s your name|what is your name|what are you|what can you do|what do you do|how can you help(?: me)?|what can you help (?:me )?with|help|introduce yourself)";
const THANKS =
  "(?:(?:ok(?:ay)?|great|perfect|cool|awesome|brilliant|lovely|super) )?(?:thanks|thank you|thank you so much|thanks so much|thanks a lot|thanks a million|many thanks|cheers|appreciate it|much appreciated|thx|ta|dankie|baie dankie|ngiyabonga|enkosi|ke a leboha|kealeboha|ndza khensa)(?: so much)?";
const BYE =
  "(?:bye|goodbye|bye bye|see you|see you later|see ya|later|catch you later|good night|goodnight|night|that'?s all|that is all|that'?ll be all|nothing else|no thanks|no thank you|totsiens|sala kahle|hamba kahle|sala sentle|tsamaya hantle)";
// "yes" and "no" are left to the AI: they usually answer something she asked
const OK =
  "(?:ok|okay|ok cool|okay cool|cool|great|perfect|nice|got it|alright|all right|alright then|awesome|sure|noted|understood|makes sense|sharp|sharp sharp|brilliant|lovely|no problem|fair enough)";
const NAME = "(?:elara|there|again|my friend|lady)";

const whole = (core: string) => new RegExp(`^(?:${NAME} )?${core}(?: ${NAME})?$`);
const RE = {
  greetHow: whole(`${GREET}(?: ${NAME})?(?: ${HOW})?`),
  how: whole(HOW),
  here: whole(`(?:${GREET} )?${HERE}`),
  who: whole(`(?:${GREET}(?: ${NAME})? )?${WHO}`),
  thanks: whole(`${THANKS}(?: (?:bye|goodbye|totsiens))?`),
  bye: whole(BYE),
  ok: whole(`${OK}(?: (?:thanks|thank you))?`),
};

/** The words as compared: lower case, accents and punctuation gone, single spaces ("Goeie môre!" → "goeie more"). */
export function normaliseSmallTalk(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[^a-z' ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Johannesburg's hour, whatever the computer's clock is set to. */
function hourInJohannesburg(now: Date): number {
  try {
    const h = new Intl.DateTimeFormat("en-ZA", { timeZone: "Africa/Johannesburg", hour: "2-digit", hourCycle: "h23" }).format(now);
    return Number(h) % 24;
  } catch {
    return now.getHours();
  }
}

/** The kind of small talk this message is, or null when it's anything more. */
export function smallTalkKind(raw: string, now = new Date()): SmallTalkKind | null {
  if (raw.length > 80) return null;
  const t = normaliseSmallTalk(raw);
  if (!t) return null;
  if (RE.how.test(t)) return "fine";
  if (RE.here.test(t)) return "here";
  if (RE.who.test(t)) return "who";
  if (RE.greetHow.test(t)) {
    if (new RegExp(`\\b${HOW}$`).test(t)) return "fine";
    // "good morning" and the like are answered for the time it really is
    if (new RegExp(`\\b${DAYPART}\\b`).test(t)) {
      const h = hourInJohannesburg(now);
      return h < 12 ? "morning" : h < 17 ? "afternoon" : "evening";
    }
    return "hi";
  }
  if (RE.thanks.test(t)) return /\b(?:bye|goodbye|totsiens)$/.test(t) ? "bye" : "welcome";
  if (RE.bye.test(t)) return "bye";
  if (RE.ok.test(t)) return /\b(?:thanks|thank you)$/.test(t) ? "welcome" : "ok";
  return null;
}

/**
 * Her written reply (with the first name on a greeting) and the recorded line to play with it. `last` is her
 * previous reply in the conversation: a kind with a second wording never repeats the one just used.
 */
export function smallTalkReply(kind: SmallTalkKind, firstName?: string, last?: string | null, rand: () => number = Math.random): { text: string; clip: string } {
  const lines = SMALL_TALK_LINES[kind];
  const named = (line: string) =>
    firstName && (kind === "hi" || kind === "morning" || kind === "afternoon" || kind === "evening") ? line.replace(/^([^!]+)!/, `$1, ${firstName}!`) : line;
  const all = lines.map((line, i) => ({ i, text: named(line) }));
  const fresh = all.filter((o) => o.text !== last);
  const options = fresh.length ? fresh : all;
  const pick = options[Math.min(options.length - 1, Math.floor(rand() * options.length))];
  return { text: pick.text, clip: `prompt-${smallTalkLineId(kind, pick.i)}` };
}
