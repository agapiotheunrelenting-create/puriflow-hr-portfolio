// Step-by-step guides for doing things in Puriflow HR, for the how_to tool.
// Menu names match the sidebar. Keep each guide short: Elara reads the steps out as written. A name in **bold** is the
// button or menu's exact label (the guides test checks them), and `guide` is the written guide (/help) for the whole area.
import type { Cap } from "../auth.js";

export type Guide = {
  id: string;
  title: string;
  /** Who can do it: any one of these permissions. Empty = everyone. */
  who: Cap[];
  steps: string[];
  tips?: string[];
  /** The written guide's id (shared/hr-guides.ts), for "the full guide" link. */
  guide?: string;
};

export const GUIDES: Guide[] = [
  {
    id: "add_vacancy",
    guide: "vacancies",
    title: "Add a vacancy and approve its advert",
    who: ["recruit.manage"],
    steps: [
      "Open **Hiring**, then **Vacancies & adverts**, and press **New vacancy**.",
      "Fill in the title, position, location, closing date, duties and requirements, then save. It starts as a draft.",
      "Under the advert, press **Write with AI** (when AI is switched on) or **Build from the details (no AI)** to make the LinkedIn, Gumtree and WhatsApp versions.",
      "Read each version, edit anything that isn't right, then press **Approve advert**. Only an approved advert should be posted; changing it afterwards removes the approval.",
      "Set the status to **Open** so the vacancy shows on the careers page, then copy the apply link into each advert.",
    ],
    tips: ["Applications from the careers page land in Candidates as New application, linked to the vacancy."],
  },
  {
    id: "add_candidate",
    guide: "candidates",
    title: "Add a candidate by hand",
    who: ["recruit.manage", "assess"],
    steps: [
      "Open **Hiring**, then **Candidates**, and press **Add candidate**.",
      "Enter their name, cell number and email, choose the vacancy or position, and press **Next**.",
      "Add their background, or press **Add later**.",
      "Attach their CV and other documents, choose whether the AI reads the CV, and press **Add candidate**.",
    ],
  },
  {
    id: "move_stage",
    guide: "pipeline",
    title: "Move a candidate to another stage",
    who: ["recruit.manage"],
    steps: [
      "Open **Hiring**, then **Pipeline** (or the candidate's page).",
      "Drag the card to the new column, or use **Move** on the card and pick the exact stage. On a phone, use **Move**.",
      "Add a short note on why. Every move is kept in the candidate's history with the date and who did it.",
    ],
    tips: ["Some moves happen by themselves, such as Assessment completed when the candidate submits. Those only ever move forward; a person makes every decline or rejection."],
  },
  {
    id: "send_assessment",
    guide: "assessments",
    title: "Send an assessment",
    who: ["assess"],
    steps: [
      "Open the candidate's page (from **Candidates** or **Pipeline** under **Hiring**). They should be Shortlisted for a vacancy.",
      "Press **Send an assessment**, choose remote or on-site, check the position and press send.",
      "Copy the invitation, or press **WhatsApp**, and send it to the candidate. The code works once and expires, so send it promptly.",
      "The candidate moves to Assessment sent, then In progress and Completed as they go.",
    ],
    tips: ["You can watch a running test live from **Results**, **In progress**: send a notice or give back minutes there."],
  },
  {
    id: "confirm_results",
    guide: "assessments",
    title: "Review and confirm assessment results",
    who: ["assess"],
    steps: [
      "Open **Assessments**, then **Results**, and choose a submitted test marked as waiting for review.",
      "Mark any written answers. AI suggestions, when switched on, are shown next to each answer; accept or change each mark yourself.",
      "Read the score by competency, the integrity flags and the AI evaluation, if there is one.",
      "Confirm the outcome: Passed or Unsuccessful. Only a confirmed outcome moves the candidate on.",
    ],
    tips: ["The recommendation (Strong candidate, Recommended and so on) is a suggestion from the scores. The decision is HR's."],
  },
  {
    id: "watch_test_live",
    guide: "assessments",
    title: "Watch a test while it runs",
    who: ["assess"],
    steps: [
      "Open **Assessments**, **Results**, then **In progress**, and choose the test (or press **Watch live** on its result).",
      "You see the question on the candidate's screen, their answer as it saves, and whether they're in the test or away.",
      "Type a notice and send it, or use **Give back minutes** if they lost time.",
    ],
  },
  {
    id: "allow_another_device",
    guide: "assessments",
    title: "Let a test continue on another device",
    who: ["assess"],
    steps: [
      "A test is locked to the device it was started on. If that device stopped working, open the test under **Results**, **In progress**.",
      "Press **Allow another device**. The candidate can then open the test once on the new device within 30 minutes.",
      "Use **Give back minutes** for the time they lost.",
    ],
  },
  {
    id: "check_flagged_answer",
    guide: "assessments",
    title: "Check an answer flagged as not typed",
    who: ["assess"],
    steps: [
      "Open the assessment from **Results**. A red banner says which answer had text that wasn't typed; the test ended there.",
      "Press **See the answer** and read it.",
      "Choose **Disqualify** (confirmed as unsuccessful) or **Not cheating** (mark and confirm as usual, or authorise a retake).",
    ],
  },
  {
    id: "print_interview_questions",
    guide: "assessments",
    title: "Print test questions to ask at the interview",
    who: ["assess", "interview"],
    steps: [
      "Open the assessment from **Results**. **Ask at the interview** lists three questions the candidate got right.",
      "Add any other question with **Ask at interview** on that question, or remove one from the list.",
      "Press **Print for the interview**, then **Print**. The candidate works the questions out on paper, then the calculations again with new numbers; your copy has their test answer and the right one.",
    ],
  },
  {
    id: "authorise_retake",
    guide: "assessments",
    title: "Authorise an assessment retake",
    who: ["assess"],
    steps: [
      "Open the candidate's assessment under **Assessments**, **Results**.",
      "Press **Authorise retake** and give the reason (for example, load-shedding cut the test short).",
      "Send the new code to the candidate as you would a first test. Both attempts stay on record.",
    ],
  },
  {
    id: "schedule_interview",
    guide: "interviews",
    title: "Schedule and run an interview",
    who: ["interview"],
    steps: [
      "Open the candidate's page and press **Schedule interview**.",
      "Choose the interview pack for the position, then set the date, time, place and interviewers, and save. The candidate moves to Interview scheduled.",
      "On the day, open it from **Hiring**, **Interviews**, score each question 1 to 5 as you go and add notes.",
      "Press **Finish interview**. The scorecard total and the pack's suggested outcome are shown; the decision is HR's.",
    ],
  },
  {
    id: "record_references",
    guide: "candidates",
    title: "Record reference checks",
    who: ["recruit.manage"],
    steps: [
      "Open the candidate's page and go to **Reference checks**.",
      "Press **Add referee** and enter their name, company, relationship and contact details. Adding the first referee moves the candidate to Reference check.",
      "Call each referee, record their answers, the 1 to 5 rating and whether they would recommend the candidate, and mark the check completed (or unreachable).",
    ],
    tips: ["Two completed references, at least one from a recent manager, is a good minimum."],
  },
  {
    id: "offer_and_hire",
    guide: "candidates",
    title: "Make an offer and hire",
    who: ["recruit.manage", "team.edit"],
    steps: [
      "When HR has decided, open the candidate's page. Under **Decision and offer**, press **Select this candidate**, then **Prepare the offer**.",
      "Press **Prepare offer letter** to make the letter under **Documents**, **Letters**, send it, then press **Mark the offer as sent**.",
      "When they accept, press **Offer accepted** (or **Offer declined** if they say no).",
      "Press **Hire: create employee file**. This makes their employee file, copies their details, moves them to Hired and prepares a draft contract.",
      "Then finish the contract under **Documents**, **Contracts**.",
    ],
  },
  {
    id: "contract",
    guide: "contracts",
    title: "Create and activate an employment contract",
    who: ["team.edit"],
    steps: [
      "Open **Documents**, then **Contracts**, and press **New contract** (a draft is made for you when you hire a candidate).",
      "Choose the employee and the template, check every value (job title, start date, hours, pay), and save it as a draft.",
      "Press **View** to check it, send it for signing and press **Mark as sent**.",
      "When it comes back signed, press **Mark as signed** and upload the signed copy, then **Make active** from the date it comes into force.",
    ],
    tips: ["Editing a signed or active contract makes a new version; the old one is kept as superseded, with every change recorded. **Before & after** shows what changed."],
  },
  {
    id: "record_leave",
    guide: "letters-leave-pay",
    title: "Record leave",
    who: ["team.edit"],
    steps: [
      "Open the employee's file from **Employees**.",
      "Press **Record leave**, choose the type and dates, check the number of days and save.",
      "Balances update straight away. **Leave** (in **Leave & pay**) shows who is away now and coming up.",
    ],
  },
  {
    id: "letters",
    guide: "letters-leave-pay",
    title: "Make a letter (appointment, verification, contract)",
    who: ["team"],
    steps: [
      "Open **Documents**, then **Letters**, and choose the template.",
      "Pick the employee; their details fill in. Check and adjust the values.",
      "Press **Download Word document**, then print or send it.",
    ],
  },
  {
    id: "correct_letter",
    guide: "letters-leave-pay",
    title: "Correct a letter that was already saved",
    who: ["team.edit"],
    steps: [
      "Open **Documents**, then **Letters**, and pick the person.",
      "Under **Made before**, press **Correct** on the letter.",
      "Change what's wrong, say what's corrected, and press **Save the correction**.",
      "The first letter stays on file. **Before & after** shows the two side by side.",
    ],
  },
  {
    id: "compare_versions",
    guide: "disciplinary",
    title: "See a document before and after its corrections",
    who: ["team"],
    steps: [
      "Open the contract, the letter (under **Made before**) or the form under **Warnings & forms**.",
      "Press **Before & after**. It compares the version before with the latest one.",
      "Pick any two points under Before and After: each version, and each saved correction of a draft.",
      "**Changes** lists the details that changed; **Document** shows the wording, with **Only what changed** to fold away the rest.",
    ],
  },
  {
    id: "change_template",
    guide: "settings",
    title: "Change a contract, letter or form template",
    who: ["settings"],
    steps: [
      "Open **Documents**, then **Document templates**, and choose the template.",
      "Press **Edit** to start a draft; the version in use stays until you finalise.",
      "Tap a paragraph to change it, or **Upload Word file**. For a form, change its wording and press **Save**.",
      "Check it with **Preview** and **Before & after**, then press **Finalise**.",
    ],
    tips: ["Documents made after finalising use the new version; documents made before keep their wording."],
  },
  {
    id: "add_login",
    guide: "settings",
    title: "Give someone a login",
    who: ["users.manage"],
    steps: [
      "Open **Settings** and go to **Logins**.",
      "Press **Add login**, enter their name and email, choose their access and save.",
      "Give them the one-time password. They sign in with it, then choose their own.",
    ],
  },
  {
    id: "setup_ai",
    title: "Switch on the AI features and Elara",
    who: [],
    steps: [
      "Open the puriflow-hr web service in Render and go to **Environment**.",
      "Add ANTHROPIC_API_KEY with the key from the Anthropic Console (Settings, API keys), then **Save, rebuild, and deploy**.",
      "For Elara's voice, also add ELEVENLABS_API_KEY (a key with Text to Speech access only).",
      "After about three minutes, open **AI features** in the app and run the connection test.",
    ],
    tips: ["Without the key every AI feature stays off and the rest of the app works as normal. The key never reaches the browser."],
  },
];

export const GUIDE_IDS = GUIDES.map((g) => g.id) as [string, ...string[]];
