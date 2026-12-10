"""Exercise the installed Neovim RPC engine using an isolated config and scratch file."""
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

BRIDGE = Path(__file__).resolve().parent / "mods/ade-neovim/bridge.py"


def verify(root):
    env = {**os.environ, "XDG_CONFIG_HOME": str(root / "config"), "XDG_DATA_HOME": str(root / "data"),
           "XDG_STATE_HOME": str(root / "state"), "XDG_CACHE_HOME": str(root / "cache"),
           "NVIM_APPNAME": "ade-test"}
    hello = json.loads(subprocess.check_output([sys.executable, str(BRIDGE), "", str(root)], env=env))
    with socket.create_connection(("127.0.0.1", hello["port"]), timeout=8) as peer, peer.makefile("rb") as stream:
        peer.sendall((hello["token"] + "\n").encode())
        documents = {}

        def key(keys):
            peer.sendall(json.dumps({"key": keys}).encode() + b"\n")

        def wait(predicate):
            until = time.monotonic() + 8
            while time.monotonic() < until:
                message = json.loads(stream.readline())
                if "notice" in message or "error" in message:
                    raise RuntimeError(message)
                model = message.get("model")
                if model is None:
                    if "exit" in message:
                        raise RuntimeError(message)
                    continue
                for window, patch in dict(message["docs"]).items():
                    if "from" in patch:
                        start = patch["from"]
                        documents[window][start:start + patch["remove"]] = patch["lines"]
                    else:
                        documents[window] = patch["lines"]
                if predicate(model):
                    return model
            raise TimeoutError("Neovim did not publish the expected state")

        model = wait(lambda m: m["layout"]["kind"] == "document")
        win = str(model["active"])
        key(":edit sample.txt<CR>i中文😀x<Esc>")
        model = wait(lambda m: documents[win] == ["中文😀x"] and m["mode"] == "n")
        assert model["layout"]["doc"]["cursor"] == [1, 4]
        key("u")
        wait(lambda m: documents[win] == [""])
        key("<C-r>:w<CR>")
        wait(lambda m: documents[win] == ["中文😀x"] and not m["layout"]["doc"]["modified"])
        assert (root / "sample.txt").read_text() == "中文😀x\n"
        key(":vsplit<CR>")
        wait(lambda m: m["layout"]["kind"] == "row" and len(m["layout"]["children"]) == 2)
        key(':call writefile([json_encode(nvim_list_uis())], "uis.json")<CR>:qa<CR>')
        for line in stream:
            if "exit" in json.loads(line):
                break
        assert json.loads((root / "uis.json").read_text()) == []


if __name__ == "__main__":
    with TemporaryDirectory(prefix="ade-semantic-") as folder:
        verify(Path(folder))
    print("Verified native presentation protocol, Unicode editing, undo, save and window splits.")
