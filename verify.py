#!/usr/bin/env python3
"""Exercise the installed ADE against a disposable App workspace."""
import json
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time

from app_fixture import app, do, snapshot, temporary_workspace, wait_for


def key(value):
    do("ade-prefix.key." + value)


def prefix():
    do("mod.open", name="ade-prefix")
    wait_for(lambda: "ade-prefix" in snapshot()["overlays"], "prefix overlay missing")
    time.sleep(0.12)


def shortcut(value):
    prefix()
    key(value)


def terminal_columns(terminal):
    raw = subprocess.check_output(["hc", "get", terminal, "--json"], text=True)
    return json.loads(raw)["cols"]


def draw(folder):
    subprocess.run(["herdr-app", "shot", str(Path(folder) / "frame.png")],
                   stdout=subprocess.DEVNULL, check=True)


def verify(folder):
    with temporary_workspace(folder, "ADE test", require_ade_layout=True) as fixture:
        verify_shortcuts(folder, fixture)
    print("ADE App integration passed")


def verify_shortcuts(folder, fixture):
    space = fixture["space"]

    def model():
        return next(item for item in app("ls")["spaces"] if item["id"] == space)

    try:
        for closing in ("x", "shift-x", "shift-d"):
            shortcut(closing)
            wait_for(lambda: "confirm" in snapshot()["overlays"], "confirmation for " + closing)
            assert len(model()["tabs"]) == 1, "close must wait for confirmation"
            do("overlay.close")
            wait_for(lambda: "confirm" not in snapshot()["overlays"], "cancel close " + closing)
            assert len(model()["tabs"][0]["terminals"]) == 1, "cancel must keep the terminal"
        shortcut("?")
        key("home")
        key("down")
        key("enter")
        wait_for(lambda: "ade-prefix" not in snapshot()["overlays"], "help Enter dismisses without executing")
        assert len(model()["tabs"]) == 1
        shortcut("?")
        key("/")
        key("ctrl-n")
        key("escape")
        key("?")
        wait_for(lambda: "ade-prefix" not in snapshot()["overlays"], "help search Esc and question mark")
        shortcut("c")
        for edit in ("ctrl-e", "ctrl-u", "ctrl-y", "ctrl-y"):
            key(edit)
        do("ade-prefix.submit")
        wait_for(lambda: len(model()["tabs"]) == 2, "new tab")
        assert model()["tabs"][1]["name"] == "22", "TUI prompt cut and yank"
        shortcut("shift-w")
        key("ctrl-e")
        key("ctrl-u")
        do("ade-prefix.submit")
        draw(folder)
        assert "ade-prefix" in snapshot()["overlays"], "blank workspace name must keep editing"
        key("escape")
        wait_for(lambda: "ade-prefix" not in snapshot()["overlays"], "cancel workspace rename")
        assert model()["name"] == "ADE test", "cancel must discard the draft"
        shortcut("shift-t")
        for edit in ("ctrl-e", "ctrl-h"):
            key(edit)
        do("ade-prefix.submit")
        wait_for(lambda: model()["tabs"][1]["name"] == "2", "TUI rename edits existing name")
        second_tab = model()["tabs"][1]["id"]
        do("tab.move", id=second_tab, index=1)
        shortcut("2")
        wait_for(lambda: snapshot()["tab"] == fixture["tab"], "tab numbers follow reordering")
        do("tab.move", id=second_tab, index=2)
        do("tab.settle", id=fixture["tab"])
        shortcut("1")
        wait_for(lambda: snapshot()["tab"] == second_tab, "tab numbers skip settled tabs")
        do("tab.select", id=fixture["tab"])
        shortcut("2")
        wait_for(lambda: snapshot()["tab"] == second_tab, "unsettled tabs recover their number")
        draw(folder)
        first = snapshot()["focused_pane"]
        shortcut("v")
        wait_for(lambda: len(model()["tabs"][1]["terminals"]) == 2, "split right")
        draw(folder)
        second = snapshot()["focused_pane"]
        assert first != second
        shortcut("h")
        wait_for(lambda: snapshot()["focused_pane"] == first, "focus pane left")
        shortcut("g")
        key("/")
        key("ctrl-n")
        do("ade-prefix.submit")
        wait_for(lambda: snapshot()["focused_pane"] == second, "Go To search selects next pane")
        shortcut("g")
        key("home")
        key("end")
        key("escape")
        shortcut("h")
        wait_for(lambda: snapshot()["focused_pane"] == first, "return to left pane")
        shortcut("w")
        key("tab")
        wait_for(lambda: snapshot()["focused_pane"] == second, "cycle panes in workspace navigation")
        wait_for(lambda: "ade-prefix" not in snapshot()["overlays"], "pane cycle exits workspace navigation")
        shortcut("w")
        key("up")
        assert snapshot()["space"] == space, "workspace preview does not switch before Enter"
        key("escape")
        wait_for(lambda: "ade-prefix" not in snapshot()["overlays"], "cancel workspace preview")
        assert snapshot()["space"] == space
        all_spaces = app("ls")["spaces"]
        local = [entry for entry in all_spaces if not entry.get("machine")]
        shortcut("w")
        key("home")
        key("ctrl-n")
        key("enter")
        target = local[min(1, len(local) - 1)]
        wait_for(lambda: snapshot()["space"] == target["id"], "preview then confirm by keyboard")
        do("space.select", id=space)
        if len(local) < min(9, len(all_spaces)):
            shortcut("w")
            key(str(len(local) + 1))
            assert snapshot()["space"] == space and "ade-prefix" in snapshot()["overlays"], (
                "a missing workspace number must not select another machine")
            key("escape")
        for index, other in enumerate(local[:9], start=1):
            if other["id"] == space:
                continue
            shortcut("w")
            key(str(index))
            wait_for(lambda: snapshot()["space"] == other["id"], "workspace number selects its row")
            do("space.select", id=space)
            break
        draw(folder)
        shortcut("shift-h")
        wait_for(lambda: model()["tabs"][1]["terminals"][0]["pane"] == second, "swap panes")
        draw(folder)
        terminal = model()["tabs"][1]["terminals"][0]["terminal"]
        cols = terminal_columns(terminal)
        shortcut("r")
        key("l")

        def resized():
            draw(folder)
            return terminal_columns(terminal) != cols

        wait_for(resized, "resize pane")
        key("enter")
        shortcut("e")
        wait_for(lambda: "layout" in snapshot()["overlays"], "scrollback editor")
        do("overlay.close")
        wait_for(lambda: not snapshot()["overlays"], "close scrollback editor")
        shortcut("[")
        key("shift-v")
        key("k")
        assert "ade-prefix" in snapshot()["overlays"], "copy selection mode"
        for command in ("r", "?"):
            do("ade-prefix.prefix")
            key(command)
            do("ade-prefix.prefix")
            key("enter")
            assert "ade-prefix" in snapshot()["overlays"], "closing modal restores copy selection"
        do("ade-prefix.prefix")
        key("f11")
        assert "ade-prefix" in snapshot()["overlays"], "unbound prefix returns to copy"
        do("ade-prefix.prefix")
        do("ade-prefix.prefix")
        wait_for(lambda: "ade-prefix" in snapshot()["overlays"], "literal prefix returns to copy")
        do("ade-prefix.prefix")
        key("tab")
        wait_for(lambda: snapshot()["focused_pane"] != second, "switch away from copy pane")
        shortcut("tab")
        wait_for(lambda: snapshot()["focused_pane"] == second, "switch back to copy pane")
        shortcut("[")
        key("escape")
        assert "ade-prefix" in snapshot()["overlays"], "first Esc clears restored selection"
        key("q")
        wait_for(lambda: not snapshot()["overlays"], "exit copy mode")

        wait = r"printf '\033]7501;state=blocked:app=ade-test\007'; sleep 15"
        agent = do("tab.new", name="ADE status fixture", argv=["/bin/sh", "-c", wait])
        wait_for(lambda: any(p["status"] == "blocked" for t in model()["tabs"]
                            for p in t["terminals"]), "core status arrived")
        do("tab.select", id=fixture["tab"])
        shortcut("o")
        wait_for(lambda: snapshot()["tab"] == agent["tab"], "focus agent wanting attention")
        assert not snapshot()["errors"], snapshot()["errors"]

        # Wait for the interactive shell's startup files and the raw reader.
        raw = r"stty -echo raw; printf 'ADE-ready\r\n'; od -An -t x1 -N 1; stty sane"
        for name in ("ADE literal key fixture", "Herdr TUI / fixture"):
            literal = do("tab.new", name=name, argv=["/bin/sh", "-c", raw])

            def screen():
                return subprocess.check_output(["hc", "read", literal["terminal"]], text=True)

            wait_for(lambda: "ADE-ready" in screen(), "raw reader ready", seconds=25)
            draw(folder)
            if name.startswith("Herdr TUI /"):
                do("mod.open", name="ade-prefix")
            else:
                prefix()
                do("ade-prefix.prefix")

            wait_for(lambda: any(line.strip() == "02" for line in screen().splitlines()),
                     "literal Ctrl+B did not arrive in " + name)
    except Exception:
        print(snapshot())
        print(model())
        draw(folder)
        raise


if __name__ == "__main__":
    with TemporaryDirectory(prefix="herdr-ade-test-") as folder:
        verify(str(Path(folder).resolve()))
