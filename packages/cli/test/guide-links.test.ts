/**
 * The README, CONTRIBUTING.md, AGENTS.md, the guide (docs/guide), the examples' and the
 * packages' READMEs and the skills link to files that exist, to lines those files have, and
 * to headings that exist: a section moved from one file of the guide to another, or renamed,
 * shows here as the links that still point at its old place. A link to this repository on
 * GitHub (`https://github.com/JoviDeCroock/TactiQL/blob/main/<path>`) is checked as the local
 * path. The guide's index, the README's table and each file's "Next" line keep one order.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { headingsOf } from './headings.ts';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const guide = join(repo, 'docs', 'guide');
const inside = (dir: string, file: string) =>
  readdirSync(join(repo, dir))
    .map((name) => join(repo, dir, name, file))
    .filter((path) => existsSync(path));
const guideFiles = readdirSync(guide)
  .filter((name) => name.endsWith('.md'))
  .map((name) => join(guide, name));
const documents = [
  join(repo, 'README.md'),
  join(repo, 'CONTRIBUTING.md'),
  join(repo, 'AGENTS.md'),
  ...guideFiles,
  ...inside('examples', 'README.md'),
  ...inside('packages', 'README.md'),
  ...inside('skills', 'SKILL.md'),
];
const REPOSITORY = /^https:\/\/github\.com\/JoviDeCroock\/TactiQL\/(?:blob|tree)\/main\/([^)\s]*)$/;

/** The markdown outside fenced code blocks. */
function unfenced(markdown: string): string {
  return markdown
    .split(/^```.*$/m)
    .filter((_, index) => index % 2 === 0)
    .join('\n');
}

/** The markdown outside code: fenced blocks and inline code spans. */
function prose(markdown: string): string {
  return unfenced(markdown).replace(/`[^`\n]*`/g, '``');
}

/** The file a link points at, or undefined for a link off this repository. */
function targetOf(file: string, url: string): { target: string; anchor?: string } | undefined {
  const local = REPOSITORY.exec(url);
  if (!local && /^[a-z]+:/i.test(url)) return undefined;
  const [path, anchor] = (local ? local[1]! : url).split('#') as [string, string | undefined];
  const target = local ? join(repo, path) : path ? join(dirname(file), path) : file;
  return { target: target.replace(/\/$/, ''), anchor };
}

/** As a case-sensitive file system finds it: every segment under the repository spelled as on disk. */
function exists(target: string): boolean {
  if (!existsSync(target)) return false;
  for (let at = target; at !== repo && at.startsWith(repo); at = dirname(at)) {
    if (!readdirSync(dirname(at)).includes(basename(at))) return false;
  }
  return true;
}

const linksOf = (file: string) =>
  [...prose(readFileSync(file, 'utf8')).matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]!);

it('finds the links it checks', () => {
  expect(documents.length).toBeGreaterThan(25);
  expect(documents.flatMap(linksOf).length).toBeGreaterThan(300);
});

it.each(documents.map((file) => [relative(repo, file), file]))(
  '%s links to files, lines and headings that exist',
  (_, file) => {
    for (const link of linksOf(file)) {
      const resolved = targetOf(file, link);
      if (!resolved) continue;
      const { target, anchor } = resolved;
      expect(exists(target), `${link}: ${relative(repo, target)} does not exist (as spelled)`).toBe(true);
      if (anchor === undefined || statSync(target).isDirectory()) continue;
      const range = /^L(\d+)(?:-L(\d+))?$/.exec(anchor);
      if (range) {
        expect(Number(range[1]), link).toBeLessThanOrEqual(Number(range[2] ?? range[1]));
        const lines = readFileSync(target, 'utf8').replace(/\n$/, '').split('\n').length;
        expect(
          Number(range[2] ?? range[1]),
          `${link}: ${relative(repo, target)} has ${lines} lines`,
        ).toBeLessThanOrEqual(lines);
        continue;
      }
      if (!target.endsWith('.md')) continue;
      expect(
        headingsOf(readFileSync(target, 'utf8')).some((heading) => heading.anchor === anchor),
        `${link}: no heading #${anchor} in ${relative(repo, target)}`,
      ).toBe(true);
    }
  },
);

it.each(guideFiles.map((file) => [relative(repo, file), file]))(
  '%s, public, names no file inside a package',
  (_, file) => {
    // The guide is the public documentation: it points readers at the examples, not at the
    // packages' own sources and tests.
    expect(readFileSync(file, 'utf8')).not.toMatch(/packages\/[\w-]+\/(src|test)\//);
  },
);

/** The `[title](file.md)` rows of a markdown table, in order. */
const rows = (markdown: string, prefix: string) =>
  [...markdown.matchAll(new RegExp(`^\\| \\[([^\\]]+)\\]\\(${prefix}([\\w-]+\\.md)\\) \\|`, 'gm'))].map((match) => ({
    title: match[1]!,
    file: match[2]!,
  }));

it("the guide's index and the README's table list every file of the guide, by its title, in one order, and each file links to the next", () => {
  const index = rows(readFileSync(join(guide, 'README.md'), 'utf8'), '');
  const titled = guideFiles.filter((file) => basename(file) !== 'README.md').map((file) => basename(file));
  expect(index.map((row) => row.file).sort()).toEqual(titled.sort());
  for (const row of index)
    expect(readFileSync(join(guide, row.file), 'utf8').split('\n')[0], row.file).toBe(`# ${row.title}`);
  expect(rows(readFileSync(join(repo, 'README.md'), 'utf8'), 'docs/guide/')).toEqual(index);
  index.forEach((row, at) => {
    const last = readFileSync(join(guide, row.file), 'utf8').trimEnd().split('\n').at(-1);
    const next = index[at + 1];
    expect(last, row.file).toBe(`${next ? `Next: [${next.title}](${next.file}) · ` : ''}[All guides](README.md)`);
  });
});

it("the README's install commands are the setup guide's", () => {
  const install = (markdown: string) => /```sh\n(npm install [\s\S]*?)```/.exec(markdown)?.[1];
  const readme = install(readFileSync(join(repo, 'README.md'), 'utf8'));
  expect(readme).toContain('npx --no -- tactiql init');
  expect(readme).toBe(install(readFileSync(join(guide, 'setup.md'), 'utf8')));
});
