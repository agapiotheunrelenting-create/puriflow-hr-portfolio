// The dashboard greeting, as in Puriflow Ops (the owner, 14 Oct 2026): one short line, picked at random when the
// dashboard opens and kept for the visit, by Johannesburg's time of day and day of the week. The same line never
// comes up twice in a row on the same computer.

export type DayPart = "morning" | "afternoon" | "evening" | "night";

const LINES: Record<DayPart, string[]> = {
  morning: [
    "Good morning, {name}.",
    "Morning, {name}! Coffee first?",
    "Rise and shine, {name}. Let's go.",
    "Fresh day, fresh start, {name}.",
    "Morning, {name}. Let's make waves.",
    "Ready for a productive day, {name}?",
    "Morning, {name}. Who are we hiring today?",
    "Top of the morning, {name}!",
  ],
  afternoon: [
    "Good afternoon, {name}.",
    "Afternoon, {name}. Keep it flowing.",
    "Halfway there, {name}. Keep going!",
    "Afternoon, {name}. How's the day?",
    "Keep the momentum going, {name}!",
    "Afternoon, {name}. Stay hydrated!",
  ],
  evening: [
    "Good evening, {name}.",
    "Evening, {name}. Wrapping up?",
    "Working late, {name}? Nearly done.",
    "Good evening, {name}. Great work today.",
    "Evening, {name}. One last check?",
  ],
  night: [
    "Burning the midnight oil, {name}?",
    "Having a late night session, {name}?",
    "Still up, {name}? Don't stay long.",
    "Hello, night owl {name}.",
    "Quiet hours, {name}. Nearly bedtime?",
  ],
};

/** A few lines for the day of the week (0 Sunday … 6 Saturday), mixed in with the time of day's. */
const DAYS: Partial<Record<number, Partial<Record<DayPart, string[]>>>> = {
  1: { morning: ["Monday again, {name}. Coffee first?", "New week, {name}. Let's make it count."] },
  5: { afternoon: ["Friday, {name}! Nearly the weekend.", "Happy Friday, {name}."], morning: ["Friday at last, {name}."] },
  6: { morning: ["Working on a Saturday, {name}?"], afternoon: ["A Saturday shift, {name}? Don't stay long."] },
  0: { morning: ["A Sunday visit, {name}?"], afternoon: ["Sunday, {name}. Make it a quick one."] },
};

/** Johannesburg's hour and weekday, whatever the computer's clock is set to. */
export function johannesburgNow(now = new Date()): { hour: number; day: number } {
  try {
    const parts = new Intl.DateTimeFormat("en-ZA", { timeZone: "Africa/Johannesburg", hour: "2-digit", hourCycle: "h23", weekday: "short" }).formatToParts(now);
    const hour = Number(parts.find((p) => p.type === "hour")?.value ?? now.getHours()) % 24;
    const wd = parts.find((p) => p.type === "weekday")?.value ?? "";
    const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].findIndex((d) => wd.startsWith(d));
    return { hour, day: day < 0 ? now.getDay() : day };
  } catch {
    return { hour: now.getHours(), day: now.getDay() };
  }
}

export function dayPart(hour: number): DayPart {
  if (hour >= 5 && hour < 12) return "morning";
  if (hour >= 12 && hour < 17) return "afternoon";
  if (hour >= 17 && hour < 22) return "evening";
  return "night";
}

/** The greeting for this name at this moment; `last` is the line shown the time before, never repeated. */
export function pickGreeting(name: string, opts: { now?: Date; last?: string; rand?: () => number } = {}): string {
  const first = name.trim().split(/\s+/)[0] || "there";
  const { hour, day } = johannesburgNow(opts.now);
  const part = dayPart(hour);
  const pool = [...LINES[part], ...(DAYS[day]?.[part] ?? [])].map((l) => l.replace("{name}", first));
  const options = pool.filter((l) => l !== opts.last);
  const rand = opts.rand ?? Math.random;
  return options[Math.floor(rand() * options.length)] ?? pool[0];
}
