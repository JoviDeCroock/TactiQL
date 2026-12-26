import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { MEASURES, testWorkers } from '../../../vitest.shared.ts';
import { until } from './scenarios.ts';

it('keeps workers within half the cores and limits their native tools', () => {
  expect(testWorkers('', 1)).toBe(1);
  expect(testWorkers('', 16)).toBe(4);
  expect(testWorkers('2', 10)).toBe(2);
  expect(testWorkers('25%', 8)).toBe(2);
  expect(testWorkers('100%', 9)).toBe(4);
  expect(testWorkers('20', 8)).toBe(4);
  expect(process.env.GOMAXPROCS).toBe('1');
  expect(process.env.RAYON_NUM_THREADS).toBe('1');
});

it("until (lookUntil, which the plugins' tests wait with too) keeps waiting through a stall of the whole process, and still fails when the check never passes", async () => {
  // What it waits for takes two turns of a 30 ms timer; before the first, the process stalls
  // 250 ms (a loaded machine), longer than the wait's 100 ms.
  let ready = false;
  setTimeout(() => setTimeout(() => (ready = true), 30), 30);
  setTimeout(() => {
    for (const end = Date.now() + 250; Date.now() < end;);
  }, 1);
  await until(() => expect(ready).toBe(true), 100);
  const started = Date.now();
  await expect(until(() => expect('hung').toBe('done'), 100)).rejects.toThrow('expected');
  expect(Date.now() - started).toBeGreaterThanOrEqual(100);
});

const root = fileURLToPath(new URL('../../../', import.meta.url));
// Rolldown's parser reads TypeScript (TypeScript 7's package has no parser API).
const { parseAst } = createRequire(join(root, 'packages', 'unplugin', 'package.json'))('rolldown/parseAst') as {
  parseAst(code: string, options: { lang: 'ts' | 'tsx' }): Node;
};

interface Node {
  type: string;
  start: number;
  [key: string]: unknown;
}

const REGISTERS = new Set(['it', 'test', 'describe', 'suite', 'beforeAll', 'afterAll', 'beforeEach', 'afterEach']);

/** The test files and their helpers: under each package's and example's test folders, not the projects tests make. */
function files(directory: string, found: string[] = []): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.') || /fixture/.test(entry.name)) continue;
      files(path, found);
    } else if (/\.(m?ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) found.push(path);
  }
  return found;
}

function testFolders(): string[] {
  const folders: string[] = [];
  for (const group of ['packages', 'examples']) {
    for (const name of readdirSync(join(root, group))) {
      for (const folder of ['test', 'e2e']) {
        const path = join(root, group, name, folder);
        try {
          readdirSync(path);
          folders.push(path);
        } catch {
          // No such folder.
        }
      }
    }
  }
  return folders;
}

const isFunction = (node: Node) => node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression';

/** The name a call chain starts from: `it` in `it.skipIf(a).each(b)`, `vi` in `vi.waitFor`. */
function rootName(node: Node): string | undefined {
  if (node.type === 'Identifier') return node.name as string;
  if (node.type === 'MemberExpression') return rootName(node.object as Node);
  if (node.type === 'CallExpression') return rootName(node.callee as Node);
  return undefined;
}

/** A number written in the file: a literal, `5 * 60_000`, or a constant of the file that holds one. */
function isNumber(node: Node, constants: Set<string>): boolean {
  if (node.type === 'Literal') return typeof node.value === 'number';
  if (node.type === 'BinaryExpression')
    return isNumber(node.left as Node, constants) && isNumber(node.right as Node, constants);
  if (node.type === 'Identifier') return constants.has(node.name as string);
  return false;
}

/** A file's text and syntax tree, read once for both tests of this file. */
const parsed = new Map<string, { code: string; ast: Node }>();
function parse(file: string): { code: string; ast: Node } {
  let found = parsed.get(file);
  if (!found) {
    const code = readFileSync(file, 'utf8');
    parsed.set(file, (found = { code, ast: parseAst(code, { lang: file.endsWith('.tsx') ? 'tsx' : 'ts' }) }));
  }
  return found;
}

/** The limits given as numbers in a file, as `file:line`. */
function numberLimits(file: string): string[] {
  const { code, ast } = parse(file);
  const constants = new Set<string>();
  const calls: Node[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    const current = node as Node;
    if (current.type === 'VariableDeclarator' && current.init && (current.id as Node).type === 'Identifier') {
      const init = current.init as Node;
      if (init.type === 'Literal' && typeof init.value === 'number') constants.add((current.id as Node).name as string);
    }
    if (current.type === 'CallExpression') calls.push(current);
    for (const [key, value] of Object.entries(current))
      if (key !== 'type' && key !== 'start' && key !== 'end') walk(value);
  };
  walk(ast);
  const line = (node: Node) => code.slice(0, node.start).split('\n').length;
  const found: string[] = [];
  for (const call of calls) {
    const args = call.arguments as Node[];
    const callee = call.callee as Node;
    const waitFor =
      callee.type === 'MemberExpression' && rootName(callee) === 'vi' && (callee.property as Node).name === 'waitFor';
    const registers = REGISTERS.has(rootName(callee) ?? '') && args.some(isFunction);
    if (!waitFor && !registers) continue;
    for (const [index, arg] of args.entries()) {
      if (waitFor && index === 0) continue;
      const limit =
        isNumber(arg, constants) ||
        (arg.type === 'ObjectExpression' &&
          (arg.properties as Node[]).some(
            (property) =>
              property.type === 'Property' &&
              (property.key as Node).name === 'timeout' &&
              isNumber(property.value as Node, constants),
          ));
      if (limit) found.push(`${relative(root, file)}:${line(arg)}`);
    }
  }
  return found;
}

it('uses compileLimit for test and hook timeouts', () => {
  const found = testFolders()
    .flatMap((folder) => files(folder))
    .flatMap(numberLimits);
  expect(found, 'use compileLimit(seconds alone on a quiet machine) from vitest.shared.ts').toEqual([]);
});

/** The `compileLimit(...)` a limit argument is: given alone, or as `{ timeout: compileLimit(...) }`. */
function limitCall(arg: Node): Node | undefined {
  const isLimit = (node: Node | undefined) =>
    node?.type === 'CallExpression' && rootName(node.callee as Node) === 'compileLimit';
  if (isLimit(arg)) return arg;
  if (arg.type !== 'ObjectExpression') return undefined;
  const timeout = (arg.properties as Node[]).find(
    (property) => property.type === 'Property' && (property.key as Node).name === 'timeout',
  );
  return isLimit(timeout?.value as Node | undefined) ? (timeout!.value as Node) : undefined;
}

/** `key` of `compileLimit(MEASURES.key.cpu)`. */
function measureKey(call: Node): string | undefined {
  const [argument] = call.arguments as Node[];
  if (argument?.type !== 'MemberExpression' || (argument.property as Node).name !== 'cpu') return undefined;
  const object = argument.object as Node;
  return object.type === 'MemberExpression' && rootName(object) === 'MEASURES'
    ? ((object.property as Node).name as string)
    : undefined;
}

/** What is wrong with the limits of the tests and hooks of a file that compile the soundness project, as `file:line: why`; and the MEASURES keys it uses. */
function measuredLimits(file: string): { problems: string[]; keys: string[] } {
  const { code, ast } = parse(file);
  const problems: string[] = [];
  const keys: string[] = [];
  const line = (node: Node) => code.slice(0, node.start).split('\n').length;
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    const current = node as Node;
    if (current.type === 'CallExpression' && REGISTERS.has(rootName(current.callee as Node) ?? '')) {
      const args = current.arguments as Node[];
      const fn = args.find(isFunction);
      if (fn) {
        const body = code.slice(fn.start, fn.end as number);
        const within = /withinMeasure\('(\w+)'/.exec(body)?.[1];
        for (const limit of args.flatMap((arg) => limitCall(arg) ?? [])) {
          const key = measureKey(limit);
          if (key) keys.push(key);
          const at = `${relative(root, file)}:${line(limit)}`;
          if (!key && /\bsoundness\b|\bSOUNDNESS\b/.test(body))
            problems.push(
              `${at}: compiles the soundness project; its limit is compileLimit(MEASURES.<key>.cpu), with the key's measure recorded`,
            );
          if (key && !(key in MEASURES)) problems.push(`${at}: MEASURES has no ${key}`);
          if (within && key !== within)
            problems.push(`${at}: withinMeasure('${within}') with the limit of ${key ?? 'no measure'}`);
        }
      }
    }
    for (const [key, value] of Object.entries(current))
      if (key !== 'type' && key !== 'start' && key !== 'end') walk(value);
  };
  walk(ast);
  return { problems, keys };
}

/** The modules of the soundness project: its TypeScript files but the generated ones. */
function soundnessModules(
  directory = join(root, 'packages', 'compiler', 'test', 'fixtures', 'soundness', 'src'),
  found: string[] = [],
): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) soundnessModules(path, found);
    else if (/\.tsx?$/.test(entry.name) && !/^graphql(\.testing)?\.ts$/.test(entry.name)) found.push(path);
  }
  return found;
}

it('holds the tests that compile the soundness project to the measures recorded for them', () => {
  const measured = testFolders()
    .flatMap((folder) => files(folder))
    .map(measuredLimits);
  expect(measured.flatMap((each) => each.problems)).toEqual([]);
  // Each measure is some test's limit: one nobody uses is a number nobody keeps.
  const used = new Set(measured.flatMap((each) => each.keys));
  expect(Object.keys(MEASURES).filter((key) => !used.has(key))).toEqual([]);
  // A test that cannot count its checker requests is held to the size of the project instead.
  const modules = soundnessModules().length;
  for (const [key, measure] of Object.entries(MEASURES)) {
    if (!('modules' in measure)) continue;
    expect(
      modules,
      `the soundness project has ${modules} modules, ${key} recorded ${measure.modules}: measure ${key} alone and record both numbers in MEASURES (vitest.shared.ts)`,
    ).toBeLessThanOrEqual(measure.modules * 1.25);
  }
});
