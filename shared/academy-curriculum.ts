// The Academy's curriculum: modules (courses) and who takes them. Lessons live in content/academy/lessons/<module>/
// and name their module; a lesson's place on the path and its audience come from here.
//
// Foundations is the core curriculum every new employee starts with (what Puriflow is, our water, how we work, how we
// behave). Each programme (track) then has four milestones of Compass → Ad-Min Log → Crisis Room → Proving Ground.
// Drivers see only the core and their own Logistics & Deliveries programme (owner, 12 Oct 2026).
import { TRACKS } from "./academy.js";

export type ModuleDef = {
  id: string;
  /** Course code shown to learners, e.g. "FND 101". FND = Foundations; programme codes carry the milestone digit. */
  code: string;
  title: string;
  blurb: string;
  /** 0 = Foundations. */
  milestone: 0 | 1 | 2 | 3 | 4;
  section: "foundations" | "compass" | "admin-log" | "crisis-room" | "proving-ground";
  /** Track ids, or ["all"]. */
  tracks: string[];
  sort: number;
};

const ALL = ["all"];
/** Everyone except drivers: the deeper water and equipment courses. */
const NOT_DRIVERS = TRACKS.map((t) => t.id).filter((id) => id !== "logistics");
/** The office: administrators, and the managers who supervise them. */
const ADMIN = ["admin-assistant", "retail-administrator", "senior-administrator", "operations-manager"];
/** The administrators themselves, without the manager (who has the OPS path). */
const ADMIN_STAFF = ["admin-assistant", "retail-administrator", "senior-administrator"];
const DRIVERS = ["logistics"];
const WORKSHOP = ["workshop-stock-coordinator", "workshop-inventory-assistant"];
const OPS = ["operations-manager"];
const FIN = ["financial-coordinator"];
const TECH = ["technician"];
const CS = ["customer-service"];

export const MODULES: ModuleDef[] = [
  // ---- Foundations: the core curriculum -------------------------------------------------------------------------
  { id: "fnd-101", code: "FND 101", title: "Welcome to Puriflow", blurb: "Who we are, our water, how we work and who does what", milestone: 0, section: "foundations", tracks: ALL, sort: 1 },
  { id: "fnd-102", code: "FND 102", title: "Water essentials", blurb: "Where tap water comes from, what's in it, and how water is disinfected", milestone: 0, section: "foundations", tracks: NOT_DRIVERS, sort: 2 },
  { id: "fnd-103", code: "FND 103", title: "How we purify", blurb: "Reverse osmosis stage by stage, and what we add beyond it", milestone: 0, section: "foundations", tracks: NOT_DRIVERS, sort: 3 },
  { id: "fnd-104", code: "FND 104", title: "Products and equipment", blurb: "Dispensers, bottles, home systems and the equipment behind them", milestone: 0, section: "foundations", tracks: ALL, sort: 4 },
  { id: "fnd-105", code: "FND 105", title: "Working at Puriflow", blurb: "Confidentiality, what we may say about our water, and serving customers well", milestone: 0, section: "foundations", tracks: ALL, sort: 5 },

  // ---- Administration (Retail Administrator, Admin Assistant, Senior Administrator, Operations Manager) ----------
  { id: "adm-101", code: "ADM 101", title: "The administrator's role and day", blurb: "What the office is responsible for, and the morning routine", milestone: 1, section: "compass", tracks: ADMIN, sort: 10 },
  { id: "adm-102", code: "ADM 102", title: "Handling new enquiries", blurb: "Decided or still deciding, the right questions, and offering more the right way: RO, branded water, whole house", milestone: 1, section: "compass", tracks: [...ADMIN, "customer-service"], sort: 11 },
  { id: "adm-201", code: "ADM 201", title: "Rental plans and agreements", blurb: "Month-to-month and rent-to-own, and the terms behind them", milestone: 2, section: "compass", tracks: [...ADMIN, "customer-service"], sort: 20 },
  { id: "adm-202", code: "ADM 202", title: "From enquiry to delivery", blurb: "The rental process, the approved emails and delivery fees", milestone: 2, section: "admin-log", tracks: ADMIN, sort: 21 },
  { id: "adm-203", code: "ADM 203", title: "When enquiries go wrong", blurb: "Real situations and the right way through them", milestone: 2, section: "crisis-room", tracks: ADMIN, sort: 22 },
  { id: "adm-301", code: "ADM 301", title: "Quotes and invoices", blurb: "Business documents, the packaged invoice, call-outs and building a quote", milestone: 3, section: "compass", tracks: [...ADMIN, "financial-coordinator"], sort: 30 },
  { id: "adm-302", code: "ADM 302", title: "Money at the counter", blurb: "An invoice paid in store, part cash and part card, recorded once and proven", milestone: 3, section: "admin-log", tracks: [...ADMIN, "financial-coordinator"], sort: 30 },
  { id: "adm-105", code: "ADM 105", title: "The customer record", blurb: "Finding and adding customers on the right line, leads, flags, messages, and saves that clash", milestone: 1, section: "admin-log", tracks: ADMIN_STAFF, sort: 12 },
  { id: "adm-103", code: "ADM 103", title: "Crisis Room: the office's first weeks", blurb: "A duplicate customer, a caller who isn't the customer, new bank details by WhatsApp, a borrowed login and a price you don't know", milestone: 1, section: "crisis-room", tracks: ADMIN_STAFF, sort: 13 },
  { id: "adm-303", code: "ADM 303", title: "Crisis Room: quotes, invoices and money", blurb: "A wrong amount sent, a missing invoice number, a payment with no reference, a disputed invoice and a discount request", milestone: 3, section: "crisis-room", tracks: ADMIN_STAFF, sort: 35 },
  { id: "adm-401", code: "ADM 401", title: "Judgement in the office", blurb: "What comes first, who decides what, and putting things right with a customer", milestone: 4, section: "compass", tracks: ADMIN_STAFF, sort: 40 },
  { id: "adm-402", code: "ADM 402", title: "Loose ends", blurb: "Owing accounts, quotations about to lapse, contracts that end and documents that don't match", milestone: 4, section: "admin-log", tracks: ADMIN_STAFF, sort: 41 },
  { id: "adm-403", code: "ADM 403", title: "Crisis Room: a hard week in the office", blurb: "A threat, a short delivery invoiced in full, a backdated payment, a save that clashed and a finished contract", milestone: 4, section: "crisis-room", tracks: ADMIN_STAFF, sort: 42 },

  // ---- Logistics & Deliveries (drivers) -------------------------------------------------------------------------
  { id: "log-101", code: "LOG 101", title: "The driver's role", blurb: "Your responsibilities, your day, and handling water safely", milestone: 1, section: "compass", tracks: DRIVERS, sort: 10 },
  { id: "log-102", code: "LOG 102", title: "The Driver App", blurb: "Signing in, going on duty and completing a delivery properly", milestone: 1, section: "admin-log", tracks: DRIVERS, sort: 11 },
  { id: "log-201", code: "LOG 201", title: "Rounds, exchanges and orders", blurb: "The monthly rental round, refills, product and branded orders", milestone: 2, section: "compass", tracks: DRIVERS, sort: 20 },
  { id: "log-203", code: "LOG 203", title: "When a delivery doesn't go to plan", blurb: "Customer out, cancelled jobs, short loads and disputes", milestone: 2, section: "crisis-room", tracks: DRIVERS, sort: 22 },
  { id: "log-103", code: "LOG 103", title: "Crisis Room: before you drive off", blurb: "A doubtful vehicle, records that disagree, a hot loading bay and empties on full bottles", milestone: 1, section: "crisis-room", tracks: DRIVERS, sort: 13 },
  { id: "log-202", code: "LOG 202", title: "Every kind of stop", blurb: "Exchanges, refills, delivery-only, collection-only, products and a first rental delivery", milestone: 2, section: "admin-log", tracks: DRIVERS, sort: 21 },
  { id: "log-302", code: "LOG 302", title: "Supplier collections", blurb: "From the office's instructions to the warehouse: count, compare, and sign for what's there", milestone: 3, section: "admin-log", tracks: DRIVERS, sort: 33 },
  { id: "log-303", code: "LOG 303", title: "Crisis Room: collections that don't add up", blurb: "Three numbers, no PO, a substitute, a clean signature and new bank details", milestone: 3, section: "crisis-room", tracks: DRIVERS, sort: 35 },
  { id: "log-401", code: "LOG 401", title: "What's yours to decide", blurb: "Your authority, the office's, and keeping customers on side when things go wrong", milestone: 4, section: "compass", tracks: DRIVERS, sort: 40 },
  { id: "log-402", code: "LOG 402", title: "Recording what didn't happen", blurb: "Partial deliveries, stops you couldn't make, reschedules and the end of the day", milestone: 4, section: "admin-log", tracks: DRIVERS, sort: 41 },
  { id: "log-403", code: "LOG 403", title: "Crisis Room: a day that goes wrong", blurb: "A warning light, a deadline, extra stops, a locked gate and an old dispute", milestone: 4, section: "crisis-room", tracks: DRIVERS, sort: 42 },

  // ---- Workshop, stock and production (from the owner's SOP-003, 006, 011, 012, 019 and package 10) ------------
  { id: "stk-201", code: "STK 201", title: "Receiving and moving stock", blurb: "Counting a delivery against the PO, the warehouse first, and transfers to the branches", milestone: 2, section: "admin-log", tracks: [...WORKSHOP, "operations-manager", "senior-administrator"], sort: 23 },
  { id: "prd-201", code: "PRD 201", title: "Producing branded water", blurb: "From an approved proof to a counted, packed order ready for its date", milestone: 2, section: "admin-log", tracks: [...WORKSHOP, "operations-manager", "senior-administrator"], sort: 24 },
  { id: "stk-301", code: "STK 301", title: "Stock counts and the POS", blurb: "Online sales the till doesn't see, and the monthly stocktake", milestone: 3, section: "admin-log", tracks: [...WORKSHOP, "operations-manager", "retail-administrator", "senior-administrator", "financial-coordinator"], sort: 31 },
  { id: "stk-101", code: "STK 101", title: "Stock at Puriflow", blurb: "The three places, what we stock and count it in, the books that record it, and handling it safely", milestone: 1, section: "compass", tracks: WORKSHOP, sort: 10 },
  { id: "stk-102", code: "STK 102", title: "Puriflow Inventory day to day", blurb: "Finding an item, reading its month, and recording what's used, returned or damaged", milestone: 1, section: "admin-log", tracks: WORKSHOP, sort: 11 },
  { id: "stk-103", code: "STK 103", title: "Crisis Room: everyday stock", blurb: "Stock taken without a record, a leaking bale, the wrong unit and a favour that isn't yours to do", milestone: 1, section: "crisis-room", tracks: WORKSHOP, sort: 13 },
  { id: "stk-205", code: "STK 205", title: "Why the shelf and the book must agree", blurb: "Where the book's figure comes from, what a wrong entry costs, and reordering on true figures", milestone: 2, section: "compass", tracks: WORKSHOP, sort: 19 },
  { id: "stk-203", code: "STK 203", title: "Crisis Room: deliveries and transfers", blurb: "Three numbers that disagree, damage on arrival, more than was ordered, and a transfer that comes short", milestone: 2, section: "crisis-room", tracks: WORKSHOP, sort: 27 },
  { id: "stk-303", code: "STK 303", title: "Crisis Room: the stocktake", blurb: "A big variance, pressure to make it balance, a box found after the lock and a run nobody entered", milestone: 3, section: "crisis-room", tracks: WORKSHOP, sort: 35 },
  { id: "stk-401", code: "STK 401", title: "Investigating a difference", blurb: "The item's month line by line, the timeline, the cause, and a correction someone else approves", milestone: 4, section: "compass", tracks: WORKSHOP, sort: 40 },
  { id: "stk-402", code: "STK 402", title: "Corrections, write-offs and handovers", blurb: "Authorised movements with their reasons, what only management can undo, and a shift handed over properly", milestone: 4, section: "admin-log", tracks: WORKSHOP, sort: 41 },
  { id: "stk-403", code: "STK 403", title: "Crisis Room: when stock doesn't add up", blurb: "A transfer half recorded, a receipt booked twice, the wrong item, unrecorded online sales and a changed price", milestone: 4, section: "crisis-room", tracks: WORKSHOP, sort: 42 },

  // ---- Technicians (from the owner's SOP-002, 008, 009 and package 11 §I–J) -------------------------------------
  { id: "tec-201", code: "TEC 201", title: "Installations and service", blurb: "From a booked installation to a signed handover, and finding the fault on a service visit", milestone: 2, section: "admin-log", tracks: ["technician", "operations-manager"], sort: 25 },
  { id: "tec-202", code: "TEC 202", title: "Installing an under-sink RO system", blurb: "The practical steps, the checks, what goes wrong, and the parts a box may not include", milestone: 2, section: "admin-log", tracks: ["technician"], sort: 26 },
  { id: "tec-101", code: "TEC 101", title: "The technician's role", blurb: "Your work, the job card everyone relies on, safe work, and readings you can compare", milestone: 1, section: "compass", tracks: TECH, sort: 10 },
  { id: "tec-102", code: "TEC 102", title: "The job card on your phone", blurb: "From your list to a signed, closed job card, and what the office sees at each step", milestone: 1, section: "admin-log", tracks: TECH, sort: 11 },
  { id: "tec-103", code: "TEC 103", title: "Crisis Room: on the job", blurb: "A job that isn't open yet, nobody home, a missing part, extra work and cash offered", milestone: 1, section: "crisis-room", tracks: TECH, sort: 13 },
  { id: "tec-205", code: "TEC 205", title: "Water sources and site visits", blurb: "When a site visit comes first, what to measure and record, and the water test before any design", milestone: 2, section: "compass", tracks: TECH, sort: 19 },
  { id: "tec-203", code: "TEC 203", title: "Crisis Room: installations that don't go to plan", blurb: "A wrong status, the wrong address, a part missing, a substitute and a site that isn't ready", milestone: 2, section: "crisis-room", tracks: TECH, sort: 27 },
  { id: "tec-301", code: "TEC 301", title: "Due dates and service agreements", blurb: "What decides when a part is due, what moves its status, and what an agreement promises", milestone: 3, section: "compass", tracks: TECH, sort: 30 },
  { id: "tec-302", code: "TEC 302", title: "Changing the filters", blurb: "An under-sink RO and a whole-house filter change, step by step, and the checks after", milestone: 3, section: "admin-log", tracks: TECH, sort: 31 },
  { id: "tec-303", code: "TEC 303", title: "Crisis Room: service visits", blurb: "An overdue agreement, no stock, the wrong system, a moved date and a disputed charge", milestone: 3, section: "crisis-room", tracks: TECH, sort: 33 },
  { id: "tec-401", code: "TEC 401", title: "Knowing the limits", blurb: "Finding a fault step by step, and the design and water questions that aren't yours to answer", milestone: 4, section: "compass", tracks: TECH, sort: 40 },
  { id: "tec-402", code: "TEC 402", title: "Dispenser services and repairs", blurb: "Who's owed a service, assessing before anything is charged, and a repair tested before it goes back", milestone: 4, section: "admin-log", tracks: TECH, sort: 41 },
  { id: "tec-403", code: "TEC 403", title: "Crisis Room: when the design is the problem", blurb: "High readings and no test, someone else's installation, a clashing agreement and a status that's wrong", milestone: 4, section: "crisis-room", tracks: TECH, sort: 42 },

  // ---- Proving Ground: a real task, done at work, watched and signed off by a manager in HR (learning design §3) -----
  { id: "adm-104", code: "ADM 104", title: "Proving Ground: the office", blurb: "Run the morning routine and take a new enquiry, for real", milestone: 1, section: "proving-ground", tracks: [...ADMIN, "customer-service"], sort: 14 },
  { id: "adm-204", code: "ADM 204", title: "Proving Ground: a rental", blurb: "A rental from first enquiry to booked delivery", milestone: 2, section: "proving-ground", tracks: ADMIN, sort: 29 },
  { id: "adm-304", code: "ADM 304", title: "Proving Ground: a quotation", blurb: "Build, check, send and record a quotation", milestone: 3, section: "proving-ground", tracks: ADMIN, sort: 39 },
  { id: "log-104", code: "LOG 104", title: "Proving Ground: a delivery", blurb: "A delivery stop done right, from the customer screen to the signatures", milestone: 1, section: "proving-ground", tracks: DRIVERS, sort: 14 },
  { id: "log-204", code: "LOG 204", title: "Proving Ground: a full round", blurb: "Three kinds of stop, each recorded truthfully", milestone: 2, section: "proving-ground", tracks: DRIVERS, sort: 29 },
  { id: "log-304", code: "LOG 304", title: "Proving Ground: a supplier collection", blurb: "Collected, counted, documented and handed over at the warehouse", milestone: 3, section: "proving-ground", tracks: DRIVERS, sort: 39 },
  { id: "log-404", code: "LOG 404", title: "Proving Ground: a stop that doesn't go to plan", blurb: "True records, no false signature, and every open item handed over", milestone: 4, section: "proving-ground", tracks: DRIVERS, sort: 49 },
  { id: "tec-204", code: "TEC 204", title: "Proving Ground: on site", blurb: "An installation to a signed handover, and a service visit", milestone: 2, section: "proving-ground", tracks: ["technician"], sort: 29 },
  { id: "cus-204", code: "CUS 204", title: "Proving Ground: an order explained", blurb: "Follow a real order from yes to delivery, and explain where it is to the customer", milestone: 2, section: "proving-ground", tracks: CS, sort: 29 },
  { id: "cus-304", code: "CUS 304", title: "Proving Ground: a complaint closed", blurb: "A real complaint taken, recorded, owned and closed with the customer", milestone: 3, section: "proving-ground", tracks: CS, sort: 39 },
  { id: "cus-404", code: "CUS 404", title: "Proving Ground: a piece that speaks for us", blurb: "A post, advert or reply checked against the rules and approved before it goes out", milestone: 4, section: "proving-ground", tracks: CS, sort: 49 },
  { id: "adm-404", code: "ADM 404", title: "Proving Ground: a clean week", blurb: "A week closed with every chase, account, quotation and invoice accounted for", milestone: 4, section: "proving-ground", tracks: ADMIN_STAFF, sort: 49 },
  { id: "stk-104", code: "STK 104", title: "Proving Ground: count and record", blurb: "A blind count of a shelf section, and a movement recorded with its reason", milestone: 1, section: "proving-ground", tracks: WORKSHOP, sort: 14 },
  { id: "stk-404", code: "STK 404", title: "Proving Ground: a movement timeline", blurb: "Explain a real difference with every movement and document, and propose the correction", milestone: 4, section: "proving-ground", tracks: WORKSHOP, sort: 49 },
  { id: "tec-104", code: "TEC 104", title: "Proving Ground: a job card", blurb: "A real job card, from check-in to both signatures, with nothing ticked that wasn't done", milestone: 1, section: "proving-ground", tracks: TECH, sort: 14 },
  { id: "tec-304", code: "TEC 304", title: "Proving Ground: a filter service", blurb: "A real filter service, from the job card to the readings and the signatures", milestone: 3, section: "proving-ground", tracks: TECH, sort: 39 },
  { id: "tec-404", code: "TEC 404", title: "Proving Ground: a water report and a fault", blurb: "Read a fictional water report for what's missing, and hand over a fault you couldn't fix", milestone: 4, section: "proving-ground", tracks: TECH, sort: 49 },
  { id: "stk-204", code: "STK 204", title: "Proving Ground: stock in, water out", blurb: "Receive a delivery against its PO, and check a branded run before it's called ready", milestone: 2, section: "proving-ground", tracks: WORKSHOP, sort: 29 },
  { id: "stk-304", code: "STK 304", title: "Proving Ground: the stocktake", blurb: "Count, compare and record a branch's monthly stocktake", milestone: 3, section: "proving-ground", tracks: [...WORKSHOP, "retail-administrator", "senior-administrator"], sort: 39 },

  // ---- Operations Manager (the owner-approved track, package 19 §A, 11 Oct 2026; spec 17 Oct 2026 §12–19) -------
  { id: "ops-101", code: "OPS 101", title: "The manager's role and authority", blurb: "What you answer for, what your login lets you do, and where each fact lives", milestone: 1, section: "compass", tracks: OPS, sort: 9 },
  { id: "ops-102", code: "OPS 102", title: "The manager's day", blurb: "The morning look, the briefing, and every exception given an owner and a date", milestone: 1, section: "admin-log", tracks: OPS, sort: 12 },
  { id: "ops-103", code: "OPS 103", title: "Crisis Room: competing demands", blurb: "One van, two branches, a complaint and a new admin: what comes first, and why", milestone: 1, section: "crisis-room", tracks: OPS, sort: 13 },
  { id: "ops-104", code: "OPS 104", title: "Proving Ground: a day's action plan", blurb: "Read the branch, then plan the day with an owner and a time for everything", milestone: 1, section: "proving-ground", tracks: OPS, sort: 15 },
  { id: "ops-201", code: "OPS 201", title: "Service commitments", blurb: "What we promise customers, and everything each promise depends on", milestone: 2, section: "compass", tracks: OPS, sort: 19 },
  { id: "ops-202", code: "OPS 202", title: "Deliveries, drivers and technicians", blurb: "Watching the routes and job cards, delivery costs, and late or failed work", milestone: 2, section: "admin-log", tracks: OPS, sort: 25 },
  { id: "ops-203", code: "OPS 203", title: "Crisis Room: commitments under pressure", blurb: "Late results, wrong parts, short supply and two dates that clash", milestone: 2, section: "crisis-room", tracks: OPS, sort: 23 },
  { id: "ops-204", code: "OPS 204", title: "Proving Ground: a backlog plan", blurb: "Clear a backlog with an owner, a date and a follow-up for each item", milestone: 2, section: "proving-ground", tracks: OPS, sort: 30 },
  { id: "ops-301", code: "OPS 301", title: "Controls: stock, money and approvals", blurb: "Why the person who records isn't the person who approves, and the checks you own", milestone: 3, section: "compass", tracks: OPS, sort: 29 },
  { id: "ops-302", code: "OPS 302", title: "Costs, stock and large jobs", blurb: "Spending against the caps, stock counts and variances, the purification checks, and reviewing a big quotation", milestone: 3, section: "admin-log", tracks: OPS, sort: 32 },
  { id: "ops-303", code: "OPS 303", title: "Crisis Room: stock and money", blurb: "Missing stock, a till that doesn't match, a short shipment and pressure to skip a check", milestone: 3, section: "crisis-room", tracks: OPS, sort: 33 },
  { id: "ops-304", code: "OPS 304", title: "Proving Ground: a branch review", blurb: "Review a branch's stock and money, explain the numbers, and escalate what isn't yours", milestone: 3, section: "proving-ground", tracks: OPS, sort: 40 },
  { id: "ops-401", code: "OPS 401", title: "Leading people", blurb: "Delegating, following through, coaching, conflict and fair performance conversations", milestone: 4, section: "compass", tracks: OPS, sort: 40 },
  { id: "ops-402", code: "OPS 402", title: "The monthly management report", blurb: "Where each number comes from, and writing what happened, why, and what's next", milestone: 4, section: "admin-log", tracks: OPS, sort: 41 },
  { id: "ops-403", code: "OPS 403", title: "Crisis Room: a bad week", blurb: "Several things going wrong at once, and keeping the records true while you fix them", milestone: 4, section: "crisis-room", tracks: OPS, sort: 42 },
  { id: "ops-404", code: "OPS 404", title: "Proving Ground: a branch turnaround", blurb: "Find what's wrong in a branch, fix it with evidence, and have it signed off", milestone: 4, section: "proving-ground", tracks: OPS, sort: 49 },

  // ---- Financial Coordinator (the owner-approved track, package 19 §B; spec 17 Oct 2026 §20–22) -----------------
  { id: "fin-101", code: "FIN 101", title: "How money moves at Puriflow", blurb: "Sales, invoices, payments and stock: related, never the same thing", milestone: 1, section: "compass", tracks: FIN, sort: 9 },
  { id: "fin-102", code: "FIN 102", title: "Daily bookkeeping and the cash-up", blurb: "Recording what came in and went out, with its evidence, the same day", milestone: 1, section: "admin-log", tracks: FIN, sort: 12 },
  { id: "fin-103", code: "FIN 103", title: "Crisis Room: the day's money", blurb: "A missing invoice, an unknown deposit, a screenshot and a short till", milestone: 1, section: "crisis-room", tracks: FIN, sort: 13 },
  { id: "fin-104", code: "FIN 104", title: "Proving Ground: a day's cash-up", blurb: "Balance a day's money and classify every item correctly", milestone: 1, section: "proving-ground", tracks: FIN, sort: 15 },
  { id: "fin-201", code: "FIN 201", title: "Debtors and recurring income", blurb: "Who owes us, for what, since when: rentals, rent-to-own, invoices and accounts", milestone: 2, section: "compass", tracks: FIN, sort: 19 },
  { id: "fin-202", code: "FIN 202", title: "Receipts, allocation and ageing", blurb: "Matching money to the right invoice, once, and following up what's overdue", milestone: 2, section: "admin-log", tracks: FIN, sort: 25 },
  { id: "fin-203", code: "FIN 203", title: "Crisis Room: customer money", blurb: "Unconfirmed proof, disputes, double charges and money on the wrong account", milestone: 2, section: "crisis-room", tracks: FIN, sort: 23 },
  { id: "fin-204", code: "FIN 204", title: "Proving Ground: the receivables report", blurb: "Produce the month's receivables, traced invoice by invoice", milestone: 2, section: "proving-ground", tracks: FIN, sort: 30 },
  { id: "fin-301", code: "FIN 301", title: "Suppliers, purchases and the three-way match", blurb: "Order, delivery and invoice agree before anything is paid", milestone: 3, section: "compass", tracks: FIN, sort: 28 },
  { id: "fin-302", code: "FIN 302", title: "Supplier payments and bank details", blurb: "Preparing payments for approval, and the bank-details scam", milestone: 3, section: "admin-log", tracks: FIN, sort: 32 },
  { id: "fin-303", code: "FIN 303", title: "Crisis Room: supplier money", blurb: "A duplicate bill, goods never received, new bank details and an overpayment", milestone: 3, section: "crisis-room", tracks: FIN, sort: 33 },
  { id: "fin-304", code: "FIN 304", title: "Proving Ground: a supplier statement", blurb: "Reconcile a supplier statement and schedule what's due, held or queried", milestone: 3, section: "proving-ground", tracks: FIN, sort: 40 },
  { id: "fin-401", code: "FIN 401", title: "Month-end close", blurb: "Cut-off, every account reconciled, and the pack for the accountant", milestone: 4, section: "compass", tracks: FIN, sort: 40 },
  { id: "fin-402", code: "FIN 402", title: "Records, retention and unusual transactions", blurb: "What to keep, for how long, who may see it, and what doesn't look right", milestone: 4, section: "admin-log", tracks: FIN, sort: 41 },
  { id: "fin-403", code: "FIN 403", title: "Crisis Room: month-end", blurb: "A false paid status, a double entry and variances that don't explain themselves", milestone: 4, section: "crisis-room", tracks: FIN, sort: 42 },
  { id: "fin-404", code: "FIN 404", title: "Proving Ground: a month-end pack", blurb: "Submit a reconciled month with every exception explained", milestone: 4, section: "proving-ground", tracks: FIN, sort: 49 },

  // ---- Customer Service (roles outside daily operations, such as marketing; spec 17 Oct 2026 §24) ---------------
  { id: "cus-102", code: "CUS 102", title: "From a message to a lead", blurb: "Capturing an enquiry that reaches you anywhere, passing it on the same day, and consent for marketing", milestone: 1, section: "admin-log", tracks: CS, sort: 12 },
  { id: "cus-103", code: "CUS 103", title: "Crisis Room: first contact", blurb: "A health question, a price in a comment, an area we may not serve and a complaint in your messages", milestone: 1, section: "crisis-room", tracks: CS, sort: 13 },
  { id: "cus-202", code: "CUS 202", title: "How an order travels", blurb: "From yes to delivery for each kind of customer, and what the customer can be told at each step", milestone: 2, section: "admin-log", tracks: CS, sort: 22 },
  { id: "cus-203", code: "CUS 203", title: "Crisis Room: where's my order?", blurb: "Late, moved, the wrong water, a technician who didn't come, and a payment the customer says they made", milestone: 2, section: "crisis-room", tracks: CS, sort: 23 },
  { id: "cus-302", code: "CUS 302", title: "Complaints: taken, owned and closed", blurb: "The common complaints, who resolves each, recording them so nothing is lost, and closing them with the customer", milestone: 3, section: "admin-log", tracks: CS, sort: 33 },
  { id: "cus-303", code: "CUS 303", title: "Crisis Room: complaints that test you", blurb: "The same complaint again, \"your water made me ill\", a complaint about a colleague and one posted in public", milestone: 3, section: "crisis-room", tracks: CS, sort: 35 },
  { id: "cus-401", code: "CUS 401", title: "Representing the brand", blurb: "Claims that need proof, competitors, testimonials, photos, prices in public and personal information", milestone: 4, section: "compass", tracks: CS, sort: 40 },
  { id: "cus-402", code: "CUS 402", title: "Checking before it goes out", blurb: "A check for every post, advert, reply and email that speaks for Puriflow, and who approves what", milestone: 4, section: "admin-log", tracks: CS, sort: 41 },
  { id: "cus-403", code: "CUS 403", title: "Crisis Room: the brand under pressure", blurb: "A complaint going viral, a competitor's claim, a customer's health claim, a journalist and a request for free stock", milestone: 4, section: "crisis-room", tracks: CS, sort: 42 },

  // ---- Everyone (package 11 §A, §M; package 13) -----------------------------------------------------------------
  { id: "xrl-301", code: "XRL 301", title: "Working across departments", blurb: "Who owns each step, what passes between teams, and who decides the exceptions", milestone: 3, section: "compass", tracks: ALL, sort: 32 },
];

export const moduleById = (id: string) => MODULES.find((m) => m.id === id) ?? null;

/**
 * Who a lesson is for: the module's audience, narrowed by the lesson's own list if it has one. The list names tracks
 * ("technician, logistics") and/or leaves them out ("-logistics": everyone the module serves except drivers).
 */
export function lessonTracks(mod: ModuleDef, own: string[] | null): string[] {
  if (!own) return mod.tracks;
  const base = mod.tracks.includes("all") ? TRACKS.map((t) => t.id) : mod.tracks;
  const minus = own.filter((t) => t.startsWith("-")).map((t) => t.slice(1));
  const plus = own.filter((t) => !t.startsWith("-"));
  const list = plus.length ? plus.filter((t) => base.includes(t)) : base;
  const out = list.filter((t) => !minus.includes(t));
  return !minus.length && !plus.length ? mod.tracks : out;
}

/** Track ids a lesson's list names that don't exist. */
export const unknownTracks = (own: string[] | null) => (own ?? []).map((t) => t.replace(/^-/, "")).filter((t) => !TRACKS.some((x) => x.id === t));
