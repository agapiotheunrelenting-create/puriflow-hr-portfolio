// Water XP rewards (package 03 §6; owner, 13 Oct 2026: the first reward, "Themba Buys You a Coffee", at 750 XP, and the
// later rewards distributed from it). Every reward is a multiple of the coffee, so the progress bar always counts
// towards the next coffee and every larger reward lands on a coffee:
//
//   coffee   every   750 XP (1 coffee)    at most one a month
//   mystery  every 3,000 XP (4 coffees)   at most one a quarter
//   day off  every 6,000 XP (8 coffees)   at most one in 12 months
//   bonus    every 10,500 XP (14 coffees) at most one in 12 months
//
// Why these: a lesson is 20 XP, Daily 3 about 220 a month on weekdays, one whole game 850 (the owner's stage amounts,
// 18 Oct 2026: easy 25, medium 50, hard 75, expert 100, Themba 200), and the lessons and games for a role add up to
// about 4,200 (drivers) to 11,400 (operations manager). A keen new employee reaches the first coffee in their first
// few weeks and a day off inside a first year in every role. The bonus, with a year of Daily 3, comes inside a first
// year for the managers and most administrators, early in a second year for the other roles, and later for drivers,
// who have the least content. The monthly, quarterly and yearly limits keep
// anyone from collecting rewards faster than the business can give them. Nothing is given
// automatically: a manager approves each reward in HR, and a day off or a bonus goes through the normal leave or pay
// process (package 03 §6: no automatic leave or payroll changes).

export type RewardId = "coffee" | "mystery" | "day-off" | "bonus";
export type RewardDef = { id: RewardId; title: string; every: number; capMonths: number };

export const COFFEE_XP = 750;
export const REWARDS: RewardDef[] = [
  { id: "coffee", title: "Themba Buys You a Coffee", every: COFFEE_XP, capMonths: 1 },
  { id: "mystery", title: "A mystery prize", every: COFFEE_XP * 4, capMonths: 3 },
  { id: "day-off", title: "A day off", every: COFFEE_XP * 8, capMonths: 12 },
  { id: "bonus", title: "A bonus", every: COFFEE_XP * 14, capMonths: 12 },
];
export const rewardById = (id: string) => REWARDS.find((r) => r.id === id) ?? null;

/** Water levels, named for the rewards they open. */
export const LEVELS = [
  { name: "Droplet", from: 0 },
  { name: "Stream", from: COFFEE_XP },
  { name: "River", from: COFFEE_XP * 4 },
  { name: "Lake", from: COFFEE_XP * 8 },
  { name: "Ocean", from: COFFEE_XP * 14 },
];
export const levelOf = (total: number) => [...LEVELS].reverse().find((l) => total >= l.from)!;

/** Multiplayer matches: a small amount for finishing one, capped a day so play never outweighs learning. */
export const MATCH_XP = { perMatch: 10, perDay: 20 };

/** How many of each reward a total has earned. */
export const earnedCounts = (total: number) => REWARDS.map((r) => ({ reward: r, count: Math.floor(Math.max(0, total) / r.every) }));

/** The next threshold the total will cross, and which rewards it brings. */
export function nextReward(total: number) {
  const at = Math.min(...REWARDS.map((r) => (Math.floor(total / r.every) + 1) * r.every));
  const prev = at - COFFEE_XP;
  return {
    at,
    remaining: at - total,
    rewards: REWARDS.filter((r) => at % r.every === 0).map((r) => r.id),
    /** share of the way from the last coffee to the next threshold, 0–1 */
    progress: Math.max(0, Math.min(1, (total - prev) / COFFEE_XP)),
  };
}

/** When a claim may be approved: no sooner than the limit after the last approved one of the same reward. */
export function readyFrom(capMonths: number, lastApproved: Date | null): Date | null {
  if (!lastApproved) return null;
  const d = new Date(lastApproved);
  d.setMonth(d.getMonth() + capMonths);
  return d;
}
