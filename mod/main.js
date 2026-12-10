// The Issues panel: the open GitHub issues of the repository the focused pane is in, grouped
// four ways (priority, flow, area, type), with what blocks what. A click on an issue unfolds
// its body under it (and a button to open it on GitHub); a click on a `#N` it waits on jumps
// to that issue in the list.
//
//   refresh()   finds the repository (git, then `gh repo view`) and reads its issues (data.js)
//   due()       on a timer: reads again when the folder changed, or every few minutes while shown
//   render()    the header, the view switch, a one-line summary and the grouped list
//
// Switching projects is instant for a folder seen before: which repository a folder belongs to
// is remembered (↻ looks it up again), and the last few repositories' issues are kept and shown
// at once while GitHub is read again in the background.
//
// Priority comes from `priority:P0`..`priority:P3` labels, dependencies from GitHub's own
// "blocked by" relations and sub-issues. Nothing here writes to GitHub.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, ScrollHandle, TextView } from "gpui-base";
import { spaces, panes, focused, exec, theme, props, window, layout, nextCommand, checking } from "herdr";
import { repoOf, fetchIssues, grouped, VIEWS, ago } from "./data.js";

const EVERY = 5 * 60 * 1000;
const FRESH = 60 * 1000;       // a repository read this recently isn't read again on a switch
const KEEP_REPOS = 6;          // repositories whose issues are kept between switches and restarts
const KEEP_PLACES = 60;        // folders whose repository is remembered
const KEEP_BYTES = 2 << 20;    // most `localStorage` the kept issues may take

function load(name, fallback) {
  try { return JSON.parse(localStorage.getItem(name) ?? "null") ?? fallback; } catch { return fallback; }
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder || null, on };
}

// Is a block showing this mod on screen: no hidden column above it, and the chosen child of every stack?
function shownInLayout(node, parents = []) {
  if (!node || typeof node !== "object") return false;
  if (node.content?.mod === "issues") {
    const chain = [...parents, node];
    return chain.every((n, k) => !n.hidden && (n.type !== "stack" || !chain[k + 1] || n.active === chain[k + 1].id));
  }
  return (node.children ?? []).some(c => shownInLayout(c, [...parents, node]));
}

export default class Issues extends View {
  init(_props, cx) {
    this.view = localStorage.getItem("view") ?? "priority";
    try { this.collapsed = new Set(JSON.parse(localStorage.getItem("collapsed") ?? "[]")); } catch { this.collapsed = new Set(); }
    this.issues = []; this.repo = null; this.root = null; this.on = null; this.key = null;
    this.loading = false; this.error = null; this.fetched = 0; this.flash = null;
    this.expanded = new Set();
    // Folder (`{cwd, on}`) → { root, repo }, and repo → { issues, fetched }, most recent last.
    this.places = load("places", {});
    this.cache = new Map(load("cache", []));
    this.scroll = ScrollHandle.new();
    if (checking()) return;
    this.refresh(cx);
    cx.timer.every(20000, cx => this.due(cx));
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        if (command === "refresh") this.refresh(cx, true);
      }
    });
  }

  shown() {
    return window()?.visible !== false && shownInLayout(layout());
  }

  due(cx) {
    const key = JSON.stringify(location());
    if (key !== this.key) return this.refresh(cx);
    if (this.shown() && Date.now() - this.fetched > EVERY) this.refresh(cx);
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
    const ticket = this.ticket = {};
    this.loading = true; cx.notify();
    cx.spawn(async cx => {
      try {
        let root = place?.root, repo = place?.repo;
        if (!repo) {
          const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
          if (this.ticket !== ticket) return;
          root = top.code === 0 ? top.stdout.trim() : null;
          if (!root) { this.forget(key); this.show(null, null, on); this.error = "Not a git repository"; return; }
          // Several folders share a git root: ask `gh` only for a root not seen yet (or on ↻).
          repo = force ? null : Object.values(this.places).find(p => p.root === root && p.on === on)?.repo;
          if (!repo) {
            const found = await repoOf(root, on);
            if (this.ticket !== ticket) return;
            if (!found.repo) { this.forget(key); this.show(null, root, on); this.error = /no git remotes/i.test(found.error ?? "") ? "This git repository has no remote. Add one with `git remote add origin <url>`, then refresh." : `Couldn't find the GitHub repository${found.error ? `: ${found.error}` : ""}`; return; }
            repo = found.repo;
          }
          this.remember(key, root, repo, on);
          if (repo !== this.repo) this.show(repo, root, on);
        }
        const issues = await fetchIssues(repo, root, on), fetched = Date.now();
        this.keep(repo, issues, fetched);   // kept even if the panel has moved on meanwhile
        if (this.ticket !== ticket) return;
        this.issues = issues; this.error = null; this.fetched = fetched;
      } catch (e) {
        if (this.ticket === ticket) { this.error = String(e?.message ?? e); this.fetched = Date.now(); }
      } finally {
        if (this.ticket === ticket) this.loading = false;
        cx.notify();
      }
    });
  }

  // Switch the panel to a repository, with its kept issues if there are any.
  show(repo, root, on) {
    if (repo !== this.repo) { this.flash = null; this.expanded.clear(); }
    const kept = repo ? this.cache.get(repo) : null;
    this.repo = repo; this.root = root; this.on = on; this.error = null;
    this.issues = kept?.issues ?? []; this.fetched = kept?.fetched ?? 0;
  }

  remember(key, root, repo, on) {
    delete this.places[key];
    this.places[key] = { root, repo, on };
    const keys = Object.keys(this.places);
    for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_PLACES))) delete this.places[k];
    localStorage.setItem("places", JSON.stringify(this.places));
  }

  forget(key) {
    if (!(key in this.places)) return;
    delete this.places[key];
    localStorage.setItem("places", JSON.stringify(this.places));
  }

  // Keep a repository's issues for the next switch; the oldest go when there are too many.
  keep(repo, issues, fetched) {
    this.cache.delete(repo);
    this.cache.set(repo, { issues, fetched });
    while (this.cache.size > KEEP_REPOS) this.cache.delete(this.cache.keys().next().value);
    let text = JSON.stringify([...this.cache]);
    while (text.length > KEEP_BYTES && this.cache.size > 1) {
      this.cache.delete(this.cache.keys().next().value);
      text = JSON.stringify([...this.cache]);
    }
    localStorage.setItem("cache", text.length > KEEP_BYTES ? "[]" : text);
  }

  setView(view, cx) {
    this.view = view;
    localStorage.setItem("view", view);
    cx.notify();
  }

  toggle(group, cx) {
    const k = `${this.view}:${group}`;
    if (this.collapsed.has(k)) this.collapsed.delete(k); else this.collapsed.add(k);
    localStorage.setItem("collapsed", JSON.stringify([...this.collapsed]));
    cx.notify();
  }

  expand(number, cx) {
    if (this.expanded.has(number)) this.expanded.delete(number); else this.expanded.add(number);
    cx.notify();
  }

  open(url) {
    exec("open", [url]).catch(() => {});
  }

  // Scroll to an issue in this view and light it for a moment; one not in the list opens on GitHub.
  jump(number, cx) {
    const groups = grouped(this.view, this.issues);
    const group = groups.find(g => g.issues.some(i => i.number === number));
    if (!group) return this.open(`https://github.com/${this.repo}/issues/${number}`);
    const k = `${this.view}:${group.id}`;
    if (this.collapsed.has(k)) { this.collapsed.delete(k); localStorage.setItem("collapsed", JSON.stringify([...this.collapsed])); }
    let index = 0;
    for (const g of groups) {
      index++;
      if (g === group) { index += g.issues.findIndex(i => i.number === number); break; }
      if (!this.collapsed.has(`${this.view}:${g.id}`)) index += g.issues.length;
    }
    this.flash = number;
    this.scroll.scroll_to_item(index);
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

  row(i, t) {
    const PRIORITY = [t.ansi1, t.ansi3, t.ansi4, t.dim];
    const chips = [];
    for (const d of i.blockedBy) chips.push(this.chip(`by-${i.number}-${d.number}`, `waits #${d.number}`, t.blocked, t,
      { strong: true, tip: `Can start once #${d.number} ${d.title} is done`, click: cx => this.jump(d.number, cx) }));
    for (const d of i.blocking) chips.push(this.chip(`blk-${i.number}-${d.number}`, `→ #${d.number}`, t.accent, t,
      { tip: `Blocks #${d.number} ${d.title}`, click: cx => this.jump(d.number, cx) }));
    if (i.parent) chips.push(this.chip(`up-${i.number}`, `parent #${i.parent.number}`, t.muted, t,
      { tip: i.parent.title, click: cx => this.jump(i.parent.number, cx) }));
    if (i.sub) chips.push(this.chip(`sub-${i.number}`, `sub ${i.sub.completed}/${i.sub.total}`, i.sub.completed === i.sub.total ? t.done : t.muted, t, { tip: "Sub-issues done/total" }));
    for (const l of i.labels) {
      if (l.name.startsWith("priority:")) continue;
      if (this.view === "area" && l.name.startsWith("area:")) continue;
      chips.push(h_flex().gap(4).h(18).items_center().text_size(10.5).text_color(t.muted)
        .child(div().size(8).rounded_full().bg(l.color).border_1().border_color(t.input))
        .child(l.name.startsWith("area:") ? l.name.slice(5) : l.name));
    }
    const meta = [ago(i.updated), i.comments ? `${i.comments} comment${i.comments === 1 ? "" : "s"}` : null, i.assignees.length ? i.assignees.join(", ") : null].filter(Boolean).join(" · ");
    const open = this.expanded.has(i.number);
    return v_flex().id(`issue-${i.number}`).flex_none().px(8).py(6).gap(4).rounded(7).cursor_pointer()
      .when(open, el => el.bg(t.raised))
      .when(this.flash === i.number, el => el.bg(t.selected))
      .when(!open, el => el.hover(s => s.bg(t.hover)))
      .on_click((_e, cx) => this.expand(i.number, cx))
      .child(h_flex().gap(6).items_start()
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).flex_none().mt(3).size(10).text_color(t.dim))
        .when(i.priority !== null, el => el.child(div().flex_none().mt(1).px(4).rounded(4).text_size(10).font_semibold()
          .text_color(PRIORITY[i.priority]).bg(PRIORITY[i.priority] + "26").child(`P${i.priority}`)))
        .child(div().flex_none().text_color(t.dim).text_size(11.5).mt(1).child(`#${i.number}`))
        .child(div().flex_1().min_w(0).whitespace_normal().text_color(i.blockedBy.length ? t.muted : t.foreground).child(i.title)))
      .when(chips.length > 0, el => el.child(h_flex().flex_wrap().gap(4).children(chips)))
      .child(div().text_size(10.5).text_color(t.dim).child(meta))
      .when(open, el => el.child(this.body(i, t)));
  }

  // The unfolded part of a card: the issue's body as Markdown and a way to open it on GitHub.
  // Clicks in here don't fold the card, so the text can be selected and its links followed.
  body(i, t) {
    return v_flex().id(`body-${i.number}`).mt(2).pt(8).gap(8).border_t(1).border_color(t.border).cursor_default()
      .on_click((_e, cx) => cx.stop_propagation())
      .child(i.body
        ? div().text_size(12).whitespace_normal().child(TextView.markdown(`md-${i.number}`, i.body).selectable(true)
            .on_link_click(url => this.open(url)))
        : div().text_size(11.5).text_color(t.dim).child("No description."))
      .child(h_flex().child(this.chip(`gh-${i.number}`, "Open on GitHub ↗", t.accent, t, { strong: true, click: () => this.open(i.url) })));
  }

  render(cx) {
    // A new folder: read it after this render. `cx.notify()` throws during render, and a task's
    // body runs at once up to its first await, so it waits a tick first (calling refresh here
    // directly left the panel stuck on "Loading issues…" until ↻).
    const here = JSON.stringify(location());
    if (!checking() && here !== this.key && here !== this.queued) {
      this.queued = here;
      cx.spawn(async cx => { await cx.sleep(0); this.queued = null; this.refresh(cx); });
    }
    const t = theme(), bare = props()?.bare === true;
    const issues = this.issues, groups = grouped(this.view, issues);
    const blocked = issues.filter(i => i.blockedBy.length).length;
    const deciding = issues.filter(i => i.names.includes("needs-decision")).length;
    const unranked = issues.filter(i => i.priority === null).length;
    const summary = [`${issues.length} open`, blocked && `${blocked} blocked`, deciding && `${deciding} needs decision`, unranked && `${unranked} no priority`].filter(Boolean).join(" · ");

    const items = [];
    for (const g of groups) {
      const closed = this.collapsed.has(`${this.view}:${g.id}`);
      items.push(h_flex().id(`group-${g.id}`).flex_none().h(26).mt(items.length ? 6 : 0).px(6).gap(6).items_center().rounded(6).cursor_pointer()
        .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.toggle(g.id, cx))
        .child(svg(`mods/workspace-chrome/chevron-${closed ? "right" : "down"}.svg`).size(12).text_color(t.dim))
        .child(div().font_medium().text_size(12).child(g.title))
        .child(div().text_size(11).text_color(t.dim).child(String(g.issues.length))));
      if (!closed) for (const i of g.issues) items.push(this.row(i, t));
    }

    const empty = this.error ? null : this.loading && !issues.length ? "Loading issues…" : !issues.length && this.repo ? "No open issues" : null;

    return v_flex().id("issues").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(12.5)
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
      // The four ways to group.
      .child(h_flex().flex_none().px(10).pb(6).gap(4).children(VIEWS.map(v =>
        div().id(`view-${v.id}`).flex_1().h(24).flex().items_center().justify_center().rounded(6).text_size(11.5).cursor_pointer()
          .bg(this.view === v.id ? t.selected : t.raised).text_color(this.view === v.id ? t.foreground : t.muted)
          .hover(s => s.bg(t.hover)).on_click((_e, cx) => this.setView(v.id, cx)).child(v.label))))
      .when(issues.length > 0, el => el.child(div().flex_none().px(14).pb(6).text_size(11).text_color(t.dim).child(summary)))
      .when(Boolean(this.error), el => el.child(div().flex_none().mx(10).mb(6).p(8).rounded(6).bg(t.ansi1 + "18").text_size(11).text_color(t.ansi1).whitespace_normal().child(this.error)))
      .child(div().flex_1().min_h(0).relative().border_t(1).border_color(t.border)
        .child(v_flex().id("issues-list").absolute().inset_0().overflow_y_scroll().track_scroll(this.scroll).p(6).gap(2)
          .children(items)
          .when(Boolean(empty), el => el.child(div().p(8).text_color(t.dim).child(empty))))
        .child(Scrollbar.vertical("issues-list").absolute().inset_0()));
  }
}
