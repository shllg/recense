import { ISSUE_REFS } from "@recense/contract/rules";
// One to seven digits after a non-word character; `page#12`, `x/#12`, `a&#12` and `#012` stay text.
export const issueReference = new RegExp(
  String.raw`(?<![\w&/#])#([1-9]\d{0,${String(ISSUE_REFS.maxNumber).length - 1}})(?!\w)`,
  "g",
);
