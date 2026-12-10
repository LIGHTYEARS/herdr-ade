import { Editor, EditorState } from "gpui-base";

// Keep a Unicode character intact when a text service replaces one emoji with
// another whose UTF-16 representation shares the same leading surrogate.
function boundary(text, offset) {
  const unit = text.charCodeAt(offset);
  return unit >= 0xdc00 && unit <= 0xdfff ? offset - 1 : offset;
}

function replacement(before, after, caret) {
  let start = 0, oldEnd = before.length, newEnd = after.length;
  while (start < Math.min(oldEnd, newEnd, caret) && before[start] === after[start]) start++;
  start = boundary(before, start);
  while (oldEnd > start && newEnd > Math.max(start, caret) && before[oldEnd - 1] === after[newEnd - 1]) {
    oldEnd--; newEnd--;
  }
  if (boundary(before, oldEnd) !== oldEnd) { oldEnd++; newEnd++; }
  return { start, end: oldEnd, text: after.slice(start, newEnd) };
}

let compositionSequence = 0;

export class Document {
  constructor(spec, options, commit) {
    this.options = { ...options, language: spec.ft, folding: false, soft_wrap: false,
      line_numbers: spec.first === 1, tab_size: spec.tabsize };
    this.commit = commit;
    this.nativeText = "";
  }

  createState(editable) {
    this.state?.release();
    this.editable = editable;
    const state = EditorState.new({ ...this.options, readonly: !editable });
    this.state = state;
    if (!editable) return;
    // Native preedit changes the displayed text but is deliberately silent.
    // Only the GPUI Change after the platform commits text reaches Neovim.
    state.on("change", () => {
      if (state !== this.state || !this.spec) return;
      const before = this.nativeText, after = state.value();
      if (before === after) return;
      const caret = state.selected_range().end;
      const edit = replacement(before, after, caret);
      this.nativeText = after;
      const atCursor = edit.start === edit.end && edit.start === this.nativeCaret;
      this.nativeCaret = caret;
      const {win, buf, tick} = this.spec;
      this.pending = ++compositionSequence;
      const action = {type:"composition", win, buf, tick, atCursor, text:edit.text, seq:this.pending};
      if (!atCursor) {
        action.from = this.position(edit.start, before);
        action.to = this.position(edit.end, before);
        action.old = before.slice(edit.start, edit.end);
      }
      this.commit(action);
    });
  }

  position(offset, text) {
    const head = text.slice(0, offset);
    const rows = head.split("\n");
    return [this.spec.first + rows.length - 1, rows.at(-1).length];
  }

  update(spec, patch, mode) {
    const editable = /^[iR]/.test(mode);
    const rebuilt = editable !== this.editable;
    if (rebuilt) this.createState(editable);
    if (this.options.tab_size !== spec.tabsize) {
      this.options.tab_size = spec.tabsize;
      this.state.set_tab_size(spec.tabsize);
    }
    if (rebuilt || this.spec?.buf !== spec.buf) this.pending = 0;
    this.spec = spec;
    if (patch) {
      if (patch.from == null) this.lines = patch.lines;
      else this.lines = this.lines.slice(0, patch.from).concat(patch.lines, this.lines.slice(patch.from + patch.remove));
      this.offsets = [];
      let offset = 0;
      for (const line of this.lines) { this.offsets.push(offset); offset += line.length + 1; }
    }
    // Merge every backend patch into the mirror. Until the most recent native
    // edit is acknowledged, keep GPUI's newer content and composition intact.
    if (this.pending && this.pending > (spec.compositionAck || 0)) return;
    const acknowledged = !!this.pending;
    this.pending = 0;
    // Replacing the entire native value also clears marked text and scrolls
    // to the top. Keep it intact when Neovim acknowledges a matching edit.
    let replaced = rebuilt;
    if (rebuilt || patch || acknowledged) {
      const value = this.lines.join("\n");
      replaced = rebuilt || value !== this.nativeText;
      if (replaced) this.state.set_value(value);
      this.nativeText = value;
    }
    const offset = ([row, col]) => {
      const index = Math.max(0, Math.min(this.lines.length - 1, row - spec.first));
      return this.offsets[index] + Math.min(col, this.lines[index].length);
    };
    const a = offset(spec.anchor || spec.cursor), b = offset(spec.cursor);
    if (mode === "\x16" && spec.block?.length && this.state.set_selected_ranges) {
      const ranges = spec.block.map(([row, first, last]) => ({
        start: offset([row, first]), end: offset([row, last])
      }));
      if (spec.cursor[0] > spec.anchor[0]) ranges.reverse();
      const key = JSON.stringify(ranges);
      if (rebuilt || patch || key !== this.block) this.state.set_selected_ranges(ranges);
      this.block = key;
      this.start = this.end = null;
      this.nativeCaret = b;
      return;
    }
    this.block = null;
    // The stock host can only mark one range. In block mode keep that mark
    // on the active character instead of painting unrelated intervening text.
    let start = mode === "\x16" ? b : Math.min(a, b);
    let end = mode === "\x16" ? b : Math.max(a, b);
    if (mode === "V" && spec.anchor) {
      const r1 = Math.min(spec.cursor[0], spec.anchor[0]) - spec.first;
      const r2 = Math.max(spec.cursor[0], spec.anchor[0]) - spec.first;
      start = this.offsets[Math.max(r1, 0)];
      end = this.offsets[r2 + 1] ?? (this.offsets.at(-1) + this.lines.at(-1).length);
    } else if (mode && !editable) {
      const row = (mode !== "\x16" && a > b && spec.anchor ? spec.anchor : spec.cursor)[0] - spec.first;
      const ch = this.lines[row]?.codePointAt(end - this.offsets[row]);
      if (ch != null) end += ch > 0xffff ? 2 : 1;
    }
    if (replaced || (editable ? b !== this.nativeCaret : start !== this.start || end !== this.end)) {
      this.state.set_selected_range({ start, end });
      this.nativeCaret = b;
    }
    this.start = start;
    this.end = end;
  }

  hit() {
    const [row,col] = this.position(this.state.selected_range().end, this.nativeText);
    return {type:"cursor", win:this.spec.win, buf:this.spec.buf, tick:this.spec.tick, row, col};
  }

  element() { return Editor.new(this.state).size_full(); }
  release() { this.state?.release(); this.state = null; }
}
