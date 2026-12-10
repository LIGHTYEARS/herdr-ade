#!/usr/bin/env python3
"""Forward the prefix into a named TUI session with isolated config and state."""
import json
import os
from pathlib import Path
import subprocess as sp
import tempfile
import time

def do(command, **args):
    return json.loads(sp.check_output(["herdr-app", "do", command, json.dumps(args)]))

def wait(check, reason, seconds=20):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if check():
            return
        time.sleep(.2)
    raise RuntimeError(reason)

status = json.loads(sp.check_output(["herdr-app", "status"]))
if any(o != "toast" for o in status["overlays"]):
    raise SystemExit("Close the current Herdr overlay before running this test.")

with tempfile.TemporaryDirectory(prefix="ade-", dir="/tmp") as folder:
    config = Path(folder)/"config.toml"
    config.write_text("onboarding = false\n[update]\nversion_check = false\nmanifest_check = false\n")
    changes = dict(HERDR_CONFIG_PATH=str(config), XDG_CONFIG_HOME=folder, XDG_STATE_HOME=folder)
    env = dict(os.environ, **changes)
    api = [str(Path.home()/".local/bin/herdr"),"--session","adecheck"]
    def tabs():
        result = sp.run([*api,"tab","list"],env=env,text=True,capture_output=True)
        return json.loads(result.stdout)["result"]["tabs"] if result.returncode == 0 else []
    f = do("space.new", name="ADE TUI integration", machine="", folder=folder)
    try:
        t = do("tab.new", name="Herdr TUI / fixture", argv=["/usr/bin/env",
            *(k+"="+v for k,v in changes.items()), *api])
        terminal = t["terminal"]
        wait(lambda: len(tabs()) == 1, "isolated TUI server did not start")
        def screen():
            return sp.check_output(["hc","read",terminal],text=True)
        wait(lambda: "┌" in screen() or "│" in screen(), "client did not render the test session")
        # Only send input when the client is visibly in our isolated cwd.
        if Path(folder).name not in screen():
            print(repr("\n".join(screen().splitlines()[:4])[:500]))
            raise RuntimeError("test cwd not present in screen")
        do("mod.open", name="ade-prefix")
        wait(lambda: "PREFIX" in screen(), "App did not deliver the TUI prefix", seconds=5)
        sp.run(["hc","keys",terminal,"c"],check=True,stdout=sp.DEVNULL)
        wait(lambda: "new tab" in screen(), "TUI did not open the new tab prompt", seconds=5)
        sp.run(["hc","keys",terminal,"enter"],check=True,stdout=sp.DEVNULL)
        wait(lambda: len(tabs()) == 2, "TUI did not create a tab", seconds=5)
        print("Native TUI attach and Ctrl+B c Enter passed on the temporary server")
    finally:
        sp.run([*api,"server","stop"],env=env,capture_output=True)
        do("space.close",id=f["space"],confirmed=True)
        if status["space"]:
            do("space.select", id=status["space"])
        if status["tab"]:
            do("tab.select", id=status["tab"])
        if status["focused_pane"]:
            do("pane.focus", pane=status["focused_pane"])
