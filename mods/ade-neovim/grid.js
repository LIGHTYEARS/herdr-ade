// The single Neovim linegrid already contains splits, folds, cmdline and plugin floats.
const blank = [" ", 0];
const hex = (value, fallback) => value == null || value < 0 ? fallback
  : "#" + value.toString(16).padStart(6, "0");

export class Screen {
  rows = [];
  colors = new Map();
  cursor = [0, 0];
  fg = "#dddddd";
  bg = "#171820";
  shape = "block";
  modes = [];

  update(batch) {
    let flush = false;
    for (const [event, ...updates] of batch) {
      for (const args of updates) {
        const [id, a, b, c, d, dy, dx] = args;
        if (event === "flush") flush = true;
        else if (event === "default_colors_set") {
          this.fg = hex(id, this.fg);
          this.bg = hex(a, this.bg);
        } else if (event === "hl_attr_define") this.colors.set(id, a);
        else if (event === "mode_info_set") this.modes = a;
        else if (event === "mode_change") this.shape = this.modes[a]?.cursor_shape ?? "block";
        else if (id === 1) {
          if (event === "grid_resize") {
            const old = this.rows;
            this.rows = Array.from({length: b}, (_, y) =>
              Array.from({length: a}, (_, x) => old[y]?.[x] ?? blank));
          } else if (event === "grid_clear") {
            for (const row of this.rows) row.fill(blank);
          } else if (event === "grid_cursor_goto") this.cursor = [a, b];
          else if (event === "grid_line") {
            let x = b, highlight = 0;
            for (const [text, attr, repeat = 1] of c) {
              highlight = attr ?? highlight;
              this.rows[a].fill([text, highlight], x, x + repeat);
              x += repeat;
            }
          } else if (event === "grid_scroll") {
            const old = this.rows.slice(a, b).map(row => row.slice(c, d));
            for (let y = a; y < b; y++) {
              for (let x = c; x < d; x++) this.rows[y][x] = old[y - a + dy]?.[x - c + dx] ?? blank;
            }
          }
        }
      }
    }
    return flush;
  }

  runs(row) {
    const runs = [];
    for (let x = 0; x < row.length;) {
      const [ch, id] = row[x];
      const wide = row[x + 1]?.[0] === "";
      const last = runs[runs.length - 1];
      if (!wide && last && !last.wide && last.id === id) {
        last.text += ch;
        last.width++;
      } else {
        const attr = this.colors.get(id) ?? {};
        let fg = hex(attr.foreground, this.fg), bg = hex(attr.background, this.bg);
        if (attr.reverse || attr.standout) [fg, bg] = [bg, fg];
        runs.push({ id, x, text: ch, width: wide ? 2 : 1, wide, fg, bg, bold: attr.bold });
      }
      x += wide ? 2 : 1;
    }
    return runs;
  }
}
