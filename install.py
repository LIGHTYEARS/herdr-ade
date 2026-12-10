#!/usr/bin/env python3
"""Install the personal Herdr layout and its mods into the App's config."""
import copy
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from datetime import datetime


SOURCE = Path(__file__).resolve().parent
APP = Path(os.environ.get("HERDR_APP_HOME", Path.home() / ".config/herdr-app"))
LAYOUT = "herdr-ade"
OMARCHY = "herdr-ade-omarchy"
WALLPAPER = Path("backgrounds/ade-omarchy.webp")
OMARCHY_PREVIEW = Path("layouts/herdr-ade-omarchy.png")
MODS = ("ade-prefix", "ade-dock")


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, document):
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as f:
        json.dump(document, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(f.name, path)


def node(tree, identifier):
    if tree.get("id") == identifier:
        return tree
    for child in tree.get("children", []):
        found = node(child, identifier)
        if found is not None:
            return found


def layout():
    tree = read_json(APP / "layouts/main.json")
    stack = node(tree, "panel-body")
    status = node(tree, "work-bottom")
    if stack is None or status is None:
        raise SystemExit("Unsupported Herdr App main layout")
    stack["children"].append({"id": "ade-inbox", "type": "block", "content": {"mod": "ade-dock"}})
    status.update({"type": "block", "size": {"px": 31}, "content": {
        "mod": "ade-dock", "props": {"part": "status"},
    }})
    status.pop("children", None)
    tree.pop("preview", None)
    tree["options"]["sidebar_button"]["default"] = "hide"
    tree["options"]["pane_gaps"]["default"] = "4"
    return tree


def omarchy_layout(base):
    tree = copy.deepcopy(base)
    tree.update({
        "theme": OMARCHY,
        "background": {"image": str(WALLPAPER), "fit": "cover"},
        "gap": 10,
        "padding": 10,
        "terminal_padding": [10, 12],
    })
    tree["options"].pop("pane_gaps", None)

    def tile(identifier, background="chrome"):
        block = node(tree, identifier)
        block.update(background=background, border={"width": 1, "color": "border"})
        block.pop("corners", None)
        block.pop("radius", None)
        return block

    sidebar = node(tree, "sidebar")
    sidebar["gap"] = 8
    sidebar.pop("background", None)
    sidebar["children"].insert(-1, {
        "id": "omarchy-wallpaper", "type": "row", "size": {"px": 64},
        "background": {"image": str(WALLPAPER), "fit": "cover"},
        "border": {"width": 1, "color": "border"}, "children": [],
    })
    node(tree, "sidebar-lists").update(gap=8, resizable=True)
    for identifier in ("sidebar-top", "spaces", "agents", "sidebar-footer", "tabs", "work-bottom"):
        tile(identifier)

    work = node(tree, "work")
    work["gap"] = 8
    bar = node(tree, "work-bottom")
    work["children"].remove(bar)
    work["children"].insert(0, bar)
    body = node(tree, "work-body")
    body["children"] = [node(tree, "sheet")]
    sheet = node(tree, "sheet")
    sheet.pop("background", None)
    sheet.pop("corners", None)
    sheet.pop("divider", None)
    sheet["gap"] = 8
    tile("panel")
    main = node(tree, "main")
    main.pop("background", None)
    main["content"]["pane"].update(
        gap=8, radius=0, lone=True, focus_lone=True,
        border={"width": 1, "color": "border"},
        focus={"width": 2, "color": "accent"},
    )
    return tree


def install_omarchy(base, backup):
    derived = APP / "layouts" / (OMARCHY + ".json")
    theme = APP / "themes" / (OMARCHY + ".json")
    wallpaper = APP / WALLPAPER
    wallpaper.parent.mkdir(exist_ok=True)
    if not wallpaper.exists():
        shutil.copy2(SOURCE / "assets/omarchy/omarchy.webp", wallpaper)
    notice = wallpaper.with_suffix(".LICENSE")
    if not notice.exists():
        shutil.copy2(SOURCE / "assets/omarchy/LICENSE", notice)
    if not theme.exists():
        write_json(theme, read_json(SOURCE / "assets/omarchy/theme.json"))
    preview = APP / OMARCHY_PREVIEW
    shutil.copy2(SOURCE / "assets/omarchy/preview.png", preview)
    tree = read_json(derived) if derived.exists() else omarchy_layout(base)
    updated = {**tree, "preview": str(OMARCHY_PREVIEW)}
    # Older ADE installations pinned both fonts, overriding the Settings pickers.
    for key in ("font", "ui_font"):
        if updated.get(key) == "JetBrains Mono":
            updated.pop(key)
    if tree != updated or not derived.exists():
        if derived.exists():
            shutil.copy2(derived, backup / derived.name)
        write_json(derived, updated)


def install():
    target = APP / "layouts" / (LAYOUT + ".json")
    keys_path = APP / "keys.json"
    keys = read_json(keys_path)
    new_layout = layout()
    bindings = {
        "global": {"ctrl-b": "mod.open:ade-prefix"},
        "terminal": {"ctrl-b": "mod.open:ade-prefix"},
        "mod:ade-prefix": {
            "ctrl-b": "ade-prefix.prefix",
            "escape": "ade-prefix.key.escape",
            "ctrl-[": "ade-prefix.key.escape",
        },
    }
    for key in ("ctrl-f", "ctrl-a", "ctrl-e", "alt-b", "alt-f", "ctrl-h",
                "ctrl-d", "ctrl-u", "ctrl-k", "ctrl-w", "ctrl-backspace",
                "alt-backspace", "alt-d", "ctrl-y", "ctrl-p", "ctrl-n"):
        bindings["mod:ade-prefix"][key] = "ade-prefix.key." + key
    for section, values in bindings.items():
        for key, binding in values.items():
            current = keys.setdefault(section, {}).get(key)
            if current is not None and current != binding:
                raise SystemExit(f"{section}/{key} is already assigned to {current!r}")
            keys[section][key] = binding

    for mod in MODS:
        subprocess.run(["herdr-app", "check", str(SOURCE / "mods" / mod)], check=True)

    backup = APP / "ade-backups" / datetime.now().strftime("%Y%m%d-%H%M%S-%f")
    backup.mkdir(parents=True, mode=0o700)
    shutil.copy2(keys_path, backup / "keys.json")
    if target.exists():
        shutil.copy2(target, backup / target.name)
        # Keep the personal layout's panel choices and sizing on subsequent installs.
        new_layout = read_json(target)
    for mod in MODS:
        destination = APP / "mods" / mod
        if destination.exists():
            shutil.copytree(destination, backup / mod)
        destination.mkdir(exist_ok=True)
        for file in (SOURCE / "mods" / mod).iterdir():
            if file.suffix not in {".js", ".json"}:
                continue
            with tempfile.NamedTemporaryFile(dir=destination, delete=False) as f:
                f.write(file.read_bytes())
            os.replace(f.name, destination / file.name)
    if not target.exists():
        write_json(target, new_layout)
    install_omarchy(new_layout, backup)
    write_json(keys_path, keys)
    print(backup)


if __name__ == "__main__":
    install()
