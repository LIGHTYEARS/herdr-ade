// A manually numbered name displays the current shortcut after reordering.
export function shortcutLabel(index, name) {
  return index ? index + "-" + name.replace(/^\d+-/, "") : name;
}

// tab.select indexes only the tabs that have not been settled.
export function tabShortcutNumbers(tabs) {
  return new Map(tabs.filter(tab => !tab.settled).map((tab, index) => [tab.id, index + 1]));
}
