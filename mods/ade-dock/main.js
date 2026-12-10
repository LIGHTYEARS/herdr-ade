import { View, div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, closeOverlay, focused, panes, props, run, spaces, theme } from "herdr";

const states = [
  ["blocked", "待处理"], ["done", "已完成"], ["working", "运行中"], ["idle", "空闲"], ["unknown", "未知"],
];

function button(id, text, tint, action) {
  return div().id(id).px(8).py(4).rounded(4).text_color(tint)
    .hover((el) => el.bg(theme().hover)).cursor_pointer()
    .on_mouse_down("left", (_event, cx) => cx.stop_propagation()).on_click(action).child(text);
}

export default class Dock extends View {
  init() {
    this.filter = null;
  }

  render() {
    const t = theme();
    const all = agents();
    const part = props()?.part;
    if (part === "status" || part === "toolbar") return this.status(t, all, part === "toolbar");
    return this.inbox(t, all);
  }

  status(t, all, toolbar) {
    const current = focused();
    const space = spaces().find((space) => space.id === current?.space);
    const pane = panes().find((pane) => pane.pane === current?.pane);
    const location = [space?.machine ?? "本机", space?.name, pane?.branch ?? space?.branch]
      .filter(Boolean).join("  /  ");
    const counts = states.slice(0, 3).map(([state, label]) =>
      [state, label, all.filter(agent => agent.status === state).length]);
    return h_flex().size_full().px(8).gap(toolbar ? 9 : 3).items_center().bg(t.chrome).text_size(toolbar ? 13 : 11)
      .child(button("keys", "Ctrl+B", t.accent, () => run("mod.open", { name: "ade-prefix" })))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(location))
      .children(counts.filter(([, , count]) => !toolbar || count > 0).map(([state, label, count]) => button(state,
        label + " " + count, t[state], () => {
          run("layout.select", { stack: "panel-body", child: "ade-inbox" });
          run("layout.show", { id: "panel" });
        })));
  }

  inbox(t, all) {
    const context = new Map(spaces().map((space) => [space.id, space]));
    const stateRank = (agent) => states.findIndex(([state]) => state === agent.status);
    const rows = all.filter((agent) => !this.filter || this.filter === agent.status)
      .sort((a, b) => stateRank(a) - stateRank(b) || Number(b.pinned) - Number(a.pinned) || b.seq - a.seq);
    return v_flex().size_full().min_h(0).p(12).gap(8).bg(t.background).text_size(12).text_color(t.foreground)
      .child(div().font_semibold().text_size(15).child("Agent 收件箱"))
      .child(h_flex().flex_wrap().gap(3).children([[null, "全部"], ...states].map(([state, label]) => {
        const count = state ? all.filter((agent) => agent.status === state).length : all.length;
        return button(state ?? "all", label + " " + count, state ? t[state] : t.accent,
          (_event, cx) => { this.filter = state; cx.notify(); })
          .when(this.filter === state, (el) => el.bg(t.selected));
      })))
      .when(!rows.length, (el) => el.child(div().py(12).text_color(t.muted)
        .child(all.length ? "此状态下没有 Agent" : "Agent 汇报状态后会显示在这里")))
      .child(v_flex().id("ade-inbox-rows").flex_1().min_h(0).overflow_y_scrollbar().gap(5).children(rows.map((agent) => {
        const space = context.get(agent.space);
        const status = states.find(([state]) => state === agent.status)?.[1] ?? agent.status;
        const target = [space?.machine ?? "本机", agent.space_name, agent.tab_name].filter(Boolean).join(" / ");
        return v_flex().id(agent.address).flex_none().min_w(0).p(8).gap(3).rounded(5)
          .bg(agent.focused ? t.selected : t.surface).hover((el) => el.bg(t.hover)).cursor_pointer()
          .on_click(() => {
            const overlay = props().overlay;
            if (overlay) closeOverlay(overlay);
            run("agent.focus", { terminal: agent.address });
          })
          .child(h_flex().gap(8).justify_between()
            .child(div().min_w(0).truncate().font_medium().child(agent.pane_name || agent.program?.name || agent.title))
            .child(div().flex_none().text_color(t[agent.status] ?? t.muted).child(status)))
          .child(div().truncate().text_color(t.muted).text_size(11).child(target));
      })));
  }
}
