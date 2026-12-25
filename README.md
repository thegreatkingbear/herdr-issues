# herdr-issues

A Herdr app mod that shows GitHub issues in the right-hand panel.
It reads the open issues of the repository the focused terminal is in with `gh`, and groups them four ways.
From an unfolded card you can also set an issue's priority and labels and edit its title and body; nothing else is written to GitHub.

It works with any repository and needs no settings: it uses GitHub's own issue types, "blocked by"
relations and sub-issues first, and reads labels in the spellings repositories commonly use.

| View | Grouped by |
|---|---|
| Priority | P0 (urgent) to P3 (low), from labels such as `priority:P1`, `P1`, `P1: High`, `priority-2`, `priority: high`, `high priority`, `prio:low` or Kubernetes' `priority/critical-urgent`; levels past 3 (`P4`) count as P3. Issues without one go under "No priority" |
| Flow | Ready to start · Waiting on sub-issues (open sub-issues) · Waiting on other issues (open blocked-by) · Marked as blocked (a label such as `blocked`, `blocked: upstream`, `blocked by …`, `status: blocked` or `S-blocked`, and no open blocked-by) |
| Area | `area:*`, `area/*`, `component:*` and `scope:*` labels. Listed only when an open issue has one |
| Type | The issue's GitHub issue type (Bug, Feature, Task…) when it has one; otherwise `type:*` and `kind/*` labels and the common type labels `bug` · `security` · `performance` · `feature` · `enhancement` · `task` · `refactor` · `tech-debt` · `chore` · `documentation` · `question` |

- Pick the view from **Group by**, with the mouse or with ↑/↓ and Enter once it is open. It is remembered
  per repository. Until you pick one, a repository starts on Type if it has no priority labels, and on
  Priority otherwise.
- **Search** narrows every view to the issues that match all the words typed, in the title, the labels, the
  issue type, the assignees or the start of the number. `#12` is that issue, or the ones whose
  number starts with 12 when there is no open issue 12 in the list. `@name` looks at assignees only. Escape or ×
  clears it.
- Order within a group: priority → `release` → bug → blocks the most other issues → most recently updated.
- Dependencies come from GitHub's built-in "blocked by" relations and sub-issues. Each issue shows
  `waits #N` (must finish first), `→ #N` (issues this one blocks), `parent #N` and `sub 1/3`.
  Clicking a `#N` chip scrolls to that issue, or opens it on GitHub if it isn't in the list. An issue of
  another repository shows as `owner/name#N` and opens there.
- Clicking an issue unfolds its body (Markdown) under the card, with an "Open on GitHub ↗" button;
  click the card again to fold it. **Copy for agent** copies the issue's title, description and URL, ready to
  paste into an agent's prompt.
- In an unfolded card, **Priority** P0–P3 · None sets the issue's priority label and removes its other ones.
  It uses the repository's own label for that level, and offers only the levels the repository has labels for.
  In a repository with no priority labels at all it offers all four, and asks before it makes the one you
  pick (`priority:P0`–`priority:P3`).
  **Edit labels** lists the repository's labels (priority ones left out): click one to add or remove it,
  type to filter, and Enter or **+ Create "…"** adds a label the repository doesn't have, after asking to create it.
  **Edit** turns the title and body into fields: Save (or ⌘↩, Ctrl+Enter outside macOS) writes them to GitHub, Cancel drops them.
  Only what you changed is written, so a description you left alone stays exactly as it was, and text typed while
  a save runs stays in the fields. Several issues can be edited at once, each with its own draft. Going to another repository, or to the same one on another machine, drops the draft.
  Save is refused if the issue was changed on GitHub after editing started. That check
  is made just before the write, and GitHub can't make the write itself conditional, so a change saved elsewhere in
  that same moment is still overwritten.
  A change shows at once, and GitHub is then read again, also after a refused one: a priority is an add and a remove,
  and if the remove is refused the add stays.
- **Keyboard:** go to the panel as to a pane (`pane.go`, ⌘⌥→ by default) or click an issue or a group. These keys act only
  while it has the keyboard, and a border marks the row they act on:

  | Key | |
  |---|---|
  | ↑ ↓ Home End | Move between groups and issues; ↑ on the first row goes to the search field |
  | Enter or Space | Unfold or fold the issue or the group |
  | → ← | Unfold, fold; ← on a folded issue goes to its group |
  | `/` | Search; Enter there goes to the first result |
  | `G` | Group by |
  | `C` | Copy for agent, and back to the pane to paste it |
  | `O` | Open on GitHub |
  | `R` | Refresh |
  | Escape | Back to the pane |

- Up to 500 open issues are read, the last changed first. With more, the line above the list says so ("500 of 812
  open"), and the views and the search cover those 500.
- Labels are free-form on GitHub. The panel only gives meaning to the priority, area, type and blocked
  labels above; any other label shows as a chip on the card.
- While shown, the panel reloads every 5 minutes, when you move to another folder, a few seconds after a
  commit, merge, pull or push moves the repository's branches (checked every 20 seconds with `git`), and
  when you click ↻. While hidden it starts neither `git` nor `gh` by itself, and catches up when it shows again;
  a refresh you asked for is finished.
- After you change a project's remote, click ↻ once from any folder of the checkout. This updates all its folders on
  that machine. Until then the panel keeps reading the old repository. Once GitHub says that your login can't see a repository, its kept issues are dropped.

## Requirements

- The Herdr app (`herdr-app`). Used on macOS; not tried on Windows or Linux yet.
- A `gh` login (`gh auth status`). For a terminal on a remote machine, that machine's `gh` is used,
  and its issues are kept apart from what another machine's login read. A repository on another GitHub host is read
  from and written to that host, and shows as `host/owner/name` (not tried on a real one yet).
- The Issues button in the tab bar is added to Power Tools' `tabs-names` mod. Without that mod,
  only the `panel-body` slot in the layout is created.

## Install and update

```sh
python3 install.py --check      # copy + layout slot + tab button + herdr-app check
```

Safe to run repeatedly; steps already done are skipped. The mod is **copied**, because Herdr does not
notice changes in a symlinked mod folder. Run it again after editing `mod/` and the app reloads right away.

- Layout: defaults to the layout the window is showing now. Pick another with `--layout NAME`.
  Herdr's built-in layouts (`main` and others) are skipped, since the app overwrites them.
- Tab button: the file it goes in (`tabs-names/panels.js`, or `main.js` in older Power Tools) is backed up
  to `<file>.before-issues` before it is changed. If a
  Power Tools update removes the button, run the script again. If the spot to patch can't be found,
  nothing is changed and the script says so.

## Layout of the repository

```
mod/main.js      the panel: header, Group by menu, search, summary, grouped list
mod/data.js      gh GraphQL queries, grouping, searching and sorting (no UI)
mod/mod.json     the Herdr mod manifest (command palette: "GitHub Issues: refresh")
install.py       the install script
tests/           node tests/grouping.test.mjs, node tests/panel.test.mjs
```
