import { statusIcon } from "./status-icon.js";
import { desktopTheme } from "./desktop.js";
import { View, div, svg } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";
import { agents, closeOverlay, focused, openOverlay, panes, props, run, setShared, shared, spaces } from "herdr";

const states = [
  ["blocked", "待处理"], ["done", "已完成"], ["working", "运行中"], ["idle", "空闲"], ["unknown", "未知"],
];

function button(t, id, content, tint, action) {
  return Button.new(id).px(8).py(4).rounded(t.corner(4)).text_color(tint)
    .focus(el => el.bg(t.selected)).active(el => el.bg(t.selected))
    .hover((el) => el.bg(t.hover)).cursor_pointer()
    .on_mouse_down("left", (_event, cx) => cx.stop_propagation()).on_click(action).child(content);
}

export default class Dock extends View {
  render() {
    const t = desktopTheme();
    const all = agents();
    const part = props()?.part;
    if (part === "status" || part === "toolbar") return this.status(t, all, part === "toolbar");
    return this.inbox(t, all);
  }

  status(t, all, toolbar) {
    const current = focused();
    const space = spaces().find((space) => space.id === current?.space);
    const pane = panes().find((pane) => pane.pane === current?.pane);
    const machine = space?.machine ?? "本机";
    const branch = pane?.branch ?? space?.branch;
    const counts = states.slice(0, 3).map(([state, label]) =>
      [state, label, all.filter(agent => agent.status === state).length]);
    const bar = h_flex().size_full().px(8).gap(toolbar ? 6 : 3).items_center().bg(t.chrome).text_size(toolbar ? 13 : 11);
    if (toolbar) {
      bar.child(Button.new("ade-machine").flex().border_1().border_color(t.chrome).focus(s => s.border_color(t.accent)).h(28).px(7).gap(5).items_center().rounded(t.corner(5))
        .active(s => s.bg(t.selected))
        .hover(s => s.bg(t.hover)).cursor_pointer().tooltip("切换机器 · Ctrl+B m").accessibility_label("切换机器，当前" + machine)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => openOverlay({ mod: "ade-prefix", frame: "none", kind: "popup", at: "pointer", width: 390,
          props: { mode: "machines" } }))
        .child(svg("mods/workspace-chrome/" + (space?.machine ? "server" : "monitor") + ".svg").size(14))
        .child(machine).child(svg("mods/workspace-chrome/chevron-down.svg").size(11)))
        .child(div().min_w(0).truncate().font_semibold().child(space?.name ?? ""))
        .when(Boolean(branch), el => el.child(h_flex().gap(4).items_center().min_w(0).text_color(t.muted)
          .child(svg("mods/workspace-chrome/git-branch.svg").size(13)).child(div().truncate().child(branch))))
        .child(div().flex_1());
    } else {
      const keys = button(t, "keys", "Ctrl+B", t.accent, () => run("mod.open", { name: "ade-prefix" }))
        .tooltip("快捷键 · Ctrl+B").accessibility_label("快捷键");
      const location = [machine, space?.name, branch].filter(Boolean).join("  /  ");
      bar.child(keys).child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(location));
    }
    return bar.children(counts.filter(([, , count]) => !toolbar || count > 0).map(([state, label, count]) => {
      const title = label + " " + count;
      const content = toolbar ? h_flex().gap(4).items_center().child(statusIcon(state)).child(String(count)) : title;
      return button(t, state, content, t.muted, () => {
        setShared("ade.inbox.filter", state);
        run("layout.select", { stack: "panel-body", child: "ade-inbox" });
        run("layout.show", { id: "panel" });
      }).tooltip(title).accessibility_label("查看" + label + "的 Agent，" + count + " 个");
    }));
  }

  inbox(t, all) {
    const inbox = v_flex().size_full().min_h(0).when(props()?.overlay, el => el.border_1().border_color(t.border).rounded(t.corner(8))).p(12).gap(8).bg(t.background).text_size(12).text_color(t.foreground)
      .child(div().font_semibold().text_size(15).child("Agent 收件箱"));
    if (!all.length) return inbox;

    const filter = shared("ade.inbox.filter") ?? null;
    const counts = new Map();
    for (const agent of all) counts.set(agent.status, (counts.get(agent.status) ?? 0) + 1);
    const filters = [[null, "全部"], ...states.filter(([state]) => counts.has(state) || filter === state)];
    const context = new Map(spaces().map((space) => [space.id, space]));
    const stateRank = (agent) => states.findIndex(([state]) => state === agent.status);
    const rows = all.filter((agent) => !filter || filter === agent.status)
      .sort((a, b) => stateRank(a) - stateRank(b) || Number(b.pinned) - Number(a.pinned) || b.seq - a.seq);
    return inbox
      .child(h_flex().flex_wrap().gap(3).children(filters.map(([state, label]) => {
        const selected = filter === state;
        const count = state ? counts.get(state) ?? 0 : all.length;
        return button(t, state ?? "all", label + " " + count, selected ? t.foreground : t.muted,
          (_event, cx) => { setShared("ade.inbox.filter", state); cx.notify(); })
          .selected(selected).when(selected, el => el.bg(t.surface).font_semibold());
      })))
      .child(v_flex().id("ade-inbox-rows").flex_1().min_h(0).overflow_y_scrollbar().gap(5).children(rows.map((agent) => {
        const space = context.get(agent.space);
        const status = states.find(([state]) => state === agent.status)?.[1] ?? agent.status;
        const target = [space?.machine ?? "本机", agent.space_name, agent.tab_name].filter(Boolean).join(" / ");
        const open = () => {
          const overlay = props()?.overlay;
          if (overlay) closeOverlay(overlay);
          run("agent.focus", { terminal: agent.address });
        };
        return v_flex().id(agent.address).flex_none().min_w(0).p(8).gap(3).rounded(t.corner(5))
          .bg(agent.focused ? t.selected : t.surface).hover(el => el.bg(t.hover))
          .border_1().border_color(agent.focused ? t.selected : t.surface)
          .role("button").tab_stop(true).accessibility_label(target + " · " + status)
          .focus(el => el.border_color(t.accent)).cursor_pointer().on_click(open)
          .on_key_down((event, cx) => {
            if (event.keystroke === "enter" || event.keystroke === "space") {
              cx.stop_propagation();
              open();
            }
          })
          .child(h_flex().gap(8).justify_between()
            .child(div().min_w(0).truncate().font_medium().child(agent.pane_name || agent.program?.name || agent.title))
            .child(div().flex_none().text_color(t.muted).child(status)))
          .child(div().truncate().text_color(t.muted).text_size(11).child(target));
      })));
  }
}
