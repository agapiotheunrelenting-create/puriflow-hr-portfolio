// Aqua Quiz Arena (game 10, package 16 G10): twelve themed rounds of questions from the lessons' own marked questions,
// so every question is one the owner approved with its lesson. Each theme names lessons for every role; a player's
// round draws only on the ones in their programme that they've passed.
export type QuizArenaStage = { n: number; title: string; lessons: string[]; size: number };

export const QUIZ_ARENA: QuizArenaStage[] = [
  { n: 1, title: "Where water comes from", lessons: ["where-tap-water-comes-from", "whats-in-water", "our-water"], size: 8 },
  { n: 2, title: "Dispensers, bottles and systems", lessons: ["dispensers-and-bottles", "home-systems"], size: 8 },
  { n: 3, title: "Serving customers", lessons: ["serving-customers", "what-we-can-say", "confidentiality-and-popia"], size: 8 },
  { n: 4, title: "How we purify", lessons: ["reverse-osmosis", "beyond-standard-ro", "chlorine-uv-ozone", "protecting-the-system"], size: 8 },
  { n: 5, title: "Rentals and refills", lessons: ["month-to-month-or-rent-to-own", "rental-agreements", "the-monthly-round", "refills-and-other-orders"], size: 8 },
  { n: 6, title: "How Puriflow works", lessons: ["who-we-are", "how-we-work", "who-does-what", "the-administrators-role", "the-drivers-role"], size: 8 },
  { n: 7, title: "Money and documents", lessons: ["the-morning-routine", "business-documents", "the-packaged-invoice", "completing-a-delivery"], size: 8 },
  { n: 8, title: "Getting it there", lessons: ["the-rental-process", "the-approved-emails", "delivery-fees", "a-drivers-day", "signing-in-and-on-duty", "water-safety-on-the-road"], size: 8 },
  { n: 9, title: "When things go wrong", lessons: ["crisis-room-enquiries", "crisis-room-deliveries"], size: 8 },
  { n: 10, title: "Reading the water", lessons: ["whats-in-water", "borehole-and-industrial", "chlorine-uv-ozone"], size: 8 },
  { n: 11, title: "Enquiries and quotations", lessons: ["decided-or-deciding", "ro-enquiries", "branded-water-enquiries", "whole-house-enquiries", "building-a-quotation", "call-outs-and-installations"], size: 8 },
  { n: 12, title: "Themba's Expectations: everything", lessons: [], size: 10 },
];

/** Stars from the share right: all of them 3, nearly all 2, three in four 1; below that, not cleared. */
export function quizStars(right: number, of: number): number {
  const r = right / of;
  return r === 1 ? 3 : r >= 0.875 ? 2 : r >= 0.75 ? 1 : 0;
}
