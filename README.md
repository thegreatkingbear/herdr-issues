# herdr-issues

A Herdr app mod that shows GitHub issues in the right-hand panel.
It reads the open issues of the repository the focused terminal is in with `gh`, and groups them four ways.
From an unfolded card you can also set an issue's priority and labels and edit its title and body; nothing else is written to GitHub.

| View | Grouped by |
|---|---|
| Priority | `priority:P0`–`priority:P3` labels; issues without one go under "No priority" |
| Flow | Ready to start · Needs decision (`needs-decision`) · Waiting on other issues (open blocked-by) |
| Area | `area:*` labels |
| Type | bug · test-failure · verification · balance · performance · feature · tech-debt · idea · inbox |

- Order within a group: priority → `release` → `bug`/`test-failure` → blocks the most other issues → most recently updated.
- Dependencies come from GitHub's built-in "blocked by" relations and sub-issues. Each issue shows
  `waits #N` (must finish first), `→ #N` (issues this one blocks), `parent #N` and `sub 1/3`.
  Clicking a `#N` chip scrolls to that issue, or opens it on GitHub if it isn't in the list.
- Clicking an issue unfolds its body (Markdown) under the card, with an "Open on GitHub ↗" button;
  click the card again to fold it.
- In an unfolded card, **Priority** P0–P3 · None sets the issue's `priority:*` label (its other
  `priority:*` labels are removed; a missing `priority:P*` label is created in the repository).
  **Edit labels** lists the repository's labels (priority ones left out): click one to add or remove it,
  type to filter, and Enter or **+ Create "…"** makes a label the repository doesn't have and adds it.
  **Edit** turns the title and body into fields: Save (or ⌘↩) writes them to GitHub, Cancel drops them.
  Save is refused if the issue was changed on GitHub after editing started.
- Labels are free-form on GitHub. The panel only gives meaning to `priority:P0`–`P3`, `area:*`,
  the type names below and `needs-decision`; any other label shows as a chip on the card. The panel reloads every 5 minutes (only while shown),
  when you move to another folder, a few seconds after a commit, merge, pull or push moves the repository's
  branches (checked every 20 seconds with `git`, while shown), and when you click ↻.

## Requirements

- The Herdr app (`herdr-app`) on macOS. Issues are opened with `open`.
- A `gh` login (`gh auth status`). For a terminal on a remote machine, that machine's `gh` is used.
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
- Tab button: `tabs-names/main.js` is backed up to `main.js.before-issues` before it is changed. If a
  Power Tools update removes the button, run the script again. If the spot to patch can't be found,
  nothing is changed and the script says so.

## Layout of the repository

```
mod/main.js      the panel: header, view switch, summary, grouped list
mod/data.js      gh GraphQL queries, grouping and sorting (no UI)
mod/mod.json     the Herdr mod manifest (command palette: "GitHub Issues: refresh")
install.py       the install script
tests/           node tests/grouping.test.mjs
```
