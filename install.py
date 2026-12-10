#!/usr/bin/env python3
"""Build and validate the ADE before publishing changed files to the Herdr App."""
from datetime import datetime
import filecmp
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory

from installer.layouts import stage_layouts

SOURCE = Path(__file__).resolve().parent
APP = Path(os.environ.get("HERDR_APP_HOME", Path.home() / ".config/herdr-app"))


def stage_keys(app, stage):
    keys = json.loads((app / "keys.json").read_text(encoding="utf-8"))
    changed = False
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
            if current != binding:
                keys[section][key] = binding
                changed = True

    if changed:
        (stage / "keys.json").write_text(json.dumps(keys, ensure_ascii=False, indent=2) + "\n",
                                         encoding="utf-8")


def stage_mods(app, stage):
    mods = stage / "mods"
    mods.mkdir()
    sources = {
        "ade-prefix": SOURCE / "mods/ade-prefix",
        "ade-neovim": SOURCE / "mods/ade-neovim",
        "ade-dock": SOURCE / "mods/ade-dock",
        "ade-sheet-side": app / "mods/sheet-side",
        "ade-sheet-tabs": app / "mods/sheet-tabs",
    }
    for stock in ("changes", "files", "sheet-pane", "menu", "new-menu", "toast", "agents", "worktree", "machine-add"):
        sources["omarchy-" + stock] = app / "mods" / stock
    for name, source in sources.items():
        target = mods / name
        target.mkdir()
        for path in source.iterdir():
            if path.suffix in {".js", ".json"} and path.name != "jsconfig.json":
                shutil.copyfile(path, target / path.name)

    for helper in ("bridge.py", "session.lua"):
        shutil.copyfile(SOURCE / "mods/ade-neovim" / helper, mods / "ade-neovim" / helper)

    # Herdr resolves relative imports inside each mod's own directory.
    for name in ("ade-sheet-side", "ade-sheet-tabs"):
        for helper in ("shortcut-label.js", "naming.js"):
            shutil.copyfile(mods / "ade-prefix" / helper, mods / name / helper)
    for name in ("ade-prefix", "ade-dock", "ade-sheet-side", "ade-sheet-tabs"):
        shutil.copyfile(SOURCE / "mods/shared/desktop.js", mods / name / "desktop.js")
    shutil.copyfile(mods / "ade-dock/status-icon.js", mods / "omarchy-sheet-pane/status-icon.js")
    for patch in ("numbered-navigation.patch", "omarchy-controls.patch"):
        subprocess.run(["git", "apply", "--no-index", str(SOURCE / "installer" / patch)], cwd=mods, check=True)
    for name in sources:
        subprocess.run(["herdr-app", "check", str(mods / name)], check=True)


def install():
    # Staging on the same filesystem lets Herdr hot-reload only complete files.
    with TemporaryDirectory(prefix=".ade-install-", dir=APP) as folder:
        stage = Path(folder)
        stage_keys(APP, stage)
        stage_layouts(APP, stage, SOURCE / "assets/omarchy")
        stage_mods(APP, stage)
        files = [file.relative_to(stage) for file in stage.rglob("*") if file.is_file()
                 and file.name not in {"jsconfig.json", "gpui-kit.d.ts"}]
        changed = [path for path in files if not (APP / path).exists()
                   or not filecmp.cmp(stage / path, APP / path, shallow=False)]
        retired = [Path("mods/ade-neovim/grid.js")]
        retired = [path for path in retired if (APP / path).is_file()]
        if not changed and not retired:
            print("Herdr ADE is up to date.")
            return

        backup = APP / "ade-backups" / datetime.now().strftime("%Y%m%d-%H%M%S-%f")
        backup.mkdir(parents=True, mode=0o700)
        for path in changed + retired:
            if (APP / path).exists():
                (backup / path).parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(APP / path, backup / path)

        # Publish dependencies before their views and switch layouts and keys last.
        def publish_order(path):
            if path.parts[0] == "mods":
                return 1 if path.name in {"main.js", "mod.json"} else 0
            return {"layouts": 3, "keys.json": 4}.get(path.parts[0], 2)

        for path in sorted(changed, key=publish_order):
            target = APP / path
            target.parent.mkdir(parents=True, exist_ok=True)
            if target.exists():
                shutil.copymode(target, stage / path)
            os.replace(stage / path, target)
        for path in retired:
            (APP / path).unlink()
        print(backup)


if __name__ == "__main__":
    install()
