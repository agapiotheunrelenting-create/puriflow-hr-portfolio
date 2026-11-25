// Elara's tutorials in Puriflow HR (master spec §32–35), shared by the server (the lines she says, for recording) and
// the web app (the player). Each tutorial opens its screen and walks through it a step at a time, moving on by itself
// once she has said each step (the owner's recording where one has been supplied, otherwise her ElevenLabs voice, made
// the first time it's played); the bar under the card goes back to any step. After any step the person can ask her a
// question, typed or spoken, without losing their place.
//
// Writing a step:
//  · `say` is exactly what she says and what the caption shows: a sentence or two, the screen's own names in
//    **bold**. Say what the screen is for and what to press; leave out what the screen already makes obvious.
//  · `spot` is the visible text of a button, tab, menu entry or heading to point at (the first one on screen that
//    starts with it). Leave it out where the step is about the whole screen. A step with its own `route` that can't
//    find its spot (a phone, where the menu is closed) points at the page's tabs or heading instead.
//  · `caps` keeps a step for the people who can open its screen (any one of them); the others skip it.
//  · A step's words are its recording: changing them marks the old recording as out of date.

import { SMALL_TALK_LINES, smallTalkLineId, type SmallTalkKind } from "./elara-smalltalk.js";

const SMALL_TALK_WHEN: Record<SmallTalkKind, string> = {
  hi: "someone says hi or hello",
  morning: "someone says good morning (before noon)",
  afternoon: "someone says good afternoon (noon to five)",
  evening: "someone says good evening (after five)",
  fine: "someone asks how she is",
  here: "someone asks if she's there, or tests the microphone",
  who: "someone asks who she is or what she can do",
  welcome: "someone says thanks",
  bye: "someone says goodbye",
  ok: "someone says okay or great",
};

export type TutorialStep = {
  title: string;
  say: string;
  /** The screen for this step, when it differs from the tutorial's. */
  route?: string;
  /** Visible text of the thing to point at. */
  spot?: string;
  /** Only for people with any one of these permissions. */
  caps?: string[];
};

export type Tutorial = {
  id: string;
  title: string;
  /** Menu group, for the list. */
  area: "Start here" | "Recruitment" | "Assessments" | "Team" | "Settings & Elara";
  blurb: string;
  /** Any one of these permissions opens it; empty = everyone. */
  caps: string[];
  route: string;
  steps: TutorialStep[];
};

const RECRUIT = ["recruit", "assess", "interview"];

export const TUTORIALS: Tutorial[] = [
  {
    id: "welcome",
    title: "Welcome to Puriflow HR",
    area: "Start here",
    blurb: "A tour of every section.",
    caps: [],
    route: "/",
    steps: [
      {
        title: "Hello",
        say: "Hi, I'm Elara. Welcome to Puriflow HR, where all our hiring and staff records live together, from the first advert to each employee's file. I'll open each section for you and explain what it's for, so just sit back and listen.",
      },
      {
        title: "Dashboard",
        say: "Let's start with the **Dashboard**, your view of the day. Its tiles count what needs your attention, and tapping one opens the list behind it. Further down, you'll see who's waiting on us and what's happening right now.",
        route: "/",
        spot: "Dashboard",
      },
      {
        title: "Hiring",
        say: "Next is **Hiring**, where recruitment happens. Its tabs along the top cover vacancies and their adverts, the candidates who've applied, the pipeline board showing where everyone is, and interviews.",
        route: "/candidates",
        spot: "Hiring",
        caps: RECRUIT,
      },
      {
        title: "Assessments",
        say: "Then there's **Assessments**. Under **Results**, you follow every test that's been sent, right up to confirming the result. **Templates** holds the approved test for each role, and the **Question bank** holds every question they're built from.",
        route: "/tests",
        spot: "Assessments",
        caps: ["assess"],
      },
      {
        title: "Employees",
        say: "Moving on to the team, **Employees** lists everyone who works for Puriflow, along with anyone starting soon. Open a person to see their details, their personnel file with all their documents, and a history of every change.",
        route: "/team",
        spot: "Employees",
        caps: ["team"],
      },
      {
        title: "Documents",
        say: "**Documents** is where the paperwork lives: employment contracts from draft to signed, letters made from templates, and warnings and other HR forms. Each one is filed in the employee's personnel file once it's finalised.",
        route: "/contracts",
        spot: "Documents",
        caps: ["team"],
      },
      {
        title: "Training",
        say: "Under **Training**, you'll find the Puriflow Academy, where staff learn at their own pace, and the knowledge checks that test what they know every two months.",
        route: "/knowledge",
        spot: "Training",
        caps: ["team"],
      },
      {
        title: "Leave and pay",
        say: "**Leave & pay** brings together everyone's leave balances, who's away now and who's off soon, along with each month's pay figures from the accountant.",
        route: "/leave",
        spot: "Leave & pay",
        caps: ["team"],
      },
      {
        title: "Settings",
        say: "Down at the bottom, **Settings** is where you change your password, your name and how the app looks, and where you can install the app on this device.",
        route: "/settings",
        spot: "Settings",
      },
      {
        title: "Protected details",
        say: "A word on privacy. Details like ID numbers, bank details and identity documents stay locked. Where you're allowed to see them, you unlock them with your own password for a short while, and every unlock is recorded.",
        spot: "Protected details",
      },
      {
        title: "The top bar",
        say: "Finally, the top bar. Search finds any candidate or employee, and the speech bubble opens team chat. Whenever you'd like more detail on a section, tap **Ask Elara** and choose **Tutorials**, or simply ask me.",
        spot: "Ask Elara",
      },
    ],
  },
  {
    id: "dashboard",
    title: "The dashboard",
    area: "Start here",
    blurb: "Today's work at a glance.",
    caps: [],
    route: "/",
    steps: [
      {
        title: "The numbers",
        say: "Each tile at the top counts something that needs attention, like new applicants, results to review or offers pending. Tap a tile and it opens the list behind that number.",
      },
      {
        title: "Candidates requiring action",
        say: "Below the tiles, **Candidates requiring action** lists the people waiting on us, whether it's a result to confirm, a scorecard to finish or an interview to book. Each row says what's next, so work from the top down.",
        spot: "Candidates requiring action",
      },
      {
        title: "Live now",
        say: "Further down, **Live now** shows tests being written at this very moment, with each candidate's progress and time left. Once they finish, the test moves to **Recently submitted**, ready for marking.",
        spot: "Recently submitted",
      },
    ],
  },
  {
    id: "vacancies",
    title: "Vacancies and adverts",
    area: "Recruitment",
    blurb: "Open a vacancy and post its advert.",
    caps: ["recruit"],
    route: "/vacancies",
    steps: [
      {
        title: "A new vacancy",
        say: "To start one, press **New vacancy**. Fill in the position, the duties, the requirements and the closing date, then save. The advert is built from these details, and the vacancy stays a draft until you're ready to advertise.",
        spot: "New vacancy",
      },
      {
        title: "The advert",
        say: "Each vacancy then gets an advert for LinkedIn, Gumtree and WhatsApp. Read through each version, and press **Approve advert** when you're happy. If you change it afterwards, it needs approving again.",
        spot: "Advert",
      },
      {
        title: "Opening it",
        say: "When everything's ready, press **Open vacancy** and paste its **apply link** into each advert. From then on, applications land in Candidates, already linked to this vacancy.",
        spot: "Apply link",
      },
    ],
  },
  {
    id: "candidates",
    title: "Candidates",
    area: "Recruitment",
    blurb: "Everyone who applied, and their next step.",
    caps: RECRUIT,
    route: "/candidates",
    steps: [
      {
        title: "The list",
        say: "Here you can search by name, phone or email, or use the filters to see who needs action now. People who apply on the careers page appear on their own; for anyone else, press **Add candidate**.",
        spot: "Add candidate",
      },
      {
        title: "A candidate's page",
        say: "Open a candidate to see their CV, their history, and their assessments, interviews and references. The CV check compares their CV with the vacancy and suggests what to ask about. It's also where you send an assessment, book an interview and make the offer.",
      },
      {
        title: "Hiring",
        say: "Once they accept the offer, press **Hire: create employee file**. That creates their employee file and a draft contract in one go. Remember, scores and AI notes are only advice; a person makes every decision.",
      },
    ],
  },
  {
    id: "pipeline",
    title: "The recruitment pipeline",
    area: "Recruitment",
    blurb: "Every candidate on one board.",
    caps: RECRUIT,
    route: "/pipeline",
    steps: [
      {
        title: "The board",
        say: "The pipeline puts every candidate on one board, with a column for each phase, from **Applied** through to **Hired**. Drag a card to move it, or tap **Move** to choose the exact stage, and add a short note saying why.",
      },
      {
        title: "Automatic moves",
        say: "Some moves happen on their own, for example when a candidate submits their test. Declining someone, though, is always a person's decision, and you'll be asked for a reason so the record is clear.",
      },
    ],
  },
  {
    id: "assessments",
    title: "Assessments",
    area: "Assessments",
    blurb: "Send, follow, mark and confirm.",
    caps: ["assess"],
    route: "/tests",
    steps: [
      {
        title: "Sending",
        say: "To test a candidate, press **Send an assessment**, choose whether they'll write it remotely or here on site, and send the code by WhatsApp. Each code works only once, and it expires.",
        spot: "Send an assessment",
      },
      {
        title: "Live tests",
        say: "While they're writing, you can follow along live and see how far they are. If they lose power or signal, you can give them extra time, and anything unusual is flagged for you to weigh up.",
      },
      {
        title: "Marking",
        say: "When a test comes in, open it and mark the written answers. Where AI marking is switched on, its suggested marks are already there for you to check. Then press **Confirm result**, because the candidate only moves on once it's confirmed.",
      },
      {
        title: "Templates",
        say: "Finally, a template is an approved set of questions for a role, so every candidate for that role gets the same test. Press **New template** to build one from the question bank or with AI, then approve it before it's sent.",
        route: "/assessments/templates",
        spot: "New template",
      },
    ],
  },
  {
    id: "question-bank",
    title: "The question bank",
    area: "Assessments",
    blurb: "Every assessment question, by role.",
    caps: ["assess"],
    route: "/questions",
    steps: [
      {
        title: "Finding questions",
        say: "The question bank holds every assessment question. Filter by role, competency or difficulty, or search for a word. Questions in the employee bank are the ones used for staff knowledge checks.",
      },
      {
        title: "Writing one",
        say: "To add one, press **New question** and keep it to one clear point. For multiple choice, mark the right answer. If you edit a question that's already been used, a new version is saved, so past results stay accurate.",
        spot: "New question",
      },
    ],
  },
  {
    id: "interviews",
    title: "Interviews",
    area: "Recruitment",
    blurb: "Book, run and score.",
    caps: ["interview"],
    route: "/interviews",
    steps: [
      {
        title: "Booking",
        say: "To book an interview, open the candidate and press **Schedule interview**, then choose the question pack, the time and who's interviewing. Booked interviews then show here under **Upcoming**.",
        spot: "Upcoming",
      },
      {
        title: "Running it",
        say: "On the day, open the interview and score each answer from one to five as you go, adding notes where they help. When you're done, press **Finish interview**, and the scorecard is totalled for you.",
      },
    ],
  },
  {
    id: "employees",
    title: "Employees",
    area: "Team",
    blurb: "Everyone who works, or has worked, for Puriflow.",
    caps: ["team"],
    route: "/team",
    steps: [
      {
        title: "The list",
        say: "Everyone you hire appears here on their own, and people about to join show under **Starting soon**. For anyone else, press **Add employee**.",
        spot: "Add employee",
      },
      {
        title: "Their file",
        say: "Open someone to see their **Details**, with their job and contact information; their **Personnel file**, with every document; and their **History**, which records every change. You can also add notes, warnings and commendations to their record.",
      },
    ],
  },
  {
    id: "contracts",
    title: "Contracts",
    area: "Team",
    blurb: "From draft to signed.",
    caps: ["team"],
    route: "/contracts",
    steps: [
      {
        title: "Making one",
        say: "Press **New contract**, or finish the draft that was made when they were hired. Before it goes out, check the job title, the start date, the hours and the pay, because that's what the employee signs.",
        spot: "New contract",
      },
      {
        title: "Signing",
        say: "Once it's with the employee, mark it as sent. When it comes back, upload the signed copy and mark it as signed. Any change after sending makes a new version, and the old one is kept under **Versions**.",
        spot: "Versions",
      },
    ],
  },
  {
    id: "duties",
    title: "Duties and responsibilities",
    area: "Team",
    blurb: "An employee's duties, from their role.",
    caps: ["team"],
    route: "/hr-documents",
    steps: [
      {
        title: "Starting one",
        say: "To set out someone's duties, press **New document**, choose **Duties and Responsibilities**, and pick the employee. Their duties are filled in from their role's template, so you only change what's different.",
        spot: "New document",
      },
      {
        title: "Finalising",
        say: "Adjust the duties to fit this person's job, and save. Once the signatory finalises it, it's filed in their personnel file, and their performance reviews are then measured against it.",
      },
    ],
  },
  {
    id: "performance",
    title: "Performance reviews",
    area: "Team",
    blurb: "Rate against the duties.",
    caps: ["team"],
    route: "/hr-documents",
    steps: [
      {
        title: "A review",
        say: "For a review, press **New document**, choose **Performance Review**, and pick the employee and the period. Then rate each of their responsibilities, and note any actions that are needed.",
        spot: "New document",
      },
      {
        title: "Finalising",
        say: "Only the named reviewer can finalise the review. Once it's finalised, it's filed for you, and the next review is set for two months' time.",
      },
    ],
  },
  {
    id: "disciplinary",
    title: "Disciplinary documents",
    area: "Team",
    blurb: "Warnings, hearings, outcomes and terminations.",
    caps: ["team"],
    route: "/hr-documents",
    steps: [
      {
        title: "The forms",
        say: "Under **New document**, you'll find every disciplinary form, from verbal and written warnings to hearings, grievances and termination. While you write, any earlier warnings on the same file are shown, so nothing is missed.",
        spot: "New document",
      },
      {
        title: "Finalising",
        say: "Once the signatory finalises it, the form is filed in the employee's personnel file. A termination also updates their end date and status, so the Employees list stays accurate.",
      },
    ],
  },
  {
    id: "employee-files",
    title: "Employee files",
    area: "Team",
    blurb: "Every document on file.",
    caps: ["team"],
    route: "/team",
    steps: [
      {
        title: "The personnel file",
        say: "Open an employee and go to their **Personnel file**. Upload each document into the right category, and it's kept with everything else about them. Sensitive documents stay locked until you unlock them.",
      },
      {
        title: "Forms from the file",
        say: "To start a form for this employee, press **New HR document** right from their file, and their details are filled in for you.",
      },
    ],
  },
  {
    id: "knowledge-academy",
    title: "Knowledge checks and the Academy",
    area: "Team",
    blurb: "Staff checks and learning.",
    caps: ["team", "academy"],
    route: "/knowledge",
    steps: [
      {
        title: "Knowledge checks",
        say: "Every two months, staff write a short knowledge check. Press **New knowledge check**, then print the paper along with its memo. Once it's been written and marked, press **Record the marks** so the results are kept.",
        spot: "New knowledge check",
      },
      {
        title: "The Academy",
        say: "On the Academy page, invite an employee to give them their Academy number. Once they've signed up, you can follow their lessons and progress right here.",
        route: "/academy",
      },
    ],
  },
  {
    id: "letters-leave-pay",
    title: "Letters, leave and pay",
    area: "Team",
    blurb: "Letters, leave balances and the month's pay.",
    caps: ["team"],
    route: "/letters",
    steps: [
      {
        title: "Letters",
        say: "For a letter, choose a template and an employee, and their details fill in for you. Check them carefully, then download the Word document to print or send.",
      },
      {
        title: "Leave",
        say: "Leave is recorded from each employee's file, and this screen brings it together: everyone's annual, sick and family leave balances, who's away now, and who's off soon.",
        route: "/leave",
      },
      {
        title: "Pay",
        say: "Each month, enter the figures from the accountant here. UIF is checked for you, and once the month is complete, **Export CSV** downloads it as one file.",
        route: "/pay",
      },
    ],
  },
  {
    id: "settings",
    title: "Settings",
    area: "Settings & Elara",
    blurb: "Your account, logins and the company's setup.",
    caps: [],
    route: "/settings",
    steps: [
      {
        title: "My account",
        say: "Under **My account**, you can change your password, your name and how the app looks, and install the app on this device so it opens like any other.",
        spot: "My account",
      },
      {
        title: "Your password",
        say: "If you ever forget your password, you'll be given a one-time password. Sign in with it, and you'll then be asked to choose a new one of your own.",
      },
    ],
  },
  {
    id: "elara",
    title: "Asking Elara",
    area: "Settings & Elara",
    blurb: "Typing, talking and listening.",
    caps: [],
    route: "/",
    steps: [
      {
        title: "Asking",
        say: "Open my panel with **Ask Elara** and ask in your own words, about a candidate, a vacancy or an employee. I only see what you're allowed to see, and I'll show you where my answer came from.",
      },
      {
        title: "Talking",
        say: "To ask out loud, press the microphone and just speak. When you pause, I count down from three and send it, and I'll answer you out loud as well.",
      },
      {
        title: "My limits",
        say: "I can look things up, explain and draft for you. I won't change anything myself, though, and decisions about hiring and discipline are always made by people.",
      },
    ],
  },
];

/** Short lines Elara says in passing (§35), the invitation to ask after a tutorial step (§34), and her instant
 *  replies to small talk (shared/elara-smalltalk.ts), recorded so even a spoken "hi" is answered at once. */
export const ELARA_PROMPTS: { id: string; say: string; when: string }[] = [
  { id: "ask", say: "Have a question? Ask right away — I'm listening.", when: "after a tutorial explanation" },
  {
    id: "done",
    say: "You've made it to the end, and you're ready to go. To hear anything again, tap **Start again**, or tap a step on the bar. And if you have a question, just ask me.",
    when: "at the end of a tutorial",
  },
  { id: "listening", say: "I'm listening.", when: "the microphone opens" },
  { id: "checking", say: "Let me check that for you.", when: "a spoken question is sent" },
  { id: "moment", say: "One moment.", when: "an answer takes a while" },
  { id: "found", say: "Here's what I found.", when: "before reading an answer aloud" },
  { id: "explain", say: "Let me explain that.", when: "before a tutorial step" },
  { id: "again", say: "Would you like me to go over that again?", when: "at the end of a tutorial" },
  { id: "notfound", say: "I couldn't find that yet.", when: "nothing was heard, or nothing was found" },
  ...(Object.entries(SMALL_TALK_LINES) as [SmallTalkKind, string[]][]).flatMap(([kind, lines]) =>
    lines.map((say, i) => ({ id: smallTalkLineId(kind, i), say, when: SMALL_TALK_WHEN[kind] + (i ? " (second wording)" : "") })),
  ),
];

/** A line's key is also its recording's file name (`tut-vacancies-2.mp3`, `prompt-listening.mp3`). */
export const tutorialClipKey = (tutorialId: string, step: number) => `tut-${tutorialId}-${step + 1}`;
export const promptClipKey = (id: string) => `prompt-${id}`;

/** Every line Elara says in tutorials and prompts, in order, keyed for recording. */
export function allElaraLines(): { key: string; text: string; label: string }[] {
  const out: { key: string; text: string; label: string }[] = [];
  for (const t of TUTORIALS) t.steps.forEach((s, i) => out.push({ key: tutorialClipKey(t.id, i), text: s.say, label: `${t.title} · ${i + 1}. ${s.title}` }));
  for (const p of ELARA_PROMPTS) out.push({ key: promptClipKey(p.id), text: p.say, label: `Short line · ${p.when}` });
  return out;
}

export const tutorialById = (id: string) => TUTORIALS.find((t) => t.id === id) ?? null;

/** Whether a person with these permissions sees a tutorial. */
export const tutorialFor = (t: Tutorial, can: (cap: string) => boolean) => !t.caps.length || t.caps.some((c) => can(c));

/** The steps this person goes through, by their number in the tutorial (a step for a screen they can't open is skipped). */
export const stepsFor = (t: Tutorial, can: (cap: string) => boolean) =>
  t.steps.flatMap((s, i) => (!s.caps?.length || s.caps.some((c) => can(c)) ? [i] : []));

/** The words as spoken: the bold markers dropped. */
export const spokenStep = (say: string) => say.replace(/\*\*/g, "");

let versions: Map<string, string> | null = null;
/**
 * Where a line's audio is played from. The address carries a fingerprint of the line's words, so when the words
 * change the browser asks for the new audio instead of playing the copy it kept of the old words.
 */
export function clipPath(key: string): string {
  versions ??= new Map(
    allElaraLines().map((l) => {
      let h = 2166136261;
      for (const ch of spokenStep(l.text)) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619);
      return [l.key, (h >>> 0).toString(36)];
    }),
  );
  const v = versions.get(key);
  return `/api/elara/clips/${encodeURIComponent(key)}${v ? `?v=${v}` : ""}`;
}
