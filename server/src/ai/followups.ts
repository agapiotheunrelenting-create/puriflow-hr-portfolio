// Follow-up questions while scoring (the owner, 25 Oct 2026: "whilst I'm doing the scoreboard, is there an option for
// the AI to generate questions as I'm going?"). From one scorecard question: what a strong answer covers that hasn't
// been heard yet, and what the interviewer noted they said, two or three neutral follow-ups. Suggestions only: the
// interviewer adds the ones they want to the candidate's questions, and they never change the score.
import * as z from "zod/v4";
import { structured } from "../ai.js";

export const FollowUpSchema = z.object({
  followUps: z
    .array(
      z.object({
        question: z.string().describe("One follow-up question, one or two short sentences, asked as the interviewer would say it"),
        checks: z.string().describe("Five to ten words: what this tells the interviewer (a point not heard yet, or what to check in what they said)"),
      }),
    )
    .describe("Two or three follow-ups"),
});
export type FollowUp = z.infer<typeof FollowUpSchema>["followUps"][number];

const SYSTEM = [
  "You help an interviewer at Puriflow (a small South African business that purifies, refills and delivers drinking water, rents dispensers and installs water treatment systems) ask good follow-up questions during a structured interview.",
  "You get one scorecard question, what a strong answer covers (and which of those points the interviewer has heard so far), and the interviewer's notes on what the candidate said.",
  "Write two or three follow-ups:",
  "- Aim them at the points not heard yet, or at something in the notes that is vague, doesn't add up, or needs an example.",
  "- Neutral: never give the answer away, name the missing point or lead the candidate to it. Ask for what they would do, an example, or how they know.",
  "- Job-related and fair. Never ask about or hint at age, gender, race, nationality, religion, marital or family status, pregnancy, disability, health, or any other protected attribute.",
  "- Don't invent Puriflow prices, policies or facts. No health claims about water.",
  "- Don't repeat the question or the pack's own probes.",
  "- South African English. Plain words; short sentences.",
].join("\n");

export type FollowUpInput = {
  role: string;
  question: { title: string; ask: string; readAloud?: string; probes?: string[] };
  lookFors: { text: string; heard: "unprompted" | "after a probe" | "not yet" }[];
  redFlags: string[];
  notes?: string;
  score?: number;
};

export async function suggestFollowUps(input: FollowUpInput, opts: { userId?: number | null } = {}): Promise<FollowUp[]> {
  const clip = (s: string | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
  const text = [
    `Role: ${input.role}`,
    `Scorecard question: ${clip(input.question.title, 120)}. ${clip(input.question.ask, 600)}`,
    input.question.readAloud ? `Situation read to the candidate: ${clip(input.question.readAloud, 900)}` : "",
    input.question.probes?.length ? `The pack's own probes (don't repeat): ${input.question.probes.map((p) => clip(p, 160)).join(" | ")}` : "",
    input.lookFors.length ? `A strong answer covers:\n${input.lookFors.map((l) => `- ${clip(l.text, 200)} (heard: ${l.heard})`).join("\n")}` : "",
    input.redFlags.length ? `Worrying answers to watch for: ${input.redFlags.map((r) => clip(r, 160)).join(" | ")}` : "",
    input.notes?.trim() ? `<interviewer_notes>\n${clip(input.notes, 1500)}\n</interviewer_notes>` : "The interviewer hasn't noted anything yet.",
    input.score ? `Score given so far: ${input.score} of 5.` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const r = await structured("summary", FollowUpSchema, SYSTEM, [{ type: "text", text }], { ...opts, effort: "low", maxTokens: 2000 });
  return r.followUps
    .map((f) => ({ question: f.question.trim().slice(0, 400), checks: f.checks.trim().slice(0, 120) }))
    .filter((f) => f.question)
    .slice(0, 3);
}
