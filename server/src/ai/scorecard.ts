// AI drafts of interview questions for a scorecard part (the owner, 15 Oct 2026: "AI must be able to generate
// questions"). Drafts only: they appear in the editor for HR to change or delete, and nothing is saved until HR saves.
import * as z from "zod/v4";
import { structured } from "../ai.js";

export const DraftSchema = z.object({
  questions: z
    .array(
      z.object({
        title: z.string().describe("Three to six words"),
        interviewerNote: z.string().describe("For scenarios with a hidden detail: 'The detail to notice: … Don't point it out.' Empty otherwise"),
        readAloud: z.string().describe("The situation read to the candidate, with any facts they need. Empty for a plain question"),
        ask: z.string().describe("The question itself, one or two sentences"),
        probes: z.array(z.string()).describe("One to three neutral follow-ups that don't give the answer away"),
        lookFors: z.array(z.string()).describe("Four to six things a strong answer includes, observable and specific"),
        redFlags: z.array(z.string()).describe("One or two answers that should worry the interviewer"),
        knockout: z.string().describe("Only for integrity, safety or data-protection questions: what counts as a fail. Empty otherwise"),
      }),
    )
    .describe("The draft questions"),
});
export type DraftQuestion = z.infer<typeof DraftSchema>["questions"][number];

const SYSTEM = [
  "You write interview questions for the structured interview scorecards of Puriflow, a small South African business that purifies, refills and delivers drinking water, rents water dispensers, and installs water treatment systems.",
  "Rules:",
  "- Questions are job-related and fair. Never ask about or hint at age, gender, race, nationality, religion, marital or family status, pregnancy, disability, health or any other protected attribute.",
  "- Don't invent Puriflow prices, policies, products or facts. When a scenario needs a fact, give it inside the scenario as information.",
  "- No health claims about water, ever.",
  "- Scenarios are realistic for this business and this role, and each hides a detail that changes the right answer (say what it is in interviewerNote). The obvious answer should be incomplete.",
  "- Look-fors are things an interviewer can tick when they hear them, specific to the scenario, not general virtues.",
  "- Probes are neutral: they ask for more without suggesting the answer.",
  "- A knock-out only for integrity, safety or data protection.",
  "- For a second interview, make the questions harder: two hidden details, dilemmas where every option costs something, and three levels of probing.",
  "- South African English. Plain words; short sentences.",
].join("\n");

export async function draftScorecardQuestions(
  input: {
    role: string;
    round: "first" | "second";
    part: { code: string; title: string; tests: string; intro?: string };
    existing: { title: string; ask: string }[];
    count: number;
    note?: string;
  },
  opts: { userId?: number | null } = {},
): Promise<DraftQuestion[]> {
  const text = [
    `Role: ${input.role}`,
    `Interview: ${input.round === "second" ? "second interview (harder)" : "first interview"}`,
    `Part ${input.part.code}: ${input.part.title}. It tests: ${input.part.tests}.`,
    input.part.intro ? `How the part is run: ${input.part.intro.split("\n\n")[0]}` : "",
    input.existing.length ? `Questions already in this part (don't repeat them):\n${input.existing.map((q) => `- ${q.title}: ${q.ask}`).join("\n")}` : "",
    input.note ? `What HR asked for: ${input.note}` : "",
    `Write ${input.count} new question${input.count === 1 ? "" : "s"} for this part.`,
  ]
    .filter(Boolean)
    .join("\n\n");
  const r = await structured("generation", DraftSchema, SYSTEM, [{ type: "text", text }], { ...opts, maxTokens: 12000 });
  return r.questions.slice(0, input.count);
}
