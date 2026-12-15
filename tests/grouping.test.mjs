// What labels say, and the grouping and ordering of data.js, without Herdr: `node tests/grouping.test.mjs`.
// data.js imports `exec` from "herdr", which only exists inside the app, so the test loads a
// copy with that import removed.
import { readFileSync, writeFileSync, mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import assert from "assert/strict";

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, "../mod/data.js"), "utf8").replace(/^import \{ exec \} from "herdr";$/m, "const exec = null;");
const copy = join(mkdtempSync(join(tmpdir(), "herdr-issues-")), "data.mjs");
writeFileSync(copy, source);
const { grouped, forAgent, search, sorted, classify, priorityOf, typeOf, areaOf, isBlockedLabel, priorityLabel, priorityLevels } = await import(copy);

// Priority labels in the spellings repositories use, mapped to 0 (most urgent) to 3.
const priorities = {
  "priority:P1": 1, "P1": 1, "p0": 0, "P1: High": 1, "priority-2": 2, "priority: high": 1, "prio:low": 3,
  "priority/critical-urgent": 0, "priority/important-soon": 1, "priority/important-longterm": 2, "priority/backlog": 3,
  "high priority": 1, "Low-Priority": 3, "P4": 3,
  "p2p": null, "priority": null, "phase 1": null, "bug": null, "urgent": null,
};
for (const [name, level] of Object.entries(priorities)) assert.equal(priorityOf(name), level, name);

assert.equal(typeOf("type:Bug"), "Bug");
assert.equal(typeOf("kind/feature"), "feature");
assert.equal(typeOf("enhancement"), "enhancement");
assert.equal(typeOf("balance"), null);         // a repository's own word stays a plain label
assert.equal(areaOf("area:ui"), "ui");
assert.equal(areaOf("component/api"), "api");
assert.equal(areaOf("scope: docs"), "docs");
assert.equal(areaOf("areas"), null);

for (const name of ["blocked", "Blocked", "blocked: upstream", "blocked/design", "blocked (legal)", "blocked by upstream", "blocked-upstream", "blocked_on_release", "status: blocked",
  "Status/Blocked", "state:blocked", "S-blocked", "status: blocked: upstream"]) assert.ok(isBlockedLabel(name), name);
for (const name of ["unblocked", "status: unblocked", "not blocked", "blocker", "priority: blocker", "blocking", "blocked users", "blockedlist", "blocked-only", "area:blocked", "bug"]) assert.ok(!isBlockedLabel(name), name);

// The most urgent of several priority labels wins; a GitHub issue type wins over type labels.
assert.deepEqual(classify(["P2", "priority: high", "area:ui", "component:ui", "bug"]), { priority: 1, areas: ["ui"], types: ["bug"] });
assert.deepEqual(classify(["bug"], "Task"), { priority: null, areas: [], types: ["Task"] });

// Setting a priority uses the repository's own label; a repository with none gets all four levels.
const label = name => ({ name, color: "#000000" });
assert.equal(priorityLabel(1, [label("bug"), label("high priority")]).name, "high priority");
assert.equal(priorityLabel(3, [label("P4"), label("P3")]).name, "P3");
assert.equal(priorityLabel(0, [label("high priority")]), null);
assert.deepEqual(priorityLevels([label("high priority"), label("low priority"), label("bug")]), [1, 3]);
assert.deepEqual(priorityLevels([label("bug")]), [0, 1, 2, 3]);

const issue = (number, names, extra = {}) => ({
  number, title: `t${number}`, updated: number, labels: names.map(label), names,
  ...classify(names, extra.issueType ?? null), blockedBy: [], blocking: [], sub: null, ...extra,
});
const issues = [
  issue(1, ["bug", "priority:P1", "area:ui"]),
  issue(2, ["type:feature", "area:ui", "component:raids"], { blockedBy: [{ number: 1 }] }),
  issue(3, ["enhancement", "needs-decision"], { sub: { total: 2, completed: 1 } }),
  issue(4, ["P1", "release"], { issueType: "Feature", blocking: [{ number: 2 }] }),
  issue(5, ["documentation", "low priority"], { sub: { total: 1, completed: 1 } }),
];
const shape = view => grouped(view, issues).map(g => [g.title, g.issues.map(i => i.number)]);

// Within P1, release work that blocks others beats a bug; unranked issues come last, newest first.
assert.deepEqual(shape("priority"), [["P1 · High", [4, 1]], ["P3 · Low", [5]], ["No priority", [3, 2]]]);
// Flow uses only GitHub's relations: an open sub-issue holds its parent; `needs-decision` means nothing.
assert.deepEqual(shape("flow"), [["Ready to start", [4, 1, 5]], ["Waiting on sub-issues", [3]], ["Waiting on other issues", [2]]]);
{
  // A label marks an issue as blocked only where no open issue does, and goes before open sub-issues.
  const list = [issue(1, ["blocked: upstream"]), issue(2, ["blocked"], { blockedBy: [{ number: 4 }] }), issue(3, ["S-blocked"], { sub: { total: 2, completed: 1 } }), issue(4, ["unblocked"])];
  assert.deepEqual(grouped("flow", list).map(g => [g.title, g.issues.map(i => i.number)]),
    [["Ready to start", [4]], ["Waiting on other issues", [2]], ["Marked as blocked", [3, 1]]]);
}
// An issue with two areas shows in both; the prefix is dropped from the title.
assert.deepEqual(shape("area"), [["raids", [2]], ["ui", [1, 2]], ["No area", [4, 5, 3]]]);
// Types in the usual order; the issue type "Feature" and the label `type:feature` are one group, titled as first seen.
assert.deepEqual(shape("type"), [["bug", [1]], ["feature", [4, 2]], ["enhancement", [3]], ["documentation", [5]]]);
assert.deepEqual(sorted(issues).map(i => i.number), [4, 1, 5, 3, 2]);
// For an agent: what the issue says, without control characters that a terminal would act on.
{
  const i = { number: 7, title: "Fix it", url: "https://github.com/me/a/issues/7", body: "One\r\n\tTwo 한글 👍" };
  assert.equal(forAgent("me/a", i), "GitHub issue me/a#7: Fix it\nhttps://github.com/me/a/issues/7\n\nOne\n\tTwo 한글 👍");
  assert.equal(forAgent("me/a", { ...i, body: "" }), "GitHub issue me/a#7: Fix it\nhttps://github.com/me/a/issues/7\n\n(No description.)");
  assert.ok(!/[\u001b\u009b\u0003]/.test(forAgent("me/a", { ...i, title: "a\u001b[201~b", body: "x\u001b[201~\u0003y\u009b201~" })));
}

// Search: every word must match, in the title, a label, the issue type, an assignee or the start of the number.
{
  const mk = (number, title, names, assignees = [], issueType = null) => ({ number, title, names, assignees, issueType });
  const list = [mk(12, "Cache the tiles", ["good first issue", "area:ui"], ["Robin"]), mk(120, "Fix the 12 hour clock", ["bug"]), mk(3, "Say hello to robin", [], ["noor"], "Feature")];
  const found = text => search(list, text).map(i => i.number);
  for (const [text, want] of [["", [12, 120, 3]], ["  ", [12, 120, 3]], ["TILES", [12]], ["12", [12, 120]], ["#12", [12]], ["#1", [12, 120]], ["#120", [120]], ["hour", [120]],
    ["good first", [12]], ["area:ui", [12]], ["feature", [3]], ["robin", [12, 3]], ["@robin", [12]], ["robin hello", [3]], ["bug tiles", []], ["#3", [3]], ["20", []]]) {
    assert.deepEqual(found(text), want, `search "${text}"`);
  }
}

console.log("PASS grouping");
