// Every message Puriflow HR prepares for someone to send (WhatsApp, email or copied), in one list, so HR can change
// the wording in Settings › Messages (the owner, 25 Oct 2026: "a section where I can just edit all the preloaded and
// existing messages that are sent via email or WhatsApp"). The wording here is the default; a saved change replaces
// it everywhere the message is used: the candidate's Send a message, the assessment invitation, the Academy, and
// Elara's drafts. Only the messages marked `auto` are ever sent by themselves (the owner, 5 Nov 2026: "Application
// received", by email, when someone applies), and Settings › Messages can turn that off.
//
// Details go in as {Name} (the field's label). A detail that isn't known:
//  · an optional one takes its sentence (or its brackets) out of the message;
//  · one with a stand-in uses it ("our offices in Fourways", "Zoom");
//  · any other shows as [name], for the person sending it to fill in.

export type MessageGroup = "Candidates" | "Assessments" | "Academy" | "Employees";

export type FieldKey =
  | "firstName"
  | "position"
  | "yourName"
  | "when"
  | "place"
  | "platform"
  | "meetingLink"
  | "testLink"
  | "accessCode"
  | "minutes"
  | "completeBy"
  | "academyLink"
  | "academyNumber"
  | "numberExpires"
  | "resetCode"
  | "documentLinks"
  | "payMonth"
  | "missingDocuments"
  | "uploadLink"
  | "linkExpires"
  | "correction"
  | "startDate"
  | "probationPeriod"
  | "reviewDate"
  | "dailyRate"
  | "monthlySalary"
  | "signInLink"
  | "signInEmail"
  | "oneTimePassword"
  | "deviceCode"
  | "codeExpires";

type FieldDef = {
  label: string;
  /** What the editor's preview shows. */
  sample: string;
  /** Used when the detail isn't known. */
  standIn?: string;
  /** Its sentence (or brackets) is left out when the detail isn't known. */
  optional?: boolean;
};

export const FIELDS: Record<FieldKey, FieldDef> = {
  firstName: { label: "First name", sample: "Thandi", standIn: "Sir or Madam" },
  position: { label: "Position", sample: "Retail Administrator", standIn: "advertised" },
  yourName: { label: "Your name", sample: "Themba", standIn: "The Recruitment Team" },
  when: { label: "Date and time", sample: "Thu 30 Oct 2026, 10:00" },
  place: { label: "Place", sample: "12 Main Road, Fourways", standIn: "our offices in Fourways" },
  platform: { label: "Platform", sample: "Zoom", standIn: "Zoom" },
  meetingLink: { label: "Meeting link", sample: "https://zoom.us/j/123456789" },
  testLink: { label: "Test link", sample: "https://hr.puriflow.co.za/test?code=ABCD-EFGH" },
  accessCode: { label: "Access code", sample: "ABCD-EFGH" },
  minutes: { label: "Minutes", sample: "65" },
  completeBy: { label: "Complete by", sample: "Fri 31 Oct 2026, 17:00", optional: true },
  academyLink: { label: "Academy link", sample: "https://academy.puriflow.co.za", standIn: "the Academy" },
  academyNumber: { label: "Academy number", sample: "PA-4821" },
  numberExpires: { label: "Number works until", sample: "1 Nov 2026", optional: true },
  resetCode: { label: "Reset code", sample: "731 942" },
  payMonth: { label: "Month", sample: "November 2026" },
  missingDocuments: { label: "Missing documents", sample: "- a copy of your ID\n- your degrees or certificates" },
  uploadLink: { label: "Upload link", sample: "https://hr.puriflow.co.za/careers/upload/Xq7…" },
  linkExpires: { label: "Link works until", sample: "Thu 12 Nov 2026", optional: true },
  correction: { label: "What to correct", sample: "Please add the date next to your signature." },
  startDate: { label: "Start date", sample: "Monday, 1 December 2026" },
  probationPeriod: { label: "Probation period", sample: "two (2) weeks" },
  reviewDate: { label: "Review date", sample: "Saturday, 13 December 2026" },
  dailyRate: { label: "Daily rate", sample: "250.00" },
  monthlySalary: { label: "Monthly salary", sample: "6,500.00" },
  signInLink: { label: "Sign-in link", sample: "https://hr.puriflow.co.za/login" },
  signInEmail: { label: "Email", sample: "hello@example.com" },
  oneTimePassword: { label: "One-time password", sample: "Kx7-mQ2p-9Tz" },
  deviceCode: { label: "Device code", sample: "482 913" },
  codeExpires: { label: "Code works until", sample: "Tue 24 Nov 2026, 20:30", optional: true },
  documentLinks: {
    label: "Documents",
    sample:
      "https://puriflow-forms.onrender.com/?r=HJ7NyFU4LtHl7e0s#k=… - Employment Contract\nhttps://puriflow-forms.onrender.com/?r=-IIltTi6dhKGDYzu#k=… - Roles & Responsibilities\nhttps://puriflow-forms.onrender.com/?r=mcqTMqYo5ixb5oQP#k=… - Letter of Employment",
  },
};

export type MessageDef = {
  id: string;
  group: MessageGroup;
  label: string;
  /** Email subject; none for messages only sent on WhatsApp or copied. */
  subject?: string;
  body: string;
  /** The details this message can use, in the order the editor offers them. */
  fields: FieldKey[];
  /** Details that must stay in the message (the access code in a test invitation). */
  required?: FieldKey[];
  /** Candidate stages where this is the obvious message (shown first, marked suggested). */
  stages?: string[];
  /** Sent by itself, by email (Settings › Messages can turn it off). */
  auto?: string;
  /** Opened from its own button (with the details it needs), not offered in Send a message. */
  ownButton?: boolean;
};

const SIGN = "Kind regards,\n{Your name}\nHuman Resources, Puriflow";
const CANDIDATE: FieldKey[] = ["firstName", "position", "yourName"];
const INTERVIEW_STAGES = ["assessment_passed", "interview_scheduled", "second_interview", "shortlisted"];

export const MESSAGES: MessageDef[] = [
  {
    // the owner, 5 Nov 2026: everyone who applies on the careers page with an email address hears that it arrived
    id: "application_received",
    group: "Candidates",
    label: "Application received",
    auto: "Emailed by itself when someone applies on the careers page",
    subject: "Acknowledgement of your application: {Position} position",
    body:
      "Dear {First name},\n\nThank you for your application for the {Position} position at Puriflow. This email confirms that we have received your application and supporting documents.\n\n" +
      "Every application is reviewed carefully, and we will contact you once the review has been completed.\n\n" +
      SIGN,
    fields: ["firstName", "position", "yourName"],
  },
  {
    id: "interview_invite",
    group: "Candidates",
    label: "Interview invitation",
    stages: INTERVIEW_STAGES,
    subject: "Invitation to interview: {Position} position",
    body:
      "Dear {First name},\n\nThank you for your interest in the {Position} position at Puriflow. We are pleased to invite you to an interview, as follows:\n\n" +
      "Date and time: {Date and time}\nVenue: {Place}\n\n" +
      "Please bring your identity document and copies of your certificates. Kindly reply to confirm your attendance.\n\n" +
      SIGN,
    fields: [...CANDIDATE, "when", "place"],
  },
  {
    // the owner, 15 Oct 2026: interviews on Zoom or Teams need their own invitation, with the link
    id: "interview_invite_online",
    group: "Candidates",
    label: "Online interview invitation",
    stages: INTERVIEW_STAGES,
    subject: "Invitation to an online interview: {Position} position",
    body:
      "Dear {First name},\n\nThank you for your interest in the {Position} position at Puriflow. We are pleased to invite you to an online interview, as follows:\n\n" +
      "Date and time: {Date and time}\nPlatform: {Platform}\nMeeting link: {Meeting link}\n\n" +
      "Please join a few minutes before the scheduled time, from a quiet place with a stable internet connection, and have your identity document with you. Kindly reply to confirm your attendance.\n\n" +
      SIGN,
    fields: [...CANDIDATE, "when", "platform", "meetingLink"],
  },
  {
    // the owner, 15 Oct 2026: once an interview is moved, the message that tells them
    id: "interview_moved",
    group: "Candidates",
    label: "Interview moved",
    subject: "Rescheduled interview: {Position} position",
    body:
      "Dear {First name},\n\nPlease note that your interview for the {Position} position at Puriflow has been rescheduled, as follows:\n\n" +
      "Date and time: {Date and time}\nVenue: {Place}\n\n" +
      "Kindly reply to confirm that the new time suits you.\n\n" +
      SIGN,
    fields: [...CANDIDATE, "when", "place"],
  },
  {
    id: "interview_moved_online",
    group: "Candidates",
    label: "Online interview moved",
    subject: "Rescheduled online interview: {Position} position",
    body:
      "Dear {First name},\n\nPlease note that your online interview for the {Position} position at Puriflow has been rescheduled, as follows:\n\n" +
      "Date and time: {Date and time}\nPlatform: {Platform}\nMeeting link: {Meeting link}\n\n" +
      "Kindly reply to confirm that the new time suits you.\n\n" +
      SIGN,
    fields: [...CANDIDATE, "when", "platform", "meetingLink"],
  },
  {
    id: "assessment_reminder",
    group: "Candidates",
    label: "Assessment reminder",
    stages: ["assessment_sent"],
    subject: "Reminder: assessment for the {Position} position",
    body:
      "Dear {First name},\n\nThis is a reminder to complete your assessment for the {Position} position at Puriflow.\n\n" +
      "Please open {Test link} on a laptop or desktop computer and enter your access code: {Access code}.\n\n" +
      "The assessment must be completed by {Complete by}. Should you experience any difficulty, kindly let us know.\n\n" +
      SIGN,
    fields: [...CANDIDATE, "testLink", "accessCode", "completeBy"],
  },
  {
    id: "regret_screening",
    group: "Candidates",
    label: "Regret after screening",
    stages: ["new", "screening", "review", "rejected"],
    subject: "Your application for the {Position} position",
    body:
      "Dear {First name},\n\nThank you for your application for the {Position} position at Puriflow, and for the time you invested in it.\n\n" +
      "After careful consideration, we regret to inform you that your application will not be taken further at this stage.\n\n" +
      "We wish you every success in your career.\n\n" +
      SIGN,
    fields: CANDIDATE,
  },
  {
    id: "regret_assessment",
    group: "Candidates",
    label: "Regret after assessment",
    stages: ["assessment_completed", "assessment_failed", "rejected"],
    subject: "Your application for the {Position} position",
    body:
      "Dear {First name},\n\nThank you for completing the assessment for the {Position} position at Puriflow.\n\n" +
      "Having reviewed the results, we regret to inform you that your application will not be taken further on this occasion.\n\n" +
      "We appreciate the effort you put into the process and wish you every success in the future.\n\n" +
      SIGN,
    fields: CANDIDATE,
  },
  {
    id: "regret_interview",
    group: "Candidates",
    label: "Regret after the interview",
    stages: ["interview_completed", "rejected"],
    subject: "Your application for the {Position} position",
    body:
      "Dear {First name},\n\nThank you for attending the interview for the {Position} position at Puriflow.\n\n" +
      "After careful consideration, we regret to inform you that we have decided to proceed with another candidate.\n\n" +
      "We appreciate your time and your interest in Puriflow, and wish you every success in your career.\n\n" +
      SIGN,
    fields: CANDIDATE,
  },
  {
    id: "talent_pool",
    group: "Candidates",
    label: "Keep on file for future vacancies",
    stages: ["talent_pool"],
    subject: "Your CV for future vacancies at Puriflow",
    body:
      "Dear {First name},\n\nThank you for your interest in the {Position} position at Puriflow. Although we will not be proceeding with your application at this time, " +
      "we would like to keep your CV on file for future vacancies.\n\n" +
      "The Protection of Personal Information Act requires your consent for us to do so. Kindly reply YES if you agree.\n\n" +
      SIGN,
    fields: CANDIDATE,
  },
  {
    id: "request_documents",
    group: "Candidates",
    label: "Request for documents",
    stages: ["interview_completed", "reference_check", "final_review", "selected", "offer_accepted"],
    subject: "Documents required: {Position} position",
    body:
      "Dear {First name},\n\nThank you for your continued interest in the {Position} position at Puriflow. To proceed with your application, kindly send us the following:\n" +
      "- a copy of your identity document\n- your highest qualification certificate\n- your most recent payslip or proof of current salary\n\n" +
      "Clear photographs or PDF documents are acceptable, and you may reply to this message with them attached.\n\n" +
      SIGN,
    fields: CANDIDATE,
  },
  {
    // the owner, 5 Nov 2026: from the documents checklist, a link where they upload what's missing
    id: "missing_documents",
    group: "Candidates",
    label: "Missing documents (upload link)",
    ownButton: true,
    subject: "Outstanding documents: {Position} position",
    body:
      "Dear {First name},\n\nThank you for your application for the {Position} position at Puriflow. To proceed with your application, kindly provide the following outstanding documents:\n{Missing documents}\n\n" +
      "Please upload them using this secure link: {Upload link}\nThe link is valid until {Link works until}.\n\n" +
      "Clear photographs or PDF documents are acceptable.\n\n" +
      SIGN,
    fields: [...CANDIDATE, "missingDocuments", "uploadLink", "linkExpires"],
    required: ["uploadLink"],
  },
  {
    id: "reference_request",
    group: "Candidates",
    label: "Reference request",
    stages: ["interview_completed", "second_interview", "reference_check"],
    subject: "References: {Position} position",
    body:
      "Dear {First name},\n\nWe are pleased to advise that you have progressed to the final stage of the selection process for the {Position} position at Puriflow.\n\n" +
      "Kindly provide the names, companies and contact numbers of two recent references, preferably people who have managed you.\n\n" +
      "We will contact only the references you provide.\n\n" +
      SIGN,
    fields: CANDIDATE,
  },
  {
    id: "offer_call",
    group: "Candidates",
    label: "Ask for a call about an offer",
    stages: ["selected", "offer_pending"],
    subject: "Your application for the {Position} position",
    body:
      "Dear {First name},\n\nWe are pleased to advise that we would like to discuss an offer of employment with you for the {Position} position at Puriflow.\n\n" +
      "Kindly let us know a suitable time today or tomorrow for us to call you.\n\n" +
      SIGN,
    fields: CANDIDATE,
  },
  {
    id: "offer_followup",
    group: "Candidates",
    label: "Offer call follow-up",
    stages: ["selected", "offer_pending", "offer_sent"],
    subject: "Offer of employment: {Position} position",
    body:
      "Dear {First name},\n\nThank you for your time on the telephone regarding the {Position} position at Puriflow.\n\n" +
      "Further to our conversation, we are pleased to confirm our offer of the position. The written offer will follow shortly.\n\n" +
      "Should you have any questions in the meantime, please do not hesitate to contact us.\n\n" +
      SIGN,
    fields: CANDIDATE,
  },
  {
    id: "documents_first_day",
    group: "Candidates",
    label: "Documents before the first day",
    stages: ["offer_accepted", "hired"],
    subject: "Documents required before your first day",
    body:
      "Dear {First name},\n\nWelcome to Puriflow. Before your first day, kindly send us the following:\n" +
      "- a copy of your identity document\n- your highest qualification certificate\n- a bank confirmation letter for your salary payments\n\n" +
      "Clear photographs or PDF documents are acceptable. All documents are kept strictly confidential.\n\n" +
      SIGN,
    fields: CANDIDATE,
  },
  {
    id: "test_invite",
    group: "Assessments",
    label: "Assessment invitation",
    subject: "Assessment for the {Position} position at Puriflow",
    body:
      "Dear {First name},\n\nThank you for your application for the {Position} position at Puriflow. As the next step in the selection process, we invite you to complete an online assessment.\n\n" +
      "Please open the link below on a laptop or desktop computer (not a mobile phone):\n{Test link}\nWhen prompted, enter your access code: {Access code}\n\n" +
      "The assessment must be completed in one sitting, in full-screen mode. You will have {Minutes} minutes once you begin. Please complete it by {Complete by}.\n\n" +
      "Kind regards,\nHuman Resources, Puriflow",
    fields: ["firstName", "position", "testLink", "accessCode", "minutes", "completeBy"],
    required: ["testLink", "accessCode"],
  },
  {
    id: "academy_invite",
    group: "Academy",
    label: "Academy invitation",
    body:
      "Dear {First name},\n\nYou are invited to join Puriflow Academy, where you will learn your role through short lessons on your phone.\n\n" +
      "Please open {Academy link} and tap \"I'm new: sign up\". Your Academy number is {Academy number} (valid once, until {Number works until}). You will then choose your own username and PIN.\n\n" +
      "Kind regards,\nHuman Resources, Puriflow",
    fields: ["firstName", "academyLink", "academyNumber", "numberExpires"],
    required: ["academyNumber"],
  },
  {
    id: "academy_reset",
    group: "Academy",
    label: "Academy PIN reset",
    body:
      "Dear {First name},\n\nYour Puriflow Academy reset code is {Reset code}.\n\n" +
      "Please open {Academy link}, tap \"Forgot your PIN?\", and enter your username, this code and a new PIN. The code may be used once, within 24 hours.\n\n" +
      "Kind regards,\nHuman Resources, Puriflow",
    fields: ["firstName", "resetCode", "academyLink"],
    required: ["resetCode"],
  },
];

MESSAGES.push({
  // the owner's own wording (1 Nov 2026), for the documents a new employee signs online: each link with its document
  // (5 Nov 2026: a comma after the name, "completed the forms", and the formal sign-off the others use)
  id: "documents_to_sign",
  group: "Employees",
  label: "Documents to sign",
  subject: "Your Puriflow employment documents to sign",
  body:
    "Dear {First name},\n\n" +
    "After careful evaluation of your application, interview and other relevant factors, we are pleased to confirm your appointment as {Position} at Demo Water Company (Pty) Ltd t/a Puriflow.\n\n" +
    "Before your start date, please complete and sign the following forms so we can set up your employment and payroll records:\n\n" +
    "{Documents}\n\n" +
    "The links work until {Link works until}.\n\n" +
    "Once you have completed the forms, please submit them to the HR Department inside the app.\n\n" +
    "By completing and submitting this form you consent, in terms of the Protection of Personal Information Act 4 of 2013 (POPIA), to Puriflow collecting and processing your personal information for employment, payroll and statutory record-keeping purposes. Your information is kept secure and is not shared with anyone outside these purposes.\n\n" +
    "Please note: this message and the link are intended for you only and must not be forwarded, shared or distributed.\n\n" +
    "Welcome to the team. We look forward to working with you.\n\n" +
    "Kind regards,\nHuman Resources, Puriflow",
  fields: ["firstName", "position", "documentLinks", "linkExpires"],
  required: ["documentLinks"],
});

// the owner, 16 Nov 2026: a candidate's details and documents through one Puriflow Forms link (routes/candidaterequests.ts)
MESSAGES.push({
  id: "candidate_details",
  group: "Candidates",
  label: "Details and documents (Puriflow Forms link)",
  ownButton: true,
  subject: "Your details and documents: {Position} position",
  body:
    "Dear {First name},\n\nTo complete your file with Puriflow, kindly fill in your details and attach the following documents:\n{Missing documents}\n\n" +
    "Please use this secure link: {Upload link}\nThe link works until {Link works until}.\n\nClear photographs or PDF documents are acceptable.\n\n" +
    "Please note: this link is intended for you only and must not be forwarded, shared or distributed.\n\n" +
    SIGN,
  fields: [...CANDIDATE, "missingDocuments", "uploadLink", "linkExpires"],
  required: ["uploadLink"],
});

// the owner, 16 Nov 2026: a candidate's letter to sign (a trial-week agreement, the offer) from Letters or their page;
// not an appointment yet, so it says only what the link is for
MESSAGES.push({
  id: "candidate_documents_to_sign",
  group: "Candidates",
  label: "Documents to sign (Puriflow Forms link)",
  ownButton: true,
  subject: "Your Puriflow documents to sign: {Position} position",
  body:
    "Dear {First name},\n\nPlease read and sign the following document for the {Position} position:\n\n{Documents}\n\n" +
    "The link works until {Link works until}.\n\n" +
    "Open the link, fill in the open sections, sign and submit. If anything in the document is unclear, please contact us before you sign.\n\n" +
    "Please note: this link is intended for you only and must not be forwarded, shared or distributed.\n\n" +
    SIGN,
  fields: [...CANDIDATE, "documentLinks", "linkExpires"],
  required: ["documentLinks"],
});

// the owner, 24 Nov 2026: "when I'm sending the link … sending code, … a message I can copy and paste, which includes
// a friendly message, the link … You can log into Puriflow with the link and the password or the code"
MESSAGES.push({
  id: "sign_in_details",
  group: "Employees",
  label: "Sign-in details (a new login, or a password reset)",
  ownButton: true,
  subject: "Your Puriflow HR sign-in",
  body:
    "Good day {First name},\n\n" +
    "You can sign in to Puriflow HR with this link:\n{Sign-in link}\n\n" +
    "Email: {Email}\nOne-time password: {One-time password}\n\n" +
    "You will choose your own password when you sign in. Please keep this message to yourself.\n\n" +
    SIGN,
  fields: ["firstName", "signInLink", "signInEmail", "oneTimePassword", "yourName"],
  required: ["signInLink", "oneTimePassword"],
});
MESSAGES.push({
  id: "device_code",
  group: "Employees",
  label: "Device code (Puriflow HR on a new phone or computer)",
  ownButton: true,
  subject: "Your Puriflow HR device code",
  body:
    "Good day,\n\n" +
    "To use Puriflow HR on your phone or computer, open this link and sign in:\n{Sign-in link}\n\n" +
    "When it asks for a device code, enter: {Device code}\n" +
    "The code works once (until {Code works until}).\n\n" +
    SIGN,
  fields: ["signInLink", "deviceCode", "codeExpires", "yourName"],
  required: ["signInLink", "deviceCode"],
});

// the owner, 24 Nov 2026: "the message just says sign the link, but it doesn't … brief the worker … on the terms": the
// Day-to-Day Probation Agreement goes with its terms, as its clauses 1, 3 and 6 put them. Picked by itself when that
// agreement is among the documents sent; a detail the agreement doesn't give shows as [name] for HR to fill in.
MESSAGES.push({
  id: "probation_to_sign",
  group: "Candidates",
  label: "Day-to-day probation agreement to sign",
  ownButton: true,
  subject: "Your Day-to-Day Probation Agreement: {Position} position",
  body:
    "Dear {First name},\n\n" +
    "We are pleased to offer you a paid, day-to-day probation as {Position} at Demo Water Company (Pty) Ltd t/a Puriflow.\n\n" +
    "The terms in short:\n" +
    "- Start date: {Start date}\n" +
    "- Probation: up to {Probation period}, ending on {Review date}. Your performance is assessed each working day.\n" +
    "- Pay: R {Daily rate} for each day worked, before statutory deductions. You are paid for the days you work, not for the whole period.\n" +
    "- If your appointment is confirmed: you continue in the role, and the days worked are paid at the end of the month with the monthly salary of R {Monthly salary}.\n" +
    "- If the probation is not successful: the days worked are paid on the Saturday of the week in which your last day is worked.\n" +
    "- Because the probation is day to day, it can end at the end of any working day. We will first explain our concerns and hear you out.\n\n" +
    "Please read the full agreement, fill in the open sections, sign and submit:\n\n{Documents}\n\n" +
    "The link works until {Link works until}. If anything is unclear, please contact us before you sign.\n\n" +
    "Please note: this link is intended for you only and must not be forwarded, shared or distributed.\n\n" +
    SIGN,
  fields: [...CANDIDATE, "startDate", "probationPeriod", "reviewDate", "dailyRate", "monthlySalary", "documentLinks", "linkExpires"],
  required: ["documentLinks"],
});

// the owner, 16 Nov 2026: a signed copy back incomplete (Joy's contract, without its date) is sent back with a
// new link and what to correct
MESSAGES.push({
  id: "documents_to_correct",
  group: "Employees",
  label: "Documents to correct (Puriflow Forms link)",
  ownButton: true,
  subject: "Please correct and send again: your Puriflow documents",
  body:
    "Dear {First name},\n\nThank you for sending your documents back. Before we can file them, please correct the following:\n{What to correct}\n\n" +
    "Please open the new link, make the correction, sign and send it again:\n\n{Documents}\n\n" +
    "The link works until {Link works until}. The earlier link no longer works.\n\n" +
    "Please note: this link is intended for you only and must not be forwarded, shared or distributed.\n\n" +
    "Kind regards,\nHuman Resources, Puriflow",
  fields: ["firstName", "correction", "documentLinks", "linkExpires"],
  required: ["documentLinks", "correction"],
});

// the owner, 11 Nov 2026: documents asked of an employee on their own (an ID copy, a bank letter…), through HR's upload
// link; with documents to sign, the same request goes under {Documents} in "Documents to sign"
MESSAGES.push({
  id: "employee_documents",
  group: "Employees",
  label: "Documents we need",
  subject: "Documents for your Puriflow employee file",
  body:
    "Dear {First name},\n\n" +
    "To complete your employee file, kindly provide the following documents:\n{Missing documents}\n\n" +
    "Please upload them using this secure link: {Upload link}\nThe link is valid until {Link works until}.\n\n" +
    "Please note: this link is intended for you only and must not be forwarded, shared or distributed.\n\n" +
    "Kind regards,\nHuman Resources, Puriflow",
  fields: ["firstName", "missingDocuments", "uploadLink", "linkExpires"],
  required: ["uploadLink"],
});

// the owner, 5 Nov 2026: each payslip emailed to the employee, with the PDF attached
MESSAGES.push({
  id: "payslip_email",
  group: "Employees",
  label: "Payslip",
  subject: "Your Puriflow payslip for {Month}",
  body:
      "Dear {First name},\n\nPlease find attached your payslip for {Month}. This document is confidential; kindly keep it private.\n\n" +
      "Should anything on it appear incorrect, please contact Human Resources.\n\n" +
      "Kind regards,\nHuman Resources, Puriflow",
    fields: ["firstName", "payMonth"],
});

export const messageDef = (id: string) => MESSAGES.find((m) => m.id === id);

/** A saved change of wording (Settings › Messages). */
export type SavedText = { subject?: string | null; body: string };
export type MessageValues = Partial<Record<FieldKey, string | number | null | undefined>>;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const tokenRe = (label: string) => new RegExp(`\\{\\s*${esc(label).replace(/ /g, "\\s+")}\\s*\\}`, "gi");

/** Takes out the brackets, or else the sentence, holding an optional detail that isn't known. */
function dropOptional(text: string, label: string): string {
  const tok = tokenRe(label).source;
  let out = text.replace(new RegExp(`[ \\t]*\\([^()\\n]*${tok}[^()\\n]*\\)`, "gi"), "");
  if (!new RegExp(tok, "i").test(out)) return out;
  // sentences (with what follows them on the line) and line breaks, put back together without the ones holding it
  const parts = out.match(/[^.!?\n]+[.!?]*[ \t]*|[.!?]+[ \t]*|\n/g) ?? [];
  out = parts.filter((p) => !new RegExp(tok, "i").test(p)).join("");
  return out;
}

/** The wording with each detail put in, and the details that had to be left as [name] for the sender to fill in. */
export function fillText(text: string, def: MessageDef, values: MessageValues) {
  const missing: string[] = [];
  let out = text;
  for (const key of def.fields) {
    const f = FIELDS[key];
    const raw = values[key];
    const v = raw === null || raw === undefined ? "" : String(raw).trim();
    if (!v && f.optional) {
      out = dropOptional(out, f.label);
      continue;
    }
    let put = v || f.standIn || "";
    if (!put) {
      put = `[${f.label.toLowerCase()}]`;
      if (tokenRe(f.label).test(out)) missing.push(f.label);
    }
    out = out.replace(tokenRe(f.label), () => put);
  }
  out = out
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return { text: out, missing };
}

/** A message filled in for one person: the saved wording if there is one, else the default. */
export function fillMessage(id: string, values: MessageValues, saved?: SavedText | null) {
  const def = messageDef(id);
  if (!def) return { subject: "", body: "", missing: [] as string[] };
  const body = fillText(saved?.body ?? def.body, def, values);
  const subjectText = def.subject === undefined ? "" : (saved?.subject ?? def.subject);
  const subject = fillText(subjectText, def, values);
  return { subject: subject.text, body: body.text, missing: [...new Set([...body.missing, ...subject.missing])] };
}

/** The preview in the editor: every detail filled with its example. */
export const sampleValues = (def: MessageDef): MessageValues => Object.fromEntries(def.fields.map((k) => [k, FIELDS[k].sample]));

/** What's wrong with a changed wording, in words for the person editing it (empty when it can be saved). */
export function textProblems(def: MessageDef, t: SavedText): string[] {
  const out: string[] = [];
  if (!t.body.trim()) out.push("The message can't be empty.");
  if (def.subject !== undefined && !(t.subject ?? "").trim()) out.push("The email subject can't be empty.");
  const known = new Set(def.fields.map((k) => FIELDS[k].label.toLowerCase().replace(/\s+/g, " ")));
  for (const m of `${t.subject ?? ""}\n${t.body}`.matchAll(/\{([^{}\n]{1,40})\}/g)) {
    const name = m[1].trim().replace(/\s+/g, " ");
    if (!known.has(name.toLowerCase())) out.push(`{${name}} isn't a detail this message can fill in.`);
  }
  for (const k of def.required ?? []) {
    if (!tokenRe(FIELDS[k].label).test(t.body)) out.push(`Keep {${FIELDS[k].label}} in the message: they need it.`);
  }
  return [...new Set(out)];
}

export const MESSAGE_LIMITS = { subject: 200, body: 4000 };
