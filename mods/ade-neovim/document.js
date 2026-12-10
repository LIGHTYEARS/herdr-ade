import { Editor, EditorState } from "gpui-base";

// Neovim and GPUI exchange UTF-16 positions. Native state owns text layout,
// hit testing, scrolling and syntax highlighting; Neovim owns edits and undo.
export class Document {
  constructor(spec, options) {
    this.state = EditorState.new({ ...options, language: spec.ft, readonly: true,
      folding: false, soft_wrap: false, line_numbers: spec.first === 1, tab_size: spec.tabsize });
  }

  update(spec, patch, mode) {
    if (this.spec && this.spec.tabsize !== spec.tabsize) this.state.set_tab_size(spec.tabsize);
    this.spec = spec;
    if (patch) {
      if (patch.from == null) this.lines = patch.lines;
      else this.lines = this.lines.slice(0, patch.from).concat(patch.lines, this.lines.slice(patch.from + patch.remove));
      this.offsets = [];
      let offset = 0;
      for (const text of this.lines) { this.offsets.push(offset); offset += text.length + 1; }
      this.state.set_value(this.lines.join("\n"));
    }
    const offset = ([row, col]) => {
      const index = Math.max(0, Math.min(this.lines.length - 1, row - spec.first));
      return this.offsets[index] + Math.min(col, this.lines[index].length);
    };
    const a = offset(spec.anchor || spec.cursor), b = offset(spec.cursor);
    let start = Math.min(a, b), end = Math.max(a, b);
    if (mode === "V" && spec.anchor) {
      const r1 = Math.min(spec.cursor[0], spec.anchor[0]) - spec.first;
      const r2 = Math.max(spec.cursor[0], spec.anchor[0]) - spec.first;
      start = this.offsets[Math.max(r1, 0)];
      end = this.offsets[r2 + 1] ?? (this.offsets.at(-1) + this.lines.at(-1).length);
    } else if (mode && !mode.startsWith("i") && !mode.startsWith("R")) {
      const row = (a > b && spec.anchor ? spec.anchor : spec.cursor)[0] - spec.first;
      const ch = this.lines[row]?.codePointAt(end - this.offsets[row]);
      if (ch != null) end += ch > 0xffff ? 2 : 1;
    }
    if (patch || start !== this.start || end !== this.end) this.state.set_selected_range({ start, end });
    this.start = start;
    this.end = end;
  }

  hit() {
    const pos = this.state.selected_range().end;
    let lo = 0, hi = this.offsets.length;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >> 1;
      if (this.offsets[mid] <= pos) lo = mid;
      else hi = mid;
    }
    return {type: "cursor", win: this.spec.win, buf: this.spec.buf, tick: this.spec.tick,
      row: this.spec.first + lo, col: pos - this.offsets[lo]};
  }

  element() { return Editor.new(this.state).size_full(); }
  release() { this.state.release(); }
}
