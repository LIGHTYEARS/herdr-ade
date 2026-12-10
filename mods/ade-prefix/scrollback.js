import { focused, hc, home, panes, run, terminalRows, terminals } from "herdr";

const axial = {
  h: [0, -1], left: [0, -1], l: [0, 1], right: [0, 1],
  j: [1, 0], down: [1, 0], k: [-1, 0], up: [-1, 0],
};
const pages = { pageup: -1, pagedown: 1, "ctrl-b": -1, "ctrl-f": 1, "ctrl-u": -0.5, "ctrl-d": 0.5 };

function compare(a, b) {
  return a.row - b.row || a.col - b.col;
}

export class CopyMode {
  constructor(terminal) {
    this.terminal = terminal;
    this.anchor = null;
    this.line = false;
    this.query = "";
    this.message = "";
    this.startScroll = this.scroll();
    run("terminal.select", { terminal });
  }

  park() {
    this.cursor = this.position();
    if (!this.cursor) return false;
    const other = this.anchor ?? this.match?.end ?? this.cursor;
    const first = Math.min(this.cursor.row, other.row);
    const last = Math.max(this.cursor.row, other.row);
    this.parkedRows = [];
    for (let row = first; row <= last; row += 128) {
      const count = Math.min(last - row + 1, 128);
      this.parkedRows.push({ row, count, saved: this.readSelectionRows(row, count) });
    }
    return true;
  }

  readSelectionRows(row, count) {
    const rows = this.read(row, count)?.rows;
    return rows?.length === count ? JSON.stringify(rows) : null;
  }

  resume() {
    if (!this.cursor) return;
    const changed = this.parkedRows.some(({ row, count, saved }) =>
      saved === null || this.readSelectionRows(row, count) !== saved);
    this.parkedRows = [];
    if (changed) {
      this.cursor = this.anchor = this.match = null;
      this.line = false;
      this.query = "";
      this.message = "终端内容已变化，已清除旧选区";
      run("terminal.select", { terminal: this.terminal });
      return;
    }
    if (this.match && !this.anchor) {
      run("terminal.select", { terminal: this.terminal, at: this.match.start, to: this.match.end });
    } else {
      this.set(this.cursor.row, this.cursor.col);
    }
  }

  scroll() {
    return panes().find((pane) => pane.terminal === this.terminal)?.scroll;
  }

  read(from, count) {
    return terminalRows(this.terminal, from, count);
  }

  position() {
    const current = focused();
    return this.cursor ?? (current?.terminal === this.terminal ? current.selection?.end : null) ??
      terminals().find((terminal) => terminal.address === this.terminal)?.selection?.end;
  }

  cells(row) {
    let col = 0;
    return (this.read(row, 1)?.rows[0]?.cells ?? []).map((cell) => {
      const position = { text: cell.text, col };
      col += cell.wide ? 2 : 1;
      return position;
    });
  }

  label() {
    const pos = this.position();
    return [pos && ("行 " + (pos.row + 1) + " · 列 " + (pos.col + 1)),
      this.anchor && (this.line ? "整行选区" : "字符选区"), this.message].filter(Boolean).join("    ");
  }

  set(row, col) {
    const total = this.read(0, 1)?.total ?? 0;
    if (!total) return;
    row = Math.min(total - 1, Math.max(row, 0));
    const cells = this.cells(row);
    const cell = cells.findLast((cell) => cell.col <= col);
    this.cursor = { row, col: cell?.col ?? 0 };
    run("terminal.select", { terminal: this.terminal, at: this.anchor ?? this.cursor,
      to: this.cursor, mode: this.line ? "line" : "cell" });
  }

  moveWord(key, pos, total) {
    const big = key === key.toUpperCase();
    const motion = key.toLowerCase();
    const step = motion === "b" ? -1 : 1;
    const type = (text) => !text.trim() ? 0 : big || /^[\p{L}\p{N}_]/u.test(text) ? 1 : 2;
    let previous = type(this.cells(pos.row).find((cell) => cell.col === pos.col)?.text ?? "");
    let candidate = null;
    for (let row = pos.row; row >= 0 && row < total; row += step) {
      const line = this.read(row, 1)?.rows[0];
      const cells = this.cells(row);
      if (step < 0) cells.reverse();
      for (const cell of cells) {
        if (row === pos.row && (cell.col - pos.col) * step <= 0) continue;
        const current = type(cell.text);
        if (motion === "w" && current && current !== previous) return this.set(row, cell.col);
        if (motion === "b" && previous && current !== previous && candidate) return this.set(candidate.row, candidate.col);
        if (motion === "e" && previous && current !== previous && candidate) return this.set(candidate.row, candidate.col);
        previous = current;
        candidate = current ? { row, col: cell.col } : null;
      }
      if (!line?.wrapped) {
        if (motion !== "w" && candidate) return this.set(candidate.row, candidate.col);
        previous = 0;
      }
    }
    if (candidate) this.set(candidate.row, candidate.col);
  }

  paragraph(key, pos, total) {
    const step = key === "{" ? -1 : 1;
    let textSeen = this.cells(pos.row).some((cell) => cell.text.trim());
    for (let row = pos.row + step; row >= 0 && row < total; row += step) {
      const nonempty = this.cells(row).some((cell) => cell.text.trim());
      if (!nonempty && textSeen) return this.set(row, 0);
      textSeen ||= nonempty;
    }
    this.set(step < 0 ? 0 : total - 1, 0);
  }

  search(query, direction) {
    this.query = query;
    this.searchDirection = direction;
    if (query) this.find(direction);
    else {
      this.match = null;
      this.message = "";
      const pos = this.position();
      if (pos) this.set(pos.row, pos.col);
    }
  }

  find(direction) {
    const pos = this.position();
    const total = this.read(0, 1)?.total ?? 0;
    if (!pos || !total || !this.query) return;
    const sensitive = this.query !== this.query.toLowerCase();
    const normalize = (text) => sensitive ? text : text.toLowerCase();
    const query = normalize(this.query);
    let next = null;
    let wrap = null;
    let buffer = "";
    let positions = [];
    for (let first = 0; first < total; first += 128) {
      const rows = this.read(first, 128)?.rows ?? [];
      for (const [offset, row] of rows.entries()) {
        let col = 0;
        for (const cell of row.cells) {
          const value = normalize(cell.text || " ");
          buffer += value;
          for (let i = 0; i < value.length; i++) positions.push({ row: first + offset, col });
          col += cell.wide ? 2 : 1;
        }
        const finished = !row.wrapped || first + offset + 1 >= total;
        const until = finished ? buffer.trimEnd().length : Math.max(0, buffer.length - query.length + 1);
        for (let i = buffer.indexOf(query); i !== -1 && i < until && i + query.length <= (finished ? until : buffer.length); i = buffer.indexOf(query, i + 1)) {
          const start = positions[i];
          const hit = { start, end: positions[i + query.length - 1] };
          if (!wrap || direction < 0) wrap = hit;
          if ((compare(start, pos) * direction > 0) && (!next || direction < 0)) next = hit;
        }
        buffer = finished ? "" : buffer.slice(until);
        positions = finished ? [] : positions.slice(until);
        if (direction > 0 && next) break;
      }
      if (direction > 0 && next) break;
    }
    const hit = next ?? wrap;
    this.message = hit ? this.query : "找不到 " + this.query;
    if (!hit) {
      this.match = null;
      this.set(pos.row, pos.col);
      return;
    }
    this.cursor = hit.start;
    this.match = hit;
    run("terminal.select", { terminal: this.terminal, at: this.anchor ?? hit.start,
      to: this.anchor ? hit.start : hit.end, mode: this.line ? "line" : "cell" });
  }

  key(key, search) {
    if (key === "q") return true;
    if (key === "escape") {
      if (!this.anchor && !this.query) return true;
      this.anchor = this.match = null;
      this.line = false;
      this.query = this.message = "";
      if (this.position()) this.set(this.position().row, this.position().col);
      return false;
    }
    if (key === "/" || key === "?") {
      search(key === "/" ? 1 : -1);
      return false;
    }
    if (key === "n" || key === "shift-n") {
      this.find(this.searchDirection * (key === "n" ? 1 : -1));
      return false;
    }
    const pos = this.position();
    if (!pos) return false;
    if (key === "y" || key === "enter") {
      if (focused()?.terminal === this.terminal && (this.anchor || this.match)) run("terminal.copy");
      return true;
    }
    this.match = null;
    const total = this.read(0, 1)?.total ?? 0;
    if (["v", "shift-v", "space"].includes(key)) {
      this.anchor = pos;
      this.line = key === "shift-v";
      this.set(pos.row, pos.col);
    } else if (axial[key]) {
      const [dy, dx] = axial[key];
      const cols = this.cells(pos.row);
      const col = dx < 0 ? cols.findLast((cell) => cell.col < pos.col)?.col
        : dx > 0 ? cols.find((cell) => cell.col > pos.col)?.col : pos.col;
      this.set(pos.row + dy, col ?? pos.col);
    } else if (pages[key]) {
      this.set(pos.row + Math.trunc((this.scroll()?.len ?? 20) * pages[key]), pos.col);
    } else if (key === "g" || key === "shift-g") {
      this.set(key === "g" ? 0 : total - 1, pos.col);
    } else if (["$", "^", "0", "home", "end"].includes(key)) {
      const content = this.cells(pos.row).filter(({ text }) => text.trim());
      const col = key === "^" ? content[0]?.col : key === "$" || key === "end" ? content.at(-1)?.col : 0;
      this.set(pos.row, col ?? 0);
    } else if (/^(shift-)?[wbe]$/.test(key)) {
      this.moveWord(key.length === 1 ? key : key.at(-1).toUpperCase(), pos, total);
    } else if (key === "{" || key === "}") {
      this.paragraph(key, pos, total);
    }
    return false;
  }

  close() {
    try {
      run("terminal.clear_selection", { terminal: this.terminal });
      run("terminal.scroll", { terminal: this.terminal, to: "bottom" });
      if (this.startScroll?.from_bottom) run("terminal.scroll", {
        terminal: this.terminal, lines: -this.startScroll.from_bottom,
      });
    } catch {
      // The terminal can disappear while the overlay is open.
    }
  }
}

export async function editHistory(terminal, cx) {
  // The editor runs locally. Only the address travels as an argument.
  const script = [
    'scratch=$(mktemp "${TMPDIR:-/tmp}/herdr-ade-history.XXXXXXXX") || exit 1',
    "trap '/usr/bin/unlink \"$scratch\"' EXIT",
    "trap 'exit 129' HUP",
    "trap 'exit 130' INT",
    "trap 'exit 143' TERM",
    '"$1" read "$2" --lines 10000 > "$scratch" || exit 1',
    '${VISUAL:-${EDITOR:-vi}} "$scratch"',
  ].join("\n");
  const editor = await hc(["run", "--bg", "--json", "--rm", "--no-parent", "--",
    "/bin/sh", "-c", script, "ade-history", home() + "/.local/bin/hc", terminal]);
  if (editor.code !== 0) throw Error(editor.stderr.trim() || "无法启动编辑器");
  const started = JSON.parse(editor.stdout);
  if (typeof started.address !== "string") throw Error("herdr-core 未返回编辑器终端地址");
  // The core can acknowledge the new terminal before the App can open it.
  for (let attempt = 0; attempt < 30; attempt++) {
    if (terminals().some((entry) => entry.address === started.address && entry.state === "live")) {
      return started.address;
    }
    await new Promise((resolve) => cx.timer.after(50, resolve));
  }
  throw Error("编辑器已启动，但 App 未及时收到终端 " + started.address);
}
