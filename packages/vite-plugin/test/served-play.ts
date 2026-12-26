/**
 * Plays a scenario of `served-scenarios.ts` against a running tool: after each edit, what it serves,
 * the manifest it writes and its operations snapshot must become what a cold build of the files on disk
 * makes (`served-reference.ts`), and stay so.
 */
import type { BuildMode } from '@tactiql/compiler';
import { join } from 'node:path';
import { lookUntil } from '../../../vitest.shared.ts';
import {
  type Cold,
  cold,
  differences,
  digestOfCold,
  manifestDifferences,
  type Served,
  snapshotDifferences,
  stamps,
} from './served-reference.ts';
import type { Scenario, StepOptions } from './served-scenarios.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Looks with `check` every 200 ms until it returns no differences, or `timeout` ms and `timeout /
 * 200` looks have passed (`lookUntil`); returns the last ones.
 */
export async function settle(check: () => Promise<string[]>, timeout = 40_000): Promise<string[]> {
  return lookUntil(check, (lines) => !lines.length, { timeout, every: 200 });
}

/** A running dev server or watcher, as the scenarios see it. */
export interface Live {
  /** What it serves now, by module (see `Served`); undefined while it is building. */
  served(): Promise<Served | undefined>;
  /**
   * The manifest it last wrote, for a tool that writes one; null when its last build
   * failed (a build that fails writes none: an import that does not resolve yet).
   */
  manifest?(): string | undefined | null;
  /** The operations snapshot it last wrote, for a tool that keeps one (undefined: none yet). */
  snapshot?(): string | undefined;
  /** Waits until an edit will be seen (a watcher that starts watching late). */
  ready?(): Promise<void>;
  /**
   * Keeps these files (absolute) from the tool's watcher from now on (see
   * `StepOptions.unreported`); a tool that is only told (esbuild's `rebuild()`) is not told.
   */
  hide?(files: readonly string[]): void;
  /** How many changes its watcher reported so far, for a tool that watches. */
  reports?(): number;
  /** After an edit of these files (from the root): builds again, for a tool that is told to (esbuild's `rebuild()`). */
  after?(files: readonly string[]): Promise<void>;
  close(): Promise<void>;
}

/**
 * Plays a scenario against a running tool: after each edit, what it serves (and the
 * manifest it writes) must become what a cold build of the files on disk compiles, and
 * stay so. Returns the differences that remained, by step.
 */
export async function play(scenario: Scenario, root: string, live: Live, mode: BuildMode): Promise<string[]> {
  const failures: string[] = [];
  /** The cold build of the last step whose sources build. */
  let last: Cold | undefined;
  const check = (keepsLast: boolean, only?: readonly string[]) => async (): Promise<string[]> => {
    const reference = keepsLast && last ? last : await cold(root, mode);
    let served = await live.served();
    if (!served) return ['(still building)'];
    if (only) served = new Map([...served].filter(([file]) => only.includes(file)));
    const lines = differences(served, reference);
    const failed = [...reference.modules.values()].some((text) => /^(ERROR|THROWS)/.test(text));
    const written = live.manifest?.();
    if (written !== null && live.manifest && !failed) lines.push(...manifestDifferences(written, reference.manifest));
    if (live.snapshot && reference.snapshot !== undefined && !failed)
      lines.push(...snapshotDifferences(live.snapshot(), reference.snapshot));
    return lines;
  };
  const step = async (label: string, options: StepOptions = {}, reportsBefore?: number) => {
    const keepsLast = !!options.keepsLast;
    const compare = check(keepsLast, options.only);
    // Only watchers can deliver another build after the first matching one.
    let lines = live.reports ? await settle(compare) : await compare();
    if (live.reports && !lines.length) {
      await sleep(400);
      lines = await settle(compare);
    }
    if (!keepsLast) {
      const now = await cold(root, mode);
      // A step that changes nothing would test nothing.
      if (last && !options.same && digestOfCold(now) === digestOfCold(last))
        lines.push('(the step changes nothing a cold build compiles)');
      last = now;
    }
    // How many changes the watcher reported: whether two saves landed in one poll round.
    const reports =
      reportsBefore === undefined || !live.reports
        ? ''
        : ` (the watcher reported ${live.reports() - reportsBefore} changes)`;
    if (lines.length) failures.push(`${scenario.name} / ${label}${reports}:\n    ${lines.join('\n    ')}`);
  };
  await step('(start)');
  for (const [label, apply, options] of scenario.steps) {
    await live.ready?.();
    if (options?.unreported) live.hide?.(options.unreported.map((file) => join(root, file)));
    const reportsBefore = live.reports?.();
    const before = stamps(root);
    await apply(root);
    const after = stamps(root);
    // The tool is not told of an unreported step: what it serves is not compared.
    if (options?.unreported) continue;
    await live.after?.(
      [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file)),
    );
    await step(label, options, reportsBefore);
    // What a watcher serves stayed behind: said now, with what it reported, before the test's own limit ends it.
    if (live.reports && failures.length) break;
  }
  return failures;
}
