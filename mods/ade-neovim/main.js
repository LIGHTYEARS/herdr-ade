import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, h_resizable, resizable_panel, Input, InputState } from "gpui-base";
import { appHome, checking, exec, focused, hc, panes, props, run, settings, shared, setShared, spaces, theme } from "herdr";
import { connect } from "net";
import { Document } from "./document.js";
import { editorMod } from "./release.js";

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
    this.queries = {
      picker: this.queryField("搜索"),
      explorer: this.queryField("筛选项目文件"),
    };
    this.search = this.queries.picker.input;
    this.treeSearch = this.queries.explorer.input;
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

  queryField(placeholder) {
    const field = {input:InputState.new({placeholder}), id:null, seq:0, text:""};
    field.input.on("change", () => {
      const text = field.input.value();
      if (field.id == null || field.text === text) return;
      field.text = text;
      field.cursor = field.input.selected_range().end;
      this.action({type:"query_edit", id:field.id, text, cursor:field.cursor, seq:++field.seq});
    });
    return field;
  }

  syncQuery(field, picker) {
    if (field.id !== picker?.id) {
      field.id = picker?.id;
      field.seq = 0;
      field.text = null;
      field.cursor = null;
    }
    if (!picker || field.seq > (picker.queryAck || 0)) return;
    // value() includes marked text during IME preedit. Compare snapshots to
    // our last committed text so asynchronous search results cannot cancel it.
    const changed = field.text !== picker.query;
    if (changed) {
      field.text = picker.query;
      field.input.set_value(picker.query);
    }
    if (picker.editing && picker.queryCursor != null && (changed || field.cursor !== picker.queryCursor)) {
      field.input.set_selected_range({start:picker.queryCursor, end:picker.queryCursor});
    }
    field.cursor = picker.queryCursor;
  }

  trackSelection(cx) {
    const here = focused();
    if (!this.owner && here?.space === this.options.space) {
      const tabs = spaces().find(s => s.id === here.space)?.tabs ?? [];
      const pane = panes().find(p => p.mod === editorMod && tabs.some(t => t.id === p.tab));
      this.owner = pane?.pane;
      if (pane && !pane.name) {
        const folder = this.options.folder?.split("/").filter(Boolean).pop();
        run("pane.rename", {pane:pane.pane, name:folder || "Neovim"});
      }
    }
    const active = this.owner && here?.pane === this.owner;
    if (active && !this.selected) {
      this.focusEditor();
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
        const helper = appHome() + "/mods/" + editorMod + "/bridge.py";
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
    if (this.model?.picker && event.key === "escape") {
      this.action({type:"dismiss", id:this.model.picker.id});
    } else if (this.queryEditing && !event.modifiers.control && !event.modifiers.alt
        && (event.modifiers.platform || ["space","backspace","delete","left","right","home","end"].includes(event.key)
          || (event.key_char && event.key_char >= " " && !namedKeys[event.key]))) {
      return;
    } else if (event.keystroke === "cmd-v") {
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
    this.inputTarget = null;
    this.queryEditing = false;
  }

  close() {
    this.closed = true;
    this.socket?.close();
    this.clearDocuments();
    this.search.release();
    this.treeSearch.release();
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
        doc = new Document(spec, { font_family: this.family, font_size: this.font }, action => this.action(action));
        this.documents.set(id, doc);
      }
      doc.update(spec, patch, model.active === id ? model.mode : "");
    };
    const walk = node => {
      if (node?.doc) sync(node.doc);
      for (const child of node?.children || []) walk(child);
    };
    walk(model.layout);
    if (model.explorer?.preview) sync(model.explorer.preview);
    if (model.picker?.preview) sync(model.picker.preview);
    for (const [id, doc] of this.documents) {
      if (!visible.has(id)) { doc.release(); this.documents.delete(id); }
    }
    this.syncQuery(this.queries.picker, model.picker);
    this.syncQuery(this.queries.explorer, model.explorer);
    const query = model.picker?.editing ? this.search
      : !model.picker && model.explorer?.editing ? this.treeSearch : null;
    const document = !model.picker && !model.explorer?.focus && !model.command
      ? this.documents.get(model.active) : null;
    const target = query || document?.state;
    this.queryEditing = !!query;
    if (this.inputTarget !== target) {
      this.inputTarget = target;
      if (this.selected) cx.timer.after(0, () => {
        if (!this.closed && this.selected && this.inputTarget === target) this.focusEditor();
      });
    }
    this.model = model;
  }

  focusEditor() { (this.inputTarget || this.handle).focus(); }

  action(action) { this.send({action}); }

  control(id, label, glyph, action, selected = false) {
    const t = theme();
    return div().id(id).size(24).flex_none().flex().items_center().justify_center()
      .rounded(3).text_color(selected ? t.accent : t.muted)
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .tooltip(label).accessibility_label(label)
      .on_mouse_down("left", (_, cx) => cx.stop_propagation())
      .on_click(() => { this.handle.focus(); this.action(action); })
      .child(icon("workspace-chrome/" + glyph, 14));
  }

  document(spec, preview = false) {
    const t = theme(), doc = this.documents.get(spec.win);
    const cwd = this.model.cwd;
    const path = spec.name?.startsWith(cwd + "/") ? spec.name.slice(cwd.length + 1) : spec.name;
    const name = lastPart(path);
    const parent = path?.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
    const header = h_flex().h(preview ? 29 : 28).flex_none().px(11).gap(7).items_center()
      .bg(preview ? t.popover : t.background).border_b(1).border_color(t.border)
      .text_size(12).tooltip(path || name);
    header.child(icon("workspace-chrome/file-text", 13).text_color(t.muted))
      .child(div().min_w(0).truncate().font_medium().child(name));
    if (spec.modified && !preview) header.child(div().size(5).rounded(3).bg(t.accent).tooltip("尚未保存"));
    if (parent) header.child(div().min_w(0).truncate().text_color(t.muted).child(parent));
    if (spec.matchRow) {
      header.child(div().flex_1()).child(div().text_color(t.muted).child("行 " + spec.matchRow));
    } else if (spec.first > 1 || spec.last < spec.count) {
      header.child(div().flex_1()).child(div().text_color(t.muted).child(spec.first + "–" + spec.last));
    }
    const body = v_flex().id("document-" + spec.win).flex_1().min_h(0).child(doc.element());
    body.on_mouse_up("left", (_, cx) => {
      cx.timer.after(0, () => {
        if (!this.documents.has(spec.win)) return;
        if (!preview) this.action(doc.hit());
        this.focusEditor();
      });
    });
    return v_flex().min_w(0).min_h(0).flex_1().overflow_hidden().bg(t.background).child(header).child(body);
  }

  layout(node) {
    if (node?.doc) {
      const tree = this.model.explorer;
      if (tree?.focus && tree.preview && tree.main === node.doc.win) return this.document(tree.preview, true);
      return this.document(node.doc);
    }
    if (node?.children) {
      const group = node.kind === "row" ? h_flex().items_stretch() : v_flex();
      return group.flex_1().min_h(0).min_w(0).gap(1).children(node.children.map(child =>
        this.layout(child).flex_grow((node.kind === "row" ? child.width : child.height) || 1)));
    }
    const empty = v_flex().flex_1().min_h(0).bg(theme().background).justify_center().items_center();
    return node?.kind === "unsupported" ? empty.child("尚未接入此视图 · " + node.name) : empty;
  }

  query(p, tree) {
    const t = theme(), input = tree ? this.treeSearch : this.search;
    return h_flex().id("query-" + p.id).relative().h(tree ? 30 : 42).px(tree ? 9 : 14)
      .flex_none().items_center().gap(8).border_b(1).border_color(t.border)
      .child(icon("workspace-chrome/search", tree ? 13 : 16).text_color(t.muted))
      .child(Input.new(input).min_w(0).flex_1().h(28).bg(tree ? t.chrome : t.popover)
        .border_0().text_size(tree ? 12 : 14).text_color(t.foreground))
      .when(!p.editing, row => row.child(div().absolute().inset_0().on_mouse_down("left", (_, cx) => {
        cx.stop_propagation(); this.action({type:"search", id:p.id}); input.focus();
      })));
  }

  results(p, tree) {
    const t = theme(), height = tree ? 23 : 26;
    const list = v_flex().id("items-" + p.id).flex_1().min_h(0).overflow_hidden()
      .px(tree ? 4 : 5).py(4).on_scroll_wheel((e, cx) => {
        this.wheel = (this.wheel || 0) - e.delta.y;
        const steps = Math.trunc(this.wheel / height);
        if (steps) { this.wheel %= height; this.action({type:"move", id:p.id, steps}); }
        cx.stop_propagation();
      });
    for (const item of p.items) {
      const chosen = item.index === p.index;
      const location = item.row ? (item.file || "") + ":" + item.row + ":" + ((item.col ?? 0) + 1) : item.path;
      const label = item.line != null ? location + "  " + item.line : item.path;
      const row = h_flex().id("pick-" + p.id + "-" + item.index).h(height).flex_none()
        .pl(tree ? 6 + Math.min(18, item.depth) * 12 : 8).pr(7).gap(6).items_center()
        .rounded(3).text_size(13).cursor_pointer().tooltip(label).accessibility_label(label)
        .when(chosen, el => el.bg(t.selected)).when(!chosen, el => el.hover(s => s.bg(t.hover)));
      if (tree) row.child(item.dir
        ? icon(item.open ? "files/chevron-down" : "files/chevron-right", 10).text_color(t.muted)
        : div().w(10).flex_none());
      if (!tree && item.line != null) {
        const place = (item.file ? item.name + ":" : "") + item.row;
        row.child(div().min_w(0).flex_1().truncate().child(item.line.trim() || "…"))
          .child(div().min_w(0).max_w("45%").truncate().text_size(11).text_color(t.muted).child(place));
      } else {
        if (item.file) row.child(icon(item.dir ? "files/folder" : "workspace-chrome/file-text", 14)
          .text_color(chosen ? t.foreground : t.muted));
        row.child(div().min_w(0).when(!tree && !!item.parent && item.parent !== ".", el => el.max_w("76%"))
          .truncate().child(item.name));
        if (!tree && item.parent && item.parent !== ".") {
          row.child(div().min_w(0).flex_1().truncate().text_size(12).text_color(t.muted).child(item.parent));
        }
      }
      if (item.selected || item.status) {
        row.child(div().flex_1()).child(item.selected ? icon("workspace-chrome/check", 12).text_color(t.accent)
          : div().text_size(11).text_color(t.muted).child(item.status));
      }
      row.on_click(e => {
        if (p.editing) (tree ? this.treeSearch : this.search).focus();
        else this.handle.focus();
        this.action({type:"pick", id:p.id, index:item.index, path:item.path, row:item.row, col:item.col, confirm:item.dir || e.click_count > 1});
      });
      list.child(row);
    }
    if (!p.items.length) list.child(div().p(12).text_size(12).text_color(t.muted).child(p.query ? "无匹配结果" : tree ? "没有文件" : "无结果"));
    return list;
  }

  explorer(p) {
    const t = theme();
    const panel = v_flex().size_full().min_h(0).overflow_hidden().bg(t.chrome)
      .child(h_flex().h(28).px(9).items_center().gap(6).border_b(1).border_color(t.border)
        .child(div().text_size(12).font_medium().text_color(t.muted).child("项目"))
        .child(div().flex_1())
        .child(this.control("tree-filter", "筛选项目文件", "search", {type:"search", id:p.id})));
    if (p.focus === "input" || p.query) panel.child(this.query(p, true));
    return panel.child(this.results(p, true));
  }

  finderGeometry() {
    const {width, height} = this.bounds || {width:1200, height:800};
    const widthPx = Math.max(1, Math.min(width - 20, 1056, Math.max(740, width * 0.66)));
    const top = Math.max(12, Math.min(116, Math.round(height * 0.10)));
    const rows = Math.max(2, Math.min(16, Math.floor((height - top - 96) / 26)));
    return {width:widthPx, top, left:Math.max(0, (width - widthPx) / 2), rows};
  }

  finder(p) {
    const t = theme(), g = this.finderGeometry();
    const visible = Math.min(g.rows, Math.max(p.count ? 9 : 2, Math.min(p.count, g.rows)));
    const close = {type:"dismiss", id:p.id};
    const height = 42 + visible * 26 + 8 + 25 + 2;
    const inDialog = pos => pos && pos.x >= g.left && pos.x < g.left + g.width
      && pos.y >= g.top && pos.y < g.top + height;
    // Consume the full pointer gesture before dismissal. A mouse-up delivered
    // to the editor beneath the finder could otherwise move the restored caret.
    const layer = div().id("finder-layer").absolute().inset_0().bg("#00000045")
      .on_mouse_down("left", (e, cx) => {
        this.finderOutsidePress = inDialog(e.local_position) ? null : p.id;
        cx.stop_propagation();
      })
      .on_mouse_up("left", (e, cx) => {
        if (this.finderOutsidePress === p.id && !inDialog(e.local_position)) {
          this.handle.focus(); this.action(close);
        }
        this.finderOutsidePress = null;
        cx.stop_propagation();
      })
      .on_scroll_wheel((_, cx) => cx.stop_propagation());
    const dialog = v_flex().id("file-finder").absolute().left(g.left).top(g.top).w(g.width)
      .bg(t.popover).border_1().border_color(t.border).rounded(7).shadow_lg().overflow_hidden()
      .child(this.query(p, false));
    const split = h_flex().h(visible * 26 + 8).min_h(0).items_stretch().overflow_hidden();
    const preview = g.width >= 690 && p.count > 0;
    split.child(v_flex().min_w(0).when(preview, el => el.w("43%").flex_none())
      .when(!preview, el => el.flex_1()).child(this.results(p, false)));
    if (preview) {
      const box = v_flex().min_w(0).min_h(0).flex_1().border_l(1).border_color(t.border).bg(t.background);
      if (p.preview) box.child(this.document(p.preview, true));
      split.child(box);
    }
    return layer.child(dialog.child(split).child(h_flex().h(25).px(12).gap(12).items_center()
      .border_t(1).border_color(t.border).text_size(11).text_color(t.muted)
      .when(p.count > 0, el => el.child(p.index + " / " + p.count))
      .child(div().flex_1())
      .when(p.count > 0, el => el.child("↑ ↓ 选择").child("↵ 打开"))
      .child("esc 关闭")));
  }

  statusbar(m) {
    const t = theme();
    const row = h_flex().h(25).flex_none().px(5).gap(5).items_center().bg(t.chrome)
      .border_t(1).border_color(t.border).text_size(11).text_color(t.muted);
    row.child(this.control("toggle-tree","切换项目树","panel-left",{type:"explorer"},!!m.explorer))
      .child(this.control("find-file","快速打开文件","search",{type:"files"}))
      .child(div().w(1).h(12).mx(2).bg(t.border));
    if (m.command) return row.child(h_flex().min_w(0).items_center().text_color(t.foreground)
      .child(m.command.prefix + m.command.text.slice(0, m.command.pos))
      .child(div().w(1).h(14).bg(t.accent)).child(m.command.text.slice(m.command.pos)));
    const mode = ({n:"NORMAL", i:"INSERT", v:"VISUAL", V:"VISUAL LINE", R:"REPLACE", "\x16":"VISUAL BLOCK"})[m.mode] || m.mode;
    row.child(div().font_medium().text_color(m.mode === "n" ? t.muted : t.accent).child(mode));
    const doc = this.documents.get(m.active)?.spec;
    if (this.notice) {
      const details = this.notice;
      const first = details.split(/\r?\n/, 1)[0];
      const summary = first.split("Lua callback: ").pop().replace(/^.*?:\d+: (?=\S)/, "");
      row.child(div().id("editor-notice").ml(6).flex_1().min_w(0).truncate()
        .cursor_pointer().tooltip("复制完整错误信息").on_click((_, cx) => cx.write_to_clipboard(details))
        .child(summary || "Neovim 消息"));
    } else if (doc?.diagnostic) {
      row.child(div().ml(6).flex_1().min_w(0).truncate().tooltip(doc.diagnostic.message).child(doc.diagnostic.message));
    } else row.child(div().flex_1());
    if (doc) row.child(div().px(5).child(doc.cursor[0] + ":" + (doc.cursor[1] + 1)))
      .child(div().px(3).child(doc.ft || "Plain Text"));
    return row;
  }

  render() {
    const t = theme(), m = this.model;
    const root = v_flex().id("ade-neovim").relative().size_full().overflow_hidden()
      .bg(t.background).text_color(t.foreground).track_focus(this.handle)
      .on_key_down((e, cx) => { if (this.notice) { this.notice = ""; cx.notify(); } this.key(e, cx); })
      .on_size_change((bounds, cx) => {
        if (this.bounds?.width === bounds.width && this.bounds?.height === bounds.height) return;
        this.bounds = bounds;
        const size = {type:"size", cols:Math.max(12,Math.floor(bounds.width / this.cell)),
          rows:Math.max(6,Math.floor(bounds.height / this.line)),
          pickerRows:Math.max(1,Math.floor((bounds.height - 92) / 23)), finderRows:this.finderGeometry().rows};
        if (JSON.stringify(size) !== JSON.stringify(this.size)) { this.size = size; this.action(size); }
        cx.notify();
      });
    if (this.status || !m) return root.child(div().p(9).child(this.status + (this.finished ? "　↵ 重新打开" : "")));
    const body = v_flex().flex_1().min_h(0).min_w(0).bg(t.border);
    if (m.explorer) {
      const width = Number(shared("ade.neovim.explorer.width")) || 240;
      body.child(h_resizable("project-" + this.options.space).size_full()
        .on_resize(sizes => { if (sizes[0] > 0) setShared("ade.neovim.explorer.width", Math.round(sizes[0])); })
        .child(resizable_panel().size(width).size_range(155, 600).child(this.explorer(m.explorer)))
        .child(resizable_panel().size_range(150).child(v_flex().size_full().min_h(0).child(this.layout(m.layout)))));
    } else body.child(this.layout(m.layout));
    root.child(body);
    root.child(this.statusbar(m));
    if (m.completion?.items.length && !m.picker) {
      const edge = m.explorer ? Number(shared("ade.neovim.explorer.width")) || 240 : 0;
      const menu = v_flex().absolute().left(edge + 8).bottom(28).w(300).p(3).bg(t.popover)
        .border_1().border_color(t.border).rounded(5).shadow_md();
      for (const item of m.completion.items) {
        menu.child(h_flex().id("candidate-" + item.index).h(23).px(7).gap(7).items_center().rounded(3)
          .cursor_pointer().hover(s => s.bg(t.hover)).when(item.index === m.completion.selected, s => s.bg(t.selected))
          .child(div().flex_1().min_w(0).truncate().child(item.text))
          .child(div().flex_none().text_size(11).text_color(t.muted).child(item.kind || ""))
          .on_click(() => this.action({type:"complete", index:item.index})));
      }
      root.child(menu);
    }
    return m.picker ? root.child(this.finder(m.picker)) : root;
  }
}
