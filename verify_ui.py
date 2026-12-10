#!/usr/bin/env python3
"""Capture interaction states in an Omarchy window using temporary local workspaces."""
import argparse
import json
import os
from contextlib import ExitStack
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
import time

from app_fixture import app, do, snapshot, temporary_workspace, wait_for
from verify import key, shortcut


def capture(output, name):
    # Allow the mod's notification to reach the compositor before taking the frame.
    time.sleep(0.15)
    subprocess.run(["herdr-app", "shot", str(output / (name + ".png"))], check=True,
                   stdout=subprocess.DEVNULL)
    errors = snapshot()["errors"]
    assert not errors, (name, errors)
    print(name, flush=True)


def check_help_geometry(output):
    app_home = Path(os.environ.get("HERDR_APP_HOME", Path.home() / ".config/herdr-app"))
    theme = json.loads((app_home / "themes/herdr-ade-omarchy.json").read_text())
    fill = theme["colors"]["popover"]
    def bounds(name):
        return subprocess.check_output(
            ["magick", str(output / name), "-gravity", "southeast", "-crop", "38%x65%+0+0",
             "+repage", "-alpha", "off", "-fill", "black", "+opaque", fill,
             "-fill", "white", "-opaque", fill, "-format", "%@", "info:"], text=True)
    first, last = bounds("05-help-first.png"), bounds("06-help-last.png")
    assert first == last and not first.startswith("0x"), ("help popup moved or resized", first, last)


def verify_ui(output):
    if snapshot()["layout"] != "herdr-ade-omarchy":
        raise SystemExit("Select the Omarchy layout in the verification window.")
    with TemporaryDirectory(prefix="ade-ui-") as temp, ExitStack() as cleanup:
        folder = Path(temp) / "checkout"
        folder.mkdir()
        subprocess.run(["git", "init", "-q", str(folder)], check=True)
        (folder / "feature.txt").write_text("Herdr ADE\n")
        for name in ("Build", "Review", "Tests", "Release", "Tools", "Workspace UI"):
            space = cleanup.enter_context(temporary_workspace(folder, name))
        tabs = [space["tab"]]
        for name in ("Build", "Logs", "Review", "Tests", "Docs", "Release", "Tools",
                     "Release notes · 验证中文和长标签在全屏下的显示"):
            tabs.append(do("tab.new", space=space["space"], name=name)["tab"])
        def shot(name):
            capture(output, name)

        shot("01-tabs-last")
        shortcut("1")
        wait_for(lambda: snapshot()["tab"] == tabs[0], "first numbered tab")
        shot("02-tabs-first")
        shortcut("w")
        key("home")
        shot("03-workspace-preview")
        key("end")
        assert snapshot()["space"] == space["space"]
        key("escape")
        shortcut("m")
        shot("04-machines")
        key("escape")

        shortcut("?")
        key("home")
        shot("05-help-first")
        key("end")
        shot("06-help-last")
        key("/")
        shot("07-help-search")
        key("escape")
        key("escape")
        shortcut("g")
        key("end")
        shot("08-jump-last")
        key("b")
        shot("09-jump-filter")
        key("a")
        key("/")
        shot("10-jump-search")
        key("escape")
        key("escape")
        shortcut("shift-t")
        key("ctrl-u")
        shot("11-rename-invalid")
        do("ade-prefix.submit")
        assert "ade-prefix" in snapshot()["overlays"]
        key("ctrl-y")
        shot("12-rename-restored")
        key("escape")
        shortcut("shift-d")
        wait_for(lambda: "confirm" in snapshot()["overlays"], "close confirmation")
        shot("13-confirm")
        do("overlay.close")
        assert snapshot()["tab"] == tabs[0]

        first = snapshot()["focused_pane"]
        shortcut("v")
        wait_for(lambda: snapshot()["focused_pane"] != first, "new split focused")
        shot("14-split-new")
        split = snapshot()["focused_pane"]
        shortcut("h")
        wait_for(lambda: snapshot()["focused_pane"] != split, "move focus left")
        shot("14-split-left")
        shortcut("l")
        wait_for(lambda: snapshot()["focused_pane"] == split, "move focus right")
        shot("15-split-right")
        shortcut("z")
        shot("16-zoom")
        shortcut("z")
        shortcut("r")
        key("l")
        shot("17-resize")
        key("escape")
        shortcut("[")
        key("shift-v")
        shot("18-copy")
        key("q")

        for panel in ("files", "changes", "ade-inbox"):
            do("layout.select", stack="panel-body", child=panel)
            do("layout.show", id="panel")
            shot("19-" + panel)

        clean = Path(temp) / "clean"
        clean.mkdir()
        subprocess.run(["git", "init", "-q", str(clean)], check=True)
        with temporary_workspace(clean, "Clean checkout"):
            do("layout.show", id="panel")
            for panel in ("files", "changes"):
                do("layout.select", stack="panel-body", child=panel)
                shot("19-empty-" + panel)

        report = Path(temp) / "status"
        script = r'''last=""
while test -f "$1"; do
    state=$(cat "$1")
    if test -n "$state" && test "$state" != "$last"; then
        printf '\033]7501;state=%s:app=ade-ui\007' "$state"
        last=$state
    fi
    sleep 0.15
done'''
        report.write_text("working")
        agent = do("tab.new", space=space["space"], name="Review agent",
                   argv=["/bin/sh", "-c", script, "ade-ui", str(report)])
        do("tab.select", id=tabs[0])

        def agent_status(target):
            workspace = next(s for s in app("ls")["spaces"] if s["id"] == space["space"])
            tab = next(t for t in workspace["tabs"] if t["id"] == target["tab"])
            return tab["terminals"][0].get("status")

        for state in ("working", "blocked", "done"):
            report.write_text(state)
            wait_for(lambda: agent_status(agent) == state, "OSC 7501 / " + state, seconds=20)
            if state == "working":
                do("layout.show", id="agents")
            shot("20-agent-" + state)
        shortcut("o")
        wait_for(lambda: snapshot()["tab"] == agent["tab"], "go to agent notification")
        shot("21-agent-focused")
        peer_report = Path(temp) / "second-status"
        peer_report.write_text("working")
        peer = do("tab.new", space=space["space"], name="Second agent",
                  argv=["/bin/sh", "-c", script, "ade-ui", str(peer_report)])
        wait_for(lambda: agent_status(peer) == "working", "second Agent in sidebar")
        shot("21-agents-sort")
        report.write_text("blocked")
        done_report = Path(temp) / "finished-status"
        done_report.write_text("working")
        finished = do("tab.new", space=space["space"], name="Finished agent",
                      argv=["/bin/sh", "-c", script, "ade-ui", str(done_report)])
        do("tab.select", id=tabs[0])
        wait_for(lambda: agent_status(finished) == "working", "third Agent started")
        done_report.write_text("done")
        wait_for(lambda: [agent_status(t) for t in (agent, finished, peer)] == ["blocked", "done", "working"],
                 "three toolbar counters")
        shot("21-agent-counters")
        do("tab.close", id=finished["tab"], confirmed=True)
        do("tab.close", id=peer["tab"], confirmed=True)
        do("tab.close", id=agent["tab"], confirmed=True)
        wait_for(lambda: all(t["id"] not in {agent["tab"], peer["tab"]}
                             for s in app("ls")["spaces"] if s["id"] == space["space"]
                             for t in s["tabs"]), "test agents removed")
        # Draw the new count before sampling the layout after its deferred collapse.
        subprocess.run(["herdr-app", "shot", str(Path(temp) / "last-agent-transition.png")],
                       check=True, stdout=subprocess.DEVNULL)
        shot("21-agents-after-close")
        # The highlighted result must survive a live removal above it.
        do("tab.select", id=tabs[4])
        wait_for(lambda: snapshot()["tab"] == tabs[4], "select target")
        shortcut("g")
        key("down")
        do("tab.close", id=tabs[1], confirmed=True)
        assert "ade-prefix" in snapshot()["overlays"]
        key("enter")
        wait_for(lambda: "ade-prefix" not in snapshot()["overlays"], "confirm live selection")
        wait_for(lambda: snapshot()["tab"] == tabs[5], "keep target after a background tab closes")

        shortcut("shift-r")
        wait_for(lambda: "ade-prefix" not in snapshot()["overlays"], "configuration check finished")
        shot("22-notification")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="a new directory for local screenshots")
    parser.add_argument("--check-pixels", action="store_true",
                        help="use ImageMagick to compare the rendered bounds of the help popup")
    args = parser.parse_args()
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    verify_ui(output)
    if args.check_pixels:
        check_help_geometry(output)
