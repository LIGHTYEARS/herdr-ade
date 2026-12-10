"""Forward one Herdr view's input and structured Neovim state over a private loopback connection."""
import hmac
import json
import os
from pathlib import Path
import secrets
import select
import shlex
import socket
import subprocess
import sys
import threading
import time

try:
    import msgpack
except ImportError:
    from pip._vendor import msgpack


def launch(machine, folder):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(4)
        token = secrets.token_urlsafe(32)
        subprocess.Popen(
            [sys.executable, __file__, "serve", str(listener.fileno()), machine, folder],
            env={**os.environ, "ADE_NVIM_TOKEN": token}, pass_fds=(listener.fileno(),),
            start_new_session=True, stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        print(json.dumps({"port": listener.getsockname()[1], "token": token}))


def neovim(machine, folder):
    # Start the same login shell on either machine. Reserve the RPC streams
    # before loading user profiles: banners belong on stderr, and profile
    # scripts must never read a byte intended for MessagePack.
    folder = (folder or ".") if machine else os.path.abspath(folder or os.path.expanduser("~"))
    start = 'cd -- "$1" && exec nvim --embed --headless <&3 >&4 3<&- 4>&-'
    editor = "exec " + shlex.join(["/bin/sh", "-c", start, "herdr-neovim", folder])
    login = 'exec "${SHELL:-/bin/sh}" -lc "$1" 3<&0 4>&1 </dev/null >&2'
    argv = ["/bin/sh", "-c", login, "herdr-neovim", editor]
    if machine:
        if machine.startswith("-") or any(c.isspace() for c in machine):
            raise ValueError("无效的 SSH 目标")
        argv = ["ssh", "-T", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10",
                "--", machine, "exec " + shlex.join(argv)]
    return subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)


def forward(peer, incoming, machine, folder):
    sending = threading.Lock()
    def send(value):
        with sending:
            peer.sendall(json.dumps(value, separators=(",", ":")).encode() + b"\n")

    process = neovim(machine, folder)
    errors = bytearray()

    def drain_errors():
        while chunk := os.read(process.stderr.fileno(), 4096):
            errors.extend(chunk)
            del errors[:-4096]

    threading.Thread(target=drain_errors, daemon=True).start()
    pack = lambda m: msgpack.packb(m, use_bin_type=True)
    def request(method, *args):
        process.stdin.write(pack([0, 1, method, args]))
        process.stdin.flush()

    session = Path(__file__).with_name("session.lua").read_text(encoding="utf-8")
    # The embedded stdio RPC channel is channel 1. No screen UI is attached.
    request("nvim_exec_lua", session, [1])

    def receive():
        parser = msgpack.Unpacker(raw=False, strict_map_key=False, unicode_errors="replace")
        while chunk := os.read(process.stdout.fileno(), 65536):
            parser.feed(chunk)
            for message in parser:
                if message[:2] == [2, "ade.presentation"]:
                    send(message[2][0])
                elif message[:2] == [2, "ade.notice"]:
                    send({"notice": message[2][0]})
                elif message[0] == 1 and message[2]:
                    send({"notice": str(message[2][1])})

    def read_editor():
        try:
            receive()
            code = process.wait(timeout=3)
            detail = errors.decode(errors="replace").strip()
            send({"exit": code, "detail": detail[-500:] if code else ""})
        except (OSError, ValueError, subprocess.TimeoutExpired):
            pass
        finally:
            try:
                peer.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass

    threading.Thread(target=read_editor, daemon=True).start()
    stopped = threading.Event()
    def keepalive():
        while not stopped.wait(12):
            try:
                send({})
            except OSError:
                return
    threading.Thread(target=keepalive, daemon=True).start()
    try:
        for raw in incoming:
            message = json.loads(raw)
            if "key" in message:
                request("nvim_input", message["key"])
            elif "paste" in message:
                request("nvim_paste", message["paste"], True, -1)
            elif "action" in message:
                request("nvim_exec_lua", "return ade_view_action(...)", [message["action"]])
    finally:
        stopped.set()
        if process.poll() is None:
            # The normal exit is :q or :wq. Unexpected view loss leaves Neovim's
            # own swap recovery available, including for a remote SSH session.
            try:
                request("nvim_command", "silent! preserve")
                process.stdin.close()
                process.wait(timeout=3)
            except (OSError, subprocess.TimeoutExpired):
                process.terminate()
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def serve(fd, machine, folder):
    token = os.environ.pop("ADE_NVIM_TOKEN")
    with socket.socket(fileno=int(fd)) as listener:
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if not select.select([listener], [], [], max(0, deadline - time.monotonic()))[0]:
                return
            peer, _ = listener.accept()
            with peer, peer.makefile("rb") as incoming:
                peer.settimeout(2)
                try:
                    if not hmac.compare_digest(incoming.readline(150).rstrip(b"\n"), token.encode()):
                        continue
                except OSError:
                    continue
                listener.close()
                peer.settimeout(None)
                peer.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
                try:
                    forward(peer, incoming, machine, folder)
                except (ValueError, OSError) as err:
                    try:
                        peer.sendall(json.dumps({"error": str(err)}).encode() + b"\n")
                    except OSError:
                        pass
                return


if __name__ == "__main__":
    if sys.argv[1] == "serve":
        serve(*sys.argv[2:])
    else:
        launch(*sys.argv[1:])
