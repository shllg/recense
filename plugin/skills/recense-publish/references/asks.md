# Ask the user questions

## What an Ask is

An Ask holds only questions. The user can answer each in turn or skip one to come back to it.
When they press Send, their answers reach the waiting agent as comments in a `go` hand-off.
An Ask has no Approve. Only the user ends it, by retiring it. Each `go` sent before retirement
still arrives first; then the wait returns `closed` with reason `retired`.
Use `--keep-retired` for follow-up rounds so a retired Ask stays retired.

## Write the set

Give each Ask one JSON file named for its topic. Choose a name no other Ask uses and keep its
path for every round. Put it in the repository when it belongs there, otherwise in a folder
the user allowed as a doc root. Publish refuses other folders. The private folder holds hand-offs.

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

In the first round, the user is planning a weekly summary email. Save this as `weekly-summary-questions.json`.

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
recense publish --questions <file> --new --title "<title>"
```

`--new` keeps Asks that share a path apart, and later rounds name the review with `--review`.
When publish prints `source is outside the allowed doc roots`, stop and ask the user to run `recense config add docRoots <folder>` for that folder, or to move the doc into the repository. Never run `recense config` or edit recense's configuration yourself.

Stdout is the review URL alone. The review id is its last segment. Give the user the URL on its
own line. Pass every `recense:` note on stderr to the user.

A dispatched sub-agent, or an agent told "publish only", stops here. Return the review id,
the URL and the literal paths of both the private review folder and the questions file.
The caller waits for answers and writes the next round over that file.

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

Record Friday in the plan. The note settles whose clock to use. Reply to the `send-day` comment
with `held` because the send time still needs a decision in round two. Once the plan records
that the summary leaves out archived items, reply to the `archived-items` comment with `fixed`.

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
recense publish --questions <same file> --review <review-id> --keep-retired --title "<title>"
```

If publish refuses `--keep-retired` itself, stop and give the user its error line. Never drop
the flag unless the user asks.

If publish says the review is retired, the Ask stays retired. Record the delivery as
recense-feedback says and keep waiting: reply to each `go` that still arrives, with no new round.
When the wait returns `closed`, tell the user and name the questions file that holds the
unpublished round. Publish again without `--keep-retired` only when the user asks.

Give the user the URL and continue the wait. When the topic changes, name a new file for that
topic and publish a fresh Ask with `--new`. Never reuse an id for a different question.
