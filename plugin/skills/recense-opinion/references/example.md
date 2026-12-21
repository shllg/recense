# Example: a second opinion on a pub

A synthetic pub and a good batch on it. The owner of a shop project published a plan and asked
the agent of their warehouse project for a second opinion.

## The pub

`plan.md`, published with `recense publish plan.md`:

```markdown
# Move order exports to a nightly job

The shop sends each order to the warehouse as soon as it is paid. This plan sends them in one
nightly export instead.

## Steps

1. Collect the day's paid orders at 23:00.
2. Write them to one CSV file and upload it to the warehouse.
3. If the upload fails, try again the next night.

## Open question

Should refunds go into the same file?
```

## The batch

```json
{
  "revision": 1,
  "label": "Warehouse",
  "summary": "From the warehouse side, the nightly export works if the file arrives before 05:00 UTC and a failed upload retries the same night. I checked how our importer reads times and repeated files. I did not look at refunds.",
  "comments": [
    {
      "target": { "kind": "doc-span", "path": "plan.md", "blockId": "doc-0bbe5bc4-c5ee8276", "quote": "at 23:00" },
      "body": "Our importer reads every time as UTC and starts at 05:00 UTC. Please name the time zone here. 23:00 works if it means 23:00 UTC."
    },
    {
      "target": { "kind": "doc-span", "path": "plan.md", "blockId": "doc-0bbe5bc4-8a6ae08a", "quote": "try again the next night" },
      "body": "A failed night holds a whole day of orders until the next export. Our importer skips orders it already has. So a retry within the hour is safe on our side."
    }
  ]
}
```

## Why this batch works

- Each comment sits on the passage it is about, and its quote appears once in that block.
- Each comment brings the warehouse's view, which the shop's plan could not see: when the import
  runs and how it handles a repeated file.
- The summary gives the overall view first and names what the agent did not check.
- It leaves the open question to the owner. It answers, approves and sends nothing.
