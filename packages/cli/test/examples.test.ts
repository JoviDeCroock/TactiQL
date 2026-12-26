/**
 * The examples' READMEs stay true to their code:
 * - a fenced block right after `<!-- $ tactiql print src/App.tsx -->` is what that command
 *   prints in the example's directory today (a change to the code or the compiler shows here
 *   as the new text to paste);
 * - every link to a file of the example (`[App](src/App.tsx#L10-L20)`) names a file that
 *   exists, and lines it has;
 * - so does every link of the guide's examples index (docs/guide/examples.md), its feature index included;
 * - what a test pastes between `// $ tactiql print --fixture <Screen>` and
 *   `// (end of what it prints)` is what that command prints today, unchanged.
 * The commands run in this process, with one compiler per example for all of its commands.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { runCli, shareCompilers } from './in-process.ts';

const here = dirname(fileURLToPath(import.meta.url));
const compilers = shareCompilers();
const repo = join(here, '..', '..', '..');
const examples = join(repo, 'examples');
const names = readdirSync(examples).filter((name) => existsSync(join(examples, name, 'README.md')));

/** The commands a README pastes the output of, with that output. */
function pasted(readme: string): { args: string[]; text: string }[] {
  return [...readme.matchAll(/<!-- \$ tactiql ([^\n]*?) -->\n```\w*\n([\s\S]*?)```/g)].map((match) => ({
    args: match[1]!.split(' '),
    text: match[2]!,
  }));
}

/** The `print --fixture` outputs a test module pastes, with the command's arguments. */
function pastedFixtures(source: string): { args: string[]; text: string }[] {
  return [
    ...source.matchAll(/^\/\/ \$ tactiql (print --fixture [^\n]+)\n([\s\S]*?)\n\/\/ \(end of what it prints\)$/gm),
  ].map((match) => ({ args: match[1]!.split(' '), text: match[2]! }));
}

/** Links to files, relative to the README: `path`, `path#L3`, `path#L3-L9`; not to the web, not to anchors alone. */
function links(readme: string): { path: string; from?: number; to?: number }[] {
  return [...readme.matchAll(/\]\(([^)\s#]+)(?:#L(\d+)(?:-L(\d+))?)?\)/g)]
    .filter((match) => !/^[a-z]+:/.test(match[1]!))
    .map((match) => ({
      path: match[1]!,
      ...(match[2] ? { from: Number(match[2]), to: Number(match[3] ?? match[2]) } : {}),
    }));
}

function checkLinks(base: string, readme: string) {
  for (const link of links(readme)) {
    const file = join(base, link.path);
    expect(existsSync(file), `${link.path} does not exist`).toBe(true);
    if (link.from === undefined) continue;
    // A file ending in a newline has no line after it.
    const lines = readFileSync(file, 'utf8').replace(/\n$/, '').split('\n').length;
    expect(link.from, `${link.path}#L${link.from}-L${link.to}`).toBeLessThanOrEqual(link.to!);
    expect(link.to!, `${link.path}#L${link.from}-L${link.to}: the file has ${lines} lines`).toBeLessThanOrEqual(lines);
  }
}

describe.each(names)('examples/%s/README.md', (name) => {
  const root = join(examples, name);
  const readme = readFileSync(join(root, 'README.md'), 'utf8');
  afterAll(() => compilers.close());

  it('links to files and lines the example has', () => checkLinks(root, readme));

  const testDir = join(root, 'test');
  const pastes = existsSync(testDir)
    ? readdirSync(testDir)
        .filter((file) => /\.tsx?$/.test(file))
        .flatMap((file) =>
          pastedFixtures(readFileSync(join(testDir, file), 'utf8')).map(
            (paste) => [`${paste.args.join(' ')} (test/${file})`, paste] as const,
          ),
        )
    : [];
  if (pastes.length)
    it.each(pastes)('a test pastes what tactiql %s prints', async (_command, paste) => {
      const result = await runCli(root, paste.args);
      expect(result.stderr).toBe('');
      expect(result.stdout.trimEnd()).toBe(paste.text.trimEnd());
    });

  it.each(pasted(readme).map((block) => [block.args.join(' '), block] as const))(
    'pastes what tactiql %s prints',
    async (_command, block) => {
      const result = await runCli(root, block.args);
      expect(result.stderr).toBe('');
      expect(result.stdout.trimEnd()).toBe(block.text.trimEnd());
    },
  );
});

it("the guide's examples table and feature index link to files that exist", () => {
  const guide = join(repo, 'docs', 'guide');
  const index = readFileSync(join(guide, 'examples.md'), 'utf8');
  expect(index).toContain('## Feature index');
  expect(links(index).length).toBeGreaterThan(10);
  checkLinks(guide, index);
});

it("the CLI guide's tactiql usage output is the todos README's, which the README's test runs", () => {
  const readme = pasted(readFileSync(join(examples, 'todos', 'README.md'), 'utf8')).find(
    (block) => block.args.join(' ') === 'usage Todo',
  );
  expect(readme, 'the todos README pastes tactiql usage Todo').toBeDefined();
  const guide = /```\n\$ tactiql usage Todo\n([\s\S]*?)```/.exec(
    readFileSync(join(repo, 'docs', 'guide', 'cli.md'), 'utf8'),
  );
  expect(guide, 'docs/guide/cli.md shows tactiql usage Todo').not.toBeNull();
  expect(guide![1]).toBe(readme!.text);
});
