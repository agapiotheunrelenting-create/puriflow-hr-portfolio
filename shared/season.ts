// Seasonal look (the owner, 5 Nov 2026): "add a Christmas theme to Puriflow HR", from now until 26 December.
// It turns itself on from 5 November and off on 27 December, by the date in South Africa, every year.

export const CHRISTMAS = { from: { month: 11, day: 5 }, to: { month: 12, day: 26 } } as const;

/** Month and day in South Africa (SAST, UTC+2, no daylight saving). */
function saMonthDay(now: Date) {
  const sa = new Date(now.getTime() + 2 * 60 * 60 * 1000);
  return { month: sa.getUTCMonth() + 1, day: sa.getUTCDate() };
}

/** Whether the Christmas look is on at this moment. */
export function christmasOn(now: Date = new Date()): boolean {
  const { month, day } = saMonthDay(now);
  const n = month * 100 + day;
  return n >= CHRISTMAS.from.month * 100 + CHRISTMAS.from.day && n <= CHRISTMAS.to.month * 100 + CHRISTMAS.to.day;
}

/** The year the season belongs to (for "hidden until next season"). */
export const seasonYear = (now: Date = new Date()) => new Date(now.getTime() + 2 * 60 * 60 * 1000).getUTCFullYear();

/* The Cross banner at the top of HR's dashboard and the Academy's Home (the owner, 5 Nov 2026: "the image needs to go
   all the way … fill the whole space"): the picture fills the banner edge to edge at its own shape, so none of it is cut
   and no backdrop shows beside it. It is the Cross banner Ops shows since v204 (the owner's own file, 2000 × 667); HR's
   and the Academy's copies differ only in the "from" line. */
export const CROSS_PICTURE = { w: 2000, h: 667 } as const;

/** The menu at Christmas, as in Ops (v202): the garland at exactly half its pixels (476 × 40 at 238 × 20), flush with
    the menu's top edge; the snow's bottom 78 px under the entries, shown only when all of it fits. */
export const SEASON_MENU = { topW: 238, topH: 20, footW: 238, footH: 78, footGap: 6, footImgH: 180, footShift: 102 } as const;
