"""Run checks in a disposable Herdr App workspace and restore the user's focus."""
from contextlib import contextmanager
import json
import subprocess
import time


def app(*args, **values):
    command = ["herdr-app", *args]
    if values:
        command.append(json.dumps(values))
    return json.loads(subprocess.check_output(command, text=True))


def do(command, **args):
    return app("do", command, **args)


def snapshot():
    return app("status")


def wait_for(check, label, seconds=6):
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(0.05)
    raise AssertionError(label)


@contextmanager
def temporary_workspace(folder, name, *, require_ade_layout=False):
    before = snapshot()
    if any(overlay not in {"toast", "omarchy-toast"} for overlay in before["overlays"]):
        raise SystemExit("Close the current Herdr overlay before running this test.")
    if require_ade_layout and before["layout"] not in {"herdr-ade", "herdr-ade-omarchy"}:
        raise SystemExit("Switch to an ADE layout before running this test.")

    workspace = do("space.new", name=name, folder=str(folder), machine="")
    try:
        yield workspace
    finally:
        try:
            if snapshot()["overlays"]:
                do("overlay.close")
        finally:
            do("space.close", id=workspace["space"], confirmed=True)
            if before["space"]:
                do("space.select", id=before["space"])
            if before["tab"]:
                do("tab.select", id=before["tab"])
            if before["focused_pane"]:
                do("pane.focus", pane=before["focused_pane"])
