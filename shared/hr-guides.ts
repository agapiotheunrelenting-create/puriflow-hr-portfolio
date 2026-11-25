// Puriflow HR's written guides (the owner's spec of 17 Oct 2026, §9–10): the same areas as Elara's spoken tutorials
// (shared/elara-tutorials.ts), for people who would rather read, and in more detail than she says them. One guide per
// tutorial, with the same id, so the player's "Read instead" and the list's "Read" open the matching guide.
//
// Writing a guide:
//  · Describe only what the app really has. A button, tab or field named in **bold** must be its exact label on the
//    screen; the guides test checks every bold name against the web app's source, so a renamed button is caught.
//  · One heading level (a section); short paragraphs; numbered steps for anything done in order; a "buttons" block
//    for what the main buttons do. No decoration: these pages are for reading (the Driver App's tutorial headings
//    were too big and too many, the owner, 17 Oct 2026).
//  · `caps` on a guide or a section works like a tutorial's: people without any of those permissions don't see it.

export type GuideBlock =
  | { t: "p"; text: string }
  | { t: "steps"; items: string[] }
  | { t: "list"; items: string[] }
  | { t: "buttons"; items: [string, string][] }
  | { t: "note"; kind: "tip" | "careful"; text: string };

export type GuideSection = { heading: string; caps?: string[]; blocks: GuideBlock[] };

export type Guide = {
  /** The tutorial's id. */
  id: string;
  title: string;
  area: "Start here" | "Recruitment" | "Assessments" | "Team" | "Settings & Elara";
  /** Any one of these permissions opens it; empty = everyone. */
  caps: string[];
  /** The screen it describes. */
  route: string;
  sections: GuideSection[];
};

const p = (text: string): GuideBlock => ({ t: "p", text });
const steps = (...items: string[]): GuideBlock => ({ t: "steps", items });
const list = (...items: string[]): GuideBlock => ({ t: "list", items });
const buttons = (...items: [string, string][]): GuideBlock => ({ t: "buttons", items });
const tip = (text: string): GuideBlock => ({ t: "note", kind: "tip", text });
const careful = (text: string): GuideBlock => ({ t: "note", kind: "careful", text });

const RECRUIT = ["recruit", "assess", "interview"];

export const GUIDES: Guide[] = [
  // ---------------------------------------------------------------------------------------------------- Start here
  {
    id: "welcome",
    title: "Finding your way around",
    area: "Start here",
    caps: [],
    route: "/",
    sections: [
      {
        heading: "The menu",
        blocks: [
          p("The menu on the left is grouped by the work you do. You only see the parts your login is allowed to open."),
          buttons(
            ["Dashboard", "Your view of the day: what needs attention, who is waiting on us, and what's happening now."],
            ["Hiring", "Recruitment: **Vacancies & adverts**, **Candidates**, the **Pipeline** board and **Interviews**."],
            ["Assessments", "Tests for candidates: **Results**, **Templates** and the **Question bank**."],
            ["Employees", "Everyone who works for Puriflow, starting soon or has left, each with a full personnel file."],
            ["Documents", "**Contracts**, **Letters**, and **Warnings & forms** such as performance reviews and warnings."],
            ["Training", "The Puriflow **Academy** and the **Knowledge checks** employees write every two months."],
            ["Leave & pay", "**Leave** balances and bookings, and each month's **Pay** figures from the accountant."],
            ["AI features", "Whether the AI is on, what it costs, and Elara's voice. For managers who look after the setup."],
            ["Settings", "Your password, name and look, and the company's setup for those allowed to change it."],
          ),
          tip("On a tablet the menu shrinks to icons; on a phone it opens from the menu button at the top left."),
        ],
      },
      {
        heading: "Along the top",
        blocks: [
          buttons(
            ["Search", "Type part of a name, cell number or email to find any candidate or employee you're allowed to see."],
            ["Reload", "Loads the newest version of the app and the latest figures without signing you out."],
            ["Ask Elara", "Opens Elara, the HR assistant: ask a question, or open her tutorials and these written guides."],
            ["Team chat", "Messages with your colleagues in Everyone, Hiring and Management, and your own private notes."],
          ),
        ],
      },
      {
        heading: "Protected details",
        blocks: [
          p(
            "ID numbers, tax numbers, bank details, home addresses and identity documents are protected. They show as dots until you unlock them, and only some logins may unlock them at all.",
          ),
          steps(
            "Press **Unlock** in the box at the bottom of the menu (or the **Unlock** next to a hidden detail).",
            "Type your own password.",
            "The details show for a short time, then lock again by themselves. Every unlock is recorded.",
          ),
          tip("You can type a new ID number into a form without unlocking. Unlocking is only needed to see one that's already saved."),
        ],
      },
      {
        heading: "Where to start",
        blocks: [
          list(
            "Hiring someone: open the vacancy under **Vacancies & adverts**, share its link, then follow each candidate's **Next** step on their page.",
            "Testing a candidate: **Send an assessment**, then check and confirm the result under **Results**.",
            "Interviewing: book it from the candidate's page and run it with its scorecard under **Interviews**.",
            "A new employee: **Add employee**, then their contract under **Contracts** and their documents in the **Personnel file**.",
            "Staff learning: invite them to the **Academy**, and set their **Knowledge checks** every two months.",
          ),
          tip("Each area has a written guide like this one and a spoken tutorial: open **Ask Elara**, then the graduation cap."),
        ],
      },
      {
        heading: "Signing in and out",
        blocks: [
          p(
            "Like Puriflow Ops, the app signs you in for this tab only. Refreshing the page, opening a new tab or reopening the browser asks you to sign in again, and after a stretch without a click or a key the page signs itself out.",
          ),
        ],
      },
    ],
  },

  {
    id: "dashboard",
    title: "The dashboard",
    area: "Start here",
    caps: [],
    route: "/",
    sections: [
      {
        heading: "The tiles",
        blocks: [
          p("Each tile counts something that may need action. Tap a tile to open the list behind it."),
          list(
            "**Headcount**: the people working for Puriflow now.",
            "**Started this month** and **Starting in the next 30 days**: new people, so their contracts and first days are ready.",
            "**Probation ending (30 days)**: a review is due before each probation ends.",
            "**Knowledge checks due (2 weeks)**: employees whose next knowledge check is close.",
            "**Contracts waiting for signature**: contracts sent but not yet signed.",
            "**On leave today** and the month's pay status.",
          ),
        ],
      },
      {
        heading: "Candidates requiring action",
        caps: RECRUIT,
        blocks: [
          p(
            "Each candidate who is waiting on us, with their stage, how long they've been in it, and the next action. A stage held up for longer than usual is marked, so nothing sits forgotten.",
          ),
          steps("Open a candidate from the list.", "Do the action under **Next** on their page.", "Use **See all** for the full list on the Candidates screen."),
        ],
      },
      {
        heading: "Recently submitted, interviews and team",
        blocks: [
          list(
            "**Recently submitted**: assessments finished in the last few days, with the score and what still needs confirming. **All assessments** opens Results.",
            "**Upcoming interviews**: who, when and where.",
            "The team list: who is new, on probation or away.",
          ),
          tip("**Add candidate** and **Send an assessment** at the top of the dashboard start the two most common jobs straight away."),
        ],
      },
    ],
  },

  // ---------------------------------------------------------------------------------------------------- Recruitment
  {
    id: "vacancies",
    title: "Vacancies and adverts",
    area: "Recruitment",
    caps: ["recruit"],
    route: "/vacancies",
    sections: [
      {
        heading: "The list",
        blocks: [
          p(
            "**Vacancies & adverts** lists every vacancy with its status, whether the advert is written, the closing date, how many people applied and where they came from. The pills switch between **Open and drafts**, **Closed** and **All**.",
          ),
        ],
      },
      {
        heading: "Opening a vacancy",
        blocks: [
          steps(
            "Press **New vacancy**.",
            "Fill in the **Job title** and choose the **Linked role**. The role decides which assessment questions and interview scorecard are used, so choose the closest one.",
            "Add the location, type, closing date and, if you want it shown, the salary.",
            "Under **Main duties** and **Requirements**, write one item per line. These feed the advert and the AI's CV check.",
            "If you set **Minimum experience (years)**, applicants who say they have less are flagged for you (never rejected automatically).",
            "Add up to five questions applicants must answer, if you want them.",
            "Press **Save**.",
          ),
        ],
      },
      {
        heading: "The advert",
        blocks: [
          buttons(
            ["Write with AI", "Drafts the advert in Puriflow's house style from the vacancy's details. Read it and edit it before you share it."],
            ["Build from the details (no AI)", "Puts the advert together from what you typed, without the AI."],
          ),
          careful("Check every advert before it goes out: the AI writes from your details, and it can't know anything you didn't type."),
        ],
      },
      {
        heading: "Sharing it and closing it",
        blocks: [
          buttons(
            ["Copy link", "Copies the apply link for WhatsApp, Facebook or a job site. Applicants who use it arrive as candidates for this vacancy."],
            ["Open the apply page", "Shows the page applicants see."],
            ["View applicants", "Opens Candidates filtered to this vacancy."],
            ["Close vacancy", "Stops new applications. Candidates already in the process carry on."],
          ),
        ],
      },
    ],
  },

  {
    id: "candidates",
    title: "Candidates",
    area: "Recruitment",
    caps: RECRUIT,
    route: "/candidates",
    sections: [
      {
        heading: "The list",
        blocks: [
          p(
            "Every candidate, with their position, stage, CV check, assessment and next action. It opens on **All but rejected**: rejected and withdrawn candidates are left out until you choose them in the filter.",
          ),
          list(
            "Search by name, cell number or email.",
            "The filter narrows the list to **Needs action now**, a stage, or a phase such as all interviews.",
            "Tick **Archived** to see archived candidates.",
            "**Pipeline board** shows the same people as columns, one per stage.",
          ),
        ],
      },
      {
        heading: "Adding a candidate",
        blocks: [
          steps(
            "Press **Add candidate**.",
            "Type the first and last name, a cell number or an email (at least one, so you can reach them), and their address if you have it.",
            "Choose the vacancy if there is one; the position fills in from it. Otherwise choose the **Position (role)** yourself.",
            "Choose **Start at stage** (usually New application) and where they came from. Press **Next**.",
            "On the second step, type their ID number, years of experience, current employer and highest qualification, and any notes, then press **Next**. **Add later** skips this; fill it in later with **Edit**.",
            "On the third step, attach their documents: CV, driver's licence, certificates, degree or diploma, sponsorship letter, and **Other** for transcripts and recommendation letters. Untick **Read the CV with AI** if you don't want it read yet.",
            "Press **Add candidate**. Documents can also be added later on the candidate's page.",
          ),
          tip("Candidates who apply through a vacancy's link, and anyone you send an assessment to, are added for you."),
        ],
      },
      {
        heading: "Their ID number and ID document",
        blocks: [
          p(
            "The ID number is typed on the second step of **Add candidate**, or later with **Edit** on the candidate's page. You don't need to unlock anything to type it; to see one that's saved, unlock protected details.",
          ),
          steps(
            "On the candidate's page, find **Documents** and press **Upload**.",
            "Choose the kind of document first (for an ID, **ID / passport**), then choose the file.",
            "The file is encrypted when it's saved. ID copies and other personal documents are protected: they open only for logins that may unlock them.",
          ),
          careful("Only keep the documents you need. A candidate who isn't hired is erased under POPIA after the retention period, unless kept on file with their consent."),
        ],
      },
      {
        heading: "A candidate's page",
        blocks: [
          p(
            "The top shows **Now** (their stage and how long they've been in it), **Next** (the one thing to do) and **History**. The large button at the top always does that next step.",
          ),
          buttons(
            ["Edit", "Change their name, contact details, ID number and background."],
            ["Change stage", "Moves them to any stage, with a note. Most moves also happen by themselves, for example when an assessment is sent or confirmed."],
            ["Send an assessment", "Creates their access code and sends it (see the Assessments guide)."],
            ["Schedule interview", "Books an interview and its scorecard (see the Interviews guide). It shows once they're shortlisted."],
            ["Ask the team", "Under **More actions**: posts the candidate into Team chat to get colleagues' views."],
            ["Log a call or meeting", "Records a phone call or meeting on their timeline."],
            ["Send a message", "Sends an approved message by WhatsApp or email, and records that it went."],
            ["Add note", "A note for the hiring team, kept on their record."],
            ["Keep in talent pool", "Keeps a good candidate on file for a later vacancy, with their consent."],
            ["Archive candidate", "Takes them out of the everyday lists without deleting anything."],
            ["Delete candidate", "Erases them completely (test entries, or a POPIA request). This can't be undone."],
          ),
        ],
      },
      {
        heading: "The AI's CV check",
        blocks: [
          p(
            "When a CV is uploaded, the AI reads it in the background and checks each need of the role against the duties under each job: **Proven**, **Transferable**, **Gaps** (the CV shows they lack it) and **Not on the CV** (not mentioned, so ask, don't assume). Then it suggests questions and scenarios for the interview. It's an aid for your judgement, never a decision.",
          ),
          tip("**Write summary** asks the AI for a short summary of everything on the candidate's record."),
        ],
      },
    ],
  },

  {
    id: "pipeline",
    title: "The recruitment pipeline",
    area: "Recruitment",
    caps: RECRUIT,
    route: "/pipeline",
    sections: [
      {
        heading: "The board",
        blocks: [
          p(
            "One column per phase: **Applied**, **Shortlisted**, **Assessment**, **Interview**, **Checks & decision**, **Offer**, **Hired** and **Closed**, each with how many candidates are in it. Choose a vacancy at the top to see only its candidates.",
          ),
          steps("Find the candidate's card.", "Press **Move** and choose the new stage.", "Add a note if the move needs explaining, then confirm."),
          p("**List view** shows the same candidates as a list."),
        ],
      },
      {
        heading: "Moves the app makes for you",
        blocks: [
          list(
            "Sending an assessment moves the candidate to Assessment sent, once the code has actually gone.",
            "Starting and submitting the test moves them on; confirming the result moves them to passed or unsuccessful.",
            "Booking and completing an interview moves them through the interview stages.",
          ),
          tip("A card that has sat in its stage longer than usual is marked as held up."),
        ],
      },
    ],
  },

  {
    id: "interviews",
    title: "Interviews",
    area: "Recruitment",
    caps: ["interview"],
    route: "/interviews",
    sections: [
      {
        heading: "The list",
        blocks: [
          p(
            "**Upcoming**, **In progress** and **Completed and cancelled** interviews, each with the candidate, when, where and who's interviewing. **Message** sends the candidate the details again; **Reschedule** moves it.",
          ),
        ],
      },
      {
        heading: "Booking one",
        blocks: [
          steps(
            "On the candidate's page, press **Schedule interview**.",
            "Choose the **Kind of interview** (first, second, panel or other). After a completed interview it suggests a second interview.",
            "Choose the **Date**, **Time** and **Duration**, and whether it's **In person or online** (with the address or the meeting link).",
            "Add the **Interviewers** and check the **Scorecard**: the role's pack is chosen for you, and the second-interview pack for a second interview.",
            "Save. The app won't double-book the candidate, and it offers the message telling them the time.",
          ),
        ],
      },
      {
        heading: "Running it",
        blocks: [
          steps(
            "Press **Start scorecard** (or **Start an interview now** on the candidate's page for one that wasn't booked).",
            "Work through the parts along the top. For each question, read only the boxed text aloud.",
            "Tick what the answer covered: **U** when they raised it unprompted (full marks), **P** when it only came after a probe (half).",
            "Choose the score from 1 to 5 and add notes. A knock-out ticked means decline, whatever the total.",
            "**Next part** moves on; **Summary** shows the total and the decision rule.",
            "Press **Finish interview** when you're done. The candidate moves to Interview completed.",
          ),
          tip("**Guide** inside the scorecard explains the scoring. Short on time? Ask only the ★ questions."),
          p(
            "**Questions to ask** (bottom right of the scorecard, and on the candidate's page) is your own list for this candidate: add the test review's and the CV check's suggested questions, or paste your own, one per line. Tick each one as you ask it and note what they said. These notes never change the score.",
          ),
          p("With AI on, **Suggest follow-ups** under a question gives two or three neutral follow-ups from what you've ticked and noted so far. **Add** puts one on the list."),
        ],
      },
      {
        heading: "Interview scorecards",
        caps: ["assess.bank"],
        blocks: [
          p(
            "Under **Interview scorecards** each role has its first-interview pack and a harder second-interview pack. Open one to read it, edit its questions, add questions or draft some with the AI. Saving keeps a new version; the standard pack can always be restored.",
          ),
        ],
      },
    ],
  },

  // ---------------------------------------------------------------------------------------------------- Assessments
  {
    id: "assessments",
    title: "Assessments",
    area: "Assessments",
    caps: ["assess"],
    route: "/tests",
    sections: [
      {
        heading: "Sending an assessment",
        blocks: [
          steps(
            "Press **Send an assessment** (on Results, the dashboard or the candidate's page).",
            "Choose the candidate: an **Existing candidate** (search by name, phone or email), or a **New candidate** with their name and cell number.",
            "Choose where the **Questions** come from: **Random from the role's bank**, or an **Approved template**.",
            "Choose where they'll take it: **At our office** (supervised, the code works for 12 hours) or **Remotely (send link)** (unsupervised, usually 48 hours).",
            "Press **Create access code**.",
            "Send it from the next screen: **WhatsApp**, **Send email** (from the careers mailbox, when email is set up), **Copy message** or **Copy link**.",
          ),
          p("The candidate shows as Assessment sent only once the code has actually gone. Closing the window before sending asks whether to keep the code for later or cancel it."),
          careful("A second assessment for the same candidate is a retake: the app asks for the reason and cancels any unused code."),
        ],
      },
      {
        heading: "Results",
        blocks: [
          p(
            "Every assessment, with tabs for **Awaiting confirmation**, **AI failed**, **Confirmed**, **In progress**, **Unused codes**, **Expired or cancelled**, **All** and **Hidden**. Each row has quick actions: copy the link, cancel an unused code, or hide a row you no longer need to see.",
          ),
        ],
      },
      {
        heading: "While a test runs",
        blocks: [
          p(
            "Under **In progress**, a running test opens live (**Watch live**): the question on the candidate's screen, their answer as it saves, whether they're in the test or away, and every warning as it happens.",
          ),
          buttons(
            ["Give back minutes", "Adds time, for example after the candidate's device stopped working."],
            ["Allow another device", "The test is locked to the device it was started on. This lets it open once on another device within 30 minutes."],
            ["Close assessment now", "Hands the test in with the answers saved so far."],
          ),
          p("A notice you type appears on the candidate's screen with an OK button."),
          careful("A second window or another device is turned away with a blank screen. The first second window and the first other device are recorded; each one after that is a warning."),
        ],
      },
      {
        heading: "Marking and confirming",
        blocks: [
          p(
            "Multiple-choice and number questions are marked automatically. Written answers are marked by the AI as a suggestion, or by you. Nothing is final until a person confirms it.",
          ),
          careful(
            "Text that appears in an answer without being typed ends the test. Read the answer, then choose **Disqualify** or **Not cheating**. The result can't be confirmed before you decide.",
          ),
          p(
            "**Ask at the interview** starts with three questions the candidate got right; add any other with **Ask at interview** on the question. **Print for the interview** gives the candidate's sheet to work out on paper (as in the test, then the calculations with new numbers) and your copy with their test answer and the right one.",
          ),
          p("In calculations, a sum typed with its working counts (219*24=5256 is marked as 5256). Each question shows the time spent on it, and a long wait before typing only the answer is flagged for you to ask about."),
          steps(
            "Open the assessment from Results.",
            "Under **AI marks to check**, read each answer beside the strong answer and the look-fors. Press **Accept AI mark**, or change the mark.",
            "Mark anything under **To mark** yourself.",
            "Read the AI evaluation: strengths, weaknesses, concerns and suggested interview areas.",
            "Press **Confirm result** and choose **Passed** or **Unsuccessful**. The candidate moves on to match.",
          ),
          buttons(
            ["Authorise retake", "Issues a new code with a recorded reason, for example a test cut short by load-shedding."],
            ["Print", "A printable copy of the result."],
            ["Knock-outs", "Answers that fail a must-pass rule, listed together."],
          ),
        ],
      },
      {
        heading: "Templates",
        blocks: [
          p(
            "A template is a fixed test for a role. **New template** lets you **Build from the bank** (pick the questions yourself) or **Generate with AI**. A template starts as a draft: check every question, then approve it; only approved templates can be sent.",
          ),
        ],
      },
    ],
  },

  {
    id: "question-bank",
    title: "The question bank",
    area: "Assessments",
    caps: ["assess"],
    route: "/questions",
    sections: [
      {
        heading: "Finding questions",
        blocks: [
          p(
            "**Recruitment** holds the questions for candidates; **Employee knowledge** holds the ones for employees' knowledge checks. The cards at the top count each position's questions: its own, plus the general ones every position shares.",
          ),
          list(
            "Tap a position's card to see only its questions.",
            "Search the question text, or use **More filters** for the section and the question type.",
            "Each question shows its competency, section and level.",
            "Questions marked **Academy** come from published Academy lessons: they change only when the lesson does.",
          ),
        ],
      },
      {
        heading: "Writing one",
        blocks: [
          steps(
            "Press **New question**.",
            "Choose the position (or general), the section, the competency and the type: multiple choice, a number, a ranking or a written answer.",
            "Write the question and the right answer. For a written answer, add the strong answer and what a good answer should cover: the AI and the marker use these.",
            "Save. It's used in random papers and can be picked for templates.",
          ),
          tip("Keep the right option about as long as the others: a right answer that's always the longest gives itself away."),
        ],
      },
    ],
  },

  // ---------------------------------------------------------------------------------------------------- Team
  {
    id: "employees",
    title: "Employees",
    area: "Team",
    caps: ["team"],
    route: "/team",
    sections: [
      {
        heading: "The list",
        blocks: [
          p("Tabs for **Current**, **Starting soon**, **Former** and **All**, with each person's job, branch, start date and status."),
        ],
      },
      {
        heading: "Adding an employee",
        blocks: [
          steps(
            "Press **Add employee** (a hired candidate is added for you when you mark them hired).",
            "Type their name, cell number, job title, department, branch and start date. Press **Next**.",
            "Add the rest when you have it: ID or passport number, date of birth, home address, emergency contact, contract type and working hours.",
            "Save, or press **Add later** and complete their details from their page.",
          ),
        ],
      },
      {
        heading: "A person's page",
        blocks: [
          buttons(
            ["Details", "Personal, job and pay details. **Edit** changes them; protected details need unlocking to see."],
            ["Contracts", "Their contracts, drafts and signed versions."],
            ["Personnel file", "Every document: the contract, letters, reviews, warnings and copies of their documents."],
            ["Leave", "Their leave taken and booked, and their balances."],
            ["Notes & warnings", "HR notes and disciplinary records."],
            ["History", "Every change to their record, with who made it and when."],
          ),
          p(
            "At the top, **New contract** starts their contract, **Letter** makes a letter, **Record leave** books leave, and **Resignation / exit** records that they're leaving (it ends their contract on the last day).",
          ),
        ],
      },
    ],
  },

  {
    id: "contracts",
    title: "Contracts",
    area: "Team",
    caps: ["team"],
    route: "/contracts",
    sections: [
      {
        heading: "Making one",
        blocks: [
          steps(
            "Press **New contract** (on Contracts, or on the employee's page) and choose the employee and the contract.",
            "Most details fill in from the employee's record. Check each field; protected fields show **Unlock to fill this** until you unlock.",
            "Choose who **Signs for Puriflow**.",
            "Press **Save changes**, then **View** to read it here (it's marked as a draft until it's sent). **Open PDF** opens it in the browser.",
          ),
        ],
      },
      {
        heading: "Sending, signing and making it active",
        blocks: [
          steps(
            "Send the contract to the employee in the usual way.",
            "Press **Mark as sent**. The dashboard counts it as waiting for signature. (If it was signed on the spot, go straight to the next step.)",
            "When it comes back signed, press **Mark as signed** and upload the signed copy. It's kept in their personnel file.",
            "Press **Make active** from the date it comes into force. Any contract in force before it is marked superseded.",
          ),
          buttons(["Cancel contract", "Withdraws a contract that won't go ahead. It stays on record, marked cancelled."]),
          tip("A change to a signed contract makes a new version; the old one is kept under **Versions**."),
          p("**Before & after** shows what changed: between two versions, or since the draft was first saved. Pick any two points under Before and After; **Only what changed** folds away the rest."),
        ],
      },
    ],
  },

  {
    id: "duties",
    title: "Duties and responsibilities",
    area: "Team",
    caps: ["team"],
    route: "/hr-documents",
    sections: [
      {
        heading: "Starting and finalising one",
        blocks: [
          steps(
            "Under **Warnings & forms**, press **New document** and choose Duties & Responsibilities and the employee.",
            "Press **Use the current duties** to start from the role's standard duties, then adjust them.",
            "**Add an area** adds another area of responsibility.",
            "Press **Save draft** while you work and **Preview** to check it.",
            "Press **Finalise** when it's agreed. A finalised document is filed in their personnel file and can't be edited, only voided and redone.",
          ),
        ],
      },
    ],
  },

  {
    id: "performance",
    title: "Performance reviews",
    area: "Team",
    caps: ["team"],
    route: "/hr-documents",
    sections: [
      {
        heading: "A review",
        blocks: [
          steps(
            "Press **New document** and choose Performance Review and the employee.",
            "Set the **Review period from** and **Review period to** dates and choose the **Reviewer**: only the reviewer can finalise and sign it.",
            "Rate each responsibility assessed, then the **Overall performance rating**.",
            "Write the strengths, the areas requiring improvement and the required actions or training, and the employee's comments.",
            "**Save draft**, **Preview**, then **Finalise**.",
          ),
          tip("Set **Next review** so the next one isn't forgotten."),
        ],
      },
    ],
  },

  {
    id: "disciplinary",
    title: "Disciplinary documents",
    area: "Team",
    caps: ["team"],
    route: "/hr-documents",
    sections: [
      {
        heading: "The forms",
        blocks: [
          p(
            "**Warnings & forms** holds written warnings, final written warnings, disciplinary and grievance documents, alongside reviews and duties. Each starts as a draft and is filed in the personnel file when finalised.",
          ),
          steps(
            "Press **New document**, choose the form and the employee.",
            "Fill in what happened, the rule or standard concerned, and the employee's response.",
            "**Save draft**, **Preview**, then **Finalise**.",
          ),
          careful(
            "A warning must follow a fair process: the employee hears the complaint and has a chance to respond before it's finalised. A finalised document can only be voided, never edited.",
          ),
          buttons(
            ["Void", "Cancels a finalised document that was issued in error. It stays on record, marked void, with the reason."],
            ["Revise", "Corrects a finalised document: the next version starts as a draft with the same details, and the finalised one stays on record."],
            ["View", "Reads the finished document here. **Open PDF** opens it in the browser; the Word and PDF files download from there."],
            ["Before & after", "Shows every correction: the details that changed, and the wording with removed words struck through and new ones highlighted."],
          ),
        ],
      },
    ],
  },

  {
    id: "employee-files",
    title: "Employee files",
    area: "Team",
    caps: ["team"],
    route: "/team",
    sections: [
      {
        heading: "The personnel file",
        blocks: [
          p(
            "On an employee's page, **Personnel file** lists every document, grouped: contract and letters, reviews and duties, warnings, and copies of their documents (ID, qualifications, bank confirmation and so on). It shows what's missing from the usual set.",
          ),
          steps(
            "Press **Upload**, choose the kind of document, then the file.",
            "Personal documents (ID, bank, tax, address, medical) are protected: they open only for logins that may unlock them.",
          ),
          p("The eye on a document opens it here, Word files included. **Open PDF** opens it in the browser instead."),
        ],
      },
      {
        // the owner, 10 Nov 2026: boxes to choose and sign, and HR's own date and witness, before sending
        heading: "Sending documents to sign",
        caps: ["team.edit"],
        blocks: [
          p(
            "**Send for signing** sends one or more documents as Puriflow Forms links in one message: the contract, the Duties & Responsibilities, the Letter of Employment, or any PDF or Word file in the personnel file. It's on the employee's page, on a contract still to be signed, and on a file's ⋯ menu.",
          ),
          steps(
            "Tick the documents, then prepare them: each opens on its pages, with the signature and date the app already adds.",
            "**Add a box** puts a signature, initials (in one place or on every page), a date, text, a tick box, a choice or a witness where you tap. Drag a box to move it; its corner makes it bigger or smaller.",
            "Choose who fills each box: the employee, a witness with them, or you now. What you fill in (a date, a witness's name, your signature) becomes part of the document, so it can't be changed.",
            "Make the links, then send them by WhatsApp or email. The signed copies come back to the Inbox.",
          ),
          tip("Where you put the boxes is remembered for the next document of the same kind. Look them over before sending: a longer document can move its text."),
          p(
            "**Find boxes with AI** reads the document, scans too, and adds the places to sign, initial, date and fill in; check them, or **Undo**. **Sign all** puts your saved signature (Settings, Signatories), initials, name and today's date in every box of yours, and **Next** goes to the next one still empty.",
          ),
          p(
            "What you tick and every box you place are saved as you go, and **Save** saves it all at once and says when: close it, fix something, and come back to carry on (**Start again** clears it). The documents follow the employee file: a draft contract takes every change to the file as it's saved, and a letter not yet sent gets a corrected version. One already sent says what differs; **Correct it** makes the corrected version there and then, and your boxes move onto it.",
          ),
          p(
            "**Ask for documents** adds an upload link to the same message for an ID, a bank confirmation letter, a SARS tax number and the like. What they send lands in their personnel file, the AI reads it, and you add what it found to their details. **Reminders** tells you when something comes in.",
          ),
          p(
            "A form of your own, such as the accountants' payroll form, goes in **Settings**, under **Forms to send**, as a fillable PDF. It's offered in every Send for signing, ticked for new employees. Put one of your boxes on its office-use boxes to fill them in from the file (employer, start date, job title); the employee fills in the rest.",
          ),
        ],
      },
    ],
  },

  {
    id: "knowledge-academy",
    title: "Knowledge checks and the Academy",
    area: "Team",
    caps: ["team"],
    route: "/knowledge",
    sections: [
      {
        heading: "Knowledge checks",
        blocks: [
          p(
            "A knowledge check is a short test of what an employee should know for their role, every two months. It's separate from the recruitment assessments: it measures what they've learned since joining.",
          ),
          steps(
            "Press **New knowledge check** and choose the employee.",
            "Choose the number of questions. The paper draws first on the Academy lessons they've completed, then on approved employee-knowledge questions for their role, then on the rest of their Academy track.",
            "Look over the paper: you can reword a question for this paper, replace it, or take it out.",
            "After they've written it, open it and **Record the marks**. Set the **Next knowledge check** date.",
          ),
        ],
      },
      {
        heading: "Puriflow Academy",
        caps: ["academy"],
        blocks: [
          p(
            "Under **Academy**, every employee's Academy status: not invited, waiting to sign up, signed up, or needing attention, with their track and progress.",
          ),
          buttons(
            ["Invite", "Gives the employee their Academy number and a sign-up link."],
            ["Copy link", "Copies the Academy's address to share."],
            ["Reset PIN", "Gives a one-time code to choose a new PIN. It works for 24 hours and is shown once."],
            ["Open the Academy", "Opens the Academy itself."],
          ),
          p("Proving Ground tasks and rewards that wait for a manager's sign-off also appear under **Academy**."),
        ],
      },
    ],
  },

  {
    id: "letters-leave-pay",
    title: "Letters, leave and pay",
    area: "Team",
    caps: ["team"],
    route: "/letters",
    sections: [
      {
        heading: "Letters",
        blocks: [
          steps(
            "Choose who it's for: an **Employee**, a **Candidate**, or **Fill in by hand**.",
            "Choose the document, for example the Employment Verification Letter or a Letter of Appointment.",
            "Check the details it fills in; unlock to fill protected fields.",
            "Press **Download Word document**, check it, and sign it.",
          ),
          p("Under **Made before**, the eye opens a saved letter here. To fix one, press **Correct**, change what's wrong and press **Save the correction**: it's saved as the next version, the first one stays on file, and **Before & after** shows the difference."),
        ],
      },
      {
        heading: "Leave",
        blocks: [
          steps(
            "Press **Record leave**.",
            "Choose the employee, the type of leave and the dates. The working days are counted for you.",
            "Add a note if needed, and save. The balance updates.",
          ),
          p("**Balances** shows each person's annual, sick and family responsibility leave; **On leave now & coming up** shows who's away."),
        ],
      },
      {
        heading: "Pay",
        caps: ["pay"],
        blocks: [
          p(
            "Each month's pay figures from the accountant: gross, PAYE, UIF, other deductions, net and cost to company. The app checks that the figures add up.",
          ),
          buttons(
            ["Enter figures", "Opens an employee's figures for the month."],
            ["Fill this month", "Starts the month from each person's file: the salary (pro rata for a starter or leaver), UIF worked out, last month's PAYE and deductions, and a leaver's leave and notice pay. Check PAYE."],
            ["Export CSV", "Downloads the month for the accountant or a spreadsheet."],
          ),
        ],
      },
    ],
  },

  // ---------------------------------------------------------------------------------------------------- Settings & Elara
  {
    id: "settings",
    title: "Settings",
    area: "Settings & Elara",
    caps: [],
    route: "/settings",
    sections: [
      {
        heading: "My account",
        blocks: [
          buttons(
            ["Change password", "Your own password. A one-time password from a manager must be changed the first time you use it."],
            ["Change my name", "How your name shows to others."],
            ["Install Puriflow HR", "Installs the app on this device so it opens like any other app."],
          ),
          p("**Appearance** switches between **Light**, **Dark** and **Match device**."),
          p(
            "**Sign out after** is how long you stay signed in without a click or a key: 15 minutes, 30 minutes, 1 hour or 2 hours. Signed out for inactivity, you can change it on the sign-in page too, and signing in takes you back to the page you were on.",
          ),
          p("Directors and the Senior Manager also set **Longest for everyone**."),
        ],
      },
      {
        heading: "Passkey",
        caps: ["users.manage"],
        blocks: [
          buttons(["Add a passkey", "Your fingerprint, face or device PIN on this device, in place of the authorisation code. Adding it asks for the code once."]),
          p("After that, a password reset or a Senior Manager or Director change asks for the passkey at once. The code still works on a device without it."),
        ],
      },
      {
        heading: "The company's setup",
        caps: ["settings"],
        blocks: [
          buttons(
            ["Logins", "Who can sign in and what they can do; password resets need the authorisation code, or your passkey."],
            ["Roles & assessment setup", "The positions, their assessment settings and duties."],
            ["Company & pay rules", "Company details and leave and pay rules."],
            ["Signatories", "Who may sign contracts and letters for Puriflow."],
            ["Templates", "The Word templates of contracts and letters, and the printed wording of the forms (also under Documents, as Document templates)."],
            ["Email", "Whether candidate email is on, and **Send test email** to check it step by step."],
            ["Messages", "The wording of every message HR sends: to candidates, the assessment invitation and the Academy. Put details in with their buttons; **Put back the original** undoes a change. Elara's drafts use the same wording."],
            ["Activity log", "Who did what, and when."],
          ),
        ],
      },
      {
        heading: "Changing a template",
        caps: ["settings"],
        blocks: [
          steps(
            "Open **Document templates** and choose a contract, a letter or a form.",
            "Press **Edit**. A draft is made; the version in use stays as it is.",
            "Tap a paragraph to change its words (its layout and formatting stay), or **Upload Word file** for bigger changes. A form's labels and fixed wording are changed in their boxes, then **Save**.",
            "Press **Preview** to see it filled in for an employee, and **Before & after** to see exactly what changed.",
            "Press **Finalise**. Documents made from then on use it; documents made before keep their wording.",
          ),
          tip("**Discard draft** drops the draft and keeps the version in use."),
        ],
      },
      {
        heading: "Testing email",
        caps: ["settings"],
        blocks: [
          steps(
            "Open **Settings**, then **Email**.",
            "Type the address to send the test to (yours is filled in), or use **Mine** or **The careers mailbox**.",
            "Press **Send test email** once and wait for the result.",
            "Each step is listed with a tick or a cross: the settings, the sender, the recipient, the mail server, the connection, the encryption, the sign-in and whether the server accepted the email. A step that fails says what to change in Render.",
          ),
          tip("If the test says it was sent but nothing arrives in a few minutes, check the spam folder."),
        ],
      },
    ],
  },

  {
    id: "elara",
    title: "Asking Elara",
    area: "Settings & Elara",
    caps: [],
    route: "/",
    sections: [
      {
        heading: "Asking",
        blocks: [
          steps(
            "Press **Ask Elara** at the top of any screen.",
            "Type your question in your own words, about a candidate, a vacancy, an employee or how to do something.",
            "She answers from the records you're allowed to see, and shows where the answer came from.",
          ),
          tip("She knows which screen you're on: on a candidate's page, \"how are they doing?\" means that candidate."),
        ],
      },
      {
        heading: "Your chats",
        blocks: [
          p(
            "Every chat is kept, with a short title, until you delete it. The clock in her panel opens **Your chats**: press one to read it or carry on, rename it with the pencil, or delete it. **New chat** starts another; the one you were in stays in the list. Only you can see your chats.",
          ),
        ],
      },
      {
        heading: "Talking",
        blocks: [
          steps(
            "Press the microphone in her panel and speak.",
            "When you pause, she counts down from three and sends it.",
            "She answers out loud as well, when her voice is on.",
          ),
        ],
      },
      {
        heading: "Tutorials and guides",
        blocks: [
          p(
            "The graduation cap in her panel opens **Tutorials**. Press one to hear it (she opens each screen and explains it), or **Read** beside it for its written guide, like this one. **All guides** lists every guide, and **Read** in a tutorial that's playing switches to its guide.",
          ),
        ],
      },
      {
        heading: "Her limits",
        blocks: [
          p(
            "Elara can look things up, explain and draft. She never changes a record herself, and hiring and disciplinary decisions are always made by people.",
          ),
        ],
      },
    ],
  },
];

export const guideById = (id: string) => GUIDES.find((g) => g.id === id) ?? null;

/** Whether a person with these permissions may read a guide. */
export const guideFor = (g: Guide, can: (cap: string) => boolean) => !g.caps.length || g.caps.some((c) => can(c));

/** The sections this person sees (a section for a screen they can't open is left out). */
export const sectionsFor = (g: Guide, can: (cap: string) => boolean) => g.sections.filter((s) => !s.caps?.length || s.caps.some((c) => can(c)));

/** Every **bold** name in a guide: each must be a real label in the app (checked by the guides test). */
export function boldNames(g: Guide): string[] {
  const texts: string[] = [];
  for (const s of g.sections)
    for (const b of s.blocks) {
      if (b.t === "p" || b.t === "note") texts.push(b.text);
      else if (b.t === "steps" || b.t === "list") texts.push(...b.items);
      else texts.push(...b.items.map(([name, does]) => `**${name}** ${does}`));
    }
  return [...new Set(texts.flatMap((t) => [...t.matchAll(/\*\*([^*]+)\*\*/g)].map((m) => m[1]!)))];
}
