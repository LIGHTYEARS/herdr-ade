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

        def send(payload):
            peer.sendall(json.dumps(payload).encode() + b"\n")

        def key(keys):
            send({"key": keys})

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
        # Composing text stays local; the native edit callback sends a single
        # commit. A candidate can also replace existing text (reconversion).
        key("A")
        model = wait(lambda m: m["mode"] == "i")
        doc = model["layout"]["doc"]
        def commit(text, **where):
            send({"action":{"type":"composition", "win":doc["win"], "buf":doc["buf"],
                            "tick":doc["tick"], "text":text, **where}})

        commit("拼", atCursor=True, seq=1)
        commit("音", atCursor=True, seq=2)
        model = wait(lambda m: documents[win] == ["中文😀x拼音"])
        doc = model["layout"]["doc"]
        assert doc["compositionAck"] == 2
        commit("输入", atCursor=False, seq=3, **{"from":[1,5], "to":[1,7], "old":"拼音"})
        model = wait(lambda m: documents[win] == ["中文😀x输入"])
        assert model["layout"]["doc"]["compositionAck"] == 3
        key("<Esc>")
        wait(lambda m: m["mode"] == "n")
        key("u")
        wait(lambda m: documents[win] == ["中文😀x"])
        key(":lua vim.diagnostic.set(vim.api.nvim_create_namespace('ade-test'),0,"
            "{{lnum=0,col=0,message='example',severity=2}})<CR>")
        wait(lambda m: (m["layout"]["doc"].get("diagnostic") or {}).get("message") == "example")
        key(':enew<CR>:setlocal bufhidden=wipe noswapfile<CR>'
            ':lua vim.api.nvim_buf_set_lines(0,0,-1,false,{"1abc45","1😀é終","1\\tz","","1xyz45"})<CR>'
            'gg02l<C-v>4jhl')
        # Endpoints are both at screen column three. The second row includes a
        # complete emoji and the third includes a tab intersected by the block.
        model = wait(lambda m: m["mode"] == "\x16")
        assert model["layout"]["doc"]["block"] == [
            [1,2,3], [2,1,3], [3,1,2], [4,0,0], [5,2,3]
        ], model["layout"]["doc"]
        key("l")
        model = wait(lambda m: m["layout"]["doc"]["block"][0] == [1,2,4])
        assert model["layout"]["doc"]["block"][1] == [2,1,5]  # e + combining acute
        key("o")
        model = wait(lambda m: m["layout"]["doc"]["cursor"] == [1,2])
        assert model["layout"]["doc"]["block"][1] == [2,1,5]
        key("<Esc>:lua vim.api.nvim_buf_set_lines(0,0,-1,false,vim.fn['repeat']({'abcdefgh'},8000))<CR>gg0l<C-v>G")
        model = wait(lambda m: m["mode"] == "\x16" and m["layout"]["doc"]["cursor"][0] == 8000)
        page = model["layout"]["doc"]
        assert len(page["block"]) == page["last"] - page["first"] + 1 <= 1500
        assert page["block"][0][0] == page["first"] and page["block"][-1][0] == 8000
        key("<Esc>:b! sample.txt<CR>")
        wait(lambda m: m["layout"]["doc"]["name"].endswith("/sample.txt"))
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
    print("Verified structured presentation, Unicode edits and IME commit/reconversion, undo, save, diagnostics, rectangular selection and splits.")
