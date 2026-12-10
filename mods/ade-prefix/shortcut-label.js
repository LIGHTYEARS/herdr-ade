// A manually numbered name displays the current shortcut after reordering.
export function shortcutName(name) {
  return name.replace(/^\d+-/, "");
}

export function shortcutLabel(index, name) {
  return index ? index + "-" + shortcutName(name) : name;
}

// tab.select indexes only the tabs that have not been settled.
export function tabShortcutNumbers(tabs) {
  return new Map(tabs.filter(tab => !tab.settled).map((tab, index) => [tab.id, index + 1]));
}

// The App flattens the connected cores into one ordered list. Workspace shortcuts
// start over in each machine's own layout document.
export function workspacesByMachine(spaces) {
  const groups = new Map();
  for (const space of spaces) {
    const machine = space.machine ?? null;
    if (!groups.has(machine)) groups.set(machine, []);
    groups.get(machine).push(space);
  }
  return groups;
}
