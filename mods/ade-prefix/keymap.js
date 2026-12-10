// TUI 0.9.5 defaults and this Mac's config.toml. The prefix itself is in keys.json.
function bind(label, command, args) {
  return { label, command, args };
}

export const directions = { h: "left", j: "down", k: "up", l: "right",
  left: "left", down: "down", up: "up", right: "right" };

export const bindings = {
  "?": bind("快捷键帮助", "mode", { name: "help" }),
  s: bind("设置", "app.settings"),
  q: bind("最小化窗口，保留终端", "window.minimize"),
  "shift-r": bind("重载快捷键和布局（自动）", "reload"),
  o: bind("跳到最新提醒", "attention"),
  m: bind("切换机器", "mode", { name: "machines" }),
  w: bind("当前机器的工作区", "mode", { name: "navigate" }),
  g: bind("跳转到终端或 Agent", "mode", { name: "goto" }),
  "shift-n": bind("新工作区", "newName", { command: "space.new" }),
  "shift-g": bind("新 Git worktree", "worktree", { action: "new" }),
  "shift-w": bind("工作区重命名", "rename", { command: "space.rename" }),
  "shift-d": bind("关闭工作区", "space.close"),
  c: bind("新标签", "newName", { command: "tab.new" }),
  "shift-t": bind("标签重命名", "rename", { command: "tab.rename" }),
  p: bind("上一标签", "tab.prev"),
  n: bind("下一标签", "tab.next"),
  "shift-x": bind("关闭标签", "tab.close"),
  "shift-p": bind("窗格重命名", "rename", { command: "pane.rename" }),
  "shift-e": bind("Neovim 原生标签", "neovim"),
  e: bind("在编辑器打开滚动记录", "editHistory"),
  tab: bind("下一窗格", "cyclePane", { by: 1 }),
  "shift-tab": bind("上一窗格", "cyclePane", { by: -1 }),
  v: bind("向右分屏", "pane.split", { direction: "right" }),
  "-": bind("向下分屏", "pane.split", { direction: "down" }),
  x: bind("关闭窗格", "pane.close"),
  z: bind("切换窗格放大", "pane.zoom"),
  r: bind("调整窗格大小", "mode", { name: "resize" }),
  b: bind("显示或隐藏侧栏", "layout.toggle", { id: "sidebar" }),
  "[": bind("键盘复制模式", "mode", { name: "copy" }),
  i: bind("文件与 Git 侧栏", "projectPanel", { child: "files" }),
  "alt-i": bind("Git 变更", "projectPanel", { child: "changes" }),
  "alt-g": bind("打开现有 worktree", "worktree", { action: "open" }),
  "alt-t": bind("连接原生 TUI 会话", "mode", { name: "tui" }),
  "alt-o": bind("Agent 收件箱", "projectPanel", { child: "ade-inbox" }),
  "ctrl-b": bind("发送 Ctrl+B 到当前终端", "literalPrefix"),
};

const directionNames = { left: "左", down: "下", up: "上", right: "右" };
for (const [key, direction] of Object.entries(directions)) {
  const name = directionNames[direction];
  bindings[key] = bind("聚焦" + name + "侧窗格", "pane.go", { direction });
  bindings["shift-" + key] = bind("向" + name + "交换窗格", "pane.swap", { direction });
}

for (let index = 1; index <= 9; index++) {
  bindings[index] = bind("切换到标签 " + index, "tab.select", { index });
}

const shifted = {
  "shift-/": "?", "shift-[": "{", "shift-]": "}", "shift-4": "$", "shift-6": "^",
};

export function stroke(event) {
  if (event.keystroke === "ctrl-[") return "escape";
  if (!event.modifiers.control && !event.modifiers.alt && !event.modifiers.platform) {
    if (["?", "{", "}", "$", "^", "-", "[", "]", "/", " "].includes(event.key_char)) {
      return event.key_char === " " ? "space" : event.key_char;
    }
  }
  return shifted[event.keystroke] ?? event.keystroke;
}

export const statuses = {
  blocked: "待处理", done: "已完成", working: "运行中", idle: "空闲", unknown: "未知"
};
