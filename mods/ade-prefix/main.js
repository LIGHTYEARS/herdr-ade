import { desktopTheme } from "./desktop.js";
import { shortcutName, workspacesByMachine } from "./shortcut-label.js";
import { openNameDialog, renameTarget } from "./naming.js";
import { editInput } from "./input-keys.js";
import { View, div } from "gpui-kit";
import { h_flex, v_flex, Button, Input, InputState } from "gpui-base";
import { agents, checking, closeOverlay, focused, hc, machines, nextCommand, notify,
  panes, props, run, spaces } from "herdr";
import { TUI_TAB, runAppCommand, showConfigurationStatus } from "./app-commands.js";
import { bindings, directions, statuses, stroke } from "./keymap.js";
import { CopyMode, editHistory } from "./scrollback.js";

const focusCommands = new Set(["pane.go", "pane.focus", "cyclePane", "tab.next", "tab.prev",
  "tab.select", "space.select", "switchMachine", "agent.focus", "attention"]);
let parkedCopy;

const headers = {
  prefix: ["Ctrl+B", "? 全部快捷键　Esc 关闭"],
  help: ["TUI 快捷键", "/ 筛选 · Esc 退出"],
  machines: ["切换机器", "1–9 直达　↑↓ 选择　↵ 进入"],
  navigate: ["当前机器的工作区", "1–9 直达　↑↓ 预览　↵ 进入"],
  goto: ["跳转", "/ 搜索 · j/k 移动 · b/w/i/d 筛选状态 · Enter 打开"],
  resize: ["调整窗格", "h/j/k/l 或方向键 · Enter / Esc 退出"],
  newTab: ["新标签", "Enter 创建 · Esc 取消"],
  newSpace: ["新工作区", "Enter 创建 · Esc 取消"],
  rename: ["重命名", "Enter 保存 · Esc 取消"],
  tui: ["连接 Herdr TUI", "↑↓ 选择机器 · Enter 打开"],
  copy: ["复制模式", "v/V 选区 · / 或 ? 搜索 · y 复制 · q 退出"],
};

const common = ["c", "n", "p", "v", "-", "h", "j", "k", "l", "m", "w", "g", "i", "alt-o", "[", "r", "z", "q"];
const filterKeys = { backspace: null, b: "blocked", w: "working", i: "idle", d: "done", a: null };

function keycap(key) {
  const symbols = { ctrl: "⌃", alt: "⌥", shift: "⇧", tab: "⇥", left: "←", right: "→", up: "↑", down: "↓" };
  if (key === "-") return key;
  return key.split("-").map(part => symbols[part] ?? part).join("");
}

function fail(error) {
  notify({ title: "Herdr ADE", body: String(error), level: "error" });
}

export default class Prefix extends View {
  init(_initial, cx) {
    const initial = props();
    this.handle = cx.focus_handle();
    this.handle.focus();
    this.mode = "prefix";
    this.origin = focused();
    this.machine = spaces().find(space => space.id === this.origin?.space)?.machine ?? null;
    this.index = 0;
    this.query = "";
    this.filter = null;
    this.searching = false;
    this.rowScroll = 0;
    this.input = InputState.new({ placeholder: initial?.naming ? "输入名称" : "输入搜索内容" });
    this.input.on("change", (_event, cx) => {
      this.query = this.input.value();
      if (this.mode === "goto") this.filter = null;
      this.index = 0;
      this.rowScroll = 0;
      cx.notify();
    });
    this.input.on("focus", (_event, cx) => { this.inputFocused = true; cx.notify(); });
    this.input.on("blur", (_event, cx) => { this.inputFocused = false; cx.notify(); });
    this.input.on("submit", (_event, cx) => this.submit(cx));
    if (checking()) return;
    if (initial?.naming) {
      const { mode, form, value, selectAll } = initial.naming;
      this.mode = mode;
      this.form = form;
      this.defaultName = value;
      this.input.set_value(value);
      this.input.set_selected_range({ start: selectAll ? 0 : value.length, end: value.length });
      this.beginSearch(cx);
    }
    const tab = spaces().flatMap((space) => space.tabs).find((tab) => tab.id === this.origin?.tab);
    if (initial?.mode === "machines") this.enterMode("machines", cx);
    else if (!this.form && tab?.name.startsWith(TUI_TAB + " / ") && this.origin?.terminal) {
      this.tuiKeys = [];
      this.forwardPrefix(cx);
    }
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "prefix") {
          if (this.tuiKeys) this.tuiKeys.push("ctrl-b");
          else if (this.searching) this.editText("ctrl-b", cx);
          else if (this.mode === "prefix") this.action(bindings["ctrl-b"], cx);
          else if (this.mode === "navigate") this.dismiss();
          else if (this.mode === "copy") {
            this.returnToCopy = true;
            this.enterMode("prefix", cx);
          }
        } else if (command === "submit") {
          this.submit(cx);
        } else if (command.startsWith("key.")) {
          const key = command.slice("key.".length);
          this.key({ key, key_char: key, keystroke: key, modifiers: {} }, cx);
        }
      }
    });
  }

  close() {
    this.copyMode?.close();
  }

  dismiss() {
    closeOverlay(props().overlay);
  }

  exitMode(cx) {
    if (!this.returnToCopy) return this.dismiss();
    this.returnToCopy = false;
    return this.enterMode("copy", cx);
  }

  forwardPrefix(cx) {
    const terminal = this.origin?.terminal;
    if (!terminal) return this.dismiss();
    const keepCopy = this.returnToCopy;
    if (keepCopy) {
      this.returnToCopy = false;
      this.enterMode("copy", cx);
    }
    cx.spawn(async () => {
      try {
        const sent = await hc(["keys", terminal, "ctrl+b"]);
        if (sent.code !== 0) throw Error(sent.stderr.trim() || "前缀键发送失败");
        if (keepCopy) return;
        for (const keys of this.tuiKeys ?? []) run("terminal.send_key", { keys, terminal });
        this.dismiss();
      } catch (error) {
        if (!keepCopy) this.dismiss();
        fail(error);
      }
    });
  }

  beginName(command) {
    const space = spaces().find((space) => space.id === this.origin?.space);
    this.dismiss();
    if (command === "tab.new") {
      openNameDialog({ mode: "newTab", form: { command, args: { space: space?.id } },
        value: String((space?.tabs.length ?? 0) + 1), selectAll: true });
      return;
    }
    const cwd = this.origin?.cwd;
    const args = { ...(space ? { machine: space.machine ?? "" } : {}), ...(cwd ? { folder: cwd } : {}) };
    openNameDialog({ mode: "newSpace", form: { command, args }, selectAll: true,
      value: cwd?.split("/").filter(Boolean).at(-1) ?? space?.name ?? "workspace" });
  }

  beginRename(command) {
    const original = this.origin;
    const isPane = command === "pane.rename";
    let target;
    if (isPane) {
      target = panes().find((entry) => entry.pane === original?.pane);
    } else {
      const space = spaces().find((entry) => entry.id === original?.space);
      target = command === "tab.rename" ? space?.tabs.find((entry) => entry.id === original?.tab) : space;
    }
    if (!target) return this.dismiss();
    this.dismiss();
    renameTarget(command, target);
  }

  submit(cx) {
    if (!this.searching) return;
    if (this.mode === "help") return this.exitMode(cx);
    if (this.form) {
      const name = this.input.value().trim();
      const { command, rename, allowEmpty, args: origin } = this.form;
      if (rename && !allowEmpty && !name) return;
      if (rename && name === this.defaultName) return this.dismiss();
      const args = { ...origin };
      if (rename || (name && name !== this.defaultName)) args.name = name;
      return this.action({ command, args }, cx);
    }
    if (this.mode === "goto") {
      const row = this.rows()[this.index];
      if (row) this.action(row, cx);
      return;
    }
    if (this.copyMode) this.copyMode.search(this.input.value(), this.searchDirection);
    this.searching = false;
    this.handle.focus();
    cx.notify();
  }

  editText(key, cx) {
    if (!editInput(this.input, key, this)) return false;
    const query = this.input.value();
    if (query !== this.query) {
      this.query = query;
      if (this.mode === "goto") this.filter = null;
      this.index = this.rowScroll = 0;
    }
    cx.notify();
    return true;
  }

  beginSearch(cx, direction = 1) {
    this.killed = "";
    if (this.mode === "goto") this.filter = null;
    this.searchDirection = direction;
    this.searching = true;
    cx.notify();
    this.input.focus();
    cx.timer.after(32, () => {
      if (this.searching) this.input.focus();
    });
  }

  enterMode(name, cx) {
    this.mode = name;
    this.index = 0;
    this.rowScroll = 0;
    this.query = "";
    this.filter = null;
    this.searching = false;
    if (name === "machines") {
      // Freeze the digit-to-machine mapping while this picker is open.
      const names = new Set([...machines().map(m => m.name), ...spaces().map(s => s.machine)]);
      this.machineNames = [null, ...[...names].filter(Boolean).sort()];
    }
    if (name === "tui") this.loadTuiTargets(cx);
    if (name === "copy" && !this.copyMode) {
      if (!this.origin?.terminal) {
        this.dismiss();
        return fail("当前窗格没有终端");
      }
      if (parkedCopy?.terminal === this.origin.terminal) {
        this.copyMode = parkedCopy;
        parkedCopy = undefined;
        this.copyMode.resume();
      } else {
        parkedCopy = undefined;
        this.copyMode = new CopyMode(this.origin.terminal);
      }
    }
    const rows = this.rows();
    const current = name === "machines" ? this.machineNames.indexOf(this.machine)
      : rows.findIndex(row => row.id === (name === "goto" ? focused()?.pane : focused()?.space));
    this.index = Math.max(current, 0);
    this.rowScroll = Math.max(0, this.index - 4);
    cx.notify();
  }

  action(binding, cx) {
    if (!binding) return this.exitMode(cx);
    const { command, args = {} } = binding;
    if (command === "mode") return this.enterMode(args.name, cx);
    if (command === "literalPrefix") return this.forwardPrefix(cx);
    if (command === "newName") return this.beginName(args.command);
    if (command === "rename") return this.beginRename(args.command);
    if (command === "reload") {
      cx.spawn(async () => {
        try {
          await showConfigurationStatus();
        } catch (error) {
          fail(error);
        } finally {
          this.dismiss();
        }
      });
      return;
    }
    if (command === "editHistory") {
      const terminal = this.origin?.terminal;
      if (!terminal) return this.dismiss();
      cx.spawn(async (cx) => {
        try {
          const address = await editHistory(terminal, cx);
          this.dismiss();
          run("terminal.peek", { terminal: address });
          return;
        } catch (error) {
          fail(error);
        }
        this.dismiss();
      });
      return;
    }
    if (focusCommands.has(command) && this.copyMode?.park()) {
      parkedCopy = this.copyMode;
    }
    this.dismiss();
    try {
      runAppCommand(command, args, this.origin);
    } catch (error) {
      fail(error);
    }
  }

  loadTuiTargets(cx) {
    this.tuiTargets = [];
    this.tuiLoading = true;
    cx.spawn(async (cx) => {
      try {
        const result = await hc(["machine", "ls", "--json"]);
        if (result.code !== 0) throw Error(result.stderr.trim() || "无法读取机器列表");
        this.tuiTargets = JSON.parse(result.stdout).machines
          .filter((machine) => !machine.via && !machine.temporary && typeof machine.target === "string"
            && machine.target.length > 0 && !machine.target.startsWith("-"))
          .map((machine) => ({ id: machine.id, label: machine.name, machine: machine.name }));
      } catch (error) {
        fail(error);
      } finally {
        this.tuiLoading = false;
        cx.notify();
      }
    });
  }

  rows() {
    const query = this.query.toLowerCase();
    const matches = (value) => value.toLowerCase().includes(query);
    if (this.mode === "tui") {
      return [{ id: "local", label: "本机", machine: null }, ...this.tuiTargets].map(({ id, machine, label }) => ({
        id, label, detail: machine ? "SSH" : this.tuiLoading ? "正在读取 SSH 机器…" : "本机 TUI 服务",
        command: "tui", args: { machine, label },
      }));
    }
    if (this.mode === "machines") {
      const groups = workspacesByMachine(spaces());
      const layouts = new Map(machines().map(m => [m.name, m.layout]));
      return this.machineNames.map((machine, index) => {
        const count = groups.get(machine)?.length ?? 0;
        const ready = layouts.get(machine) === "ready";
        return { id: JSON.stringify(machine), label: machine ?? "本机", number: index + 1, current: machine === this.machine,
          detail: !ready ? "布局未就绪" : count ? count + " 个工作区" : "进入时新建工作区",
          command: "switchMachine", args: { machine } };
      });
    }
    if (this.mode === "navigate") {
      const workspaces = workspacesByMachine(spaces()).get(this.machine) ?? [];
      return workspaces.map((space, index) => ({ id: space.id, label: shortcutName(space.name), number: index + 1, current: space.active,
        detail: [space.branch, statuses[space.status]].filter(Boolean).join(" · "),
        command: "space.select", args: { id: space.id } }));
    }
    if (this.mode === "goto") {
      const allPanes = panes();
      const allAgents = agents();
      return spaces().flatMap((space) => space.tabs.flatMap((tab) => [
        ...allPanes.filter((pane) => pane.tab === tab.id).map((pane) => ({
          id: pane.pane, label: pane.name || pane.program?.name || pane.title || tab.name,
          group: space.id, detail: [space.machine, space.name, tab.name, pane.branch, pane.cwd].filter(Boolean).join(" / "),
          status: pane.status, command: "pane.focus", args: { pane: pane.pane },
        })),
        ...allAgents.filter((agent) => agent.tab === tab.id && !allPanes.some((pane) => pane.terminal === agent.address))
          .map((agent) => ({ id: agent.address, label: agent.title || agent.program.name, group: space.id,
            detail: [space.machine, space.name, tab.name].filter(Boolean).join(" / "),
            status: agent.status, command: "agent.focus", args: { terminal: agent.address } })),
      ])).filter((row) => (!this.filter || row.status === this.filter) &&
        matches([row.label, row.detail, statuses[row.status]].join(" ")));
    }
    if (this.mode === "help" || this.mode === "prefix") {
      const keys = this.mode === "help" ? Object.keys(bindings) : common;
      return keys.filter((key) => matches(key + " " + bindings[key].label)).map((key) => ({
        ...bindings[key], id: key, detail: key,
      }));
    }
    return [];
  }

  move(rows, step) {
    if (!rows.length) return;
    this.index = Math.min(rows.length - 1, Math.max(0, this.index + step));
    this.rowScroll = Math.min(this.index, Math.max(this.rowScroll, this.index - 4));
  }

  key(event, cx) {
    const key = stroke(event);
    if (this.tuiKeys) {
      this.tuiKeys.push(event.keystroke);
      cx.stop_propagation();
      return;
    }
    if (this.searching) {
      if (this.mode === "help") {
        const steps = { up: -1, down: 1, "ctrl-p": -1, "ctrl-n": 1, pageup: -8, pagedown: 8 };
        if (Object.hasOwn(steps, key)) {
          this.scrollRows(steps[key], this.rows().length);
          cx.stop_propagation();
          return cx.notify();
        }
      }
      if (this.mode === "goto" && ["up", "down", "ctrl-p", "ctrl-n"].includes(key)) {
        this.move(this.rows(), key === "up" || key === "ctrl-p" ? -1 : 1);
        cx.stop_propagation();
        return cx.notify();
      }
      if (key !== "escape") {
        if (this.editText(key, cx)) cx.stop_propagation();
        return;
      }
      if (this.form) return this.dismiss();
      this.searching = false;
      if (this.mode === "help") {
        this.input.set_value("");
        this.query = "";
        this.rowScroll = 0;
      }
      this.handle.focus();
      cx.stop_propagation();
      return cx.notify();
    }
    cx.stop_propagation();
    try {
      if (this.mode === "copy") {
        if (this.copyMode.key(key, (direction) => this.beginSearch(cx, direction))) this.dismiss();
        else cx.notify();
        return;
      }
      if (key === "escape") return this.exitMode(cx);
      if (this.mode === "prefix") return this.action(bindings[key], cx);
      if (this.mode === "resize") {
        if (key === "enter" || key === "r") return this.exitMode(cx);
        if (directions[key] && this.origin?.pane) run("pane.resize", { pane: this.origin.pane, direction: directions[key], px: 20 });
        return;
      }
      if (key === "/" && !["navigate", "machines"].includes(this.mode)) return this.beginSearch(cx);
      if (this.mode === "help") {
        if (key === "?" || key === "enter") return this.exitMode(cx);
        const count = this.rows().length;
        const steps = { up: -1, k: -1, down: 1, j: 1, pageup: -8, pagedown: 8,
          home: -count, end: count };
        if (Object.hasOwn(steps, key)) this.scrollRows(steps[key], count);
        return cx.notify();
      }
      const rows = this.rows();
      if (["machines", "navigate"].includes(this.mode) && /^[1-9]$/.test(key)) {
        const row = rows[Number(key) - 1];
        if (row) this.action(row, cx);
        return;
      }
      if (["machines", "navigate"].includes(this.mode)) {
        const steps = { home: -rows.length, end: rows.length, "ctrl-p": -1, "ctrl-n": 1 };
        if (Object.hasOwn(steps, key)) {
          this.move(rows, steps[key]);
          return cx.notify();
        }
      }
      if (key === "enter") {
        if (rows[this.index]) return this.action(rows[this.index], cx);
        return this.dismiss();
      }
      if (this.mode === "navigate") {
        if (key === "up" || key === "down") {
          this.move(rows, key === "up" ? -1 : 1);
          return cx.notify();
        }
        if (directions[key]) {
          if (rows[this.index]?.id === focused()?.space) run("pane.go", { direction: directions[key] });
          return;
        }
        if (bindings[key] && rows[this.index]?.id === focused()?.space) {
          this.origin = focused();
          return this.action(bindings[key], cx);
        }
      }
      if (this.mode === "goto" && ["home", "end", "shift-g", "ctrl-d", "ctrl-u"].includes(key)) {
        const step = { home: -rows.length, end: rows.length, "shift-g": rows.length,
          "ctrl-d": 8, "ctrl-u": -8 }[key];
        this.move(rows, step);
      } else if (this.mode === "goto" && Object.hasOwn(filterKeys, key)) {
        this.filter = filterKeys[key];
        this.index = this.rowScroll = 0;
      } else if (this.mode === "goto" && ["left", "right"].includes(key)) {
        const groups = [...new Set(rows.map((row) => row.group))];
        const target = groups[groups.indexOf(rows[this.index]?.group) + (key === "left" ? -1 : 1)];
        if (target) this.move(rows, rows.findIndex((row) => row.group === target) - this.index);
      } else if (["j", "down", "pagedown"].includes(key)) {
        this.move(rows, key === "pagedown" ? 5 : 1);
      } else if (["k", "up", "pageup"].includes(key)) {
        this.move(rows, key === "pageup" ? -5 : -1);
      }
      cx.notify();
    } catch (error) {
      this.dismiss();
      fail(error);
    }
  }

  scrollRows(delta, count) {
    this.rowScroll = Math.max(0, Math.min(count - 5, this.rowScroll + delta));
  }

  render(cx) {
    const t = desktopTheme();
    const [heading, hint] = headers[this.mode];
    const titles = { "space.rename": "重命名工作区", "tab.rename": "重命名标签", "pane.rename": "重命名窗格" };
    const title = this.mode === "navigate" ? (this.machine ?? "本机") + " 的工作区"
      : titles[this.form?.command] ?? heading;
    const rows = this.rows();
    const preview = this.mode === "navigate" ? spaces().find((space) => space.id === rows[this.index]?.id) : null;
    const showingBindings = this.mode === "prefix" || this.mode === "help";
    const renderRow = (row) =>
          h_flex().id(row.id).min_h(24).flex_none().px(6).gap(6).items_center().rounded(t.corner(4))
            .when(row === rows[this.index] && !showingBindings, (r) => r.bg(t.selected))
            .when(this.mode !== "help", (r) => r.hover((r) => r.bg(t.hover))
              .cursor_pointer().on_click((_event, cx) => this.action(row, cx)))
            .when(showingBindings, el => el.child(h_flex().w(this.mode === "help" ? 42 : 29).h(18)
              .flex_none().items_center().justify_center().rounded(t.corner(4)).bg(t.surface).text_size(11).text_color(t.muted).child(keycap(row.detail))))
            .when(Boolean(row.number), el => el.child(div().w(19).flex_none().text_color(t.muted).child(String(row.number))))
            .child(div().flex_1().truncate().child(row.label))
            .when(row.current, el => el.child(div().flex_none().text_color(t.accent).accessibility_label("当前").child("✓")))
            .when(!showingBindings, el => el.child(div().truncate().text_color(t.muted).child(row.detail)));
    const invalidName = this.form?.rename && !this.form.allowEmpty && !this.input.value().trim();
    const middle = Math.ceil(rows.length / 2);
    return v_flex().id("ade-prefix").track_focus(this.handle).size_full().p(this.form ? 12 : 9).gap(this.form ? 9 : 5)
      .rounded(t.corner(8)).border_1().border_color(t.border).bg(t.popover).text_size(12).text_color(t.foreground)
      .on_key_down((event, cx) => this.key(event, cx))
      .child(h_flex().gap(12).justify_between().items_center()
        .child(div().font_semibold().text_size(14).child(title))
        .when(!this.form, el => el.child(div().truncate().text_color(t.muted).child(hint))))
      .when(Boolean(preview), (el) => el.child(div().truncate().text_color(t.muted)
        .child("标签　" + (preview.tabs.map(tab => tab.name || tab.id).join(" · ") || "无"))))
      .when(this.searching, (el) => el.child(this.form
        ? div().rounded(t.corner(6)).overflow_hidden().bg(t.background).border_1().border_color(this.inputFocused ? t.accent : t.input)
          .px(10).child(Input.new(this.input).h(30).accessibility_label(title))
        : Input.new(this.input).h(30).border_1().border_color(t.accent)))
      .when(Boolean(this.form), (el) => el.child(h_flex().justify_end()
        .child(Button.new("cancel").px(12).py(6).mr(8).rounded(t.corner(5)).bg(t.surface)
          .focus(s => s.border_1().border_color(t.accent)).accessibility_label("取消")
          .cursor_pointer().active(s => s.bg(t.selected)).hover(s => s.bg(t.hover)).on_click(() => this.dismiss()).child("取消"))
        .child(Button.new("create").disabled(Boolean(invalidName)).when(invalidName, el => el.opacity(0.5)).px(12).py(6).rounded(t.corner(5)).bg(t.accent).text_color(t.background)
          .focus(s => s.border_1().border_color(t.foreground)).accessibility_label(this.form.rename ? "保存" : "创建")
          .active(s => s.opacity(0.8)).cursor_pointer().on_click((_event, cx) => this.submit(cx)).child(this.form.rename ? "保存" : "创建"))))
      .when(!rows.length && (this.mode === "goto" || this.mode === "help") && (this.query || this.filter),
        el => el.child(div().px(6).py(5).text_color(t.muted).child("没有匹配项")))
      .when(this.mode === "copy", (el) => el.child(div().text_color(t.accent).child(this.copyMode?.label() ?? "")))
      .when(this.mode === "prefix", (el) => el.child(h_flex().gap(12)
        .child(v_flex().flex_1().min_w(0).children(rows.slice(0, middle).map(renderRow)))
        .child(v_flex().flex_1().min_w(0).children(rows.slice(middle).map(renderRow)))))
      .when(this.mode !== "prefix" && rows.length > 0, (el) => el.child(v_flex().id("ade-key-rows").min_h(0).flex_1().overflow_y_scrollbar()
        .on_scroll_wheel((event, cx) => {
          this.scrollRows(Math.sign(-event.delta.y), rows.length);
          cx.notify();
        })
        .children(rows.slice(this.rowScroll).map(renderRow))));
  }
}
