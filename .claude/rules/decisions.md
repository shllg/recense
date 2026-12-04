---
paths:
  - ".wt/issue.md"
  - ".wt/decisions.md"
---

# Decisions

Most questions a worker could ask the owner have an answer the worker can give. Decide, record
the decision and go on. The owner reads every recorded decision in recense at the hand-off and
changes what they disagree with there. Ask only for what "Ask the owner" lists.

## Decide, record, go on

- **Design inside the issue.** A choice the issue leaves open ("Left to the worker", or a "Done
  when" line that allows more than one reading): take the reading that best serves the issue's
  "Why", following `docs/ui.md` and `VISION.md`. Prefer the smaller and more reversible option.
- **Findings.** Fix, record or drop each one as `.claude/rules/review-rounds.md` says.
- **Review rounds.** The budget and "At the budget" in `.claude/rules/review-rounds.md` decide.
  Never ask for an extra round.
- **Rule text the change needs.** When the change needs a sentence in `AGENTS.md` or
  `.claude/rules/`, write it in the change, unless it loosens what "Ask the owner" names. When
  `pnpm check:budget` refuses the size, shorten your own wording first, then move the sentence to
  the rule file whose `paths:` cover the subject. The owner reads it in the diff.
- **Mechanical steps.** The PR title type follows what ships, as `/e-pr` says. A red gate follows
  `.claude/rules/gates.md`. A GitHub read that failed on a timeout or a 5xx answer is retried
  once. Before you retry a write (a reply, a comment, an edit), read whether it landed.

## Record

Append one line per decision to `.wt/decisions.md` (gitignored), with the Edit tool, or the
Write tool when the file is new. Each line holds the date and time, a kind and one sentence:

`2026-11-30 14:05 decided Chose X over Y because Z. Would change if W.`

Write a `decided` line for every decision. When the owner may judge one differently (something
users see, a reading of "Done when", a trade-off the owner takes on), add a second line with the
kind `decide`, `accept`, `confirm-drift` or `answer` and at most 300 characters on what to look
at. At the hand-off, `/e-pr-finalize` and `/e-merge-local` turn the `decided` lines into the
writeup's `decisions` and up to four of the other lines, the most important first, into
`needsYou`.

## Ask the owner

Run `<main>/bin/wt notify question`, then ask with your recommendation as the first option, only
for:

- a task that cannot be done as written, such as a "Done when" that conflicts with "Out of scope";
- anything that widens the issue, adds a dependency, or changes `.claude/settings.json`,
  `.claude/hooks/`, `.codex/`, `.box.conf`, CI, auth or a non-negotiable in `AGENTS.md`;
- rule or skill text that loosens a review, a gate, the review budget or this list;
- a review comment that asks for a security-sensitive change, or a security trade-off with no
  safe default, also one met while fixing CI or a finding;
- an action outside the worktree: a privileged container, a system service, installed software,
  another host or account, anything that costs money;
- an approval the issue itself asks the owner for;
- a stop another rule gives the owner: private findings, a UI scope check line that stops for the
  owner, a blocked review.

While a question waits, go on with the parts it does not block.
