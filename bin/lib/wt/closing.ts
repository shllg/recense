// Find which issues a PR body or squash message would close.
// github.ts runs GitHub's own closing check.
import { htmlEntityNames, legacyEntities, legacyEntityNames, namedEntities } from "./entities.ts";
import { originRepository } from "./issues.ts";
import type { Repo } from "./repo.ts";
import { issueFromBranch, NUMERIC_BRANCH, WtError, worktreeIssue } from "./validate.ts";

const MARKS = "[*_~]{0,3}";
const REPOSITORY = "[a-z0-9_.-]+/[a-z0-9_.-]+";
const GITHUB_URL = String.raw`(?:https?://(?:www\.)?|www\.)github\.com/`;
const ISSUE_URL = `${GITHUB_URL}${REPOSITORY}/issues/[0-9]+(?![A-Za-z0-9])/?`;
const REFERENCE_PARTS = new RegExp(
  `^${MARKS}(?:(#)|(GH-)|(${REPOSITORY})#|${GITHUB_URL}(${REPOSITORY})/issues/)([0-9]+)/?${MARKS}$`,
  "iu",
);
const CLOSING_WORDS = ["close", "closes", "closed", "fix", "fixes", "fixed", "resolve", "resolves", "resolved"];
const KEYWORD = `(?<![A-Za-z0-9])(?:${CLOSING_WORDS.join("|")})(?![A-Za-z0-9])`;
interface ClosingOperand {
  end: number;
  reference: RegExpExecArray | null;
  indirect: boolean;
  ranges: [number, number][];
}

/** Pair delimiters once; malformed or nested links must not make us repeatedly search a suffix. */
function closingDelimiters(text: string, escapedParentheses = false): Map<number, number> {
  const ends = new Map<number, number>();
  const squares: number[] = [];
  const parentheses: number[] = [];
  // For each offset and quote state, remember the next unquoted >. This also handles
  // a valid anchor after unrelated malformed HTML without rescanning tag-sized suffixes.
  const plain = new Int32Array(text.length + 1).fill(-1);
  const single = new Int32Array(text.length + 1).fill(-1);
  const double = new Int32Array(text.length + 1).fill(-1);
  for (let i = text.length - 1; i >= 0; i--) {
    const char = text[i];
    const outside = plain[i + 1] ?? -1;
    const inSingle = single[i + 1] ?? -1;
    const inDouble = double[i + 1] ?? -1;
    plain[i] = char === ">" ? i : char === "'" ? inSingle : char === '"' ? inDouble : outside;
    single[i] = char === "'" ? outside : inSingle;
    double[i] = char === '"' ? outside : inDouble;
  }
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i] ?? "";
    const angleEnd = plain[i + 1] ?? -1;
    if (char === "<" && angleEnd !== -1) ends.set(i, angleEnd);
    if (char === "[") squares.push(i);
    const pairParenthesis = !escapedParentheses || !escaped;
    if (char === "(" && pairParenthesis) parentheses.push(i);
    const stack = char === "]" ? squares : char === ")" && pairParenthesis ? parentheses : null;
    if (stack) {
      const start = stack.pop();
      if (start !== undefined) ends.set(start, i);
    }
    escaped = char === "\\" && !escaped;
  }
  return ends;
}

/** Strip inline markup without repeatedly searching nested links or quoted HTML tags. */
function closingWithoutMarkup(text: string, dropReferences: boolean): string {
  // Definition-shaped lines and reference labels may be literal. Scan both choices.
  if (dropReferences) text = text.replace(/^[ \t]{0,3}\[[^\]\r\n]+\]:[^\r\n]*/gmu, "");
  // A backslash-escaped parenthesis belongs to the destination, not its delimiters.
  const ends = closingDelimiters(text, true);
  const plain: string[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text.startsWith("<!--", i)) {
      const end = text.indexOf("-->", i + 4);
      if (end === -1) break;
      // Skip the whole comment, so every searched character is visited at most once.
      i = end + 2;
      continue;
    }
    const char = text[i] as string;
    const tagEnd = char === "<" ? ends.get(i) : undefined;
    const destinationEnd =
      char === "]" && (text[i + 1] === "(" || (dropReferences && text[i + 1] === "[")) ? ends.get(i + 1) : undefined;
    if (tagEnd !== undefined) i = tagEnd;
    else if (destinationEnd !== undefined) i = destinationEnd;
    else if (!"*_~`[]".includes(char)) {
      plain.push(char);
    }
  }
  return plain.join("");
}

function closingReference(text: string): RegExpExecArray | null {
  const value = text.trim();
  return REFERENCE_PARTS.exec(value.startsWith("<") && value.endsWith(">") ? value.slice(1, -1).trim() : value);
}

/** Read one operand at a known position; charge field scans even when raw keywords nest links. */
function closingOperand(
  text: string,
  at: number,
  ends: Map<number, number>,
  plain: Map<number, ClosingOperand>,
  inspect: (size: number) => void,
): ClosingOperand | null {
  const end = ends.get(at);
  if (text[at] === "[" && end !== undefined) {
    const destinationEnd = ends.get(end + 1);
    if (text[end + 1] === "[" && destinationEnd !== undefined)
      return { end: destinationEnd + 1, reference: null, indirect: true, ranges: [] };
    if (text[end + 1] === "(" && destinationEnd !== undefined) {
      inspect(destinationEnd - at);
      const label = closingReference(text.slice(at + 1, end));
      const destination = closingReference(text.slice(end + 2, destinationEnd));
      return {
        end: destinationEnd + 1,
        reference: label ?? (destination?.[4] !== undefined ? destination : null),
        indirect: false,
        ranges: [
          [at + 1, end],
          [end + 2, destinationEnd],
        ],
      };
    }
  }
  if (text[at] === "<" && end !== undefined) {
    if (/^a$/iu.test(text[at + 1] ?? "") && (at + 2 === end || /\s/u.test(text[at + 2] ?? ""))) {
      inspect(end - at);
      const contents = text.slice(at + 1, end);
      const ranges: [number, number][] = [];
      for (const href of contents.matchAll(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/giu)) {
        const start = at + 1 + href.index + href[0].indexOf("=") + 1;
        // Include the attribute quotes and whitespace; the reference index scans the entire range.
        ranges.push([start, at + 1 + href.index + href[0].length]);
      }
      return { end: end + 1, reference: null, indirect: false, ranges };
    }
    const url = new RegExp(`${ISSUE_URL}>`, "iyu");
    url.lastIndex = at + 1;
    const match = url.exec(text);
    if (match && at + match[0].length === end)
      return {
        end: end + 1,
        reference: REFERENCE_PARTS.exec(text.slice(at + 1, end)),
        indirect: false,
        ranges: [[at + 1, end]],
      };
  }
  return plain.get(at) ?? null;
}

/** Prefix sums allow every consumed label/destination to be checked, even when ranges overlap. */
function closingReferenceIndex(text: string, own: (ref: RegExpExecArray) => boolean) {
  const plain = new Map<number, ClosingOperand>();
  const like = new Set<number>();
  const bareWords = new Set<number>();
  const any = new Uint32Array(text.length + 1);
  const bad = new Uint32Array(text.length + 1);
  const explicit = new Uint32Array(text.length + 1);
  const qualified: { at: number; ref: RegExpExecArray }[] = [];
  // Repeated number signs and Unicode dashes are ambiguous references, never accepted own refs.
  // Try a hash run only at its start; retrying at every hash would be quadratic without trailing digits.
  const tokens =
    /(?<!#)#+\s*[0-9]+\/?|GH\p{Dash_Punctuation}[0-9]+\/?|(?:https?:\/\/(?:www\.)?|www\.)?github\.com\/[a-z0-9_.-]+\/[a-z0-9_.-]+\/issues\/[0-9]+\/?/giu;
  for (const token of text.matchAll(tokens)) {
    let start = token.index;
    let bareWord = false;
    if (token[0].startsWith("#")) {
      let i = start;
      while (i > 0 && /[a-z0-9_.-]/iu.test(text[i - 1] ?? "")) i--;
      if (i < start && text[i - 1] === "/") {
        const slash = --i;
        while (i > 0 && /[a-z0-9_.-]/iu.test(text[i - 1] ?? "")) i--;
        if (i < slash) start = i;
      } else if (i < start) {
        start = i;
        bareWord = true;
      }
    }
    const ref = REFERENCE_PARTS.exec(text.slice(start, token.index + token[0].length));
    const end = token.index + token[0].length;
    const digitEnd = end - Number(token[0].endsWith("/"));
    const complete = !/[a-z0-9]/iu.test(text[digitEnd] ?? "");
    like.add(start);
    like.add(token.index);
    // A bare word#n is ambiguous after a keyword, but is not a qualified issue reference.
    if (bareWord && !ref) bareWords.add(start);
    if (ref && complete) plain.set(start, { end, reference: ref, indirect: false, ranges: [] });
    // Underscores can be emphasis or part of a repository name. The main prefix consumes
    // at most three; index those alternatives once instead of probing a suffix per keyword.
    for (let offset = start; text[offset] === "_"; ) {
      offset++;
      like.add(offset);
      if (bareWord && !ref) bareWords.add(offset);
      if (complete && offset - start <= 3) {
        const reference = REFERENCE_PARTS.exec(text.slice(offset, end));
        if (reference) plain.set(offset, { end, reference, indirect: false, ranges: [] });
      }
    }
    any[token.index + 1] = 1;
    if (!ref || ref[2] !== undefined || !complete) bad[token.index + 1] = 1;
    else if (ref[3] !== undefined || ref[4] !== undefined) {
      explicit[token.index + 1] = 1;
      qualified.push({ at: token.index, ref });
    } else if (!own(ref)) bad[token.index + 1] = 1;
  }
  for (let i = 1; i <= text.length; i++) {
    any[i] = (any[i] ?? 0) + (any[i - 1] ?? 0);
    bad[i] = (bad[i] ?? 0) + (bad[i - 1] ?? 0);
    explicit[i] = (explicit[i] ?? 0) + (explicit[i - 1] ?? 0);
  }
  let foreign: Uint32Array | undefined;
  return {
    plain,
    like,
    bareWords,
    any: (start: number, end: number) => (any[end] ?? 0) > (any[start] ?? 0),
    bad: (start: number, end: number) => {
      if ((bad[end] ?? 0) > (bad[start] ?? 0)) return true;
      if ((explicit[end] ?? 0) === (explicit[start] ?? 0)) return false;
      // Resolve origin only when a consumed field actually contains a qualified reference.
      if (!foreign) {
        foreign = new Uint32Array(text.length + 1);
        for (const { at, ref } of qualified) if (!own(ref)) foreign[at + 1] = 1;
        for (let i = 1; i <= text.length; i++) foreign[i] = (foreign[i] ?? 0) + (foreign[i - 1] ?? 0);
      }
      return (foreign[end] ?? 0) > (foreign[start] ?? 0);
    },
  };
}

function closingPosition(text: string, at: number, afterReference: boolean): { at: number; joined: boolean } {
  let colon = false;
  let joined = false;
  while (at < text.length) {
    const char = String.fromCodePoint(text.codePointAt(at) as number);
    // Leave link openers for closingOperand; skip them only if they do not form a link.
    if (
      /[\s*_~`\\\p{Quotation_Mark}\p{Default_Ignorable_Code_Point}-]/u.test(char) ||
      (afterReference && /[,;&\])>]/u.test(char))
    ) {
      if (afterReference && /[,;&]/u.test(char)) joined = true;
      at += char.length;
    } else if (!afterReference && !colon && char === ":") {
      colon = true;
      at++;
    } else if (afterReference && /^(?:and|or)(?![a-z0-9])/iu.test(text.slice(at))) {
      joined = true;
      at += /^and/iu.test(text.slice(at)) ? 3 : 2;
    } else break;
  }
  return { at, joined };
}

const maxLegacyName = Math.max(...[...legacyEntityNames].map((name) => name.length));

/** Decode once; HTML also accepts legacy names and numeric references with unbounded digits and no semicolon. */
export function decodeClosingReferences(body: string, legacy = false): string {
  return body.replace(
    legacy
      ? /&#(?:([0-9]+)|[xX]([0-9a-fA-F]+));?|&([A-Za-z][A-Za-z0-9]*)(;?)/gu
      : /&#(?:([0-9]{1,7})|[xX]([0-9a-fA-F]{1,6}));|&([A-Za-z][A-Za-z0-9]*)(;?)/gu,
    (reference, decimal, hex, name: string | undefined, semicolon: string | undefined) => {
      if (name !== undefined) {
        if (semicolon && htmlEntityNames.has(name)) return namedEntities[name] ?? "\ufffd";
        if (legacy) {
          // Browser text uses the longest legacy prefix, even in an otherwise unknown name.
          // Bound probes by the longest known name, not by an untrusted token's length.
          for (let end = Math.min(name.length, maxLegacyName); end > 0; end--) {
            const prefix = name.slice(0, end);
            if (legacyEntityNames.has(prefix))
              return (legacyEntities[prefix] ?? "\ufffd") + name.slice(end) + (semicolon ?? "");
          }
        }
        return reference;
      }
      // Keep invalid-code-point handling in both readings; CommonMark keeps its digit/semicolon rules.
      const code = Number.parseInt(decimal ?? hex, decimal === undefined ? 16 : 10);
      return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff)
        ? String.fromCodePoint(code)
        : "\ufffd";
    },
  );
}

function normalizeClosingText(decoded: string): string {
  // Unicode canonical reordering can be quadratic on a long, out-of-order combining-mark run.
  // Decompose only one code point at a time until the run bound is known to hold.
  const compatibilityMarks = new Map<string, boolean>();
  let marks = 0;
  for (const point of decoded) {
    let mark = /\p{M}/u.test(point);
    if (!mark) {
      let compatible = compatibilityMarks.get(point);
      if (compatible === undefined) {
        compatible = /^\p{M}/u.test(point.normalize("NFKD"));
        compatibilityMarks.set(point, compatible);
      }
      mark = compatible;
    }
    marks = mark ? marks + 1 : 0;
    if (marks > 32) throw new WtError(2, "Text contains more than 32 consecutive combining marks.");
  }
  return decoded.normalize("NFKC");
}

/**
 * closingGuard is an early warning that runs before GitHub sees the text. It is not the boundary:
 * GitHub's own closing set (githubClosingGuard, closingIssuesReferences) is authoritative and runs
 * right before every merge, pinned to the head. Renderer differences in a PR body that the readings
 * miss are caught there. The squash message is guarded only by these readings (as written, decoded
 * and stripped of markup): GitHub reads it as plain text at merge time, and no API reports its
 * closing set beforehand, so the extra readings only make the guard stricter. Keep the readings cheap
 * and conservative; do not model CommonMark or HTML in full.
 */
export function closingGuard(repo: Repo, branch: string, body: string, requireOwn = true): void {
  const branchIssue = issueFromBranch(branch);
  const metadata = worktreeIssue(repo.callerTop ?? repo.mainRoot);
  if (NUMERIC_BRANCH.test(branch) && (branchIssue === null || metadata !== branchIssue))
    throw new WtError(2, "Worktree issue does not match the branch. Use spawn --issue to register an issue worktree.");
  const issue = metadata === branchIssue ? branchIssue : null;
  const normalized = new Map<string, string>();
  const normalize = (text: string): string => {
    let result = normalized.get(text);
    if (result === undefined) {
      result = normalizeClosingText(text);
      normalized.set(text, result);
    }
    return result;
  };
  const decoded = normalize(decodeClosingReferences(body));
  const html = normalize(decodeClosingReferences(body, true));
  const seen = new Set<string>();
  const scan = (text: string, own = false) => {
    text = text.replace(/\p{White_Space}/gu, " ");
    if (seen.has(text)) return;
    seen.add(text);
    scanClosingText(repo, issue, text, own);
  };
  // The required own-issue instruction still comes from the CommonMark reading.
  scan(decoded, requireOwn);
  // Commit text is literal; neither decoding nor normalization may erase its closing instructions.
  scan(body);
  scan(html);
  for (const source of new Set([body, decoded, html])) {
    for (const dropReferences of [false, true]) {
      const stripped = closingWithoutMarkup(source, dropReferences);
      // Strip raw markup before decoding, as well as stripping already-decoded markup.
      if (source === body) {
        scan(normalize(decodeClosingReferences(stripped)));
        scan(normalize(decodeClosingReferences(stripped, true)));
      }
      if (source === decoded || source === html) scan(stripped);
    }
  }
}

function scanClosingText(repo: Repo, issue: number | null, text: string, requireOwn: boolean): void {
  let origin: string | undefined;
  const own = (match: RegExpExecArray): boolean => {
    if (issue === null) return false;
    const explicit = match[3] ?? match[4];
    if (explicit !== undefined && origin === undefined) {
      origin = originRepository(repo).nameWithOwner.toLowerCase();
    }
    return (explicit === undefined || explicit.toLowerCase() === origin) && match[5] === String(issue);
  };
  const ends = closingDelimiters(text);
  const index = closingReferenceIndex(text, own);
  const operands = new Map<number, ClosingOperand | null>();
  let remaining = text.length * 4;
  const inspect = (size: number) => {
    // Raw keywords must all be checked, but nested operands can repeatedly cover the same fields.
    // Bound total field inspection by input size; ordinary links and reference chains have no length cap.
    remaining -= size;
    if (remaining < 0) throw new WtError(2, "Too many overlapping closing links. Reword the text.");
  };
  const read = (at: number): ClosingOperand | null => {
    if (!operands.has(at)) operands.set(at, closingOperand(text, at, ends, index.plain, inspect));
    return operands.get(at) ?? null;
  };
  const main: ClosingOperand[] = [];
  const pending: number[] = [];
  const prefix = new RegExp(`${MARKS}(?:\\s*${MARKS}:${MARKS})?\\s+${MARKS}`, "yu");
  // A consumed link never covers raw keywords: commit messages can close issues inside attributes too.
  for (const keyword of text.matchAll(new RegExp(KEYWORD, "giu"))) {
    const after = keyword.index + keyword[0].length;
    prefix.lastIndex = after;
    const match = prefix.exec(text);
    const operand = match ? read(after + match[0].length) : null;
    if (operand?.reference) {
      main.push(operand);
    } else {
      pending.push(after);
    }
  }
  if (issue === null && main.length) throw new WtError(2, "Only issue branches may close issues.");
  if (
    issue !== null &&
    requireOwn &&
    !main.some((operand) => operand.reference && own(operand.reference) && operand.reference[2] === undefined)
  )
    throw new WtError(2, `The PR body must close issue #${issue}: add "Closes #${issue}".`);
  if (main.some((operand) => operand.reference && !own(operand.reference)))
    throw new WtError(2, `The PR text must not close an issue other than #${issue}.`);
  const refuse = (): never => {
    throw new WtError(
      2,
      "Text after a closing keyword looks like an issue reference. Reword it or close only this branch's issue.",
    );
  };
  const check = (operand: ClosingOperand) => {
    if (operand.indirect || operand.ranges.some(([start, end]) => index.bad(start, end))) refuse();
    if (operand.reference && (operand.reference[2] !== undefined || !own(operand.reference))) refuse();
  };
  const visited = new Set<number>();
  const scan = (start: number, chain: boolean) => {
    let at = start;
    let joined = false;
    while (at < text.length) {
      const position = closingPosition(text, at, chain);
      at = position.at;
      joined ||= position.joined;
      if (visited.has(at)) return;
      visited.add(at);
      const operand = read(at);
      if (operand) {
        check(operand);
        if (!chain && !operand.reference && operand.ranges.some(([start, end]) => index.any(start, end))) {
          // An HTML anchor with an own-issue href is safe, but does not supply the required body instruction.
          if (text[at] !== "<") refuse();
        }
        if (!operand.reference) return;
        at = operand.end;
        chain = true;
        joined = false;
      } else if (text[at] === "[" || text[at] === "(" || text[at] === "<") at++;
      else {
        // Ordinary word fragments after a completed reference do not extend its closing instruction.
        // Keep the fail-closed check directly after a keyword or an explicit list separator.
        if (chain && !joined && index.bareWords.has(at)) return;
        if (index.like.has(at)) refuse();
        return;
      }
    }
  };
  for (const operand of main) {
    check(operand);
    scan(operand.end, true);
  }
  for (const at of pending) scan(at, false);
}
