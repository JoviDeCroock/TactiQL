/**
 * Every command the docs and the CLI print runs the project's own `nogql` (and `tsc`) in a form that
 * never downloads a package. The unscoped npm names `nogql` and `tsc` belong to unrelated packages: plain
 * `npx nogql`, where @nogql/cli is not installed (another folder, before the install, a CI job that
 * skipped it), fetches that package and runs it. `npx --no --` and `npm exec --no --` refuse, as
 * `pnpm exec`, `yarn` and `bunx --no-install` do; a `dlx` always downloads. A sentence that warns against
 * the plain form ("Never plain `npx nogql`") is not a command.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

function files(directory: string, extensions: RegExp): string[] {
  return readdirSync(join(repo, directory)).flatMap((name) => {
    const path = join(directory, name);
    if (name === 'node_modules' || name.startsWith('.')) return [];
    return statSync(join(repo, path)).isDirectory() ? files(path, extensions) : extensions.test(name) ? [path] : [];
  });
}

const RUNNER = /\b(npx|npm exec|bunx|pnpm dlx|yarn dlx)((?:\s+-[\w-]*)*)\s+(nogql|tsc)\b/g;

/** The commands in a text that may download nogql or tsc, with where they start. */
function found(text: string): { command: string; index: number }[] {
  return [...text.matchAll(RUNNER)].flatMap((match) => {
    const [command, runner, flags] = match as unknown as [string, string, string];
    const refuses = runner === 'bunx' ? /--no-install\b/.test(flags) : runner === 'npx' || runner === 'npm exec' ? /\s--no\s+--$/.test(flags) : false;
    const warning = /plain\W{0,2}$/.test(text.slice(Math.max(0, match.index! - 8), match.index));
    return refuses || warning ? [] : [{ command, index: match.index! }];
  });
}

/** `file:line: command` for each command of a file that may download nogql or tsc. */
function downloads(file: string): string[] {
  const text = readFileSync(join(repo, file), 'utf8');
  return found(text).map(({ command, index }) => `${file}:${text.slice(0, index).split('\n').length}: ${command}`);
}

const DOCS = [
  'README.md',
  'CONTRIBUTING.md',
  ...files('docs', /\.(md|tsx?)$/),
  'packages/cli/agents.md',
  ...files('packages/cli/topics', /\.md$/),
  ...readdirSync(join(repo, 'packages')).map((name) => `packages/${name}/README.md`),
  ...readdirSync(join(repo, 'examples')).map((name) => `examples/${name}/README.md`),
].filter((file) => { try { return statSync(join(repo, file)).isFile(); } catch { return false; } });

// What the CLI prints is written in its sources and in the diagnostics' registry (help, recipes).
const OUTPUT = [...files('packages/cli/src', /\.ts$/), 'packages/compiler/src/diagnostics.ts'];

/**
 * skills/ is the owner's: what it has today, reported instead of edited. A line fixed there comes off
 * this list; a new one fails.
 */
const SKILLS_TODAY = [
  'skills/nogql-diagnose/SKILL.md:10: npx nogql',
  'skills/nogql-diagnose/SKILL.md:10: npx nogql',
  'skills/nogql-diagnose/SKILL.md:11: npx nogql',
  'skills/nogql-diagnose/SKILL.md:12: npx nogql',
  'skills/nogql-diagnose/SKILL.md:13: npx nogql',
  'skills/nogql-mutation/SKILL.md:15: npx nogql',
  'skills/nogql-mutation/SKILL.md:15: npx nogql',
  'skills/nogql-mutation/SKILL.md:15: npx nogql',
  'skills/nogql-pagination/SKILL.md:23: npx nogql',
  'skills/nogql-query/SKILL.md:16: npx nogql',
  'skills/nogql-query/SKILL.md:16: npx nogql',
  'skills/nogql-query/SKILL.md:16: npx nogql',
  'skills/nogql-query/SKILL.md:16: npx nogql',
  'skills/nogql-query/SKILL.md:8: npx nogql',
  'skills/nogql-server/SKILL.md:12: npx nogql',
  'skills/nogql-server/SKILL.md:13: npx nogql',
  'skills/nogql-setup/SKILL.md:19: npx nogql',
  'skills/nogql-setup/SKILL.md:23: npx nogql',
  'skills/nogql-setup/SKILL.md:23: npx nogql',
  'skills/nogql-setup/SKILL.md:26: npx nogql',
  'skills/nogql-test/SKILL.md:16: npx nogql',
  'skills/nogql-test/SKILL.md:8: npx nogql',
];

describe('commands that run nogql or tsc', () => {
  it('in the docs, the agents guide and the READMEs never download a package', () => {
    expect(DOCS.length).toBeGreaterThan(20);
    expect(DOCS.flatMap(downloads)).toEqual([]);
  });

  it("in what the CLI prints never download a package", () => {
    expect(OUTPUT.flatMap(downloads)).toEqual([]);
  });

  it('in skills/ are the ones listed (the owner edits skills/)', () => {
    expect(files('skills', /\.md$/).flatMap(downloads).sort()).toEqual([...SKILLS_TODAY].sort());
  });

  it('are recognized: the plain forms and a dlx are found, the refusing forms and a warning are not', () => {
    const sample = (text: string) => found(text).map(({ command }) => command);
    expect(sample('run `npx nogql check`')).toEqual(['npx nogql']);
    expect(sample('npx -y nogql init')).toEqual(['npx -y nogql']);
    expect(sample('npm exec nogql')).toEqual(['npm exec nogql']);
    expect(sample('pnpm dlx nogql init')).toEqual(['pnpm dlx nogql']);
    expect(sample('bunx tsc -p .')).toEqual(['bunx tsc']);
    expect(sample('npx --no -- nogql check && npm exec --no -- tsc && bunx --no-install nogql && pnpm exec nogql')).toEqual([]);
    expect(sample('Never plain `npx nogql`: it downloads')).toEqual([]);
  });
});
