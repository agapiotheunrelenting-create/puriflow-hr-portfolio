# Puriflow HR and Puriflow Academy

The people system for Puriflow, a water purification and bottled-water business in Gauteng, South Africa: recruitment
from the advert to the signed contract, the employee file, leave and pay, and the training app staff use on their
phones. Built to South African employment law (BCEA, UIF, SARS, POPIA) and used daily by the owner and HR.

> **Portfolio copy.** This repository is a snapshot of the code for sharing. The company's own content is not
> included (assessment question banks and model answers, interview packs, knowledge checks, Academy lessons, contract
> and letter templates), nor the internal documents and history. People's names, numbers and company details in the
> code and tests are demo values. The live system is deployed from a private repository.

## What it does

**Recruitment**
- Careers page and applications; CVs read by AI (Claude) into a profile, with the referees picked out.
- Timed online assessments per role, marked by rules and by AI with HR confirming; integrity checks.
- Structured interviews: scorecards, questions drawn from role packs and from the CV, a link for outside interviewers.
- Offers and the day-to-day probation agreement sent for e-signing; the candidate's stage moves by itself.

**Employees**
- The employee file with protected details (ID, bank, tax, address) encrypted at rest and shown only after unlocking.
- Contracts and letters made from Word templates (docxtemplater) as Word and PDF, kept in step with the file.
- E-signing through Puriflow Forms, signed copies filed back by their request id; a details link that fills the
  accountants' Employee Particulars form box by box.
- Onboarding and leaving checklists that tick themselves from the file; probation reviews; warnings and HR forms.
- Leave balances (BCEA), pay for a month not worked in full, final pay for a probation ended early, UIF and payslips.
- Reminders: probation and contract dates, documents that expire, unsigned links, SARS EMP201 and EMP501, COIDA.

**Elara, the assistant**: answers questions about candidates, staff and what's due through role-checked tools, reads
documents, drafts messages, and speaks (text to speech) in the Academy.

**Puriflow Academy** (`academy/`): lessons by role on the phone, quizzes, arcade games built on the lessons, Water
XP rewards, and a proving ground signed off by a supervisor; linked to HR for invites and leavers.

## How it is built

| Part | Technology |
|---|---|
| `server` | Node.js, Express, TypeScript, PostgreSQL (68 migrations), Zod, Anthropic SDK, docxtemplater, pdf-lib, pdfkit, Nodemailer, WebAuthn passkeys |
| `web` | React, TypeScript, Vite |
| `academy` | Its own server and React app, with Three.js (react-three-fiber) for the games |
| `shared` | The rules used by both sides: SA ID numbers, pay and UIF, leave, probation, messages, reminders |
| tests | node:test and Playwright: 618 tests across 52 files (they need the private content to run in full) |

## Running it locally

```bash
npm install
DATABASE_URL=postgres://postgres:pass@localhost:5432/puriflow_hr \
ADMIN_EMAIL=you@example.com ADMIN_PASSWORD=ChangeMe12345 npm run dev
```

AI features stay off until `ANTHROPIC_API_KEY` is set on the server; nothing is sent to an AI service without it.
