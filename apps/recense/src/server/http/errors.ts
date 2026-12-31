import { ERROR_STATUS, type ErrorCode, LIMITS } from "@recense/contract";
import type { NeedsYouRowReason } from "@recense/core";
import type { Context } from "hono";

const MESSAGES: Record<ErrorCode, string> = {
  internal: "An internal server error occurred.",
  unauthorized: "Authentication is required.",
  forbidden: "This operation is not permitted.",
  bad_host: "The host is not allowed.",
  bad_origin: "The origin is not allowed.",
  not_found: "The resource was not found.",
  unknown_review: "The review was not found.",
  unknown_intent_review: "The intent review was not found.",
  invalid_request: "The request is invalid.",
  invalid_target: "The target is invalid.",
  empty_send: "There is no feedback to send.",
  blob_mismatch: "The blob hash does not match.",
  blob_missing: "A required blob is missing.",
  wrong_origin: "The origin metadata is invalid.",
  stale_revision: "The revision is out of date.",
  comment_frozen: "The comment has already been sent.",
  unsent_comments: "Unsent comments remain.",
  instance_attached: "This machine is already attached. Revoke it in the hub's devices, or run recense detach on it.",
  review_moved: "The review has moved.",
  review_in_bin: "The review is in the bin.",
  review_retired: "The review is retired.",
  review_closed: "This review was retired or snoozed. Update recense to receive that result.",
  invalid_state: "The review is not in a state that allows this.",
  publish_conflict: "The review changed during publish. Try again.",
  too_large: "The request is too large.",
  range_not_satisfiable: "The requested byte range cannot be satisfied.",
  client_outdated: "The client needs an update.",
  rate_limited: "Code entry is temporarily locked.",
};
const DETAILS = {
  picks_changed: { code: "invalid_state", message: "The picks changed. Check them and try again." },
  invalid_code: { code: "not_found", message: "The code is unknown, expired, revoked or for another item." },
  contributor_limit: {
    code: "invalid_state",
    message: `A contributor can post at most ${LIMITS.contributorComments} comments.`,
  },
  item_contribution_limit: {
    code: "invalid_state",
    message: `An item can have at most ${LIMITS.itemContributorComments} contributor comments.`,
  },
  contributor_count_limit: {
    code: "invalid_state",
    message: `At most ${LIMITS.contributorsPerGrant} contributors can use one code.`,
  },
  grant_limit: {
    code: "invalid_state",
    message: `An item can have at most ${LIMITS.activeGrantsPerItem} active second-opinion codes.`,
  },
  grant_batch_limit: {
    code: "invalid_state",
    message: `This code has reached its limit of ${LIMITS.grantBatches} batches. Ask the owner for a new code.`,
  },
  own_intent_review: { code: "invalid_request", message: "a review cannot be its own intent review" },
  group_exists: { code: "invalid_state", message: "A group with this name exists." },
  group_limit: { code: "invalid_state", message: "You have the most groups allowed. Delete one first." },
  tag_exists: { code: "invalid_state", message: "A tag with this name exists." },
  view_exists: { code: "invalid_state", message: "A view with this name exists." },
  view_limit: { code: "invalid_state", message: `You can save at most ${LIMITS.savedViews} views. Delete one first.` },
  view_changed: { code: "stale_revision", message: "This view changed on another device." },
  tag_limit: { code: "invalid_state", message: `You can have at most ${LIMITS.tags} tags. Delete one first.` },
  agent_tag_limit: {
    code: "invalid_state",
    message: `Agents can create at most ${LIMITS.agentTags} tag names per owner.`,
  },
  machine_tag_limit: {
    code: "invalid_state",
    message: `A machine can create at most ${LIMITS.agentMachineTags} tag names.`,
  },
  agent_item_tag_limit: {
    code: "invalid_state",
    message: `An agent can add at most ${LIMITS.agentItemTags} tags to an item. Remove one first.`,
  },
  item_tag_limit: {
    code: "invalid_state",
    message: `A review or pub can carry at most ${LIMITS.itemTags} tags. Remove one first.`,
  },
  pin_limit: {
    code: "invalid_state",
    message: "You have the most pins allowed, pins in the bin included. Unpin one first.",
  },
  bin_changed: { code: "invalid_state", message: "The bin changed. Check it and try again." },
  pin_changed: { code: "invalid_state", message: "The pins changed. Check them and try again." },
  import_aborted: { code: "invalid_request", message: "The import was cancelled." },
  import_busy: { code: "rate_limited", message: "The server is busy importing; try again." },
  waiting_takes: { code: "rate_limited", message: "Too many waiting takes." },
  event_streams: { code: "rate_limited", message: "Too many open event streams." },
  publish_busy: { code: "rate_limited", message: "The server is busy publishing; try again." },
  contribution_busy: {
    code: "rate_limited",
    message: "Another second-opinion batch is running. Try again when it finishes.",
  },
  contribution_timeout: {
    code: "too_large",
    message: "Placing the batch timed out. Post fewer comments at a time.",
  },
  link_read_busy: { code: "rate_limited", message: "Too many queued link reads. Try again when one finishes." },
  link_read_timeout: { code: "too_large", message: "Reading the link timed out." },
  item_read_timeout: { code: "too_large", message: "Reading the item timed out." },
  download_busy: { code: "rate_limited", message: "A download is already building. Try again when it finishes." },
  publish_aborted: { code: "invalid_request", message: "The publish was cancelled." },
  writeup_blocks: { code: "too_large", message: "The writeup has too many blocks." },
  writeup_failed: { code: "invalid_request", message: "The writeup could not be rendered." },
  media_unlisted: { code: "invalid_request", message: "A writeup image path is not listed under media." },
  writeup_timeout: { code: "too_large", message: "The writeup rendering timed out." },
  placement_timeout: { code: "too_large", message: "The placement timed out." },
  placement_failed: { code: "invalid_request", message: "The comments could not be placed." },
} as const;
const NOTE_REASONS = {
  range: "the range must exist on a stored, unflagged file side.",
  unchanged: "the file's content does not change.",
  quote_missing: "the quote matches no lines on the note's side.",
  quote_ambiguous: "the quote matches more than one place; quote more lines.",
  quote_range: "the quote and the start and end name different lines.",
  timeout: "matching the note's quote or range took too long.",
} as const;
type NoteDetail = { kind: "agent_note"; path: string; index: number; reason: keyof typeof NOTE_REASONS };
type Detail =
  | { kind: "question_field"; field: string }
  | {
      kind: "needs_you_text";
      index: number;
      reason: NeedsYouRowReason | "repeats an earlier row";
    }
  | keyof typeof DETAILS
  | NoteDetail
  | { kind: "recording_signature" | "pdf_signature"; path: string };
export function agentNoteDetail(path: string, index: number, reason: NoteDetail["reason"] = "range"): NoteDetail {
  return { kind: "agent_note", path, index, reason };
}
function pathMessage(prefix: string, path: string, suffix: string): string {
  const budget = LIMITS.errorMessageChars - prefix.length - suffix.length;
  const half = Math.floor((budget - 1) / 2);
  const shown = path.length > budget ? `${path.slice(0, half)}…${path.slice(-half)}` : path;
  return `${prefix}${shown}${suffix}`.slice(0, LIMITS.errorMessageChars);
}
function detailMessage(code: ErrorCode, detail?: Detail): string {
  if (typeof detail === "object" && detail.kind === "needs_you_text")
    return `writeup.needsYou.${detail.index}.text ${detail.reason}.`;
  if (typeof detail === "object" && detail.kind === "question_field")
    return pathMessage("Invalid question set field ", detail.field, ".");
  if (typeof detail === "object" && detail.kind === "pdf_signature" && code === "invalid_request")
    return pathMessage("Invalid PDF signature in ", detail.path, ".");
  if (typeof detail === "object" && detail.kind === "recording_signature" && code === "invalid_request")
    return pathMessage("Invalid recording signature in ", detail.path, ".");
  if (
    typeof detail === "object" &&
    detail.kind === "agent_note" &&
    (code === "invalid_request" || code === "too_large")
  ) {
    return pathMessage(`Agent note ${detail.index} in `, detail.path, `: ${NOTE_REASONS[detail.reason]}`);
  }
  return typeof detail === "string" && DETAILS[detail]?.code === code ? DETAILS[detail].message : MESSAGES[code];
}
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly detail?: Detail;
  constructor(code: ErrorCode, detail?: Detail) {
    super(detailMessage(code, detail));
    this.code = code;
    this.detail = detail;
  }
}
export function errorBody(code: ErrorCode, detail?: Detail) {
  return {
    error: { code, message: detailMessage(code, detail) },
  };
}
export function errorResponse(c: Context, code: ErrorCode, detail?: Detail) {
  return c.json(errorBody(code, detail), ERROR_STATUS[code]);
}
