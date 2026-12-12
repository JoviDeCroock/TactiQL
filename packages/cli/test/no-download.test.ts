/**
 * Every command the docs and the CLI print runs the project's own `tactiql` (and `tsc`) in a form that
 * never downloads a package. The unscoped npm names `tactiql` and `tsc` belong to unrelated packages: plain
 * `npx tactiql`, where @tactiql/cli is not installed (another folder, before the install, a CI job that
 * skipped it), fetches that package and runs it. `npx --no --` and `npm exec --no --` refuse, as
 * `pnpm exec`, `yarn` and `bunx --no-install` do; a `dlx` always downloads. A sentence that warns against
 * the plain form ("Never plain `npx tactiql`") is not a command.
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

const RUNNER = /\b(npx|npm exec|bunx|pnpm dlx|yarn dlx)((?:\s+-[\w-]*)*)\s+(tactiql|tsc)\b/g;

/** The commands in a text that may download tactiql or tsc, with where they start. */
function found(text: string): { command: string; index: number }[] {
  return [...text.matchAll(RUNNER)].flatMap((match) => {
    const [command, runner, flags] = match as unknown as [string, string, string];
    const refuses = runner === 'bunx' ? /--no-install\b/.test(flags) : runner === 'npx' || runner === 'npm exec' ? /\s--no\s+--$/.test(flags) : false;
    const warning = /plain\W{0,2}$/.test(text.slice(Math.max(0, match.index! - 8), match.index));
    return refuses || warning ? [] : [{ command, index: match.index! }];
  });
}

/** `file:line: command` for each command of a file that may download tactiql or tsc. */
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
 * skills/ is the owner's: what it has today is counted per file instead of edited. A line fixed there
 * passes (the count only has to stay at or under today's); a new plain command fails.
 */
const SKILLS_TODAY: Record<string, number> = {
  'skills/tactiql-diagnose/SKILL.md': 5,
  'skills/tactiql-mutation/SKILL.md': 3,
  'skills/tactiql-pagination/SKILL.md': 1,
  'skills/tactiql-query/SKILL.md': 5,
  'skills/tactiql-server/SKILL.md': 2,
  'skills/tactiql-setup/SKILL.md': 4,
  'skills/tactiql-test/SKILL.md': 2,
};

describe('commands that run tactiql or tsc', () => {
  it('in the docs, the agents guide and the READMEs never download a package', () => {
    expect(DOCS.length).toBeGreaterThan(20);
    expect(DOCS.flatMap(downloads)).toEqual([]);
  });

  it("in what the CLI prints never download a package", () => {
    expect(OUTPUT.flatMap(downloads)).toEqual([]);
  });

  it('in skills/ are no more than today (the owner edits skills/)', () => {
    const more = files('skills', /\.md$/).flatMap((file) => {
      const lines = downloads(file);
      return lines.length > (SKILLS_TODAY[file] ?? 0) ? [`${file}: ${lines.length} (was ${SKILLS_TODAY[file] ?? 0})`, ...lines] : [];
    });
    expect(more).toEqual([]);
  });

  it('are recognized: the plain forms and a dlx are found, the refusing forms and a warning are not', () => {
    const sample = (text: string) => found(text).map(({ command }) => command);
    expect(sample('run `npx tactiql check`')).toEqual(['npx tactiql']);
    expect(sample('npx -y tactiql init')).toEqual(['npx -y tactiql']);
    expect(sample('npm exec tactiql')).toEqual(['npm exec tactiql']);
    expect(sample('pnpm dlx tactiql init')).toEqual(['pnpm dlx tactiql']);
    expect(sample('bunx tsc -p .')).toEqual(['bunx tsc']);
    expect(sample('npx --no -- tactiql check && npm exec --no -- tsc && bunx --no-install tactiql && pnpm exec tactiql')).toEqual([]);
    expect(sample('Never plain `npx tactiql`: it downloads')).toEqual([]);
  });
});
