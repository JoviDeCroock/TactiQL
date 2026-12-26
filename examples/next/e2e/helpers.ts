/** What both end-to-end tests of this example use; importing it changes nothing (`next/harness.ts` heals what an earlier run left). */
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import type { BrowserPage } from 'happy-dom';
import { lookUntil } from '../../../vitest.shared';

/** A process and everything it started, deepest first (Next.js's server and its workers run under `next`). */
export function treeOf(pid: number): number[] {
  const children = new Map<number, number[]>();
  for (const line of execFileSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).trim().split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number);
    children.set(parent!, [...(children.get(parent!) ?? []), child!]);
  }
  const all = [pid];
  for (let index = 0; index < all.length; index++) all.push(...(children.get(all[index]!) ?? []));
  return all.reverse();
}

export const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * A port the system has free now (an ephemeral one, as `listen(0)` picks): not a fixed range,
 * which the e2e runs of other checkouts on the same machine use too. Taken between the check
 * and the server's start, `serve` of `next/harness.ts` starts again on another.
 */
export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, () => {
      const { port } = server.address() as { port: number };
      server.close(() => resolve(port));
    });
  });
}

/**
 * Waits for a check of what this process holds (the page happy-dom runs here, a child's output or
 * exit, a file): `lookUntil`'s rule, a look every 100 ms, given up only after `timeout` ms and
 * `timeout / 100` looks, so a stall of this process does not use up the wait of the page's work.
 */
export async function until(check: () => boolean, timeout: number, describe: () => string = () => ''): Promise<void> {
  const passed = (): boolean => {
    try {
      return check();
    } catch {
      return false;
    }
  };
  if (!(await lookUntil(passed, (seen) => seen, { timeout, every: 100 }))) throw new Error(`Timed out. ${describe()}`);
}

/**
 * Waits for an answer of the server, on the clock: each look is a request the server answers, which
 * can take seconds while it compiles, so a count of looks would stretch the wait as much; and the
 * work waited for is the server's, in its own process, while a look still comes after any stall of
 * this one before the wait ends.
 */
export async function untilAnswered(check: () => Promise<boolean>, timeout: number, describe: () => string = () => ''): Promise<void> {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      if (await check()) return;
    } catch {}
    if (Date.now() > deadline) throw new Error(`Timed out. ${describe()}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** React attaches its fiber to elements it hydrated. */
export function isHydrated(element: object | null): boolean {
  return !!element && Object.keys(element).some((key) => key.startsWith('__reactFiber'));
}

export const $ = (page: BrowserPage, selector: string) => page.mainFrame.document.querySelector(selector);
export const text = (page: BrowserPage, selector: string) => $(page, selector)?.textContent ?? null;
export const click = (page: BrowserPage, selector: string) => ($(page, selector) as unknown as { click(): void }).click();
