import { View, div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, checking, exec, focused, hc, panes, props, settings, spaces } from "herdr";
import { connect } from "net";
import { Screen } from "./grid.js";

const namedKeys = { escape: "Esc", enter: "CR", backspace: "BS", delete: "Del", tab: "Tab",
  space: "Space", left: "Left", right: "Right", up: "Up", down: "Down",
  home: "Home", end: "End", pageup: "PageUp", pagedown: "PageDown", insert: "Insert" };

function vimKey(event) {
  const { key, key_char: char, modifiers: m } = event;
  if (m.platform || event.keystroke === "ctrl-b") return null;
  if (!m.control && !m.alt && char && !namedKeys[key] && char >= " ") {
    return char === "<" ? "<LT>" : char;
  }
  const name = namedKeys[key] ?? (/^f\d+$/.test(key) ? key.toUpperCase() : key);
  if (!name || (!namedKeys[key] && name.length !== 1 && !/^F\d+$/.test(name))) return null;
  const mods = (m.control ? "C-" : "") + (m.alt ? "M-" : "") + (m.shift ? "S-" : "");
  if (!mods && !namedKeys[key] && name.length === 1) return name === "<" ? "<LT>" : name;
  return "<" + mods + name + ">";
}

export default class Neovim extends View {
  init(_, cx) {
    this.screen = new Screen();
    this.handle = cx.focus_handle();
    this.options = props() ?? {};
    this.status = "正在连接 Neovim…";
    this.writes = Promise.resolve();
    const config = settings();
    this.family = config.font || "Menlo";
    const size = Number(config.font_size) || 14;
    this.font = Math.min(28, Math.max(10, size));
    this.cell = this.font * 0.602;
    this.line = Math.ceil(this.font * 1.4);
    if (checking() || !this.options.space) return;
    // A tab can be restored in the background. Only start the backend when selected.
    cx.timer.every(75, cx => this.trackSelection(cx));
    this.trackSelection(cx);
  }

  trackSelection(cx) {
    const here = focused();
    if (!this.owner && here?.space === this.options.space) {
      const tabs = spaces().find(s => s.id === here.space)?.tabs ?? [];
      this.owner = panes().find(p => p.mod === "ade-neovim" && tabs.some(t => t.id === p.tab))?.pane;
    }
    const active = this.owner && here?.pane === this.owner;
    if (active && !this.selected) {
      this.handle.focus();
      if (!this.started) this.start(cx);
    }
    this.selected = active;
  }

  start(cx) {
    this.started = true;
    this.finished = false;
    this.status = "正在连接 Neovim…";
    this.screen = new Screen();
    cx.notify();
    cx.spawn(async cx => {
      let socket;
      try {
        let target = "";
        if (this.options.machine) {
          const result = await hc(["machine", "ls", "--json"]);
          if (result.code) throw Error(result.stderr);
          const machine = JSON.parse(result.stdout).machines.find(m =>
            m.name === this.options.machine && !m.temporary && !m.via && m.target);
          if (!machine) throw Error("此机器没有可用的 SSH 目标");
          target = machine.target;
        }
        const helper = appHome() + "/mods/ade-neovim/bridge.py";
        const r = await exec("python3", [helper, target, this.options.folder ?? ""]);
        if (r.code) throw Error(r.stderr.trim() || "无法启动 Neovim 连接");
        const {port, token} = JSON.parse(r.stdout);
        socket = await connect("127.0.0.1", port);
        if (this.closed) return;
        await socket.write(token + "\n");
        this.socket = socket;
        if (this.size) this.send({size: this.size}, cx);
        let tail = "";
        for (;;) {
          const bytes = await socket.read(65536);
          if (!bytes) break;
          // The bridge emits ASCII JSON, including escaped Unicode, so split reads are safe.
          for (let i = 0; i < bytes.length; i += 4096)
            tail += String.fromCharCode(...bytes.subarray(i, i + 4096));
          let cut, changed = false;
          while ((cut = tail.indexOf("\n")) >= 0) {
            const m = JSON.parse(tail.slice(0, cut));
            tail = tail.slice(cut + 1);
            if (m.redraw && this.screen.update(m.redraw)) {
              this.status = ""; changed = true;
            }
            if (m.error) throw Error(m.error);
            if (m.exit != null) {
              this.status = m.exit ? (m.detail || "Neovim 已断开") : "Neovim 已退出";
              changed = true;
            }
          }
          if (changed) cx.notify();
        }
        if (!this.status || this.status === "正在连接 Neovim…") this.status = "Neovim 连接已断开";
      } catch (err) {
        this.status = String(err.message ?? err);
      } finally {
        socket?.close();
        this.socket = null;
        this.finished = true;
        if (!this.closed) cx.notify();
      }
    });
  }

  send(message, cx) {
    const socket = this.socket;
    if (!socket) return;
    this.writes = this.writes.then(() => socket.write(JSON.stringify(message) + "\n")).catch(() => socket.close());
  }

  key(event, cx) {
    if (!this.socket) {
      if (this.finished && event.key === "enter") {
        cx.stop_propagation();
        this.start(cx);
      }
      return;
    }
    if (event.keystroke === "cmd-v") {
      const text = cx.read_from_clipboard();
      if (text) this.send({paste: text}, cx);
    } else {
      const key = vimKey(event);
      if (!key) return;
      this.send({key}, cx);
    }
    cx.stop_propagation();
  }

  close() {
    this.closed = true;
    this.socket?.close();
  }

  render() {
    const screen = this.screen;
    const root = v_flex().id("ade-neovim").relative().size_full().overflow_hidden()
      .track_focus(this.handle).font_family(this.family).text_size(this.font).bg(screen.bg)
      .on_mouse_down("left", () => this.handle.focus())
      .on_key_down((e, cx) => this.key(e, cx))
      .on_size_change(({width, height}, cx) => {
        if (width < this.cell * 12 || height < this.line * 3) return;
        const next = [Math.floor(width / this.cell), Math.floor(height / this.line)];
        if (String(this.size) === String(next)) return;
        this.size = next;
        this.send({size: next}, cx);
      });
    if (this.status) return root.child(div().p(9).text_color(screen.fg).child(this.status + (this.finished ? "　↵ 重新打开" : "")));
    for (const row of screen.rows) {
      root.child(h_flex().h(this.line).flex_none().overflow_hidden()
        .children(screen.runs(row).map(r => div().w(r.width * this.cell).h(this.line).flex_none()
          .overflow_hidden().bg(r.bg).text_color(r.fg).when(r.bold === true, el => el.font_bold()).child(r.text))));
    }
    const [y, x] = screen.cursor;
    return root.child(div().absolute().left(x * this.cell).top(y * this.line)
      .w(screen.shape === "vertical" ? 2 : this.cell).h(this.line)
      .when(screen.shape === "vertical", el => el.bg(screen.fg))
      .when(screen.shape !== "vertical", el => el.border_1().border_color(screen.fg)));
  }
}
