/**
 * Every limit of a test or a hook is `compileLimit(seconds alone on a quiet machine)` from
 * vitest.shared.ts (ten times that, at least 60 s), not a number of its own (AGENTS.md): a
 * number is one machine's guess at one load, and several runs share this machine. This test
 * reads every test file of the repository and fails for a number (or a constant that holds
 * one) given as the limit of `it`, `test`, `describe` or a hook (with `.each`, `.skipIf`,
 * `.only` and the like), or as the timeout of `vi.waitFor`. The waits inside a test
 * (`until(…, ms)`) are not limits of vitest's and are not read.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));
// Rolldown's parser reads TypeScript (TypeScript 7's package has no parser API).
const { parseAst } = createRequire(join(root, 'packages', 'unplugin', 'package.json'))('rolldown/parseAst') as {
  parseAst(code: string, options: { lang: 'ts' | 'tsx' }): Node;
};

/** The exceptions, by `file:line`, each with why its limit is not a compile limit. */
const ALLOWED: Record<string, string> = {};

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
  if (node.type === 'BinaryExpression') return isNumber(node.left as Node, constants) && isNumber(node.right as Node, constants);
  if (node.type === 'Identifier') return constants.has(node.name as string);
  return false;
}

/** The limits given as numbers in a file, as `file:line`. */
function numberLimits(file: string): string[] {
  const code = readFileSync(file, 'utf8');
  const ast = parseAst(code, { lang: file.endsWith('.tsx') ? 'tsx' : 'ts' });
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
    for (const [key, value] of Object.entries(current)) if (key !== 'type' && key !== 'start' && key !== 'end') walk(value);
  };
  walk(ast);
  const line = (node: Node) => code.slice(0, node.start).split('\n').length;
  const found: string[] = [];
  for (const call of calls) {
    const args = call.arguments as Node[];
    const callee = call.callee as Node;
    const waitFor = callee.type === 'MemberExpression' && rootName(callee) === 'vi' && (callee.property as Node).name === 'waitFor';
    const registers = REGISTERS.has(rootName(callee) ?? '') && args.some(isFunction);
    if (!waitFor && !registers) continue;
    for (const [index, arg] of args.entries()) {
      if (waitFor && index === 0) continue;
      const limit =
        isNumber(arg, constants) ||
        (arg.type === 'ObjectExpression' &&
          (arg.properties as Node[]).some((property) => property.type === 'Property' && ((property.key as Node).name === 'timeout') && isNumber(property.value as Node, constants)));
      if (limit) found.push(`${relative(root, file)}:${line(arg)}`);
    }
  }
  return found;
}

it('gives every test and hook a compileLimit(), not a number of its own, but for the exceptions named here', () => {
  const found = testFolders().flatMap((folder) => files(folder)).flatMap(numberLimits);
  expect(found.filter((site) => !(site in ALLOWED)), 'use compileLimit(seconds alone on a quiet machine) from vitest.shared.ts').toEqual([]);
  // An exception whose site is gone, or moved, goes from the list too.
  expect(Object.keys(ALLOWED).filter((site) => !found.includes(site))).toEqual([]);
});
