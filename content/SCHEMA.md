# Puriflow HR — content file formats

Seed content lives in this folder and is loaded into the database on first start
(and re-synced by `key` when the file changes). Two kinds of file:

- `questions/<role-slug>.json` — the written online test bank for a role
- `interviews/<role-slug>.json` — a structured interview scorecard for a role

All text is plain UTF-8. Use South African English spelling (organise, colour,
litre) and rand amounts written like `R2.50`, `R240,000`.

Role slugs: `operations-manager`, `admin-assistant`, `admin-receptionist`, `senior-administrator`,
`financial-accountant`, `marketing-manager`, `inventory-coordinator`, `stock-controller`,
`stock-taker`, `workshop-coordinator`, `technician`, `store-manager`,
`retail-sales-administrator`, `sales-assistant` (hands-on roles: `stock-taker`, `technician`, `sales-assistant`).

Interview files are either faithful copies of a printed pack the owner supplied (Operations Manager, Admin
Assistant) or new packs written in the same house format; new packs need the owner's review before first use.

---

## 1. Written test bank — `questions/<role-slug>.json`

Check the files with `npm run validate-content` (it must report 0 problems).

```ts
type QuestionFile = {
  role: string;                 // role slug
  questions: Question[];
};

type Section = "quick" | "calc" | "scenario";
//  quick    — fast knowledge/judgement checks (multiple choice, ranking), ~40s each
//  calc     — numbers and spreadsheet formulas, auto-marked, ~60s each
//  scenario — written answers from experience, ~3.5 min each (the qualifiers)

type Question = {
  key: string;                  // unique & stable across ALL files, e.g. "ops-quick-001".
                                // The seed updates questions by key, so never rename or reuse one.
  roles: string[];              // role slugs this question may be used for (usually one;
                                // general questions list every role they were written for)
  section: Section;
  type: "mcq" | "multi" | "numeric" | "formula" | "short" | "long" | "rank";
  topic: string;                // short label used to spread questions, e.g.
                                // "Water quality", "Stock control", "Labour law",
                                // "Cash & payments", "Customer", "People management",
                                // "Delivery & logistics", "Cost control", "Integrity", "Brand"
  difficulty: 1 | 2 | 3;        // 1 = core, 2 = experienced, 3 = senior/expert
  competency?: Competency;      // the ONE skill the question really tests (list below).
                                // Results are scored by competency, so pick what is being
                                // judged, not the subject: a till-shortage cover-up question
                                // is "Integrity & accountability", not "Cash".
  scope?: "general" | "role";   // general = transferable; may be drawn for ANY role.
                                // role (default) = only for the roles listed.
  stage?: "screening" | "assessment" | "interview";
                                // where it is used (default "assessment"). Only "assessment"
                                // questions are drawn into written tests. "interview" questions
                                // are kept as interview prompts (technical recall, near-duplicates).
  prompt: string;               // what the candidate sees. May contain {{param}}
                                // placeholders (numeric questions only). Use \n for line breaks.
  bluff?: boolean;              // true if the prompt contains a deliberate false detail
                                // or a non-existent practice (e.g. "ozone flush" for RO)
  source?: string;              // where it came from, e.g. "Ops written test Q31", "new",
                                // plus a short note when it was rewritten or moved to interview

  // ---- type "mcq" (one correct) / "multi" (tick all that apply) ----
  options?: {
    text: string;
    correct?: boolean;          // mcq: exactly one true. multi: one or more true.
    knockout?: boolean;         // choosing this is a knock-out (safety / honesty fail)
    why?: string;               // one line shown to the marker explaining the option
  }[];
  // mcq & multi are worth 1 mark. Options are shuffled per candidate, so never write
  // "All of the above" / "Both A and B". 4 options normally (3–5 allowed).

  // ---- type "rank" (put items in order of priority or sequence) ----
  // options: 3–7 items listed in the CORRECT order (first = do first / top priority).
  // No correct or knockout flags. Give every item a "why" explaining its place.
  // The candidate sees them shuffled. Worth 2 marks unless `marks` says otherwise.

  // ---- type "numeric" (auto-marked numbers, may be randomised per candidate) ----
  params?: Record<string, {
    min: number; max: number; step?: number;   // random value in range, multiple of step
    format?: "int" | "money" | "pct" | "dec1" | "dec2";
  } | {
    choices: (number | string)[];               // random pick
    format?: "int" | "money" | "pct" | "dec1" | "dec2";
  }>;
  // parts: one or more answer boxes. Each part is 1 mark.
  parts?: NumericPart[] | FormulaPart[];

  // ---- type "formula" (spreadsheet grid inside the test) ----
  sheet?: {
    columns: {
      header: string;
      // either give explicit values in `rows`, or a generator here:
      gen?:
        | { seq: number }                         // 1,2,3… starting at value
        | { choices: string[]; weights?: number[] }
        | { int: [number, number] }               // random whole number in range
        | { dec: [number, number, number] }       // [min, max, decimals]
        | { cycle: string[] };                    // repeat in order
    }[];
    rowCount?: number;          // rows to generate (data starts at spreadsheet row 2)
    rows?: (string | number)[][]; // OR explicit data rows (row 2 onwards)
  };

  // ---- types "short" (3 marks) and "long" (5 marks): marked by a person ----
  modelAnswer?: string;         // what a strong answer contains, written for the marker
  lookFors?: string[];          // 3–6 concrete points; marker ticks each one found
  redFlags?: string[];          // answers that should lose marks / be noted
  knockoutRule?: string;        // if present: the answer that makes this a knock-out fail
  marks?: number;               // override default marks (short 3, long 5)
};

type NumericPart = {
  label: string;                // e.g. "a) Staff cost as % of revenue"
  expr: string;                 // Excel-style expression over params, no leading "=",
                                // e.g. "staff/revenue*100", "ROUND(daily*lead+safety,0)"
                                // For a Yes/No part: IF(staff/revenue<0.22,"Yes","No")
  kind?: "number" | "choice";   // default number
  choices?: string[];           // for kind "choice", e.g. ["Yes","No"]
  tolerance?: number;           // absolute tolerance, default 0.01
  unit?: string;                // shown after the box, e.g. "%", "units", "R"
                                // with unit "%", 25.8 and 0.258 are both accepted
};

type FormulaPart = {
  label: string;                // e.g. "a) Formula to count \"Absent\" entries"
  reference: string;            // a correct formula, e.g. =COUNTIF(D2:D51,"Absent")
                                // The candidate's formula is run on this data AND on a
                                // second shuffled copy, and must give the same result as
                                // the reference both times (so typing a number fails).
  percent?: boolean;            // result is a percentage: accept 0.8 or 80 (or 80%)
};
```

Numeric example (randomised per candidate):

```json
{
  "key": "ops-calc-005",
  "roles": ["operations-manager"],
  "section": "calc",
  "type": "numeric",
  "topic": "Stock control",
  "difficulty": 2,
  "prompt": "A product has average daily usage of {{daily}} units, a supplier lead time of {{lead}} days and required safety stock of {{safety}} units.",
  "params": {
    "daily": { "min": 30, "max": 60, "step": 5, "format": "int" },
    "lead": { "min": 4, "max": 9, "format": "int" },
    "safety": { "min": 50, "max": 120, "step": 10, "format": "int" }
  },
  "parts": [
    { "label": "a) Base reorder point", "expr": "daily*lead", "unit": "units" },
    { "label": "b) Reorder point including safety stock", "expr": "daily*lead+safety", "unit": "units" }
  ],
  "source": "Ops written test Q29"
}
```

Formula example:

```json
{
  "key": "ops-calc-012",
  "roles": ["operations-manager"],
  "section": "calc",
  "type": "formula",
  "topic": "Delivery & logistics",
  "difficulty": 2,
  "prompt": "The delivery log below has a Status column (C2:C61) where each entry is \"On Time\" or \"Late\".",
  "sheet": {
    "columns": [
      { "header": "Delivery #", "gen": { "seq": 1 } },
      { "header": "Driver", "gen": { "choices": ["Sipho", "Thabo", "Lerato"] } },
      { "header": "Status", "gen": { "choices": ["On Time", "Late"], "weights": [0.8, 0.2] } }
    ],
    "rowCount": 60
  },
  "parts": [
    { "label": "a) Formula to count deliveries marked \"On Time\"", "reference": "=COUNTIF(C2:C61,\"On Time\")" },
    { "label": "b) Formula for the on-time rate as a percentage", "reference": "=COUNTIF(C2:C61,\"On Time\")/COUNTA(C2:C61)", "percent": true }
  ]
}
```

Use only these spreadsheet functions in references and expressions: SUM, SUMIF,
SUMIFS, COUNT, COUNTA, COUNTIF, COUNTIFS, AVERAGE, AVERAGEIF, AVERAGEIFS, IF, AND,
OR, NOT, ROUND, ROUNDUP, ROUNDDOWN, MIN, MAX, ABS, VLOOKUP, INDEX, MATCH, IFERROR.

Ranking example (items in the correct order, each with its reason):

```json
{
  "key": "ops-quick-045",
  "roles": ["operations-manager"],
  "section": "quick",
  "type": "rank",
  "topic": "Delivery & logistics",
  "difficulty": 2,
  "competency": "Prioritisation & time management",
  "scope": "role",
  "stage": "assessment",
  "prompt": "Tomorrow's 24 drops include three office parks with an 08:00–10:00 delivery window, two households who have run out of water, and two customers who said any day this week suits them. The office parks are near the depot; the households are 25 minutes away in the other direction. Rank how you plan the route, from first to last.",
  "options": [
    { "text": "The three office parks with the 08:00–10:00 window", "why": "A committed time window close to the depot." },
    { "text": "The two households with no water", "why": "Urgent need. They come straight after the window." },
    { "text": "The rest of the drops, grouped by area", "why": "Saves kilometres once the commitments are met." },
    { "text": "The two customers happy with any day this week", "why": "Flexible. They go last, or move to another day." }
  ]
}
```

### Competencies

`competency` must be exactly one of these (the list lives in `shared/stages.ts`):

Judgement & decision-making · Problem solving · Prioritisation & time management ·
Leadership & people management · Communication · Customer service ·
Sales & commercial thinking · Attention to detail & accuracy · Numerical reasoning ·
Integrity & accountability · Operations & process · Safety & compliance ·
Conflict resolution · Adaptability & learning · Administration & systems

### General and role questions

- `scope: "general"` marks a question any professional could answer from judgement:
  honesty, customer handling, communication, cash and record-keeping discipline,
  everyday spreadsheet skills, basic numeracy. A general question is drawn for every
  role, so it must not depend on one job's know-how. List every role it was written
  for in `roles`. General questions can live in any file; new ones may go in
  `questions/general.json`.
- `scope: "role"` is for questions about the vacancy itself (running a filling line,
  debtors, delivery planning). Even these should test how the candidate thinks and
  acts, not what they already know about Puriflow.
- When two questions are near-duplicates (same situation, same answer), keep the
  better one (as general if it is transferable) and set the other to
  `stage: "interview"`. Keep both keys.

### Writing fair questions

The test qualifies candidates; it is not a quiz on how Puriflow works.

- **Give the facts.** If the answer depends on our process, a policy, a technical fact
  or a South African rule, state it in the prompt ("Our procedure says…", "The
  technician's note says…", "Under the BCEA…") and test whether the candidate applies
  it sensibly, especially under pressure from a colleague, the owner or a customer.
- **Recall that can't be made fair goes to interview.** Pure technical or legal recall
  (microbiology, a standard's name, a pay-rate rule with nothing left to judge once it
  is stated) gets `stage: "interview"`, with the reason added to `source`.
- **Knock-outs are for integrity, safety and honesty only:** hiding contamination,
  falsifying or back-filling records, releasing goods without confirmed payment,
  knowingly sending an unsafe vehicle or product out. Never put a knock-out on an
  option that is wrong only because the candidate didn't know a fact.
- **Bluff checks** must be detectable from the prompt or from general reasoning
  (e.g. "the claim contradicts the process sheet above"), not from inside knowledge.
- **Prioritisation is tested with `rank`,** not "which first?" multiple choice. Use
  orders a sensible person can defend (safety, then hard deadlines, then customers
  waiting, then admin) and explain each place in `why`.
- **Keep the right answer from standing out.** The correct option should not be the
  longest more than about a quarter of the time, and all options in a question should
  match in style (all full sentences or none, the same ending punctuation).
- Use South African English and realistic rand amounts.

---

## 2. Interview scorecard — `interviews/<role-slug>.json`

A faithful digital copy of the printed interviewer pack.

```ts
type InterviewFile = {
  role: string;                       // role slug
  version?: number;                   // raise it when questions change: a new version is a new scorecard, earlier ones
                                      // stop being offered, and interviews already scored keep the version they used
  title: string;                      // "Operations Manager — Structured Interview & Assessment Pack"
  totalMinutes?: number;              // e.g. 110
  howToRun: string[];                 // the bullet rules from "How to run this interview"
  scoringScale: { score: 1|2|3|4|5; meaning: string }[];
  probingGuide: string[];             // neutral probes
  consistencyChecks: { claim: string; checkIn: string }[];
  parts: {
    code: string;                     // "A", "W", "B", "C", "D"
    title: string;
    tests: string;                    // "What it tests"
    minutes: number;
    points: number;                   // weight in the /100 total
    intro?: string;                   // any instruction text for the part
    questions: InterviewQuestion[];
  }[];
  shortOnTime?: string;               // the "Short on time?" rule text
  knockoutRule: string;               // e.g. "A clear fail on any knock-out question means Decline, whatever the total."
  decisionRules: { min: number; decision: "Hire" | "Second interview" | "Decline"; note?: string }[];
  //    evaluated top-down: first rule with total >= min wins (put the Decline rule last with min 0)
  handouts?: { title: string; body: string }[];   // candidate handouts (Appendix), as plain text/markdown tables
  questionBank?: {                    // the long list of extra interview questions, if the pack has one
    category: string;
    questions: (string | { q: string; followUps?: string[]; note?: string })[];
    // note: "What this tests" / "A weak candidate normally answers…" style guidance
  }[];
};

type InterviewQuestion = {
  code: string;                       // "A1", "W3", "B1", "C5", "D"
  title: string;                      // "From source to sealed bottle"
  star?: boolean;                     // ★ priority question
  interviewerNote?: string;           // notes for the interviewer only (e.g. the false detail)
  readAloud?: string;                 // boxed text read aloud before the question
  ask: string;                        // the question asked / instruction to candidate
  probes?: string[];                  // "probe only if not covered"
  followUps?: string[];               // follow-up questions, if the pack lists them
  lookFors: { text: string; mode?: "U" | "P" | "UP" }[];  // mode defaults to "UP" (both boxes)
  redFlags: string[];
  knockout?: string;                  // knock-out rule text if this is a KNOCK-OUT QUESTION
  answerKey?: {                       // for practical work samples
    points?: number;
    rows: { problem: string; strongAnswer: string }[];
    working?: string;
    scoring?: string;
  };
  scoringNote?: string;               // any per-question scoring instruction
};
```
