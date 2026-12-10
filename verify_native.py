#!/usr/bin/env python3
"""Forward the prefix into a named TUI session with isolated config and state."""
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

from app_fixture import do, temporary_workspace, wait_for


def verify(folder):
    config = Path(folder) / "config.toml"
    config.write_text("onboarding = false\n[update]\nversion_check = false\nmanifest_check = false\n")
    settings = {"HERDR_CONFIG_PATH": str(config), "XDG_CONFIG_HOME": folder, "XDG_STATE_HOME": folder}
    env = {**os.environ, **settings}
    tui = [str(Path.home() / ".local/bin/herdr"), "--session", "adecheck"]

    def tabs():
        result = subprocess.run([*tui, "tab", "list"], env=env, text=True, capture_output=True)
        return json.loads(result.stdout)["result"]["tabs"] if result.returncode == 0 else []

    with temporary_workspace(folder, "ADE TUI integration"):
        try:
            argv = ["/usr/bin/env", *(f"{name}={value}" for name, value in settings.items()), *tui]
            tab = do("tab.new", name="Herdr TUI / fixture", argv=argv)
            terminal = tab["terminal"]

            def screen():
                return subprocess.check_output(["hc", "read", terminal], text=True)

            wait_for(lambda: len(tabs()) == 1, "isolated TUI server did not start", seconds=20)
            wait_for(lambda: any(mark in screen() for mark in ("┌", "│")),
                     "client did not render the test session", seconds=20)
            # Only send input when the client is visibly in our isolated cwd.
            if Path(folder).name not in screen():
                print(repr("\n".join(screen().splitlines()[:4])[:500]))
                raise RuntimeError("test cwd not present in screen")
            do("mod.open", name="ade-prefix")
            wait_for(lambda: "PREFIX" in screen(), "App did not deliver the TUI prefix", seconds=5)
            subprocess.run(["hc", "keys", terminal, "c"], check=True, stdout=subprocess.DEVNULL)
            wait_for(lambda: "new tab" in screen(), "TUI did not open the new tab prompt", seconds=5)
            subprocess.run(["hc", "keys", terminal, "enter"], check=True, stdout=subprocess.DEVNULL)
            wait_for(lambda: len(tabs()) == 2, "TUI did not create a tab", seconds=5)
        finally:
            subprocess.run([*tui, "server", "stop"], env=env, capture_output=True)
    print("Native TUI attach and Ctrl+B c Enter passed on the temporary server")


if __name__ == "__main__":
    with TemporaryDirectory(prefix="ade-", dir="/tmp") as folder:
        verify(folder)
