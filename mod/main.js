// The Issues panel: the open GitHub issues of the repository the focused pane is in, grouped
// four ways (priority, flow, area, type), with what blocks what. A click on an issue unfolds
// its body under it, where its priority and labels can be set and its title and body edited
// (and a button opens it on GitHub); a click on a `#N` it waits on jumps to that issue in the list.
//
//   refresh()   finds the repository (git, then `gh repo view`) and reads its issues (data.js)
//   due()       on a timer: reads again when the folder changed, every few minutes while shown,
//               and soon after a commit, merge, pull or push moves the repository's branches
//   listKey()   the keys of the list, while the panel has the keyboard
//   render()    the header, the Group by menu and the search field, a one-line summary, and the grouped list
//
// Switching projects is instant for a folder seen before: which repository a folder belongs to
// is remembered (↻ looks it up again), and the last few repositories' issues are kept and shown
// at once while GitHub is read again in the background.
//
// Priority, type and area come from labels in their common spellings (type from GitHub's issue
// type first), dependencies from GitHub's own "blocked by" relations and sub-issues (data.js).
// The panel writes to GitHub only when asked to in an unfolded card: its labels (priority
// among them), and its title and body (data.js).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Popover, Scrollbar, ScrollHandle, TextView, InputState, Input, TextareaState, Textarea } from "gpui-base";
import { spaces, panes, focused, exec, theme, props, window, layout, nextCommand, run, checking } from "herdr";
import { repoOf, fetchIssues, isDenied, search, grouped, VIEWS, forAgent, ago, setPriority, editIssue, isPriority, isBlocked, classify, areaOf, typeOf,
  priorityLabel, priorityLevels, listLabels, createLabel, addLabel, removeLabel, tidyBody } from "./data.js";

const EVERY = 5 * 60 * 1000;
const SETTLE = 5 * 1000;       // after branches move, GitHub takes a moment to close the issues a push names
const FRESH = 60 * 1000;       // a repository read this recently isn't read again on a switch
const KEEP_REPOS = 6;          // repositories whose issues are kept between switches and restarts
const KEEP_PLACES = 60;        // folders whose repository is remembered
const KEEP_REFS = 20;          // checkouts whose branches are remembered, to see them move
const KEEP_VIEWS = 60;         // repositories whose chosen view is remembered
const KEEP_BYTES = 900 << 10;  // most UTF-8 bytes the kept issues may take (the store refuses a value over 1 MiB)

function load(name, fallback) {
  try { return JSON.parse(localStorage.getItem(name) ?? "null") ?? fallback; } catch { return fallback; }
}

// Everything stored is a convenience: a write the store refuses must not stop the panel.
function store(name, text) {
  try { localStorage.setItem(name, text); } catch (e) { console.log(`issues: couldn't keep ${name}: ${e?.message ?? e}`); }
}

// UTF-8 size of a string (Korean is 3 bytes a character, `length` counts it as 1).
function bytes(text) {
  let n = 0;
  for (let k = 0; k < text.length; k++) {
    const c = text.charCodeAt(k);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c < 0xdc00) { n += 4; k++; }   // a surrogate pair
    else n += 3;
  }
  return n;
}

// Where a repository's issues were read: each machine has its own `gh` login, which may see other
// issues, so what one read is never shown for another.
const source = (repo, on) => JSON.stringify([on, repo]);

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on };
}

// The letter keys of the list, as a Korean keyboard types them.
const HANGUL = { "ㅊ": "c", "ㅐ": "o", "ㅎ": "g", "ㄱ": "r" };

const mac = () => window()?.platform === "macos";

// Is a block showing this mod on screen: nothing hidden around it, and every stack around it on its
// child? Null when the layout has no block of this mod, so it was opened some other way (a pane, a window).
function shownInLayout(node, shown = true) {
  if (!node || typeof node !== "object") return null;
  const here = shown && !node.hidden;
  if (node.content?.mod === "issues") return here;
  let found = null;
  for (const c of node.children ?? []) {
    const r = shownInLayout(c, here && (node.type !== "stack" || node.active === c.id));
    if (r) return true;
    if (r === false) found = false;
  }
  return found;
}

export default class Issues extends View {
  init(_props, cx) {
    // Repository → the view chosen for it. `view` is the shown repository's (null: none chosen), and
    // `start` the one it has until then: Type without priority labels, null before they are known.
    this.views = load("views", {}); this.view = null; this.start = null;
    try { this.collapsed = new Set(JSON.parse(localStorage.getItem("collapsed") ?? "[]")); } catch { this.collapsed = new Set(); }
    this.issues = []; this.repo = null; this.root = null; this.on = null; this.key = null;
    this.loading = false; this.error = null; this.fetched = 0; this.flash = null; this.copied = null;
    this.expanded = new Set();
    // Writes to GitHub: an issue being saved (`id()` → "priority" | "labels" | "edit"), kept
    // across repositories so coming back can't start a second one; the last failure per issue of
    // the shown repository; and the issues whose title and
    // body are being edited (number → { number, title, body, base, focused }), each with a draft of its own.
    this.saving = new Map(); this.failed = new Map(); this.drafts = new Map();
    // A label that isn't in the repository yet is only made after a yes: the question a card shows,
    // { number, name, why, yes(cx) }.
    this.asking = null;
    // The one card whose label picker is open ({ number, filter: InputState, text }), and each
    // repository's labels on a machine, once read (`source()` → array, or a mark while they are read).
    this.picking = null; this.repoLabels = new Map(); this.labelsOwed = false;
    // Folder (`{cwd, on}`) → { root, repo }, and repository on a machine (source()) → { issues, fetched,
    // ranked, total }, most recent last.
    this.places = load("places", {});
    this.cache = new Map(load("cache", []));
    // Checkout (`{root, on}`) → its branches as last read, the last looked at last.
    this.refs = new Map();
    // Reads are numbered as they begin: the last one kept for each source() (`newest`), so that a
    // slow one never replaces a later one's issues. `owed`: a read was given up out of sight.
    this.turn = 0; this.newest = new Map(); this.owed = false; this.total = 0;
    this.scroll = ScrollHandle.new(); this.drawn = false;
    // The keyboard: the panel's own handle, and the row the keys act on ({ group, number }, number
    // null for a group's header). That row tracks the handle, and keys go up from it to the panel.
    this.handle = cx.focus_handle(); this.cursor = null;
    // The Group by menu while it is open: { at }, the view the arrow keys are on.
    this.menu = null; this.menuFocus = cx.focus_handle();
    // The search field. While it has text every group starts unfolded, and the ones folded
    // meanwhile are kept apart from the saved ones.
    this.query = InputState.new({ placeholder: "Search" }); this.querying = false; this.foldedInSearch = new Set();
    this.query.on("change", (_e, cx) => this.searched(cx));
    this.query.on("submit", (_e, cx) => this.toList(cx));
    this.query.on("focus", (_e, cx) => { this.querying = true; cx.notify(); });
    this.query.on("blur", (_e, cx) => { this.querying = false; cx.notify(); });
    if (checking()) return;
    this.due(cx);
    cx.timer.every(20000, cx => this.due(cx));
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "refresh") this.refresh(cx, true);
        if (command === "focus") { this.handle.focus(); cx.notify(); }
      }
    });
  }

  shown() {
    return window()?.visible !== false && shownInLayout(layout()) !== false;
  }

  // Hidden, the panel runs nothing, not even for a new folder; `render` calls this once it shows again.
  due(cx) {
    this.wasShown = this.shown();
    if (!this.wasShown) return;
    if (JSON.stringify(location()) !== this.key) return this.refresh(cx);
    if (this.owed || Date.now() - this.fetched > EVERY) this.refresh(cx);
    if (this.labelsOwed) { this.labelsOwed = false; if (this.expanded.size) this.loadLabels(cx); }
    this.checkRefs(cx);
  }

  // A commit, merge, pull or push moves a branch: read GitHub again once it has settled, so an
  // issue closed by it goes without waiting for the next read. Only `git` runs here, not `gh`;
  // a move while the panel was hidden is seen when it shows again.
  checkRefs(cx) {
    const { root, on } = this, at = JSON.stringify({ root, on });
    if (!root || this.refsChecking) return;
    this.refsChecking = true;
    cx.spawn(async cx => {
      try {
        const r = await exec("git", ["for-each-ref", "--format=%(objectname) %(refname)", "refs/heads", "refs/remotes"], { cwd: root, on });
        if (r.code !== 0) return;
        const seen = this.refs.get(at);
        if (seen !== undefined && seen !== r.stdout) {
          await cx.sleep(SETTLE);
          // Hidden or on another project meanwhile: not noted, so found again once this one shows.
          if (!this.shown()) { this.wasShown = false; return; }
          if (JSON.stringify(location()) !== this.key || JSON.stringify({ root: this.root, on: this.on }) !== at) return;
          this.reread(cx);
        }
        this.refs.delete(at);
        this.refs.set(at, r.stdout);
        if (this.refs.size > KEEP_REFS) this.refs.delete(this.refs.keys().next().value);
      } catch {
        // git couldn't run or the machine is away: the timed read still comes
      } finally {
        this.refsChecking = false;
      }
    });
  }

  refresh(cx, force = false) {
    const { cwd, on } = location(), key = JSON.stringify({ cwd, on });
    const moved = key !== this.key;
    if (this.loading && !moved && !force) return;
    this.key = key;
    if (!cwd) { this.show(null, null, on); this.error = "No folder is open"; this.ticket = null; this.loading = false; cx.notify(); return; }
    // A folder seen before: show its repository's kept issues now, and skip the lookups.
    const place = force ? null : this.places[key];
    if (moved) this.show(place?.repo ?? null, place?.root ?? null, on);
    if (moved && place && Date.now() - this.fetched < FRESH) { this.ticket = null; this.loading = false; cx.notify(); return; }
    const ticket = this.ticket = {}, turn = ++this.turn;
    // Asked before each program: once the panel is out of sight a read goes no further, and is owed
    // for when it shows again. One asked for by hand is finished.
    const go = () => force || this.shown();
    const stop = () => { if (this.ticket === ticket) { this.owed = true; this.wasShown = false; } };
    this.owed = false;
    this.loading = true; cx.notify();
    cx.spawn(async cx => {
      let root = place?.root, repo = place?.repo;
      try {
        if (!repo) {
          const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
          if (this.ticket !== ticket) return;
          root = top.code === 0 ? top.stdout.trim() : null;
          if (!root) { this.forget(key); this.show(null, null, on); this.error = "Not a git repository"; return; }
          // Several folders share a git root: ask `gh` only for a root not seen yet (or on ↻).
          repo = force ? null : Object.values(this.places).find(p => p.root === root && p.on === on)?.repo;
          if (!repo) {
            if (!go()) return stop();
            const found = await repoOf(root, on);
            if (this.ticket !== ticket) return;
            const was = this.places[key]?.repo;
            // A remote belongs to the whole checkout. Keep other machines and nested roots separate.
            if (force) {
              for (const [folder, entry] of Object.entries(this.places)) {
                if (entry.root !== root || entry.on !== on) continue;
                if (found.repo) entry.repo = found.repo;
                else delete this.places[folder];
              }
            }
            if (!found.repo) {
              if (was && isDenied(found.error ?? "")) this.drop(source(was, on), turn);
              this.forget(key); this.show(null, root, on);
              this.error = /no git remotes/i.test(found.error ?? "") ? "This git repository has no remote. Add one with `git remote add origin <url>`, then refresh." : `Couldn't find the GitHub repository${found.error ? `: ${found.error}` : ""}`;
              return;
            }
            repo = found.repo;
          }
          this.remember(key, root, repo, on);
          // The same repository from another checkout (a nested one, made since): watch that one's branches.
          if (repo !== this.repo) this.show(repo, root, on); else this.root = root;
        }
        if (!go()) return stop();
        const read = await fetchIssues(repo, root, on, go), fetched = Date.now();
        if (!read) return stop();
        const { issues, total, ranked } = read;
        // Kept even if the panel has moved on meanwhile, but not over what a later read brought.
        const from = source(repo, on);
        if (turn <= (this.newest.get(from) ?? 0)) return;
        this.newest.set(from, turn); this.keep(from, issues, fetched, ranked, total);
        // Shown whenever its repository is, also when the panel went to another one and came back meanwhile.
        if (source(this.repo, this.on) !== from) return;
        this.issues = issues; this.total = total; this.fetched = fetched;
        if (this.ticket === ticket) this.error = null;   // a later read's error stays
        this.startOn(ranked);
      } catch (e) {
        const error = String(e?.message ?? e);
        const gone = isDenied(error) && this.drop(source(repo, on), turn);
        if (gone || this.ticket === ticket) { this.error = error; this.fetched = Date.now(); }
      } finally {
        if (this.ticket === ticket) this.loading = false;
        cx.notify();
      }
    });
  }

  // Switch the panel to a repository, with its kept issues if there are any.
  show(repo, root, on) {
    if (repo !== this.repo) { this.flash = null; this.expanded.clear(); this.clearSearch(); this.start = null; this.menu = null; }
    // A draft or a question belongs to the machine too: its `gh` login is the one that would write.
    if (!this.here(repo, on)) {
      this.failed.clear(); for (const number of [...this.drafts.keys()]) this.stopEditing(number); this.stopPicking(); this.asking = null;
      // Cards still unfolded need the labels this machine's login reads.
      if (this.expanded.size) { this.labelsOwed = true; this.wasShown = false; }
    }
    const kept = repo ? this.kept(repo, on) : null;
    this.view = this.views[repo] ?? null;
    if (kept) this.startOn(kept.ranked);
    this.repo = repo; this.root = root; this.on = on; this.error = null;
    // Kept by a version that didn't note priority labels: shown, and read again at once.
    this.issues = kept?.issues ?? []; this.fetched = kept?.ranked === undefined ? 0 : kept.fetched;
    this.total = kept?.total ?? 0;
  }

  // Settled once per visit to a repository: the view doesn't change under the pointer when a first
  // priority label is made.
  startOn(ranked) {
    if (ranked !== undefined) this.start ??= ranked ? "priority" : "type";
  }

  remember(key, root, repo, on) {
    delete this.places[key];
    this.places[key] = { root, repo, on };
    const keys = Object.keys(this.places);
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_PLACES))) delete this.places[k];
    store("places", JSON.stringify(this.places));
  }

  forget(key) {
    delete this.places[key];
    store("places", JSON.stringify(this.places));
  }

  kept(repo, on) {
    return this.cache.get(source(repo, on));
  }

  // Keep a repository's issues for the next switch; the oldest go when there are too many.
  keep(from, issues, fetched, ranked = this.cache.get(from)?.ranked, total = this.cache.get(from)?.total) {
    this.cache.delete(from);
    this.cache.set(from, { issues, fetched, ranked, total });
    this.saveCache();
  }

  // GitHub refused a read: what was kept from before goes, also from the list. True if it was on screen.
  drop(from, turn) {
    if (turn <= (this.newest.get(from) ?? 0)) return false;   // a later read was let in
    this.newest.set(from, turn);
    if (this.cache.delete(from)) this.saveCache();
    if (source(this.repo, this.on) !== from) return false;
    this.issues = []; this.total = 0;
    return true;
  }

  saveCache() {
    while (this.cache.size > KEEP_REPOS) this.cache.delete(this.cache.keys().next().value);
    let text = JSON.stringify([...this.cache]);
    while (bytes(text) > KEEP_BYTES && this.cache.size > 1) {
      this.cache.delete(this.cache.keys().next().value);
      text = JSON.stringify([...this.cache]);
    }
    store("cache", bytes(text) > KEEP_BYTES ? "[]" : text);
  }

  setView(view, cx) {
    this.view = view;
    this.closeMenu(cx);
    if (this.repo) {
      delete this.views[this.repo];
      this.views[this.repo] = view;
      for (const repo of Object.keys(this.views).slice(0, -KEEP_VIEWS)) delete this.views[repo];
      store("views", JSON.stringify(this.views));
    }
    cx.notify();
  }

  // The groups folded now, as `view:group`: the saved ones, or a search's own.
  folded() {
    return this.query.value().trim() ? this.foldedInSearch : this.collapsed;
  }

  fold(k, on) {
    const set = this.folded();
    if (on) set.add(k); else set.delete(k);
    if (set === this.collapsed) store("collapsed", JSON.stringify([...set]));
  }

  // The search text changed: start again at the top of the list.
  searched(cx) {
    if (!this.query.value().trim()) this.foldedInSearch.clear();
    this.scroll.scroll_to_item(0);
    cx.notify();
  }

  clearSearch() {
    if (this.query.value()) this.query.set_value("");
    this.foldedInSearch.clear();
  }

  // Escape in the search field: clear it, or leave it when it is empty.
  searchKey(key, cx) {
    if (key !== "escape") return false;
    if (this.query.value()) { this.clearSearch(); this.searched(cx); } else this.query.blur();
    return true;
  }

  // A key in the open Group by menu: ↑/↓ move, Enter chooses (Escape is the popover's). True when taken.
  menuKey(key, views, cx) {
    if (!this.menu) return false;
    const at = Math.max(0, views.findIndex(v => v.id === this.menu.at)), n = views.length;
    if (key === "down") this.menu.at = views[(at + 1) % n].id;
    else if (key === "up") this.menu.at = views[(at + n - 1) % n].id;
    else if (key === "enter") this.setView(views[at].id, cx);
    else return false;
    cx.notify();
    return true;
  }

  searchField(t) {
    return h_flex().id("issues-search").flex_1().min_w(0).h(24).px(7).gap(5).items_center().rounded(6).border_1()
      .border_color(this.querying ? t.accent : t.input).bg(t.background).cursor_text()
      .tooltip("Search titles, numbers, labels and assignees (#12 for a number, @name for an assignee)")
      .on_click(() => this.query.focus())
      .on_key_down((e, cx) => { if (this.searchKey(e.key, cx)) cx.stop_propagation(); })
      .child(svg("mods/workspace-chrome/search.svg").flex_none().size(11).text_color(t.dim))
      .child(div().flex_1().min_w(0).child(Input.new(this.query).w_full().text_size(11.5).text_color(t.foreground)))
      .when(Boolean(this.query.value()), el => el.child(div().id("issues-search-clear").flex_none().size(16).flex().items_center().justify_center()
        .rounded(4).cursor_pointer().hover(s => s.bg(t.hover)).tooltip("Clear the search")
        .on_click((_e, cx) => { cx.stop_propagation(); this.clearSearch(); this.searched(cx); this.query.focus(); })
        .child(svg("mods/workspace-chrome/x.svg").size(10).text_color(t.muted))));
  }

  // What the list shows, top to bottom: { g } for a group's header and { g, i } for an issue. Their
  // places are the list's children, so an index here is one to scroll to.
  rows() {
    const folded = this.folded(), out = [];
    for (const g of grouped(this.shownView, search(this.issues, this.query.value()))) {
      out.push({ g });
      if (!folded.has(`${this.shownView}:${g.id}`)) for (const i of g.issues) out.push({ g, i });
    }
    return out;
  }

  // A row in its frame. The frame of the row the keys act on holds the keyboard, and has a border only
  // while it does (the app draws that by itself: the panel isn't drawn again when the keyboard leaves).
  // The frame, not the row: Enter and Space on the element that holds the keyboard also count as a
  // click on it, which folded again what the key had just unfolded.
  framed(id, row, active, t) {
    const frame = div().id(`row-${id}`).flex_none().rounded(7).border_1().border_color("#00000000").child(row);
    return active ? frame.track_focus(this.handle).focus(s => s.border_color(t.accent)) : frame;
  }

  // A click on a row: the keys go on from it.
  clicked(g, i) {
    this.cursor = { group: g.id, number: i?.number ?? null };
    this.handle.focus();
  }

  // Where the keyboard is among the rows: its own row, else the same issue in another group (after
  // another view was chosen), else its group's header, else the first row.
  at(rows) {
    const c = this.cursor;
    if (!c) return 0;
    const own = rows.findIndex(r => r.g.id === c.group && (r.i?.number ?? null) === c.number);
    if (own >= 0) return own;
    const same = c.number === null ? -1 : rows.findIndex(r => r.i?.number === c.number);
    return Math.max(0, same >= 0 ? same : rows.findIndex(r => r.g.id === c.group));
  }

  moveTo(rows, index) {
    const r = rows[index];
    if (!r) return;
    this.cursor = { group: r.g.id, number: r.i?.number ?? null };
    this.scroll.scroll_to_item(index);
  }

  // From the search field to the list: its first issue.
  toList(cx) {
    const rows = this.rows();
    this.handle.focus();
    this.moveTo(rows, rows.findIndex(r => r.i));
    cx.notify();
  }

  // Give the keyboard back to the pane it came from.
  leave() {
    const f = focused();
    if (f?.pane) {
      run("pane.focus", { pane: f.pane });
      if (panes().some(p => p.pane === f.pane && p.mod === "file-editor")) run("file-editor.focus");
    } else if (f?.terminal) run("pane.focus", { terminal: f.terminal });
  }

  // A key for the list. Only while the panel itself has the keyboard: a text field or the Group by
  // menu in it keeps its own keys, and one with ⌘, Ctrl or Alt is a shortcut of the app.
  listKey(e, cx) {
    const m = e.modifiers ?? {};
    if (!this.handle.is_focused() || m.platform || m.control || m.alt) return;
    const key = HANGUL[e.key] ?? e.key, rows = this.rows(), at = this.at(rows), { g, i } = rows[at] ?? {};
    const folded = g && this.folded().has(`${this.shownView}:${g.id}`), open = i && this.expanded.has(i.number);
    const moving = ["up", "down", "left", "right", "home", "end"].includes(key);
    if (e.is_held && !moving) return cx.stop_propagation();   // once a press: no row of browser tabs
    if (key === "escape") this.leave();
    else if (key === "/") this.query.focus();
    else if (key === "g") this.openMenu(cx);
    else if (key === "r") this.refresh(cx, true);
    else if (!g) return;
    else if (key === "up" && at === 0) this.query.focus();
    else if (key === "up") this.moveTo(rows, at - 1);
    else if (key === "down") this.moveTo(rows, Math.min(rows.length - 1, this.cursor ? at + 1 : at));
    else if (key === "home") this.moveTo(rows, 0);
    else if (key === "end") this.moveTo(rows, rows.length - 1);
    else if (key === "enter" || key === "space" || (key === "right" && (i ? !open : folded)) || (key === "left" && (i ? open : !folded))) {
      this.moveTo(rows, at);
      if (i) this.expand(i.number, cx); else this.toggle(g.id, cx);
    } else if (key === "left" && i) this.moveTo(rows, rows.findIndex(r => r.g === g));
    else if (key === "c" && i) this.copyForAgent(i, cx);
    else if (key === "o" && i) this.open(i.url, cx);
    else if (!moving) return;
    cx.stop_propagation();
    cx.notify();
  }

  // Open the Group by menu from the keyboard, which goes back to the list once it closes.
  openMenu(cx) {
    this.menu = { at: this.shownView, back: true };
    cx.timer.after(40, () => { if (this.menu) this.menuFocus.focus(); });
    cx.notify();
  }

  closeMenu(cx) {
    const back = this.menu?.back;
    this.menu = null;
    if (back) cx.timer.after(40, () => { if (!this.menu) this.handle.focus(); });
    cx.notify();
  }

  // "Group by <view>", and the menu of views it opens.
  groupBy(views, view, t) {
    const button = h_flex().id("group-by").flex_none().h(24).px(8).gap(5).items_center().rounded(6).text_size(11.5).cursor_pointer()
      .role("button").accessibility_label(`Group by ${views.find(v => v.id === view).label}`)
      .bg(this.menu ? t.selected : t.raised).hover(s => s.bg(t.hover))
      .child(div().text_color(t.muted).child("Group by"))
      .child(div().font_medium().child(views.find(v => v.id === view).label))
      .child(svg("mods/workspace-chrome/chevron-down.svg").size(11).text_color(t.dim));
    const list = v_flex().id("group-by-menu").role("menu").track_focus(this.menuFocus).w(150).mt(4).p(4).rounded(8)
      .bg(t.popover).border_1().border_color(t.border).shadow_lg().text_color(t.foreground).text_size(12)
      .on_key_down((e, cx) => { if (this.menuKey(e.key, views, cx)) cx.stop_propagation(); })
      .children(views.map(v => h_flex().id(`view-${v.id}`).role("menu_item").h(26).px(7).gap(7).items_center().rounded(5).cursor_pointer()
        .when(this.menu?.at === v.id, el => el.bg(t.selected))
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.setView(v.id, cx))
        .child(div().flex_1().child(v.label))
        .when(v.id === view, el => el.child(svg("mods/workspace-chrome/check.svg").size(12).text_color(t.accent)))));
    return Popover.new("group-by-popover").anchor("top_left").open(Boolean(this.menu)).track_focus(this.menuFocus)
      .on_open_change((open, cx) => { if (!open) return this.closeMenu(cx); this.menu = { at: view }; cx.notify(); })
      .trigger(button).content(list);
  }

  toggle(group, cx) {
    const k = `${this.shownView}:${group}`;
    this.fold(k, !this.folded().has(k));
    cx.notify();
  }

  expand(number, cx) {
    if (this.expanded.has(number)) { this.expanded.delete(number); this.stopAsking(number); } else this.expanded.add(number);
    if (this.expanded.has(number)) this.loadLabels(cx);   // which priority labels the repository has
    cx.notify();
  }

  // Read GitHub again now, even if a read is under way (it may have started before a write).
  reread(cx) {
    this.ticket = null; this.loading = false;
    this.refresh(cx);
  }

  // An issue of a repository on a machine, as `saving` knows it.
  id(number, repo = this.repo, on = this.on) { return `${source(repo, on)}#${number}`; }

  here(repo, on) { return source(repo, on) === source(this.repo, this.on); }

  // Change one kept issue in place, so a write shows before GitHub is read again; what its
  // labels say (priority, type, area) is read again from them. A repository no longer shown has
  // its kept issues changed, and is read again when it shows.
  patch(repo, on, number, change) {
    const from = source(repo, on);
    const edit = list => list.map(i => {
      if (i.number !== number) return i;
      const next = { ...i, ...change(i) };
      return { ...next, ...classify(next.names, next.issueType ?? null), updated: Date.now() };
    });
    this.newest.set(from, ++this.turn);   // a read begun before this write doesn't know of it
    if (this.here(repo, on)) { this.issues = edit(this.issues); this.keep(from, this.issues, this.fetched); return; }
    const kept = this.cache.get(from);
    if (kept) this.keep(from, edit(kept.issues), 0);
  }

  // `done` takes what `work` answered; it returns false when nothing was written after all.
  // A failed change may have made some of its steps (a priority is an add and a remove), so
  // GitHub is read again then too.
  write(number, kind, cx, work, done) {
    const repo = this.repo, root = this.root, on = this.on, id = this.id(number);
    if (this.saving.has(id)) return;
    this.stopAsking(number);
    this.saving.set(id, kind); this.failed.delete(number); cx.notify();
    cx.spawn(async cx => {
      let read = true;
      try {
        const result = await work(repo, root, on, cx);
        read = done(result, repo, on) !== false;
      } catch (e) {
        if (this.here(repo, on)) this.failed.set(number, String(e?.message ?? e));
        if (kind !== "edit") this.labelsAgain(repo, on, cx);
      } finally {
        this.saving.delete(id);
        if (read) this.readAgain(repo, on, cx);
        cx.notify();
      }
    });
  }

  // The shown repository is read now if the panel is on screen; else, and one no longer shown, when it
  // shows again: by then the focused folder may be another, and nothing may run for it out of sight.
  readAgain(repo, on, cx) {
    const from = source(repo, on), kept = this.cache.get(from);
    if (this.here(repo, on)) {
      if (this.shown()) return this.reread(cx);
      this.owed = true; this.wasShown = false;
    }
    if (kept) this.keep(from, kept.issues, 0);
  }

  stopAsking(number) {
    if (this.asking?.number === number) this.asking = null;
  }

  setPriority(i, priority, cx, create = false) {
    if (priority === i.priority) return;
    this.write(i.number, "priority", cx, (repo, root, on) => setPriority(repo, i.number, priority, create, root, on), (label, repo, on) => {
      if (label?.missing) {
        if (this.here(repo, on)) this.asking = { number: i.number, name: label.missing, why: "It has no priority labels yet.", yes: cx => this.setPriority(i, priority, cx, true) };
        return false;
      }
      // A label made just now: the levels offered are those the repository has from now on.
      const known = this.repoLabels.get(source(repo, on));
      if (label && Array.isArray(known) && !known.some(l => l.name === label.name)) known.push(label);
      this.patch(repo, on, i.number, x => {
        const labels = x.labels.filter(l => !isPriority(l.name));
        if (label) labels.unshift(label);
        return { labels, names: labels.map(l => l.name) };
      });
    });
  }

  // The label picker of a card: the repository's labels (read once per repository), filtered
  // by what is typed; a click adds or removes one, Enter adds the one typed in full or asks to create it.
  startPicking(i, cx) {
    this.stopPicking();
    const filter = InputState.new({ placeholder: "Filter, or a new label name" });
    const picking = this.picking = { number: i.number, filter, text: "", focused: false };
    filter.on("change", (_e, cx) => { picking.text = filter.value(); this.stopAsking(picking.number); cx.notify(); });
    filter.on("focus", (_e, cx) => { picking.focused = true; cx.notify(); });
    filter.on("blur", (_e, cx) => { picking.focused = false; cx.notify(); });
    filter.on("submit", (_e, cx) => {
      const issue = this.issues.find(x => x.number === picking.number);
      const [first] = this.choices(picking);
      if (!issue || !picking.text.trim()) return;
      if (first?.exact) this.toggleLabel(issue, first.label, cx); else this.askLabel(issue, picking.text.trim(), cx);
    });
    this.loadLabels(cx);
    cx.timer.after(40, () => filter.focus());
    cx.notify();
  }

  stopPicking() {
    if (!this.picking) return;
    this.stopAsking(this.picking.number);
    this.picking.filter.release();
    this.picking = null;
  }

  // A repository's labels may have changed: read them again for an open card, once the panel is on
  // screen (`due`). Otherwise the next card to unfold reads them.
  labelsAgain(repo, on, cx) {
    this.repoLabels.delete(source(repo, on));
    if (!this.here(repo, on) || !this.expanded.size) return;
    if (this.shown()) this.loadLabels(cx); else { this.labelsOwed = true; this.wasShown = false; }
  }

  // The shown repository's labels as this machine's login read them: an array once read.
  labels() { return this.repoLabels.get(source(this.repo, this.on)); }

  loadLabels(cx) {
    const repo = this.repo, root = this.root, on = this.on, from = source(repo, on), reading = {};
    if (!repo || this.repoLabels.has(from)) return;
    this.repoLabels.set(from, reading);
    // Forgotten or read again meanwhile (`labelsAgain`): what this read brings is old.
    const current = () => this.repoLabels.get(from) === reading;
    cx.spawn(async cx => {
      try {
        const labels = await listLabels(repo, root, on);
        if (current()) this.repoLabels.set(from, labels);
      } catch (e) {
        if (!current()) return;
        this.repoLabels.delete(from);
        if (this.picking && this.here(repo, on)) this.failed.set(this.picking.number, String(e?.message ?? e));
      }
      cx.notify();
    });
  }

  // The labels to show in a picker, priority labels left out: matches of the typed text first.
  choices(picking) {
    const all = this.labels();
    if (!Array.isArray(all)) return [];
    const q = picking.text.trim().toLowerCase();
    return all.filter(l => !isPriority(l.name) && (!q || l.name.toLowerCase().includes(q)))
      .map(l => ({ label: l, exact: l.name.toLowerCase() === q }))
      .sort((a, b) => b.exact - a.exact || (q ? a.label.name.toLowerCase().indexOf(q) - b.label.name.toLowerCase().indexOf(q) : 0));
  }

  toggleLabel(i, label, cx) {
    const has = i.names.includes(label.name);
    this.write(i.number, "labels", cx, (repo, root, on) => (has ? removeLabel : addLabel)(repo, i.number, label.name, root, on), (_done, repo, on) =>
      this.patch(repo, on, i.number, x => {
        const labels = has ? x.labels.filter(l => l.name !== label.name) : [...x.labels, { name: label.name, color: label.color }];
        return { labels, names: labels.map(l => l.name) };
      }));
  }

  askLabel(i, name, cx) {
    if (this.saving.has(this.id(i.number))) return;
    this.asking = { number: i.number, name, why: null, yes: cx => this.newLabel(i, name, cx) };
    cx.notify();
  }

  newLabel(i, name, cx) {
    this.write(i.number, "labels", cx, async (repo, root, on, cx) => {
      // The list may be stale: a label someone made meanwhile is just added (and the list read again).
      let made;
      try { made = await createLabel(repo, { name }, root, on); }
      catch (e) { if (!/already_exists/i.test(String(e?.message ?? e))) throw e; made = { name, color: "#ededed" }; this.labelsAgain(repo, on, cx); }
      const known = this.repoLabels.get(source(repo, on));
      if (Array.isArray(known) && !known.some(l => l.name.toLowerCase() === name.toLowerCase())) known.push(made);
      await addLabel(repo, i.number, name, root, on);
      return made;
    }, (made, repo, on) => {
      this.patch(repo, on, i.number, x => {
        const labels = [...x.labels, { name, color: made.color }];
        return { labels, names: labels.map(l => l.name) };
      });
      if (this.here(repo, on) && this.picking?.number === i.number) { this.picking.filter.set_value(""); this.picking.text = ""; }
    });
  }

  startEditing(i, cx) {
    if (this.drafts.has(i.number)) return;
    const title = InputState.new({ value: i.title, placeholder: "Title" });
    const body = TextareaState.new({ value: i.body, placeholder: "Description (Markdown)" });
    body.set_auto_grow(6, 24);
    const draft = { number: i.number, title, body, base: { title: i.title, body: i.body }, focused: null };
    for (const [state, name] of [[title, "title"], [body, "body"]]) {
      state.on("focus", (_e, cx) => { draft.focused = name; cx.notify(); });
      state.on("blur", (_e, cx) => { if (draft.focused === name) { draft.focused = null; cx.notify(); } });
    }
    title.on("submit", (_e, cx) => this.save(i.number, cx));
    body.on("submit", (e, cx) => { if (e?.secondary) this.save(i.number, cx); });
    this.drafts.set(i.number, draft);
    this.failed.delete(i.number);
    cx.timer.after(40, () => body.focus());
    cx.notify();
  }

  stopEditing(number) {
    const draft = this.drafts.get(number);
    if (!draft) return;
    draft.title.release(); draft.body.release();
    this.drafts.delete(number);
  }

  save(number, cx) {
    const e = this.drafts.get(number);
    if (!e || this.saving.has(this.id(e.number))) return;
    const typed = e.title.value(), title = typed.trim(), body = e.body.value();
    if (!title) { this.failed.set(e.number, "The title can't be empty."); cx.notify(); return; }
    // Only what changed is written: a description left alone stays as GitHub has it.
    const change = {};
    if (title !== e.base.title.trim()) change.title = title;
    if (tidyBody(body) !== e.base.body) change.body = body;
    if (!Object.keys(change).length) { this.stopEditing(number); cx.notify(); return; }
    this.write(e.number, "edit", cx, (repo, root, on) => editIssue(repo, e.number, change, e.base, root, on), (_done, repo, on) => {
      const saved = { title: change.title ?? e.base.title, body: "body" in change ? tidyBody(change.body) : e.base.body };
      this.patch(repo, on, e.number, () => saved);
      if (this.drafts.get(number) !== e) return;
      // Typed on while it was saving: the fields stay, and the next Save starts from what was saved.
      if (e.title.value() === typed && e.body.value() === body) this.stopEditing(number); else e.base = saved;
    });
  }

  // On this computer, whichever machine the repository is on. The app takes only http(s) addresses:
  // a relative link in an issue's body opens nothing.
  open(url, cx) {
    try { cx.open_url(url); } catch (e) { console.log(`issues: couldn't open ${url}: ${e?.message ?? e}`); }
  }

  // Copied to be pasted: the keyboard goes back to the pane.
  copyForAgent(i, cx) {
    cx.write_to_clipboard(forAgent(this.repo, i));
    if (this.handle.is_focused()) this.leave();
    const mark = this.copied = { number: i.number };   // its button says so for a moment
    cx.timer.after(1500, cx => { if (this.copied === mark) { this.copied = null; cx.notify(); } });
    cx.notify();
  }

  // Scroll to an issue in this view and light it for a moment; one not in the list opens on GitHub.
  // So does one of another repository, whose number may be some other issue's here. One the search
  // leaves out ends the search.
  jump({ number, url, elsewhere }, cx) {
    if (elsewhere) return this.open(url, cx);
    const view = this.shownView, among = list => list.some(i => i.number === number);
    if (among(this.issues) && !among(search(this.issues, this.query.value()))) this.clearSearch();
    const group = grouped(view, search(this.issues, this.query.value())).find(g => g.issues.some(i => i.number === number));
    if (!group) return this.open(url, cx);
    const k = `${view}:${group.id}`;
    if (this.folded().has(k)) this.fold(k, false);
    const rows = this.rows();
    this.moveTo(rows, rows.findIndex(r => r.i?.number === number));
    this.flash = number;
    const mark = this.flash;
    cx.timer.after(1800, cx => { if (this.flash === mark) { this.flash = null; cx.notify(); } });
    cx.notify();
  }

  chip(id, text, color, t, { tip, click, strong } = {}) {
    return div().id(id).px(5).h(18).flex().items_center().rounded(4).text_size(10.5)
      .text_color(color ?? t.muted).bg(strong ? (color ?? t.muted) + "22" : t.raised)
      .when(Boolean(tip), el => el.tooltip(tip))
      .when(Boolean(click), el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((e, cx) => { cx.stop_propagation(); click(cx); }))
      .child(text);
  }

  priorityColors(t) {
    return [t.ansi1, t.ansi3, t.ansi4, t.dim];
  }

  row(g, i, t) {
    const PRIORITY = this.priorityColors(t);
    const chips = [], name = d => `${d.elsewhere ?? ""}#${d.number}`;
    for (const d of i.blockedBy) chips.push(this.chip(`by-${i.number}-${name(d)}`, `waits ${name(d)}`, t.blocked, t,
      { strong: true, tip: `Can start once ${name(d)} ${d.title} is done`, click: cx => this.jump(d, cx) }));
    for (const d of i.blocking) chips.push(this.chip(`blk-${i.number}-${name(d)}`, `→ ${name(d)}`, t.accent, t,
      { tip: `Blocks ${name(d)} ${d.title}`, click: cx => this.jump(d, cx) }));
    if (i.parent) chips.push(this.chip(`up-${i.number}`, `parent ${name(i.parent)}`, t.muted, t,
      { tip: i.parent.title, click: cx => this.jump(i.parent, cx) }));
    if (i.sub) chips.push(this.chip(`sub-${i.number}`, `sub ${i.sub.completed}/${i.sub.total}`, i.sub.completed === i.sub.total ? t.done : t.muted, t, { tip: "Sub-issues done/total" }));
    // Labels, priority ones left out (the card shows P0-P3), and the ones the list is grouped by.
    // Area and type labels show without their prefix. A GitHub issue type shows as a plain chip.
    const view = this.shownView;
    if (i.issueType && view !== "type") chips.push(div().h(18).px(5).flex().items_center().rounded(4).border_1().border_color(t.border)
      .text_size(10.5).text_color(t.muted).child(i.issueType));
    for (const l of i.labels) {
      if (isPriority(l.name)) continue;
      const area = areaOf(l.name), type = typeOf(l.name);
      if (view === "area" && area) continue;
      if (view === "type" && type && !i.issueType) continue;
      chips.push(h_flex().gap(4).h(18).items_center().text_size(10.5).text_color(t.muted)
        .child(div().size(8).rounded_full().bg(l.color).border_1().border_color(t.input))
        .child(area ?? type ?? l.name));
    }
    const meta = [ago(i.updated), i.comments ? `${i.comments} comment${i.comments === 1 ? "" : "s"}` : null, i.assignees.length ? i.assignees.join(", ") : null].filter(Boolean).join(" · ");
    const open = this.expanded.has(i.number);
    return v_flex().id(`issue-${i.number}`).w_full().px(7).py(5).gap(4).rounded(7).cursor_pointer()
      .when(open, el => el.bg(t.raised))
      .when(this.flash === i.number, el => el.bg(t.selected))
      .when(!open, el => el.hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => { this.clicked(g, i); this.expand(i.number, cx); })
      .child(h_flex().gap(6).items_start()
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).flex_none().mt(3).size(10).text_color(t.dim))
        .when(i.priority !== null, el => el.child(div().flex_none().mt(1).px(4).rounded(4).text_size(10).font_semibold()
          .text_color(PRIORITY[i.priority]).bg(PRIORITY[i.priority] + "26").child(`P${i.priority}`)))
        .child(div().flex_none().text_color(t.dim).text_size(11.5).mt(1).child(`#${i.number}`))
        .child(div().flex_1().min_w(0).whitespace_normal().text_color(isBlocked(i) ? t.muted : t.foreground).child(i.title)))
      .when(chips.length > 0, el => el.child(h_flex().flex_wrap().gap(4).children(chips)))
      .child(div().text_size(10.5).text_color(t.dim).child(meta))
      .when(open, el => el.child(this.body(i, t)));
  }

  // The unfolded part of a card: what to do with the issue (copy, edit, open on GitHub), its
  // priority (click one to set it) and labels, and its body as Markdown or the fields that edit it.
  // Clicks in here don't fold the card, so the text can be selected and its links followed.
  body(i, t) {
    const saving = this.saving.get(this.id(i.number)), failed = this.failed.get(i.number);
    const editing = this.drafts.get(i.number);
    const PRIORITY = this.priorityColors(t);
    // The levels the repository has labels for (all four, made as `priority:P<n>`, when it has none).
    const known = this.labels(), labels = Array.isArray(known) ? known : [];
    const levels = Array.isArray(known) ? priorityLevels(known) : [0, 1, 2, 3];
    if (i.priority !== null && !levels.includes(i.priority)) levels.push(i.priority);
    const choices = [...levels.sort(), null].map(p => {
      const on = p === i.priority, color = p === null ? t.muted : PRIORITY[p];
      return this.chip(`set-${i.number}-${p ?? "none"}`, p === null ? "None" : `P${p}`, on ? color : t.muted, t, {
        strong: on,
        tip: p === null ? "Remove the priority" : `Set priority to P${p} (label ${priorityLabel(p, labels)?.name ?? `priority:P${p}`})`,
        click: saving || on ? null : cx => this.setPriority(i, p, cx),
      });
    });
    const field = (name, el) => div().id(`field-${name}-${i.number}`).w_full().px(8).py(5).rounded(6).border_1()
      .border_color(editing.focused === name ? t.accent : t.input).bg(t.background).cursor_text()
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .child(el.w_full().text_size(12).text_color(t.foreground));
    return v_flex().id(`body-${i.number}`).mt(2).pt(8).gap(8).border_t(1).border_color(t.border).cursor_default()
      .on_click((_e, cx) => cx.stop_propagation())
      // Above the body, which can be long: in reach as soon as the card unfolds.
      .when(!editing, el => el.child(h_flex().flex_wrap().gap(6)
        .child(this.chip(`copy-${i.number}`, this.copied?.number === i.number ? "Copied" : "Copy for agent", t.accent, t,
          { strong: true, tip: "Copy the title, description and URL, to paste into an agent's prompt (C)", click: cx => this.copyForAgent(i, cx) }))
        .child(this.chip(`edit-${i.number}`, "Edit", t.muted, t, { tip: "Edit the title and body", click: cx => this.startEditing(i, cx) }))
        .child(this.chip(`gh-${i.number}`, "Open on GitHub ↗", t.accent, t, { strong: true, tip: "Open in the browser (O)", click: cx => this.open(i.url, cx) }))))
      .child(h_flex().gap(4).items_center().flex_wrap()
        .child(div().text_size(10.5).text_color(t.dim).mr(2).child("Priority"))
        .children(choices)
        .when(saving === "priority", el => el.child(svg("mods/workspace-chrome/spinner.svg").ml(2).size(11).text_color(t.dim).spin(900))))
      .child(this.labelRow(i, t, saving))
      .when(this.asking?.number === i.number, el => el.child(this.question(this.asking, t)))
      .child(editing
        ? v_flex().gap(6)
            .child(field("title", Input.new(editing.title)))
            .child(field("body", Textarea.new(editing.body))
              .on_key_down((e, cx) => { if (e.key === "enter" && (mac() ? e.modifiers?.platform : e.modifiers?.control)) { this.save(i.number, cx); cx.stop_propagation(); } }))
        : i.body
          ? div().text_size(12).whitespace_normal().child(TextView.markdown(`md-${i.number}`, i.body).selectable(true)
              .on_link_click((url, cx) => this.open(url, cx)))
          : div().text_size(11.5).text_color(t.dim).child("No description."))
      .when(Boolean(failed), el => el.child(div().p(6).rounded(6).bg(t.ansi1 + "18").text_size(11).text_color(t.ansi1).whitespace_normal().child(failed)))
      .when(Boolean(editing), el => el.child(h_flex().gap(6).items_center()
        .child(this.chip(`save-${i.number}`, saving === "edit" ? "Saving…" : "Save", t.accent, t,
          { strong: true, tip: `Save the title and body to GitHub (${mac() ? "⌘↩" : "Ctrl+Enter"})`, click: saving ? null : cx => this.save(i.number, cx) }))
        .child(this.chip(`cancel-${i.number}`, "Cancel", t.muted, t,
          { tip: "Drop the changes", click: saving ? null : cx => { this.stopEditing(i.number); this.failed.delete(i.number); cx.notify(); } }))));
  }

  // Only a click answers it: the Enter that asked, pressed twice, must not also say yes.
  question(q, t) {
    return v_flex().id(`ask-${q.number}`).p(8).gap(6).rounded(6).border_1().border_color(t.accent).bg(t.background).text_size(11.5)
      .child(div().whitespace_normal().child(`Create the label "${q.name}" in ${this.repo}?${q.why ? ` ${q.why}` : ""}`))
      .child(h_flex().gap(6)
        .child(this.chip(`ask-yes-${q.number}`, "Create label", t.accent, t, { strong: true, click: cx => { this.asking = null; q.yes(cx); cx.notify(); } }))
        .child(this.chip(`ask-no-${q.number}`, "Cancel", t.muted, t, { click: cx => { this.asking = null; cx.notify(); } })));
  }

  // Labels: a button that opens the picker; the issue's labels already show on the card above.
  labelRow(i, t, saving) {
    const picking = this.picking?.number === i.number ? this.picking : null;
    const row = h_flex().gap(4).items_center()
      .child(div().text_size(10.5).text_color(t.dim).mr(2).child("Labels"))
      .child(this.chip(`labels-${i.number}`, picking ? "Done" : "Edit labels", picking ? t.accent : t.muted, t, {
        strong: Boolean(picking), tip: picking ? "Close the label list" : "Add or remove labels",
        click: cx => { if (picking) this.stopPicking(); else this.startPicking(i, cx); cx.notify(); },
      }))
      .when(saving === "labels", el => el.child(svg("mods/workspace-chrome/spinner.svg").ml(2).size(11).text_color(t.dim).spin(900)));
    if (!picking) return row;
    const known = this.labels();
    const typed = picking.text.trim();
    const choices = this.choices(picking);
    const chips = choices.map(({ label: l }) => {
      const on = i.names.includes(l.name);
      return h_flex().id(`pick-${i.number}-${l.name}`).gap(4).h(20).px(6).items_center().rounded(5).text_size(10.5)
        .text_color(on ? t.foreground : t.muted).bg(on ? l.color + "33" : t.background)
        .border_1().border_color(on ? l.color : t.border)
        .when(Boolean(l.description), el => el.tooltip(l.description))
        .when(!saving, el => el.cursor_pointer().hover(s => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); this.toggleLabel(i, l, cx); }))
        .child(div().size(8).rounded_full().bg(l.color).border_1().border_color(t.input))
        .child(l.name)
        .when(on, el => el.child(div().text_color(t.dim).child("✓")));
    });
    if (typed && Array.isArray(known) && !choices.some(c => c.exact)) {
      chips.push(this.chip(`new-${i.number}`, `+ Create "${typed}"`, t.accent, t,
        { strong: true, tip: "Create this label in the repository and add it (asks first)", click: saving ? null : cx => this.askLabel(i, typed, cx) }));
    }
    return v_flex().gap(6)
      .child(row)
      .child(div().id(`filter-${i.number}`).w_full().h(26).px(8).flex().items_center().rounded(6).border_1()
        .border_color(picking.focused ? t.accent : t.input).bg(t.background).cursor_text()
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(Input.new(picking.filter).w_full().text_size(12).text_color(t.foreground)))
      .child(!Array.isArray(known)
        ? div().text_size(11).text_color(t.dim).child("Reading labels…")
        : chips.length ? h_flex().flex_wrap().gap(4).children(chips)
        : div().text_size(11).text_color(t.dim).child("No labels"));
  }

  render(cx) {
    // Shown again, or a new folder while shown: read it after this render. `cx.notify()` throws
    // during render, and a task's body runs at once up to its first await, so it waits a tick
    // first (calling refresh here directly left the panel stuck on "Loading issues…" until ↻).
    const here = JSON.stringify(location()), shown = !checking() && this.shown();
    if (shown && (!this.wasShown || here !== this.key) && here !== this.queued) {
      this.queued = here;
      cx.spawn(async cx => { await cx.sleep(0); this.queued = null; this.due(cx); });
    }
    this.wasShown = shown;
    // The scrollbar comes with the second draw. After a reload of the mod the window still knows the
    // bar but the scroll handle is new, with no size before its first layout: the app then warns that
    // the bar drives nothing.
    const bar = this.drawn;
    if (!bar && !checking()) { this.drawn = true; cx.spawn(async cx => { await cx.sleep(0); cx.notify(); }); }
    const t = theme(), bare = props()?.bare === true;
    const issues = this.issues;
    // Area only for a repository whose open issues have areas; its view falls back to the starting one.
    const views = VIEWS.filter(v => v.id !== "area" || issues.some(i => i.areas.length));
    const view = this.shownView = views.some(v => v.id === this.view) ? this.view : this.start ?? "priority";
    const text = this.query.value().trim(), found = search(issues, text), folded = this.folded();
    const rows = this.rows(), at = this.at(rows);
    const blocked = issues.filter(isBlocked).length;
    const unranked = issues.filter(i => i.priority === null).length;
    // More are open than were read: say so, in a search too.
    const all = Math.max(this.total, issues.length), open = all > issues.length ? `${issues.length} of ${all} open` : `${issues.length} open`;
    const summary = text ? `${found.length} of ${issues.length} ${all > issues.length ? `read match (${all} open)` : "open match"}` : [open, blocked && `${blocked} blocked`, unranked && `${unranked} no priority`].filter(Boolean).join(" · ");

    const items = [];
    for (const [k, { g, i }] of rows.entries()) {
      if (i) { items.push(this.framed(`${g.id}-${i.number}`, this.row(g, i, t), k === at, t)); continue; }
      const closed = folded.has(`${view}:${g.id}`);
      items.push(this.framed(g.id, h_flex().id(`group-${g.id}`).w_full().h(24).px(5).gap(6).items_center().rounded(6).cursor_pointer()
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => { this.clicked(g); this.toggle(g.id, cx); })
        .child(svg(`mods/workspace-chrome/chevron-${closed ? "right" : "down"}.svg`).size(12).text_color(t.dim))
        .child(div().font_medium().text_size(12).child(g.title))
        .child(div().text_size(11).text_color(t.dim).child(String(g.issues.length))), k === at, t).mt(items.length ? 6 : 0));
    }

    const empty = this.error ? null : this.loading && !issues.length ? "Loading issues…" : !issues.length && this.repo ? "No open issues" : issues.length && !found.length ? "No issues match" : null;

    return v_flex().id("issues").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(12.5)
      .on_key_down((e, cx) => this.listKey(e, cx))
      .when(!rows.length, el => el.track_focus(this.handle))
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      // Header: the repository and a refresh button.
      .child(h_flex().h(32).flex_none().px(14).gap(8).items_center()
        .child(div().font_medium().child("Issues"))
        .when(Boolean(this.repo), el => el.child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(this.repo)))
        .when(!this.repo, el => el.child(div().flex_1()))
        .child(div().id("issues-refresh").size(24).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
          .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip(this.fetched ? `Refresh (last: ${ago(this.fetched)})` : "Refresh")
          .on_click((_e, cx) => this.refresh(cx, true))
          .child(this.loading ? svg("mods/workspace-chrome/spinner.svg").size(13).spin(900) : div().text_size(14).child("↻"))))
      // How the list is grouped, the search, and what is in it.
      .child(h_flex().flex_none().px(10).pb(6).gap(6).items_center()
        .child(this.groupBy(views, view, t))
        .child(this.searchField(t)))
      .when(issues.length > 0, el => el.child(div().flex_none().px(14).pb(6).truncate().text_size(11).text_color(t.dim).child(summary)))
      .when(Boolean(this.error), el => el.child(div().flex_none().mx(10).mb(6).p(8).rounded(6).bg(t.ansi1 + "18").text_size(11).text_color(t.ansi1).whitespace_normal().child(this.error)))
      .child(div().flex_1().min_h(0).relative().border_t(1).border_color(t.border)
        .child(v_flex().id("issues-list").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).p(6).gap(2)
          .children(items)
          .when(Boolean(empty), el => el.child(div().p(8).text_color(t.dim).child(empty))))
        .when(bar, el => el.child(Scrollbar.vertical("issues-list").absolute().inset_0())));
  }
}
