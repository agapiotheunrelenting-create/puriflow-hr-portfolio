// Puriflow works in South African time: every date and time on screen, in messages and in the timeline is shown in
// it, and a date and time typed on a form means that time in South Africa, whatever the device's own clock is set to
// (the owner, 15 Oct 2026: interview times didn't match). South Africa keeps UTC+2 all year, with no daylight saving.
export const SA_TZ = "Africa/Johannesburg";
const SA_OFFSET = "+02:00";

/** "Fri, 16 Oct, 10:00" in South African time. */
export const saWhen = (v: string | Date) =>
  new Date(v).toLocaleString("en-ZA", { timeZone: SA_TZ, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

/** A date ("2026-10-16") and time ("10:00") typed on a form, as the moment it means in South Africa. */
export const saInstant = (date: string, time: string) => new Date(`${date}T${time}:00${SA_OFFSET}`);

/** Today's date in South Africa ("2026-10-16"): the device's or server's UTC date is still yesterday until 02:00. */
export const saToday = (now: Date = new Date()) => saParts(now).date;

/** This month in South Africa ("2026-10"). */
export const saMonth = (now: Date = new Date()) => saParts(now).date.slice(0, 7);

/** A moment's South African calendar date ("2026-10-16"), clock time ("10:00") and weekday (0 = Sunday), for forms. */
export function saParts(d: Date): { date: string; time: string; weekday: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: SA_TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday!) };
}
