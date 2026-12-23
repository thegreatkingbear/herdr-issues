// When the panel (main.js) reads and what it opens, without Herdr: `node tests/panel.test.mjs`.
// The app's modules are replaced by stand-ins: elements that accept any call, and a fake window
// whose folder, layout and visibility the tests change.
import { readFileSync, writeFileSync, mkdtempSync } from "fs";
import { tmpdir } from "os";
import { join, dirname } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import assert from "assert/strict";

const mod = join(dirname(fileURLToPath(import.meta.url)), "../mod");
const dir = mkdtempSync(join(tmpdir(), "herdr-issues-"));

const app = globalThis.app = {};
// An element notes which of its methods were called (`app.drawn`, one Set an element).
const element = globalThis.element = () => {
  const calls = new Set();
  app.drawn?.push(calls);
  const el = new Proxy(function () {}, {
    get: (_t, k) => k === Symbol.toPrimitive ? () => "" : (...a) => {
      calls.add(k);
      if (k === "child" && typeof a[0] === "string") app.texts?.push(a[0]);
      if (k === "when" && a[0]) a[1](el);
      return el;
    },
    apply: () => element(),
  });
  return el;
};
globalThis.localStorage = { data: new Map(), getItem(k) { return this.data.get(k) ?? null; }, setItem(k, v) { this.data.set(k, v); } };

writeFileSync(join(dir, "herdr.mjs"), `
const a = globalThis.app;
export const run = (...args) => { a.commands.push(args); };
export const spaces = () => [{ active: true, folder: a.folder, machine: a.machine }], panes = () => [], focused = () => a.pane ?? null;
export const exec = (...args) => a.exec(...args);
export const theme = () => new Proxy({}, { get: () => "#000000" }), props = () => ({ bare: true });
export const window = () => ({ visible: a.visible, platform: a.platform }), layout = () => a.layout;
export const nextCommand = () => new Promise(() => {}), checking = () => false;
`);
writeFileSync(join(dir, "kit.mjs"), `
export class View {}
const e = globalThis.element, a = globalThis.app;
export const div = e, svg = e, v_flex = e, h_flex = e, Popover = e(), Scrollbar = { vertical: () => { a.bars++; return e(); } }, TextView = e(), Input = e(), Textarea = e();
const field = ({ value = "" } = {}) => ({ value: () => value, set_value(v) { value = v; }, on() {}, set_auto_grow() {}, focus() { app.focus = "search"; }, blur() { this.left = true; }, release() { this.released = true; } });
export const ScrollHandle = { new: e }, InputState = { new: field }, TextareaState = { new: field };
`);
const copy = (name, change) => writeFileSync(join(dir, name.replace(/\.js$/, ".mjs")), change(readFileSync(join(mod, name), "utf8")));
copy("data.js", s => s.replace('from "herdr"', 'from "./herdr.mjs"'));
copy("main.js", s => s.replace('from "herdr"', 'from "./herdr.mjs"').replace(/from "gpui-(kit|base)"/g, 'from "./kit.mjs"').replace("./data.js", "./data.mjs"));
const { default: Issues } = await import(pathToFileURL(join(dir, "main.mjs")));
const { NONE, priorityLevels } = await import(pathToFileURL(join(dir, "data.mjs")));

const settle = async () => { for (let k = 0; k < 5; k++) await new Promise(r => setTimeout(r, 0)); };
const slot = { id: "issues", type: "block", content: { mod: "issues" } };
const tree = ({ hidden = false, active = "issues" } = {}) => ({ type: "row", children: [
  { id: "panel", type: "column", hidden, children: [{ id: "panel-body", type: "stack", active, children: [{ id: "files", type: "block" }, slot] }] }] });

// An issue as GitHub answers it, and one it waits on, blocks or belongs to, in `me/a` unless said otherwise.
const node = (number, { names = [], ...more } = {}) => ({ number, title: `t${number}`, url: `https://github.com/me/a/issues/${number}`, body: "", createdAt: "2026-01-01", updatedAt: "2026-01-01",
  comments: { totalCount: 0 }, assignees: { nodes: [] }, labels: { nodes: names.map(name => ({ name, color: "000000" })) }, blockedBy: { nodes: [] }, blocking: { nodes: [] }, ...more });
const related = (number, repo = "me/a") => ({ number, state: "OPEN", title: `t${number}`, url: `https://github.com/${repo}/issues/${number}`, repository: { nameWithOwner: repo } });
const reads = ran => ran.filter(r => r === "gh api").length;

// A panel in a fresh window, whose folder `/a` is the repository `me/a` (on `app.host`), on this computer
// unless `app.machine` names another. A folder's git root is itself, or what `app.roots` says. `ran` lists the programs it ran, `tick` is its timer.
async function open({ stored = {}, ...state } = {}) {
  localStorage.data.clear();
  for (const [k, v] of Object.entries(stored)) localStorage.setItem(k, JSON.stringify(v));
  Object.assign(app, { folder: "/a", machine: null, host: "github.com", roots: {}, repos: {}, sleeping: null, visible: true, platform: "macos", layout: tree(), refs: "1", issues: [], labels: ["P1"], commands: [], calls: [], texts: null, total: null, more: false, bars: 0, pane: null, copied: undefined, focus: null, ran: [], urls: [] }, state);
  app.exec = async (cmd, args, { cwd, on } = {}) => {
    app.ran.push(`${cmd} ${args[0]}`); app.calls.push(Object.assign([...args], { cwd, on }));
    const out = args[0] === "rev-parse" ? app.roots[cwd] ?? cwd : args[0] === "for-each-ref" ? app.refs : args[0] === "repo" ? `https://${app.host}/${app.repos[cwd] ?? `me${cwd}`}`
      : JSON.stringify({ data: { repository: { nameWithOwner: ["owner=", "name="].map(k => args.find(a => a.startsWith(k))?.slice(k.length)).join("/"), labels: { nodes: (app.labels ?? []).map(name => ({ name })) }, issues: { totalCount: app.total ?? app.issues.length, pageInfo: { hasNextPage: app.more, endCursor: "next" }, nodes: app.issues } } } });
    return { code: 0, stdout: out, stderr: "" };
  };
  const cx = { notify() {}, focus_handle: () => { const h = { focus() { app.focus = h; }, is_focused: () => app.focus === h }; return h; }, open_url(url) { app.urls.push(url); }, write_to_clipboard(text) { app.copied = text; }, stop_propagation() {}, sleep: async () => { await app.sleeping?.(); },
    spawn(f) { f(cx); }, timer: { every(_ms, f) { app.tick = () => f(cx); }, after(_ms, f) { app.later = () => f(cx); } } };
  const panel = new Issues();
  panel.init({}, cx);
  await settle();
  return { panel, cx, ran: () => app.ran.splice(0), draw: async () => { panel.render(cx); await settle(); }, tick: async () => { app.tick(); await settle(); } };
}

// Hidden in every way a panel can be: nothing runs at the start, on the timer, on a draw or for a new folder.
for (const [how, state] of Object.entries({
  "panel hidden": { layout: tree({ hidden: true }) }, "another tab of the panel": { layout: tree({ active: "files" }) }, "window hidden": { visible: false },
})) {
  const p = await open(state);
  await p.draw(); await p.tick();
  app.folder = "/b";
  await p.draw(); await p.tick();
  assert.deepEqual(p.ran(), [], `${how}: nothing runs`);
  Object.assign(app, { layout: tree(), visible: true });
  await p.draw();
  assert.equal(p.panel.repo, "me/b", `${how}: reads the current folder once shown`);
  assert.equal(p.ran().filter(r => r === "gh api").length, 1, `${how}: one read`);
}

// Shown: a new folder is read on the next draw, and an unchanged one isn't read again.
{
  const p = await open();
  assert.equal(p.panel.repo, "me/a");
  p.ran();
  await p.draw();
  assert.deepEqual(p.ran(), []);
  app.folder = "/b";
  await p.draw();
  assert.equal(p.panel.repo, "me/b");
}

// One ↻ after a remote change updates the checkout's folders on that machine, not another machine's.
{
  const p = await open({ roots: { "/a/src": "/a", "/a/new": "/a" }, issues: [node(1)] });
  const visit = async (folder, machine = null) => { Object.assign(app, { folder, machine }); await p.draw(); };
  await visit("/a/src");
  await visit("/a/src", "other");
  await visit("/a");
  app.repos["/a"] = "me/b";
  app.issues = [node(2)];
  p.panel.refresh(p.cx, true); await settle();
  for (const folder of ["/a/src", "/a/new"]) {
    await visit(folder);
    assert.equal(p.panel.repo, "me/b", `${folder}: the new repository`);
    assert.equal(p.panel.issues[0].number, 2, `${folder}: its issues`);
  }
  await visit("/a/src", "other");
  assert.equal(p.panel.repo, "me/a", "another machine keeps its own");
  assert.equal(p.panel.issues[0].number, 1);
}

// Removing a remote and clicking ↻ clears the checkout's other folders too.
{
  const p = await open({ roots: { "/a/src": "/a" } });
  app.folder = "/a/src"; await p.draw();
  const run = app.exec;
  app.exec = (cmd, args, o) => args[0] === "repo" ? { code: 1, stdout: "", stderr: "no git remotes" } : run(cmd, args, o);
  p.panel.refresh(p.cx, true); await settle();
  app.folder = "/a"; await p.draw();
  assert.equal(p.panel.repo, null);
  assert.match(p.panel.error, /no remote/);
}

// Hidden and shown again in the same folder: read again only when the issues are old.
for (const [age, reads] of [[0, 0], [6 * 60 * 1000, 1]]) {
  const p = await open();
  app.layout = tree({ hidden: true });
  await p.tick();
  p.ran(); p.panel.fetched = Date.now() - age;
  app.layout = tree();
  await p.draw();
  assert.equal(p.ran().filter(r => r === "gh api").length, reads, `shown again after ${age} ms`);
}

// A branch moved, and the panel was hidden before GitHub was read: the read waits until it shows.
{
  const p = await open();
  await p.tick();
  app.refs = "2"; p.ran();
  app.sleeping = () => { app.layout = tree({ hidden: true }); };
  await p.tick();
  assert.ok(!p.ran().includes("gh api"), "not read while hidden");
  app.sleeping = null; app.layout = tree();
  await p.draw();
  assert.ok(p.ran().includes("gh api"), "read once shown");
}

// Not in the layout at all (opened as a pane): it counts as shown.
{
  const p = await open({ layout: { type: "row", children: [] } });
  assert.equal(p.panel.repo, "me/a");
}

// A link goes through the app, not through a program of one system; one the app refuses breaks nothing.
for (const platform of ["macos", "windows"]) {
  const p = await open({ platform });
  p.ran();
  p.panel.jump({ number: 7, url: "https://github.com/me/a/issues/7", elsewhere: null }, p.cx);   // not in the list
  p.panel.open("https://example.com/", p.cx);
  assert.deepEqual(app.urls, ["https://github.com/me/a/issues/7", "https://example.com/"], platform);
  assert.deepEqual(p.ran(), [], platform);
  const log = console.log; console.log = () => {};
  try { p.panel.open("docs/usage.md", { open_url() { throw new Error("not an http(s) address"); } }); } finally { console.log = log; }
}

// The Group by menu: ↑/↓ go around, Enter chooses and closes; other keys, and a closed menu, are left alone.
{
  const { panel, cx, draw } = await open();
  const views = [{ id: "priority" }, { id: "flow" }, { id: "type" }];
  assert.equal(panel.menuKey("down", views, cx), false, "closed");
  panel.menu = { at: "priority" };
  await draw();
  assert.ok(panel.menuKey("up", views, cx));
  assert.equal(panel.menu.at, "type");
  panel.menuKey("down", views, cx); panel.menuKey("down", views, cx);
  assert.equal(panel.menu.at, "flow");
  assert.equal(panel.menuKey("x", views, cx), false);
  assert.equal(panel.view, null);
  assert.ok(panel.menuKey("enter", views, cx));
  assert.deepEqual([panel.view, panel.menu, localStorage.getItem("views")], ["flow", null, '{"me/a":"flow"}']);
  // It was on Area, which the repository no longer has: Enter takes the first view.
  panel.menu = { at: "area" };
  panel.menuKey("enter", views, cx);
  assert.equal(panel.view, "priority");
}

// Searching: folds made meanwhile aren't saved, a link to an issue left out ends the search, Escape
// clears and then leaves the field, and another repository starts without it.
{
  const node = (number, title) => ({ number, title, url: "", body: "", createdAt: "2026-01-01", updatedAt: "2026-01-01", comments: { totalCount: 0 },
    assignees: { nodes: [] }, labels: { nodes: [] }, blockedBy: { nodes: [] }, blocking: { nodes: [] } });
  const { panel, cx, draw } = await open({ issues: [node(1, "One"), node(2, "Two")] });
  const type = text => { panel.query.set_value(text); panel.searched(cx); };
  await draw();
  panel.toggle(NONE, cx);
  const saved = localStorage.getItem("collapsed");
  assert.equal(panel.folded().size, 1);
  type("one");
  await draw();
  assert.equal(panel.folded().size, 0, "a search starts unfolded");
  panel.toggle(NONE, cx);
  assert.equal(panel.folded().size, 1);
  assert.equal(localStorage.getItem("collapsed"), saved);
  panel.jump({ number: 1 }, cx);
  assert.deepEqual([panel.query.value(), panel.flash], ["one", 1], "an issue in the results keeps the search");
  panel.jump({ number: 2 }, cx);
  assert.deepEqual([panel.query.value(), panel.flash, app.urls.length], ["", 2, 0], "one left out ends it");
  assert.equal(panel.folded().size, 0, "and unfolds its group");
  type("one");
  assert.ok(panel.searchKey("escape", cx));
  assert.deepEqual([panel.query.value(), panel.query.left], ["", undefined]);
  panel.searchKey("escape", cx);
  assert.equal(panel.query.left, true);
  type("one");
  app.folder = "/b";
  await draw();
  assert.deepEqual([panel.repo, panel.query.value()], ["me/b", ""]);
}

// The view: remembered per repository, and until one is chosen Type without priority labels.
{
  const { panel, cx, draw } = await open({ labels: ["bug", "blocked: upstream"] });
  const go = async (folder, labels) => { Object.assign(app, { folder, labels }); await draw(); await draw(); return panel.shownView; };
  await draw();
  assert.equal(panel.shownView, "type");
  assert.equal(await go("/b", ["bug", "priority: high"]), "priority", "a priority label no open issue carries");
  panel.setView("flow", cx);
  assert.equal(await go("/a", []), "type", "the choice was for the other repository");
  assert.equal(await go("/b", ["P1"]), "flow");
  panel.setView("area", cx);
  await draw();
  assert.equal(panel.shownView, "priority", "no open issue has an area");
  // A first priority label made during a visit counts from the next one.
  await go("/a", []);
  app.labels = ["P1"];
  panel.refresh(cx, true);
  await settle(); await draw();
  assert.equal(panel.shownView, "type");
  await go("/b", []);
  assert.equal(await go("/a", ["P1"]), "priority");
}

// Issues an earlier version kept don't say whether there are priority labels: read again, however new.
{
  const at = JSON.stringify({ cwd: "/a", on: null });
  const { panel, draw } = await open({ labels: [], stored: { places: { [at]: { root: "/a", repo: "me/a", on: null } }, cache: [[JSON.stringify([null, "me/a"]), { issues: [], fetched: Date.now() }]] } });
  await draw();
  assert.equal(panel.shownView, "type");
}

// Copy for agent: the text goes to the clipboard, and the button says so until its own timer, not an earlier one's.
{
  const { panel, cx } = await open();
  const i = { number: 7, title: "Fix it", url: "https://github.com/me/a/issues/7", body: "" };
  panel.copyForAgent(i, cx);
  assert.match(app.copied, /^GitHub issue me\/a#7: Fix it\n/);
  const first = app.later;
  panel.copyForAgent(i, cx);
  first();
  assert.equal(panel.copied?.number, 7);
  app.later();
  assert.equal(panel.copied, null);
}

// The keyboard, on two groups: a bug (3), and two issues without a type (2, 1: the newer first).
{
  const node = (number, names = []) => ({ number, title: `t${number}`, url: `https://x/${number}`, body: "", createdAt: "2026-01-01", updatedAt: `2026-01-0${number}`,
    comments: { totalCount: 0 }, assignees: { nodes: [] }, labels: { nodes: names.map(name => ({ name, color: "000000" })) }, blockedBy: { nodes: [] }, blocking: { nodes: [] } });
  const { panel, cx, draw } = await open({ labels: [], issues: [node(1), node(2), node(3, ["bug"])], pane: { pane: "p1" } });
  await draw();
  let stopped = 0;
  cx.stop_propagation = () => { stopped++; };
  const press = (key, more = {}) => panel.listKey({ key, ...more }, cx);
  const here = () => { const r = panel.rows()[panel.at(panel.rows())]; return r.i?.number ?? r.g.id; };

  // Enter and Space also count as a click on the element that holds the keyboard. Were that one that
  // takes clicks, a key would unfold an issue and the click fold it again.
  app.drawn = [];
  await draw();
  const holding = app.drawn.filter(calls => calls.has("track_focus"));
  app.drawn = null;
  assert.ok(holding.length >= 1);
  assert.ok(!holding.some(calls => calls.has("on_click")), "what holds the keyboard takes no clicks");

  press("down"); press("c");
  assert.deepEqual([panel.cursor, app.copied, stopped], [null, undefined, 0], "without the keyboard, every key is left alone");
  panel.handle.focus();
  press("down", { modifiers: { platform: true } });
  assert.equal(stopped, 0, "the app's shortcuts too");

  const seen = [];
  for (let k = 0; k < 6; k++) { press("down"); seen.push(here()); }
  assert.deepEqual(seen, ["bug", 3, NONE, 2, 1, 1]);
  press("enter");
  assert.ok(panel.expanded.has(1));
  press("right");
  assert.ok(panel.expanded.has(1), "already unfolded");
  press("left");
  assert.ok(!panel.expanded.has(1));
  press("left");
  assert.equal(here(), NONE);
  press("left");
  assert.deepEqual(panel.rows().map(r => r.i?.number ?? r.g.id), ["bug", 3, NONE]);
  press("space"); press("down");
  assert.equal(here(), 2);

  // Another view keeps the issue; one no longer listed leaves the keyboard on its group.
  panel.setView("priority", cx); await draw();
  assert.equal(here(), 2);
  panel.issues = panel.issues.filter(i => i.number !== 2);
  assert.equal(here(), NONE);

  press("home"); press("down");
  press("o"); press("o", { is_held: true }); press("ㅐ");
  assert.deepEqual(app.urls, ["https://x/3", "https://x/3"], "once a press, and in Korean input");
  press("c");
  assert.match(app.copied, /#3: t3/);
  assert.deepEqual(app.commands.splice(0), [["pane.focus", { pane: "p1" }]], "back to the pane to paste");
  panel.handle.focus();
  press("escape");
  assert.deepEqual(app.commands.splice(0), [["pane.focus", { pane: "p1" }]]);

  // The search field and back, then the menu and back.
  panel.handle.focus();
  press("/");
  assert.equal(app.focus, "search");
  panel.query.set_value("t1"); panel.toList(cx);
  assert.deepEqual([app.focus === panel.handle, here()], [true, 1]);
  press("home"); press("up");
  assert.equal(app.focus, "search");
  panel.handle.focus();
  press("g"); app.later();
  assert.equal(app.focus, panel.menuFocus);
  panel.menuKey("enter", [{ id: "flow" }], cx); app.later();
  assert.equal(app.focus, panel.handle);

  // Nothing listed: the keys that need a row do nothing.
  panel.query.set_value("nothing");
  for (const key of ["down", "up", "enter", "c", "o", "left", "end"]) press(key);
  panel.toList(cx);
}

// A label the repository doesn't have is made only after a yes, for a priority and in the label picker.
{
  const node = { number: 1, title: "One", url: "https://x/1", body: "", createdAt: "2026-01-01", updatedAt: "2026-01-01", comments: { totalCount: 0 },
    assignees: { nodes: [] }, labels: { nodes: [] }, blockedBy: { nodes: [] }, blocking: { nodes: [] } };
  const start = async labels => {
    const p = await open({ labels, issues: [node] });
    const read = app.exec;
    p.writes = [];
    app.exec = async (cmd, args, o) => {
      if (args[0] !== "api" || args[1] === "graphql") return read(cmd, args, o);
      assert.deepEqual(args.slice(1, 3), ["--hostname", app.host]);
      if (args.includes("-X")) { p.writes.push(args.slice(4, 6).concat(args.filter(a => /^(name|labels\[\])=/.test(a))).join(" ")); return { code: 0, stdout: "", stderr: "" }; }
      return { code: 0, stdout: args.some(a => a.includes("/issues/")) ? "[]" : app.labels.map(name => JSON.stringify({ name, color: "000000" })).join("\n"), stderr: "" };
    };
    p.issue = () => p.panel.issues[0];
    return p;
  };
  const make = ["POST repos/me/a/labels name=priority:P1", "POST repos/me/a/issues/1/labels labels[]=priority:P1"];

  const { panel, cx, writes, issue, draw } = await start(["bug"]);
  panel.expand(1, cx);
  panel.setPriority(issue(), 1, cx);
  await settle(); await draw();
  assert.deepEqual([writes, panel.asking?.name, issue().priority, panel.saving.size], [[], "priority:P1", null, 0], "asked, and nothing written");
  panel.expand(1, cx);
  assert.equal(panel.asking, null, "folding the card drops the question");
  panel.setPriority(issue(), 1, cx);
  await settle();
  panel.asking.yes(cx);
  assert.equal(panel.asking, null);
  await settle();
  assert.deepEqual(writes.splice(0), make);
  assert.deepEqual(priorityLevels(panel.labels()), [1], "only the level made is offered from now on");

  // The picker: Enter or + Create asks; other text, or closing the picker, takes the question back.
  panel.startPicking(issue(), cx);
  panel.askLabel(issue(), "later", cx);
  assert.equal(panel.asking.name, "later");
  panel.stopPicking();
  assert.equal(panel.asking, null);
  panel.askLabel(issue(), "later", cx);
  await draw();
  assert.deepEqual(writes, []);
  panel.asking.yes(cx);
  await settle();
  assert.deepEqual(writes.splice(0), ["POST repos/me/a/labels name=later", "POST repos/me/a/issues/1/labels labels[]=later"]);

  // Another repository starts without the question.
  panel.askLabel(issue(), "later", cx);
  app.folder = "/b";
  await draw();
  assert.equal(panel.asking, null);

  // The repository's own label needs no question.
  const own = await start(["bug", "high priority"]);
  own.panel.setPriority(own.issue(), 1, own.cx);
  await settle();
  assert.deepEqual([own.writes, own.panel.asking], [["POST repos/me/a/issues/1/labels labels[]=high priority"], null]);

  // On another GitHub host, the label is written there (each call's host is checked above).
  const far = await start(["P1"]);
  Object.assign(app, { folder: "/b", host: "git.example.com" });
  await far.draw();
  far.panel.setPriority(far.issue(), 1, far.cx);
  await settle();
  assert.deepEqual([far.panel.repo, far.writes], ["git.example.com/me/b", ["POST repos/me/b/issues/1/labels labels[]=P1"]]);
}

// The scrollbar waits for the second draw: before its first layout the scroll area has no size, which
// the app reports after a reload of the mod.
{
  const { panel, cx } = await open();
  let notified = 0;
  cx.notify = () => { notified++; };
  panel.render(cx);
  assert.equal(app.bars, 0);
  await settle();
  assert.ok(notified >= 1, "a second draw is asked for");
  panel.render(cx);
  assert.equal(app.bars, 1);
}

// How a repository's issues are read.
{
  // A digits-only name stays text: `gh api -F` would send it as a number, which GitHub refuses.
  {
    const p = await open({ folder: "/2048" });
    const args = app.calls.find(a => a[1] === "graphql");
    assert.equal(p.panel.repo, "me/2048");
    assert.equal(args[args.indexOf("name=2048") - 1], "-f");
    assert.ok(!args.includes("-F"));
  }

  // More open than are read: the summary says how many, in a search too.
  {
    const p = await open({ issues: [node(1), node(2)], labels: ["bug"], total: 812, more: true });
    assert.equal(p.ran().filter(r => r === "gh api").length, 5, "five pages at most");
    const says = async () => { app.texts = []; await p.draw(); const t = app.texts; app.texts = null; return t; };
    assert.ok((await says()).some(t => t.startsWith("10 of 812 open")));
    p.panel.query.set_value("zzz");
    assert.ok((await says()).includes("0 of 10 read match (812 open)"));
  }

  // Out of sight once a read has begun: no other program is started, and it is read when it shows.
  const steps = ["git rev-parse", "gh repo", "gh api"];
  for (const [at, state] of [["git rev-parse", {}], ["gh repo", {}], ["gh api", { more: true }]]) {
    const p = await open({ layout: tree({ hidden: true }), ...state });
    const run = app.exec;
    app.exec = async (cmd, args, o) => { const r = await run(cmd, args, o); if (`${cmd} ${args[0]}` === at) app.layout = tree({ hidden: true }); return r; };
    app.layout = tree();
    await p.draw();
    assert.deepEqual(p.ran(), steps.slice(0, steps.indexOf(at) + 1), `nothing runs after ${at}`);
    assert.equal(p.panel.loading, false);
    app.exec = run; app.layout = tree();
    await p.draw();
    assert.ok(p.ran().includes("gh api"), `read once shown, after ${at}`);
    assert.equal(p.panel.repo, "me/a");
  }

  // One asked for by hand is finished.
  {
    const p = await open({ more: true });
    p.ran();
    app.layout = tree({ hidden: true });
    p.panel.refresh(p.cx, true);
    await settle();
    assert.equal(p.ran().filter(r => r === "gh api").length, 5);
  }

  // A slow read that ends after a later one doesn't take its place, on screen or among the kept.
  {
    const p = await open({ issues: [node(1)] });
    const run = app.exec, waiting = [];
    app.exec = (cmd, args, o) => args[1] === "graphql" ? new Promise(done => waiting.push(issues => { app.issues = issues; done(run(cmd, args, o)); })) : run(cmd, args, o);
    p.panel.refresh(p.cx, true); await settle();
    p.panel.refresh(p.cx, true); await settle();
    waiting[1]([node(1), node(2)]); await settle();
    waiting[0]([node(1)]); await settle();
    assert.deepEqual([p.panel.issues.length, p.panel.kept("me/a", null).issues.length], [2, 2]);
  }

  // A read that ends after going to another project and back is shown.
  {
    const p = await open({ issues: [node(1)] });
    app.folder = "/b"; await p.draw();
    app.folder = "/a"; await p.draw();
    const run = app.exec;
    let answer;
    app.exec = (cmd, args, o) => args[1] === "graphql" ? new Promise(done => { answer = () => { app.issues = [node(1), node(2)]; done(run(cmd, args, o)); }; }) : run(cmd, args, o);
    p.panel.refresh(p.cx, true); await settle();
    app.folder = "/b"; await p.draw();
    app.folder = "/a"; await p.draw();
    assert.deepEqual([p.panel.repo, p.panel.issues.length], ["me/a", 1]);
    answer(); await settle();
    assert.deepEqual([p.panel.issues.length, p.panel.loading], [2, false]);
  }

  // Once GitHub refuses a repository its kept issues go, but not for an error that passes.
  {
    const p = await open({ issues: [node(1)] }), run = app.exec;
    const refuse = (what, error) => { app.exec = async (cmd, args, o) => args[0] === what ? { code: 1, stdout: "", stderr: error } : run(cmd, args, o); };
    const state = () => [p.panel.issues.length, Boolean(p.panel.kept("me/a", null)), localStorage.getItem("cache").includes("me/a")];
    const old = async () => { p.panel.fetched = 0; await p.tick(); };
    for (const passing of ["dial tcp: connection refused", "gh: API rate limit exceeded (HTTP 403)"]) {
      refuse("api", passing); await old();
      assert.deepEqual([p.panel.error, state()], [passing, [1, true, true]]);
    }
    for (const [what, error] of [["api", "gh: Could not resolve to a Repository with the name 'me/a'."], ["api", "gh: Bad credentials (HTTP 401)"],
      ["api", "To get started with GitHub CLI, please run:  gh auth login"], ["repo", "GraphQL: Could not resolve to a Repository with the name 'me/a'. (repository)"]]) {
      app.exec = run; p.panel.refresh(p.cx, true); await settle();
      assert.deepEqual([p.panel.error, state()], [null, [1, true, true]]);
      refuse(what, error);
      if (what === "repo") { p.panel.refresh(p.cx, true); await settle(); } else await old();
      assert.ok(p.panel.error.includes(error));
      assert.deepEqual(state(), [0, false, false], error);
    }
}

  // A repository on two machines: what one's gh read is never shown for the other.
  {
    const p = await open({ issues: [node(1)] }), numbers = list => list.map(i => i.number);
    Object.assign(app, { machine: "box", issues: [node(2)] });
    await p.draw();
    assert.deepEqual(numbers(p.panel.issues), [2]);
    // Both folders are known now. Back here its own issues show, and a slow read there stays there.
    const run = app.exec;
    let answer;
    app.exec = (cmd, args, o) => args[1] === "graphql" && o.on === "box" ? new Promise(done => { answer = () => { app.issues = [node(3)]; done(run(cmd, args, o)); }; }) : run(cmd, args, o);
    p.panel.refresh(p.cx, true); await settle();
    app.machine = null;
    await p.draw();
    assert.deepEqual([p.panel.repo, numbers(p.panel.issues)], ["me/a", [1]]);
    answer(); await settle();
    assert.deepEqual([p.panel.issues, p.panel.kept("me/a", null).issues, p.panel.kept("me/a", "box").issues].map(numbers), [[1], [1], [3]]);
    // Where gh fails, nothing of this computer's stands beside the error.
    app.machine = "other"; app.exec = async (cmd, args, o) => args[1] === "graphql" ? { code: 1, stdout: "", stderr: "not signed in" } : run(cmd, args, o);
    await p.draw();
    assert.deepEqual([p.panel.error, p.panel.issues], ["not signed in", []]);
  }

  // A repository on another GitHub host is read there, and kept apart from its namesake.
  {
    const hosts = () => app.calls.filter(a => a[1] === "graphql").map(a => a[a.indexOf("--hostname") + 1]);
    const p = await open({ more: true });
    assert.deepEqual([p.panel.repo, new Set(hosts())], ["me/a", new Set(["github.com"])]);
    Object.assign(app, { folder: "/b", host: "git.example.com", repos: { "/b": "me/a" }, calls: [], issues: [node(9)] });
    await p.draw();
    assert.deepEqual([p.panel.repo, hosts()], ["git.example.com/me/a", Array(5).fill("git.example.com")]);
    assert.deepEqual(p.panel.kept("me/a", null).issues, []);
  }

  // An issue of another repository opens there, though one here has its number.
  {
    const p = await open({ issues: [node(7), node(8, { parent: related(7, "other/repo"), blockedBy: { nodes: [related(7), related(7, "other/repo")] }, blocking: { nodes: [related(99)] } })] });
    const i = p.panel.issues.find(x => x.number === 8);
    app.texts = []; await p.draw();
    for (const chip of ["waits #7", "waits other/repo#7", "parent other/repo#7", "→ #99"]) assert.ok(app.texts.includes(chip), chip);
    app.texts = null;
    for (const d of [i.parent, i.blockedBy[1]]) {
      p.panel.jump(d, p.cx);
      assert.deepEqual([app.urls.splice(0), p.panel.flash], [["https://github.com/other/repo/issues/7"], null]);
    }
    p.panel.jump(i.blockedBy[0], p.cx);
    assert.deepEqual([app.urls, p.panel.flash], [[], 7]);
  }

  // A branch that moved while another project was shown is seen on coming back, once.
  {
    const p = await open();
    await p.tick();
    app.folder = "/b";
    await p.draw(); await p.tick();
    app.refs = "2"; app.folder = "/a"; p.ran();
    await p.draw();
    assert.equal(reads(p.ran()), 0, "its issues are a moment old");
    await p.tick();
    assert.equal(reads(p.ran()), 1, "but its branches have moved");
    await p.tick();
    assert.equal(reads(p.ran()), 0);
    // Left while the move settles: found again, too.
    app.refs = "3"; app.sleeping = () => { app.folder = "/b"; };
    await p.tick();
    app.sleeping = null;
    await p.draw(); await p.tick(); p.ran();
    app.folder = "/a";
    await p.draw(); await p.tick();
    assert.equal(reads(p.ran()), 1);
  }

  // A folder that became a checkout of its own is watched there after a refresh; the view and the search stay.
  {
    const p = await open({ folder: "/a/sub", roots: { "/a/sub": "/a" }, repos: { "/a": "me/a", "/a/sub": "me/a" } });
    p.panel.setView("flow", p.cx); p.panel.query.set_value("t");
    assert.equal(p.panel.root, "/a");
    app.roots = {};
    p.panel.refresh(p.cx, true); await settle();
    app.calls = [];
    await p.tick();
    assert.equal(app.calls.find(a => a[0] === "for-each-ref").cwd, "/a/sub");
    assert.deepEqual([p.panel.root, p.panel.view, p.panel.query.value()], ["/a/sub", "flow", "t"]);
  }

  // A label called `_none` has a group of its own.
  {
    const { panel, cx, draw } = await open({ issues: [node(1, { names: ["area:_none"] }), node(2, { names: ["area:ui"] }), node(3)] });
    panel.setView("area", cx); await draw();
    const groups = () => panel.rows().filter(r => !r.i).map(r => r.g);
    assert.deepEqual(groups().map(g => g.title), ["_none", "ui", "No area"]);
    panel.toggle(groups()[0].id, cx);
    assert.deepEqual(panel.rows().filter(r => r.i).map(r => r.i.number), [2, 3]);
  }
}

// A panel on `me/a` whose writes go to a stand-in that changes issue 1 in `app.issues`, where the next
// read finds it. `writes` notes each as "METHOD path field=value...". `fail` gives a write's error from its
// method, or null; while `p.gate` is a promise, writes wait for it.
async function editable({ labels = ["P1"], names = [], body = "", fail = () => null } = {}) {
  const p = await open({ labels, issues: [node(1, { names, body })] });
  const read = app.exec;
  p.writes = [];
  app.exec = async (cmd, args, o) => {
    if (args[0] !== "api" || args[1] === "graphql") return read(cmd, args, o);
    app.calls.push(Object.assign([...args], { on: o.on }));
    const x = args.indexOf("-X"), field = k => args.find(a => a.startsWith(`${k}=`))?.slice(k.length + 1);
    if (x >= 0) {
      const error = fail(args[x + 1]);
      if (error) return { code: 1, stdout: "", stderr: error };
      if (p.gate) await p.gate;
      const [method, path] = args.slice(x + 1, x + 3), nodes = app.issues[0].labels.nodes;
      p.writes.push([method, path, ...args.filter(a => /^(name|labels\[\]|title|body)=/.test(a))].join(" "));
      if (method === "PATCH") for (const k of ["title", "body"]) if (field(k) !== undefined) app.issues[0][k] = field(k);
      if (method === "POST" && path.includes("/issues/")) nodes.push({ name: field("labels[]"), color: "000000" });
      if (method === "DELETE") nodes.splice(nodes.findIndex(l => l.name === decodeURIComponent(path.split("/").pop())), 1);
      return { code: 0, stdout: "", stderr: "" };
    }
    const path = args.find(a => a.startsWith("repos/"));
    const out = /\/issues\/\d+\/labels/.test(path) ? JSON.stringify(app.issues[0].labels.nodes.map(l => l.name))
      : /\/labels/.test(path) ? app.labels.map(name => JSON.stringify({ name, color: "000000" })).join("\n")
      : JSON.stringify({ title: app.issues[0].title, body: app.issues[0].body });
    return { code: 0, stdout: out, stderr: "" };
  };
  p.issue = () => p.panel.issues[0];
  return p;
}

// Editing writes only what changed, keeps a description's first-line indent, and text typed while it saves stays.
{
  const p = await editable({ body: "\n    code\nmore\n" });
  const { panel, cx, writes, issue } = p;
  assert.equal(issue().body, "    code\nmore", "the first line's indent is kept");
  panel.expand(1, cx);
  panel.startEditing(issue(), cx);
  panel.drafts.get(1).title.set_value("Renamed");
  panel.save(1, cx);
  await settle();
  assert.deepEqual(writes.splice(0), ["PATCH repos/me/a/issues/1 title=Renamed"]);
  assert.deepEqual([panel.drafts.get(1) ?? null, issue().title, app.issues[0].body], [null, "Renamed", "\n    code\nmore\n"]);

  panel.startEditing(issue(), cx);
  let go;
  p.gate = new Promise(done => { go = done; });
  panel.drafts.get(1).title.set_value("Second");
  panel.save(1, cx);
  await settle();
  const fields = panel.drafts.get(1);
  fields.body.set_value("Typed meanwhile");
  p.gate = null; go();
  await settle();
  assert.deepEqual([panel.drafts.get(1) ?? null, fields.base, writes.splice(0)], [fields, { title: "Second", body: "    code\nmore" }, ["PATCH repos/me/a/issues/1 title=Second"]]);
  panel.save(1, cx);
  await settle();
  assert.deepEqual([panel.drafts.get(1) ?? null, panel.failed.has(1), writes.splice(0)], [null, false, ["PATCH repos/me/a/issues/1 body=Typed meanwhile"]]);

  // A space typed at the end of the title counts as typing on.
  panel.startEditing(issue(), cx);
  p.gate = new Promise(done => { go = done; });
  panel.drafts.get(1).title.set_value("Third");
  panel.save(1, cx);
  await settle();
  panel.drafts.get(1).title.set_value("Third ");
  p.gate = null; go();
  await settle();
  assert.equal(panel.drafts.get(1)?.title.value(), "Third ");
  assert.deepEqual(writes.splice(0), ["PATCH repos/me/a/issues/1 title=Third"]);
  panel.save(1, cx);
  assert.deepEqual([panel.drafts.get(1) ?? null, writes], [null, []], "nothing more to save");

  // Someone else saved meanwhile: nothing is written, and the text typed stays.
  panel.startEditing(issue(), cx);
  app.issues[0].body = "Theirs";
  panel.drafts.get(1).body.set_value("Mine");
  panel.save(1, cx);
  await settle();
  assert.deepEqual(writes, []);
  assert.match(panel.failed.get(1), /changed on GitHub after you started editing/);
  assert.equal(panel.drafts.get(1).body.value(), "Mine");
}

// A write belongs to its repository on its machine, and one that ends elsewhere is kept for the way back.
{
  const p = await editable({ labels: ["bug"] });
  const { panel, cx, writes, issue, draw } = p;
  let go;
  p.gate = new Promise(done => { go = done; });
  panel.expand(1, cx);
  panel.toggleLabel(issue(), { name: "bug", color: "#000000" }, cx);
  await settle();
  app.folder = "/b"; await draw();
  assert.deepEqual([panel.repo, panel.saving.has(panel.id(1))], ["me/b", false], "me/b's issue 1 is not held by me/a's");
  app.folder = "/a"; await draw();
  panel.askLabel(issue(), "later", cx);
  assert.deepEqual([panel.saving.get(panel.id(1)), panel.asking], ["labels", null], "back on me/a it still is");

  app.folder = "/b"; await draw();
  p.gate = null; go();
  await settle();
  assert.deepEqual([writes, issue().names, panel.kept("me/a", null).issues[0].names, panel.kept("me/a", null).fetched], [["POST repos/me/a/issues/1/labels labels[]=bug"], [], ["bug"], 0]);
  app.folder = "/a"; await draw(); await settle();
  assert.ok(panel.fetched > 0, "read again");
  assert.deepEqual(issue().names, ["bug"]);
}

// A change refused halfway is read again: a priority is an add, then a remove, and here the remove is refused.
{
  const { panel, cx, issue } = await editable({ labels: ["P1", "P2"], names: ["P2"], fail: method => method === "DELETE" ? "HTTP 403: Must have admin rights" : null });
  panel.expand(1, cx);
  await settle();
  panel.setPriority(issue(), 1, cx);
  await settle();
  assert.match(panel.failed.get(1), /admin rights/);
  assert.deepEqual([issue().names, issue().priority, panel.saving.size], [["P2", "P1"], 1, 0]);
}

// A draft, a question and the label picker stay with the machine they began on.
{
  const p = await editable({ labels: ["bug"], body: "Old body" });
  const { panel, cx, writes, issue, draw } = p;
  const to = async machine => { app.machine = machine; await draw(); };
  // Both are known, so the panel goes from one to the other without a stop at no repository.
  await to("box"); await to(null);
  panel.expand(1, cx);
  await settle();
  panel.startEditing(issue(), cx);
  const draft = panel.drafts.get(1);
  draft.title.set_value("Mine");
  panel.save(1, cx); await settle();
  assert.deepEqual([writes.splice(0).length, app.calls.findLast(c => c.includes("PATCH"))?.on], [1, null], "saved where it began");
  panel.startEditing(issue(), cx);
  const left = panel.drafts.get(1);
  left.title.set_value("Not saved");
  await to("box");
  assert.deepEqual([panel.repo, panel.on, panel.drafts.get(1) ?? null, left.title.released, left.body.released], ["me/a", "box", null, true, true]);
  panel.save(1, cx); await settle();
  assert.deepEqual(writes, [], "nothing is written with the other machine's login");

  // The question for a new label, a priority's and the picker's, and the picker itself.
  await to(null);
  panel.setPriority(issue(), 1, cx); await settle();
  assert.equal(panel.asking.name, "priority:P1");
  await to("box");
  assert.equal(panel.asking, null);
  await to(null);
  panel.startPicking(issue(), cx);
  const { filter } = panel.picking;
  panel.askLabel(issue(), "later", cx);
  await to("box");
  assert.deepEqual([panel.asking, panel.picking, filter.released], [null, null, true]);

  // An answer that comes after the switch asks nothing there.
  await to(null);
  panel.setPriority(issue(), 1, cx);
  app.machine = "box"; panel.refresh(cx); await settle();
  assert.deepEqual([panel.on, panel.asking, writes], ["box", null, []]);
}

// After a refused label write the labels are read again only once the panel shows.
{
  const lists = () => app.calls.filter(c => c.some(a => /^repos\/[^/]+\/[^/]+\/labels\?/.test(a)) && !c.includes("-X")).length;
  const refused = { labels: ["bug"], fail: () => "HTTP 403: Must have admin rights" };
  for (const [how, away, back] of [["the panel hidden", { layout: tree({ hidden: true }) }, { layout: tree() }], ["the window hidden", { visible: false }, { visible: true }]]) {
    const { panel, cx, issue, draw } = await editable(refused);
    panel.expand(1, cx); await settle();
    const before = lists();
    panel.toggleLabel(issue(), { name: "bug", color: "#000000" }, cx);
    Object.assign(app, away);
    await settle(); await draw();
    assert.deepEqual([panel.failed.size, lists(), panel.labels() !== undefined], [1, before, false], `${how}: not read`);
    Object.assign(app, back);
    await draw(); await settle();
    assert.deepEqual([lists(), Array.isArray(panel.labels())], [before + 1, true], `${how}: read once it shows`);
    await draw(); await settle();
    assert.equal(lists(), before + 1, `${how}: only once`);
  }
}

// Each issue keeps a draft of its own.
{
  const p = await editable();
  const { panel, cx, writes } = p;
  app.issues.push(node(2)); panel.refresh(cx, true); await settle();
  const [one, two] = [1, 2].map(n => panel.issues.find(i => i.number === n));
  panel.startEditing(one, cx);
  const first = panel.drafts.get(1);
  first.title.set_value("Mine");
  panel.startEditing(two, cx);
  panel.startEditing(one, cx);
  assert.deepEqual([panel.drafts.get(1), first.title.value(), first.title.released], [first, "Mine", undefined]);
  panel.stopEditing(2);
  panel.save(1, cx); await settle();
  assert.deepEqual([writes, panel.drafts.size], [["PATCH repos/me/a/issues/1 title=Mine"], 0]);
}

// Labels are kept per machine, and a read overtaken by a later one isn't kept.
{
  const p = await editable({ labels: ["bug"] });
  const { panel, cx, draw } = p;
  const names = () => panel.labels()?.map?.(l => l.name), to = async machine => { app.machine = machine; await draw(); await draw(); await settle(); };
  await to("box"); await to(null);
  // A read overtaken by a newer one, or by a reload that waits for the panel to show, isn't kept.
  const run = app.exec, answers = [];
  app.exec = (cmd, args, o) => !args.includes("-X") && args.some(a => /^repos\/[^/]+\/[^/]+\/labels\?/.test(a))
    ? new Promise(done => { const labels = app.labels; answers.push(() => done({ code: 0, stdout: labels.map(name => JSON.stringify({ name, color: "000000" })).join("\n"), stderr: "" })); }) : run(cmd, args, o);
  panel.expand(1, cx);
  app.labels = ["bug", "new"];
  panel.labelsAgain("me/a", null, cx);
  answers[1](); await settle();
  answers[0](); await settle();
  assert.deepEqual(names(), ["bug", "new"], "the later read stays");
  panel.repoLabels.clear(); panel.loadLabels(cx);
  app.visible = false; app.labels = ["newest"];
  panel.labelsAgain("me/a", null, cx);
  answers[2](); await settle();
  assert.equal(panel.labels(), undefined);
  app.visible = true; app.exec = run;
  await draw(); await settle();
  assert.deepEqual(names(), ["newest"]);

  // The other machine's login reads its own, also for a card that is still unfolded.
  app.labels = ["box's"];
  await to("box");
  assert.deepEqual([panel.expanded.has(1), names()], [true, ["box's"]]);
  await to(null);
  assert.deepEqual(names(), ["newest"]);
}

// A write that ends out of sight reads nothing until the panel shows.
{
  for (const fail of [undefined, () => "HTTP 502"]) {
    const p = await editable({ labels: ["bug"], fail });
    const { panel, cx, issue, draw, ran } = p, run = app.exec;
    let go;
    const gate = new Promise(done => { go = done; });
    app.exec = async (cmd, args, o) => { if (args.includes("-X")) await gate; return run(cmd, args, o); };
    panel.toggleLabel(issue(), { name: "bug", color: "#000000" }, cx); await settle();
    app.visible = false; app.folder = "/new"; ran();
    go(); await settle(); await draw();
    assert.deepEqual([ran(), panel.saving.size], [[], 0], "nothing runs, not even git for the folder not seen before");
    // Back in the first folder it is read, though its issues were read just now.
    app.folder = "/a"; app.visible = true;
    await draw(); await settle();
    assert.equal(reads(ran()), 1);
    assert.deepEqual(issue().names, fail ? [] : ["bug"]);
  }
}

console.log("PASS panel");
