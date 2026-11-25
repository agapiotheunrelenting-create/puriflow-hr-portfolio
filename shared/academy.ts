// Puriflow Academy: tracks, the HR role mapping, and the sign-up rules shared by the Academy, its web app and HR.
// Source: the owner's Academy package (01 roles A–H, 19 Operations Manager and Financial Coordinator) and the owner's
// decisions of 11 Oct 2026 (docs/academy-audit/OPEN_POLICY_DECISIONS.md).

export const SECTIONS = [
  { key: "compass", label: "Compass", blurb: "What it is and why it matters" },
  { key: "admin-log", label: "Ad-Min Log", blurb: "How it's done and recorded" },
  { key: "crisis-room", label: "Crisis Room", blurb: "When things go wrong" },
  { key: "proving-ground", label: "Proving Ground", blurb: "Show you can do it" },
] as const;
export type SectionKey = (typeof SECTIONS)[number]["key"];

/** The shared theme of each milestone (01, "Four milestones"). */
export const MILESTONE_THEMES = [
  "Orientation and water foundations",
  "Products, customer journeys and order intake",
  "Fulfilment, accounts and control",
  "Complex cases, leadership and readiness",
] as const;

export type Track = {
  id: string;
  title: string;
  /** One line for the learner: what this track prepares them for. */
  short: string;
  /** What each of the four milestones focuses on for this track. */
  focus: [string, string, string, string];
};

export const TRACKS: Track[] = [
  {
    id: "admin-assistant",
    title: "Admin Assistant",
    short: "Customer details, order intake and records, with supervision",
    focus: [
      "Company terms, water basics, listening to customers and accurate records",
      "Customer types; rentals, refills, water treatment and branded orders taken under supervision",
      "Reading statuses, outstanding balances, quotes and matching supplier documents",
      "Complaints, missing documents, delays and escalating correctly",
    ],
  },
  {
    id: "retail-administrator",
    title: "Retail Administrator",
    short: "Every customer journey from first call to payment, at the counter and in Ops",
    focus: [
      "Water foundations in plain language and a full tour of the Ops modules",
      "Each service start to finish: subscriptions, quotations, supplier enquiries, filter scheduling",
      "Payment confirmation, POS and Zoho reconciliation, stock movements, dispatch and branch reporting",
      "Mixed services, aged debt, mismatched documents, short deliveries, contract maturity",
    ],
  },
  {
    id: "senior-administrator",
    title: "Senior Administrator",
    short: "Complex accounts, exceptions within your authority, audits and coaching",
    focus: [
      "Fundamentals refreshed, and how the systems fit together",
      "Multi-subscription rentals, multi-site water treatment, custom water orders",
      "Exceptions within your authority, financial checks, stock, approvals and scheduling",
      "Coaching, audits, cross-branch issues and two people editing the same record",
    ],
  },
  {
    id: "logistics",
    title: "Logistics & Deliveries",
    short: "Loading, routes, deliveries, collections, supplier pickups and the Driver App",
    focus: [
      "Products, water safety, loading, routes and the Driver App's words",
      "Delivery, exchange and collection; the monthly quota and extras; delivery notes and handover",
      "Supplier pickups (order, invoice, delivery note and an actual count), quantities, signatures, syncing",
      "Cancelled jobs, wrong addresses, customer not home, short or disputed deliveries, route changes",
    ],
  },
  {
    id: "technician",
    title: "Technician",
    short: "Water testing, installations, servicing and job cards",
    focus: [
      "Water foundations in depth: components, pressures, hygiene and job safety",
      "Site visits, water testing, under-counter RO, whole-house, industrial and borehole suitability",
      "Servicing, booked versus installed, parts and job cards, service intervals and readings",
      "Fault finding, missing specifications, unsafe designs, reject routing, dispenser repairs and close-out",
    ],
  },
  {
    id: "workshop-stock-coordinator",
    title: "Workshop & Stock Coordinator",
    short: "Receiving, stock control, transfers and stock counts",
    focus: [
      "Item categories, the warehouse and branch map, bottles versus disposable packs",
      "Receiving from suppliers: order, invoice and delivery note against the count; safe storage",
      "Warehouse-first intake, branch transfers, monthly counts, POS adjustments, damaged and missing items",
      "Investigating discrepancies, short shipments, partial receipts and stock value",
    ],
  },
  {
    id: "workshop-inventory-assistant",
    title: "Workshop & Inventory Assistant",
    short: "Counting, packing, labelling and receiving goods correctly",
    focus: [
      "Items, quantities and hygiene",
      "Receiving and packing goods under observation",
      "Location labels, stock counts and matching delivery notes",
      "Escalating problems and handing over a shift properly",
    ],
  },
  {
    id: "operations-manager",
    title: "Operations Manager",
    short: "Leading the branches: service delivery, staff, stock and controls",
    focus: [
      "Company, water industry and operational leadership",
      "Service execution, staff coordination and customer commitments",
      "Performance, inventory and financial controls",
      "Complex operations, service levels and developing people",
    ],
  },
  {
    id: "financial-coordinator",
    title: "Financial Coordinator",
    short: "Receivables, payables, reconciliations and month-end",
    focus: [
      "The business, its money flows and the controls around them",
      "Debtors, creditors and matching quotes, orders, invoices and receipts",
      "Bank, card, cash, POS and Zoho reconciliation without double posting",
      "Month-end close, reporting, rental and rent-to-own instalments, audit",
    ],
  },
  {
    id: "customer-service",
    title: "Customer Service",
    short: "The company, its water and its customers, for roles outside daily operations",
    focus: [
      "The company, our water and our customers",
      "What we offer and how a customer's order travels",
      "Handling enquiries, follow-ups and complaints",
      "Representing the brand: claims we can and can't make",
    ],
  },
];

export const trackById = (id: string | null | undefined) => TRACKS.find((t) => t.id === id) ?? null;

/** HR job role (slug) → Academy track, as agreed with the owner. A manager can still choose another track. */
export const ROLE_TRACK: Record<string, string> = {
  // HR's "Admin Assistant (Retail Administrator)" carries the owner's Retail Administrator duties (owner, 11 Oct 2026)
  "admin-assistant": "retail-administrator",
  "retail-sales-administrator": "retail-administrator",
  "sales-assistant": "retail-administrator",
  "senior-administrator": "senior-administrator",
  // front desk and general admin (owner, 15 Oct 2026)
  "admin-receptionist": "admin-assistant",
  "store-manager": "operations-manager",
  "operations-manager": "operations-manager",
  "financial-accountant": "financial-coordinator",
  "workshop-coordinator": "workshop-stock-coordinator",
  "inventory-coordinator": "workshop-stock-coordinator",
  "stock-controller": "workshop-stock-coordinator",
  "stock-taker": "workshop-inventory-assistant",
  technician: "technician",
  driver: "logistics",
  "marketing-manager": "customer-service",
};

export const trackForRole = (slug: string | null | undefined) => (slug && ROLE_TRACK[slug]) || null;

/** The track an HR login starts on (Settings → Logins), from its access level; the person giving the number can change it. */
const LOGIN_TRACK: Record<string, string> = {
  senior_manager: "operations-manager",
  director: "operations-manager",
  hr_manager: "operations-manager",
  finance_manager: "financial-coordinator",
};
export const trackForLogin = (role: string | null | undefined) => (role && LOGIN_TRACK[role]) || null;

/**
 * A starting track from an employee's job title when it isn't exactly one of HR's job roles (HR keeps the title as
 * free text). Most specific first. Null when nothing fits: the manager chooses.
 */
export function trackForJobTitle(title: string | null | undefined): string | null {
  const t = String(title ?? "").toLowerCase();
  if (!t.trim()) return null;
  const rules: [RegExp, string][] = [
    [/driver|logistic|deliver/, "logistics"],
    [/technician/, "technician"],
    [/stock ?tak|inventory assistant|workshop assistant|warehouse assistant|packer/, "workshop-inventory-assistant"],
    [/workshop|inventory|stock|warehouse/, "workshop-stock-coordinator"],
    [/financ|account|bookkeep/, "financial-coordinator"],
    [/operations manager|store manager|branch manager|general manager/, "operations-manager"],
    [/senior admin/, "senior-administrator"],
    [/reception|front desk|front office/, "admin-assistant"],
    [/retail|sales/, "retail-administrator"],
    [/admin/, "admin-assistant"],
    [/marketing/, "customer-service"],
  ];
  return rules.find(([re]) => re.test(t))?.[1] ?? null;
}

// ---- Academy number -------------------------------------------------------------------------------------------

/** No look-alikes (0/O, 1/I/L). */
export const NUMBER_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const NUMBER_LENGTH = 8;

/** "pa 7k3m 9qx2" → "PA-7K3M9QX2"; null when it can't be an Academy number. */
export function normaliseAcademyNumber(s: string): string | null {
  const c = String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^PA/, "");
  if (c.length !== NUMBER_LENGTH) return null;
  for (const ch of c) if (!NUMBER_ALPHABET.includes(ch)) return null;
  return `PA-${c}`;
}

// ---- Username and PIN -----------------------------------------------------------------------------------------

export const PIN_MIN = 6;
export const PIN_MAX = 32;

export function usernameProblem(u: string): string | null {
  const v = String(u ?? "").trim();
  if (v.length < 3) return "Use at least 3 characters";
  if (v.length > 24) return "Use 24 characters or fewer";
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(v)) return "Use letters, numbers, dots, dashes or underscores, starting with a letter or number";
  // only something written like an Academy number ("PA-7K3M9QX2"): an ordinary 8-character name like "themba42" is fine
  if (/^p\s*a[\s-]*[a-z0-9]{8}$/i.test(v) && normaliseAcademyNumber(v)) return "Choose a name, not your Academy number";
  return null;
}

const COMMON = new Set(
  (
    "123456 1234567 12345678 123456789 1234567890 123123 111111 000000 121212 654321 112233 123321 666666 696969 " +
    "abc123 abcdef abcd1234 qwerty qwerty1 qwerty123 password password1 passw0rd letmein iloveyou 123abc a1b2c3 1q2w3e " +
    "1q2w3e4r admin1 admin123 puriflow welcome welcome1 monkey dragon football 147258 159753 789456 987654 qazwsx " +
    "aaaaaa 2580 252525 101010 202020 131313 asdfgh zxcvbn"
  ).split(" "),
);

function sequential(p: string) {
  const s = p.toLowerCase();
  let up = true;
  let down = true;
  for (let i = 1; i < s.length; i++) {
    const d = s.charCodeAt(i) - s.charCodeAt(i - 1);
    if (d !== 1) up = false;
    if (d !== -1) down = false;
  }
  return up || down;
}

/** Why a PIN can't be used, or null. Letters and/or numbers (any characters except spaces), at least 6. */
export function pinProblem(pin: string, username = ""): string | null {
  const p = String(pin ?? "");
  if (p.length < PIN_MIN) return `Use at least ${PIN_MIN} characters`;
  if (p.length > PIN_MAX) return `Use ${PIN_MAX} characters or fewer`;
  if (/\s/.test(p)) return "Leave out spaces";
  const lower = p.toLowerCase();
  if (new Set(lower).size === 1) return "That's too easy to guess: don't repeat one character";
  if (sequential(p)) return "That's too easy to guess: avoid runs like 123456 or abcdef";
  if (COMMON.has(lower)) return "That's one of the most common PINs; choose another";
  const u = username.trim().toLowerCase();
  if (u && (lower === u || lower.includes(u) || u.includes(lower))) return "Don't use your username in your PIN";
  return null;
}

// ---- What the Academy tells HR about each learner --------------------------------------------------------------

export type LearnerState = "invited" | "expired" | "active" | "locked" | "left";

export const LEARNER_STATE_LABELS: Record<LearnerState, string> = {
  invited: "Invited, not signed up",
  expired: "Invitation expired",
  active: "Active",
  locked: "Locked (too many PIN tries)",
  left: "Left",
};

export type LearnerProgress = {
  academyNumber: string;
  state: LearnerState;
  username: string | null;
  track: string;
  signedUpAt: string | null;
  onboarding: "done" | "skipped" | null;
  lastActiveAt: string | null;
  /** Sections passed out of all sections in the track (0 until lessons are published). */
  sectionsDone: number;
  sectionsTotal: number;
  /** "Milestone 1 · Compass", or null before the first lesson. */
  currentStep: string | null;
  /** When they signed the confidentiality undertaking (latest version they signed), or null. */
  confidentialitySignedAt: string | null;
};

export type LearnerUpsert = {
  displayName: string;
  track: string;
  branch: string | null;
  startDate: string | null;
  status: "active" | "left";
  /** Until when the Academy number can be used to sign up (ISO), or null to leave it as it is. */
  claimExpiresAt: string | null;
};

/** A lesson the owner sent back, with the notes still open on its current version (HR's "Copy change notes"). */
export type LessonChangeNotes = { lessonId: string; version: number; title: string; label: string; notes: { by: string; at: string; text: string }[] };

/** The notes as one block of text to paste, e.g. to whoever is making the changes. */
export function changeNotesText(lessons: LessonChangeNotes[], fmt: (iso: string) => string): string {
  const count = lessons.reduce((n, l) => n + l.notes.length, 0);
  const head = `Puriflow Academy: ${count} change note${count === 1 ? "" : "s"} on ${lessons.length} lesson${lessons.length === 1 ? "" : "s"}`;
  return [head, ...lessons.map((l) => [`${l.label} ${l.title} (lesson ${l.lessonId}, version ${l.version})`, ...l.notes.map((n) => `- ${fmt(n.at)}, ${n.by}: ${n.text.trim()}`)].join("\n"))].join("\n\n");
}
