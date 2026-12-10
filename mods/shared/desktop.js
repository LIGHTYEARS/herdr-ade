import { openOverlay, shared, theme } from "herdr";

function isOmarchy() {
  return shared("layout") === "herdr-ade-omarchy";
}

export function desktopTheme() {
  const squareControls = isOmarchy();
  return { ...theme(), squareControls, corner: radius => squareControls ? 0 : radius };
}

// These views draw their own border when the desktop supplies a square popup.
const menus = {
  "sheet-side": "ade-sheet-side", "ade-sheet-tabs": "ade-sheet-tabs",
  menu: "omarchy-menu", "new-menu": "omarchy-new-menu", agents: "omarchy-agents",
  worktree: "omarchy-worktree", "machine-add": "omarchy-machine-add",
};

export function openDesktopOverlay(spec) {
  const mod = menus[spec.mod];
  return mod && isOmarchy() ? openOverlay({ ...spec, mod, frame: "none" }) : openOverlay(spec);
}
