// The Academy's avatars (the owner's uploads, 15, 17 and 18 Oct 2026), in named sets so the picker shows one set at a time.
// Ids are stored on the learner and never change; names can. Pictures live in academy/web/public/avatars/<id>.webp.
// The eight drawn droplets stay as "Classics" so earlier choices still work. Left out: exact copies and near-copies
// (the same person in the same pose) of another avatar.
export type AvatarInfo = { id: string; name: string; picture: boolean };
export type AvatarSet = { id: string; title: string; avatars: AvatarInfo[] };

const set = (id: string, title: string, list: [string, string][], picture = true): AvatarSet => ({
  id,
  title,
  avatars: list.map(([a, name]) => ({ id: a, name, picture })),
});

export const AVATAR_SETS: AvatarSet[] = [
  set("chill-drops", "Chill Drops", [
    ["drop-coffee", "Drip Coffee"],
    ["drop-mug", "Mug Life"],
    ["drop-dj", "DJ Drip"],
    ["drop-headphones", "Bass Splash"],
    ["drop-gamer", "Pixel Puddle"],
    ["drop-sleepy", "Snooze Drizzle"],
    ["drop-mirror", "Glam Splash"],
    ["drop-flowers", "Petal Pour"],
  ]),
  set("busy-drops", "Busy Drops", [
    ["drop-technician", "Inspector Drip"],
    ["drop-reader", "Story Splash"],
    ["drop-bookworm", "Brainy Drop"],
    ["drop-explorer", "Wander Drop"],
    ["drop-artist", "Drip Artist"],
    ["drop-plant", "Plant Parent"],
    ["drop-chef", "Chef Drizzle"],
  ]),
  set("game-face", "Game Face", [
    ["drop-gym", "Muscle Drop"],
    ["drop-runner", "Dash Drop"],
    ["drop-tablet", "Think Tank"],
    ["drop-notebook", "Drip Diary"],
    ["drop-clipboard", "Spot Check"],
  ]),
  set("head-office", "Head Office", [
    ["office-laptop", "Spreadsheet Sage"],
    ["office-blazer-tablet", "Agenda Ace"],
    ["office-clipboard", "Clipboard Captain"],
    ["office-lanyard", "Lanyard Legend"],
    ["office-presenter", "Pitch Perfect"],
    ["office-meeting", "Meeting Maven"],
    ["office-white-shirt", "Quick Reply"],
    ["office-glasses", "Fine Print"],
  ]),
  set("front-desk", "Front Desk", [
    ["crew-thumbs-tablet", "Big Thumbs"],
    ["crew-tablet", "Tap Tap"],
    ["crew-headset", "Hello Hero"],
    ["crew-presenter", "Show & Tell"],
    ["crew-bookings", "Bookings Boss"],
    ["crew-stylus", "Sign Here"],
    ["crew-laptop", "Inbox Zero"],
    ["crew-boss", "Boss Mode"],
  ]),
  set("shop-floor", "Shop Floor", [
    ["shop-polo-tablet", "Order Up"],
    ["shop-bob-tablet", "Till Whiz"],
    ["shop-bob-clipboard", "Checklist Champ"],
    ["shop-badge-tablet", "Click & Collect"],
    ["office-badge", "Badge of Honour"],
  ]),
  set("on-the-move", "On the Move", [
    ["crew-parcel", "Parcel Pro"],
    ["crew-route", "Route Boss"],
    ["crew-dropoff", "Drop-off Ace"],
    ["crew-doorstep", "Doorstep Legend"],
    ["crew-driver", "Wheel Deal"],
    ["crew-thumbs-box", "Signed & Sealed"],
    ["crew-stock", "Stock Star"],
    ["crew-hivis", "Hi-Vis Hero"],
    ["crew-barcode", "Barcode Boss"],
    ["crew-shelf", "Shelf Help"],
  ]),
  set("road-crew", "Road Crew", [
    ["road-thumbs-up", "Express Lane"],
    ["road-box-clipboard", "Load Master"],
    ["road-van", "Door to Door"],
    ["road-cap", "Right on Time"],
    ["road-curly-cap", "Special Delivery"],
    ["road-badge-box", "Box Clever"],
    ["road-curly-box", "Box Office"],
    ["road-blonde-cap", "Parcel Pal"],
  ]),
  set("fix-it-crew", "Fix-it Crew", [
    ["crew-filter", "Filter Whisperer"],
    ["crew-wrench", "Wrench Legend"],
    ["crew-leak", "Leak Buster"],
    ["crew-hose", "Pipe Dream"],
    ["crew-flow", "Flow Fixer"],
    ["crew-jobcard", "Job Done"],
  ]),
  set("in-the-field", "Out in the Field", [
    ["field-toolbox", "Fresh Filter"],
    ["field-filter-rack", "Tight Seal"],
    ["field-housing", "Housing Hero"],
    ["field-spanner", "Spanner Star"],
    ["field-o-ring", "O-Ring Ace"],
    ["field-hivis-bottle", "Safety First"],
    ["field-quality", "Quality Check"],
    ["field-redhead-hivis", "Seen From Space"],
  ]),
  set("odd-squad", "Odd Squad", [
    ["odd-chef", "Chef Mallow"],
    ["odd-bean", "Bean There"],
    ["odd-note", "Note-orious"],
    ["odd-compass", "Due North"],
    ["odd-pot", "Pot Luck"],
    ["odd-controller", "Button Masher"],
    ["odd-brush", "Brush Hour"],
    ["odd-book", "Novel Idea"],
  ]),
  set(
    "classics",
    "Classics",
    [
      ["drop-blue", "Splash"],
      ["drop-teal", "Ripple"],
      ["drop-green", "Sprout"],
      ["drop-navy", "Deep"],
      ["drop-amber", "Sunny"],
      ["drop-coral", "Spark"],
      ["drop-violet", "Mist"],
      ["drop-slate", "Pebble"],
    ],
    false,
  ),
];

export const AVATARS: AvatarInfo[] = AVATAR_SETS.flatMap((s) => s.avatars);
export const AVATAR_IDS = AVATARS.map((a) => a.id) as [string, ...string[]];
/** Until a learner picks one. */
export const DEFAULT_AVATAR = "drop-blue";

export const avatarById = (id: string | null | undefined) => AVATARS.find((a) => a.id === id) ?? null;
export const avatarSetOf = (id: string | null | undefined) => AVATAR_SETS.find((s) => s.avatars.some((a) => a.id === id)) ?? null;
export const avatarPicture = (id: string) => `/avatars/${id}.webp`;
