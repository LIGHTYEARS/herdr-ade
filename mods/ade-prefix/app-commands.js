import { openDesktopOverlay } from "./desktop.js";
import { agents, exec, home, layout, machines, notify, panes, run, setShared, shared, spaces } from "herdr";

import { editorMod } from "./release.js";
import { workspacesByMachine } from "./shortcut-label.js";

export const TUI_TAB = "Herdr TUI";

function treeNode(node, id) {
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = treeNode(child, id);
    if (found) return found;
  }
}

export async function showConfigurationStatus() {
  const result = await exec(home() + "/.local/bin/herdr-app", ["status"], { timeout: 3_000 });
  if (result.code !== 0) throw Error(result.stderr.trim() || "无法读取 App 配置状态");
  const status = JSON.parse(result.stdout);
  if (status.errors.length) {
    notify({ title: "配置有错误", body: status.errors.map((entry) =>
      typeof entry === "string" ? entry : JSON.stringify(entry)).join("\n"), level: "error" });
  } else {
    notify({ title: "配置已生效", body: "当前布局为 " + status.layout + "。Herdr App 会自动加载保存后的配置。" });
  }
}

// Commands act on the pane that opened the prefix, even after the overlay takes focus.
export function runAppCommand(command, args, origin) {
  const closeTarget = {
    "space.close": ["id", origin?.space],
    "tab.close": ["id", origin?.tab],
    "pane.close": ["pane", origin?.pane],
  }[command];
  if (closeTarget) {
    const [argument, target] = closeTarget;
    if (target) run(command, { [argument]: target });
    return;
  }
  if (command === "switchMachine") {
    const machine = args.machine;
    if (!machines().some(slot => slot.name === machine && slot.layout === "ready")) {
      throw Error("机器布局未就绪，请检查连接后再试");
    }
    const all = spaces();
    const current = all.find(space => space.id === origin?.space);
    if (current && (current.machine ?? null) === machine) return;
    const lastSpaceKey = name => JSON.stringify(["ade.last-space", name]);
    if (current) setShared(lastSpaceKey(current.machine ?? null), current.id);
    const targets = workspacesByMachine(all).get(machine) ?? [];
    const previous = shared(lastSpaceKey(machine));
    const target = targets.find(space => space.id === previous) ?? targets[0];
    if (target) run("space.select", { id: target.id });
    else run("space.new", { machine: machine ?? "" });
  } else if (command === "cyclePane") {
    const list = panes().filter((pane) => pane.tab === origin?.tab);
    const index = list.findIndex((pane) => pane.pane === origin?.pane);
    if (index >= 0) run("pane.focus", { pane: list[(index + args.by + list.length) % list.length].pane });
  } else if (command === "attention") {
    const agent = agents().filter((agent) => ["blocked", "done"].includes(agent.status))
      .sort((a, b) => b.seq - a.seq)[0];
    if (agent) run("agent.focus", { terminal: agent.address });
    else notify({ title: "没有待处理提醒" });
  } else if (command === "worktree") {
    if (!origin?.space) throw Error("先打开一个 Git 工作区");
    openDesktopOverlay({ mod: "worktree", kind: "dialog", width: 590, height: 420,
      props: { space: origin.space, action: args.action } });
  } else if (command === "projectPanel") {
    const root = layout();
    const panel = treeNode(root, "panel");
    const stack = treeNode(root, "panel-body");
    if (!panel || !stack?.children?.some((node) => node.id === args.child)) {
      throw Error("此面板需要 Herdr ADE 布局");
    }
    if (!panel.hidden && stack.active === args.child) run("layout.hide", { id: "panel" });
    else {
      if (args.child === "ade-inbox") setShared("ade.inbox.filter", null);
      run("layout.select", { stack: "panel-body", child: args.child });
      run("layout.show", { id: "panel" });
    }
  } else if (command === "neovim") {
    const space = spaces().find(s => s.id === origin?.space);
    if (!space) throw Error("请先选择一个工作区");
    const editor = panes().find(p => p.mod === editorMod && space.tabs.some(t => t.id === p.tab));
    if (editor) {
      run("tab.select", { id: editor.tab });
      run("pane.focus", { pane: editor.pane });
    } else {
      run("tab.new", { space: space.id, name: "Neovim", mod: editorMod,
        props: { space: space.id, machine: space.machine, folder: origin.cwd || space.folder || "" } });
    }
  } else if (command === "tui") {
    const machine = args.machine ?? null;
    const available = spaces().filter((space) => (space.machine ?? null) === machine);
    const space = available.find((space) => space.id === origin?.space) ?? available[0];
    const argv = machine ? ["/bin/sh", "-c",
      'if command -v herdr >/dev/null 2>&1; then exec herdr; fi; exec "$HOME/.local/bin/herdr"']
      : [home() + "/.local/bin/herdr"];
    const name = TUI_TAB + " / " + (args.label || "本机");
    if (space) run("tab.new", { space: space.id, name, argv });
    else run("space.new", { machine: machine ?? "", name: TUI_TAB, tab: name, argv });
  } else {
    run(command, args);
  }
}
