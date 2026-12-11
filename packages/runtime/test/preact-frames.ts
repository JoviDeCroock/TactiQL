/**
 * Preact's frames, owned by the test run (a setup file of the root config: every test file
 * gets it). preact/hooks runs passive effects and unmount cleanups after a frame: through
 * `options.requestAnimationFrame` when one is set, else through a 35 ms timer and a task
 * that nothing can cancel. A test's last frame (the cleanups of its unmount) then ran
 * inside the next test and ran that test's effects before it painted (feed-overlap: a
 * feed's subscriptions open before `loadMore()`, which then sent a request at once).
 *
 * Here a frame runs on the next task, and after each test the frames still to run run at
 * once: nothing of a test outlives it. A test that paints itself (`view.frames()`) sets a
 * function of its own and puts this one back.
 */
import { options } from 'preact';
import { afterEach } from 'vitest';

const frames: (() => void)[] = [];
let task: ReturnType<typeof setTimeout> | undefined;

/** Runs the frames asked for, and those they ask for in turn. */
function run(): void {
  if (task !== undefined) clearTimeout(task);
  task = undefined;
  while (frames.length) frames.shift()!();
  if (task !== undefined) clearTimeout(task);
  task = undefined;
}

export function frame(callback: () => void): void {
  frames.push(callback);
  task ??= setTimeout(run);
}

/**
 * Resolves once the frames asked for by now have run, and a task after: a mount's effects
 * ran, Preact's after its frame, React's in a task after its commit.
 */
export const painted = () => new Promise<void>((resolve) => frame(() => void setTimeout(resolve)));

options.requestAnimationFrame = frame;
afterEach(() => {
  // A test that held frames and did not put this function back: its frames are its own.
  options.requestAnimationFrame = frame;
  run();
});
