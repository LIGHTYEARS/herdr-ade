import { svg } from "gpui-kit";

const icons = { blocked: "clock", done: "circle-check", working: "terminal" };

export function statusIcon(state) {
  return svg("mods/workspace-chrome/" + icons[state] + ".svg").size(14).flex_none();
}
