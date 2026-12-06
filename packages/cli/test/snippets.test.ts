/**
 * Every pattern the agent guide and the README show must compile as shown and print the
 * documents shown next to it. The snippets are written into a project next to the todos
 * example (so React and the runtime resolve), on the example's schema.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const bin = join(here, '..', 'bin', 'nogql.js');
const example = join(repo, 'examples', 'todos');
const scratch = join(example, '.nogql');
mkdirSync(scratch, { recursive: true });
const dirs: string[] = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

interface Snippets {
  files: Map<string, string>;
  documents: string[];
}

/** The code blocks of a markdown section: `// src/...` lines start files, graphql blocks are documents. */
function snippets(markdown: string, heading: string | undefined): Snippets {
  // Without a heading: what comes before the first section.
  const start = heading === undefined ? 0 : markdown.indexOf(`\n${heading}\n`);
  if (start === -1) throw new Error(`No section "${heading}"`);
  const next = markdown.indexOf('\n## ', start + (heading?.length ?? 0) + 1);
  const section = markdown.slice(start, next === -1 ? undefined : next);
  const files = new Map<string, string>();
  const documents: string[] = [];
  for (const [, language, body] of section.matchAll(/```(\w+)\n([\s\S]*?)```/g)) {
    if (language === 'graphql') {
      documents.push(body!);
      continue;
    }
    if (language !== 'ts' && language !== 'tsx') continue;
    let file: string | undefined;
    for (const line of body!.split('\n')) {
      const marker = /^\/\/ (src\/\S+\.tsx?)$/.exec(line);
      if (marker) {
        file = marker[1]!;
        if (files.has(file)) throw new Error(`${file} is shown twice`);
        files.set(file, '');
      } else if (file) {
        files.set(file, `${files.get(file)}${line}\n`);
      }
    }
  }
  return { files, documents };
}

/** A document on one line without `__typename`, split into its definitions by name. */
function definitions(document: string): Map<string, string> {
  const flat = document.replace(/\b__typename\b/g, '').replace(/\s+/g, ' ').replace(/([{}(),:]) /g, '$1').replace(/ ([{}(),:])/g, '$1').trim();
  const out = new Map<string, string>();
  for (const definition of flat.split(/(?=\b(?:query|mutation|subscription|fragment) [A-Za-z_])/)) {
    const name = /^(?:query|mutation|subscription|fragment) ([A-Za-z_]\w*)/.exec(definition.trim())?.[1];
    if (name) out.set(name, definition.trim());
  }
  return out;
}

function run(dir: string, command: string, ...args: string[]) {
  const result = spawnSync(command, args, { cwd: dir, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Builds a project from the snippets; returns what check and print say about it. */
function compile({ files }: Snippets) {
  const dir = mkdtempSync(join(scratch, 'snippets-'));
  dirs.push(dir);
  copyFileSync(join(example, 'schema.graphql'), join(dir, 'schema.graphql'));
  writeFileSync(join(dir, 'nogql.config.json'), JSON.stringify({ schema: 'schema.graphql', output: 'src/graphql.ts', backend: 'typescript' }));
  writeFileSync(
    join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'es2023',
        lib: ['es2023', 'dom'],
        module: 'esnext',
        moduleResolution: 'bundler',
        jsx: 'react-jsx',
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: [],
      },
      include: ['src'],
    }),
  );
  for (const [file, text] of files) {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), text);
  }
  expect(run(dir, process.execPath, bin, 'codegen').status).toBe(0);
  const check = JSON.parse(run(dir, process.execPath, bin, 'check', '--json').stdout);
  const print = JSON.parse(run(dir, process.execPath, bin, 'print', ...files.keys(), '--json').stdout);
  const tsc = run(dir, join(example, 'node_modules', '.bin', 'tsc'), '-p', '.');
  const printed = new Map<string, string>();
  for (const operation of print.operations) for (const [name, text] of definitions(operation.document)) printed.set(name, text);
  for (const fragment of print.fragments) for (const [name, text] of definitions(fragment.document)) printed.set(name, text);
  return { check, printed, tsc };
}

function expectCompiles(markdown: string, heading: string | undefined) {
  const shown = snippets(markdown, heading);
  expect(shown.files.size).toBeGreaterThan(0);
  if (heading === '## Patterns') expect(shown.documents.length).toBeGreaterThanOrEqual(4);
  const { check, printed, tsc } = compile(shown);
  expect(check.diagnostics).toEqual([]);
  expect(check.ok).toBe(true);
  expect(tsc.stdout + tsc.stderr).toBe('');
  for (const document of shown.documents) {
    for (const [name, text] of definitions(document)) {
      expect(printed.get(name), `${name} as nogql print prints it`).toBe(text);
    }
  }
}

describe('documented patterns compile and print the documents shown', () => {
  it('nogql agents: Patterns', () => {
    expectCompiles(readFileSync(join(here, '..', 'agents.md'), 'utf8'), '## Patterns');
  });

  const readme = readFileSync(join(repo, 'README.md'), 'utf8');
  it.each([
    ['the introduction', undefined],
    ['Queries', '## Queries'],
    ['Patterns', '## Patterns'],
    ['Refetching', '## Refetching'],
    ['Pagination', '## Pagination'],
  ])('README: %s', (_, heading) => {
    expectCompiles(readme, heading);
  });

  it('the README shows the same patterns as the guide', () => {
    const guide = snippets(readFileSync(join(here, '..', 'agents.md'), 'utf8'), '## Patterns');
    const shown = snippets(readme, '## Patterns');
    expect(shown.files).toEqual(guide.files);
    expect(shown.documents).toEqual(guide.documents);
  });

  it('a document that differs from what print prints fails', () => {
    const markdown = "\n## Patterns\n\n```ts\n// src/Viewer.ts\nimport { startQuery } from './graphql';\nexport function Viewer() {\n  return startQuery().viewer.name;\n}\n```\n";
    const { printed } = compile(snippets(markdown, '## Patterns'));
    expect([...printed.keys()]).toEqual(['ViewerQuery']);
    expect(printed.get('ViewerQuery')).toBe(definitions('query ViewerQuery {\n  viewer {\n    __typename\n    id\n    name\n  }\n}').get('ViewerQuery'));
    expect(printed.get('ViewerQuery')).not.toBe(definitions('query ViewerQuery { viewer { name } }').get('ViewerQuery'));
  });
});
