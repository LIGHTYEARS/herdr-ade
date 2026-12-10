import { editInput } from "./input-keys.js";
import { View, div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { agents, checking, closeOverlay, exec, focused, hc, home, layout, nextCommand, notify, openOverlay,
  panes, props, run, spaces, terminals, theme } from "herdr";
import { bindings, directions, statuses, stroke } from "./keymap.js";
import { CopyMode, editHistory } from "./scrollback.js";

const TUI_TAB = "Herdr TUI";
const focusCommands = new Set(["pane.go", "pane.focus", "cyclePane", "tab.next", "tab.prev",
  "tab.select", "space.select", "agent.focus", "attention"]);
let parkedCopy;

const headers = {
  prefix: ["Ctrl+B", "按下一键 · ? 查看全部 · Esc 退出"],
  help: ["TUI 快捷键", "/ 筛选 · Esc 退出"],
  navigate: ["工作区", "↑↓ 工作区 · h/j/k/l 窗格 · 1–9 工作区 · Enter 进入"],
  goto: ["跳转", "/ 搜索 · j/k 移动 · b/w/i/d 筛选状态 · Enter 打开"],
  resize: ["调整窗格", "h/j/k/l 或方向键 · Enter / Esc 退出"],
  newTab: ["新标签", "Enter 创建 · Esc 取消"],
  newSpace: ["新工作区", "Enter 创建 · Esc 取消"],
  rename: ["重命名", "Enter 保存 · Esc 取消"],
  tui: ["连接 Herdr TUI", "↑↓ 选择机器 · Enter 打开"],
  copy: ["复制模式", "v/V 选区 · / 或 ? 搜索 · y 复制 · q 退出"],
};

const common = ["c", "n", "p", "v", "-", "h", "j", "k", "l", "w", "g", "i", "alt-o", "[", "r", "z", "q"];
const filterKeys = { b: "blocked", w: "working", i: "idle", d: "done", a: null };

function treeNode(node, id) {
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = treeNode(child, id);
    if (found) return found;
  }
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
    if (!this.form && tab?.name.startsWith(TUI_TAB + " / ") && this.origin?.terminal) {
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

  beginName(command, cx) {
    const space = spaces().find((space) => space.id === this.origin?.space);
    this.mode = command === "tab.new" ? "newTab" : "newSpace";
    this.defaultName = this.mode === "newTab" ? String((space?.tabs.length ?? 0) + 1)
      : this.origin?.cwd?.split("/").filter(Boolean).at(-1) ?? space?.name ?? "workspace";
    this.form = {
      command,
      args: this.mode === "newTab" ? { space: space?.id } : {
        ...(space ? { machine: space.machine ?? "" } : {}),
        ...(this.origin?.cwd ? { folder: this.origin.cwd } : {}),
      },
    };
    this.openName(cx, true);
  }

  beginRename(command, cx) {
    const original = this.origin;
    const space = spaces().find((entry) => entry.id === original?.space);
    const tab = space?.tabs.find((entry) => entry.id === original?.tab);
    const pane = panes().find((entry) => entry.pane === original?.pane);
    const target = { "space.rename": space, "tab.rename": tab, "pane.rename": pane }[command];
    if (!target) return this.dismiss();
    this.mode = "rename";
    this.defaultName = target.name ?? "";
    this.form = { command, rename: true, allowEmpty: command === "pane.rename",
      args: command === "pane.rename" ? { pane: target.pane } : { id: target.id } };
    this.openName(cx, false);
  }

  openName(_cx, selectAll) {
    const naming = { mode: this.mode, form: this.form, value: this.defaultName, selectAll };
    this.dismiss();
    openOverlay({ mod: "ade-prefix", kind: "popup", at: "top", offset: 108,
      width: 420, height: 0.6, props: { naming } });
  }

  submit(cx) {
    if (!this.searching) return;
    if (this.mode === "help") return this.exitMode(cx);
    if (this.form) {
      const name = this.input.value().trim();
      const { command, rename, allowEmpty, args: origin } = this.form;
      if (rename && ((!name && !allowEmpty) || name === this.defaultName)) return this.dismiss();
      const args = { ...origin };
      if (rename || (name && name !== this.defaultName)) args.name = name;
      return this.action({ command, args }, cx);
    }
    if (this.mode === "goto") {
      const row = this.rows()[this.index];
      if (row) this.pick(row, cx);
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
    const current = rows.findIndex((row) => row.id === (name === "goto" ? focused()?.pane : focused()?.space));
    this.index = Math.max(current, 0);
    this.rowScroll = Math.max(0, this.index - 4);
    cx.notify();
  }

  action(binding, cx) {
    if (!binding) return this.exitMode(cx);
    const { command, args = {} } = binding;
    if (command === "mode") return this.enterMode(args.name, cx);
    if (command === "literalPrefix") return this.forwardPrefix(cx);
    if (command === "newName") return this.beginName(args.command, cx);
    if (command === "rename") return this.beginRename(args.command, cx);
    if (command === "reload") {
      cx.spawn(async () => {
        try {
          const result = await exec(home() + "/.local/bin/herdr-app", ["status"], { timeout: 3_000 });
          if (result.code !== 0) throw Error(result.stderr.trim() || "无法读取 App 配置状态");
          const status = JSON.parse(result.stdout);
          if (status.errors.length) {
            notify({ title: "配置有错误", body: status.errors.map((entry) =>
              typeof entry === "string" ? entry : JSON.stringify(entry)).join("\n"), level: "error" });
          } else {
            notify({ title: "配置已生效", body: "当前布局为 " + status.layout + "。Herdr App 会自动加载保存后的配置。" });
          }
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
          const address = await editHistory(terminal);
          // The spawn receipt can arrive before the App sees the core's new terminal.
          for (let attempt = 0; attempt < 30; attempt++) {
            if (terminals().some((entry) => entry.address === address && entry.state === "live")) {
              this.dismiss();
              run("terminal.peek", { terminal: address });
              return;
            }
            await new Promise((resolve) => cx.timer.after(50, resolve));
          }
          fail("编辑器已启动，但 App 未及时收到终端 " + address);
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
      const closeTarget = {
        "space.close": ["id", this.origin?.space],
        "tab.close": ["id", this.origin?.tab],
        "pane.close": ["pane", this.origin?.pane],
      }[command];
      if (closeTarget) {
        const [argument, target] = closeTarget;
        if (target) run(command, { [argument]: target });
        return;
      }
      if (command === "cyclePane") {
        const list = panes().filter((pane) => pane.tab === this.origin?.tab);
        const index = list.findIndex((pane) => pane.pane === this.origin?.pane);
        if (index >= 0) run("pane.focus", { pane: list[(index + args.by + list.length) % list.length].pane });
      } else if (command === "attention") {
        const agent = agents().filter((agent) => ["blocked", "done"].includes(agent.status))
          .sort((a, b) => b.seq - a.seq)[0];
        if (agent) run("agent.focus", { terminal: agent.address });
        else notify({ title: "没有待处理提醒" });
      } else if (command === "worktree") {
        if (!this.origin?.space) return fail("先打开一个 Git 工作区");
        openOverlay({ mod: "worktree", kind: "dialog", width: 590, height: 420,
          props: { space: this.origin.space, action: args.action } });
      } else if (command === "projectPanel") {
        const root = layout();
        const panel = treeNode(root, "panel");
        const stack = treeNode(root, "panel-body");
        if (!panel || !stack?.children?.some((node) => node.id === args.child)) {
          return fail("此面板需要 Herdr ADE 布局");
        }
        if (!panel.hidden && stack.active === args.child) run("layout.hide", { id: "panel" });
        else {
          run("layout.select", { stack: "panel-body", child: args.child });
          run("layout.show", { id: "panel" });
        }
      } else if (command === "tui") {
        const machine = args.machine ?? null;
        const available = spaces().filter((space) => (space.machine ?? null) === machine);
        const space = available.find((space) => space.id === this.origin?.space) ?? available[0];
        const argv = machine ? ["/bin/sh", "-c",
          'if command -v herdr >/dev/null 2>&1; then exec herdr; fi; exec "$HOME/.local/bin/herdr"']
          : [home() + "/.local/bin/herdr"];
        const name = TUI_TAB + " / " + (args.label || "本机");
        if (space) run("tab.new", { space: space.id, name, argv });
        else run("space.new", { machine: machine ?? "", name: TUI_TAB, tab: name, argv });
      } else {
        run(command, args);
      }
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
    if (this.mode === "navigate") {
      return spaces().map((space, index) => ({ id: space.id, label: (index + 1) + "-" + space.name.replace(/^\d+-/, ""),
        detail: [space.machine ?? "本机", space.branch, statuses[space.status]].filter(Boolean).join(" · "),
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
        id: key, label: bindings[key].label, detail: key, binding: bindings[key],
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
          this.scrollHelp(steps[key]);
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
      if (key === "/" && this.mode !== "navigate") return this.beginSearch(cx);
      if (this.mode === "help") {
        if (key === "?" || key === "enter") return this.exitMode(cx);
        const count = this.rows().length;
        const steps = { up: -1, k: -1, down: 1, j: 1, pageup: -8, pagedown: 8,
          home: -count, end: count };
        if (Object.hasOwn(steps, key)) this.scrollHelp(steps[key]);
        return cx.notify();
      }
      const rows = this.rows();
      if (key === "enter") {
        if (rows[this.index]) return this.pick(rows[this.index], cx);
        return this.dismiss();
      }
      if (this.mode === "navigate") {
        if (key === "up" || key === "down") {
          this.move(rows, key === "up" ? -1 : 1);
          return cx.notify();
        }
        if (/^[1-9]$/.test(key)) {
          if (rows[Number(key) - 1]) this.pick(rows[Number(key) - 1], cx);
          return;
        }
        if (directions[key]) {
          if (rows[this.index]?.id === focused()?.space) run("pane.go", { direction: directions[key] });
          return;
        }
        if (["tab", "shift-tab"].includes(key) && rows[this.index]?.id === focused()?.space) {
          this.origin = focused();
          return this.action(bindings[key], cx);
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
      } else if (this.mode === "goto" && key === "backspace") {
        this.filter = null;
        this.index = this.rowScroll = 0;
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

  scrollHelp(delta) {
    this.rowScroll = Math.max(0, Math.min(this.rows().length - 5, this.rowScroll + delta));
  }

  pick(row, cx) {
    if (row.binding) return this.action(row.binding, cx);
    this.action(row, cx);
  }

  render(cx) {
    const t = theme();
    const [title, hint] = headers[this.mode];
    const rows = this.rows();
    const preview = this.mode === "navigate" ? spaces().find((space) => space.id === rows[this.index]?.id) : null;
    const renderRow = (row) =>
          h_flex().id(row.id).min_h(25).flex_none().px(7).gap(8).items_center().rounded(4)
            .when(row === rows[this.index] && !["prefix", "help"].includes(this.mode), (r) => r.bg(t.selected))
            .when(this.mode !== "help", (r) => r.hover((r) => r.bg(t.hover))
              .cursor_pointer().on_click((_event, cx) => this.pick(row, cx)))
            .child(div().flex_1().truncate().child(row.label))
            .child(div().truncate().text_color(row.binding ? t.accent : t.muted).child(row.detail));
    const middle = Math.ceil(rows.length / 2);
    return v_flex().id("ade-prefix").track_focus(this.handle).size_full().p(this.form ? 16 : 12).gap(this.form ? 12 : 8)
      .bg(t.popover).text_size(12).text_color(t.foreground)
      .on_key_down((event, cx) => this.key(event, cx))
      .child(h_flex().gap(12).justify_between().items_center()
        .child(div().font_semibold().text_size(14).child(title))
        .child(div().truncate().text_color(t.muted).child(hint)))
      .when(Boolean(preview), (el) => el.child(div().truncate().text_color(t.muted)
        .child([preview.name, preview.machine ?? "本机",
          preview.tabs.map((tab) => tab.name || tab.id).join(" · ") || "没有标签"].join("  /  "))))
      .when(this.searching, (el) => el.child(this.form
        ? div().rounded(6).overflow_hidden().bg(t.background).border_1().border_color(t.input)
          .px(10).child(Input.new(this.input).h(36))
        : Input.new(this.input).h(30).border_1().border_color(t.accent)))
      .when(Boolean(this.form), (el) => el.child(h_flex().justify_end()
        .child(div().id("create").px(12).py(6).rounded(4).bg(t.solid).text_color(t.solid_foreground)
          .cursor_pointer().on_click((_event, cx) => this.submit(cx)).child(this.form.rename ? "保存" : "创建"))))
      .when(this.mode === "copy", (el) => el.child(div().text_color(t.accent).child(this.copyMode?.label() ?? "")))
      .when(this.mode === "prefix", (el) => el.child(h_flex().gap(12)
        .child(v_flex().flex_1().min_w(0).children(rows.slice(0, middle).map(renderRow)))
        .child(v_flex().flex_1().min_w(0).children(rows.slice(middle).map(renderRow)))))
      .when(this.mode !== "prefix" && rows.length > 0, (el) => el.child(v_flex().id("ade-key-rows").min_h(0).flex_1().overflow_y_scrollbar()
        .on_scroll_wheel((event, cx) => {
          const cap = Math.max(0, rows.length - 5);
          this.rowScroll = Math.max(0, Math.min(cap, this.rowScroll + Math.sign(-event.delta.y)));
          cx.notify();
        })
        .children(rows.slice(this.rowScroll).map(renderRow))));
  }
}
