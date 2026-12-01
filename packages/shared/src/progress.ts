const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export interface Spinner {
  update(text: string): void;
  stop(finalText?: string): void;
}

/**
 * A minimal stderr spinner. It renders only on interactive terminals; in CI, pipes or quiet
 * mode it is a no-op so logs stay clean and stdout remains machine-readable.
 */
export function createSpinner(
  options: { enabled?: boolean; stream?: NodeJS.WriteStream } = {},
): Spinner {
  const stream = options.stream ?? process.stderr;
  const enabled = (options.enabled ?? true) && Boolean(stream.isTTY) && !process.env.CI;
  if (!enabled) return { update: () => {}, stop: () => {} };

  let text = "";
  let frame = 0;
  const render = () => {
    stream.write(`\r\x1b[2K${FRAMES[frame++ % FRAMES.length]} ${text}`);
  };
  const timer = setInterval(render, 80);
  timer.unref?.();
  return {
    update(next) {
      text = next;
      render();
    },
    stop(finalText) {
      clearInterval(timer);
      stream.write("\r\x1b[2K");
      if (finalText) stream.write(`${finalText}\n`);
    },
  };
}
