"""Verify the structured editor and open real files through its project tree."""
import argparse
from contextlib import contextmanager
import json
import os
from pathlib import Path
import shlex
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
import time

BRIDGE = Path(__file__).resolve().parent / "mods/ade-neovim/bridge.py"


@contextmanager
def session(machine, folder, env=None):
    hello = json.loads(subprocess.check_output([sys.executable, str(BRIDGE), machine, str(folder)], env=env))
    with socket.create_connection(("127.0.0.1", hello["port"]), timeout=30) as peer, peer.makefile("rb") as stream:
        peer.sendall((hello["token"] + "\n").encode())
        def send(payload):
            peer.sendall(json.dumps(payload).encode() + b"\n")
        yield stream, send


def verify(root):
    env = {**os.environ, "XDG_CONFIG_HOME": str(root / "config"), "XDG_DATA_HOME": str(root / "data"),
           "XDG_STATE_HOME": str(root / "state"), "XDG_CACHE_HOME": str(root / "cache"),
           "NVIM_APPNAME": "ade-test"}
    with session("", root, env) as (stream, send):
        documents = {}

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


def verify_go(machine):
    # Keep the directory on the development machine, including its normal
    # config, Go toolchain and language server. Closing stdin cleans it up.
    fixture = """set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
mkdir "$dir/Go project"
cd "$dir/Go project"
printf 'module example.test/editor\n\ngo 1.20\n' > go.mod
printf 'package main\n\nfunc main() {}\n' > main.go
pwd -P
cat >/dev/null
"""
    command = ["/bin/sh", "-c", fixture]
    if machine:
        command = ["ssh", "-T", "-o", "BatchMode=yes", "--", machine, shlex.join(command)]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as project:
        try:
            folder = project.stdout.readline().strip()
            if not folder.startswith("/"):
                raise RuntimeError("Cannot create Go project")
            with session(machine, folder) as (stream, send):
                send({"action":{"type":"explorer"}})
                picked = checking = False
                deadline = time.monotonic() + 45
                for raw in stream:
                    message = json.loads(raw)
                    if message.get("notice") == "verified Go symbol":
                        send({"key":":qa<CR>"})
                        break
                    if time.monotonic() > deadline or any(k in message for k in ("notice", "error", "exit")):
                        raise RuntimeError(f"Go file-open verification failed: {message.get('notice') or message.get('error') or 'no result'}")
                    model = message.get("model", {})
                    tree = model.get("explorer", {})
                    if not picked:
                        for item in tree.get("items", []):
                            if item["name"] == "main.go":
                                send({"action":{"type":"pick","id":tree["id"],"index":item["index"],
                                                "path":item["path"],"confirm":True}})
                                picked = True
                                break
                    doc = model.get("layout", {}).get("doc", {})
                    if not checking and picked and doc.get("name") == folder + "/main.go" and doc["win"] == model["active"]:
                        checking = True
                        send({"key":":lua local b=vim.api.nvim_get_current_buf(); "
                              "local function client() return vim.lsp.get_clients({name='gopls',bufnr=b})[1] end; "
                              "assert(vim.wait(15000,function() return client() and client().initialized end),'gopls did not attach'); "
                              "local r=client():request_sync('textDocument/documentSymbol',{textDocument={uri=vim.uri_from_bufnr(b)}},10000,b); "
                              "assert(r and r.result and vim.tbl_contains(vim.tbl_map(function(s) return s.name end,r.result),'main'),'main symbol missing'); "
                              "vim.rpcnotify(1,'ade.notice','verified Go symbol')<CR>"})
                else:
                    raise RuntimeError("Neovim disconnected before verifying Go")
        finally:
            project.stdin.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--go", nargs="?", const="", metavar="SSH_TARGET",
                        help="also open a temporary Go project using the machine's own Neovim config")
    args = parser.parse_args()
    with TemporaryDirectory(prefix="ade-semantic-") as folder:
        verify(Path(folder))
    print("Verified structured presentation, Unicode edits and IME commit/reconversion, undo, save, diagnostics, rectangular selection and splits.")
    if args.go is not None:
        verify_go(args.go)
        print("Verified opening main.go from the project tree and resolving its main symbol with gopls.")
