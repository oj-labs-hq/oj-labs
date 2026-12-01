// Minimal ANSI SGR → HTML converter for rendering real CLI output in screenshots.
// Supports the codes picocolors emits: reset, bold, dim, italic, underline, 8/16 colours.

const COLORS = {
  30: "#78716c",
  31: "#f87171",
  32: "#4ade80",
  33: "#fbbf24",
  34: "#60a5fa",
  35: "#c084fc",
  36: "#2dd4bf",
  37: "#e7e5e4",
  90: "#78716c",
  91: "#fca5a5",
  92: "#86efac",
  93: "#fde68a",
  94: "#93c5fd",
  95: "#d8b4fe",
  96: "#5eead4",
  97: "#fafaf9",
};

const escapeHtml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function ansiToHtml(input) {
  const state = { bold: false, dim: false, italic: false, underline: false, color: undefined };
  let out = "";
  let open = false;
  const style = () => {
    const css = [];
    if (state.color) css.push(`color:${state.color}`);
    if (state.bold) css.push("font-weight:700");
    if (state.dim) css.push("opacity:.6");
    if (state.italic) css.push("font-style:italic");
    if (state.underline) css.push("text-decoration:underline");
    return css.join(";");
  };

  const parts = input.split(/(\u001b\[[0-9;]*m)/);
  for (const part of parts) {
    const m = /^\u001b\[([0-9;]*)m$/.exec(part);
    if (!m) {
      out += escapeHtml(part);
      continue;
    }
    for (const code of (m[1] || "0").split(";").map(Number)) {
      if (code === 0)
        Object.assign(state, {
          bold: false,
          dim: false,
          italic: false,
          underline: false,
          color: undefined,
        });
      else if (code === 1) state.bold = true;
      else if (code === 2) state.dim = true;
      else if (code === 3) state.italic = true;
      else if (code === 4) state.underline = true;
      else if (code === 22) state.bold = state.dim = false;
      else if (code === 23) state.italic = false;
      else if (code === 24) state.underline = false;
      else if (code === 39) state.color = undefined;
      else if (COLORS[code]) state.color = COLORS[code];
    }
    if (open) out += "</span>";
    const css = style();
    open = css.length > 0;
    if (open) out += `<span style="${css}">`;
  }
  if (open) out += "</span>";
  return out;
}
