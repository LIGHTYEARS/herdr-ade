import { openOverlay } from "herdr";

export function openNameDialog(naming) {
  openOverlay({ mod: "ade-prefix", kind: "popup", frame: "none", at: "top", offset: 108,
    width: 400, height: 0.6, props: { naming } });
}

export function renameTarget(command, target) {
  const isPane = command === "pane.rename";
  openNameDialog({ mode: "rename", value: target.name ?? "", selectAll: true,
    form: { command, rename: true, allowEmpty: isPane,
      args: isPane ? { pane: target.pane } : { id: target.id } } });
}
