import { createHash } from "node:crypto";
import { expect, test } from "vitest";
import type { HtmlElement, HtmlNode, HtmlRoot } from "./blocks.ts";
import { randomTermCase } from "./doc-terms.cases.ts";
import { docTermMatcher } from "./doc-terms.ts";
import { markTerms } from "./terms.ts";

// Recorded at d4ec61e, where the parity test proved the tree and regex matcher produced equal marks.
// Re-record the expected values when deliberately changing a matching rule.
type Entry = { term: string; aliases?: string[] };
type Child = HtmlElement["children"][number];

const c = (...codes: number[]) => String.fromCodePoint(...codes);
const text = (value: string): Child => ({ type: "text", value });
const element = (tagName: string, ...children: Child[]): HtmlElement => ({
  type: "element",
  tagName,
  properties: {},
  children,
});
const paragraphs = (...values: string[]): HtmlRoot => ({
  type: "root",
  children: values.map((value) => element("p", text(value))),
});

function show(node: HtmlNode): string {
  if (node.type === "text") return node.value;
  if (node.type === "root") return node.children.map(show).join("\n");
  if (node.type !== "element") throw new Error(`Unexpected node type ${node.type}`);
  const children = node.children.map(show).join("");
  const classes = node.properties.className;
  if (node.tagName === "span" && Array.isArray(classes) && classes.includes("recense-term")) {
    return `{{${node.properties.dataRecenseTerm}:${children}}}`;
  }
  return `<${node.tagName}>${children}</${node.tagName}>`;
}

function marked(entries: Entry[], tree: HtmlRoot) {
  markTerms()(tree, { data: { terms: docTermMatcher(entries, Number.MAX_SAFE_INTEGER) } });
  return show(tree);
}
const digest = (cases: string[]) => createHash("sha256").update(JSON.stringify(cases)).digest("hex");

const budget: Entry[] = [{ term: "budget", aliases: ["budget item", "allowance"] }, { term: "hub node" }];
test.each([
  [
    "case variants",
    budget,
    ["Budget BUDGET budget bUdGeT", "an ALLOWANCE, then Allowance"],
    ["<p>{{0:Budget}} BUDGET budget bUdGeT</p>", "<p>an ALLOWANCE, then Allowance</p>"],
  ],
  [
    "s and es suffixes",
    budget,
    ["budgets", "budgetes", "budgetS", "budgetES", "budgetEs", "budgetSs", "budgetesx"],
    [
      "<p>{{0:budgets}}</p>",
      "<p>budgetes</p>",
      "<p>budgetS</p>",
      "<p>budgetES</p>",
      "<p>budgetEs</p>",
      "<p>budgetSs</p>",
      "<p>budgetesx</p>",
    ],
  ],
  [
    "longest form first",
    budget,
    ["budget item", "the budget items, then budget", "budget ite", "budget  \t item!"],
    [
      "<p>{{0:budget item}}</p>",
      "<p>the budget items, then budget</p>",
      "<p>budget ite</p>",
      "<p>budget  \t item!</p>",
    ],
  ],
  [
    "whitespace runs",
    budget,
    ["hub node", "hub\tnode", "hub\nnode", `hub${c(0xa0)}node`, `hub${c(0x3000)}node`, `hub    ${c(0x2003)} node`],
    [
      "<p>{{1:hub node}}</p>",
      "<p>hub\tnode</p>",
      "<p>hub\nnode</p>",
      "<p>hub\u{a0}node</p>",
      "<p>hub\u{3000}node</p>",
      "<p>hub    \u{2003} node</p>",
    ],
  ],
  [
    "whitespace that is not a space",
    budget,
    [`hub${c(0x200b)}node`, "hubnode", `hub${c(0x180e)}node`, `hub${c(0xfeff)}node`],
    ["<p>hub\u{200b}node</p>", "<p>hubnode</p>", "<p>hub\u{180e}node</p>", "<p>{{1:hub\u{feff}node}}</p>"],
  ],
  [
    "entry seen twice",
    budget,
    ["budget budget budget item allowance allowance", "budgets"],
    ["<p>{{0:budget}} budget budget item allowance allowance</p>", "<p>budgets</p>"],
  ],
  [
    "word boundaries",
    budget,
    ["xbudget budgetx 1budget budget1 _budget budget_ budget-budget", `budget${c(0x301)} ${c(0x301)}budget`],
    [
      "<p>xbudget budgetx 1budget budget1 _budget budget_ {{0:budget}}-budget</p>",
      "<p>budget\u{301} \u{301}budget</p>",
    ],
  ],
  [
    "astral neighbours",
    budget,
    [
      `${c(0x1d49c)}budget budget${c(0x1d49c)}`,
      `${c(0x1f600)}budget`,
      `budget${c(0x1f600)}`,
      `budget${c(0x1f600)} budget`,
    ],
    [
      "<p>\u{1d49c}budget budget\u{1d49c}</p>",
      "<p>\u{1f600}{{0:budget}}</p>",
      "<p>budget\u{1f600}</p>",
      "<p>budget\u{1f600} budget</p>",
    ],
  ],
  [
    "text that is not NFC",
    [{ term: `Caf${c(0xe9)}`, aliases: [`r${c(0xe9)}sum${c(0xe9)}`] }],
    [`cafe${c(0x301)} Cafe${c(0x301)}s caf${c(0xe9)}`, `re${c(0x301)}sume${c(0x301)} r${c(0xe9)}sum${c(0xe9)}`],
    ["<p>{{0:cafe\u{301}}} Cafe\u{301}s caf\u{e9}</p>", "<p>re\u{301}sume\u{301} r\u{e9}sum\u{e9}</p>"],
  ],
  [
    "forms that are not NFC",
    [{ term: `Cafe${c(0x301)}` }, { term: `res${c(0x301)}` }],
    [`Caf${c(0xe9)} cafe${c(0x301)} ress${c(0x301)}`],
    ["<p>{{0:Caf\u{e9}}} cafe\u{301} ress\u{301}</p>"],
  ],
  [
    "regex metacharacters",
    [{ term: "C++", aliases: ["a.b", "(x)", "[y]", "a|b", "$z^", "\\w+"] }],
    ["C++ a.b (x) [y] a|b $z^ \\w+ aab", "C++s"],
    ["<p>{{0:C++}} a.b (x) [y] a|b $z^ \\w+ aab</p>", "<p>C++s</p>"],
  ],
  [
    "acronyms",
    [{ term: "API" }],
    ["API", "api", "APIs", "APIS", "APIes", "APIES", "Api", "an API", "apis"],
    [
      "<p>{{0:API}}</p>",
      "<p>api</p>",
      "<p>APIs</p>",
      "<p>APIS</p>",
      "<p>APIes</p>",
      "<p>APIES</p>",
      "<p>Api</p>",
      "<p>an API</p>",
      "<p>apis</p>",
    ],
  ],
  [
    "acronym and plain form",
    [{ term: "API" }, { term: "api key" }],
    ["api key", "API key", "API KEY", "apis"],
    ["<p>{{1:api key}}</p>", "<p>API key</p>", "<p>API KEY</p>", "<p>apis</p>"],
  ],
  [
    "acronym with a space",
    [{ term: "AB CD" }],
    ["AB CD", "ab cd", "AB  CD", "AB\tCDs", "AB cd"],
    ["<p>{{0:AB CD}}</p>", "<p>ab cd</p>", "<p>AB  CD</p>", "<p>AB\tCDs</p>", "<p>AB cd</p>"],
  ],
  [
    "overlapping forms",
    [{ term: "ab" }, { term: "abc" }, { term: "bcd" }, { term: "a b c d" }],
    ["abcd a b c d abc bcd ab"],
    ["<p>abcd {{3:a b c d}} {{1:abc}} {{2:bcd}} {{0:ab}}</p>"],
  ],
  [
    "ties keep the entry order",
    [{ term: "alpha" }, { term: "ALPHA", aliases: ["Alpha"] }],
    ["alpha Alpha ALPHA"],
    ["<p>{{0:alpha}} Alpha ALPHA</p>"],
  ],
  ["empty forms", [{ term: "  " }, { term: "hub", aliases: ["", " \t "] }], ["a hub"], ["<p>a {{1:hub}}</p>"]],
] satisfies [string, Entry[], string[], string[]][])("%s", (_name, entries, texts, expected) => {
  const result = marked(entries, paragraphs(...texts));
  expect(result).toBe(expected.join("\n"));
  expect(result).toContain("{{");
});

test("next to inline elements", () => {
  const tree: HtmlRoot = {
    type: "root",
    children: [
      element("p", text("budget"), element("em", text("s")), text(" and a "), element("b", text("budget")), text("ed")),
      element("p", element("em", text("hub")), text(" node"), text(" budget"), element("code", text(" budget"))),
      element("p", text("hub "), element("span", text("node")), text(" budget"), element("strong", text("x"))),
      element("p", text("x"), element("span", text("budget")), text("s")),
      element("p", text("budget"), element("br"), text("budget")),
    ],
  };
  const result = marked(budget, tree);
  expect(result).toBe(
    [
      "<p>budget<em>s</em> and a <b>budget</b>ed</p>",
      "<p><em>hub</em> node {{0:budget}}<code> budget</code></p>",
      "<p>hub <span>node</span> budget<strong>x</strong></p>",
      "<p>x<span>budget</span>s</p>",
      "<p>budget<br></br>budget</p>",
    ].join("\n"),
  );
  expect(result).toContain("{{");
});

// Characters whose case folding crosses scripts and lengths.
test.each([
  [["s", "S", c(0x17f)], "000c6901412fd5d43e8274fe92e997744759fd63c4943649def6af5a35c3c8b1"],
  [[c(0x3c2), c(0x3c3), c(0x3a3)], "cb5619b83651f7d56b5ecb8ddedf14c4c3afe39f64b90ba6bb6c8e2107857c83"],
  [[c(0x212a), "k", "K"], "c835dcede0fd384af93107713e448a770ac828f18bec66aeaddc2460c57bc068"],
  [[c(0xb5), c(0x3bc), c(0x39c)], "5de7d58daaf37d20b63277d8b3b635dcdd772d396860d7458b4110a115cf5f9c"],
  [[c(0xdf), c(0x1e9e)], "22de599f34ec59f0461ad88b112f594e77e83fae08632e5fd549a6b455ed5798"],
  [[c(0x130), c(0x131), "i", "I"], "eeec74d044852f06b104a7f181cc7fc46e1872368d44f3941271f37f4e222740"],
  [[c(0xab70), c(0x13a0)], "18af9c2d5fd8b94048f198c42e5816011221b16e0b9695e1fcbc22728b7564d6"],
  [[c(0x10428), c(0x10400)], "d525a73b064255a860b83c2bee6ecec308f8e8f7ef033eb0bf025dac7b27441b"],
  [[c(0x390), c(0x1fd3)], "eff070ef15b93efefd2c4e07119b9e63f92a9ce244708d7fde1e616aac6bf20b"],
  [[c(0x3b0), c(0x1fe3)], "a8e4e662a525958d1ca28974110068947e6feec73db5ae1b5fadbc26bce20339"],
  [[c(0xfb05), c(0xfb06)], "5bacc63bca2533f49c9616e6057205c4b2906d6e422547fbb50dfbaa83997328"],
] satisfies [string[], string][])("case folding for %j", (group, expected) => {
  const cases = group.map((form) => {
    const entries: Entry[] = [{ term: `x${form}y` }, { term: `${form}${form}` }, { term: form }];
    const tree = paragraphs(...group.map((other) => `x${other}y ${other}${other} ${other}s ${other}es ${other}ES`));
    return marked(entries, tree);
  });
  expect(digest(cases)).toBe(expected);
});

// Seeds 1 to 400 in 8 chunks, so no single test nears the default timeout under load. The generator, the
// pieces and the gaps live in doc-terms.cases.ts, which the bridge's step-parity test shares.
test.each([
  [1, "f496940bb4958b85401f8e69d273ff6617bd4f6d1dd20d302d3997c46bd2c9f2"],
  [51, "9412789ebc0506c1e8cb43da62107a7d495c695d4075b0895d9c33f8a9bd1d1a"],
  [101, "5b153057397a5488107937db06408434984b83cb9dea611439f1760ccc48b6e7"],
  [151, "d28d3d44fca03facbf4ada018a5c9b1a86a24ac85fb8ae431a7e4d8fae164877"],
  [201, "77d4bb06abc65628075f83b5518e931a2516914e5c895d4dd7d8f35b3f3169d9"],
  [251, "4645134d1fe06d9e9ff7ff32aac3ed455258a87da0bbfed7bda82bf742a71a21"],
  [301, "0062110f82f7cce1cbd2c50ecab2af4c1a8c44bdbea7cda6f7e3b45ce95403a7"],
  [351, "8b79255e7a907d16e411457efb3b2ea61ac3c3c1a14bb94a32afa89c04ec2faa"],
] satisfies [number, string][])("seeded glossaries and texts, seeds %i and the next 49", (first, expected) => {
  const cases = Array.from({ length: 50 }, (_, index) => {
    const { entries, values } = randomTermCase(first + index);
    return marked(entries, paragraphs(...values));
  });
  expect(digest(cases)).toBe(expected);
});
