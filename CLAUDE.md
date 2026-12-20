# Puriflow HR portfolio

## Screen text (owner's rule, 12 Oct 2026; applies to every Puriflow system)

People don't have time to read. Keep the screens quiet.

- No grey helper text that states the obvious, describes what a screen is for, or repeats what a label or button already says.
- No page subtitles that explain the page.
- Keep a line only when it prevents a mistake or is essential: a legal rule, a consequence that can't be undone, a format an input needs. Then one short line.
- Empty states: a short title. Add a sentence only when the next step isn't obvious.
- Prefer one clear next step (a button) over instructions.

## Definition of done (owner's standard, 3 Nov 2026; non-negotiable)

- "Done" means verified on the owner's screen with live data and tested end to end. A build, a visible page, a database field or an earlier statement is not done.
- No partial credit: an item is working only when it is fully integrated and fully tested end to end; otherwise it is MISSING, saying what is built and what is left.
- Permitted statuses only: VERIFIED WORKING · MISSING · BUILT BUT INCORRECT · REGRESSION · BLOCKED BY EXTERNAL DEPENDENCY · REQUIRES OWNER DECISION (plus UNVERIFIED for a test that could not be run).
- The quality control protocol, the requirements register and the open-items register live in the Puriflow-Ops repo (docs/PURIFLOW_QUALITY_CONTROL_PROTOCOL.md, docs/requirements-register.md, docs/open-items.md) and apply here.

## Research before design (owner, 22 Nov 2026; applies to every Puriflow system)

- Before designing or changing a screen or workflow, research what leading field-service, water-treatment, rental, inventory and POS systems use. Confirm each idea fits Puriflow's own rules and data, and name the sources.
- When a source cannot be reached, say so with the host name.

## Owner decisions as a checklist (owner, 25 Nov 2026; applies to every Puriflow system)

- Every open owner decision is asked as a checklist (options, the recommended one first) before the work it affects goes on.

## Continue without reminders (owner, 5 Dec 2026; applies to every Puriflow session)

- Keep working through open and queued work without waiting to be told. Stop only for something the owner must confirm.
- Rules that need the owner's go still need it: live corrections, deleting or overwriting records, deploys.

## Standing instructions, 20 December 2026 (owner; applies to every Puriflow system)

Full record: docs/orchestrator/DECISIONS-2026-12-20.md in the Puriflow-Ops repo.

- **OWN-20DEC-01.** The owner's words: "Nothing is verified unless I see it with my own eyes, and unless it has been approved and planned before it's built." No mistakes; proper stages every time. VERIFIED WORKING only after the owner has seen it on screen.
- **OWN-20DEC-02.** Link everything that can be built at the same time and ship it at once: one combined release, no separate releases per lane. This supersedes every earlier "release without asking" or "release when review passes" permission.
- **OWN-20DEC-03.** L-R4 is released first, on its own. It is the one exception to 02.
- **OWN-20DEC-04.** Mockups for the owner's sign-off come first, built from the current handoff standards and never from old mockups or old text. Then the package is finished and verified. Then the call-out screens are built to the approved mockups.
- **OWN-20DEC-05.** The combined field package:
  - 1C + 1D;
  - 2T + 2T-2;
  - 2D with its history;
  - CO-BUG-01 (both cases);
  - the technician-screen defects in the 18 Dec video;
  - RECON-1126, 1B and DA-HEADER-48;
  - the extras ticked on 20 Dec (DEC-005, DEC-006).
- **OWN-20DEC-06.** Old sessions are not resumed. Fresh Sonnet builders do the work. A fresh read-only reviewer that did not write the change checks each candidate, and a security reviewer joins where money or permissions change.
- **OWN-20DEC-07.** The 18 Dec video is the only video.
- **OWN-20DEC-08.** Cloudflare integration is part of the security work (SEC-01) and is never dropped. Live edge changes go through a test deployment first, with a written rollback and the owner's go.
- **OWN-20DEC-09.** Builders and models (owner, 20 Dec): Sonnet is the builder. A session building something complex may run on Opus, at high or medium effort only. Any higher effort or model needs the owner's yes first.
- **OWN-20DEC-10.** Reviews and debugging (owner, 20 Dec): independent reviews and debugging are done by Opus: the orchestrator itself, or read-only Opus agents it runs and checks. Never by the Sonnet that built the change.

**Which source governs, in order:**
1. The owner's newest instruction.
2. This CLAUDE.md, and the Ops CLAUDE.md for every Puriflow system.
3. The 20 Dec master handoff and current matrix.
4. The 12 Dec consolidated spec.
