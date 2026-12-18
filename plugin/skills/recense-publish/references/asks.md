# Ask the user questions

## What an Ask is

An Ask holds only questions. The user can answer each in turn or skip one to come back to it.
When they press Send, their answers reach the waiting agent as comments in a `go` hand-off.
An Ask has no Approve. Only the user ends it, by retiring it. The wait then returns
`closed` with reason `retired`.

## Write the set

Write one JSON file. Put it in the repository when it belongs there, otherwise in a folder the
user allowed as a doc root. Publish refuses other folders. Keep the same path for every round
of one Ask. The private folder for hand-offs serves a different purpose.

- Set `version` to `1`. The optional `intro` says what the answers decide.
  Put 1 to 50 questions in `questions`, in the order the user should see them.
- Give each question a unique `id`, a `prompt` and a `type`. Add `context` when it helps.
  A prompt fits on one nonblank line of at most 300 characters.
- Use `options` only with `one` and `many`. Both require 2 to 6 options, each with a distinct
  `id` and a nonblank, one-line `label` of at most 120 characters. At most one option per
  question may have `recommended: true`. Omit the field on the others.
- A `yes-no` question has built-in choices with ids `yes` and `no`. A `text` question takes a
  written answer. Omit `options` for both.
- Question and option ids match `^[a-z0-9][a-z0-9-]{0,63}$`. Use the same id for the same
  question or option across rounds.

The intro and each context can hold Markdown, up to 1 MiB each in UTF-8. The whole file fits
in 2 MiB. For help choosing a type and wording the prompts, read
[Questions](../../recense-review/references/writing.md#questions).

## A synthetic example

In the first round, the user is planning a weekly summary email. Save this as `questions.json`.

```json
{
  "version": 1,
  "intro": "Choose when the weekly summary goes out and what it includes.",
  "questions": [
    {
      "id": "send-day",
      "prompt": "Which day should the weekly summary go out?",
      "context": "Friday leaves time to act on open items before the weekend.",
      "type": "one",
      "options": [
        { "id": "friday", "label": "Friday", "recommended": true },
        { "id": "monday", "label": "Monday" }
      ]
    },
    {
      "id": "archived-items",
      "prompt": "Should the weekly summary include archived items?",
      "type": "yes-no"
    },
    {
      "id": "sections",
      "prompt": "Which sections should appear in the weekly summary?",
      "type": "many",
      "options": [
        { "id": "due", "label": "Due dates" },
        { "id": "new", "label": "New items" },
        { "id": "done", "label": "Completed items" }
      ]
    },
    {
      "id": "omit",
      "prompt": "What details should the weekly summary leave out?",
      "type": "text"
    }
  ]
}
```

## Publish

First create a private review folder as [Read the hand-off](../../recense-feedback/SKILL.md#read-the-hand-off)
says. Keep its literal path. Publish the questions file from its allowed location.

```sh
recense publish --questions <file> --title "<title>"
```

Stdout is the review URL alone. The review id is its last segment. Give the user the URL on its
own line. Pass every `recense:` note on stderr to the user.

A dispatched sub-agent, or an agent told "publish only", stops here. Return the review id,
the URL and the literal private folder path to the caller. Leave the wait to the caller.

## Wait

Follow [Publish the next revision and wait](../../recense-feedback/SKILL.md#publish-the-next-revision-and-wait).
Before waiting, check the private folder and its entries and handle any saved deliveries as
recense-feedback says. Pass `--save "<review-folder>"` with the literal path to the wait.
Use the bullet for your harness to start or resume the wait. Keep one wait running at a time.

Read each saved `go` and follow [Answers to questions](../../recense-feedback/SKILL.md#answers-to-questions).
Reply to each answered comment. Skipped questions stay available for a later round.

## Answers in a hand-off

Suppose the user picks Friday, adds a note about local time and chooses No on archived items.
The first comment's `answer` looks like this.

```json
{
  "questionId": "send-day",
  "prompt": "Which day should the weekly summary go out?",
  "type": "one",
  "choices": [{ "id": "friday", "label": "Friday" }],
  "note": "Use the reader's local time.",
  "line": "Friday. Note: Use the reader's local time."
}
```

Record Friday and the choice to leave out archived items in the plan. Reply to both comment ids.
The note settles whose clock to use. The send time still needs a decision.

## The next round

Write this set over the same file. Drop the two settled questions. A kept question whose
answer was sent on an earlier revision opens again. Carry the skipped questions with their
original ids. Give the follow-up about Friday a new id.

```json
{
  "version": 1,
  "intro": "Choose the contents of the Friday summary and its local send time.",
  "questions": [
    {
      "id": "sections",
      "prompt": "Which sections should appear in the weekly summary?",
      "type": "many",
      "options": [
        { "id": "due", "label": "Due dates" },
        { "id": "new", "label": "New items" },
        { "id": "done", "label": "Completed items" }
      ]
    },
    {
      "id": "omit",
      "prompt": "What details should the weekly summary leave out?",
      "type": "text"
    },
    {
      "id": "send-time",
      "prompt": "At what local time on Friday should the weekly summary go out?",
      "type": "text"
    }
  ]
}
```

Publish the revision to the same Ask.

```sh
recense publish --questions <same file> --review <review-id> --title "<title>"
```

Give the user the URL and continue the wait. When the topic changes, write a new file and
publish a fresh Ask with `--new`. Never reuse an id for a different question.
