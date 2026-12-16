#!/usr/bin/env python3
"""Install the Issues panel into the Herdr app (idempotent: run it again after every change).

  1. copies mod/ to <herdr home>/mods/issues/ (Herdr reloads it live; it does not follow symlinks)
  2. adds an `issues` block to the layout's right panel stack (`panel-body`)
  3. adds an Issues button to the Power Tools tab bar (`mods/tabs-names`), if that mod is there

Usage: python3 install.py [--layout NAME] [--check]
  --layout  the layout to add the slot to (default: the one the window shows, else herdr-powertools)
  --check   also run `herdr-app check` on the installed mod
Herdr's home is ~/.config/herdr-app, or $HERDR_APP_HOME.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
HOME = Path(os.environ.get("HERDR_APP_HOME", Path.home() / ".config" / "herdr-app"))
MOD_FILES = ["main.js", "data.js", "mod.json", "issues.svg"]
MARK = "mods/issues/issues.svg"


def copy_mod():
    target = HOME / "mods" / "issues"
    if target.is_symlink():
        target.unlink()
    target.mkdir(parents=True, exist_ok=True)
    changed = 0
    for name in MOD_FILES:
        src, dst = HERE / "mod" / name, target / name
        if not dst.exists() or dst.read_bytes() != src.read_bytes():
            shutil.copyfile(src, dst)
            changed += 1
    print(f"mod: {changed} file(s) updated in {target}")


def shown_layout():
    try:
        out = subprocess.run(["herdr-app", "status"], capture_output=True, text=True, timeout=10).stdout
        return json.loads(out).get("layout")
    except Exception:
        return None


def find(node, id_):
    if isinstance(node, dict):
        if node.get("id") == id_:
            return node
        for child in node.get("children", []):
            hit = find(child, id_)
            if hit:
                return hit
    return None


def add_slot(name):
    path = HOME / "layouts" / f"{name}.json"
    if not path.exists():
        print(f"layout: {path} not found, skipped")
        return
    layout = json.loads(path.read_text())
    if layout.get("cloned_from") is None and name in ("main", "terminals", "win98"):
        print(f"layout: {name} is shipped by Herdr; clone it first (mod.clone / layout clone), skipped")
        return
    body = find(layout, "panel-body")
    if body is None:
        print(f"layout: {name} has no panel-body stack, skipped")
        return
    if any(c.get("content", {}).get("mod") == "issues" for c in body.get("children", [])):
        print(f"layout: {name} already has the issues slot")
        return
    body.setdefault("children", []).append(
        {"id": "issues", "type": "block", "content": {"mod": "issues", "props": {"bare": True}}})
    path.write_text(json.dumps(layout, indent=2, ensure_ascii=False) + "\n")
    print(f"layout: added the issues slot to {name}")


# Each edit: (text that must be there once, its replacement). Applied only when MARK is absent.
# Newer Power Tools list the toolbar's panels in panels.js: one line adds the button.
PANELS_EDITS = [
    ('];\n\nexport function panelTools(',
     '  // local: the Issues panel (mods/issues) when the layout gives it a slot.\n'
     f'  {{ id: "issues", mod: "issues", label: "Issues", icon: "{MARK}", width: 70 }},\n'
     '];\n\nexport function panelTools('),
]
# Older ones have the buttons in main.js.
TABS_EDITS = [
    ('const TOOL_WIDTH = { editor: 71, files: 64, search: 78, git: 54, changes: 86 };',
     'const TOOL_WIDTH = { editor: 71, files: 64, search: 78, git: 54, changes: 86, issues: 70 };'),
    ('    const git = findNode(body, "changes")?.content?.mod === "git-panel";\n',
     '    const git = findNode(body, "changes")?.content?.mod === "git-panel";\n'
     '    // local: the Issues panel (mods/issues) when the layout gives it a slot.\n'
     '    const issues = findNode(body, "issues")?.content?.mod === "issues";\n'),
    ('      enabled.includes("changes") && (git ? "git" : "changes"),\n    ].filter(Boolean);',
     '      enabled.includes("changes") && (git ? "git" : "changes"),\n      issues && "issues",\n    ].filter(Boolean);'),
    ('    this.syncPanel(space, panel, body, enabled, cx);',
     '    this.syncPanel(space, panel, body, issues ? [...enabled, "issues"] : enabled, cx);'),
    ('        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", git ? "Git" : "Changes", "mods/changes/changes.svg")))\n',
     '        .when(panelIcons && enabled.includes("changes"), el => el.child(panelButton("changes", git ? "Git" : "Changes", "mods/changes/changes.svg")))\n'
     f'        .when(panelIcons && issues, el => el.child(panelButton("issues", "Issues", "{MARK}")))\n'),
]


def patch_tabs():
    path, edits = HOME / "mods" / "tabs-names" / "panels.js", PANELS_EDITS
    if not path.exists():
        path, edits = path.with_name("main.js"), TABS_EDITS
    if not path.exists():
        print("tabs: no mods/tabs-names (Power Tools); open the panel from the layout instead")
        return
    text = path.read_text()
    if MARK in text:
        print("tabs: the Issues button is already there")
        return
    missing = [old for old, _ in edits if text.count(old) != 1]
    if missing:
        print("tabs: tabs-names changed upstream; these anchors are gone, nothing patched:", file=sys.stderr)
        for old in missing:
            print("  " + old.strip().splitlines()[0][:100], file=sys.stderr)
        return
    for old, new in edits:
        text = text.replace(old, new)
    backup = path.with_name(f"{path.name}.before-issues")
    shutil.copyfile(path, backup)
    path.write_text(text)
    print(f"tabs: added the Issues button (backup: {backup.name})")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--layout")
    ap.add_argument("--check", action="store_true")
    args = ap.parse_args()
    if not HOME.exists():
        sys.exit(f"Herdr app home not found: {HOME}")
    copy_mod()
    add_slot(args.layout or shown_layout() or "herdr-powertools")
    patch_tabs()
    if args.check:
        for mod in ("issues", "tabs-names"):
            if (HOME / "mods" / mod).exists():
                r = subprocess.run(["herdr-app", "check", str(HOME / "mods" / mod)], capture_output=True, text=True)
                print((r.stdout + r.stderr).strip())
                if r.returncode != 0:
                    sys.exit(r.returncode)


if __name__ == "__main__":
    main()
