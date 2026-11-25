// Elara's lines in the Academy, written for her voice: a warm, young British woman (late 20s, early 30s), the same
// ElevenLabs voice as in Puriflow HR. `text` is the caption (it may use the learner's name and track); `spoken` is
// what her recording says, without the name, because each line is recorded once for everyone.
// A recording is used only while its `spoken` matches the line here, so changing a line simply asks for a new one.

export type ElaraLine = { text: string; spoken: string };

const line = (text: string, spoken = text): ElaraLine => ({ text, spoken });

export const ELARA_LINES = {
  hello: line("Hi {name}, lovely to meet you! I'm Elara, and welcome to Puriflow Academy.", "Hi there, lovely to meet you! I'm Elara, and welcome to Puriflow Academy."),
  offer: line("Shall I show you around? It takes about two minutes."),
  nudge1: line("Ready when you are."),
  nudge2: line("No rush. Whenever you're ready, just tap me or the button below."),
  start: line("Brilliant. Let's begin your learning journey."),
  // the tour (owner, 18 Oct 2026): what the Academy is, your path, how a milestone works, then the rest
  about: line("Puriflow Academy is where you learn your job, step by step. The lessons are short, they're based on how we really work, and you go at your own pace."),
  path: line("Here's your path. You start with the Foundations, then you work through four milestones, one after the other."),
  foundations: line(
    "First, the Foundations. You'll learn who we are and what we do, then all about our water and how we purify it, the products we sell and rent, and how we look after our customers.",
  ),
  milestones: line(
    "Then come four milestones, written for your role, each a step up from the last: first the basics of the job, then the everyday work, then getting it right every time, and finally the hardest parts.",
  ),
  learn: line("Each milestone has four parts, in order. First, Compass: why the work matters. Then Ad-Min Log: the steps, and where you record them in our systems."),
  prove: line("Then Crisis Room: real situations that go wrong, and what you'd do. And finally, Proving Ground: you do the task for real, and show your manager you can."),
  safe: line("And don't worry about making mistakes. Everything you do in the Academy is practice, so have a go: it never changes Puriflow Ops, the Driver App or a customer's account."),
  meters: line(
    "On Home you'll see three numbers: the lessons you've passed, your Competence score from your check every two months, and Water XP. That's the fun one: you earn it as you learn, and it counts towards rewards.",
  ),
  arcade: line("Speaking of fun, the Puriflow Arcade has games that teach the job, so you can practise while you play."),
  daily: line("To help it all stick, Daily 3 brings back three questions a day from lessons you've already done."),
  help: line("If you're ever stuck, ask your manager, or just give me a tap. And if you spot a mistake in a lesson, let us know, and we'll put it right."),
  done: line("That's the tour, {name}, and you're all set. Right then, let's dive in!", "That's the tour, and you're all set. Right then, let's dive in!"),
} as const satisfies Record<string, ElaraLine>;

export type LineId = keyof typeof ELARA_LINES;
export const LINE_IDS = Object.keys(ELARA_LINES) as LineId[];

export const lineText = (id: LineId, vars: Record<string, string>) => ELARA_LINES[id].text.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");

/** Characters a full recording uses (ElevenLabs bills by character). */
export const spokenChars = (ids: readonly LineId[] = LINE_IDS) => ids.reduce((n, id) => n + ELARA_LINES[id].spoken.length, 0);
