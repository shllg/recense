import { expect, test } from "vitest";
import { docsKey, normalizeRemote, projectKey, projectRemoteKey, reviewKey } from "./key.ts";
import { remoteToRepoUrl } from "./repo-url.ts";

test("keys distinguish worktrees, branches, instances and concatenation boundaries", () => {
  expect(reviewKey("one", "/tmp/a", "main")).toBe(reviewKey("one", "/tmp/a", "main"));
  expect(reviewKey("one", "/tmp/a", "main")).not.toBe(reviewKey("one", "/tmp/b", "main"));
  expect(docsKey("ab", "c")).not.toBe(docsKey("a", "bc"));
  expect(docsKey("one", "plan")).toMatch(/^[a-f0-9]{64}$/);
  expect(projectKey("Synthetic")).toMatch(/^[a-f0-9]{64}$/);
  expect(projectKey("Synthetic")).not.toBe(projectKey("synthetic"));
  expect(projectKey("Synthetic")).not.toBe(docsKey("project", "Synthetic"));
  expect(normalizeRemote("HTTPS://user:password@EXAMPLE.TEST/org/repo.git/")).toBe("https://example.test/org/repo");
  expect(normalizeRemote("git@EXAMPLE.TEST:org/repo.git")).toBe("ssh://example.test/org/repo");
  expect(() => normalizeRemote("https://credential@")).toThrow("invalid origin URL");
});

test.each([
  "git@github.com:acme/widgets.git",
  "github.com:acme/widgets.git",
  "git@github.com:acme/widgets.git?from=https://example.com/#test",
  "ssh://git@github.com:22/acme/widgets",
  "git://github.com/acme/widgets.git",
  "git+ssh://git@GitHub.com/acme/widgets.git/",
  "ssh+git://github.com:2222/acme/widgets",
  "https://github.com/acme/widgets/",
  "HTTP://user:password@GITHUB.COM:8080/acme/widgets.git///?source=test#branch",
])("project keys match across transports for %s", (remote) => {
  expect(projectRemoteKey(remote)).toBe("github.com/acme/widgets");
});

test("project keys keep path case, nested groups and all but one trailing .git", () => {
  expect(projectRemoteKey("git@EXAMPLE.COM:Acme/Group/Widgets.git.git")).toBe("example.com/Acme/Group/Widgets.git");
});

test.each([
  ["git@127.1:/acme/widgets.git", "127.0.0.1"],
  ["git@127.1:acme/widgets.git", "127.0.0.1"],
  ["ssh://git@127.1/acme/widgets.git", "127.0.0.1"],
  ["git@%65xample.com:/acme/widgets.git", "example.com"],
  ["git@example.com:/acme/widgets.git", "example.com"],
  ["ssh://git@exämple.com/acme/widgets.git", "xn--exmple-cua.com"],
  ["git@[2001:DB8::1]:/acme/widgets.git", "[2001:db8::1]"],
])("project keys use the HTTPS hostname for %s", (remote, host) => {
  expect(projectRemoteKey(remote)).toBe(`${host}/acme/widgets`);
});

test.each([
  "",
  "/tmp/widgets",
  "./widgets",
  "../widgets",
  "acme/widgets",
  "C:/widgets",
  "file:/tmp/widgets",
  "file:///tmp/widgets",
  "ftp://example.com/widgets",
  "https:///acme/widgets",
  "https:/acme/widgets",
  "ssh://git@/acme/widgets",
  "ssh://git@%2Fexample.com/acme/widgets.git",
  "ssh://example.com:99999/acme/widgets",
  "ssh:///widgets",
  "https://example.com",
  "ssh://example.com/",
  "git@host:.git",
  "https://example.com/a/../b",
  "git@example.com:./widgets",
  "https://example.com/a/%2e%2e/b",
  " https://example.com/one",
  "git@example.com:acme/wid gets",
  "https://example.com/a\tb",
  "ssh://example.com/one\n",
  "https://example.com/a\u007fb",
  "https://example.com/a\\b",
])("unusable project origin %j has no key", (remote) => {
  expect(projectRemoteKey(remote)).toBeUndefined();
});

test.each([
  "https://example.com/acme/widgets",
  "  https://example.com/acme/widgets.git/\n",
  "https://example.com/acme/./widgets.git",
  "git@EXAMPLE.com:acme/widgets.git",
  "example.com:acme/widgets",
  "ssh://git@example.com:2222/acme/widgets.git",
  "git://example.com/acme/widgets",
  "https://example.com:8443/acme/widgets",
])("every remote with a derived repoUrl has the key of its https form: %j", (remote) => {
  const web = remoteToRepoUrl(remote);
  expect(web).not.toBeNull();
  expect(projectRemoteKey(remote)).toBe("example.com/acme/widgets");
  expect(projectRemoteKey(web ?? "")).toBe(projectRemoteKey(remote));
});

test("a long run of slashes is trimmed in linear time", () => {
  const slashes = "/".repeat(200_000);
  expect(projectRemoteKey(`https://example.com/acme/widgets${slashes}x`)).toBeUndefined();
  expect(remoteToRepoUrl(`https://example.com/acme/widgets${slashes}x`)).toBeNull();
  expect(projectRemoteKey(`ssh://example.com/acme/widgets${slashes}`)).toBe("example.com/acme/widgets");
});
