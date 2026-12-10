#!/usr/bin/env python3
"""Install the personal Herdr layout and its mods into the App's config."""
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
    write_json(keys_path, keys)
    print(backup)


if __name__ == "__main__":
    install()
