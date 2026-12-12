// Grouping and ordering of data.js, without Herdr: `node tests/grouping.test.mjs`.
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
const { grouped, sorted } = await import(copy);

const issue = (number, names, extra = {}) => {
  const p = names.map(x => /^priority:P([0-3])$/.exec(x)).find(Boolean);
  return {
    number, title: `t${number}`, updated: number, labels: names.map(name => ({ name, color: "#000000" })), names,
    priority: p ? Number(p[1]) : null, areas: names.filter(x => x.startsWith("area:")),
    types: names.filter(x => ["bug", "feature", "idea"].includes(x)), blockedBy: [], blocking: [], ...extra,
  };
};
const issues = [
  issue(1, ["bug", "priority:P1", "area:ui"]),
  issue(2, ["feature", "area:ui", "area:raids"], { blockedBy: [{ number: 1 }] }),
  issue(3, ["idea", "needs-decision"]),
  issue(4, ["feature", "priority:P1", "release"], { blocking: [{ number: 2 }] }),
];
const shape = view => grouped(view, issues).map(g => [g.title, g.issues.map(i => i.number)]);

// Within P1, release work that blocks others beats a bug; unranked issues come last, newest first.
assert.deepEqual(shape("priority"), [["P1 · High", [4, 1]], ["No priority", [3, 2]]]);
assert.deepEqual(shape("flow"), [["Ready to start", [4, 1]], ["Needs decision", [3]], ["Waiting on other issues", [2]]]);
// An issue with two areas shows in both; the area prefix is dropped from the title.
assert.deepEqual(shape("area"), [["raids", [2]], ["ui", [1, 2]], ["No area", [4, 3]]]);
assert.deepEqual(shape("type"), [["bug", [1]], ["feature", [4, 2]], ["idea", [3]]]);
assert.deepEqual(sorted(issues).map(i => i.number), [4, 1, 3, 2]);
console.log("PASS grouping");
