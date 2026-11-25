// The Academy's looks (the owner, 13 Oct 2026). A theme changes how the Academy looks, never what it teaches:
// the same lessons, games and progress in every one. Nature and Technology are the owner's, word for word.
export const THEME_IDS = ["nature", "tech", "clear", "midnight", "coast", "copper"] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export type ThemeInfo = { id: ThemeId; kind: string; name: string; about: string; dark: boolean };

export const THEMES: ThemeInfo[] = [
  {
    id: "nature",
    kind: "Nature",
    name: "Back to Our Roots",
    about: "Before innovation, there was nature. Immerse yourself in the beauty, tranquillity, and simplicity of the natural world.",
    dark: false,
  },
  {
    id: "tech",
    kind: "Technology",
    name: "Beyond Tomorrow",
    about: "Where imagination meets innovation. Step into a fast-moving world of technology, discovery, and limitless possibilities.",
    dark: true,
  },
  { id: "clear", kind: "Classic", name: "Clear Water", about: "Bright, clean and calm. Nothing between you and the lesson.", dark: false },
  { id: "midnight", kind: "Night", name: "Midnight Tide", about: "Deep blue and easy on the eyes, for late shifts and dim rooms.", dark: true },
  { id: "coast", kind: "Coast", name: "Morning Coast", about: "Warm sand, sea glass and a touch of coral. Mornings by the sea.", dark: false },
  { id: "copper", kind: "Workshop", name: "Copper & Slate", about: "Dark stone and warm copper, like a well-kept workshop.", dark: true },
];

export const themeById = (id: string | null | undefined) => THEMES.find((t) => t.id === id) ?? null;
