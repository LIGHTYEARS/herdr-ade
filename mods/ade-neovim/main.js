import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Input, InputState } from "gpui-base";
import { appHome, checking, exec, focused, hc, panes, props, settings, spaces, theme } from "herdr";
import { connect } from "net";
import { Document } from "./document.js";

const icon = (name, size = 14) => svg("mods/" + name + ".svg").size(size).flex_none();
const lastPart = path => path?.split("/").filter(Boolean).pop() || "未命名";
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
    this.model = null;
    this.handle = cx.focus_handle();
    this.options = props() ?? {};
    this.status = "正在连接 Neovim…";
    this.writes = Promise.resolve();
    this.documents = new Map();
    this.search = InputState.new({placeholder: "搜索"});
    this.notice = "";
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
    this.model = null;
    this.notice = "";
    this.clearDocuments();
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
        if (this.size) this.action(this.size);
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
            if (m.model) {
              this.present(m, cx);
              this.status = ""; changed = true;
            }
            if (m.notice) { this.notice = m.notice; changed = true; }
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

  send(message) {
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
      if (text) this.send({paste: text});
    } else {
      const key = vimKey(event);
      if (!key) return;
      this.send({key});
    }
    cx.stop_propagation();
  }

  clearDocuments() {
    for (const doc of this.documents.values()) doc.release();
    this.documents.clear();
  }

  close() {
    this.closed = true;
    this.socket?.close();
    this.clearDocuments();
    this.search.release();
  }

  present({model, docs}, cx) {
    const visible = new Set();
    const sync = spec => {
      const id = spec.win;
      visible.add(id);
      let doc = this.documents.get(id);
      const patch = docs[id];
      if (doc && (doc.spec.ft !== spec.ft || (doc.spec.first === 1) !== (spec.first === 1))) {
        doc.release(); doc = null;
      }
      if (!doc) {
        doc = new Document(spec, { font_family: this.family, font_size: this.font });
        this.documents.set(id, doc);
      }
      doc.update(spec, patch, model.active === id ? model.mode : "");
    };
    const walk = node => {
      if (node?.doc) sync(node.doc);
      for (const child of node?.children || []) walk(child);
    };
    walk(model.layout);
    if (model.picker?.preview) sync(model.picker.preview);
    for (const [id, doc] of this.documents) {
      if (!visible.has(id)) { doc.release(); this.documents.delete(id); }
    }
    if (model.picker && this.search.value() !== model.picker.query) this.search.set_value(model.picker.query);
    const target = !model.picker?.focus && /^[iR]/.test(model.mode) ? this.documents.get(model.active) : null;
    if (this.inputDocument !== target) {
      this.inputDocument = target;
      if (this.selected) cx.timer.after(0, () => {
        if (this.closed || !this.selected || this.inputDocument !== target) return;
        if (target) target.state.focus();
        else this.handle.focus();
      });
    }
    this.model = model;
  }

  action(action) { this.send({action}); }

  button(id, label, name, action) {
    const t = theme();
    return h_flex().id(id).h(26).px(7).gap(5).items_center().cursor_pointer()
      .hover(s => s.bg(t.hover)).accessibility_label(label)
      .child(icon(name)).child(label).on_click(() => { this.handle.focus(); this.action(action); });
  }

  document(spec, preview = false) {
    const t = theme(), doc = this.documents.get(spec.win);
    const header = h_flex().h(28).flex_none().px(8).gap(7).items_center().bg(t.chrome)
      .child(icon("files/file")).child(div().truncate().child(lastPart(spec.name)));
    if (spec.modified && !preview) header.child(div().text_color(t.accent).child("●"));
    if (spec.first !== 1 || spec.last < spec.count) {
      header.child(div().flex_1()).child(div().text_color(t.muted).child(spec.first + "–" + spec.last + " / " + spec.count));
    }
    const body = v_flex().id("document-" + spec.win).flex_1().min_h(0).child(doc.element());
    body.on_mouse_up("left", (_, cx) => {
      cx.timer.after(0, () => {
        if (!this.documents.has(spec.win)) return;
        if (!preview) this.action(doc.hit());
        this.handle.focus();
      });
    });
    return v_flex().min_w(0).min_h(0).flex_1().overflow_hidden().child(header).child(body);
  }

  layout(node) {
    if (node?.doc) return this.document(node.doc);
    if (node?.children) {
      const group = node.kind === "row" ? h_flex().items_stretch() : v_flex();
      return group.flex_1().min_h(0).min_w(0).gap(1).children(node.children.map(child =>
        this.layout(child).flex_grow((node.kind === "row" ? child.width : child.height) || 1)));
    }
    const empty = v_flex().flex_1().justify_center().items_center();
    return node?.kind === "unsupported" ? empty.child("尚未接入此视图 · " + node.name) : empty;
  }

  picker(p, tree) {
    const t = theme();
    const panel = v_flex().min_w(0).min_h(0).overflow_hidden().bg(t.surface);
    if (tree) panel.w(Math.max(245, Math.min(375, (this.bounds?.width || 1400) * 0.23))).flex_none();
    else panel.w_2_5().flex_none();
    panel.child(h_flex().h(29).flex_none().px(9).gap(8).items_center().bg(t.chrome)
      .child(icon(tree ? "files/folder" : "workspace-chrome/search")).child(p.title)
      .child(div().flex_1()).child(div().text_color(t.muted).child(String(p.count))));
    panel.child(div().id("picker-query").relative().h(30).flex_none().child(Input.new(this.search).w_full())
      .child(div().absolute().inset_0().cursor_pointer().on_mouse_down("left", (_, cx) => {
        cx.stop_propagation(); this.handle.focus(); this.action({type:"search", id:p.id});
      })));
    const list = v_flex().id("picker-items").flex_1().min_h(0).overflow_hidden()
      .on_scroll_wheel((e, cx) => {
        this.wheel = (this.wheel || 0) - e.delta.y;
        const steps = Math.trunc(this.wheel / 21);
        if (steps) { this.wheel %= 21; this.action({type:"move", id:p.id, steps}); }
        cx.stop_propagation();
      });
    for (const item of p.items) {
      const row = h_flex().id("pick-" + item.index).h(21).flex_none().items_center().gap(6)
        .pl(tree ? 7 + Math.min(12, item.depth) * 11 : 9).pr(7).cursor_pointer()
        .when(item.index === p.index, el => el.bg(t.selected)).hover(el => el.bg(t.hover))
        .tooltip(item.path).accessibility_label(item.path);
      if (tree) row.child(item.dir ? icon(item.open ? "files/chevron-down" : "files/chevron-right", 11) : div().w(11));
      row.child(icon(item.dir ? "files/folder" : "files/file")).child(div().truncate().child(item.name));
      if (!tree && item.parent && item.parent !== ".") row.child(div().min_w(0).truncate().text_color(t.muted).child(item.parent));
      if (item.selected || item.status) row.child(div().flex_1()).child(div().text_color(t.muted).child(item.selected ? "✓" : item.status));
      row.on_click(e => {
        this.handle.focus();
        this.action({type:"pick", id:p.id, index:item.index, path:item.path, confirm:item.dir || e.click_count > 1});
      });
      list.child(row);
    }
    if (!p.items.length) list.child(div().p(8).text_color(t.muted).child("无匹配项"));
    return panel.child(list);
  }

  render() {
    const t = theme(), m = this.model;
    const root = v_flex().id("ade-neovim").relative().size_full().overflow_hidden()
      .bg(t.surface).text_color(t.foreground).track_focus(this.handle)
      .on_key_down((e, cx) => { if (this.notice) { this.notice = ""; cx.notify(); } this.key(e, cx); })
      .on_size_change(bounds => {
        this.bounds = bounds;
        const size = {type:"size", cols:Math.max(12,Math.floor(bounds.width / this.cell)),
          rows:Math.max(6,Math.floor(bounds.height / this.line)), pickerRows:Math.max(1,Math.floor((bounds.height-112)/21))};
        if (JSON.stringify(size) !== JSON.stringify(this.size)) { this.size = size; this.action(size); }
      });
    if (this.status || !m) return root.child(div().p(9).child(this.status + (this.finished ? "　↵ 重新打开" : "")));
    const bar = h_flex().h(27).px(4).flex_none().items_center().bg(t.chrome)
      .child(this.button("files","Files","workspace-chrome/search",{type:"files"}))
      .child(this.button("explorer","Explorer","files/folder",{type:"explorer"}));
    const body = h_flex().items_stretch().flex_1().min_h(0).min_w(0).gap(1).bg(t.border);
    const p = m.picker;
    if (p) body.child(this.picker(p, p.source === "explorer"));
    if (p?.preview) body.child(this.document(p.preview, true));
    else if (!p || p.source === "explorer") body.child(this.layout(m.layout));
    const footer = h_flex().h(23).px(8).gap(10).flex_none().items_center().bg(t.chrome);
    if (m.command) footer.gap(0).child(m.command.prefix + m.command.text.slice(0, m.command.pos))
      .child(div().w(1).h(15).bg(t.accent)).child(m.command.text.slice(m.command.pos));
    else footer.child(({n:"NORMAL", i:"INSERT", v:"VISUAL", V:"VISUAL LINE", R:"REPLACE", "\x16":"VISUAL BLOCK"})[m.mode] || m.mode)
      .child(div().flex_1()).child(div().text_color(t.muted).child(lastPart(m.cwd)));
    root.child(bar).child(body);
    if (m.completion) {
      const menu = h_flex().px(6).gap(6).bg(t.chrome);
      for (const item of m.completion.items) menu.child(div().id("candidate-" + item.index).px(4)
        .when(item.index === m.completion.selected, v => v.bg(t.selected)).child(item.text)
        .on_click(() => this.action({type:"complete", index:item.index})));
      root.child(menu);
    }
    if (this.notice) root.child(div().px(8).child(this.notice));
    return root.child(footer);
  }
}
