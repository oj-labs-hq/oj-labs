import pc from "picocolors";

/**
 * Terminal formatting helpers. Colour follows the usual conventions: `NO_COLOR` disables it,
 * `FORCE_COLOR` enables it, otherwise it is on only for TTYs. picocolors already implements
 * this detection; `createColors` lets callers override it (e.g. `--no-color`).
 */
export type Colors = ReturnType<typeof pc.createColors>;

export function colors(enabled?: boolean): Colors {
  return pc.createColors(enabled ?? pc.isColorSupported);
}

export const symbols = {
  ok: "✔",
  fail: "✖",
  warn: "▲",
  info: "●",
  arrow: "›",
  dot: "·",
} as const;

// ANSI escape sequences — needed to measure visible width of coloured strings.

const ANSI = /\u001b\[[0-9;]*m/g;

export function stripAnsi(input: string): string {
  return input.replace(ANSI, "");
}

export function visibleWidth(input: string): number {
  return [...stripAnsi(input)].length;
}

export function padEnd(input: string, width: number): string {
  const w = visibleWidth(input);
  return w >= width ? input : input + " ".repeat(width - w);
}

export function padStart(input: string, width: number): string {
  const w = visibleWidth(input);
  return w >= width ? input : " ".repeat(width - w) + input;
}

export interface TableOptions {
  /** Gap between columns. */
  gap?: number;
  /** Column alignment, defaults to left. */
  align?: Array<"left" | "right">;
}

/** Renders rows as an aligned, borderless table. Handles ANSI-coloured cells. */
export function table(rows: string[][], options: TableOptions = {}): string {
  const gap = " ".repeat(options.gap ?? 2);
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, visibleWidth(cell));
    });
  }
  return rows
    .map((row) =>
      row
        .map((cell, i) => {
          const isLast = i === row.length - 1;
          if (options.align?.[i] === "right") return padStart(cell, widths[i] ?? 0);
          return isLast ? cell : padEnd(cell, widths[i] ?? 0);
        })
        .join(gap)
        .trimEnd(),
    )
    .join("\n");
}

/** Word-wraps plain text to `width`, indenting continuation lines. */
export function wrap(text: string, width: number, indent = ""): string {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (line.length > 0 && visibleWidth(line) + 1 + visibleWidth(word) > width) {
      lines.push(line);
      line = word;
    } else {
      line = line.length > 0 ? `${line} ${word}` : word;
    }
  }
  if (line) lines.push(line);
  return lines.map((l, i) => (i === 0 ? l : indent + l)).join("\n");
}

/** A product heading used by every OJ Labs CLI so output looks consistent across tools. */
export function heading(c: Colors, product: string, subtitle?: string): string {
  const title = c.bold(product);
  return subtitle ? `${title} ${c.dim(subtitle)}` : title;
}

export function formatDuration(ms: number): string {
  if (ms < 1) return `${ms.toFixed(2)}ms`;
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function truncate(input: string, max: number): string {
  if (input.length <= max) return input;
  return `${input.slice(0, Math.max(0, max - 1))}…`;
}
