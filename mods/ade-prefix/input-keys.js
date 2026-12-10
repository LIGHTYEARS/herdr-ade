// InputState selections and JavaScript strings both use UTF-16 offsets.
export const editingKeys = [
  "ctrl-b", "ctrl-f", "ctrl-a", "ctrl-e", "alt-b", "alt-f",
  "ctrl-h", "ctrl-d", "ctrl-u", "ctrl-k", "ctrl-w", "ctrl-backspace",
  "alt-backspace", "alt-d", "ctrl-y",
];

function clusters(text) {
  if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
    return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
      ({ segment }) => segment);
  }
  return text.match(/(?:\P{Mark}\p{Mark}*|\p{Mark}+)/gu) ?? [];
}

function wordLength(parts) {
  let length = 0;
  let family = 0;
  for (const part of parts) {
    const kind = /^\s/u.test(part) ? 0 : /^[\p{L}\p{N}_]/u.test(part) ? 1 : 2;
    if (family && family !== kind) break;
    family = kind;
    length += part.length;
  }
  return length;
}

export function editInput(input, key, state) {
  if (!editingKeys.includes(key)) return false;
  const text = input.value();
  const selection = input.selected_range();
  const cursor = selection.end;
  const left = clusters(text.slice(0, cursor));
  const right = clusters(text.slice(cursor));
  const previous = cursor - (left.at(-1)?.length ?? 0);
  const next = cursor + (right[0]?.length ?? 0);
  const wordLeft = cursor - wordLength(left.reverse());
  const wordRight = cursor + wordLength(right);
  const move = {
    "ctrl-b": previous, "ctrl-f": next, "ctrl-a": 0, "ctrl-e": text.length,
    "alt-b": wordLeft, "alt-f": wordRight,
  };
  if (Object.hasOwn(move, key)) {
    input.set_selected_range({ start: move[key], end: move[key] });
    return true;
  }
  const ranges = {
    "ctrl-h": [previous, cursor], "ctrl-d": [cursor, next],
    "ctrl-u": [0, cursor], "ctrl-k": [cursor, text.length],
    "ctrl-w": [wordLeft, cursor], "ctrl-backspace": [wordLeft, cursor],
    "alt-backspace": [wordLeft, cursor], "alt-d": [cursor, wordRight],
    "ctrl-y": [cursor, cursor],
  };
  const [start, end] = ranges[key];
  const insert = key === "ctrl-y" ? state.killed ?? "" : "";
  if (start === end && !insert) return true;
  if (key !== "ctrl-d" && key !== "ctrl-h" && key !== "ctrl-y") {
    state.killed = text.slice(start, end);
  }
  input.set_selected_range({ start, end });
  input.replace(insert);
  return true;
}
