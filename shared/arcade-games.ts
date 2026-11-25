// The twelve Puriflow Arcade games (the owner's package 03 and 16). Pipe Master has its own board; the case games
// share one engine (a brief, its evidence, then decisions, each answered with its reason); the quiz has its own; Water
// Ninja's stages are written like the case games', but played token by token.
export type GameEngine = "pipe" | "case" | "ninja" | "quiz" | "soon";
export type GameInfo = { id: string; no: number; title: string; line: string; engine: GameEngine };

export const GAMES: GameInfo[] = [
  { id: "pipe-master", no: 1, title: "Pipe Master", line: "Build the system so the water flows clean", engine: "pipe" },
  { id: "ro-matchmaker", no: 2, title: "RO Matchmaker", line: "Match each customer to the right system", engine: "case" },
  { id: "water-ninja", no: 3, title: "Water Ninja", line: "Spot the right part, fast", engine: "ninja" },
  { id: "catch-the-flow", no: 4, title: "Catch the Flow", line: "Volumes, containers and not wasting a drop", engine: "case" },
  { id: "water-factory", no: 5, title: "Water Factory Tycoon", line: "Run production and the warehouse", engine: "case" },
  { id: "stock-detective", no: 6, title: "Stock Detective", line: "Find where the stock went", engine: "case" },
  { id: "delivery-dash", no: 7, title: "Delivery Dash", line: "Plan the route, deliver what was ordered", engine: "case" },
  { id: "fix-the-flow", no: 8, title: "Fix the Flow", line: "Diagnose the fault like a technician", engine: "case" },
  { id: "brand-it-right", no: 9, title: "Brand It Right", line: "Get a custom water order exactly right", engine: "case" },
  { id: "quiz-arena", no: 10, title: "Aqua Quiz Arena", line: "Quick-fire questions across the company", engine: "quiz" },
  { id: "customer-challenge", no: 11, title: "Customer Challenge", line: "Say the right thing to every customer", engine: "case" },
  { id: "mission-control", no: 12, title: "Puriflow Mission Control", line: "Every department, one mission", engine: "case" },
];

export const gameById = (id: string) => GAMES.find((g) => g.id === id) ?? null;

/** Every game says what the player must do (owner, 18 Oct 2026): the goal, and how a stage is played. */
const ANSWER = "Read the brief, then answer each question: pick an answer, put items in order with the arrows, or type a number. Tap Check.";
export const HOW_TO: Record<string, { goal: string; play: string }> = {
  "pipe-master": { goal: "Join the tap to the bucket through the right parts, in the right order, so the test water flows clean.", play: "Tap a piece to turn it. When every pipe joins up, tap Test Flow. Stuck? The bulb gives a hint." },
  "ro-matchmaker": { goal: "Find the system that fits each customer's water and what they need.", play: "Read the customer's message and the evidence, then answer each question and tap Check. Some questions take more than one answer." },
  "water-ninja": { goal: "Spot the right parts and products, fast.", play: "Each wave gives a rule. Tap an item to slice it: slice every one that fits, and leave the rest. The counter shows how many are left." },
  "catch-the-flow": { goal: "Work out volumes, and fill each container exactly, without spilling.", play: "Tap a container, pour, then tap Check. Some steps ask for a number or a choice instead." },
  "water-factory": { goal: "Take an order through production: labelled, filled, counted and stored right.", play: ANSWER },
  "stock-detective": { goal: "Find where the stock went, from the shelf count and the PO, invoice and delivery note.", play: ANSWER },
  "delivery-dash": { goal: "Plan the round, then deliver and record exactly what was ordered.", play: ANSWER },
  "fix-the-flow": { goal: "Find the fault the way a technician does: the stages, the signs, the checks.", play: ANSWER },
  "brand-it-right": { goal: "Get a branded water order exactly right: the details, the proof, the payment and the date.", play: ANSWER },
  "quiz-arena": { goal: "Quick-fire questions from the lessons you've passed.", play: "Pick your answer and tap Check. Each question is answered once, and you see why straight away." },
  "customer-challenge": { goal: "Say and do the right thing for every customer, from the first message to a complaint.", play: ANSWER },
  "mission-control": { goal: "Follow one job through every department, each handing on its proof.", play: ANSWER },
};

/** How a stage is cleared and starred, as the server scores it (routes/play.ts). */
export function clearRule(engine: GameEngine): string {
  switch (engine) {
    case "pipe":
      return "A failed test or a hint costs a star. No failed tests and no hints: 3 stars.";
    case "ninja":
      return "A wrong slice costs that wave. Every wave clean: 3 stars. A wrong slice on a Key wave means playing the stage again.";
    case "quiz":
      return "Three in four right clears the round; all of them for 3 stars.";
    default:
      return "Your first answer to each question counts. Wrong? Try again: after a second miss you see the answer and why. No misses: 3 stars. A miss on a Key decision means playing the stage again.";
  }
}
/** Games whose stages are Markdown files in content/academy/games/<id>/ */
export const isStageGame = (e: GameEngine) => e === "case" || e === "ninja";

/** Stages 1–3 Easy, 4–6 Medium, 7–9 Hard, 10–11 Expert, 12 Themba's Expectations (package 16 §0). */
export function tierOf(n: number): "easy" | "medium" | "hard" | "expert" | "themba" {
  return n <= 3 ? "easy" : n <= 6 ? "medium" : n <= 9 ? "hard" : n <= 11 ? "expert" : "themba";
}
