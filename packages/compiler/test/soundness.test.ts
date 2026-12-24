/**
 * Soundness: code that compiles without diagnostics fetches every field it reads and
 * sends the variable values the source computes. Each fixture under
 * `fixtures/soundness/src/soundness/` (and `fixtures/app/src/soundness/`, for the few other
 * tests read too) is compiled, then run against a GraphQL server built from the fixture
 * schema, with the development guard on: a read the document does not select throws, as it
 * would in a dev session.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSchema, executeSync, parse } from 'graphql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgain, isTemporaryKey } from '../../runtime/src/again.ts';

/** The view library's again: the oracle's startQuery answers at once, and no key is temporary, so it never reads the client. */
const again = createAgain(() => undefined as never, { useState: (initial) => [initial(), undefined], useLayoutEffect: () => {} });
import { guardData, ownFields, verifyArguments } from '../../runtime/src/guard.ts';
import { mock } from '../../runtime/src/testing.ts';
import { callsOnLine, Compiler, resolveConfig, screenFixtureOf, untypedReadsOnLine, why, whyFile, writeSchemaModule, type BackendName, type Diagnostic } from '../src/index.ts';
import { ARGS, cells } from './matrix.ts';
import { returnedCells } from './returned.ts';
import { closeJsxParser, jsxToCalls } from './jsxCalls.ts';
import { compileLimit } from '../../../vitest.shared.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'app');
/**
 * Fixtures only these tests read, in a project of their own with the app's schema: the
 * whole app is compiled by every CLI and whole-project test, and these need not be in it
 * (they were about two thirds of the time of a check of the app). A new fixture goes here.
 */
const own = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'soundness');
/**
 * A prototype set to one the compiler cannot tell (`Object.setPrototypeOf(x, loadPrototype())`)
 * makes a call of every method of that name in its project TACTIQL1055: that fixture is a
 * project of its own, so that the others need not avoid it.
 */
const unknownPrototype = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'unknown-prototype');
/** The project a fixture module is in: the unknown prototype's, its own, or the app. */
const projectOf = (name: string) =>
  [unknownPrototype, own].find((project) => existsSync(join(project, 'src', 'soundness', name))) ?? root;
const file = (name: string) => join(projectOf(name), 'src', 'soundness', name);
const schema = buildSchema(readFileSync(join(root, 'schema.graphql'), 'utf8'));

/** The server's data: a few todos, their authors, and a viewer. */
function rootValue() {
  const user = (n: number) => ({
    id: `u${n}`,
    name: `user ${n}`,
    avatar: ({ size }: { size: number }) => `avatar-${size}`,
    // The author of todo 1 wrote todo 1: data nested in itself, for fragments spread at several depths.
    todos: () => (n === 1 ? [todo('1')] : []),
    // Three todos of each user, page by page: a list that belongs to its user.
    todoPages: ({ first, after }: { first: number; after?: string | null }) => pagesOf([`${n}1`, `${n}2`, `${n}3`], first, after),
  });
  const todo = (id: string) => ({
    id,
    text: `todo ${id}`,
    done: id === '2',
    author: user(Number(id) || 0),
    comments: ({ first }: { first?: number | null }) =>
      Array.from({ length: first ?? 2 }, (_, index) => ({ id: `c${index}`, body: `comment ${index}`, author: user(9) })),
  });
  const pagesOf = (ids: string[], first: number, after: string | null | undefined) => {
    const start = after ? ids.indexOf(after) + 1 : 0;
    const edges = ids.slice(start, start + first).map((id) => ({ cursor: id, node: todo(id) }));
    return { edges, pageInfo: { hasNextPage: start + first < ids.length, endCursor: edges.at(-1)?.cursor ?? null } };
  };
  return {
    todo: ({ id }: { id: string }) => todo(id),
    node: ({ id }: { id: string }) => (id.startsWith('u') ? { __typename: 'User', ...user(Number(id.slice(1))) } : { __typename: 'Todo', ...todo(id) }),
    search: () => [{ __typename: 'Todo', ...todo('1') }, { __typename: 'User', ...user(2) }],
    todos: ({ limit, offset }: { limit?: number | null; offset?: number | null }) =>
      ['1', '2', '3'].slice(offset ?? 0, limit == null ? undefined : (offset ?? 0) + limit).map(todo),
    todoPages: ({ first, after }: { first: number; after?: string | null }) => pagesOf(['1', '2', '3'], first, after),
    viewer: () => user(0),
    addTodo: ({ text }: { text: string }) => ({ ...todo('9'), text }),
    deleteTodo: ({ id }: { id: string }) => id !== '',
  };
}

interface Artifact {
  kind: 'query' | 'mutation' | 'subscription';
  name: string;
  id: string;
  document: string;
  feed?: { path: string[]; keys: string[]; type: string; via: string };
}

// Every fixture is code an app could compile, the suggested fixes (the *Advised and *Advice modules) among them: a type
// error would have the analysis answer for code no app has. One checker, once: the outcome is tsc's, not the analysis'.
it('type checks every fixture, the suggested fixes among them, against the generated module', { timeout: compileLimit(3) }, () => {
  writeSchemaModule(resolveConfig({ root: own, schema: 'schema.graphql' }));
  const tsc = join(import.meta.dirname, '../../../node_modules/typescript/bin/tsc');
  execFileSync(process.execPath, [tsc, '-p', join(own, 'tsconfig.json')], { stdio: 'inherit' });
});

/** Stand-ins for `@preact/signals` and React's contexts in compiled modules (see `run`). */
const signal = <T>(value: T) => ({ value, peek() { return this.value; } });
/** What a provider gives `useContext` instead of the context's default; `provide` sets it, as a provider in between would. */
let provided: unknown;
const provide = (value: unknown) => void (provided = value);
const createContext = <T>(value: T) => ({ value });
const useContext = <T>(context: { value: T }): T => (provided ?? context.value) as T;
/** `useAction(fn)` as the runtime runs it: `run` resolves to what `fn` does, or `undefined` when it throws. */
const useAction = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
  [async (...args: A) => { try { return await fn(...args); } catch { return undefined; } }, false, undefined] as const;

/** The source of a helper module of the soundness fixtures with its own helpers inlined, each once (`seen`), and the schema module's imports dropped. */
const inlineHelper = (helper: string, seen: Set<string>): string => {
  if (seen.has(helper) || !existsSync(file(`${helper}.ts`))) return '';
  seen.add(helper);
  return readFileSync(file(`${helper}.ts`), 'utf8')
    .replace(/import\s*\{[^}]*\}\s*from\s*'\.\.\/graphql';?/g, '')
    // React's hooks and contexts: the stand-ins `runCode` gives.
    .replace(/import\s*\{[^}]*\}\s*from\s*'react';?/g, '')
    .replace(/import\s*\{[^}]*\}\s*from\s*'\.\/(\w+)';?/g, (_, inner: string) => inlineHelper(inner, seen))
    .replace(/import\s*'\.\/(\w+)';?/g, (_, inner: string) => inlineHelper(inner, seen));
};

/**
 * Imports of helper modules a module reads as an object (`import * as settings`, a default
 * import, or what compiled code imports under its own names: `{ AVATAR as $tactiql_AVATAR }`),
 * each helper run once as a module whose exports the imports name.
 */
// JSX as calls of `$h(type, props, ...children)`, for `runProgram`: see jsxCalls.ts (the TypeScript parser finds it).
afterAll(closeJsxParser);

/**
 * What `runProgram` gives a program for JSX and the libraries its fixtures import: components called with their props,
 * elements as their text; `lazy()` (React, `preact/compat`) and `dynamic()` (`next/dynamic`) as React runs them: the first
 * render throws the promise of the chunk, which `import()` loads a tick later, and the render after it renders what it loaded.
 * `<Later>`: as the runtime decides from what the compiler hands it (`$parts`): its children once, on every object each part
 * is reached by, every path of `has` is there (`has: []`: once the response is complete), else its `pending`; `'leak'`
 * renders them whatever the data has, what the oracle has to catch.
 */
const JSX_RUNTIME = `
const $in = (value, path) => {
  if (value == null || !path.length) return true;
  if (path[0] === '*') return Array.isArray(value) && value.every((item) => $in(item, path.slice(1)));
  return typeof value === 'object' && path[0] in value && $in(value[path[0]], path.slice(1));
};
const $reached = (value, path) => !path.length ? [value] : value == null ? [] : path[0] === '*' ? value.flatMap((item) => $reached(item, path.slice(1))) : $reached(value[path[0]], path.slice(1));
const Later = (props) => $later === 'leak' || (props.$parts ?? []).every((part) => part.has.length
  ? $reached(part.of, part.path ?? []).every((object) => part.has.every((path) => $in(object, path)))
  : $later === 'all')
  ? $text(props.children())
  : $text(props.pending);
const $Fragment = (props) => props.children;
const $text = (value) => Array.isArray(value) ? value.map($text).join('') : value == null || typeof value === 'boolean' ? '' : String(value);
const $h = (type, props, ...children) => {
  const all = { ...props };
  if (children.length) all.children = children.length === 1 ? children[0] : children;
  return typeof type === 'function' ? type(all) : $text(children);
};
const $lazy = (load) => {
  let state;
  return (props) => {
    if (!state) {
      state = {};
      state.promise = load().then((loaded) => { state.component = typeof loaded === 'function' ? loaded : loaded.default; });
    }
    if (!state.component) throw state.promise;
    return state.component(props);
  };
};
const $libs = {
  react: { lazy: $lazy, memo: (component) => component, forwardRef: (render) => (props) => render(props, 'no ref'), Suspense: (props) => props.children, useMemo: (compute) => compute(),
    useCallback: (callback) => callback, useState: (initial) => [typeof initial === 'function' ? initial() : initial, () => {}] },
  // A package's function, as it runs: lodash's get of one key.
  lodash: { get: (object, key) => object?.[key] },
  'preact/compat': { lazy: $lazy },
  'next/dynamic': { default: (loader) => $lazy(typeof loader === 'function' ? loader : loader.loader) },
};
const $render = async (render, args) => {
  for (let tries = 0; tries < 5; tries++) {
    try {
      return render(...args);
    } catch (thrown) {
      if (!thrown || typeof thrown.then !== 'function') throw thrown;
      await thrown;
    }
  }
  throw new Error('still suspended after five renders');
};
`;

const objectImports = (code: string): string => {
  const helpers = new Set<string>();
  for (const match of code.matchAll(/import\s+(?:\*\s+as\s+[\w$]+|[\w$]+\s*,[^;]*|[\w$]+|\{[^}]*\bas\b[^}]*\})\s+from\s*['"]\.\/(\w+)['"];?/g)) if (existsSync(file(`${match[1]!}.ts`))) helpers.add(match[1]!);
  let out = code;
  for (const helper of helpers) {
    const exports: string[] = [];
    const body = readFileSync(file(`${helper}.ts`), 'utf8')
      .replace(/import\s*\{[^}]*\}\s*from\s*'\.\.\/graphql';?/g, '')
      .replace(/\bexport\s+default\s+/, () => (exports.push('default: $default'), 'const $default = '))
      .replace(/\bexport\s+((?:async\s+)?function\s*\*?|const|let|class)\s+([\w$]+)/g, (_, kind: string, name: string) => (exports.push(name), `${kind} ${name}`));
    const object = `$module_${helper}`;
    let first = true;
    out = out.replace(new RegExp(`import\\s+([^;]*?)\\s+from\\s*['"]\\.\\/${helper}['"];?`, 'g'), (_, clause: string) => {
      const parts: string[] = [];
      if (first) parts.push(`const ${object} = (() => { ${body}\nreturn { ${exports.join(', ')} }; })();`);
      first = false;
      const namespace = /^\*\s+as\s+([\w$]+)$/.exec(clause.trim());
      if (namespace) return [...parts, `const ${namespace[1]} = ${object};`].join('\n');
      const [, name, named] = /^([\w$]+)?\s*,?\s*(?:\{([^}]*)\})?$/.exec(clause.trim())!;
      if (name) parts.push(`const ${name} = ${object}.default;`);
      if (named?.trim()) parts.push(`const { ${named.split(',').filter((each) => each.trim()).map((each) => each.trim().replace(/\s+as\s+/, ': ')).join(', ')} } = ${object};`);
      return parts.join('\n');
    });
  }
  return out;
};

/** The hooks of `hooks.d.ts` while a component renders once: what they run then, they run. */
const hooks = {
  useMemo: <T>(compute: () => T) => compute(),
  useRef: <T>(initial: T) => ({ current: initial }),
  useState: <S>(initial: S | (() => S)) => [typeof initial === 'function' ? (initial as () => S)() : initial, () => {}],
  useReducer: <S, I>(_reducer: unknown, initial: I, init: (initial: I) => S) => [init(initial), () => {}],
  useSyncExternalStore: <T>(_subscribe: unknown, snapshot: () => T) => snapshot(),
  useEffect: () => {},
  useCallback: <T>(callback: T) => callback,
  useThing: <T>(compute: () => T) => compute(),
  // A library's functions (`hooks.d.ts`), which call what they are given.
  *iter(f: () => void) {
    f();
    yield 1;
  },
  sub: (base: new () => object, f: () => void) => new (class extends base { run() { f(); } })(),
  each: (handlers: { onItem: () => void }) => handlers.onItem(),
  all: (fns: readonly (() => void)[]) => fns.forEach((fn) => fn()),
  adopt: (runner: { go(): void }) => runner.go(),
  Thing: class {
    constructor(options: { render: () => void }) {
      options.render();
    }
  },
  libApply: <T>(box: T, done: (box: T) => void) => done(box),
};

/** What running a compiled module did: the variables each operation was sent with. */
interface Run {
  value: unknown;
  sent: { operation: string; variables: Record<string, unknown> | undefined }[];
}

/** Compiled code without the installs of the runtime's feeds and mutations above its operations: these runs have a `startPages()` and a `startMutation()` of their own. */
const runnable = <T extends { code?: string | undefined }>(result: T): T =>
  ({ ...result, ...(result.code === undefined ? {} : { code: result.code.replace(/import \{ install(?:Feeds|Mutations) as ([\w$]+) \} from "[^"]*";\1\(\);/g, '') }) });

describe.each<BackendName>(['typescript', 'tsrs'])('soundness on %s', (backend) => {
  let compiler: Compiler;
  let ownCompiler: Compiler;
  let unknownCompiler: Compiler;

  beforeAll(async () => {
    compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend, keyFields: false }));
    ownCompiler = await Compiler.create(resolveConfig({ root: own, schema: 'schema.graphql', backend, keyFields: false }));
    unknownCompiler = await Compiler.create(resolveConfig({ root: unknownPrototype, schema: 'schema.graphql', backend, keyFields: false }));
  });
  afterAll(() => {
    compiler.close();
    ownCompiler.close();
    unknownCompiler.close();
  });

  /** The compiler of the project a fixture module is in. */
  const compilerOf = (name: string) => {
    const project = projectOf(name);
    return project === own ? ownCompiler : project === unknownPrototype ? unknownCompiler : compiler;
  };
  const compile = (name: string, verify = false) => runnable(compilerOf(name).transform(file(name), undefined, { verify })!);
  /** Errors only: a warning (a request sent when it need not be) says nothing about soundness. */
  const failures = (diagnostics: readonly Diagnostic[]) => diagnostics.filter((diagnostic) => diagnostic.severity === 'error');

  /** Diagnostics as `line:column CODE`, for fixtures that must be rejected. */
  const errors = (name: string) =>
    failures(compile(name).diagnostics).map((diagnostic: Diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`);

  /**
   * Diagnostics as `line:column CODE` of the read they are about: a stale argument is
   * reported at the write that makes it stale, with the argument as its related location.
   */
  const staleReads = (name: string) =>
    compile(name).diagnostics.map((diagnostic: Diagnostic) => {
      const read = diagnostic.related?.[0];
      return read ? `${read.line}:${read.column} ${diagnostic.code}` : `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`;
    });

  /** The functions a module exports, in order. */
  const exported = (name: string) =>
    readFileSync(file(name), 'utf8').split('\n').flatMap((line) => /^export (?:async )?function (\w+)/.exec(line)?.[1] ?? []);

  /** The documents of a module that must compile cleanly, by operation name. */
  const documents = (name: string): Record<string, string> => {
    const result = compile(name);
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`)).toEqual([]);
    return Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
  };

  /** The documents of a module, whatever it reports, by operation name. */
  const reportedDocuments = (name: string): Record<string, string> =>
    Object.fromEntries(compile(name).operations.map((operation) => [operation.name, operation.document]));
  /** A document on one line, its selections separated by single spaces, for a pattern that spans nested fields. */
  const flat = (document: string) => document.replace(/\s+/g, ' ');

  /**
   * Compiles a module of plain TypeScript (no JSX, no imports but `../graphql`) and calls
   * one of its functions, with the development guard on the data it reads and the
   * development check of hoisted arguments (`verify`) compiled in: every run is also a
   * test that the check does not fire on a valid program.
   */
  const run = async (name: string, fn: string, ...args: unknown[]): Promise<Run> => {
    const { code, diagnostics } = compile(name, true);
    expect(failures(diagnostics)).toEqual([]);
    return runCode(code!, fn, ...args);
  };
  /**
   * `run` with helper modules compiled too, each in place of its import: an action of another
   * module (whose mutation the compiler rewrites) runs as compiled.
   */
  const runLinked = async (name: string, helpers: readonly string[], fn: string, ...args: unknown[]): Promise<Run> => {
    const { code, diagnostics } = compile(name, true);
    expect(failures(diagnostics)).toEqual([]);
    let linked = code!;
    for (const helper of helpers) {
      const compiled = compile(helper, true);
      expect(failures(compiled.diagnostics)).toEqual([]);
      const module = helper.replace(/\.tsx?$/, '');
      // One module runs: the helper's check is the module's (`runCode` passes it under the module's name), its receiver too.
      const verify = /import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/.exec(linked)?.[1] ?? '$tactiqlVerify';
      const body = compiled.code!
        .replace(/import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/, (_, name: string) => (name === verify ? '' : `const ${name} = ${verify};`))
        .replace(/let \$tactiqlReceiver;/, () => (/let \$tactiqlReceiver;/.test(linked) ? '' : 'let $tactiqlReceiver;'));
      linked = linked.replace(new RegExp(`import\\s*\\{[^}]*\\}\\s*from\\s*'\\./${module}';?`), () => body);
    }
    return runCode(linked, fn, ...args);
  };
  /**
   * Runs a program of several modules as a bundler would: each module compiled (with no errors), run once, in the
   * order its imports load it, starting from `entry`; `fn` is taken from `module`. Named, namespace and side-effect
   * imports and re-exports are linked to the one instance of each module. What the code reads that the query does
   * not fetch throws at the read (`guardData`): a read compiled and not fetched cannot pass.
   */
  const runProgram = async (entry: string, module: string, fn: string, ...args: unknown[]): Promise<Run> => {
    const factories: string[] = [];
    const defaults: string[] = [];
    const seen = new Set<string>();
    const link = (name: string) => {
      if (seen.has(name)) return;
      seen.add(name);
      const named = existsSync(file(`${name}.tsx`)) ? `${name}.tsx` : `${name}.ts`;
      const { code, diagnostics } = compile(named, true);
      expect([name, failures(diagnostics).map((d) => `${d.line}:${d.column} ${d.code}`)]).toEqual([name, []]);
      const exported: string[] = [];
      // (A module the compiler leaves as it is has no code of its own: its source runs. JSX: calls of `$h`, see `JSX_RUNTIME`.)
      const body = stripTypeScriptTypes(jsxToCalls(code ?? readFileSync(file(named), 'utf8')))
        // A library's module: its stand-in (`$libs`). `import()` of a module of the project: loaded a tick later.
        .replace(/import\s+([\w$]+)\s+from\s*'((?:react|preact\/compat|next\/dynamic|lodash))';?/g, (_, local: string, from: string) => `const ${local} = $libs['${from}'].default;`)
        .replace(/import\s*\{([^}]*)\}\s*from\s*'((?:react|preact\/compat|next\/dynamic|lodash))';?/g, (_, names: string, from: string) => `const { ${names.replace(/\bas\b/g, ':')} } = $libs['${from}'];`)
        .replace(/\bimport\(\s*'\.\/(\w+)'\s*\)/g, (_, from: string) => (link(from), `new Promise((resolve) => setTimeout(resolve, 1)).then(() => $require('${from}'))`))
        .replace(/\bexport\s+default\s+function\s+([\w$]+)/g, (_, local: string) => {
          defaults.push(`Object.defineProperty($exports, 'default', { get: () => ${local}, enumerable: true });`);
          return `function ${local}`;
        })
        .replace(/import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/g, (_, local: string) => `const ${local} = $verifyAll;`)
        .replace(/import\s*\{[^}]*\}\s*from\s*'\.\.\/graphql';?/g, '')
        .replace(/import\s*\{([^}]*)\}\s*from\s*'\.\/(\w+)';?/g, (_, names: string, from: string) => {
          link(from);
          return `const { ${names.replace(/\bas\b/g, ':')} } = $require('${from}');`;
        })
        .replace(/import\s*\*\s*as\s+([\w$]+)\s+from\s*'\.\/(\w+)';?/g, (_, local: string, from: string) => (link(from), `const ${local} = $require('${from}');`))
        .replace(/import\s*'\.\/(\w+)';?/g, (_, from: string) => (link(from), `$require('${from}');`))
        .replace(/export\s*\{([^}]*)\}\s*from\s*'\.\/(\w+)';?/g, (_, names: string, from: string) => {
          link(from);
          return names.split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
            const [inner, outer = inner] = part.split(/\s+as\s+/);
            return `Object.defineProperty($exports, '${outer}', { get: () => $require('${from}').${inner}, enumerable: true });`;
          }).join('\n');
        })
        .replace(/\bexport\s+((?:async\s+)?function\s*\*?|const|let|class)\s+([\w$]+)/g, (_, kind: string, local: string) => (exported.push(local), `${kind} ${local}`));
      const getters = [...exported.map((local) => `Object.defineProperty($exports, '${local}', { get: () => ${local}, enumerable: true });`), ...defaults.splice(0)].join('\n');
      factories.push(`'${name}': ($exports) => {\n${getters}\n${body}\n}`);
    };
    link(entry.replace(/\.tsx?$/, ''));
    link(module.replace(/\.tsx?$/, ''));
    const program = `import { verifyArguments as $verifyAll } from "verify";
${JSX_RUNTIME}
const $factories = { ${factories.join(',\n')} };
const $modules = {};
const $require = (name) => {
  if (!$modules[name]) { $modules[name] = {}; $factories[name]($modules[name]); }
  return $modules[name];
};
$require('${entry.replace(/\.tsx?$/, '')}');
const ${fn} = (...args) => $render($require('${module.replace(/\.tsx?$/, '')}').${fn}, args);`;
    return runCode(program, fn, ...args);
  };
  /**
   * The parts of a response that have come (`<Later>`, `@defer`): `'all'`, or `'first'` (`'leak'`: the first part, with
   * `<Later>`'s children rendered all the same). The server answers the document without its deferred spreads for the
   * first part, and without `@defer` for all of them: the response once every part came.
   */
  let later: 'all' | 'first' | 'leak' = 'all';
  const sentDocument = (document: string) =>
    later === 'all'
      ? document.replace(/\s*@defer\(label:\s*"[^"]*"\)/g, '')
      : document.replace(/\.\.\.[\w$]+(?:\s*@include\(if:\s*\$\w+\))?\s*@defer\(label:\s*"[^"]*"\)/g, '');
  /** `run` for a module already compiled. */
  const runCode = async (code: string, fn: string, ...args: unknown[]): Promise<Run> => {
    const sent: Run['sent'] = [];
    const execute = (artifact: Artifact, variables: Record<string, unknown> | undefined) => {
      // As urql serializes them: undefined values are left out.
      const variableValues = JSON.parse(JSON.stringify(variables ?? {}));
      sent.push({ operation: artifact.name, variables: variableValues });
      const result = executeSync({ schema, document: parse(sentDocument(artifact.document)), rootValue: rootValue(), variableValues });
      expect(result.errors).toBeUndefined();
      return guardData(JSON.parse(JSON.stringify(result.data)), artifact, variables);
    };
    // A definition (`startQuery(defined, arg)`) runs as the runtime runs it: its variables from the argument, then its read.
    type Definition = { artifact: Artifact; variables: (arg: unknown) => [Record<string, unknown>, unknown]; read: (data: unknown, captured: unknown) => unknown };
    const startQuery = (artifact: Artifact | Definition, variables?: Record<string, unknown>) => {
      if (!('artifact' in artifact)) return execute(artifact, variables);
      const [values, captured] = artifact.variables(variables);
      return artifact.read(execute(artifact.artifact, values), captured);
    };
    const startMutation = () => async (artifact: Artifact, field: string, variables?: Record<string, unknown>) =>
      (execute(artifact, variables) as Record<string, unknown>)[field];
    const startSubscription = () => (artifact: Artifact, field: string, variables?: Record<string, unknown>) => {
      sent.push({ operation: artifact.name, variables: JSON.parse(JSON.stringify(variables ?? {})) });
      return null;
    };
    // Every page, one after another, as the runtime loads them.
    type Page = (query: unknown, param: unknown) => unknown;
    type FeedDefinition = { artifact: Artifact; variables: (param: unknown, arg: unknown) => [Record<string, unknown>, unknown]; read: (query: unknown, param: unknown, arg: unknown) => unknown; next: Page; pages: true };
    const startPages = (given: Artifact | FeedDefinition, defined: ((param: unknown) => [Record<string, unknown>, unknown]) | unknown, ...more: unknown[]) => {
      // A feed definition (`startPages(todoFeed, arg)`): its functions, with the argument.
      const definition = 'pages' in given ? given : undefined;
      const artifact = definition ? definition.artifact : given as Artifact;
      const variablesOf = definition ? (param: unknown) => definition.variables(param, defined) : defined as (param: unknown) => [Record<string, unknown>, unknown];
      const rest = definition ? [(query: unknown, param: unknown) => definition.read(query, param, defined), definition.next] : more;
      // A list whose first page comes with its parent (`startPages(user, page, next)`): page
      // one is read from the parent's data; later pages from the entity read again.
      const feed = artifact.feed;
      const [source, page, next] = (feed ? rest : [undefined, ...rest]) as [Record<string, unknown> | undefined, Page, Page];
      const pages: unknown[] = [];
      for (let param: unknown = undefined, index = 0; index < 10; index++) {
        const [variables, resolved] = variablesOf(param);
        if (feed && index === 0) {
          pages.push(page(source, resolved));
        } else {
          let data = execute(artifact, variables) as Record<string, unknown>;
          for (const key of feed?.path ?? []) data = data[key] as Record<string, unknown>;
          // The entity read again is the one page one came with.
          for (const key of feed?.keys ?? []) expect(data[key]).toBe(source![key]);
          pages.push(page(data, resolved));
        }
        param = next(pages.at(-1), resolved);
        if (param == null) break;
      }
      return { pages, hasMore: false, loading: false, error: undefined, loadMore: async () => {} };
    };
    // The check is imported under a name the module does not use otherwise.
    const verifyName = /import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/.exec(code!)?.[1] ?? '$tactiqlVerify';
    const inlined = new Set<string>();
    const source = stripTypeScriptTypes(
      objectImports(code!)
        .replace(/import\s*\{[^}]*\}\s*from\s*'\.\.\/graphql';?/g, '')
        // A helper module next to it is inlined, and the helpers it imports, once each: one module runs. A library's (`hooks.d.ts`) is a stand-in below.
        .replace(/import\s*\{[^}]*\}\s*from\s*'\.\/(\w+)';?/g, (_, helper: string) => inlineHelper(helper, inlined))
        // (A module imported for what it does, `import './patch'`, too.)
        .replace(/import\s*'\.\/(\w+)';?/g, (_, helper: string) => inlineHelper(helper, inlined))
        .replace(/import \{ verifyArguments as [\w$]+ \} from "[^"]*";/, '')
        // (The members of the app's own the development guard is told of: told here.)
        .replace(/import \{ ownFields as ([\w$]+) \} from "[^"]*";\1\(([^)]*)\);/g, (_, _name: string, names: string) => (ownFields(...JSON.parse(`[${names}]`)), ''))
        // What the compiler installs of the runtime's features (`installLists()`): the stand-ins below have them.
        .replace(/import \{ install\w+ as ([\w$]+) \} from "@tactiql\/runtime\/\w+";\1\(\);/g, '')
        // `startQuery(todo)`: the runtime's own again (the object read again by its key, over startQuery below).
        .replace(/import \{ again as ([\w$]+), isTemporaryKey as ([\w$]+) \} from "[^"]*";/g, 'const $1 = $again, $2 = $isTemporaryKey;')
        // api.query()'s client, which a module of several kinds of query imports: `adhoc` runs those.
        .replace(/import \{ connect \} from "@tactiql\/runtime";/, '')
        // Signals, contexts and React's hooks: the stand-ins below.
        .replace(/import\s*\{[^}]*\}\s*from\s*'@preact\/signals';?/g, '')
        // (What the compiler adds to read a context, `import { useContext as $tactiql_useContext } from "react"`: the stand-in
        // under that name.)
        .replace(/import\s*\{([^}]*)\}\s*from\s*['"]react['"];?/g, (_, names: string) => names.split(',').map((part) => part.trim().split(/\s+as\s+/))
          .filter((part) => part.length === 2).map(([inner, outer]) => `const ${outer} = ${inner};`).join(''))
        .replace(/\bexport\s+(?=(?:async\s+)?function|const|let|class|abstract\s+class)/g, ''),
    );
    const module = new Function('startQuery', 'startMutation', 'startSubscription', 'startPages', verifyName, 'signal', 'createContext', 'useContext', 'use', 'useAction', '$later', '$again', '$isTemporaryKey', ...Object.keys(hooks), `${source}\nreturn { ${fn} };`);
    const value = await module(startQuery, startMutation, startSubscription, startPages, verifyArguments, signal, createContext, useContext, useContext, useAction, later, again, isTemporaryKey, ...Object.values(hooks))[fn](...args);
    return { value, sent };
  };

  /**
   * Compiles a module of api.query() calls with the argument check on and returns a caller
   * of its functions (each given a client, then `args`), with what each call sent. The
   * response comes in after the function returned: a change it makes to what the call
   * captured while the request is in flight reaches neither the variables nor the read.
   */
  const adhoc = (name: string) => {
    const { code, diagnostics } = compile(name, true);
    expect(failures(diagnostics)).toEqual([]);
    const verifyName = /import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/.exec(code!)?.[1] ?? '$tactiqlVerify';
    const source = stripTypeScriptTypes(objectImports(code!).replace(/import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?/g, '').replace(/\bexport\s+(?=(?:async\s+)?function|class|const)/g, ''));
    const sent: Record<string, unknown>[] = [];
    const connect = () => ({
      async query(artifact: Artifact, variables: () => [Record<string, unknown>, unknown], read: (data: unknown, captured: unknown) => unknown) {
        const [variableValues, captured] = variables();
        sent.push(variableValues);
        await Promise.resolve();
        const result = executeSync({ schema, document: parse(artifact.document), rootValue: rootValue(), variableValues: JSON.parse(JSON.stringify(variableValues)) });
        expect(result.errors).toBeUndefined();
        return read(guardData(JSON.parse(JSON.stringify(result.data)), artifact, variableValues), captured);
      },
    });
    const call = (fn: string, ...args: unknown[]) => new Function('connect', verifyName, `${source}\nreturn ${fn};`)(connect, verifyArguments)(undefined, ...args);
    return { call, sent, code: code! };
  };

  // Each generated program replaces the previous one. Keep these edits out of the full fixture project.
  const matrix = resolveConfig({ root: own, tsconfig: 'tsconfig.matrix.json', schema: 'schema.graphql', backend, keyFields: false });
  describe('every passed value against every kind of child argument', () => {
    let inline: Compiler;
    let native: Compiler;
    beforeAll(async () => {
      inline = await Compiler.create(matrix);
      native = await Compiler.create({ ...matrix, fragmentArguments: 'native' });
    });
    afterAll(() => {
      inline?.close();
      native?.close();
    });
    const groups = new Map<string, ReturnType<typeof cells>>();
    for (const cell of cells()) {
      const group = cell.id.split(' × ')[0]!;
      groups.set(group, [...(groups.get(group) ?? []), cell]);
    }

    it.each([...groups.keys()])('compiles every value passed to a %s child to a document that reads what is asked, or names what to change', async (group) => {
      const path = file('matrixCell.ts');
      const problems: string[] = [];
      const advice = /\b(Pass|pass|Use|use|Read|read|Compute|compute|Change|Move|Make|Give|give|Declare|Call|Write|Narrow|Provide|render)\b/;
      for (const cell of groups.get(group)!) {
        for (const [mode, each] of [['inline', inline], ['native', native]] as const) {
          let result;
          try {
            result = runnable(each.transform(path, cell.code, { verify: true })!);
          } catch (error) {
            problems.push(`${cell.id} (${mode}): the compiler throws ${(error as Error).message}`);
            continue;
          }
          const errors = failures(result.diagnostics);
          for (const error of errors) {
            if (error.code === 'TACTIQL2003') problems.push(`${cell.id} (${mode}): TACTIQL2003 ${error.message}`);
            else if (!advice.test(error.message)) problems.push(`${cell.id} (${mode}): ${error.code} says nothing to change: ${error.message}`);
          }
          if (cell.error) {
            if (!errors.length) problems.push(`${cell.id} (${mode}): compiles, but no query can compute the value passed`);
            continue;
          }
          if (errors.length) {
            problems.push(`${cell.id} (${mode}): ${errors.map((error) => `${error.code} ${error.message}`).join(' | ')}`);
            continue;
          }
          // Native fragment arguments are checked by parsing; the executor runs the inline documents.
          if (mode === 'native' || cell.compileOnly) {
            for (const operation of result.operations) {
              try {
                parse(operation.document, { experimentalFragmentArguments: true });
              } catch (error) {
                problems.push(`${cell.id} (native): the document does not parse: ${(error as Error).message}`);
              }
            }
            continue;
          }
          try {
            const { value } = await runCode(result.code!, 'Run', ...ARGS);
            if (JSON.stringify(value) !== JSON.stringify(cell.expected)) problems.push(`${cell.id}: reads ${JSON.stringify(value)}, the source ${JSON.stringify(cell.expected)}`);
          } catch (error) {
            problems.push(`${cell.id}: throws when run: ${(error as Error).message}`);
          }
        }
      }
      expect(problems).toEqual([]);
    });
  });

  it('reads a list a hook or helper keeps in a const from a method that takes a function, and returns', async () => {
    expect((await run('returnedConst.ts', 'Helper')).value).toEqual(['todo 1', 'todo 3']);
    expect((await run('returnedConst.ts', 'HelperFind')).value).toBe('user 2');
    expect((await run('returnedConst.ts', 'Hook')).value).toEqual([2, ['todo 1', 'todo 3']]);
    expect((await run('returnedConst.ts', 'HookMemo')).value).toEqual(['todo 3', 'todo 2', 'todo 1']);
    expect((await run('returnedConst.ts', 'FeedItems', 2)).value).toEqual(['todo 1', 'todo 2', 'todo 3']);
  });

  it('computes arguments written by several spreads of an arguments object as the object literal does, and what it says to write where it cannot compiles', async () => {
    type Args = { limit?: number | null; offset?: number | null };
    type P = { paging?: Args; more?: Args; big?: boolean };
    // The oracle: the object literal as JavaScript builds it, and what the server returns for it.
    const forms: Record<string, (p: P) => Args> = {
      TwoSpreads: (p) => ({ ...p.paging, ...p.more }),
      LiteralThenSpreads: (p) => ({ limit: 1, ...p.paging, ...p.more }),
      AndMember: (p) => ({ limit: 3, ...(p.big && { offset: 1 }) }),
      ConditionalMember: (p) => ({ limit: 3, ...(p.big ? { offset: 1 } : {}) }),
      NullishSpread: (p) => ({ limit: 2, ...(p.paging ?? {}) }),
      LaterWins: (p) => ({ ...p.paging, limit: 1, ...(p.big && { limit: 2 }) }),
    };
    const todos = ({ limit, offset }: Args) => ['1', '2', '3'].slice(offset ?? 0, limit == null ? undefined : (offset ?? 0) + limit);
    const inputs: P[] = [
      {}, { big: true }, { big: false }, { paging: { limit: 2 } }, { paging: { limit: 2, offset: 1 } }, { more: { limit: 1 } }, { more: { offset: 2 } },
      { paging: { limit: 2 }, more: { limit: undefined } }, { paging: { offset: 1 }, more: { offset: null } }, { big: true, paging: { limit: null } },
    ];
    for (const [form, build] of Object.entries(forms)) {
      for (const p of inputs) {
        const args = build(p);
        const { value, sent } = await run('spreadForms.ts', form, p);
        expect([form, p, value]).toEqual([form, p, todos(args)]);
        // Each variable sent is the object's value (as urql sends them: undefined left out, `null` sent); a literal is in the document.
        const json = JSON.parse(JSON.stringify(args)) as Record<string, unknown>;
        for (const [name, sentValue] of Object.entries(sent[0]!.variables ?? {})) expect([form, p, name, sentValue]).toEqual([form, p, name, json[name]]);
      }
    }
    // A fragment's arguments are what its callers pass: the message shows the expression, which compiles and computes the same.
    expect(errors('spreadFormErrors.ts')).toEqual(['6:39 TACTIQL1003']);
    expect(compile('spreadFormErrors.ts').diagnostics[0]!.message).toContain(
      'Compute "first" where comments is called and pass it as a parameter, as the object computes it: first = typeof p.more === "object" && p.more !== null && "first" in p.more ? p.more.first : 1.',
    );
    expect(compile('spreadFormAdvised.ts').diagnostics).toEqual([]);
    for (const more of [undefined, {}, { first: 3 }, { first: undefined }, { first: null }]) {
      const first = { first: 1, ...more }.first;
      expect([more, (await run('spreadFormAdvised.ts', 'Fragment', { more })).value]).toEqual([more, [Array.from({ length: first ?? 2 }, (_, index) => `c${index}`)]]);
    }
  });

  it('passes module values read through a namespace import, a static of a class or a default export as fragment arguments, and reads them in a fragment', async () => {
    expect(errors('moduleValueArgs.ts')).toEqual([]);
    for (const [fn, size] of [['Named', 32], ['Namespace', 32], ['Fixed', 24], ['Static', 48], ['DefaultExport', 99]] as const) {
      expect([fn, (await run('moduleValueArgs.ts', fn)).value]).toEqual([fn, [`avatar-${size}`]]);
    }
    // Read in the fragment: the query computes them where it starts, from the module that holds them.
    const read = await run('moduleValueArgs.ts', 'Read');
    expect(read.value).toEqual([['avatar-32', 'avatar-48', 'avatar-99']]);
    expect(read.sent[0]!.variables).toEqual({ size: 32, size_2: 48, size_3: 99 });
    // As props a child's field argument takes: computed where the query starts.
    const props = compile('moduleValueProps.tsx');
    expect(failures(props.diagnostics)).toEqual([]);
    expect(props.operations.map((operation) => operation.variables.map((variable) => variable.expr))).toEqual([
      ['(settings.AVATAR.size === undefined ? 32 : settings.AVATAR.size)'],
      ['(Config.size === undefined ? 32 : Config.size)'],
      ['(defaults.size === undefined ? 32 : defaults.size)'],
    ]);
    // A query started in the module whose default export it reads imports that module itself, the export having no name there.
    const self = compile('moduleSelf.ts', true);
    expect(failures(self.diagnostics)).toEqual([]);
    expect(self.code).toContain('import { default as $tactiql_default } from "./moduleSelf";');
    expect(self.code).toContain('{ size: $tactiql_default.size }');
  });

  it('computes module values read through a namespace import, a static of a class or a default export inside a definition, api.query() and a page function', async () => {
    expect(errors('moduleValuesDefined.ts')).toEqual([]);
    // defineQuery(): in its body, and as an argument's default.
    const defined = await run('moduleValuesDefined.ts', 'Defined');
    expect(defined.value).toEqual([['avatar-32'], ['avatar-48'], ['avatar-99'], ['avatar-48']]);
    expect(defined.sent.map((each) => each.variables)).toEqual([{ size: 32 }, { size: 48 }, { size: 99 }, { size: 48 }]);
    const { call, sent } = adhoc('moduleValuesDefined.ts');
    expect(await call('adhoc')).toEqual([['avatar-32', 'avatar-48', 'avatar-99']]);
    expect(sent).toEqual([{ size: 32, size_2: 48, size_3: 99 }]);
    // A feed: its page's argument and what is read of its pages.
    const feed = await run('moduleValuesDefined.ts', 'Feed');
    expect(feed.value).toEqual([['todo 1', 'avatar-32', 'avatar-99'], ['todo 2', 'avatar-32', 'avatar-99']]);
    expect(feed.sent[0]!.variables).toEqual({ first: 2, after: null, size: 32, size_2: 99 });
  });

  it("computes the language's conversions of primitives where the query starts: in an argument, a guard, a definition, a page function and a fragment argument", async () => {
    expect(errors('pureConversions.ts')).toEqual([]);
    const sent = async (fn: string, ...args: unknown[]) => (await run('pureConversions.ts', fn, ...args)).sent.map((each) => each.variables);
    expect(await sent('PureNumber', '2')).toEqual([{ limit: 2 }]);
    expect(await sent('PureParsed', '2px', '1e0')).toEqual([{ limit: 2, offset: 1 }]);
    expect(await sent('PureMath', 2.7, 0)).toEqual([{ limit: 1 }]);
    expect(await sent('PureTrimmed', '  ABCDE ')).toEqual([{ text: 'abcd' }]);
    expect(await sent('PureStringOf', 3, true)).toEqual([{ text: '33true' }]);
    expect(await sent('PureOptional', undefined)).toEqual([{ length: undefined }]);
    expect(await sent('PureOptional', ' ab ')).toEqual([{ length: 2 }]);
    expect(await sent('PureThrowing', 1.25, 1, 'a b')).toEqual([{ text: '1.3a%20b' }]);
    // The guard is the `@include` variable: the field is fetched where the code reads it, and only there.
    const shown = await run('pureConversions.ts', 'PureGuard', 'yes');
    expect([shown.value, shown.sent[0]!.variables]).toEqual(['todo 1', { include: true }]);
    const hidden = await run('pureConversions.ts', 'PureGuard', '');
    expect([hidden.value, hidden.sent[0]!.variables]).toEqual([null, { include: false }]);
    const defined = await run('pureConversions.ts', 'PureDefinition', '2');
    expect([defined.value, defined.sent[0]!.variables]).toEqual([['todo 1', 'todo 2'], { limit: 2 }]);
    const feed = await run('pureConversions.ts', 'PureFeed', '2');
    expect([feed.value, feed.sent[0]!.variables]).toEqual([['todo 1', 'todo 2'], { first: 2, after: null }]);
    // A fragment argument: folded into the document for literals, computed by the caller (by `globalThis`) for values.
    const literal = await run('pureConversions.ts', 'PureFragmentLiteral');
    expect([literal.value, literal.sent[0]!.variables]).toEqual([[['avatar-16', 2]], {}]);
    const passed = await run('pureConversions.ts', 'PureFragmentPassed', '4', ' abc ');
    expect([passed.value, passed.sent[0]!.variables]).toEqual([[['avatar-8', 3]], { first: 3, size: 8 }]);
    expect(compile('pureConversions.ts').code).toContain('{ first: ((label).trim()).length, size: globalThis.Math.max(globalThis.Number(size), 8) }');
  });

  it("refuses a call in an argument that is not one of the language's conversions of primitives, and says why", () => {
    expect(errors('pureConversionsErrors.ts')).toEqual([
      '7:38 TACTIQL1004', '12:38 TACTIQL1004', '18:38 TACTIQL1004', '23:38 TACTIQL1004', '29:38 TACTIQL1004', '36:27 TACTIQL1004', '43:27 TACTIQL1015',
      '48:37 TACTIQL1005', '58:89 TACTIQL1092', '69:38 TACTIQL1004',
    ]);
    const messages = failures(compile('pureConversionsErrors.ts').diagnostics).map((diagnostic) => diagnostic.message);
    expect(messages[0]).toContain('but it calls Number(): "box" is not a string, number or boolean by its declared type, and converting anything else may run code of its own');
    expect(messages[1]).toContain('but it calls Math.random(): Math.random() gives another value each time it is called.');
    expect(messages[2]).toContain('but it calls parseFloat(): "parseFloat" is a name this module declares, not the language\'s parseFloat().');
    expect(messages[3]).toContain('"text" may be an object by its declared type (string | { trim(): string; }), whose trim() is code of its own.');
    expect(messages[4]).toContain('but it calls params.get(). Of calls, only the language\'s conversions of strings, numbers and booleans are computed where the query starts');
    // Not the conversion: what it converts is declared after the query starts.
    expect(messages[5]).toContain('but "late" is declared after the query starts (line 35)');
    expect(messages[9]).toContain('but it calls String(): "result" is not a string, number or boolean by its declared type');
    expect(messages[7]).toContain('from the prop "size" of impureAvatarOf with the call size.toFixed() (it may throw on what it is given), which the query cannot compute');
    // What the conversion converts is named, not the conversion.
    expect(messages[8]).toContain('and "impureOutside" is neither.');
  });

  it('says to export the class whose static a fragment reads where a query of another module cannot import it, and the exported class runs', async () => {
    const hidden = failures(compile('moduleClassHiddenQuery.ts').diagnostics);
    expect(hidden.map((diagnostic) => `${basename(diagnostic.file)}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['moduleClassHidden.ts:9:30 TACTIQL1135']);
    expect(hidden[0]!.message).toContain('which imports "Sizes" from moduleClassHidden.ts for it, but that module does not export it. Export the class: export class Sizes { ... }');
    const shown = await runLinked('moduleClassShownQuery.ts', ['moduleClassShown.ts'], 'Shown');
    expect([shown.value, shown.sent[0]!.variables]).toEqual([['avatar-40'], { avatar: 40 }]);
  });

  it('follows a call of a method to a function put on its prototype, as to the method declared in the class', async () => {
    // A function written to a member is followed (see writes.ts), so this is not TACTIQL1001 any more: what it reads is selected.
    expect(errors('prototypeMethod.ts')).toEqual([]);
    expect((await run('prototypeMethod.ts', 'Extra')).value).toEqual(['todo 1', false]);
    expect((await run('prototypeMethodAdvised.ts', 'Extra')).value).toEqual(['todo 1', false]);
  });

  it('selects what a function taking a whole parameter reads of a copy of schema data on the data copied, and says what to pass when the copy holds other data', async () => {
    expect((await run('dataCopy.ts', 'Copy')).value).toEqual([true, 'todo 2']);
    expect((await run('dataCopy.ts', 'Override')).value).toEqual([true, 'x']);
    expect((await run('dataCopy.ts', 'Nested')).value).toBe('user 2');
    const action = await run('dataCopy.ts', 'Action');
    expect([action.value, action.sent.at(-1)]).toEqual([true, { operation: expect.stringMatching(/deleteTodoMutation$/), variables: { id: '2' } }]);
    expect(documents('dataCopy.ts').dataCopy_MixedQuery).toMatch(/\by\b/);
    // One error, at the copy: not one for each property it copies.
    expect(errors('dataCopyErrors.ts')).toEqual(['9:21 TACTIQL1007', '13:21 TACTIQL1007']);
    const messages = compile('dataCopyErrors.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(messages[0]).toBe(
      '"authorName" takes "t" whole, so what it reads of a copy is selected on the data copied, "first!", and the copy also holds "author: second!.author", ' +
        'which may hold other schema data that would not be selected. Pass the data itself, authorName(first!), and give "authorName" what you would write over it as a parameter of its own.',
    );
    expect(messages[1]).toContain('and the copy also spreads "second!"');
    expect(compile('dataCopyAdvised.ts').diagnostics).toEqual([]);
    expect((await run('dataCopyAdvised.ts', 'Other')).value).toBe('user 2');
  });

  it('selects what a component or function reads of a copy of schema data on the data copied, wherever the copy is made', () => {
    // Was: a copy handed to a component (in place, in a const, from a helper, as children or a render prop's value)
    // selected nothing and said nothing; one handed to a function did so unless written in place; a list of copies
    // selected every field one level deep, with TACTIQL1016 for each field that takes arguments, and not what the rows'
    // components read further down; copies handed to a package's grid did not select its columns' fields. A copy's type
    // is now the data's (`TypeFacts.copyOf`), so every rule that follows the data follows the copy.
    const documents = reportedDocuments('copyProps.tsx');
    const of = (name: string) => flat(documents[`copyProps_${name}Query`]!);
    const fields = (name: string) => [...of(name).matchAll(/\b([a-z]\w*)\b(?= |$)/g)].map((match) => match[1]).filter((field) =>
      !['query', 'fragment', 'on', 'todos', 'limit', '__typename'].includes(field!) && !/^todos_/.test(field!) && !/^copyProps_/.test(field!));
    expect(of('Override')).toMatch(/fragment copyProps_Show_todo on Todo \{ __typename author \{ __typename name \} \}/);
    expect(of('Plain')).toMatch(/copyProps_ShowText_todo on Todo \{ __typename text \}/);
    expect(of('InConst')).toMatch(/copyProps_Show_todo on Todo \{ __typename author \{ __typename name \} \}/);
    expect(of('FromHelper')).toMatch(/copyProps_Flagged_todo on Todo \{ __typename done \}/);
    // The rows of a list of copies, and what the row's own component reads of each.
    for (const name of ['ListOfCopies', 'FilteredCopies']) {
      expect(of(name)).toMatch(/copyProps_Table_rows on Todo \{ __typename id text \.\.\.copyProps_RowAuthor_row \}/);
      expect(of(name)).toMatch(/copyProps_RowAuthor_row on Todo \{ __typename author \{ __typename name \} \}/);
      expect(of(name)).not.toMatch(/comments|tags/);
    }
    expect(of('ListSpread')).toMatch(/copyProps_Plainlist_rows on Todo \{ __typename done id \}/);
    expect(of('NestedSpreadAttribute')).toMatch(/copyProps_ShowText_todo on Todo \{ __typename text \}/);
    expect(of('AsChildren')).toMatch(/copyProps_Slot_children on Todo \{ __typename tags \}/);
    expect(of('ThroughContext')).toMatch(/todos\(limit: 1\) \{ __typename text \}/);
    expect(of('RenderProp')).toMatch(/copyProps_Render_value on Todo \{ __typename done \}/);
    // A field written over is selected with the rest the fragment reads (its value is the one written), and nothing is said.
    expect(of('Overridden')).toMatch(/copyProps_ShowBoth_todo on Todo \{ __typename done text \}/);
    // Copies handed to a package's grid: as the rows themselves.
    expect(fields('PackageCopies')).toEqual(fields('PackageRows'));
    expect(fields('PackageRows')).toEqual(['author', 'name', 'done', 'text']);
    expect(of('TwoSpreads')).toMatch(/copyProps_ShowAuthor_todo on Todo \{ __typename author \{ __typename name \} text \}/);
    // The same copies handed to functions.
    expect(of('CallInConst')).toMatch(/copyProps_authorName_t on Todo \{ __typename author \{ __typename name \} \}/);
    expect(of('CallFromHelper')).toMatch(/copyProps_authorName_t on Todo \{ __typename author \{ __typename name \} \}/);
    expect(of('CallListOfCopies')).toMatch(/copyProps_texts_rows on Todo \{ __typename author \{ __typename name \} text \}/);
    // The data spread into an element's props, where the component takes its props as the data (was: TACTIQL1007 naming User
    // data, with TACTIQL1002 for note); and the rest of the data (was: only the key selected, and nothing said).
    for (const name of ['SpreadProps', 'SpreadPropsExtra', 'SpreadPropsCopy']) {
      expect(of(name)).toMatch(/copyProps_ShowProps_props on Todo \{ __typename author \{ __typename name \} text \}/);
    }
    expect(of('RestWhole')).toMatch(/copyProps_ShowWhole_todo on Todo \{ __typename author \{ __typename name \} text \}/);
    expect(of('RestCalled')).toMatch(/copyProps_authorName_t on Todo \{ __typename author \{ __typename name \} \}/);
    // Said: a copy in an object of a component that gets no fragment for it, as the data itself there; one handed to a
    // package function whose type lets it read anything (React's cloneElement, its props `Partial<any>` from the element: the
    // stub's took them as a function declared without a body, TACTIQL1007; before that "User data", with TACTIQL1016); the
    // rest of an object typed with the fields it keeps, an Omit that includes a field with arguments (one TACTIQL1016 naming
    // it: was TACTIQL1007 naming User data beside it); and a copy that also holds, under a field of the data copied, schema
    // data of another selection (of the same one, the field is selected there: OtherAuthor).
    expect(errors('copyProps.tsx')).toEqual([
      '67:14 TACTIQL1001', '71:32 TACTIQL1007', '94:57 TACTIQL1352', '121:33 TACTIQL1016', '188:21 TACTIQL1007', '211:28 TACTIQL1007',
    ]);
    expect(of('OtherAuthor')).toMatch(/todos\(limit: 2\) \{ __typename author \{ __typename \} \.\.\.copyProps_ShowAuthor_todo \}/);
    expect(of('OtherAuthor')).toMatch(/copyProps_ShowAuthor_todo on Todo \{ __typename author \{ __typename name \} text \}/);
    expect(compile('copyProps.tsx').diagnostics.find((diagnostic) => diagnostic.line === 121)!.message).toBe(
      '"rest" is passed as "todo", typed Omit<Todo, \'id\'>, which includes "note": note takes arguments, so the query cannot fetch it as a plain ' +
        'field. Type "todo" by the fields "ShowRest" reads, Pick<Todo, ...>, or leave note out as well: Omit<Todo, \'id\' | \'note\'>.',
    );
    expect(compile('copyProps.tsx').diagnostics.find((diagnostic) => diagnostic.line === 188)!.message).toBe(
      '"<ShowProps>" takes its props whole, so what it reads of them is selected on the data spread into them, "todo!", and they also hold ' +
        '"author={other!.author}", which may hold other schema data that would not be selected. Pass the data as a prop of its own, <ShowProps ' +
        "todo={todo!} />, typed with the data's type.",
    );
    expect(compile('copyProps.tsx').diagnostics.find((diagnostic) => diagnostic.line === 94)!.message).toContain('is Todo data handed to "cloneElement"');
    expect(compile('copyProps.tsx').diagnostics.find((diagnostic) => diagnostic.line === 211)!.message).toBe(
      '"{ ...todo, author: other.author }" is a copy of Todo data that also holds "author: other.author", other schema data: what <ShowAuthor> reads of the ' +
        'copy is selected on the data copied, so a field it reads of "author" would be missing. Pass the data itself, and what you write over it as a prop of its own.',
    );
  });

  it('says what a tag it cannot follow returns, with the advice to call the function by its name', () => {
    expect(errors('taggedByValue.ts')).toEqual(['6:10 TACTIQL1001']);
    const [tagged] = failures(compile('taggedByValue.ts').diagnostics);
    expect(tagged!.message).toContain('it is what the tag "tag" returns, and the compiler follows what a tag returns only where it names its functions');
    expect(tagged!.recipe).toBe('call-it-by-name');
  });

  it('follows a tag named where it is used that starts its own query as a call by name: what is read of it is added to that query', async () => {
    // Was: TACTIQL1001 on each, '"firstTodo" may run "firstTodo" (or any function of its type)': a tag got no consumer
    // fragment, though its function is named, as `firstTodo(strings)`'s is.
    expect(errors('taggedByName.ts')).toEqual([]);
    for (const [name, value] of [['ByName', 'todo 1'], ['ByConst', false], ['Imported', 'todo 2']] as const) {
      expect([name, (await runProgram('taggedByName.ts', 'taggedByName.ts', name)).value]).toEqual([name, value]);
    }
  });

  it('says to call a function chosen by ?: where it is chosen, and the advice runs', async () => {
    expect(compile('chosenFunction.ts').diagnostics[0]!.message).toContain(
      '"t" is a parameter of one of the two functions "pick" chooses between with "flag ? ... : ...", and a call of "pick" is not followed into a function chosen that way. ' +
        'Give each function a name and call the one chosen where it is chosen: const pickB = (t: Todo) => t.done; then flag ? text(todo) : pickB(todo) in place of pick(todo).',
    );
    expect((await run('chosenFunctionAdvised.ts', 'Chosen', true)).value).toBe('todo 1');
    expect((await run('chosenFunctionAdvised.ts', 'Chosen', false)).value).toBe(false);
    // Both functions written in the ?:: one error, whose advice names both, with the other read as related.
    const both = failures(compile('chosenFunction.ts').diagnostics).find((diagnostic) => diagnostic.line === 15)!;
    expect(errors('chosenFunction.ts')).toEqual(['9:43 TACTIQL1001', '15:38 TACTIQL1001']);
    expect(both.message).toContain('const chooseA = (t: Todo) => t.text; const chooseB = (t: Todo) => t.done; then flag ? chooseA(todo) : chooseB(todo) in place of choose(todo).');
    expect(both.message).toContain('The other function chosen reads it too (listed as related): this fixes both.');
    expect(both.related?.map((related) => `${related.line}:${related.column}`)).toEqual(['15:60']);
    expect((await run('chosenFunctionAdvised.ts', 'Both', true)).value).toBe('todo 1');
    expect((await run('chosenFunctionAdvised.ts', 'Both', false)).value).toBe(false);
    // Through an action of another module: one error, in the module with the code to change, and none where the action is.
    expect(errors('chosenAction.ts')).toEqual(['11:50 TACTIQL1001']);
    // (Was the fallback, "Receive the data as a parameter": the advice is to call each function by its name.)
    expect([...failures(compile('chosenFunction.ts').diagnostics), ...failures(compile('chosenAction.ts').diagnostics)].map((diagnostic) => diagnostic.recipe))
      .toEqual(Array(3).fill('call-it-by-name'));
    expect(errors('chosenActionHook.ts')).toEqual([]);
    // The fragment its mutation spreads for what chosenAction.ts passes is not made there: \`check\` of the hook's module alone
    // still shows that module's error, the cause, and not TACTIQL2004.
    const alone = compilerOf('chosenActionHook.ts').check([file('chosenActionHook.ts')]).diagnostics;
    expect(alone.map((diagnostic) => `${basename(diagnostic.file)}:${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['chosenAction.ts:11:50 TACTIQL1001']);
    expect(compile('chosenActionHook.ts').dependencies).toContain(file('chosenAction.ts'));
  });

  it('follows a prototype another module sets on a value, or a method it writes there, as a bundle runs it', async () => {
    // Was (main at e329c37): SetProto, ReflectProto, Dunder, Reexported, Namespaced and Unimported compiled with no
    // diagnostic and a query without done; each threw at the read of done (silent at build time).
    expect(compile('xprotoReaders.ts').diagnostics).toEqual([]);
    const done = { SetProto: false, ReflectProto: false, Dunder: false, Reexported: false, Namespaced: false, Unimported: false };
    const author = Object.fromEntries(['Define', 'Defines', 'Assign', 'Upgraded', 'Prepared', 'UpgradedElsewhere', 'ProtoDefine', 'ProtoDefines', 'ProtoAssign']
      .map((fn) => [fn, 'user 1']));
    for (const [fn, value] of Object.entries({ ...done, ...author })) {
      // The oracle: the program runs with what the document fetched; a read it does not fetch throws.
      expect([fn, (await runProgram('xprotoEntry.ts', 'xprotoReaders.ts', fn)).value]).toEqual([fn, value]);
    }
    // A prototype the compiler cannot tell, set in another module: TACTIQL1055 naming that write.
    expect(compile('xprotoUnknownReader.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`)).toEqual([
      '6:10 TACTIQL1055[declare-method-in-class] Cannot see which functions "xUnknown.render" may be: it is called with schema data, and what those ' +
        'functions read has to be added to the query, but "Object.setPrototypeOf(xUnknown, loadPrototype())" (xprotoUnknown.ts:7:3) sets the prototype ' +
        'of a value it may be called on to one the compiler does not follow. Declare the method in a class and make an instance of it ' +
        '(`class Done extends Base { override render(todo: Todo) { ... } }`, `new Done().render(todo)`), or call the function by its name (`renderDone(todo)`).',
    ]);
    expect((await run('xprotoUnknownAdvice.ts', 'Unknown')).value).toBe(false);
  });

  it('follows a const Map another module exports and nothing changes, as a bundle runs it, and names the module that changes one', async () => {
    // Was (main at e329c37): Imported, Namespaced and Reexported TACTIQL1007, Literal TACTIQL1055 (a function a call returns).
    // (Getter, Picked, FixedBox and AssignedBox were followed on main: what another module exports holds there.)
    expect(compile('xmapReaders.ts').diagnostics).toEqual([]);
    const expected: Record<string, [unknown[], unknown]> = {
      Imported: [['done'], 'false'], ImportedAuthor: [['author'], 'user 1'], Literal: [[], 'false'], Namespaced: [['author'], 'user 1'],
      Reexported: [['done'], 'false'], Getter: [[], 'false'], Picked: [['author'], 'user 1'], FixedBox: [[], 'false'], AssignedBox: [[], 'todo 1'],
    };
    for (const [name, [args, value]] of Object.entries(expected)) {
      const fn = name === 'ImportedAuthor' ? 'Imported' : name;
      expect([name, (await runProgram('xmapEntry.ts', 'xmapReaders.ts', fn, ...args)).value]).toEqual([name, value]);
    }
    // One another module adds to (in a module no reader imports), or hands to a function: TACTIQL1055 naming that use.
    expect(compile('xmapRefused.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`)).toEqual([
      expect.stringMatching(/^6:10 TACTIQL1055\[keep-a-key\] .*"added" is changed at xmapSetter\.ts:3:1 \(`added\.set\('text', mapText\)`\), so the functions it holds/),
      expect.stringMatching(/^9:10 TACTIQL1055\[keep-a-key\] .*"handed" is handed on at xmapHandOn\.ts:7:1 \(`fill\(handed\)`\), so the functions it holds/),
    ]);
  });

  // QA pass 8 (FINDINGS-qa8-compiler.md): each program as the finding writes it, and its neighbours, run as a bundle runs them.
  it('follows a method another module replaces through a value that is no class name: a loop, forEach, for…in, a helper (QA8 #3, #12)', async () => {
    // Was (main at 0207e71): every reader compiled with no diagnostic and a query of text only; each threw at the read of done.
    // (Unrelated, #13: TACTIQL1055 on main, see the next test. Own and OwnSet, #25: fetched done too.)
    expect(compile('qa8ProtoReaders.ts').diagnostics).toEqual([]);
    const expected = { Loop: 'false', Each: 'false', In: 'false', Help: 'false', HelpAssign: 'false', Unrelated: 'todo 1', Own: 'todo 1', OwnSet: 'todo 1' };
    for (const [fn, value] of Object.entries(expected)) {
      expect([fn, (await runProgram('qa8ProtoReaders.ts', 'qa8ProtoReaders.ts', fn)).value]).toEqual([fn, value]);
    }
    // Onto the prototype of a value whose type says nothing (`C: any`): TACTIQL1055 naming the write and the parameter to type.
    expect(compile('qa8ProtoLooseReader.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`)).toEqual([
      '5:10 TACTIQL1055[declare-method-in-class] Cannot see which functions "qaLoose.showLoose" may be: it is called with schema data, and what those ' +
        'functions read has to be added to the query, but "C.prototype.showLoose" (qa8ProtoLoose.ts:8:3) writes "showLoose" onto the prototype of "C", ' +
        'whose type says nothing (`any`), so it may be this class\'s. Give "C" the type of the classes it is given (`C: typeof View`), or declare the ' +
        'method in a class and make an instance of it (`class Done extends View { override render(todo: Todo) { ... } }`).',
    ]);
  });

  it('keeps a method that Object.assign of a const of other members leaves alone, and one an instance field shadows (QA8 #13, #25)', () => {
    // Was (main at 0207e71): Unrelated TACTIQL1055 ("writes \"a member\""); Own and OwnSet selected done, which nothing reads.
    const docs = documents('qa8ProtoReaders.ts');
    expect(docs.qa8ProtoReaders_UnrelatedQuery).toMatch(/\btext\b/);
    expect(docs.qa8ProtoReaders_UnrelatedQuery).not.toMatch(/\bdone\b/);
    for (const name of ['qa8ProtoReaders_OwnQuery', 'qa8ProtoReaders_OwnSetQuery']) {
      expect([name, /\bdone\b/.test(docs[name]!), /\btext\b/.test(docs[name]!)]).toEqual([name, false, true]);
    }
  });

  it('follows every function a const Map or list holds through iterating it, and names an iterable it cannot see into (QA8 #5, #6)', async () => {
    // Was (main at 0207e71): ValuesFrom, SpreadMap, FromMap, SpreadValues and SpreadEntries compiled with no diagnostic and a query of
    // neither field; ForOf, ForOfValues, ForOfEntries, ListValues and ListEntries selected text only (the first function, as the
    // checker types the value). Each threw at a read.
    expect(compile('qa8MapReaders.ts').diagnostics).toEqual([]);
    for (const fn of exported('qa8MapReaders.ts')) {
      expect([fn, (await runProgram('qa8MapReaders.ts', 'qa8MapReaders.ts', fn)).value]).toEqual([fn, ['todo 1', 'false']]);
    }
    // Was: ValuesNext and MappedFrom selected text only; SetOf text only. Now: TACTIQL1055 naming the value.
    expect(compile('qa8MapRefused.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '6:10 TACTIQL1055[call-function-list]', '9:10 TACTIQL1055[call-function-list]', '13:30 TACTIQL1055[call-function-list]',
    ]);
    expect(compile('qa8MapRefused.ts').diagnostics[2]!.message).toContain('what "qaMapSet" hands out when iterated is out of sight');
  });

  it('follows a call of what any of several factories returns (QA8 #7)', async () => {
    // Was (main at 0207e71): each selected what the first factory's function reads only; the others threw at their read.
    expect(compile('qa8Factories.ts').diagnostics).toEqual([]);
    expect((await run('qa8Factories.ts', 'Picked', false)).value).toBe('false');
    expect((await run('qa8Factories.ts', 'PickedOfThree', 2)).value).toBe('user 1');
    expect((await run('qa8Factories.ts', 'PickedOrDefault', false)).value).toBe('false');
    expect((await run('qa8Factories.ts', 'PickedTwice', false)).value).toBe('false');
  });

  it('reads `dynamic({ loader })`, and refuses a loader or `default` a later spread may replace (QA8 #1, #2, #14)', async () => {
    // Was (main at 0207e71): FromShorthand TACTIQL1055 (a library wrapper); FromSpreadFirst and FromOptionsFirst followed.
    expect(compile('qa8Lazy.tsx').diagnostics).toEqual([]);
    expect((await runProgram('qa8Lazy.tsx', 'qa8Lazy.tsx', 'FromShorthand')).value).toBe('todo 1');
    expect((await runProgram('qa8Lazy.tsx', 'qa8Lazy.tsx', 'FromSpreadFirst')).value).toBe('todo 1');
    expect((await runProgram('qa8Lazy.tsx', 'qa8Lazy.tsx', 'FromOptionsFirst')).value).toBe('false');
    // Was: both followed the first `default` / `loader` with no diagnostic (the program may render the other).
    const refused = compile('qa8LazyRefused.tsx').diagnostics;
    expect(refused.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual(['8:11 TACTIQL1055[write-loader-in-place]', '14:11 TACTIQL1055[write-loader-in-place]']);
    expect(refused[0]!.message).toContain('"...m.qaOverride" is written after `default` and may replace the component');
    expect(refused[1]!.message).toContain('"...config" is written after its `loader` and may replace it');
  });

  it('follows a function written in an entry of a const Map, of this module or another (QA8 #21)', async () => {
    // Was (main at 0207e71): Get, GetDone and Local TACTIQL1001 at the read in the function and TACTIQL1007 at the call (only named
    // functions get a fragment); Iterated selected text only.
    expect(compile('qa8MapInlineReaders.ts').diagnostics).toEqual([]);
    const expected = { Get: 'todo 1', GetDone: 'false', Iterated: ['todo 1', 'false'], Local: 'user 1' };
    for (const [fn, value] of Object.entries(expected)) {
      expect([fn, (await runProgram('qa8MapInlineReaders.ts', 'qa8MapInlineReaders.ts', fn)).value]).toEqual([fn, value]);
    }
  });

  it('follows a function a parameter\'s default gives, called where nothing is passed for it (QA8 #4)', async () => {
    // Was (main at 0207e71): TACTIQL1001 at each default's read ("Cannot tell where \"todo\" comes from"); Given compiled.
    expect(compile('qa8Defaults.ts').diagnostics).toEqual([]);
    const expected = { Default: 'todo 1', Given: 'false', NamedDefault: 'user 1', Applied: 'false' };
    for (const [fn, value] of Object.entries(expected)) expect([fn, (await run('qa8Defaults.ts', fn)).value]).toEqual([fn, value]);
  });

  // QA9: the checker's declaration taken for the function a value-callee runs, place by place (see oracleMatrix.test.ts).
  it('runs a parameter\'s default where the argument passed may be undefined, as well as what is passed (QA9)', async () => {
    // Was (merge/an-8 at 113e9e0): done only, silently (the default has a fragment since QA8 #4, and only the argument was
    // followed); main at 65e8e9c7: TACTIQL1001 at each default's read.
    expect(compile('qa9Defaults.ts').diagnostics).toEqual([]);
    for (const fn of ['MaybeGiven', 'MaybeAliased', 'MaybeApplied']) {
      expect([fn, (await run('qa9Defaults.ts', fn, true)).value, (await run('qa9Defaults.ts', fn, false)).value]).toEqual([fn, 'todo 1', 'false']);
    }
  });

  it('follows every function of a const Map through map.forEach (QA9)', async () => {
    // Was (main at 65e8e9c7): TACTIQL1055 at the call in the callback.
    expect(compile('qa9MapForEach.ts').diagnostics).toEqual([]);
    expect((await run('qa9MapForEach.ts', 'EachValue')).value).toEqual(['todo 1', 'false']);
    expect((await run('qa9MapForEach.ts', 'EachKeyed')).value).toEqual(['text:2:todo 1', 'done:2:false']);
  });

  it('reads what each function a value-callee may be returns, not what the first one does (QA9)', async () => {
    // Was (main at 65e8e9c7): Aliased, Keyed, EitherObject, FromMap TACTIQL1001 (the candidates are typed through an alias, so
    // the checker names no function); typed by inference instead, the second's result fetched only `author { __typename }`.
    // MethodAlias (a method a prototype write replaces, read into a const) selected the comment's author without its name.
    expect(compile('qa9Returned.ts').diagnostics).toEqual([]);
    for (const fn of ['Aliased', 'Keyed', 'EitherObject']) {
      expect([fn, (await run('qa9Returned.ts', fn, true)).value, (await run('qa9Returned.ts', fn, false)).value]).toEqual([fn, 'user 1', 'user 9']);
    }
    expect([(await run('qa9Returned.ts', 'FromMap', true)).value, (await run('qa9Returned.ts', 'FromMap', false)).value]).toEqual(['user 2', 'user 9']);
    expect((await run('qa9Returned.ts', 'MethodAlias')).value).toBe('user 2');
    expect(documents('qa9Returned.ts').qa9Returned_MethodAliasQuery).toMatch(/comments[^}]*author \{[^}]*\bname\b/);
  });

  it('runs every function a pattern binding or a helper writing into a const may hold (QA9)', async () => {
    // Was (main at 65e8e9c7): the first function only, silently: Destructured selected text (qaMakeText, which the checker
    // names), WrittenByHelper text (qaSetHeldDone's write into the object through its parameter unseen).
    expect(compile('qa9Callees.ts').diagnostics).toEqual([]);
    for (const fn of ['Destructured', 'WrittenByHelper']) {
      expect([fn, (await run('qa9Callees.ts', fn, true)).value, (await run('qa9Callees.ts', fn, false)).value]).toEqual([fn, 'todo 1', 'false']);
    }
  });

  it('reads what the action of each hook a value may be returns (QA9)', async () => {
    // Was (main at 65e8e9c7): useQaAddDone's mutation selected nothing, silently: the run was useQaAdd's only.
    expect(compile('qa9Actions.ts').diagnostics).toEqual([]);
    expect([(await run('qa9Actions.ts', 'EitherHook', true)).value, (await run('qa9Actions.ts', 'EitherHook', false)).value]).toEqual(['a', 'b']);
  });

  it('selects what the caller reads of a member of the mutation result an action returns (AN audit)', async () => {
    // AN's program, `mutation.addTodo(...).author` returned by the action, reads author off the promise: undefined whatever is
    // selected, refused as TACTIQL1350 (below). Written with await or .then, each way the member leaves
    // the action is followed: the caller's reads are selected under it.
    const docs = Object.fromEntries(Object.entries(documents('actionMembers.ts')).map(([name, text]) => [name.replace(/^actionMembers_/, ''), text.replace(/\s+/g, ' ')]));
    const author = /addTodo\(text: \$text\) \{ __typename author \{ __typename name \} \}/;
    for (const name of ['Then_addTodoMutation', 'Destructured_addTodoMutation', 'InObject_addTodoMutation']) expect([name, docs[name]]).toEqual([name, expect.stringMatching(author)]);
    expect(docs.useAddDone_addTodoMutation).toContain('addTodo(done: true, text: $text) { __typename author { __typename name } }');
    expect(docs.useAdd_addTodoMutation).toContain('addTodo(text: $text) { __typename text }');
    expect(docs.ListItem_addTodosMutation).toContain('addTodos(texts: $texts) { __typename text }');
    expect(docs.Optional_updateTodoMutation).toContain('{ __typename author { __typename name } }');
    expect(docs.Deeper_addTodoMutation).toContain('author { __typename todoPages_cfae54d3: todoPages(first: 1) { __typename edges { __typename } } }');
    const runs: unknown[] = [];
    for (const [fn, ...args] of [['Member'], ['Narrowed', true], ['Narrowed', false], ['Then'], ['Destructured'], ['InObject'], ['Deeper']] as [string, ...unknown[]][]) {
      runs.push([fn, ...args, (await run('actionMembers.ts', fn, ...args)).value]);
    }
    expect(runs).toEqual([
      ['Member', 'user 9'], ['Narrowed', true, 'x'], ['Narrowed', false, 'user 9'], ['Then', 'user 9'], ['Destructured', 'user 9'], ['InObject', ['user 9', 'o']], ['Deeper', 1],
    ]);
  });

  it("refuses a member read off a mutation call's promise, naming it (TACTIQL1350, AN's audit)", () => {
    const result = compile('actionMembersRefused.ts');
    const found = result.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.message.match(/^"([^"]+)"/)?.[1]}`);
    expect(found).toEqual([
      '7:38 TACTIQL1350 author',
      '18:50 TACTIQL1350 0',
      '19:48 TACTIQL1350 author',
      '21:13 TACTIQL1350 author',
      '21:21 TACTIQL1350 text',
      '24:55 TACTIQL1350 author',
      '29:10 TACTIQL1350 done',
    ]);
    expect(result.diagnostics[0]!.message).toBe('"author" is read off the promise mutation.addTodo(...) returns (a mutation\'s call is sent and resolves later), not off its result: ' +
      'it is undefined, whatever the mutation selects. Await it first, (await mutation.addTodo(...)).author, or take it in .then((result) => result.author).');
    expect(result.diagnostics.every((diagnostic) => diagnostic.recipe === 'await-first')).toBe(true);
  });

  it('follows a mutation\'s promise where it goes: a const, a helper returning it, ?:, Promise.all; a let set again is said (QA12 #4)', () => {
    // Was (main at 723c9554): only a member read on the call itself was TACTIQL1350; through `const pending`, `send()`, a
    // conditional or an unawaited Promise.all the read was undefined at run time, and the mutation selected nothing under it, silently.
    const result = compile('mutationPromiseHeld.ts');
    expect(result.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.severity} ${diagnostic.message.match(/^"([^"]+)" is read off (\S+)/)?.slice(1).join(' ')}`)).toEqual([
      '8:10 TACTIQL1350 error author "pending",',
      '15:10 TACTIQL1350 error author "send()",',
      '21:10 TACTIQL1350 error author the',
      '27:10 TACTIQL1350 error 0 "Promise.all([mutation.addTodo({',
      '35:10 TACTIQL1350 warning author "pending",',
    ]);
    expect(result.diagnostics[0]!.message).toContain('Await it first, (await pending).author, or take it in .then((result) => result.author).');
    expect(result.diagnostics[3]!.message).toContain('a promise of what mutation.addTodo(...) resolves to');
    expect(result.diagnostics[3]!.message).toContain('(await Promise.all([mutation.addTodo({ text })]))[0]');
    expect(result.diagnostics[4]!.message).toContain('the compiler cannot tell which here');
  });

  it('selects what is read of a mutation\'s result awaited, in .then or [\'then\'], through Promise.all or use() (QA12 #4, #5)', async () => {
    // Was (main at 723c9554): `mutation.addTodo(...)['then'](...)` was TACTIQL1350, "'then'" read off the promise.
    const result = compile('mutationPromiseUnwrapped.ts');
    expect(result.diagnostics).toEqual([]);
    for (const operation of result.operations.filter((each) => !each.name.endsWith('_Void_addTodoMutation'))) {
      expect([operation.name, operation.document.replace(/\s+/g, ' ')]).toEqual([operation.name, expect.stringContaining('addTodo(text: $text) { __typename author { __typename name } }')]);
    }
    const runs: unknown[] = [];
    for (const fn of ['NamedThen', 'BracketThen', 'All', 'SeparateAwait', 'ReturnedAwaited']) runs.push([fn, (await run('mutationPromiseUnwrapped.ts', fn, 'x')).value]);
    expect(runs).toEqual(['NamedThen', 'BracketThen', 'All', 'SeparateAwait', 'ReturnedAwaited'].map((fn) => [fn, 'user 9']));
  });

  it('follows a mutation\'s promise through Promise.resolve, an array, a function called on the spot, .finally; a ref or state by its type (QA13 #11)', () => {
    // Was (main at 72b29a08): none of these was TACTIQL1350; each read is undefined at run time, and the mutation selected nothing under it.
    expect(errors('mutationPromiseFollowed.ts')).toEqual(['7:10', '14:10', '21:10', '27:10', '33:10', '41:10', '48:10'].map((at) => `${at} TACTIQL1350`));
    const messages = compile('mutationPromiseFollowed.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(messages[0]).toContain('"author" is read off "Promise.resolve(mutation.addTodo({ text }))", a promise of what mutation.addTodo(...) resolves to');
    expect(messages[2]).toContain('Await it first, (await list[0]).author');
    expect(messages[5]).toBe('"author" is read off "ref.current", which holds a promise (Promise<Todo>), as a mutation\'s call returns, not its result: ' +
      'it is undefined, whatever the mutation selects. Await it first, (await ref.current).author, or take it in .then((result) => result.author).');
  });

  it('selects what is read of a mutation\'s result unwrapped where it goes; members every promise has and a Promise of the project\'s are no TACTIQL1350 (QA13 #11, #12, #17)', async () => {
    // Was (main at 72b29a08): ComputedThen (`[key]`, `key = 'then'`), PromiseToString and ShadowedPromise were TACTIQL1350.
    const result = compile('mutationPromiseFollowedFine.ts');
    expect(result.diagnostics).toEqual([]);
    const author = (name: string) => result.operations.find((operation) => operation.name === `mutationPromiseFollowedFine_${name}_addTodoMutation`)?.document.replace(/\s+/g, ' ');
    for (const name of ['Resolved', 'AsyncWrapped', 'Destructured', 'ThenByName', 'ForAwait', 'ComputedThen']) {
      expect([name, author(name)]).toEqual([name, expect.stringContaining('author { __typename name } }')]);
    }
    const runs: unknown[] = [];
    for (const fn of ['Resolved', 'AsyncWrapped', 'Destructured', 'ThenByName', 'ForAwait', 'ComputedThen', 'PromiseToString', 'PromiseTag', 'ShadowedPromise']) {
      runs.push([fn, (await run('mutationPromiseFollowedFine.ts', fn, 'x')).value]);
    }
    expect(runs).toEqual([
      ...['Resolved', 'AsyncWrapped', 'Destructured', 'ThenByName', 'ForAwait', 'ComputedThen'].map((fn) => [fn, 'user 9']),
      ['PromiseToString', '[object Promise]'], ['PromiseTag', 'Promise'], ['ShadowedPromise', 'local author'],
    ]);
    // One imported from a module of the project is not the global either; the global with members a project file adds
    // to it is still the library's.
    expect(compile('mutationPromiseImported.ts').diagnostics).toEqual([]);
    expect(errors('mutationPromiseAugmented.ts')).toEqual(['7:10 TACTIQL1350']);
  });

  it('refuses what an iterator hands out, a Set\'s items, a generator\'s, an iterable class\'s, a parameter typed after a function (QA9)', () => {
    // Was (main at 65e8e9c7): ShowsNext, Generated, Iterable and ParameterTyped selected text only, silently (the method or the
    // first function the type was made from: qaMakeText for `make: typeof qaMakeText`); SetEach TACTIQL1055.
    // Generated (36:35) was refused until the matrix's components (item 3 of the round after QA10): a generator's items are
    // what it yields, followed now, both functions' reads in its query.
    expect(errors('qa9Refused.ts')).toEqual(['28:10 TACTIQL1055', '32:30 TACTIQL1055', '40:36 TACTIQL1055', '46:10 TACTIQL1055']);
    const generated = compile('qa9Refused.ts').operations.find((operation) => operation.name === 'qa9Refused_GeneratedQuery')?.document ?? '';
    expect([/\btext\b/.test(generated), /\bdone\b/.test(generated)]).toEqual([true, true]);
  });

  it('follows each function a value callee may be where a list is filled and where a parameter is typed any', () => {
    // Was (a2eb08a1): FillEither selected no text on the viewer's todos (what addSecond puts in the list was not followed,
    // only addFirst, the function the checker names), and AnyEither compiled without TACTIQL1160, fetching no done: both silent.
    const result = compile('valueCalleeSites.tsx');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['25:24 TACTIQL1160']);
    const fill = result.operations.find((operation) => operation.name === 'valueCalleeSites_FillEitherQuery')!.document.replace(/\s+/g, ' ');
    expect(fill).toMatch(/viewer \{ __typename todos \{ __typename (id )?text/);
    // A hook a value names, reading a context: each hook's context, the reads in each provider's query (as before: pinned).
    const context = result.operations.find((operation) => operation.name === 'valueCalleeSites_ContextEitherQuery')!.document.replace(/\s+/g, ' ');
    expect(context).toMatch(/todos\(limit: 1\) \{ __typename (id )?text/);
    expect(context).toMatch(/viewer \{ __typename (id )?todos \{ __typename (id )?text/);
  });

  it("takes a type predicate's check around a read as the document's own condition: tactiql why lists no guard dropped there", () => {
    // With isDone declared to return boolean, why lists `isDone(todo)` as a guard the query drops (checked: 1 dropped).
    expect(errors('guardPredicate.ts')).toEqual([]);
    const text = whyFile(compilerOf('guardPredicate.ts'), file('guardPredicate.ts'))!.find((result) => result.read?.text === 'todo.text')!;
    expect(text.operations.length).toBeGreaterThan(0);
    expect(text.operations.map((inclusion) => inclusion.dropped?.length ?? 0)).toEqual(text.operations.map(() => 0));
  });

  // A component a parameter names inside <Later> is followed to both components, and each is a part, as by name
  // (was, on AN's tree alone: both reads fetched with the first part and TACTIQL1345).
  it('defers a component a parameter names inside <Later> as one rendered by name', () => {
    const result = compile('laterParameterTag.tsx');
    expect(result.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([]);
    const each = result.operations.find((operation) => operation.name === 'laterParameterTag_EachLaterQuery')?.document ?? '';
    expect((each.match(/@defer/g) ?? []).length).toBe(2);
    // A part per component the parameter may be, labelled after it (AP-b afbd0d4f with AN's following).
    expect(result.operations.find((operation) => operation.name === 'laterParameterTag_EachLaterQuery')?.parts?.map((part) => part.label)).toEqual([
      'laterParameterTag_EachLater_ReadDone', 'laterParameterTag_EachLater_ReadText',
    ]);
  });

  it('follows a feed, a hook\'s own query and a context of either of two hooks (QA9, followed on main too)', () => {
    const docs = documents('qa9Proof.tsx');
    for (const name of ['qa9Proof_useQaOpenPagesQuery', 'qa9Proof_useQaDonePagesQuery', 'qa9Proof_useQaFirstQuery', 'qa9Proof_useQaSecondQuery']) {
      expect([name, /\btext\b/.test(docs[name] ?? '')]).toEqual([name, true]);
    }
    for (const name of ['qa9Proof_EitherContextQuery', 'qa9Proof_EitherContextQuery2']) expect([name, /\bdone\b/.test(docs[name] ?? '')]).toEqual([name, true]);
  });

  it('keeps a hoisted value that can throw behind a call of a value that may be a function that throws (QA9)', () => {
    // Was (main at 65e8e9c7): Reassigned and Passed hoisted `1n / n` to the query start, silently: the checker names qaQuiet
    // for the `let`, a function type for the parameter, neither of which throws; Passed(0n) threw a RangeError, not 'zero input'.
    expect(errors('qa9Throwing.ts')).toEqual(['23:27 TACTIQL1015', '30:27 TACTIQL1015']);
    // Either of two functions that cannot throw: the value is a variable of the query, as before.
    const either = compile('qa9Throwing.ts').operations.find((operation) => operation.name === 'qa9Throwing_EitherQuietQuery');
    expect(either?.document).toContain('$limit');
  });

  it('keeps a hoisted value that can throw behind a library call, a function declared without code, a getter or a read of what `!` asserts (QA10)', () => {
    // Was (main at 114d2fa0): each of these but AssertBefore hoisted `1n / n` to the query start, silently: a library call
    // was taken not to throw, and a function or getter declared without code too. JsonBefore compiled to
    // `startQuery(..., { limit: 1n / n > 0n ? 1 : 2 })` before `JSON.parse(raw)`: JsonBefore('not json', 0n) threw a RangeError, not a SyntaxError.
    expect(errors('qa10Library.ts')).toEqual([
      '16:27 TACTIQL1015', '21:34 TACTIQL1015', '26:38 TACTIQL1015', '31:35 TACTIQL1015', '36:27 TACTIQL1015', '41:27 TACTIQL1015', '46:31 TACTIQL1015', '51:35 TACTIQL1015',
    ]);
    // Math's of numbers, Array.isArray, Number.isInteger and Object.is cannot throw: the value is a variable of the query, as before.
    const quiet = compile('qa10Library.ts').operations.find((operation) => operation.name === 'qa10Library_QuietBeforeQuery');
    expect(quiet?.document).toContain('$limit');
  });

  it('follows functions made by functions as deep as the source nests them, and calls returning calls past 8 while none repeats', async () => {
    // Was (main at e329c37): Call12, Call30 TACTIQL1055 at the call and TACTIQL1001 at the function made (named only 8 factories up);
    // Hops12 TACTIQL1055 naming "hop12_9()" (followed 8 calls deep). A factory calling itself still stops at 8 (returnedFnErrors.ts).
    expect(compile('deepFactories.ts').diagnostics).toEqual([]);
    for (const fn of ['Call3', 'Call8', 'Call9', 'Call12', 'Call30']) expect([fn, (await run('deepFactories.ts', fn)).value]).toEqual([fn, 'false0']);
    for (const fn of ['Hops8', 'Hops12']) expect([fn, (await run('deepFactories.ts', fn)).value]).toEqual([fn, 'false']);
  });

  it('renders a component lazy() or dynamic() loads as one imported: its reads in the query, run with the chunk loaded later', async () => {
    // Was (main at e329c37): each TACTIQL1055 at the tag ("Import the component and render it by its name").
    expect(compile('lazyParents.tsx').diagnostics).toEqual([]);
    const expected: Record<string, [unknown[], unknown]> = {
      FromDefault: [[], 'todo 1'], FromThenDefault: [[], 'false'], FromAwaitDefault: [[], 'false'], FromBlock: [[], 'todo 1'],
      FromDynamicThen: [[], 'false'], FromDynamicAwait: [[], 'false'], FromDynamicPattern: [[], 'false'], FromDynamicOptions: [[], 'todo 1'],
      FromDynamicLoader: [[], 'todo 1'], FromPreact: [[], 'todo 1'], FromMemoOfLazy: [[], 'todo 1'], FromLazyOfMemo: [[], 'user 1'],
      FromLazyOfRef: [[], 'user 1'], FromConstLoader: [[], 'todo 1'], FromImportedLoader: [[], 'false'], FromArgument: [[5], 'avatar-5'],
      FromList: [[], ['todo 1', 'todo 2']], FromSuspense: [[], 'false'],
    };
    for (const [fn, [args, value]] of Object.entries(expected)) {
      // The oracle: the parent renders, the lazy component suspends on its chunk, the render after it reads what the query fetched.
      const ran = await runProgram('lazyParents.tsx', 'lazyParents.tsx', fn, ...args);
      expect([fn, ran.value, ran.sent.length]).toEqual([fn, value, 2]);
    }
    // What it reads counts as a static import's does: `tactiql why` names the hop, the insert check (TACTIQL1129), the screen's fixture.
    const read = why(ownCompiler, file('lazyDetails.tsx'), 5, 18)!.operations.find((inclusion) => inclusion.operation.name === 'lazyParents_FromDefaultQuery')!;
    expect(read.through).toEqual([{ fragment: 'lazyDetails_LazyDetails_todo', call: "lazy(() => import('./lazyDetails'))" }]);
    expect(compile('lazyInsert.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code} ${d.message}`)).toEqual([
      expect.stringMatching(/^9:108 TACTIQL1129 The value addTodo\(\) inserts into query\.todos\(\{ limit: 30 \}\) has no "text", which lazyDetails_LazyDetails_todo \(lazyDetails\.tsx:5\) reads/),
    ]);
    expect(screenFixtureOf(ownCompiler, 'FromLazyOfMemo', { files: [file('lazyParents.tsx')] })!.code).toBe("mockClient({ query: { todos: [{ author: { name: 'name' } }] } })");
  });

  it('<Later>: the parent renders with the first part of the response, the children of <Later> once their part came', async () => {
    const documents = Object.fromEntries(compile('laterParts.tsx').operations.map((operation) => [operation.name, operation.document.replace(/\s+/g, ' ')]));
    expect(documents).toEqual({
      laterParts_ReadOutsideQuery: expect.stringContaining('...laterParts_Details_todo @defer(label: "laterParts_ReadOutside_Details")'),
      laterParts_TwoSitesQuery: expect.stringContaining('...laterParts_Comments_todo @defer(label: "laterParts_TwoSites_Comments") ...laterParts_Details_todo @defer(label: "laterParts_TwoSites_Details")'),
      laterParts_InRowsQuery: expect.stringContaining('...laterParts_Comments_todo @defer(label: "laterParts_Row_Comments")'),
      laterParts_UnderConditionQuery: expect.stringContaining('...laterParts_Comments_todo @include(if: $open) @defer(label: "laterParts_UnderCondition_Comments")'),
      laterParts_OverlappingQuery: expect.stringContaining('author { __typename name } ...laterParts_Avatar_todo @defer(label: "laterParts_Overlapping_Avatar")'),
      laterParts_GuardedInsideQuery: expect.stringContaining('fragment laterParts_Done_todo_6d130b6f on Todo { __typename done @include(if: $open) text }'),
      // What `pending` renders: with the first part.
      laterParts_PendingReadsQuery: expect.stringContaining('...laterParts_Comments_todo @defer(label: "laterParts_PendingReads_Comments") ...laterParts_Title_todo }'),
      laterParts_EitherBranchQuery: expect.stringContaining('...laterParts_Details_todo @include(if: $not_open) ...laterParts_Details_todo @include(if: $open) @defer(label: "laterParts_EitherBranch_Details")'),
      laterParts_UnionPartQuery: expect.stringContaining('...laterParts_Found_item @defer(label: "laterParts_UnionPart_Found")'),
      // A feed's rows (step 2): the pages operation has the part; a nested feed's page one is the parent's, later pages the pages operation's.
      laterParts_FeedRows_feedPagesQuery: expect.stringContaining('node { __typename text ...laterParts_Comments_todo @defer(label: "laterParts_FeedRows_Comments") }'),
      laterParts_NestedFeedQuery: expect.stringContaining('...laterParts_Row_todo'),
      laterParts_NestedFeed_feedPagesQuery: expect.stringContaining('...laterParts_Row_todo'),
    });
    // A part that brings a field under @include: nothing tells it is in but the response being complete.
    expect(compile('laterParts.tsx').code).toContain('$parts={[{ label: "laterParts_GuardedInside_Done", of: todo, has: [] }]}');
    expect(compile('laterParts.tsx').diagnostics).toEqual([]);
    // What tells that a part is in: a path to each leaf it brings, not the author the first part has too.
    expect(compile('laterParts.tsx').code).toContain('$parts={[{ label: "laterParts_Overlapping_Avatar", of: todo, has: [["author","avatar_b2d56369"]] }]}');
    const expected: Record<string, [unknown[], unknown, unknown]> = {
      ReadOutside: [[{ id: '2' }], 'todo 2…', 'todo 2todo 2done'],
      TwoSites: [[{ id: '1' }], 'todo 1…', 'todo 1todo 1opencomment 0comment 1'],
      InRows: [[], 'todo 1…todo 2…', 'todo 1comment 0comment 1todo 2comment 0comment 1'],
      UnderCondition: [[{ id: '1', open: true }], 'todo 1…', 'todo 1comment 0comment 1'],
      Overlapping: [[{ id: '1' }], 'user 1…', 'user 1'],
      GuardedInside: [[{ id: '2', open: true }], 'todo 2…', 'todo 2todo 2done'],
      PendingReads: [[{ id: '1' }], 'todo 1', 'comment 0comment 1'],
      EitherBranch: [[{ id: '2', open: true }], '…', 'todo 2done'],
      UnionPart: [[], '…', 'todo 1user 2'],
      FeedRows: [[], 'todo 1…todo 2…todo 3…', 'todo 1comment 0comment 1todo 2comment 0comment 1todo 3comment 0comment 1'],
      NestedFeed: [[], 'user 0todo 01…todo 02…todo 03…', 'user 0todo 01comment 0comment 1todo 02comment 0comment 1todo 03comment 0comment 1'],
    };
    try {
      for (const [fn, [args, first, all]] of Object.entries(expected)) {
        // The oracle: with the first part only, what the parent reads is there (a read of a deferred field throws).
        later = 'first';
        expect([fn, (await runProgram('laterParts.tsx', 'laterParts.tsx', fn, ...args)).value]).toEqual([fn, first]);
        later = 'all';
        expect([fn, (await runProgram('laterParts.tsx', 'laterParts.tsx', fn, ...args)).value]).toEqual([fn, all]);
        // And it would see <Later>'s children rendered before their part came.
        later = 'leak';
        await expect(runProgram('laterParts.tsx', 'laterParts.tsx', fn, ...args), fn).rejects.toThrow(/"(done|text|comments_f42f3e5c|avatar_\w+)"/);
      }
      later = 'first';
      expect((await runProgram('laterParts.tsx', 'laterParts.tsx', 'UnderCondition', { id: '1', open: false })).value).toBe('todo 1');
      // The other branch renders Details at once: it comes with the first part.
      expect((await runProgram('laterParts.tsx', 'laterParts.tsx', 'EitherBranch', { id: '2', open: false })).value).toBe('todo 2done');
    } finally {
      later = 'all';
    }
  });

  it('<Later> with its fields read elsewhere too: another module, the opposite condition, other arguments, a union, nested, a feed (QA13)', async () => {
    // QA13's coverage of the rules for parts (ex-qa13Later.tsx): each held on main at 72b29a08.
    const result = compile('laterOverlaps.tsx');
    // Title is read in another module too, and a feed row's Title by the row itself: no part, TACTIQL1345 (the feed: page one and the pages operation).
    expect(result.diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['12:62 TACTIQL1345', '44:48 TACTIQL1345', '44:48 TACTIQL1345']);
    const documents = Object.fromEntries(result.operations.map((operation) => [operation.name.replace('laterOverlaps_', ''), operation.document.replace(/\s+/g, ' ')]));
    for (const name of ['OtherModuleQuery', 'FeedOverlapQuery', 'FeedOverlap_feedPagesQuery']) expect([name, documents[name]]).toEqual([name, expect.not.stringContaining('@defer')]);
    // Read outside under the opposite condition, or with other arguments: a part of its own.
    expect(documents.OppositeGuardQuery).toContain('...laterOverlaps_Title_todo @include(if: $defer) @defer(label: "laterOverlaps_OppositeGuard_Title")');
    expect(documents.DifferentArgumentsQuery).toContain('...laterOverlaps_FewComments_todo @defer(label: "laterOverlaps_DifferentArguments_FewComments")');
    // The oracle: the first part, then all of them.
    const expected: [string, unknown[], unknown, unknown][] = [
      ['OtherModule', [], ['todo 1', 'todo 1'], ['todo 1', 'todo 1']],
      ['OppositeGuard', [{ defer: true }], [false, 'pending'], [false, 'todo 1']],
      ['OppositeGuard', [{ defer: false }], ['todo 1', false], ['todo 1', false]],
      ['DifferentArguments', [], ['comment 0', 'pending'], ['comment 0', 'comment 0']],
      ['MixedUnion', [], [['todo 1', false], 'pending'], [['todo 1', false], 'todo 1user 2']],
      ['Nested', [], 'outer', 'todo 1todo 1'],
      ['FeedOverlap', [], [['todo 01', 'todo 01'], ['todo 02', 'todo 02'], ['todo 03', 'todo 03']], [['todo 01', 'todo 01'], ['todo 02', 'todo 02'], ['todo 03', 'todo 03']]],
    ];
    try {
      for (const [fn, args, first, all] of expected) {
        later = 'first';
        expect([fn, (await runProgram('laterOverlaps.tsx', 'laterOverlaps.tsx', fn, ...args)).value]).toEqual([fn, first]);
        later = 'all';
        expect([fn, (await runProgram('laterOverlaps.tsx', 'laterOverlaps.tsx', fn, ...args)).value]).toEqual([fn, all]);
      }
    } finally {
      later = 'all';
    }
  });

  it('startQuery(todo): the component asks its object again by its key when it mounts, and reads what that selects', async () => {
    const documents = Object.fromEntries(compile('againByKey.tsx').operations.map((operation) => [operation.name, operation.document.replace(/\s+/g, ' ')]));
    expect(documents.againByKey_AuthorQuery).toBe(
      'query againByKey_AuthorQuery($id: ID!, $keyed: Boolean!) { node_ddac779b: node(id: $id) @include(if: $keyed) { __typename ... on Todo { __typename author { __typename name } done id } } } ');
    // The oracle: a read of a field the second operation does not select throws; each mounted Author sends it.
    const list = await runProgram('againByKey.tsx', 'againByKey.tsx', 'List');
    expect(list.value).toBe('todo 1: user 1todo 2: user 2 done');
    expect(list.sent).toEqual([
      { operation: 'againByKey_ListQuery', variables: {} },
      { operation: 'againByKey_AuthorQuery', variables: { id: '1', keyed: true } },
      { operation: 'againByKey_AuthorQuery', variables: { id: '2', keyed: true } },
    ]);
    // Behind a guard: asked only where it shows.
    expect((await runProgram('againByKey.tsx', 'againByKey.tsx', 'Shown', { id: '1' })).sent.map((each) => each.operation)).toEqual(['againByKey_ShownQuery']);
    const shown = await runProgram('againByKey.tsx', 'againByKey.tsx', 'Shown', { id: '2' });
    expect([shown.value, shown.sent.map((each) => each.operation)]).toEqual(['todo 2todo 2: user 2 done', ['againByKey_ShownQuery', 'againByKey_AuthorQuery']]);
    // `startQuery(primary ?? secondary)` sends the key of the object the expression gives, not the object (QA10 #5).
    const either = await runProgram('againByKey.tsx', 'againByKey.tsx', 'Either', { first: '1', second: '2' });
    expect([either.value, either.sent.at(-1)]).toEqual(['user 1', { operation: 'againByKey_EitherAuthorQuery', variables: { id: '1', keyed: true } }]);
  });

  it('the key startQuery(todo) asks by comes with the first part with keyFields off: a <Later> that brings only it defers nothing (QA13 #14)', () => {
    // Was (main at 72b29a08, this project's keyFields: false): AskedOnly spread AskedAgain's fragment, only id, with @defer.
    const { operations, diagnostics } = compile('laterAskedKey.tsx');
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['16:35 TACTIQL1345']);
    expect(diagnostics[0]!.message).toBe('<Later> defers nothing in laterAskedKey_AskedOnlyQuery: everything laterAskedKey_AskedAgain_todo selects comes with the ' +
      'first part (id is the key startQuery(todo) in AskedAgain asks by: it starts its own request with it). Read the slow fields only inside <Later>, ' +
      'or render the component without <Later>.');
    const document = (name: string) => operations.find((operation) => operation.name === `laterAskedKey_${name}Query`)!.document.replace(/\s+/g, ' ').trim();
    expect(document('AskedOnly')).toBe('query laterAskedKey_AskedOnlyQuery { todo_58c353e4: todo(id: "1") { __typename ...laterAskedKey_AskedAgain_todo } } ' +
      'fragment laterAskedKey_AskedAgain_todo on Todo { __typename id }');
    // With done in the part, the part stays; the key comes with the first part all the same.
    expect(document('AskedAndDone')).toContain('{ __typename ...laterAskedKey_AskedAgain_todo ...laterAskedKey_Done_todo @defer(label: "laterAskedKey_AskedAndDone_Done") }');
  });

  it('a guard that ran before the call that starts the query is no condition of it: read once, what follows selected (QA13 #16)', async () => {
    const { operations } = compile('guardHeldAtStart.ts');
    // No $open: the call is made only when the guard held.
    expect(operations.map((operation) => operation.variables.map((variable) => variable.name))).toEqual([['id', 'keyed'], ['id', 'keyed'], [], [], ['open'], ['first'], ['ready', 'first']]);
    // A getter that says yes once, then no: the source reads it once and goes on to read text.
    const settings = () => {
      let reads = 0;
      return { get open() { return ++reads === 1; }, get reads() { return reads; } };
    };
    for (const fn of ['usePreviousGuard', 'useTernaryGuard']) {
      const once = settings();
      const result = await run('guardHeldAtStart.ts', fn, { __typename: 'Todo', id: '1' }, once);
      expect([fn, result.value, once.reads]).toEqual([fn, 'todo 1', 1]);
    }
    const plain = settings();
    expect([(await run('guardHeldAtStart.ts', 'usePlainGuard', plain)).value, plain.reads]).toEqual(['todo 1', 1]);
    // A guard after the call runs twice, there and where the code tests it. A getter the compiler sees is no
    // variable: no, then yes, is read once and answers no.
    const flips = () => {
      let reads = 0;
      return { get open() { return ++reads > 1; }, get reads() { return reads; } };
    };
    const toggle = flips();
    const getter = await run('guardHeldAtStart.ts', 'useGetterAfterStart', toggle);
    expect([getter.value, toggle.reads, getter.sent]).toEqual([null, 1, [{ operation: 'guardHeldAtStart_useGetterAfterStartQuery', variables: {} }]]);
    // One typed as a property is a variable: when it answers otherwise the second time, the development check throws at the read.
    await expect(run('guardHeldAtStart.ts', 'usePropertyAfterStart', flips())).rejects.toThrow(/was started with \$open = false. The condition around this read most likely changed/);
    // A value passed for a field argument is copied into the call. A getter that may throw runs there only where the
    // code runs it: under a guard that held when the query started, as written, read once; under a later one, behind it.
    const ready = flips();
    const page = { first: 5 };
    const held = await run('guardHeldAtStart.ts', 'usePassedUnderHeldGuard', { get ready() { return !ready.open; }, page });
    expect([held.value, ready.reads, held.sent]).toEqual([5, 1, [{ operation: 'guardHeldAtStart_usePassedUnderHeldGuardQuery', variables: { first: 5 } }]]);
    const throwing = { get first(): number { throw new Error('no page'); } };
    const later = await run('guardHeldAtStart.ts', 'usePassedUnderLaterGuard', { ready: false, page: throwing });
    expect([later.value, later.sent]).toEqual([0, [{ operation: 'guardHeldAtStart_usePassedUnderLaterGuardQuery', variables: { ready: false } }]]);
  });

  it('startQuery(holder.todo) evaluates the object once, as the source does: a getter read twice would throw (QA12 #9)', async () => {
    let reads = 0;
    const holder = (id: string, order?: string[]) => ({
      get todo() {
        order?.push('object');
        if (++reads > 1) throw new Error('read the same getter again');
        return { __typename: 'Todo', id, text: `todo ${id}` };
      },
    });
    const read = await run('againObjectOnce.ts', 'useRead', holder('1'));
    expect([read.value, reads, read.sent]).toEqual(['todo 1', 1, [{ operation: 'againObjectOnce_useReadQuery', variables: { id: '1', keyed: true } }]]);
    reads = 0;
    const order: string[] = [];
    const withOptions = await run('againObjectOnce.ts', 'useReadWith', holder('2', order), order);
    expect([withOptions.value, reads, order]).toEqual(['todo 2', 1, ['object', 'options']]);
  });

  it('startQuery(object): a conditional object read once, ?? over an optional property, one hook twice; rows noted; a call\'s or an await\'s object refused (QA13)', async () => {
    // QA13's coverage (ex-qa13Again.tsx; its finding 13 withdrawn): each held on main at 72b29a08.
    let reads = 0;
    const holder = (id: string) => ({ get todo() { reads++; return { __typename: 'Todo', id, text: `todo ${id}` }; } });
    const conditional = await run('againCoverage.ts', 'useConditional', false, holder('1'), holder('2'));
    expect([conditional.value, reads]).toEqual(['todo 2', 1]);
    const todo = (id: string) => ({ __typename: 'Todo', id, text: `todo ${id}` });
    expect((await run('againCoverage.ts', 'useOptionalProperty', null, todo('2'))).value).toBe('todo 2');
    expect((await run('againCoverage.ts', 'useNarrowed', todo('3'))).value).toBe('todo 3');
    expect((await run('againCoverage.ts', 'useTwice', todo('1'), todo('2'))).value).toEqual(['todo 1', 'todo 2']);
    const result = compile('againCoverageRows.tsx');
    expect(compilerOf('againCoverageRows.tsx').notes(result.operations).map(({ code }) => code)).toEqual(Array(3).fill('TACTIQL1349'));
    expect(errors('againCoverageErrors.ts')).toEqual(['6:21 TACTIQL1348', '10:21 TACTIQL1348']);
  });

  /**
   * Schema data kept in state or in a store (the owner's feedback of Dec 11, #4): one cause,
   * one diagnostic, at the place the query's data is handed to it, with the other places as
   * related locations and the recipe for the kind of holder. A row per form tried; a form
   * someone reports is one more row.
   */
  it.each([
    ['keptStoreEffect.tsx', '19:28', 'store-ids-or-rows', 'The store "useTodoStore" keeps Todo data', 2],
    ['keptStoreReader.tsx', '6:44', 'store-ids-or-rows', 'The store "useTodoStore" keeps Todo data', 0],
    ['keptStoreWhole.tsx', '13:18', 'store-ids-or-rows', 'The store "useTodoStore" keeps Todo data', 2],
    ['keptStoreActions.tsx', '30:7', 'store-ids-or-rows', 'The store "useStore" keeps Todo data', 5],
  ] as const)('one diagnostic for schema data kept in state or a store: %s', (name, at, recipe, message, others) => {
    const diagnostics = failures(compile(name).diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([`${at} TACTIQL1001 ${recipe}`]);
    expect(diagnostics[0]!.message).toContain(message);
    expect(diagnostics[0]!.related?.filter((location) => location.message.startsWith('also here')).length ?? 0).toBe(others);
  });

  it('follows state set and read in one component, and fetches what is read through it whatever its conditions', () => {
    for (const name of ['heldState.tsx', 'keptSelected.tsx', 'keptReorder.tsx']) expect([name, failures(compile(name).diagnostics)]).toEqual([name, []]);
    const { operations } = compile('heldState.tsx');
    const document = (name: string) => operations.find((operation) => operation.name === `heldState_${name}Query`)!.document;
    // Set on a click: the read through it is fetched unconditionally, a read of the query itself under its condition.
    expect(document('Selected')).toMatch(/author \{\s+__typename\s+name\s+\}/);
    expect(document('Selected')).toContain('done @include(if: $show)');
    // The updater form reads `previous` as the state, and what it returns is the state.
    expect(document('Toggled')).toMatch(/\bdone\b(?! @include)/);
    // Lazily initialized, then set from an effect that lists the setter as a dependency.
    expect(document('First')).toContain('comments(first: 2)');
    // A list set from itself.
    expect(document('Reordered')).toMatch(/\btext\b/);
    // Pages appended from the component's own query.
    expect(document('Accumulated')).toMatch(/\bdone\b/);
  });

  it('fetches a read through state with the first part and under no condition, whatever the data it is set from is read for elsewhere', () => {
    const { operations, diagnostics } = compile('heldStateLater.tsx');
    expect(failures(diagnostics)).toEqual([]);
    const document = (name: string) => operations.find((operation) => operation.name === `heldStateLater_${name}Query`)!.document;
    /** The fields a response always has in its first part: no @defer on the way, no @include or @skip. */
    const always = (name: string): string[] => {
      const parsed = parse(document(name));
      const fragments = new Map(parsed.definitions.flatMap((definition) => (definition.kind === 'FragmentDefinition' ? [[definition.name.value, definition] as const] : [])));
      const operation = parsed.definitions.find((definition) => definition.kind === 'OperationDefinition')!;
      const out: string[] = [];
      const held = (directives: readonly { name: { value: string } }[] | undefined) => !directives?.some((directive) => ['defer', 'include', 'skip'].includes(directive.name.value));
      const visit = (set: { selections: readonly any[] } | undefined, path: string[]): void => {
        for (const selection of set?.selections ?? []) {
          if (!held(selection.directives)) continue;
          if (selection.kind === 'Field') {
            out.push([...path, selection.name.value].join('.'));
            visit(selection.selectionSet, [...path, selection.name.value]);
          } else if (selection.kind === 'InlineFragment') visit(selection.selectionSet, path);
          else visit(fragments.get(selection.name.value)?.selectionSet, path);
        }
      };
      visit(operation.selectionSet, []);
      return out;
    };
    // The part's component reads done and the author too, and its note: the reads through the state are not left to the part.
    expect(document('FromPartObject')).toContain('@defer');
    expect(always('FromPartObject')).toEqual(expect.arrayContaining(['todo.done', 'todo.author.name']));
    // A list only the part reads otherwise: its body comes with the first part for the state.
    expect(always('FromPartList')).toEqual(expect.arrayContaining(['todo.comments.body']));
    // Set under one condition and read under another: fetched under neither; the query's own read keeps its condition.
    expect(always('UnderConditions')).toEqual(expect.arrayContaining(['todo.author.name']));
    expect(document('UnderConditions')).toContain('done @include(if: $show)');
    // State inside the part's own component: read where that component renders, in its part.
    expect(always('InsidePart')).not.toContain('todo.comments.author.name');
    expect(document('InsidePart')).toMatch(/fragment heldStateLater_Picked_todo on Todo \{[^]*author \{[^}]*name/);
  });

  it('refuses state set from outside the component or from data it cannot trace, saying which', () => {
    const diagnostics = failures(compile('heldStateRefused.tsx').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '14:37 TACTIQL1001 keep-the-id', '23:57 TACTIQL1001 keep-the-id',
    ]);
    expect(diagnostics[0]!.message).toContain('"setSelected" is handed on at heldStateRefused.tsx:14:37 (`setSelected`), where what it sets is out of sight');
    expect(diagnostics[1]!.message).toContain('"setSelected" is given at heldStateRefused.tsx:24:40 (`JSON.parse(text) as Todo`), which is not data of a query the compiler follows here');
    expect(diagnostics[1]!.message).toContain('State is followed when this component is the only place it is set');
  });

  it('follows a ref set and read in one component, and fetches what is read through it whatever its conditions', () => {
    const { operations, diagnostics } = compile('keptRef.tsx');
    expect(failures(diagnostics)).toEqual([]);
    const document = (name: string) => operations.find((operation) => operation.name === `keptRef_${name}Query`)!.document;
    // Assigned on a click, read in a handler; the query's own read keeps its condition.
    expect(document('RefPicked')).toMatch(/author \{\s+__typename\s+name\s+\}/);
    expect(document('RefPicked')).toContain('done @include(if: $show)');
    // Made with the query's data and assigned in an effect; read under a condition, fetched under none.
    expect(document('RefLast')).toMatch(/comments\(first: 2\)(?! @include)/);
    expect(document('RefLast')).not.toContain('@include');
    // A list assigned from itself.
    expect(document('RefSeen')).toMatch(/\bdone\b/);
    // Filled when empty (`if (!latest.current) latest.current = ...`): the test reads the ref (was: refused as a change).
    expect(document('RefLazy')).toMatch(/author \{\s+__typename\s+name\s+\}/);
  });

  it('refuses a ref handed on, changed in place or given data it cannot trace, naming the shape that is followed', () => {
    const diagnostics = failures(compile('keptRefRefused.tsx').diagnostics).filter((diagnostic) => diagnostic.code === 'TACTIQL1001');
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.recipe}`)).toEqual([
      '22:85 readonly-ref', '31:38 keep-the-id', '38:26 readonly-ref', '12:13 keep-the-id',
    ]);
    expect(diagnostics[0]!.message).toContain('"pushed.current" may be changed in place at keptRefRefused.tsx:22:65 (`pushed.current.push(todo)`)');
    expect(diagnostics[0]!.message).toContain('Type it as a list that cannot be changed in place and assign it whole only here: useRef<readonly Todo[]>([]), ' +
      'with pushed.current = [...pushed.current, todo], or keep the order as ids: useRef(todos.map((todo) => todo.id))');
    expect(diagnostics[1]!.message).toContain('"parsed.current" is given at keptRefRefused.tsx:32:47 (`JSON.parse(text) as Todo`), which is not data of a query the compiler follows here');
    expect(diagnostics[2]!.message).toContain('"aliased.current" may be changed in place at keptRefRefused.tsx:41:5 (`rows.push(todo)`), which the compiler does not follow');
    expect(diagnostics[3]!.message).toContain('"kept" is handed on at keptRefRefused.tsx:12:3 (`keepFirst(kept, todos)`), where what is assigned to "kept.current" is out of sight');
    expect(diagnostics[3]!.message).toContain('A ref is followed when this component uses it only as "kept.current"');
  });

  it("follows a reducer's state set from what dispatch is given here, and fetches what is read through it whatever its conditions", () => {
    const { operations, diagnostics } = compile('keptReducer.tsx');
    expect(failures(diagnostics)).toEqual([]);
    const document = (name: string) => operations.find((operation) => operation.name === `keptReducer_${name}Query`)!.document;
    // A named reducer: a member set from the action, read under a condition, fetched under none; a list built from itself.
    expect(document('ReducerPicked')).toMatch(/author \{\s+__typename\s+name\s+\}/);
    expect(document('ReducerPicked')).not.toContain('@include');
    expect(document('ReducerPicked')).toMatch(/\bdone\b/);
    // A reducer written in place, whose state is the data.
    expect(document('ReducerInline')).toContain('comments(first: 2)');
    // Set back to a module's constant or returned as it was, and a copy of a list changed before it is returned: each read is fetched.
    expect(document('ReducerReset')).toMatch(/\btags\b/);
    expect(document('ReducerReset')).toContain('note(locale: "nl")');
  });

  it("refuses a reducer's state it cannot follow, naming why and the shape that is followed", () => {
    // (Lines 61 and 62, the init function and the reducer beside it: what React calls them with is said of each too.)
    const diagnostics = failures(compile('keptReducerRefused.tsx').diagnostics).filter((diagnostic) => diagnostic.line < 61 || diagnostic.line > 62);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '42:56 TACTIQL1001 keep-the-id', '56:58 TACTIQL1001 keep-the-id', '66:45 TACTIQL1001 keep-the-id', '18:44 TACTIQL1001 keep-the-id', '32:49 TACTIQL1001 keep-the-id',
    ]);
    // Before, a first state holding data made the state that data alone, whatever the reducer returned: nothing was said.
    expect(diagnostics[0]!.message).toContain('its reducer returns `JSON.parse(action.text) as Todo` at keptReducerRefused.tsx:37:20, which is not data of a query the compiler follows here');
    expect(diagnostics[1]!.message).toContain('its reducer may change the state in place at keptReducerRefused.tsx:50:3 (`list.push(action.todo)`), which the compiler does not follow (return a new state instead');
    expect(diagnostics[2]!.message).toContain('"useReducer" is given an init function at keptReducerRefused.tsx:66:52 (`pickFirst`), whose result the compiler does not follow');
    expect(diagnostics[3]!.message).toContain('"dispatch" is handed on at keptReducerRefused.tsx:18:44 (`dispatch`), where what it is given is out of sight (hand on a function that calls it instead');
    expect(diagnostics[4]!.message).toContain('its reducer "exportedReducer" is exported, and another module may call it with actions of its own');
    expect(diagnostics[4]!.message).toContain("A reducer's state is followed when its reducer is a function of this module handed to this useReducer alone");
  });

  it('refuses a state, a reducer\'s state or a ref that any use may change in place, under any name, at the use', () => {
    // Before, each was silent: what the change puts in was not fetched (only a list from the first state or what dispatch is given).
    const { operations, diagnostics } = compile('keptReducerWrites.tsx');
    expect(failures(diagnostics).map((diagnostic) => {
      const [, at, text] = /in place at (\S+) \(`(.*?)`\)/.exec(diagnostic.message) ?? [];
      return `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${at ?? ''} ${text ?? ''}`.trim();
    })).toEqual([
      '61:44 TACTIQL1001 keptReducerWrites.tsx:62:30 s.list.push(other[0]!)',
      '68:30 TACTIQL1001 keptReducerWrites.tsx:69:30 (ref.current ?? []).push(other[0]!)',
      '75:32 TACTIQL1001 keptReducerWrites.tsx:76:30 ref.current.list.push(other[0]!)',
      // A name bound to a copy in one arm and to the value in the other (here what a ref holds), and the value handed to a tag function.
      '137:30 TACTIQL1001 keptReducerWrites.tsx:138:97 l.push(other[0]!)',
      '146:35 TACTIQL1001 keptReducerWrites.tsx:142:97 list.push(todo)',
      // The list the methods of an object of the state close over, filled by them (said by what fills it, too, below).
      '171:47 TACTIQL1001',
      // The reducer's parameter destructured, renamed, destructured in its body, handed to a function of this module, assigned into, behind `??`.
      '12:47 TACTIQL1001 keptReducerWrites.tsx:8:68 list.push(action.todo)',
      '20:47 TACTIQL1001 keptReducerWrites.tsx:16:82 s.list.push(action.todo)',
      '28:44 TACTIQL1001 keptReducerWrites.tsx:24:86 list.push(action.todo)',
      '37:46 TACTIQL1001 keptReducerWrites.tsx:32:44 list.push(todo)',
      '45:46 TACTIQL1001 keptReducerWrites.tsx:41:64 Object.assign(state, { picked: action.todo })',
      '53:48 TACTIQL1001 keptReducerWrites.tsx:49:66 (state.list ?? []).push(action.todo)',
      '82:44 TACTIQL1001 keptReducerWrites.tsx:84:30 list.push(other[0]!)',
      // useReducer's pair kept whole: dispatch is not followed, so what it is given is said where it is handed.
      '101:58 TACTIQL1007',
      // What dispatch is given changed in place by the reducer: it holds a list of the state.
      '109:46 TACTIQL1001 keptReducerWrites.tsx:105:64 action.list.push(action.todo)',
      // A copy in one arm (`? :`, `??`) and the value in the other, in the reducer and in the component: the name names the value.
      '118:45 TACTIQL1001 keptReducerWrites.tsx:114:127 l.push(action.todo)',
      '125:47 TACTIQL1001 keptReducerWrites.tsx:121:135 l.push(action.todo)',
      '131:44 TACTIQL1001 keptReducerWrites.tsx:132:76 l.push(other[0]!)',
      // A method of the project's own object named `get`, which puts into it: the reducer is not followed, so neither is dispatch.
      '159:59 TACTIQL1007',
      '167:106 TACTIQL1001',
      // A function of the module named as the language's `JSON.stringify`.
      '180:35 TACTIQL1001 keptReducerWrites.tsx:181:20 JSON.stringify(held, other[0])',
      // (The pushes of the methods that close over the list, at 152 and 164, and a list handed to the function that makes one.)
      '152:80 TACTIQL1007', '164:71 TACTIQL1007', '158:65 TACTIQL1007',
      '171:47 TACTIQL1001',
    ]);
    // A list of the module the reducer puts into and returns is followed as any list the code fills.
    const closed = operations.find((operation) => operation.name === 'keptReducerWrites_RwClosedOverQuery2')!.document;
    expect(closed).toMatch(/\btext\b/);
  });

  it('follows data put into a list in place where the list is made here, and refuses it where the list is given', () => {
    // Before, each picker selected nothing, and only the generic helper was said: what reads the list was not fetched.
    const { operations, diagnostics } = compile('fillsInPlace.tsx');
    const picked = (n: number) => operations.find((operation) => operation.name === `fillsInPlace_FipPick${n}Query`)!.document;
    // Followed: a member list under another name, `fill` on a member and on a list, a function of the module given a list made here.
    for (const n of [2, 6, 7, 8, 11]) expect(picked(n)).toMatch(/\bname\b/);
    expect(failures(diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe ?? ''}`)).toEqual([
      // (A generic helper given a list made here is said at the call too, though its puts are followed.)
      '33:53 TACTIQL1007 keep-in-caller',
      '52:54 TACTIQL1007 keep-in-caller',
      // Object.assign onto an object made before it.
      '43:73 TACTIQL1007 keep-the-id',
      // A prop pushed into, a member of the props unshifted into, a function of the module given a prop's list (at the call).
      '46:51 TACTIQL1007 add-where-made',
      '49:60 TACTIQL1007 add-where-made',
      '55:51 TACTIQL1007 add-where-made',
    ]);
    // Accepted: ids and strings put in.
    expect(operations.find((operation) => operation.name === 'fillsInPlace_FipIdsQuery')!.document).toMatch(/\btext\b/);
  });

  it('says data put where its type says nothing of what is read (any, unknown, object, a Map, Set or context of them), as for unknown', () => {
    // Before, only Record<string, unknown> (TACTIQL1013) and a member or parameter typed unknown (TACTIQL1096) were said;
    // another module (looseHolderReads.ts) reads fields of what is stored that nobody selects.
    const { diagnostics } = compile('looseHolderPuts.tsx');
    const at = (code: string) => diagnostics.filter((diagnostic) => diagnostic.code === code).map((diagnostic) => diagnostic.line).sort((a, b) => a - b);
    // Map any/unknown/object, Set, WeakMap value, push/unshift/splice, new Map stored, member typed object/unknown, parameter object/unknown, global.
    expect(at('TACTIQL1096')).toEqual([5, 6, 7, 10, 11, 12, 13, 14, 15, 16, 19, 20, 21, 22, 23]);
    expect(at('TACTIQL1013')).toEqual([8]);
    expect(at('TACTIQL1160')).toEqual([17, 18]);
    expect(diagnostics.find((diagnostic) => diagnostic.line === 17)!.message).toContain('types value as unknown');
    expect(diagnostics.find((diagnostic) => diagnostic.line === 15)!.message).toContain('{ <field>: t.<field> }');
  });

  it('one diagnostic for each store of slices, middleware, setState, subscribe and getState', () => {
    const diagnostics = failures(compile('keptStoreMiddleware.tsx').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${/The store "(\w+)"/.exec(diagnostic.message)?.[1]}`)).toEqual([
      '23:30 TACTIQL1001 useSliced', '12:109 TACTIQL1001 usePersisted', '13:115 TACTIQL1001 useSubscribed', '26:27 TACTIQL1001 useImmer',
    ]);
  });

  it('reports a class component that reads this.props once, naming class components (render, a method, destructured, a helper, a spread)', () => {
    const diagnostics = failures(compile('classComponents.tsx').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '8:17 TACTIQL1001 function-component', '18:12 TACTIQL1001 function-component', '34:23 TACTIQL1001 function-component',
    ]);
    expect(diagnostics[1]!.message).toContain('"TodoCard" is a class component');
    expect(diagnostics[1]!.message).toContain('function TodoCard({ todo }: { todo: Todo })');
    expect(diagnostics.map((diagnostic) => diagnostic.related?.length ?? 0)).toEqual([1, 2, 1]);
  });

  it('reports data typed by a library\'s mapped type over the project\'s (Readonly, Pick, Partial, Required, Omit) handed to a function that reads it', () => {
    // Readonly, Pick, Partial, Required and Omit were silent: the type is declared by the
    // library, whose types were not looked into. The others were reported already.
    expect(errors('readonlyPropsErrors.tsx')).toEqual([
      '16:10 TACTIQL1001', '38:17 TACTIQL1007', '43:17 TACTIQL1007', '48:17 TACTIQL1007', '53:17 TACTIQL1007', '53:34 TACTIQL1007', '53:52 TACTIQL1007',
      '53:69 TACTIQL1007', '53:86 TACTIQL1007', '53:102 TACTIQL1001', '53:129 TACTIQL1001', '53:144 TACTIQL1007',
    ]);
  });

  it('reports a function handed to a table that reads schema data once, naming what it reads, and compiles plain rows (feedback of Dec 11, #3)', () => {
    const diagnostics = failures(compile('tableColumns.tsx').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual(['9:29 TACTIQL1001 plain-rows']);
    expect(diagnostics[0]!.message).toContain('The function handed to "helper.accessor" reads "author.name" of a Todo');
    // The plain row keeps the path where the function reads it (was `author: todo.author.name`, which a read of
    // `row.author.name` finds undefined; QA20a, C), and null where the author is null.
    expect(diagnostics[0]!.message).toContain('const rows = todos.map((todo) => ({ id: todo.id, author: todo.author && { name: todo.author.name } }))');
    // The columns handed to the table (14:51) are no second cause: the helper that made them is handed no data.
    expect(diagnostics[0]!.related ?? []).toEqual([]);
    // The column named by its key (`helper.accessor('text', ...)`, declared `K extends keyof T`) selects it (libraryColumn):
    // was a TACTIQL1013 for each column when the key walk met the table, before it opened the helper's call.
    expect(compile('tableColumns.tsx').operations[0]!.document.replace(/\s+/g, ' ')).toContain('{ __typename text }');
    const rows = compile('tableRows.tsx');
    expect(failures(rows.diagnostics)).toEqual([]);
    expect(rows.operations[0]!.document.replace(/\s+/g, ' ')).toContain('author { __typename name } id text }');
  });

  it('compiles the recipes for state and stores, fetching what they read', () => {
    const result = compile('keptFixed.tsx');
    expect(failures(result.diagnostics)).toEqual([]);
    const doc = (name: string) => result.operations.find((operation) => operation.name === `keptFixed_${name}Query`)!.document.replace(/\s+/g, ' ');
    expect(doc('Selected')).toContain('{ __typename author { __typename name } id text }');
    expect(doc('Reorder')).toContain('{ __typename done id text }');
    expect(doc('RowLoader')).toContain('{ __typename id text }');
    expect(doc('Picked')).toContain('{ __typename author { __typename name } id }');
  });

  it('startQuery(item) of a union whose members all implement Node asks node(id:) with a fragment per member, and runs (QA12)', async () => {
    const { operations } = compile('againUnion.ts');
    expect(operations.map((operation) => operation.document.replace(/\s+/g, ' ').trim())).toEqual([
      'query againUnion_useLabelQuery($id: ID!, $keyed: Boolean!) { node_ddac779b: node(id: $id) @include(if: $keyed) { __typename ' +
      '... on SearchResult { __typename ... on Todo { __typename id text } ... on User { __typename id name } } } }',
    ]);
    const user = await run('againUnion.ts', 'useLabel', { __typename: 'User', id: 'u2' });
    expect([user.value, user.sent]).toEqual(['user 2', [{ operation: 'againUnion_useLabelQuery', variables: { id: 'u2', keyed: true } }]]);
    expect((await run('againUnion.ts', 'useLabel', { __typename: 'Todo', id: '1' })).value).toBe('todo 1');
  });

  it('startQuery(object): an interface, a hook, two in one component, a <Later> inside, rows given by a spread (QA12)', () => {
    const result = compile('againShapes.tsx');
    expect(failures(result.diagnostics)).toEqual([]);
    const doc = (name: string) => result.operations.find((operation) => operation.name === `againShapes_${name}`)!.document.replace(/\s+/g, ' ');
    expect(doc('InterfaceDetailsQuery')).toContain('node(id: $id) @include(if: $keyed) { __typename id }');
    // Two in one component: a query each, each selecting what is read of its own.
    expect(doc('CompareQuery')).toContain('... on Todo { __typename id text }');
    expect(doc('CompareQuery2')).toContain('... on Todo { __typename done id }');
    expect(doc('SpreadQuery')).toContain('...againShapes_TodoDetails_todo');
    expect(doc('useFreshQuery')).toContain('@defer(label: "againShapes_TodoDetails_Title")');
    expect(doc('ListQuery')).toContain('...againShapes_TodoDetails_todo');
    const notes = compilerOf('againShapes.tsx').notes(result.operations).filter(({ code }) => code === 'TACTIQL1349');
    expect(notes.map(({ message }) => message)).toEqual([
      expect.stringContaining('<TodoDetails {...{ todo }} /> renders TodoDetails for every item of todos'),
      expect.stringContaining('<TodoDetails todo={todo} /> renders TodoDetails for every item of todos'),
    ]);
  });

  it('names a loader the compiler cannot read, with what to write, and the advice runs', async () => {
    expect(compile('lazyUnread.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`)).toEqual([
      expect.stringMatching(/^10:11 TACTIQL1055\[write-loader-in-place\] Cannot see which component "<FromVariable>" renders: .* a loader the compiler cannot read: the path it loads, "path", is not written out\. .*Write the loader that way with the path written out and nothing spread after its `default` or `loader`, or pass the component an id/),
      expect.stringMatching(/^15:11 TACTIQL1055\[write-loader-in-place\] .*the path it loads, "`\.\/lazy\$\{name\}`", is not written out/),
      expect.stringMatching(/^19:11 TACTIQL1055\[write-loader-in-place\] .*"load" is handed in, not written where the component is made/),
      expect.stringMatching(/^23:11 TACTIQL1055\[write-loader-in-place\] .*it loads "lazy-package", which is not a module of the project/),
    ]);
    expect(compile('lazyAdvice.tsx').diagnostics).toEqual([]);
    expect((await runProgram('lazyAdvice.tsx', 'lazyAdvice.tsx', 'WrittenInPlace')).value).toBe('todo 1');
    const byId = await runProgram('lazyAdvice.tsx', 'lazyAdvice.tsx', 'GivenAnId');
    expect([byId.value, byId.sent.map((sent) => sent.operation)]).toEqual(['todo 1', ['lazyAdvice_GivenAnIdQuery', 'lazyAdvice_GivenAnIdQuery', 'lazyById_LazyByIdQuery']]);
  });

  it('follows an item of a local list called by its index, as for…of calls each', async () => {
    // Was (main at e329c37): TACTIQL1055 "handed on at `fns[0]!(todo)`" (an element call taken for a hand-on).
    expect(compile('elementCalls.ts').diagnostics).toEqual([]);
    expect((await run('elementCalls.ts', 'FirstItem')).value).toBe('user 1');
    expect((await run('elementCalls.ts', 'ByIndex', 1)).value).toBe('false');
  });

  it('names the push that puts a function in a list whose functions are called, and what to write in its place', async () => {
    // A list changed after it is made is refused at the call (TACTIQL1055, as main has it: compiler.test's tableErrors.ts);
    // the function pushed was TACTIQL1001 with no reason (main at e329c37), and now names the push and the list to write it in.
    const diagnostics = compile('pushedFns.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`);
    expect(diagnostics.filter((d) => d.includes('TACTIQL1001'))).toEqual([
      expect.stringMatching(/^7:24 TACTIQL1001\[write-in-the-list\] Cannot tell where "todo" comes from: "todo" is a parameter of a function put in "renders" at pushedFns\.ts:7:1 .*Write it there with the others: renders = \[\(todo\) => todo\.author\?\.name \?\? 'nobody', \.\.\.\]/),
      expect.stringMatching(/^15:22 TACTIQL1001\[write-in-the-list\] .*put in "fns" at pushedFns\.ts:15:3/),
      expect.stringMatching(/^21:22 TACTIQL1001\[write-in-the-list\] .*put in "fns" at pushedFns\.ts:21:3/),
    ]);
    expect(diagnostics.filter((d) => d.includes('TACTIQL1055')).map((d) => d.split(' ')[0])).toEqual(['11:34', '17:10', '24:34']);
    // The advice, written out: followed, and it runs.
    expect(compile('pushedFnsAdvice.ts').diagnostics).toEqual([]);
    expect((await run('pushedFnsAdvice.ts', 'ModuleList')).value).toEqual(['user 1', 'false']);
    expect((await run('pushedFnsAdvice.ts', 'LocalList')).value).toEqual(['user 1']);
  });

  it('follows a group-by written with reduce that copies the accumulator, as Object.groupBy and Map.groupBy', async () => {
    expect(errors('groupedReduce.ts')).toEqual([]);
    const expected: Record<string, unknown> = {
      OneGroup: ['todo 1', 'todo 3'], Kept: ['todo 1', 'todo 3'], EveryGroup: ['user 1', 'user 3', 'user 2'], ByKey: 'todo 1',
      GroupBy: [['todo 1', 'todo 3'], ['user 1', 'user 3', 'user 2']], MapGroupBy: [['todo 1', 'todo 3'], ['user 1', 'user 3', 'user 2']],
    };
    for (const [fn, value] of Object.entries(expected)) expect([fn, (await run('groupedReduce.ts', fn, 'false')).value]).toEqual([fn, value]);
  });

  it('follows a method bound to its own object given to useAction(), and names a binding that changes the call with what to write', async () => {
    // QA p6: useAction(actions.run.bind(actions)) runs Actions.run, and this.renderer.label dispatches to both classes.
    expect(errors('actionsBoundMethod.ts')).toEqual([]);
    expect((await run('actionsBoundMethod.ts', 'BoundMethod', false)).value).toBe('todo 1');
    expect((await run('actionsBoundMethod.ts', 'BoundMethod', true)).value).toBe('false');
    expect((await run('actionsBoundMethod.ts', 'BoundFunction')).value).toBe(false);
    const diagnostics = compile('actionsBoundMethodErrors.ts').diagnostics;
    const lead = 'Cannot see what reads the Todo data passed as "todo": "run" runs what useAction() is given, ';
    const follows = 'It follows a function, a function written out, and a method bound to the object it is taken from';
    expect(diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`)).toEqual([
      `19:14 TACTIQL1007[write-out-action] ${lead}actions.run.bind(actions, 'urgent'), and the compiler does not follow that binding: it binds arguments too ('urgent'), ` +
        `so what a call of "run" passes lands on later parameters. ${follows} (actions.run.bind(actions)). ` +
        "Give useAction() a function written out that makes the call: useAction((todo: Todo) => actions.run('urgent', todo)).",
      `26:24 TACTIQL1007[write-out-action] ${lead}actions.run.bind(other), and the compiler does not follow that binding: it runs "actions.run" with \`this\` being "other", ` +
        `another object than the one it is taken from. ${follows} (actions.run.bind(actions)). ` +
        'Give useAction() a function written out that makes the call: useAction((tag: string, todo: Todo) => other.run(tag, todo)).',
      `33:14 TACTIQL1007[write-out-action] ${lead}makeAction(), and the compiler cannot tell which function that is (i${follows.slice(1)}). ` +
        'Give useAction() a function written out that calls the one it runs: useAction((todo: Todo) => ...).',
    ]);
    // The advice, run: the binding written out as a call.
    expect(errors('actionsBoundMethodAdvice.ts')).toEqual([]);
    const advised = { WithArguments: '> urgenttodo 1', OtherObject: '* urgenttodo 1', Made: 'todo 1' };
    for (const [fn, value] of Object.entries(advised)) expect([fn, (await run('actionsBoundMethodAdvice.ts', fn)).value]).toEqual([fn, value]);
  });

  it('names a function written onto the member called that it cannot tell, and keeps an item changed through this an error, each with advice that runs', async () => {
    const lead = 'Cannot see which functions "r.render" may be: it is called with schema data, and what those functions read has to be added to the query, but ';
    const advice = 'and this call may run it. Declare the method in a class and make an instance of it (`class Done extends Base { override render(todo: Todo) { ... } }`, ' +
      '`new Done().render(todo)`), or write a function there the compiler sees, one written out or named (`r.render = renderDone`).';
    expect(compile('writtenUnknown.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`)).toEqual([
      `16:10 TACTIQL1055[declare-method-in-class] ${lead}\`r.render = external\` at line 15 puts there "external", which may be any function, ${advice}`,
      `22:10 TACTIQL1055[declare-method-in-class] ${lead}\`r.render = make()\` at line 21 puts there what "make()" returns, which the compiler does not follow ` +
        `to every function it may return, ${advice}`,
    ]);
    expect(errors('writtenUnknownAdvice.ts')).toEqual([]);
    expect((await run('writtenUnknownAdvice.ts', 'InClass')).value).toBe(false);
    expect((await run('writtenUnknownAdvice.ts', 'Named')).value).toBe(false);
    // The item kept and changed through this: each place is an error (the read, both writes, the data handed to the constructor).
    expect(compile('heldItemSwapped.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '14:12 TACTIQL1001[pass-as-parameter]', '19:29 TACTIQL1007[type-with-fields]', '8:17 TACTIQL1007[keep-the-id]', '11:17 TACTIQL1007[keep-the-id]',
    ]);
    expect(errors('heldItemSwappedAdvice.ts')).toEqual([]);
    expect((await run('heldItemSwappedAdvice.ts', 'Swapped')).value).toBe('todo 2');
  });

  it('follows an action bound to another this, and says what to write for data bound with it, an object of actions passed whole, and a rest parameter', async () => {
    // remove.bind(null): the same function.
    expect((await run('actionsBound.ts', 'Bound')).value).toBe(true);
    // Data bound with .bind() to an action whose bound function is only called (`const go = remove.bind(null, todo); go()`):
    // followed as the call it is since .bind() of a project function is (it was TACTIQL1055 at 12:14). Handed on, it still is
    // TACTIQL1055 (invokedProjectFunctionsErrors.ts).
    expect(errors('actionsBoundData.ts')).toEqual([]);
    expect(compile('actionsBoundData.ts').operations.find((operation) => operation.name === 'actionsBoundData_BoundDataQuery')!.document).toMatch(/\bdone\b/);
    expect((await run('actionsBound.ts', 'BoundAdvised')).value).toBe(true);
    // An object holding an action, passed whole where the function called calls the action with data: followed as an argument's
    // property, held in a const, nested deeper, or returned by a hook, also by a hook of another module (asked of that module what
    // the object it returns holds); the form the error used to advise still runs.
    for (const fn of ['Whole', 'Held', 'Deep', 'Called']) expect([fn, (await run('actionsObjectProp.ts', fn)).value]).toEqual([fn, true]);
    expect(errors('actionsObjectPropCross.ts')).toEqual([]);
    for (const fn of ['Whole', 'Held', 'Deep', 'Called']) {
      expect([fn, (await runLinked('actionsObjectPropCross.ts', ['actionsObjectPropHook.ts'], fn)).value]).toEqual([fn, true]);
      expect([fn, (await runLinked('actionsObjectPropCrossAdvised.ts', ['actionsObjectPropHook.ts'], fn)).value]).toEqual([fn, true]);
    }
    // A rest parameter: one error, in the function, naming the call to change (none at the call).
    expect(errors('actionsRest.ts')).toEqual(['7:100 TACTIQL1001', '12:54 TACTIQL1001']);
    const rest = compile('actionsRest.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(rest[0]).toContain(
      '"list" is a rest parameter, whose items the compiler does not follow back to the arguments a call passes. ' +
        'Take the list as one parameter, (list: readonly Todo[]) in place of (...list: Todo[]), and pass a list where it is called: remove(todos) in place of remove(...todos).',
    );
    expect(rest[1]).toContain('texts([todos[0]!, todos[1]!]) in place of texts(todos[0]!, todos[1]!).');
    expect((await run('actionsRestAdvised.ts', 'Rest')).value).toBe(true);
    expect((await run('actionsRestAdvised.ts', 'RestItems')).value).toEqual(['todo 1', 'todo 2']);
  });

  it('follows a feed kept in a context to every provider: what its readers read of the pages joins each feed\'s pages operation, and an insert into it is checked', () => {
    // Readers through useContext(...)!, a hook returning it, { feed, filter }, a callback and an action; providers of three contexts.
    expect(compile('feedContextReaders.tsx').diagnostics).toEqual([]);
    expect(compile('feedContext.tsx').diagnostics).toEqual([]);
    const feeds = documents('feedContextFeeds.ts');
    const screens = documents('feedContext.tsx');
    /** What a document selects on each todo of a page. */
    const node = (document: string) => document.slice(document.indexOf('node {'), document.indexOf('pageInfo'));
    // Screen's feed: the rows' text, Filtered's done (the feed in { feed, filter }, made in useMemo), Authors' name (a hook
    // returning the context's value, read in a callback). The toolbar's hasMore, error and loadMore() select nothing.
    const screen = node(feeds.feedContextFeeds_useFeedPagesQuery!);
    for (const field of ['text', 'done', 'author {', 'name']) expect(screen).toContain(`    ${field}\n`);
    // A second provider of FeedContext, with its own feed (<FeedContext value={feed}>): what FeedContext's readers read, not ListContext's.
    const open = node(screens.feedContext_OpenScreen_feedPagesQuery!);
    for (const field of ['text', 'name']) expect(open).toContain(`    ${field}\n`);
    expect(open).not.toContain('done');
    // A feed under the viewer: its first page comes with the viewer's query, the later ones with its pages operation.
    const first = screens.feedContext_UserScreenQuery!;
    expect(node(first.slice(first.indexOf('todoPages_')))).toContain('      text\n');
    expect(node(feeds.feedContextFeeds_useUserFeedPagesQuery!)).toContain('text');
    // An insert into the feed of ListContext is checked against what every reader of that feed reads (Authors through FeedContext);
    // into the feed of a context no component provides, it says so and to provide it.
    const inserts = compile('feedContextErrors.tsx').diagnostics;
    expect(inserts.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.severity} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '10:91 error TACTIQL1129 undefined', '10:91 error TACTIQL1129 undefined', '18:78 warning TACTIQL1276 provide',
    ].map((line) => line.replace(' undefined', ` ${inserts[0]!.recipe}`)));
    expect(inserts[0]!.message).toContain('has no "author", which feedContextReaders_Authors_useFeedContext_pages (feedContextReaders.tsx:19) reads on each Todo of that list');
    expect(inserts[1]!.message).toContain('has no "done", which feedContextReaders_Filtered_ListContext_feed_pages (feedContextReaders.tsx:26) reads on each Todo of that list');
    expect(inserts[2]!.message).toContain('past the context UnprovidedContext, which no component of the project provides. ');
    expect(inserts[2]!.message).toContain('Provide UnprovidedContext with the feed in the component that starts it (<UnprovidedContext value={feed}>)');
  });

  it('selects what a function literal provided as a context value reads where its readers call it with data', () => {
    // Every provider of the context, a named function or a literal (also two in one component), adds what it reads to the reader's fragment.
    for (const [name, document] of Object.entries(documents('contextFunctions.tsx'))) {
      const fragment = document.slice(document.indexOf('fragment contextFunctions_Row_todo'));
      for (const field of ['done', 'text', 'author {\n    __typename\n    name\n  }', 'id', 'tags']) expect([name, fragment]).toEqual([name, expect.stringContaining(`  ${field}\n`)]);
    }
  });

  it('follows lists filled through a copy of a Map that shares them, however the copy is held', async () => {
    const texts = ['todo 1', 'todo 2', 'todo 3'];
    expect((await run('mapCopy.ts', 'FillCopy')).value).toEqual(texts);
    expect((await run('mapCopy.ts', 'FillOriginal')).value).toEqual([false, true, false]);
    expect((await run('mapCopy.ts', 'SetOnCopy')).value).toEqual(['1', '2', '3']);
    expect((await run('mapCopy.ts', 'FillTemporary')).value).toEqual(texts);
    expect((await run('mapCopy.ts', 'FillLet')).value).toEqual([texts, 0]);
    // A list set on the copy only: the original's reads are not selected on it.
    expect((await run('mapCopy.ts', 'SetOnCopyOnly')).value).toEqual([texts, []]);
    const document = documents('mapCopy.ts').mapCopy_SetOnCopyOnlyQuery!;
    expect(document).toContain('viewer {\n    __typename\n    todos {\n      __typename\n      id\n    }\n  }');
  });

  it('follows records read by a key that is also a field name, objects filled by a computed key, lists of objects made inline, tuples a generic helper makes, and functions called where they are written', async () => {
    expect((await run('flowsThird.ts', 'ByDone')).value).toEqual([['todo 2'], ['2'], ['todo 1', 'todo 3']]);
    expect((await run('flowsThird.ts', 'ByTags')).value).toEqual(['todo 2']);
    expect((await run('flowsThird.ts', 'GroupedDone')).value).toEqual(['todo 2']);
    expect((await run('flowsThird.ts', 'Declared')).value).toEqual([['todo 2'], ['todo 1', 'todo 3']]);
    expect((await run('flowsThird.ts', 'Filtered')).value).toEqual([[['todo 2'], ['todo 1', 'todo 3']]]);
    const pairs = [['todo 1', 'user 1'], ['todo 2', 'user 2'], ['todo 3', 'user 3']];
    expect((await run('flowsThird.ts', 'Zipped')).value).toEqual(pairs);
    expect((await run('flowsThird.ts', 'ZippedFrom')).value).toEqual(pairs);
    expect((await run('flowsThird.ts', 'Swapped')).value).toEqual(['user 1', 'todo 1']);
    expect((await run('flowsThird.ts', 'Picked', true)).value).toBe('todo 1');
    expect((await run('flowsThird.ts', 'Picked', false)).value).toBe('todo 2');
    expect((await run('flowsThird.ts', 'PickedBy', false)).value).toBe('todo 2');
    expect((await run('flowsThird.ts', 'PickedLater')).value).toBe('todo 3');
  });

  it('follows a list an array method makes from schema data to what a hook or helper returns, kept in a const, a let, an object or useMemo', async () => {
    const path = file('returnedCell.ts');
    const compiler = await Compiler.create(matrix);
    const problems: string[] = [];
    try {
      for (const cell of returnedCells()) {
        const result = runnable(compiler.transform(path, cell.code, { verify: true })!);
        const errors = failures(result.diagnostics);
        if (errors.length) {
          problems.push(`${cell.id}: ${errors.map((error) => `${error.code} ${error.message}`).join(' | ')}`);
          continue;
        }
        try {
          const { value } = await runCode(result.code!, 'Run');
          if (JSON.stringify(value) !== JSON.stringify(cell.expected)) problems.push(`${cell.id}: reads ${JSON.stringify(value)}, the source ${JSON.stringify(cell.expected)}`);
        } catch (error) {
          problems.push(`${cell.id}: throws when run: ${(error as Error).message}`);
        }
      }
    } finally {
      compiler.close();
    }
    expect(problems).toEqual([]);
  });

  it('rewrites computed field keys at their brackets, keeping keys with effects', async () => {
    expect((await run('rewrites.ts', 'BracketInKey')).value).toBe('todo 1');
    expect((await run('rewrites.ts', 'BracketInComment')).value).toBe('todo 1');
    const p = { n: 1 };
    expect((await run('rewrites.ts', 'KeyWithEffects', p)).value).toEqual(['todo 1', 2]);
    expect(p.n).toBe(2);
  });

  it('evaluates hoisted guards and values without throwing before the narrowing they rely on', async () => {
    expect((await run('guards.ts', 'OperandOrder', {})).value).toBeNull();
    expect((await run('guards.ts', 'OperandOrder', { opts: { size: 3 } })).value).toBe('avatar-3');
    expect((await run('guards.ts', 'NestedAfterExit', undefined)).value).toBeNull();
    expect((await run('guards.ts', 'NestedAfterExit', { n: 4 })).value).toBe('avatar-4');
    expect((await run('guards.ts', 'SwitchNarrowed', undefined)).value).toBeNull();
    expect((await run('guards.ts', 'SwitchNarrowed', { kind: 'a', size: 5 })).value).toBe('avatar-5');
    expect((await run('guards.ts', 'TypeGuardExit', undefined)).value).toBeNull();
    expect((await run('guards.ts', 'TypeGuardExit', { on: true })).value).toBe('user 0');
    // Operands keep their order, made optional where the source relies on narrowing.
    const order = compile('guards.ts').operations.find((operation) => operation.name === 'soundness_guards_OperandOrderQuery')!;
    expect(order.variables.map((variable) => variable.expr)).toEqual([
      '!!(p.opts) && !!(p.opts.size > 0)',
      '!!(p.opts) && !!(p.opts.size > 0) ? p.opts?.size : 0',
    ]);
  });

  it('evaluates hoisted values that can throw only where the guards of their read hold', async () => {
    expect((await run('throwing.ts', 'Divided', false, 0n)).value).toBe(false);
    expect((await run('throwing.ts', 'Divided', true, 1n)).sent).toEqual([{ operation: 'throwing_DividedQuery', variables: { limit: 1, on: true } }]);
    expect((await run('throwing.ts', 'Fallback', 5, 0n)).value).toBe(5);
    expect((await run('throwing.ts', 'Fallback', undefined, 1n)).value).toBe(1);
    expect((await run('throwing.ts', 'KeyIn', { o: 1 })).value).toBe(false);
    expect((await run('throwing.ts', 'KeyIn', { o: { n: 1 } })).value).toBe(1);
    expect((await run('throwing.ts', 'Template', Symbol('s'))).value).toBe(false);
    expect((await run('throwing.ts', 'Template', 'ab')).value).toBe(2);
    expect((await run('throwing.ts', 'Passed', false, 0n)).value).toBe(false);
    expect((await run('throwing.ts', 'Passed', true, 1n)).value).toBe('avatar-1');
    // Where the guards cannot be evaluated as the query starts: a loop, a call, `try`,
    // an exit that is not an `if` of its own.
    expect(errors('throwingErrors.ts')).toEqual(['8:29 TACTIQL1015', '20:41 TACTIQL1015', '28:29 TACTIQL1015', '40:27 TACTIQL1015']);
    expect(compile('throwingErrors.ts').diagnostics[0]!.message).toContain('whether it runs depends on "for (const on of [false])"');
  });

  it('keeps a hoisted value that can throw behind its guards and the calls before it, however it is written', async () => {
    // A symbol interpolated in a template: through a dot, a literal key, a conditional,
    // `??`, `&&`, a comma, a nested template. Behind the typeof guard, none throws.
    for (const form of ['Dot', 'Bracket', 'Conditional', 'Nullish', 'Or', 'Comma', 'Nested']) {
      expect([form, (await run('throwingSyntax.ts', `Template${form}`, { x: Symbol('s') }, true)).value]).toEqual([form, false]);
      expect([form, (await run('throwingSyntax.ts', `Template${form}`, { x: 'ab' }, true)).value]).toEqual([form, 2]);
    }
    // A bigint operator with a literal on the right that cannot throw needs no guard.
    for (const form of ['DivideLiteral', 'RemainderLiteral', 'PowerLiteral', 'DivideParenthesized']) {
      expect([form, (await run('throwingSyntax.ts', form, 4n)).value]).toEqual([form, 1]);
    }
    // An `in` guard made safe by an earlier typeof (and truthiness) or by the declared type.
    expect((await run('throwingSyntax.ts', 'InAfterTypeof', { o: 1 }, 0n)).value).toBe(false);
    expect((await run('throwingSyntax.ts', 'InAfterTypeof', { o: { n: 1 } }, 1n)).value).toBe(1);
    expect((await run('throwingSyntax.ts', 'InOnObject', { o: {} }, 0n)).value).toBe(false);
    expect((await run('throwingSyntax.ts', 'InAfterTruthyTypeof', { o: null }, 0n)).value).toBe(null);
    expect((await run('throwingSyntax.ts', 'InAfterTruthyTypeof', { o: { n: 1 } }, 1n)).value).toBe(1);
    // An exit of its own is a guard; a call that cannot throw is no exit; one before the query start is done by then.
    await expect(run('throwingSyntax.ts', 'ThrowsBefore', 0n)).rejects.toThrow('zero input');
    expect((await run('throwingSyntax.ts', 'QuietCallBefore', 1n)).value).toBe(1);
    expect((await run('throwingSyntax.ts', 'CheckedBefore', 1n)).value).toBe(1);
    // The unsound neighbours: a divisor that may be zero, an `in` nothing makes safe, and
    // a call that may throw between the query start and the read (an assertion function,
    // a function that throws, directly, through another, as a constructor or a method).
    const source = readFileSync(file('throwingSyntaxErrors.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) => (line.includes('q.todos(') ? [`${index + 1} TACTIQL1015`] : []));
    expect(reads).toHaveLength(11);
    const { diagnostics } = compile('throwingSyntaxErrors.ts');
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual(reads);
    expect(diagnostics[6]!.message).toContain('whether it runs depends on "check(n);"');
  });

  it('checks in development that a hoisted argument is the value the source computes at the read', async () => {
    const stale = /with \$\w+ = .* for it: the value changed after that/;
    const touch = (o: Record<string, unknown>) => {
      for (const key of Object.keys(o)) o[key] = typeof o[key] === 'boolean' ? !o[key] : (o[key] as number) + 1;
    };
    await expect(run('verify.ts', 'OutOfSight', { n: 1 }, touch)).rejects.toThrow(
      'tactiql: "todos" is read from the data of verify_OutOfSightQuery with limit = 2, but verify_OutOfSightQuery was started with $n = 1 for it',
    );
    let reads = 0;
    await expect(run('verify.ts', 'Getter', { get n() { return ++reads; } })).rejects.toThrow(stale);
    await expect(run('verify.ts', 'Nested', { done: false }, touch)).rejects.toThrow('with filter.done = true, but verify_NestedQuery was started with $done = false');
    await expect(run('verify.ts', 'AfterMutation', { n: 1 }, touch)).rejects.toThrow(
      'with first = 2, but the mutation verify_AfterMutation_addTodoMutation was sent with $n = 1 for it',
    );
    // Inside a fragment, against the value the operation binds its argument to.
    await expect(run('verify.ts', 'FragmentArgument', { n: 1 }, touch)).rejects.toThrow(
      'tactiql: "comments" is read from the data of verify_FragmentArgumentQuery at todo_58c353e4 with first = 2, but verify_FragmentArgumentQuery was started with $n = 1 for it',
    );
    expect((await run('verify.ts', 'FragmentArgument', { n: 1 }, () => {})).value).toBe(1);
    expect((await run('verify.ts', 'FragmentLiteral')).value).toBe(2);
    // Spread twice with different values: against the spread the data is under.
    expect((await run('verify.ts', 'FragmentTwice', { a: 1, b: 3 }, () => {})).value).toEqual([1, 3]);
    await expect(run('verify.ts', 'FragmentTwice', { a: 1, b: 3 }, (o: { a: number }) => void o.a++)).rejects.toThrow(
      /at todo_\w+ with first = 2, but verify_FragmentTwiceQuery was started with \$a = 1 for it/,
    );
    await expect(run('verify.ts', 'FragmentTwice', { a: 1, b: 3 }, (o: { b: number }) => void o.b--)).rejects.toThrow(
      /at todo_\w+ with first = 2, but verify_FragmentTwiceQuery was started with \$b = 3 for it/,
    );
    // Spread on an object and on one inside it, the read made below both: each read
    // against the spread its receiver is under, not the deepest spread above it.
    expect((await run('verify.ts', 'FragmentNested', { a: 1, b: 3 }, () => {})).value).toEqual([1, 3]);
    await expect(run('verify.ts', 'FragmentNested', { a: 1, b: 3 }, (o: { a: number }) => void o.a++)).rejects.toThrow(
      /at todo_\w+\.author\.todos\.0 with first = 2, but verify_FragmentNestedQuery was started with \$a = 1 for it/,
    );
    await expect(run('verify.ts', 'FragmentNested', { a: 1, b: 3 }, (o: { b: number }) => void o.b++)).rejects.toThrow(
      /at todo_\w+\.author\.todos\.0\.author\.todos\.0 with first = 4, but verify_FragmentNestedQuery was started with \$b = 3 for it/,
    );
    // A guard that changed where the compiler cannot see: the field is not in the response,
    // and the message says why.
    let shown = 0;
    await expect(run('verify.ts', 'GuardedGetter', { get show() { return shown++ > 0; } })).rejects.toThrow(
      /selects it only under a condition, and verify_GuardedGetterQuery was started with \$\w+ = false/,
    );
    // A function the compiler cannot see is handed what the guard reads: the guard is widened.
    expect((await run('verify.ts', 'Guarded', { show: false }, touch)).value).toBe(1);
    // Valid programs do not trip it.
    expect((await run('verify.ts', 'Props', { n: 2, status: null, ids: ['u1'] })).value).toEqual([2, 3]);
    expect((await run('verify.ts', 'Optional', {})).value).toBe(3);
    expect((await run('verify.ts', 'InputObject', { filter: { done: true, authorIds: undefined } })).value).toBe(3);
    expect((await run('verify.ts', 'Loop', { first: 1 })).value).toEqual([1, 1]);
    expect((await run('verify.ts', 'OptionalChain', { id: null, first: 1 })).value).toBeNull();
    expect((await run('verify.ts', 'OptionalChain', { id: '1', first: 1 })).value).toEqual(['comment 0']);
    expect((await run('verify.ts', 'Bracket', { n: 1 })).value).toBe(1);
    expect((await run('verify.ts', 'WrittenBefore', { n: 1 })).value).toBe(2);
    // Without the option the compiled read is the plain key, and the documents are the same.
    expect(compile('verify.ts').code).not.toContain('$tactiqlVerify(');
    expect(compile('verify.ts', true).code).toContain('q[$tactiqlVerify(q, "todos_');
    expect(compile('verify.ts', true).operations.map((operation) => [operation.id, operation.document]))
      .toEqual(compile('verify.ts').operations.map((operation) => [operation.id, operation.document]));
  });

  it('follows elements through built-ins that box them again, and copies', async () => {
    const table: [string, unknown[], unknown][] = [
      ['GroupBy', [], ['todo 1', 'todo 3']],
      ['MapGroupBy', [], ['todo 2']],
      ['ArrayFrom', [], ['todo 1', 'todo 2', 'todo 3']],
      ['ById', ['2'], 'todo 2'],
      ['SetIteration', [], ['todo 1', 'todo 2', 'todo 3']],
      ['Entries', [], ['todo 1', [false, true, false], ['u1', 'u2', 'u3']]],
      ['Cloned', [], ['todo 1', 'todo 2', 'todo 3']],
      ['GroupedFromEntries', [], [['OPEN', ['user 1', 'user 3']], ['DONE', ['user 2']]]],
    ];
    for (const [fn, args, value] of table) expect([fn, (await run('reboxed.ts', fn, ...args)).value]).toEqual([fn, value]);
  });

  it('widens a guard across a call that runs, or is handed, a function whose code is out of sight, and only there', async () => {
    // `f` comes from out of sight and turns the guard on while the call runs: the field is
    // selected whatever the guard was at the start (each form, `Hidden...`), and run
    // against the server with the development guard on. A call that runs nothing out of
    // sight keeps the guard (`Kept...`).
    const operations = documents('hiddenCalls.ts');
    const names = exported('hiddenCalls.ts');
    const hidden = names.filter((name) => name.startsWith('Hidden'));
    expect(hidden).toHaveLength(39);
    for (const name of hidden) {
      expect([name, operations[`hiddenCalls_${name}Query`]]).not.toEqual([name, expect.stringContaining('@include')]);
      const p = { on: false };
      expect([name, (await run('hiddenCalls.ts', name, p, () => ((p.on = true), 0))).value]).toEqual([name, 'user 0']);
    }
    const kept = names.filter((name) => name.startsWith('Kept'));
    expect(kept).toHaveLength(7);
    for (const name of kept) {
      expect([name, operations[`hiddenCalls_${name}Query`]]).toEqual([name, expect.stringContaining('viewer @include(if: $on)')]);
      const p = { on: false };
      expect([name, (await run('hiddenCalls.ts', name, p, () => ((p.on = true), 0))).value]).toEqual([name, null]);
    }
    // `using` and `await using` run `Symbol.dispose` where the block ends (compiled only: Node 22 does not run `using`).
    const using = documents('hiddenUsing.ts');
    expect(exported('hiddenUsing.ts')).toHaveLength(3);
    for (const name of exported('hiddenUsing.ts')) expect([name, using[`hiddenUsing_${name}Query`]]).toEqual([name, expect.not.stringContaining('@include')]);
  });

  it('selects what each function of a list or object written out may read wherever a call reaches it, or reports the call', async () => {
    // However a call reaches a function held in a list or an object of the project, what
    // every function it may run reads is selected (the development guard passes on each),
    // or the call is an error: never a call that selects what only some of them read.
    const table: [string, unknown[], unknown][] = [
      ['Destructured', [], ['todo 1', 'user 1']], ['Alias', [], ['todo 1', 'user 1']], ['Index', [], ['todo 1', 'user 1']],
      ['LiteralIndex', [], 'user 1'], ['ComputedKey', ['author'], 'user 1'], ['Keys', [['text', 'author', 'done']], ['todo 1', 'user 1', false]],
      ['Values', [], ['todo 1', 'user 1', false]], ['Entries', [], ['text=todo 1', 'author=user 1', 'done=false']],
      ['EntriesLoop', [], ['todo 1', 'user 1', false]], ['MappedOut', [], ['todo 1', 'user 1']], ['Remapped', [], ['todo 1', 'user 1']],
      ['Filtered', ['x'], ['todo 1', 'user 1']], ['Found', ['Author'], 'user 1'], ['Helper', [], ['todo 1', 'user 1']],
      ['Optional', [], ['todo 1', 'user 1']], ['DestructuredLoop', [], ['todo 1', 'user 1']], ['FirstOf', [], 'todo 1'],
      ['Conditional', [false], 'user 1'], ['Methods', [], ['todo 1', false]], ['SpreadInto', [], ['todo 1', 'user 1', false]],
      ['Imported', ['author'], ['u1', 'todo 1', 'u1', false, 'user 1']], ['Returned', ['author'], 'user 1'], ['TupleIndex', [1], 'user 1'],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('registries.ts').sort());
    for (const [fn, args, value] of table) expect([fn, (await run('registries.ts', fn, ...args)).value]).toEqual([fn, value]);
    // A key computed from a prop selects what each function it may name reads.
    expect(documents('registries.ts').registries_ComputedKeyQuery).toMatch(/author \{[^}]*\bname\b[^]*\bdone\b[^]*\btext\b/);
    // An index typed as some positions of a tuple (`i: 0 | 1`) selects what each function there reads, as a number does of a list.
    expect(documents('registries.ts').registries_TupleIndexQuery).toMatch(/author \{[^}]*\bname\b[^]*\btext\b/);
    // `.call`, `.apply`, `.bind`, one a `Map` holds, a callback a function of the project calls.
    expect(errors('registryErrors.ts')).toEqual(['26:34 TACTIQL1055', '31:34 TACTIQL1055', '36:62 TACTIQL1007', '41:10 TACTIQL1055', '47:40 TACTIQL1055']);
    expect(exported('registryErrors.ts')).toHaveLength(5);
    // Advice that applies to a list or object of functions: iterate it, or call by name (was: type the parameter, pass the id).
    const [called, , , , handed] = compile('registryErrors.ts').diagnostics;
    expect(called!.message).toContain('Call it directly: `column.cell(...)`');
    expect(handed!.message).toContain('the function "({ cell }) => out.push(cell(todo))" gets it from the call it is handed to');
  });

  it('selects what the method of every class or object of the project a receiver may be reads, or reports the call', async () => {
    // An override in a subclass (here, or of a class of another module), a class or object
    // implementing an interface, each implementation of an abstract method; an exported
    // function's parameter, which a caller out of sight may pass any of.
    const table: [string, unknown[], unknown][] = [
      ['Overridden', [false], 'todo 1'], ['Overridden', [true], 'user 1'],
      ['AnyBase', [{ render: (todo: { author?: { name: string } }) => todo.author?.name }], 'user 1'],
      ['Interface', [true], false], ['Interface', [false], '1'], ['Abstract', [true], 'u1'], ['Abstract', [false], 'todo 1'],
      ['Imported', [true], 'user 1'], ['Imported', [false], 'todo 1'],
    ];
    expect([...new Set(table.map(([fn]) => fn))].sort()).toEqual(exported('overrides.ts').sort());
    for (const [fn, args, value] of table) expect([fn, args, (await run('overrides.ts', fn, ...args)).value]).toEqual([fn, args, value]);
    // An abstract method nothing implements; an override that writes what an argument was computed from.
    expect(errors('overridesErrors.ts')).toEqual(['30:3 TACTIQL1004', '9:24 TACTIQL1007']);
  });

  it('selects what every override reads wherever the receiver comes from, when the compiler does not follow it to where it is made', async () => {
    // A factory or singleton of another module, a reassigned let, useMemo, useRef, useState, Map.get, a field, ??,
    // a static factory, a getter, a module-level let, a class picked by a conditional, an identity function,
    // an anonymous subclass, a subclass of a class implementing an interface; and what such a method returns.
    const table: [string, unknown[], unknown][] = [
      ['ImportedFactory', [], false], ['ImportedSingleton', [], false], ['Reassigned', [true], false], ['Memo', [true], false],
      ['Ref', [], false], ['State', [], false], ['InMap', ['done'], false], ['Field', [], false], ['FieldInitializer', [], false],
      ['Fallback', [true], false], ['StaticFactory', [], false], ['Getter', [], false], ['ModuleLet', [], false],
      ['ConditionalClass', [true], false], ['Identity', [], false], ['Anonymous', [], false], ['InterfaceSubclass', [true], false],
      ['Returned', [true], 'user 9'],
    ];
    expect(compile('receivers.ts').diagnostics).toEqual([]);
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('receivers.ts').sort());
    for (const [fn, args, value] of table) expect([fn, (await run('receivers.ts', fn, ...args)).value]).toEqual([fn, value]);
  });

  it('widens a guard around a call of a function of the project that calls a method whose override runs a function out of sight', async () => {
    // A template method (this.each(f)), a field, a constructor-set field, ?., a static field, a closure,
    // an object's field, a helper on a module-level instance, on a parameter, in another module, on a
    // factory's result, a host of another module, a method held in a const; and the call in the component.
    const names = exported('guardOverrides.ts');
    expect(names).toHaveLength(15);
    expect(compile('guardOverrides.ts').diagnostics).toEqual([]);
    const documents_ = documents('guardOverrides.ts');
    for (const name of names) {
      expect([name, documents_[`guardOverrides_${name}Query`]]).toEqual([name, expect.not.stringContaining('@include')]);
      const flags = { on: false };
      expect([name, (await run('guardOverrides.ts', name, { flags, toggle: () => { flags.on = true; } })).value]).toEqual([name, 'user 0']);
    }
  });

  it('selects what overridden static methods, mixins and class expressions read', async () => {
    const table: [string, unknown[], unknown][] = [
      ['Static', [true], false], ['StaticThis', [], false],
      ['Mixed', [], [['todo 1', false]]], ['MixedParameter', [], [['todo 1', false]]],
      ['Expression', [], ['user 1']], ['NamedExpression', [], [false]],
      ['MixinInterface', [true], [false]],
    ];
    expect(compile('classForms.ts').diagnostics).toEqual([]);
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('classForms.ts').sort());
    for (const [fn, args, value] of table) expect([fn, (await run('classForms.ts', fn, ...args)).value]).toEqual([fn, value]);
  });

  it('selects what the type of the parameter of every function a call may run names (an implementation, an object literal, a generic subclass, a registry, a callback)', async () => {
    const table: [string, unknown[], unknown][] = [
      ['ThroughInterface', [], false], ['ObjectLiteral', [], 6], ['GenericImplementation', [], [false, true, false]],
      ['Registry', [], [['todo 1', false]]], ['CallbackNamed', [], [false]], ['CallbackInline', [], [false]], ['Direct', [], false],
    ];
    expect(compile('structuralImplementations.ts').diagnostics).toEqual([]);
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('structuralImplementations.ts').sort());
    for (const [fn, args, value] of table) expect([fn, (await run('structuralImplementations.ts', fn, ...args)).value]).toEqual([fn, value]);
  });

  it('selects what class members of every spelling read (arrow fields, static arrow fields, #private and symbol-named methods), and says what to write for a class that keeps functions or data in fields', async () => {
    const table: [string, string, unknown][] = [
      ['classMembers.ts', 'ArrowFields', ['todo 1', false]], ['classMembers.ts', 'StaticArrow', 'todo 1'],
      ['classMembers.ts', 'PrivateMethod', 'todo 1'], ['classMembers.ts', 'SymbolMethod', false],
      ['classMemberAdvice.ts', 'TableMethod', [['todo 1', false]]], ['classMemberAdvice.ts', 'TableFunction', [['todo 1', false]]],
      ['classMemberAdvice.ts', 'ViewModelMethod', 'todo 1'],
    ];
    for (const file of ['classMembers.ts', 'classMemberAdvice.ts']) {
      expect(compile(file).diagnostics).toEqual([]);
      expect(table.filter(([at]) => at === file).map(([, fn]) => fn).sort()).toEqual(exported(file).sort());
    }
    for (const [file, fn, value] of table) expect([fn, (await run(file, fn)).value]).toEqual([fn, value]);
    const messages = compile('classMemberErrors.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code} ${d.message}`);
    expect(messages.filter((message) => message.includes('"GenericTable" keeps the functions its constructor is given')).length).toBe(2);
    expect(messages.some((message) => message.includes('renderTable(todos, columns)'))).toBe(true);
    expect(messages.some((message) => /^28:28 TACTIQL1007 .*"TodoViewModel" keeps what its constructor is given.*new TodoViewModel\(\)\.title\(todo\)/.test(message))).toBe(true);
    expect(messages.join('\n')).not.toContain('cannot see the code of');
  });

  it('follows Object.assign to the method it puts in, a provider an interface method places, and leaves out classes only test files make', async () => {
    // `Object.assign({ n: 1 }, { renderAssigned })` handed where an interface is expected (was: nothing selected, no diagnostic).
    expect(compile('objectAssigned.ts').diagnostics).toEqual([]);
    expect((await run('objectAssigned.ts', 'Assigned')).value).toBe(false);
    // A provider `layout().wrap(children)` places through an interface method (was: no TACTIQL1137, the guard threw at the read).
    expect(errors('providerByMethod.tsx')).toEqual(['13:40 TACTIQL1137']);
    // A subclass only a test file makes is no candidate for a class-typed parameter elsewhere.
    expect(compile('testOnlyRenderers.ts').diagnostics).toEqual([]);
    expect(Object.values(documents('testOnlyRenderers.ts')).join('\n')).not.toMatch(/\bauthor\b/);
    expect((await run('testOnlyRenderers.ts', 'TestOnly', true)).value).toEqual([false]);
    expect((await run('testOnlyRenderers.ts', 'TestOnly', false)).value).toEqual(['todo 1']);
  });

  it('runs what a prototype set or a method replaced after the value is made puts there, or names the statement', async () => {
    // Object.setPrototypeOf, Reflect.setPrototypeOf, __proto__, Object.create, Object.defineProperty(ies), Object.assign onto
    // it, X.prototype.m = f in this module and another, r.m = f, through an alias (was: the class's method, no diagnostic,
    // the guard threw at what the new one reads).
    expect(compile('prototypeWrites.ts').diagnostics).toEqual([]);
    const names = exported('prototypeWrites.ts');
    expect(names).toHaveLength(12);
    const values: Record<string, unknown> = {};
    for (const name of names) values[name] = (await run('prototypeWrites.ts', name)).value;
    expect(Object.values(values).every((value) => value !== undefined)).toBe(true);
    expect(values.SetPrototype).toBe(false);
    expect(values.PrototypeObject).toBe((await run('prototypeWrites.ts', 'PrototypeObject')).value);
    // A prototype the compiler does not follow, a getter: TACTIQL1055 naming the statement, and the advice compiles and runs.
    expect(compile('prototypeWriteErrors.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code} ${d.message}`)).toEqual([
      expect.stringMatching(/^14:10 TACTIQL1055 .*"Object\.setPrototypeOf\(r, proto\)" sets the prototype of a value it may be called on/),
      expect.stringMatching(/^20:10 TACTIQL1055 .*"Object\.defineProperty\(r, 'render', \{ get: .*" writes "render"/),
    ]);
    expect(compile('prototypeWriteAdvice.ts').diagnostics).toEqual([]);
    expect((await run('prototypeWriteAdvice.ts', 'DeclaredInClass')).value).toBe(false);
    expect((await run('prototypeWriteAdvice.ts', 'CalledByName')).value).toBeDefined();
  });

  it('runs what a function a function returns reads, kept, picked or handed to a library function, or names the call', async () => {
    // A function written in a return or an arrow's body, of this module or another, a method, closing over a key, in an
    // object or list returned, passed through a function returning its argument, several, nested (was: TACTIQL1001 at the
    // returned function and TACTIQL1055 at the call); one handed to a library function, picked by a key, a condition or a
    // default, or made by a call (was: compiled, and the guard threw at what it reads).
    expect(compile('returnedFns.ts').diagnostics).toEqual([]);
    expect(compile('returnedFnMakers.ts').diagnostics).toEqual([]);
    const args: Record<string, unknown[]> = {
      Several: [true], PickedByKey: ['done'], PickedByCondition: [true], PickedByDefault: [undefined],
    };
    const names = exported('returnedFns.ts');
    expect(names).toHaveLength(20);
    const values: Record<string, unknown> = {};
    for (const name of names) values[name] = (await run('returnedFns.ts', name, ...(args[name] ?? []))).value;
    for (const name of names) expect([name, values[name] === undefined || String(values[name]).includes('undefined')]).toEqual([name, false]);
    expect(values).toMatchObject({
      AtOnce: 'todo 1', ExpressionBody: 'false', OtherKept: 'false', Method: 'todo 1', ClosedKey: 'false', ClosedKeyOther: '1',
      ObjectOf: 'todo 1', ObjectOfAtOnce: 'false', ListOf: '1,todo 1', Identity: 'todo 1', IdentityLocal: 'false', Several: 'false',
      Nested: '<todo 1>', MadeInList: 'todo 1,false',
    });
    expect((await run('returnedFns.ts', 'Several', false)).value).toBe('todo 1');
    expect((await run('returnedFns.ts', 'PickedByKey', 'text')).value).toMatch(/^todo 1,todo 2/);
    // The key a factory closes over is what its calls pass (`facByKey('text')`), not every field its type allows; which
    // depends on every module that may call it.
    const sorted = documents('returnedFns.ts').returnedFns_SortedQuery!.replace(/\s+/g, ' ');
    expect(sorted).toContain('text');
    expect(sorted).not.toMatch(/\bdone\b|\bauthor\b/);
    expect(compile('returnedFns.ts').dependencies).toContain(file('prototypeWrites.ts'));
    // A factory calling itself, a returned list a caller adds to, a function a library call picks: one error naming the call.
    expect(compile('returnedFnErrors.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`)).toEqual([
      expect.stringMatching(/^8:10 TACTIQL1055\[call-function-list\] .*"facDeep\(n - 1\)" is a call of "facDeep" in itself, and the compiler follows what a call returns only 8 calls deep/),
      expect.stringMatching(/^17:37 TACTIQL1055\[write-holder-out\] .*"facShared" is changed at returnedFnErrors\.ts:20:3 \(`facSharedList\(\)\.push\(facOther\)`\)/),
      expect.stringMatching(/^25:47 TACTIQL1055\[call-function-list\] .*"facPickFrom\(facCellsOut, key\)" is a function that call returns.*`\(item\) => cells\[key\]\(item\)`/),
    ]);
    expect(compile('returnedFnAdvice.ts').diagnostics).toEqual([]);
    expect((await run('returnedFnAdvice.ts', 'Recursive')).value).toBe('todo 1');
    expect((await run('returnedFnAdvice.ts', 'ChangedByCaller')).value).toBe('1,todo 1');
    expect((await run('returnedFnAdvice.ts', 'LibraryPick', 'done')).value).toMatch(/^false/);
  });

  it('runs what a Map, a ref, state, a getter, an object of another module or a computed pattern keeps, or names where it is lost', async () => {
    // A Map written out and only read, by a key, a union of keys or any key; a ref, also assigned; state, also set; a getter, of
    // an instance or of any value of its class; a singleton of another module; one a third module fills in; `const { [kind]: W }`
    // (was: TACTIQL1055 at each, but for the singleton).
    expect(compile('keptFns.ts').diagnostics).toEqual([]);
    const args: Record<string, unknown[]> = { MapUnion: ['done'], MapAnyKey: ['author'], RefSet: [true], StateSet: [true], Destructured: ['done'] };
    const names = exported('keptFns.ts');
    expect(names).toHaveLength(12);
    const values: Record<string, unknown> = {};
    for (const name of names) values[name] = (await run('keptFns.ts', name, ...(args[name] ?? []))).value;
    expect(values).toMatchObject({
      MapLiteral: 'false', MapUnion: 'false', MapAnyKey: 'user 1', Ref: 'false', RefSet: 'false', State: 'false',
      // (The test's useState runs no setter: what it sets is selected, below.)
      StateSet: 'todo 1', Getter: 'false', GetterByType: 'false', Singleton: 'false', Filled: 'todo 1', Destructured: 'false',
    });
    const kept = documents('keptFns.ts');
    const document = (name: string) => kept[`keptFns_${name}Query`]!.replace(/\s+/g, ' ');
    // A key picks its entry only; what a setter sets and what a third module fills in are selected too.
    expect(document('MapLiteral')).not.toMatch(/\btext\b/);
    expect(document('MapUnion')).toMatch(/\bdone\b.*\btext\b|\btext\b.*\bdone\b/);
    expect(document('StateSet')).toMatch(/\bauthor\b/);
    expect(document('Filled')).toMatch(/\bauthor\b/);
    // A Map changed, a ref or setter handed on, a setter given a function the compiler cannot see the returns of: TACTIQL1055 naming it.
    expect(compile('keptFnErrors.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`)).toEqual([
      expect.stringMatching(/^9:10 TACTIQL1055\[keep-a-key\] .*"growing" is changed at keptFnErrors\.ts:8:3 \(`growing\.set\('done', keptDone\)`\)/),
      expect.stringMatching(/^17:10 TACTIQL1055\[keep-a-key\] .*"ref" is handed on at keptFnErrors\.ts:16:3 \(`keepRef\(ref\)`\), where what is assigned to "ref\.current" is out of sight/),
      expect.stringMatching(/^25:10 TACTIQL1055\[keep-a-key\] .*"setRender" is handed on at keptFnErrors\.ts:24:19 \(`keepSetter\(setRender\)`\), where what it sets is out of sight/),
      expect.stringMatching(/^31:10 TACTIQL1055\[keep-a-key\] .*"setRender" is given a function at keptFnErrors\.ts:30:19 \(`setRender\(pickUpdate\(\)\)`\), which React calls/),
    ]);
    // Each one advises keeping a key and picking from an object written out (keptFnAdvice.ts), which runs.
    expect(compile('keptFnAdvice.ts').diagnostics).toEqual([]);
    expect((await run('keptFnAdvice.ts', 'KeyInState')).value).toBe('false');
    expect((await run('keptFnAdvice.ts', 'KeyInRef')).value).toBe('false');
  });

  it('distinguishes a fresh instance from copied methods even when a constructor or cast changes the receiver', () => {
    const name = 'rowFactoryCaller.tsx';
    const caller = file(name);
    const owner = file('rowFactory.ts');
    const source = readFileSync(owner, 'utf8');
    const page = readFileSync(caller, 'utf8');
    const compiler = compilerOf(name);
    const problems = () => failures(compiler.check([caller]).diagnostics);
    const clean = () => {
      expect(problems()).toEqual([]);
      expect(Object.values(documents(name)).join('\n')).toMatch(/\btext\b/);
    };
    clean();
    try {
      compiler.update({ overlay: { [owner]: source.replace('row: Row) {}', 'row: Row) { return copy(other); }') } });
      expect(problems()).toMatchObject([
        { code: 'TACTIQL1001', message: expect.stringContaining('RowFactory.make().build') },
        { code: 'TACTIQL1055', recipe: 'declare-method-in-class', message: expect.stringContaining('constructor') },
      ]);
      const cast = page.replace('{ RowFactory,', '{ copy, other, RowFactory,')
        .replace('RowFactory.make().captionFor', '(copy(other) as RowFactory).captionFor');
      compiler.update({ overlay: { [caller]: cast, [owner]: source } });
      expect(problems()).toMatchObject([{ code: 'TACTIQL1055', recipe: 'declare-method-in-class', message: expect.stringContaining('captionFor') }]);
      // Copying the same descriptors in a second statement does not write
      // onto the factory. The copy may still reach a call through an alias.
      const copied = source.replace(', Object.getOwnPropertyDescriptors(source))', ');\n  Object.defineProperties(result, Object.getOwnPropertyDescriptors(source))');
      compiler.update({ overlay: { [owner]: copied, [caller]: page } });
      clean();
      compiler.update({ overlay: { [caller]: cast } });
      expect(problems()).toMatchObject([{ code: 'TACTIQL1055', message: expect.stringContaining('captionFor') }]);
      // The write target alone changes. The compiler must check the call
      // again even though the factory and caller are identical.
      compiler.update({ overlay: { [caller]: page, [owner]: copied.replace('Object.create(Object.getPrototypeOf(source))', 'RowFactory as any') } });
      expect(problems().some((d) => d.code === 'TACTIQL1055' && d.message.includes('captionFor'))).toBe(true);
      compiler.update({ overlay: { [caller]: page, [owner]: copied.replace("new RowFactory({ id: 'plain' })", 'copy(other) as RowFactory') } });
      expect(problems().some((d) => d.code === 'TACTIQL1055' && d.message.includes('captionFor'))).toBe(true);
    } finally {
      compiler.update({ overlay: { [caller]: page, [owner]: source } });
    }
    clean();
  }, compileLimit(1));

  it('makes a call that runs every implementation a type admits depend on modules it does not import', () => {
    // A subclass in a module the caller does not reach can add an override (was: not a dependency, so watch mode kept the old query).
    const caller = compile('dispatchCaller.ts');
    expect(caller.diagnostics).toEqual([]);
    expect(caller.dependencies).toContain(file('dispatchPlain.ts'));
    // A second call of the same member on the same type takes the answer computed for the first: it depends on the same.
    expect(compile('dispatchSharedQuery.ts').depends.names).toContain('paintOnce');
    const again = compile('dispatchSharedFragment.ts');
    expect(again.diagnostics).toEqual([]);
    expect(again.depends.names).toContain('paintOnce');
    expect(again.dependencies).toContain(file('dispatchPlain.ts'));
  });

  it('compiles a call that runs every implementation again when a module it does not import starts writing one', () => {
    const plain = file('dispatchPlain.ts');
    const original = readFileSync(plain, 'utf8');
    const before = compile('dispatchCaller.ts');
    const compiler = compilerOf('dispatchCaller.ts');
    // What it looked up by name, rather than every module of the project: an edit elsewhere leaves it alone.
    expect(before.depends.names).toContain('render');
    expect(compiler.writesMember(plain, before.depends.names)).toBe(false);
    expect(Object.values(documents('dispatchCaller.ts')).join('\n')).not.toMatch(/\btags\b/);
    try {
      compiler.update({
        overlay: { [plain]: "import type { Todo } from '../graphql';\nimport { DispatchBase } from './dispatchBase';\n\n// Overrides render now.\nexport class DispatchPlain extends DispatchBase {\n  render(todo: Todo): unknown {\n    return todo.tags;\n  }\n}\n" },
      });
      // What a session asks of the changed module: it writes a member the caller looked up.
      expect(compiler.writesMember(plain, before.depends.names)).toBe(true);
      expect(Object.values(documents('dispatchCaller.ts')).join('\n')).toMatch(/\btags\b/);
    } finally {
      compiler.update({ overlay: { [plain]: original } });
    }
  });

  it('compiles a call that runs every implementation again when a type a module writing one imports changes', () => {
    // The writer's class is a ShapePainter only as dispatchShapeKind.ts says: an edit there, which writes no member of
    // the name, changes what the caller runs (was: the writer's imports were not among its dependencies after 6d00724f).
    const kind = file('dispatchShapeKind.ts');
    const original = readFileSync(kind, 'utf8');
    const before = compile('dispatchShapeCaller.ts');
    const compiler = compilerOf('dispatchShapeCaller.ts');
    expect(before.diagnostics).toEqual([]);
    expect(before.depends.files).toContain(kind);
    expect(compiler.writesMember(kind, before.depends.names)).toBe(false);
    expect(Object.values(documents('dispatchShapeCaller.ts')).join('\n')).not.toMatch(/\btags\b/);
    try {
      compiler.update({ overlay: { [kind]: original.replace("'other'", "'painter'") } });
      expect(compiler.changes(before.depends, new Set([kind]), new Set())).toBe(true);
      expect(Object.values(documents('dispatchShapeCaller.ts')).join('\n')).toMatch(/\btags\b/);
    } finally {
      compiler.update({ overlay: { [kind]: original } });
    }
  });

  it('says nothing of an object of plain helpers handed to several calls that give its functions no schema data', async () => {
    // As the runtime's refetch rule hands `{ refOf, keyOf }` to `decidable(result)` and `decide(result, ...)` (after the merge with main: was TACTIQL1018 at each).
    expect(compile('helpersPassedTwice.ts').diagnostics).toEqual([]);
    expect((await run('helpersPassedTwice.ts', 'DecideTodos')).value).toEqual(['a', expect.any(String)]);
  });

  it('runs what a call passes for the parameter a function of another module returns, or names the call', async () => {
    // `passOn(doneOnly)`, `passOnOr(undefined, doneOnly)` (was: TACTIQL1007, the higher-order component it cannot see through).
    expect(compile('returnedParameter.ts').diagnostics).toEqual([]);
    expect((await run('returnedParameter.ts', 'PassedOn')).value).toBe(false);
    expect((await run('returnedParameter.ts', 'PassedOnOr')).value).toBe(false);
    // `<Widget>` of `passOn<typeof TextWidget>(DoneWidget)` (was: TextWidget's fragment, no diagnostic, the guard threw at `done`),
    // and of a function that may return its other argument (was the same; now TACTIQL1055 naming the call; a callback, TACTIQL1007 as before).
    const tags = compile('returnedParameterTags.tsx');
    expect(tags.operations.find((operation) => operation.name === 'returnedParameterTags_TagPassedOnQuery')!.document).toMatch(/\bdone\b/);
    // A wrapper declared without code, as `memo` is: what it is given (after the merge with main: was TACTIQL1055 for `<Memo>` of `memo(Card)`).
    expect(tags.operations.find((operation) => operation.name === 'returnedParameterTags_TagKeptAsIsQuery')!.document).toMatch(/\bdone\b/);
    expect(tags.diagnostics.map((d) => `${d.line}:${d.column} ${d.code} ${d.message}`)).toEqual([
      expect.stringMatching(/^14:58 TACTIQL1055 Cannot see which components "<Widget>" may render: .*"passOnLast<typeof TextWidget>\(TextWidget, DoneWidget\)" is a component that call returns/),
      expect.stringMatching(/^19:15 TACTIQL1007 .*passOnLast/),
    ]);
  });

  it('selects what every component a JSX tag picked at run time may render reads, or names the tag', () => {
    // A map, a conditional, a function of another module, a let, a switch, a list, a local map, ||,
    // useMemo, a spread of props, a component passed as a prop, memo() and forwardRef().
    expect(compile('pickedComponents.tsx').diagnostics).toEqual([]);
    const picked = documents('pickedComponents.tsx');
    const names = exported('pickedComponents.tsx');
    expect(names).toHaveLength(12);
    for (const name of names) {
      const document = picked[`pickedComponents_${name}Query`]!;
      expect([name, /\bdone\b/.test(document), /\btext\b/.test(document)]).toEqual([name, true, true]);
    }
    // What lazy() makes renders the component its loader loads (was TACTIQL1055 at 14:58: see lazyParents.tsx). (A computed pattern
    // is followed: was TACTIQL1055 at 8:58.)
    expect(compile('pickedComponentErrors.tsx').diagnostics).toEqual([]);
    const lazyDone = compile('pickedComponentErrors.tsx').operations.find((operation) => operation.name === 'pickedComponentErrors_FromLazyQuery')!.document;
    expect(lazyDone).toMatch(/\bdone\b/);
    const computed = compile('pickedComponentErrors.tsx').operations.find((operation) => operation.name === 'pickedComponentErrors_FromComputedPatternQuery')!.document;
    expect([/\bdone\b/.test(computed), /\btext\b/.test(computed)]).toEqual([true, true]);
  });

  it('reports a call of a function of an object another module changes, naming where', () => {
    // An assignment where it is imported, `Object.assign`, a computed key, through a re-export
    // and `import * as`, through `import()`: never what the function written there reads.
    expect(errors('changedRegistries.ts')).toEqual(['13:10 TACTIQL1055', '16:10 TACTIQL1055', '19:10 TACTIQL1055', '22:10 TACTIQL1055', '25:10 TACTIQL1055']);
    expect(exported('changedRegistries.ts').filter((name) => /^[A-Z]/.test(name))).toHaveLength(5);
    const messages = compile('changedRegistries.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(messages[0]).toContain('but "assigned" is changed at changedRegistriesWriter.ts:6:1 (`assigned.text = (todo) => todo.author?.name`), so the functions it holds are not all written where it is declared. Write every function where "assigned" is declared and have no module change it');
    expect(messages[1]).toContain('"merged" is changed at changedRegistriesWriter.ts:7:1 (`Object.assign(merged,');
    expect(messages[2]).toContain('"keyed" is changed at changedRegistriesWriter.ts:9:1 (`keyed[key] = (todo) => todo.id`)');
    expect(messages[3]).toContain('"reexported" is changed at changedRegistriesWriter.ts:10:1 (`again.reexported.text = (todo) => todo.author?.id`)');
    expect(messages[4]).toContain('"loaded" is changed at changedRegistriesWriter.ts:11:6 (`import(\'./changedRegistries\')`)');
  });

  it('reports a call of a function of an object its own module changes, naming where', () => {
    // Before, the call was followed through the literal alone (a replaced function's reads were not
    // selected), or reported as a function type (TACTIQL1007) with the assigned function untraced (TACTIQL1001).
    expect(compile('changedHere.ts').diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe}]`))
      .toEqual(['13:10 TACTIQL1055[write-holder-out]', '16:10 TACTIQL1055[write-holder-out]']);
    const messages = compile('changedHere.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(messages[0]).toContain('but "cells" is changed at changedHere.ts:7:1 (`cells.done = (todo: Todo) => todo.done`)');
    expect(messages[1]).toContain('but "replaced" is changed at changedHere.ts:10:1 (`replaced[\'text\'] = (todo: Todo) => todo.done`)');
  });

  it('selects what a container built of the data is read as where its type comes from the place it is written', async () => {
    // Was: only the key fields, the text and done read from the container never selected.
    expect(compile('typedContainers.ts').diagnostics).toEqual([]);
    for (const fn of ['AnnotatedMap', 'FromEntries', 'GroupBy']) {
      expect((await run('typedContainers.ts', fn)).value).toEqual([expect.any(String), expect.any(String)]);
    }
    expect((await run('typedContainers.ts', 'TypedMap')).value).toEqual([expect.any(Boolean), expect.any(Boolean)]);
  });

  it('reports data cast to never on its way into Object.groupBy, at the cast, with a fix that runs', async () => {
    // Was: no diagnostic, and the query selected only todos { __typename }; run() threw at todo.text.
    expect(compile('gapCastGroupBy.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`)).toEqual([
      expect.stringMatching(/^8:78 TACTIQL1160\[remove-never-cast\] "todos" is schema data \(readonly Todo\[\]\) cast to never on its way into Object\.groupBy\(\) here/),
    ]);
    // What it advises: the call without the cast (castIntoLibrary.ts, Plain).
    expect((await run('castIntoLibrary.ts', 'Plain')).value).toEqual(['todo 1', 'todo 2']);
  });

  it.each(['Plain', 'NonNull', 'Satisfies', 'CastCallback', 'CastResult', 'MapGroupBy'])(
    'follows data into Object.groupBy through what keeps its type: %s', async (name) => {
      expect(compile('castIntoLibrary.ts').diagnostics).toEqual([]);
      expect(documents('castIntoLibrary.ts')[`castIntoLibrary_${name}Query`]).toMatch(/\btext\b/);
      expect((await run('castIntoLibrary.ts', name)).value).toEqual(['todo 1', 'todo 2']);
    });

  it.each([
    ['AngleNever', /TACTIQL1160\[remove-never-cast\] .*cast to never on its way into Object\.groupBy\(\)/],
    ['MapNever', /TACTIQL1160\[remove-never-cast\] .*cast to never on its way into Map\.groupBy\(\)/],
    ['NeverThenCast', /TACTIQL1160\[remove-never-cast\] .*cast to never on its way into Object\.groupBy\(\)/],
    ['AsAny', /TACTIQL1160\[remove-any\] .*cast to any here/],
    ['UnknownAndBack', /TACTIQL1001\[.*\] .*passes through unknown here and comes back typed/],
  ])('reports data cast on its way into Object.groupBy: %s', (name, message) => {
    const { diagnostics } = compile('castIntoLibraryErrors.ts');
    const line = readFileSync(file('castIntoLibraryErrors.ts'), 'utf8').split('\n').findIndex((text) => text.includes(`function ${name}(`)) + 1;
    const own = diagnostics.filter((d) => d.line > line && d.line <= line + 3).map((d) => `${d.code}[${d.recipe}] ${d.message}`);
    expect(own).toEqual([expect.stringMatching(message)]);
    // The fix (remove the cast) applied gives castIntoLibrary.ts's Plain, which runs.
  });

  it.each([
    ['CastList', 'remove-any'], ['CastArrayOf', 'remove-any'], ['CastReadonly', 'remove-any'], ['CastReadonlyArray', 'remove-any'],
    ['CastTuple', 'remove-any'], ['CastPartial', 'remove-any'], ['AngleList', 'remove-any'], ['Annotated', 'remove-any'],
    ['Destructured', 'remove-any'], ['Parameter', 'type-parameter'], ['Returned', 'remove-any'], ['ReturnedAny', 'remove-any'],
    ['StateOf', 'remove-any'], ['TypeArgument', 'remove-any'], ['PromiseOf', 'remove-any'], ['MapOf', 'remove-any'], ['Alias', 'remove-any'],
    ['AliasCast', 'remove-any'], ['Member', 'remove-any'], ['Predicate', 'narrowed-any'],
    ['PredicateObject', 'narrowed-any'], ['Asserted', 'narrowed-any'], ['IsArray', 'narrowed-any'], ['IsArrayUnknown', 'narrowed-any'],
    ['BoxItems', 'remove-any'], ['BoxArgument', 'remove-any'], ['NestedArgument', 'remove-any'], ['TreeArgument', 'remove-any'],
  ])('reports schema data given a type with any at or below its place, where it takes that type: %s', (name, recipe) => {
    const lines = readFileSync(file('anyInsideErrors.ts'), 'utf8').split('\n');
    const start = lines.findIndex((text) => text.includes(`function ${name}(`)) + 1;
    const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
    const own = compile('anyInsideErrors.ts').diagnostics.filter((d) => d.line > start && d.line <= end).map((d) => `${d.code}[${d.recipe}]`);
    expect(own).toEqual([`TACTIQL1160[${recipe}]`]);
  });

  // Each was silent (AnyStatePickRow said TACTIQL1352 with a fix that left it so): only the fields the component names were
  // fetched, and a read through the state (author.name) not.
  it.each([
    ['AnyStatePicked', 'useState<Todo | null>(null)'], ['AnyStateCast', 'useState<Todo | null>(null)'], ['AnyStateList', 'useState<Todo[]>([])'],
    ['AnyStateRecord', 'useState<Todo | null>(null)'], ['AnyStateUpdater', 'useState<Todo | null>(null)'],
    ['AnyStateFound', 'useState<Todo | undefined>()'], ['AnyStateIndexed', 'useState<Record<string, Todo>>({})'],
    ['AnyStateReducer', '(_: Todo | null, next: Todo)'], ['AnyStateForEach', 'useState<Todo | null>(null)'],
    ['AnyStatePickRow', 'Type "picked" as Todo'], ['AnyStateScalar', undefined], ['AnyStatePlain', undefined],
  ])('reports schema data given to a state typed any, with the type to write: %s', (name, advice) => {
    const lines = readFileSync(file('anyStateErrors.tsx'), 'utf8').split('\n');
    const start = lines.findIndex((text) => text.includes(`function ${name}(`)) + 1;
    const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
    const own = compile('anyStateErrors.tsx').diagnostics.filter((d) => d.line >= start && d.line <= end);
    expect(own.map((d) => `${d.code}[${d.recipe}]`)).toEqual(advice ? [`TACTIQL1160[${name === 'AnyStatePickRow' ? 'type-parameter' : 'remove-any'}]`] : []);
    if (advice) expect(own[0]!.message).toContain(advice);
  });

  // Each was silent: the field read by the key was not fetched.
  it.each([
    ['CastKeyHelper', 'castKeyCell', 'type-key'], ['CastKeyInline', 'CastKeyInline', 'read-by-name'], ['CastKeyConst', 'CastKeyConst', 'read-by-name'],
    ['CastKeyTyped', 'CastKeyTyped', undefined], ['CastKeyItems', 'CastKeyItems', undefined],
  ])('reports a field of schema data cast through another type and read by a key it cannot tell: %s', (name, at, recipe) => {
    const lines = readFileSync(file('castKeyErrors.tsx'), 'utf8').split('\n');
    const start = lines.findIndex((text) => text.includes(`function ${at}(`)) + 1;
    const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
    const own = compile('castKeyErrors.tsx').diagnostics.filter((d) => d.line >= start && d.line <= end).map((d) => `${d.code}[${d.recipe}]`);
    expect(own).toEqual(recipe ? [`TACTIQL1013[${recipe}]`] : []);
    if (name === 'CastKeyTyped') expect(reportedDocuments('castKeyErrors.tsx').castKeyErrors_CastKeyTypedQuery).toMatch(/\btext\b[\s\S]*\bdone\b|\bdone\b[\s\S]*\btext\b/);
    if (name === 'CastKeyItems') expect(reportedDocuments('castKeyErrors.tsx').castKeyErrors_CastKeyItemsQuery).toMatch(/\bname\b/);
  });

  // Each was silent: the component's reads through the undeclared prop were not fetched.
  it.each([
    ['SpreadPropLiteral', true], ['SpreadPropAny', true], ['SpreadPropHelper', true], ['SpreadPropElement', true],
    ['SpreadPropPassed', false], ['SpreadPropFields', false], ['SpreadPropHeld', false],
  ])('reports schema data spread into a component whose props do not declare it: %s', (name, reported) => {
    const lines = readFileSync(file('spreadPropErrors.tsx'), 'utf8').split('\n');
    const start = lines.findIndex((text) => text.includes(`function ${name}(`)) + 1;
    const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
    const own = compile('spreadPropErrors.tsx').diagnostics.filter((d) => d.line >= start && d.line <= end);
    expect(own.map((d) => `${d.code}[${d.recipe}]`)).toEqual(reported ? ['TACTIQL1160[declare-prop]'] : []);
    if (reported) expect(own[0]!.message).toMatch(/^"todo" is schema data spread from .* into <SpreadProp\w+Badge>, whose props have no "todo"/);
    if (name === 'SpreadPropHeld') expect(reportedDocuments('spreadPropErrors.tsx').spreadPropErrors_SpreadPropHeldQuery).toMatch(/\bname\b/);
  });

  // Each was silent: author.name, read back out of the container, was not fetched.
  it.each([
    ['LooseHeldKeySet', true], ['LooseHeldGet', true], ['LooseHeldKeysSpread', true], ['LooseHeldForEachKey', true],
    ['LooseHeldSetValues', true], ['LooseHeldListFind', true],
    ['LooseHeldWeak', false], ['LooseHeldCache', false], ['LooseHeldIterated', false], ['LooseHeldTyped', false],
  ])('reports schema data put into a container typed loosely and read back by a field: %s', (name, reported) => {
    const lines = readFileSync(file('looseHeldErrors.tsx'), 'utf8').split('\n');
    const start = lines.findIndex((text) => text.includes(`function ${name}(`)) + 1;
    const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
    const own = compile('looseHeldErrors.tsx').diagnostics.filter((d) => d.line >= start && d.line <= end);
    expect(own.map((d) => d.code)).toEqual(reported ? ['TACTIQL1001'] : []);
    if (reported) expect(own[0]!.message).toMatch(/(gives back|hands "\w+") the Todo data put into "\w+" typed .*type what it holds as Todo/);
    if (name === 'LooseHeldIterated' || name === 'LooseHeldTyped') {
      expect(reportedDocuments('looseHeldErrors.tsx')[`looseHeldErrors_${name}Query`]).toMatch(/author[\s\S]*\bname\b/);
    }
  });

  // Each was silent: a generic call inferred any for the data from a parameter typed any beside it (a reducer's state, a
  // callback's), or kept it in a ref typed so, and the query selected only the todo's key.
  it.each([
    ['InferredReducer', 'type-inferred-any', 'Type "state" as Todo'],
    ['InferredReducerInit', 'type-inferred-any', 'Type "current" as Todo, and compute the first state in place'],
    ['InferredActionState', 'type-inferred-any', 'Keep its id instead (todo.id, in what useActionState keeps)'],
    ['InferredHelper', 'type-inferred-any', 'Type "value" as Todo'],
    ['InferredReduce', 'type-inferred-any', 'Type "found" as Todo | null'],
    ['InferredRestReducer', 'type-inferred-any', 'Declare its first parameter on its own, typed Todo, before "...args"'],
    ['InferredHandle', 'return-read-fields', 'Return the fields its readers need as a plain object: ({ id: todo.id, <field>: todo.<field> }). Write each field its readers read in place of <field>'],
    ['InferredHandleObject', 'return-read-fields', 'Put the fields its readers need in place of "todo": { id: todo.id, <field>: todo.<field> }'],
    ['InferredPreactReducer', 'type-inferred-any', 'Type "state" as Todo'],
    ['InferredPreactHandle', 'return-read-fields', 'Return the fields its readers need as a plain object'],
    ['InferredReducerImported', 'type-inferred-any', 'which types it any because "state" of "reduceImported" is typed any, so the fields read from what comes back cannot be followed back to the query and are not fetched. Type "state" as Todo where "reduceImported" is declared (import type { Todo } from \'../graphql\')'],
  ])('reports schema data a generic call infers any for, or keeps where it is typed any: %s', (name, recipe, advice) => {
    const lines = readFileSync(file('inferredAnyErrors.tsx'), 'utf8').split('\n');
    const start = lines.findIndex((text) => text.includes(`function ${name}(`)) + 1;
    const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
    const own = compile('inferredAnyErrors.tsx').diagnostics.filter((d) => d.line >= start && d.line <= end);
    expect(own.map((d) => `${d.code}[${d.recipe}]`)).toEqual([`TACTIQL1160[${recipe}]`]);
    expect(own[0]!.message).toContain(advice);
  });

  it('selects what is read where a generic call infers the data\'s type, or infers any and gives back none of it', () => {
    const docs = documents('inferredAny.tsx');
    expect(flat(docs.inferredAny_InferredReducerFixedQuery!)).toMatch(/author \{ [^}]*\bname\b/);
    expect(flat(docs.inferredAny_InferredHelperFixedQuery!)).toMatch(/author \{ [^}]*\bname\b/);
    expect(docs.inferredAny_InferredComparedQuery).toMatch(/\btext\b/);
    expect(docs.inferredAny_InferredHandleFieldsQuery).toMatch(/\btext\b[\s\S]*\bdone\b|\bdone\b[\s\S]*\btext\b/);
  });

  it('selects what a function of the project reads of arguments spread into it from a list written out, or a const of one', () => {
    // Each was silent: the spread was not followed, and the query selected only the todo's key.
    expect(compile('spreadIntoProject.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}`)).toEqual([]);
    const docs = documents('spreadIntoProject.tsx');
    const selects = (name: string) => flat(docs[`spreadIntoProject_${name}Query`]!);
    for (const name of ['SpreadNamedList', 'SpreadInPlace', 'SpreadTyped', 'SpreadHook', 'SpreadMethod', 'SpreadOptional']) expect(selects(name), name).toMatch(/\btext\b/);
    for (const name of ['SpreadTwo', 'SpreadInMap', 'SpreadComponent']) expect(selects(name), name).toMatch(/author \{ [^}]*\bname\b/);
    expect(selects('SpreadKey')).toMatch(/\btext\b/);
    expect(selects('SpreadAfterPlain')).toMatch(/\bdone\b/);
  });

  it('reports arguments spread into a function of the project from a list it cannot read as TACTIQL1007, with the call written out', () => {
    const diagnostics = compile('spreadIntoProjectErrors.tsx').diagnostics;
    // (14:17: what a class keeps of its constructor's arguments, said with or without a spread.)
    expect(diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '14:17 TACTIQL1001[pass-as-parameter]', '22:30 TACTIQL1007[arguments-one-by-one]', '28:73 TACTIQL1007[arguments-one-by-one]',
      '33:53 TACTIQL1007[name-the-parameters]', '38:30 TACTIQL1007[arguments-one-by-one]', '50:32 TACTIQL1007[arguments-one-by-one]',
    ]);
    const said = diagnostics.map((d) => d.message).join('\n');
    expect(said).toContain('Pass the arguments one by one: spreadUnread(args[0]) in place of spreadUnread(...args)');
    expect(said).toContain('Declare the parameters one by one in place of "...rest", and hand them on: (todo: Todo) in place of (...rest: [Todo]), and spreadUnread(todo) in place of spreadUnread(...rest)');
    expect(said).toContain('Pass the arguments one by one: new SpreadView(args[0]) in place of new SpreadView(...args)');
  });

  it('says that a field with arguments is called where it was taken out of its object', () => {
    // Was silent where the call gives no schema data (`.length`, a scalar), and TACTIQL1001 about "a function passed in" where it does.
    const at = [...compile('fieldsApart.tsx').diagnostics].sort((a, b) => a.line - b.line);
    expect(at.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '9:14', '15:14', '21:14', '25:23', '30:14', '40:11',
    ].map((at) => `${at} TACTIQL1002[call-on-data]`));
    const said = (line: number) => compile('fieldsApart.tsx').diagnostics.find((d) => d.line === line)!;
    expect(said(9).message).toContain('Call it on its object: query.todos({ limit: 1 }) (after const query = startQuery()).');
    expect(said(15).message).toContain('Call it on its object: query.todos({ limit: 1 }).');
    expect(said(40).message).toContain('write query.search({ text: <String!> }) where it is read');
    expect(said(40).fix).toBeUndefined();
    const docs = Object.fromEntries(compile('fieldsApart.tsx').operations.map((operation) => [operation.name, operation.document]));
    expect(flat(docs.fieldsApart_ApartValueQuery!)).toMatch(/todos \{[^}]* text /);
    expect(flat(docs.fieldsApart_ApartOnCopyQuery!)).toMatch(/comments_\w+: comments\(first: 2\)/);
  });

  it('selects what a path names past the members and indexes of an object or list the code made around the data', () => {
    // Each was silent: `get({ row: todo }, 'row.text')` and the rest named no field of the data, so none was selected.
    expect(compile('heldPaths.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}`)).toEqual([]);
    const docs = documents('heldPaths.tsx');
    const reads: Record<string, RegExp> = {
      PathInBox: /author \{ [^}]*\bname\b/, PathInBoxList: /\btext\b/, PathInBoxHas: /\btags\b/, PathInConstBox: /author \{ [^}]*\bname\b/,
      PathInCastBox: /\btext\b/, PathInNestedBox: /\bdone\b/, PathAtIndex: /author \{ [^}]*\bname\b/, PathAtIndexInBox: /\btext\b/,
      PathInWrapped: /\bdone\b/, PathInMethodImport: /author \{ [^}]*\bname\b/, PathInEs: /\btext\b/, PathAt: /\bdone\b/,
      PathPicked: /\btext\b/, PathSortedBoxes: /\btext\b/, PathOrderedRows: /author \{ [^}]*\bname\b/, PathMappedRows: /\btext\b/,
      PathGroupedRows: /\bdone\b/, PathUniqueRows: /\btags\b/, PathFoundRow: /\btext\b/, PathFilteredRows: /\bdone\b/,
      PathKeyedRows: /author \{ [^}]*\bname\b/, PathConstRows: /\btext\b/, PathSearchedRows: /author \{ [^}]*\bname\b/,
      PathTableRows: /\btext\b/, PathChartRows: /author \{ [^}]*\bname\b/, PathChartConstRows: /\bdone\b/,
      PathBracketsInBox: /author \{ [^}]*\bname\b/, PathTwoDeepRows: /\btext\b/, PathKeyedValues: /author \{ [^}]*\bname\b/,
      PathSearchedNameList: /author \{ [^}]*\bname\b/, PathSearchedKeyList: /\btext\b/,
      PathEndsAtData: /author \{ [^}]*\bname\b/, PathPickedToData: /\btext\b/,
      PathToAdded: /viewer \{ [^}]*\bname\b/, PathToAddedList: /viewer \{ [^}]*\bname\b/,
      PathToAddedSorted: /viewer \{ [^}]*\bname\b/, PathToAddedFound: /viewer \{ [^}]*\bname\b/,
    };
    expect(Object.keys(reads).sort()).toEqual([...exported('heldPaths.tsx')].sort());
    for (const [name, read] of Object.entries(reads)) expect(flat(docs[`heldPaths_${name}Query`]!), name).toMatch(read);
  });

  it('selects a path written in a key object where the library takes a path or a function of the item, and says one known only at run time', () => {
    const result = compile('keyObjects.tsx');
    expect(failures(result.diagnostics).map((d) => `${d.line}:${d.column} ${d.code}`)).toEqual(['21:54 TACTIQL1013', '26:54 TACTIQL1013']);
    const doc = (name: string) => flat(result.operations.find((operation) => operation.name === `keyObjects_${name}Query`)!.document);
    expect(doc('KeyObjectPath')).toMatch(/author \{ [^}]*\bname\b[^}]*\} [^}]*\btags\b/);
    expect(doc('KeyObjectConst')).toMatch(/\btext\b/);
  });

  it('selects or says each path into each holder the code makes around the data, by every way of writing the path', () => {
    // Rows are holders (an object, one nested, a list of objects, a list with a spread, Object.fromEntries, a Map's
    // values, a tuple, Object.groupBy, Map.groupBy, Object.entries, a const two and three deep, what a function returns, a
    // state, an instance's field, a list of lists, a Map's get, structuredClone, a spread copy, a reducer's result, useMemo, a `let`, a member of a const), columns the paths (a literal, one through an index, brackets, a list of keys, a template, a
    // string known when the program runs). A cell that neither selects the field nor says so is a hole.
    const name = 'heldPathsMatrix.tsx';
    const lines = readFileSync(file(name), 'utf8').split('\n');
    const result = compile(name);
    const documents = Object.fromEntries(result.operations.map((operation) => [operation.name, flat(operation.document)]));
    const said = failures(result.diagnostics);
    const outcome = (cell: string) => {
      const start = lines.findIndex((text) => text.startsWith(`export function ${cell}(`)) + 1;
      const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
      if (said.some((diagnostic) => diagnostic.line > start && diagnostic.line <= end)) return 'said';
      const read = /Digits|Brackets/.test(cell) ? /author \{ [^}]*todos \{ [^}]*\btext\b/ : /author \{ [^}]*\bname\b/;
      return read.test(documents[`heldPathsMatrix_${cell}Query`] ?? '') ? 'selects' : 'SILENT';
    };
    const forms = ['Literal', 'Digits', 'Brackets', 'Array', 'Template', 'Runtime', 'Iteratee'];
    const table = (rows: Record<string, string>) => Object.fromEntries(Object.entries(rows).flatMap(([holder, cells]) =>
      cells.split(' ').map((cell, index) => [`Held${holder}${forms[index]}`, cell === 's' ? 'selects' : 'said'])));
    // s: selects, d: said; in the order of `forms`.
    const expected = table({
      Box: 's s s s s d s', Nested: 's s s s s d s', Tuple: 's s s s s d s', Rows: 's s s s s d s', Spread: 's s s s s d s',
      Entries: 's s s s s d s', MapValues: 's s s s s d s', GroupBy: 's s s s s d s', MapGroupBy: 's s s s s d s',
      ObjectEntries: 's s s s s d s', Lists: 's s s s s d s', MapGet: 's s s s s d s', Clone: 's s s s s d s', Copied: 's s s s s d s',
      Reduced: 's s s s s d s', Member: 's s s s s d s',
      // (A `let` the code sets again: what it holds where the call reads it is not followed, said with the path read in place.)
      Let: 'd d d d d d d',
      // (Five keys or more in a list: lodash's get takes them as any, said so.)
      TwoDeep: 's s s d s d s', ThreeDeep: 's s s d s d s', Returned: 's s s d s d s', Memo: 's s s d s d s',
      // (What useState and a class's constructor are given is said where it is given.)
      State: 'd d d d d d d', Instance: 'd d d d d d d',
    });
    expect(Object.keys(expected).sort()).toEqual([...exported(name)].sort());
    expect(Object.fromEntries(Object.keys(expected).map((cell) => [cell, outcome(cell)]))).toEqual(expected);
  });

  it('reports a function a library made from a path or a pattern, wherever it is held, where it is called with schema data', () => {
    // Each was silent (the query selected only `id`) but MadeAsProp, whose component calls it.
    const diagnostics = compile('madeIterateesErrors.tsx').diagnostics;
    expect(diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      ...['14:50', '19:50', '24:47', '28:50', '32:47', '37:47', '42:47', '47:50', '52:50', '57:50', '62:53', '67:51', '72:26', '76:48', '81:47',
        '86:50', '90:53', '94:15'].map((at) => `${at} TACTIQL1055[write-the-function]`),
      '103:16 TACTIQL1055[pass-function-written]',
    ]);
    expect(diagnostics.find((d) => d.line === 19)!.message).toContain("Write the function here, reading the fields it needs by name: `(item) => item.<field>`. Write each field it reads in place of <field>");
    expect(diagnostics.find((d) => d.line === 72)!.message).toContain('hand it the data in the same call: fp.filter((item: Todo) => item.<field>, startQuery().todos({ limit: 2 })).');
  });

  it('selects what a function a library made says by its type that it reads, held in a const', () => {
    expect(compile('madeIteratees.tsx').diagnostics).toEqual([]);
    expect(flat(documents('madeIteratees.tsx').madeIteratees_MadeKeyHeldQuery!)).toMatch(/\btext\b/);
  });

  it('reports schema data read by name through an index signature of any as TACTIQL1013 alone, not TACTIQL1160 too', () => {
    const lines = readFileSync(file('anyInsideErrors.ts'), 'utf8').split('\n');
    const start = lines.findIndex((text) => text.includes('function IndexArgument(')) + 1;
    const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
    expect(compile('anyInsideErrors.ts').diagnostics.filter((d) => d.line > start && d.line <= end).map((d) => d.code)).toEqual(['TACTIQL1013']);
  });

  it('says of schema data handed to a JSX element what a call of its component says: a tag typed any it cannot see into, a prop its props do not have', () => {
    // Each was silent (the query selects only \`id\`), the call with the prop its parameter does not have a warning.
    expect(compile('untypedTags.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '16:11 TACTIQL1160[type-component]', '21:11 TACTIQL1160[type-component]', '26:11 TACTIQL1160[type-component]',
      '31:11 TACTIQL1160[type-component]', '36:11 TACTIQL1160[type-component]', '83:11 TACTIQL1160[type-component]',
      '52:28 TACTIQL1160[declare-prop]', '58:31 TACTIQL1160[declare-prop]', '64:20 TACTIQL1160[declare-prop]',
    ]);
    const why = compile('untypedTags.tsx').diagnostics.map((d) => d.message);
    expect(why[0]).toMatch(/^"Nowhere" is typed any here \(the module '\.\/untypedTagsNowhere' it is imported from does not resolve\) and is given schema data, "todo"/);
    expect(why[3]).toMatch(/\(the module 'qa-untyped-tags' is declared without types\)/);
    expect(why[4]).toMatch(/\(the module '\.\/untypedTagsRow' has no export "NoExport"\)/);
    expect(why[6]).toMatch(/^"todo" is handed to <Narrow>, whose props have no "todo"/);
    expect(why[7]).toMatch(/^"todo" is handed to narrow\(\), whose parameter has no "todo"/);
    // An export that is there, whose value the checker types any: not "has no export", which sends the reader elsewhere.
    expect(why[5]).toMatch(/\(what the module '\.\/untypedTagsRow' exports as "AnyRow" is typed any\)/);
    // A component followed though it is typed any, and one typed as it is used: their reads, and nothing said.
    const docs = reportedDocuments('untypedTags.tsx');
    expect(docs.untypedTags_FollowedAnyConstQuery).toMatch(/\btext\b/);
    expect(docs.untypedTags_TypedTagQuery).toMatch(/\bdone\b/);
  });

  it('links reads through the implementation of a getter with a written function type', async () => {
    expect(compile('typedGetters.ts').diagnostics).toEqual([]);
    expect((await run('typedGetters.ts', 'Typed')).value).toBe('todo 1');
    expect((await run('typedGetters.ts', 'Compared')).value).toBe(true);
    expect((await run('typedGetters.ts', 'Loose')).value).toBe('todo 1');
    expect((await run('typedGetters.ts', 'Alias')).value).toBe('todo 1');
  });

  it('checks a getter handed to a callback after an edit changes what its imported body returns as unknown', () => {
    const name = 'importedGetters.ts';
    const owner = file('getterSource.ts');
    const readers = file('getterReaders.ts');
    const original = readFileSync(owner, 'utf8');
    const body = readFileSync(readers, 'utf8');
    const compiler = compilerOf(name);
    const problems = () => failures(compiler.check([file(name)]).diagnostics);
    expect(problems()).toEqual([]);
    try {
      compiler.update({ overlay: { [owner]: original.replace('{ text: todo.text }', 'todo') } });
      expect(problems()).toMatchObject([
        { file: file(name), code: 'TACTIQL1160', recipe: 'return-read-fields' },
        { file: file(name), code: 'TACTIQL1160', recipe: 'return-read-fields' },
        { file: file(name), code: 'TACTIQL1160', message: expect.stringContaining('"after"') },
        // The second instance holds a plain load and the imported query in reload.
        ...[42, 44, 45, 54].map((line) => ({
          file: file(name), line, code: 'TACTIQL1056', recipe: 'return-from-parameters',
        })),
        // The copies, cycle, defaults and built-ins carry the getter. The preview,
        // the array length and the promise handlers that ignore the row read no fields.
        // A getter forwarded into a property typed any (70, 78 and 98) is said there too, as one handed over as any is.
        ...([
          ...[2, 7, 16, 20, 29, 34, 40, 50, 50].map((line) => [line, 'TACTIQL1056']), [70, 'TACTIQL1160', 'remove-any'], [78, 'TACTIQL1160', 'remove-any'],
          ...[79, 83, 84, 85, 86, 87, 88, 89, 90].map((line) => [line, 'TACTIQL1056']), [98, 'TACTIQL1160', 'remove-any'],
          ...[100, 101, 102, 103, 104, 105].map((line) => [line, 'TACTIQL1056']), [116, 'TACTIQL1160'],
        ] as [number, string, string?][]).map(([line, code, recipe]) => ({
          file: readers, line, code, recipe: recipe ?? (code === 'TACTIQL1056' ? 'return-from-parameters' : 'return-read-fields'),
        })),
      ]);
      expect(failures(compile(name).diagnostics)).toEqual(problems());
      // Reassigning the field changes the source of the read without changing the class type.
      compiler.update({ overlay: { [readers]: body.replace('this.reload = reload;', 'this.reload = load;') } });
      expect(problems().filter((d) => d.file === file(name) && d.code === 'TACTIQL1056').map((d) => d.line)).toEqual([42, 45, 54]);
      // Only the member read as any matters. Changing which one holds the
      // original object keeps the getter's type and all caller text the same.
      compiler.update({ overlay: {
        [readers]: body,
        [owner]: original.replace('shown: { text: todo.text }, other: todo', 'shown: todo, other: { text: todo.text }'),
      } });
      expect(problems()).toMatchObject([
        { code: 'TACTIQL1160', message: expect.stringContaining('load().shown') },
        { file: readers, line: 11, code: 'TACTIQL1056', recipe: 'return-from-parameters' },
      ]);
    } finally {
      compiler.update({ overlay: { [owner]: original, [readers]: body } });
    }
    expect(problems()).toEqual([]);
    expect(failures(compile(name).diagnostics)).toEqual([]);
  }, compileLimit(1));

  it('explains which use of an unknown getter result or stored value loses the fields', () => {
    const diagnostics = [...compile('opaqueGetters.ts').diagnostics].sort((a, b) => a.line - b.line);
    expect(diagnostics.map((d) => [d.line, d.code, d.recipe])).toEqual([
      [6, 'TACTIQL1351', 'name-the-fields'],
      [12, 'TACTIQL1007', 'type-with-fields'],
      [18, 'TACTIQL1007', 'type-with-fields'],
      [28, 'TACTIQL1001', 'drop-the-cast'],
      [29, 'TACTIQL1001', 'drop-the-cast'],
      [30, 'TACTIQL1001', 'drop-the-cast'],
    ]);
  });

  it('reports callback results that pass through unknown on their way to any', () => {
    const problems = compile('getterUnknown.ts').diagnostics;
    expect(problems.map((d) => [d.line, d.code, d.recipe])).toEqual([
      ...[14, 15, 16, 17, 18, 19, 38, 39].map((line) => [line, 'TACTIQL1160', 'return-read-fields']),
      ...[40, 41].map((line) => [line, 'TACTIQL1160', 'type-parameter']),
      [55, 'TACTIQL1160', 'remove-any'],
    ]);
    expect(reportedDocuments('getterUnknown.ts').getterUnknown_ScalarQuery).toMatch(/\btext\b/);
  });

  it('says of schema data handed to a place of a project function the checker types any what it says of a parameter written any: a prop, a child, a spread, a member, implicit any, the error type', () => {
    // Each was a warning that nothing is read, or nothing at all for the spread. Now TACTIQL1160 at the annotation, as for
    // `show(todo: any)`: one for the component a JSX element and a call both hand the data to (`MemberAny`).
    const reported = compile('anyPlaces.tsx').diagnostics;
    expect(reported.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '9:29 TACTIQL1160[type-parameter]', '18:26 TACTIQL1160[type-parameter]', '27:27 TACTIQL1160[type-parameter]',
      '36:33 TACTIQL1160[type-parameter]', '45:35 TACTIQL1160[type-parameter]', '60:24 TACTIQL1160[fix-type]',
      '69:25 TACTIQL1160[fix-type]', '79:19 TACTIQL1160[annotate-parameter]',
      '111:19 TACTIQL1160[return-read-fields]', '121:23 TACTIQL1160[return-read-fields]', '126:27 TACTIQL1160[return-read-fields]',
      '137:33 TACTIQL1160[return-read-fields]', '139:34 TACTIQL1160[return-read-fields]', '149:25 TACTIQL1160[type-parameter]',
      '163:23 TACTIQL1160[return-read-fields]', '163:59 TACTIQL1160[return-read-fields]',
      '191:19 TACTIQL1160[return-read-fields]', '192:32 TACTIQL1160[return-read-fields]',
      '193:22 TACTIQL1160[return-read-fields]', '194:17 TACTIQL1160[return-read-fields]', '195:18 TACTIQL1160[return-read-fields]',
      '216:28 TACTIQL1160[return-read-fields]', '216:53 TACTIQL1160[type-parameter]',
      '224:14 TACTIQL1160[remove-any]', '230:14 TACTIQL1160[remove-any]', '237:14 TACTIQL1160[remove-any]',
      '244:9 TACTIQL1160[remove-any]', '250:36 TACTIQL1160[remove-any]',
      '262:14 TACTIQL1160[remove-any]', '263:15 TACTIQL1160[remove-any]', '264:15 TACTIQL1160[remove-any]',
      '138:36 TACTIQL1160[return-read-fields]',
    ]);
    const why = reported.map((d) => d.message);
    expect(why[0]).toMatch(/^"todo" is schema data \(Todo\) passed as "todo" to "\{ todo \}" of <AnyProps>, which is typed any,/);
    expect(why[3]).toMatch(/passed as "children" to "\{ children \}" of <ChildAny>/);
    expect(why[4]).toMatch(/of <MemberAny>, whose "todo" is typed any, .* Type "todo" there as Todo/);
    expect(why[5]).toMatch(/which the checker types any \(Missing: "Missing" names no type\)/);
    expect(why[6]).toMatch(/which the checker types any \(ComponentPropz<typeof AnyProps>: the module 'react' has no export "ComponentPropz"\)/);
    expect(why[7]).toMatch(/which has no type \(implicit any\), .* Give "todo" the type of what it is handed: Todo/);
    expect(why[8]).toContain('"get()" typed any');
    expect(why[10]).toContain('"source.get()" typed any');
    const docs = reportedDocuments('anyPlaces.tsx');
    for (const name of ['JsxDestructured', 'JsxWhole', 'JsxSpread', 'JsxChild', 'JsxMember', 'CallMember', 'CallErrorType', 'JsxErrorType', 'CallImplicit']) {
      expect(docs[`anyPlaces_${name}Query`], name).not.toMatch(/\b(text|done)\b/);
    }
    // A component typed with its props, handed the data in a spread: followed.
    expect(docs.anyPlaces_JsxSpreadTypedQuery).toMatch(/\btext\b/);
    expect(docs.anyPlaces_JsxSpreadTypedHeldQuery).toMatch(/\btext\b/);
    expect(docs.anyPlaces_ScalarResultQuery).toMatch(/\bdone\b/);
    expect(docs.anyPlaces_ReplacedQuery).toMatch(/\bdone\b/);
    expect(docs.anyPlaces_ScalarRestQuery).toMatch(/\btext\b/);
    expect(docs.anyPlaces_TypedScalarQuery).toMatch(/\btext\b/);
    expect(flat(docs.anyPlaces_TypedPairQuery!)).toMatch(/\bdone\b.*\btext\b/);
  });

  it('follows a component made by memo() or forwardRef() renamed by a const and picked by a condition, as a plain function, and says TACTIQL1055 at each branch it cannot see into', () => {
    // Each one it may be is followed: both reads (`&&`: only the one it may render). A branch it cannot see into is
    // TACTIQL1055, at the tag where it is rendered, and at each branch where it is handed to a component that renders it.
    expect(compile('wrappedAliases.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '74:11 TACTIQL1055[render-each-by-name]', '80:11 TACTIQL1055[render-each-by-name]',
      '85:29 TACTIQL1055[pass-function-written]', '85:38 TACTIQL1055[pass-function-written]',
    ]);
    const docs = reportedDocuments('wrappedAliases.tsx');
    for (const name of ['Conditional', 'Swapped', 'Or', 'Nullish', 'Generic']) {
      expect(flat(docs[`wrappedAliases_${name}Query`]!), name).toMatch(/\bdone\b.*\btext\b/);
    }
    expect(flat(docs.wrappedAliases_ThreeWayQuery!)).toMatch(/\bdone\b.*\btags\b.*\btext\b/);
    expect(docs.wrappedAliases_AndQuery).toMatch(/\btext\b/);
    expect(flat(docs.wrappedAliases_HandedQuery!)).toMatch(/fragment wrappedAliases_Show_todo on Todo \{[^}]*\bdone\b[^}]*\btext\b/);
  });

  it('reports schema data a context types any at its provider, including a member or callback result', () => {
    const errors = [...compile('contextAny.tsx').diagnostics].sort((a, b) => a.line - b.line);
    expect(errors.map((d) => [d.line, d.code, d.recipe])).toEqual([
      ...[21, 27, 33, 38, 43, 58, 78, 82].map((line) => [line, 'TACTIQL1160', 'type-context-value']),
      [99, 'TACTIQL1055', 'render-each-by-name'],
    ]);
    expect(errors[0]!.message).toContain('Row');
    expect(errors[1]!.message).toContain('second');
    // A scalar in an untyped place loses no read. Other members still supply the reader's fields.
    const docs = reportedDocuments('contextAny.tsx');
    expect(docs.contextAny_WithScalarQuery).toMatch(/\btext\b/);
    expect(docs.contextAny_WithScalarQuery).toMatch(/\bdone\b/);
    expect(docs.contextAny_WithPairQuery).toMatch(/\bauthor\b[^}]*\bname\b/);
    expect(docs.contextAny_PlainQuery).toMatch(/\btext\b/);
  });

  it('reports schema data copied by Object.assign into an object typed any, where it is copied', () => {
    expect(compile('anyInsideAssigned.ts').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual(['6:30 TACTIQL1160[remove-any]']);
  });

  it.each(['Plain', 'Annotated', 'Destructured', 'Parameter', 'Satisfied', 'MutableList', 'ShelfMethod'])(
    'follows schema data where its type keeps it, as the fixes of TACTIQL1160 leave it: %s', async (name) => {
      expect(compile('anyInside.ts').diagnostics).toEqual([]);
      expect(documents('anyInside.ts')[`anyInside_${name}Query`]).toMatch(/\btext\b/);
      expect((await run('anyInside.ts', name)).value).toEqual(['todo 1', 'todo 2']);
    });

  it('follows schema data into useState without a type argument, as the fix of TACTIQL1160 leaves it', () => {
    expect(compile('anyInsideState.ts').diagnostics).toEqual([]);
    expect(documents('anyInsideState.ts').anyInsideState_StateOfQuery).toMatch(/\btext\b/);
  });

  /** The fields a document selects of the list or object at its root field, without __typename and id. */
  const rootFields = (document: string, field: 'todos' | 'todo') =>
    (new RegExp(`\\b${field}\\([^)]*\\) \\{([^}]*)\\}`).exec(document.replace(/\s+/g, ' '))?.[1] ?? '').trim().split(' ')
      .filter((name) => name && name !== '__typename' && name !== 'id');

  it.each<[string, string[], unknown]>([
    ['Pluck', ['done'], [false, true]],
    ['MapLoop', ['done'], [false, true]],
    ['RecordLoop', ['done'], { false: 1, true: 1 }],
    ['DiscardedPluck', ['done'], 2],
    ['SiteDone', ['done'], [false, true]],
    ['SiteText', ['text'], ['todo 1', 'todo 2']],
    ['UnusedKey', ['done'], [false, true]],
    ['Scalar', ['done'], false],
    ['ArrowPluck', ['done'], [false, true]],
    ['MethodPluck', ['done'], [false, true]],
    ['DefaultKey', ['done'], [false, true]],
    ['SortedCopy', ['done'], 2],
    ['Picks', ['done'], [false, false, true, false, 1]],
    ['FilteredCopy', ['done'], [false, true, false, true]],
    ['EntriesLoop', ['done'], ['0:false', '1:true']],
    ['NestedPluck', ['done'], [false, true]],
    ['NamedComparator', ['done'], 2],
  ])("follows what the app's own generic helper reads of each element, for the key its call gives: %s", async (name, fields, value) => {
    expect(rootFields(documents('genericHelpers.ts')[`genericHelpers_${name}Query`]!, 'todos')).toEqual(fields);
    expect((await run('genericHelpers.ts', name)).value).toEqual(value);
  });

  it.each<[string, string[], unknown]>([
    ['ImportedPluck', ['done'], [false, true]],
    ['ImportedTwice', ['text'], ['todo 1', 'todo 2']],
  ])("follows a generic helper of another module (genericHelpersShared.ts) for the key its call gives: %s", async (name, fields, value) => {
    expect(rootFields(documents('genericImported.ts')[`genericImported_${name}Query`]!, 'todos')).toEqual(fields);
    expect((await run('genericImported.ts', name)).value).toEqual(value);
  });

  it.each<[string, string[], unknown]>([
    ['GroupByCallback', ['done', 'text'], ['todo 1', 'todo 2']],
    ['KeyBy', ['text'], ['todo 1', 'todo 2']],
    ['CallbackKey', ['text'], 'todo 1'],
    ['ReduceGroup', ['text'], ['todo 1', 'todo 2']],
    ['CountBy', ['done'], 1],
    ['MaxBy', ['done', 'text'], 'todo 2'],
    ['FirstOf', ['text'], 'todo 1'],
    ['ZipBy', ['text'], ['todo 1', 'todo 2']],
    ['Without', ['text'], 'todo 1'],
    ['Chunks', ['text'], ['todo 1', 'todo 2']],
    ['Forked', ['done', 'text'], [['todo 2'], 1]],
  ])("selects what is read of the result of the app's own generic helper on the elements it holds: %s", async (name, fields, value) => {
    expect(rootFields(documents('genericResults.ts')[`genericResults_${name}Query`]!, 'todos')).toEqual(fields);
    expect((await run('genericResults.ts', name)).value).toEqual(value);
  });

  it.each([
    ['ViaLocal', /author \{[^{}]*name/], ['Destructured', /author \{[^{}]*name/], ['TwoLevels', /todos \{[^{}]*text/], ['HandedOn', /author \{[^{}]*name/],
    ['ListLocal', /todos \{[^{}]*text[^]*\btags\b/], ['CallbackLocal', /author \{[^{}]*name/], ['CallbackDestructured', /author \{[^{}]*name/],
    ['CallbackTwoLevels', /todos \{[^{}]*text/], ['CallbackHandedOn', /author \{[^{}]*name/], ['CallbackListLocal', /todos \{[^{}]*text[^]*\btags\b/],
  ])("selects an object field a generic helper reads by its name through a local, as the analysis before generic helpers did, with no diagnostic: %s", (name, read) => {
    expect(failures(compile('genericLocals.ts').diagnostics)).toEqual([]);
    expect(documents('genericLocals.ts')[`genericLocals_${name}Query`]).toMatch(read);
  });

  it.each([
    ['Destructure', ['text']], ['HasOwn', ['text']], ['In', ['done']], ['Recurse', ['done', 'text']], ['ViaMethod', ['text']],
  ])("selects what a generic helper reads by the call's key through a computed binding, a presence test, a call of itself or a method of a const object: %s", (name, fields) => {
    expect(rootFields(documents('genericShapes.ts')[`genericShapes_${name}Query`]!, 'todos')).toEqual(fields);
  });

  it('says where a generic helper hands the data whole to code that reads or lists every field, or to a helper that calls it back', () => {
    const diagnostics = failures(compile('genericShapesErrors.ts').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '9 TACTIQL1351 read-fields-by-name', '15 TACTIQL1351 read-fields-by-name', '21 TACTIQL1351 read-fields-by-name',
      '27 TACTIQL1351 name-the-fields', '37 TACTIQL1351 read-fields-by-name', '48 TACTIQL1007 type-with-fields',
    ]);
    expect(diagnostics.map((diagnostic) => diagnostic.message.match(/hands whole to ([^ ]+)/)?.[1])).toEqual([
      'Object.keys()', 'Object.values()', 'Object.entries()', 'JSON.stringify()', 'for...in', undefined,
    ]);
    expect(diagnostics[5]!.message).toContain('"ping" hands it to a function that calls this one back');
  });

  it.each([
    ['SetSpreadQuery', ['text']], ['IdentityQuery', ['text']], ['MapGetQuery', ['text']], ['DefaultListQuery', ['text']],
    ['ConcatQuery', ['text']], ['ConcatQuery3', ['text']], ['EitherCalleeQuery', ['done', 'text']],
  ])("selects what a generic helper reads of the data after it moves it to a Set, a Map, an identity, a defaulted list, the second list of a concat or the other arm of a conditional callee: %s", (name, fields) => {
    expect(failures(compile('genericRoles.ts').diagnostics)).toEqual([]);
    expect(rootFields(documents('genericRoles.ts')[`genericRoles_${name}`]!, 'todos')).toEqual(fields);
  });

  it.each([
    ['ExplicitUndefinedQuery', ['text']], ['MaybeUndefinedQuery', ['done', 'text']], ['OtherParameterQuery', ['text']], ['DelegatedQuery', ['text']],
    ['OverloadQuery', ['done']], ['OverloadQuery2', ['done', 'text']],
  ])("selects what a generic helper reads by a key its default gives: passed undefined, maybe undefined, another parameter, left out by a helper that calls it, an optional key an overload leaves out: %s", (name, fields) => {
    expect(rootFields(documents('genericDefaults.ts')[`genericDefaults_${name}`]!, 'todos')).toEqual(fields);
  });

  it("selects the row a generic helper's callback takes by its index in a rest parameter, and says a key given as every field of the row as TACTIQL1013 with the union", () => {
    const all = documents('genericKeys.ts');
    expect(rootFields(all.genericKeys_RestArgumentsQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericKeys_RestPatternQuery!, 'todos')).toEqual(['text']);
    const diagnostics = failures(compile('genericKeysErrors.ts').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual(['9 TACTIQL1013 type-key']);
    expect(diagnostics[0]!.message).toMatch(/the key it is given can be any of "__typename", "author", .*"text".*, and "author" is not a field it can read by key/);
  });

  it('selects what a curried prop handed to map, a generic callback, keys given as rest arguments or a list, and rows given as rest arguments read; says a memoizing wrapper at the call', () => {
    const result = compile('genericKnown.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual(['49 TACTIQL1007 type-with-fields']);
    expect(failures(result.diagnostics)[0]!.message).toContain('"memoPick" takes "startQuery().todos({ limit: 2 })" in its rest parameter "args"');
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.genericKnown_PropQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericKnown_WrittenGenericQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericKnown_RestKeysQuery!, 'todos')).toEqual(['done', 'text']);
    expect(rootFields(all.genericKnown_PickManyQuery!, 'todo')).toEqual(['done', 'text']);
    expect(rootFields(all.genericKnown_RestItemsQuery!, 'todo')).toEqual(['text']);
    expect(rootFields(all.genericKnown_RestSpreadQuery!, 'todos')).toEqual(['text']);
  });

  it('says where a generic helper hands the data in an object it makes to a function of the app no type parameter follows it into', () => {
    const diagnostics = failures(compile('genericHandedErrors.ts').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual(['13 TACTIQL1007 type-with-fields']);
    expect(diagnostics[0]!.message).toContain('"wrap" is handed to a function the compiler does not follow');
  });

  it('says TACTIQL1352 where a generic helper hands the data, alone or in an object, to a function typed to take any value, as plain code says it', () => {
    const diagnostics = failures(compile('genericOpaqueErrors.ts').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '11 TACTIQL1352 hand-the-fields', '17 TACTIQL1352 hand-the-fields', '21 TACTIQL1352 hand-the-fields',
    ]);
    expect(diagnostics[0]!.message).toContain('"wrapInBox" hands to "opaque" as "row" of its argument, typed unknown');
    expect(diagnostics[1]!.message).toContain('"wrapRow" hands to "opaque" as its argument 1, typed unknown');
  });

  it('selects what a function returned by another reads by the key the outer call was given: handed to map, or called with the row', () => {
    const all = documents('genericCurried.ts');
    expect(rootFields(all.genericCurried_ByKeyQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericCurried_CalledWithRowQuery!, 'todo')).toEqual(['done']);
  });

  it("selects what a typed or generic function reads that a generic wrapper hands its rest arguments to whole, says one that keeps them, and selects what a memoized typed function handed to map reads", () => {
    const result = compile('genericForwarded.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual(['43 TACTIQL1007 keep-in-caller']);
    expect(failures(result.diagnostics)[0]!.message).toContain('in "kept", which is declared outside the function');
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.genericForwarded_DebouncedQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericForwarded_DebouncedGenericQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericForwarded_MemoOverMapQuery!, 'todos')).toEqual(['text']);
  });

  it("selects on rows handed to a package at a constrained type parameter what the constraint names, as the constraint itself typed there selects, a recursive one to the same depth", () => {
    // Was: `doneOnly<T extends { done: boolean }>(rows): T[]` selected nothing and said nothing, and the tree whose
    // constraint holds `T` again stopped there (`todos { id }`) without TACTIQL1017.
    const result = compile('libraryConstrained.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`).sort()).toEqual(['13 TACTIQL1017', '16 TACTIQL1017']);
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.libraryConstrained_DoneOnlyQuery!, 'todos')).toEqual(['done']);
    expect(rootFields(all.libraryConstrained_NamedAndIndexedQuery!, 'todos')).toEqual(['done']);
    // (Named in an intersection or a union: was nothing, without a word.)
    expect(rootFields(all.libraryConstrained_IntersectedQuery!, 'todos')).toEqual(['done', 'text']);
    expect(rootFields(all.libraryConstrained_EitherOfQuery!, 'todos')).toEqual(['done', 'text']);
    // (Beside a member no row can be, `{ done: boolean } | undefined`, a function: was nothing, without a word.)
    expect(rootFields(all.libraryConstrained_MaybeDoneQuery!, 'todos')).toEqual(['done']);
    expect(rootFields(all.libraryConstrained_TextOrCallQuery!, 'todos')).toEqual(['text']);
    expect(all.libraryConstrained_TreeGenericQuery!.replaceAll('TreeGeneric', 'TreeConcrete')).toEqual(all.libraryConstrained_TreeConcreteQuery);
  });

  it("selects on every query whose rows are put into a package's object through its methods, and says a read off one that is returned", () => {
    // Was: `box.add(other)` after `createBox(rows)` selected on `rows` alone, and nothing on `other`'s query, without a word;
    // so did rows put in through a getter, a group of it, the list it gives back, or a package's function (68 to 83).
    const result = compile('libraryFills.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`).sort()).toEqual(
      ['104 TACTIQL1001', '35 TACTIQL1007', '36 TACTIQL1001', '68 TACTIQL1001', '72 TACTIQL1007', '73 TACTIQL1001', '78 TACTIQL1007', '79 TACTIQL1001', '82 TACTIQL1352', '83 TACTIQL1001']);
    const message = (line: number) => failures(result.diagnostics).find((diagnostic) => diagnostic.line === line)!.message;
    expect(message(36)).toContain('"box" is returned at line 30');
    // (Its recipe was "Receive the data as a parameter", the fallback: the advice is to return what is read of it.)
    expect(failures(result.diagnostics).find((diagnostic) => diagnostic.line === 36)!.recipe).toBe('return-what-is-read');
    expect([message(68), message(73), message(79), message(83)]).toEqual([
      expect.stringContaining('"box" is given data at line 67 ("box.from(() => other)")'), expect.stringContaining('at line 72 ("box.group()")'),
      expect.stringContaining('at line 77 ("box.all()")'), expect.stringContaining('at line 83 ("boxes.addAll(')]);
    // (Was the fallback, "Receive the data as a parameter": the advice is to put the data in where it is read.)
    expect([68, 73, 79, 83].map((line) => failures(result.diagnostics).find((diagnostic) => diagnostic.line === line)!.recipe)).toEqual(Array(4).fill('fill-where-read'));
    // Lost where the function that makes it returns it (104): was the place's recipe and help, "Pass the data in as a
    // parameter"; now its reason's recipe, as where it is lost here, with that recipe's help alone.
    const elsewhere = failures(result.diagnostics).find((diagnostic) => diagnostic.line === 104)!;
    expect(elsewhere.message).toContain('is where the compiler loses it');
    expect(elsewhere.recipe).toBe('fill-where-read');
    expect(elsewhere.help).not.toContain('Pass the data in as a parameter');
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    for (const name of ['AddedLaterQuery', 'AddedLaterQuery2', 'ResetLaterQuery', 'onReloadQuery', 'HandedOnQuery', 'HandedOnQuery2', 'ResetInHelperQuery', 'ResetInHelperQuery2']) {
      expect(rootFields(all[`libraryFills_${name}`]!, 'todos'), name).toEqual(['done']);
    }
    for (const name of ['AddedInLoopQuery', 'AddedInLoopQuery2', 'VisitedQuery', 'VisitedQuery2']) {
      expect(rootFields(all[`libraryFills_${name}`]!, 'todos'), name).toEqual(['text']);
    }
    // (Put in at the method's own type parameter, `addNamed<U extends T & { text: string }>(item: U)`: was text alone, without a word.)
    expect(rootFields(all.libraryFills_AddedAsNamedQuery!, 'todos')).toEqual(['done']);
    expect(rootFields(all.libraryFills_AddedAsNamedQuery2!, 'todos')).toEqual(['done', 'text']);
  });

  it("selects on rows put into a package's object it follows the keys the call that made it names", () => {
    // Was: `index.add(todo)` after `new Keyed(rows, { keys: ['text'] })` selected on the row what is read off the results
    // alone, not `text`, which the package reads of every row it holds; so did `setCollection(todos)`.
    // One made of no rows beside options (`new Keyed<Todo>([], { keys })`) was not followed: TACTIQL1001 at its reads.
    const result = compile('libraryFillKeys.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual(['29 TACTIQL1007']);
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.libraryFillKeys_AddedQuery!, 'todos')).toEqual(['done', 'text']);
    expect(rootFields(all.libraryFillKeys_AddedQuery2!, 'todos')).toEqual(['done', 'text']);
    for (const name of ['ReplacedQuery', 'ReplacedQuery2', 'MadeEmptyQuery', 'AliasedQuery', 'AliasedQuery2']) {
      expect(rootFields(all[`libraryFillKeys_${name}`]!, 'todos'), name).toEqual(['text']);
    }
    for (const name of ['FieldsOfFilledQuery', 'FieldsOfFilledQuery2']) expect(rootFields(all[`libraryFillKeys_${name}`]!, 'todos'), name).toEqual(['done', 'text']);
  });

  it("selects the fields a list of strings names in options typed by the rows' type parameter, and says one it cannot read", () => {
    // Was: `new ListIndex(rows, { fields: ['text'] })` (minisearch's `fields: string[]` of `Options<T>`) selected nothing
    // and said nothing, where `{ field: 'text' }` at a member typed `string` selects text.
    const result = compile('libraryKeyLists.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`).sort()).toEqual(
      ['24:84', '28:84', '32:67', '37:76', '41:75', '46:65'].map((at) => `${at} TACTIQL1352 plain-rows-that-name-the-fields`).sort());
    expect(failures(result.diagnostics)[0]!.message).toContain('by the names in "fields", typed string[], which nothing ties to Todo');
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    for (const read of [/author \{[^}]*\bname\b/, /\bdone\b/, /\btext\b/]) expect(all.libraryKeyLists_ListedQuery!).toMatch(read);
    expect(rootFields(all.libraryKeyLists_OptionsAsConstQuery!, 'todos')).toEqual(['done', 'text']);
    expect(rootFields(all.libraryKeyLists_NotKeysQuery!, 'todos')).toEqual(['text']);
  });

  it('says a string at a key of the rows that names no field and is near one, naming that field, with a suggested fix', () => {
    // Was: `sortBy(todos, 'txet')` selected nothing and said nothing (a first name that is no field was taken for no key),
    // `map(todos, 'author.nmae')` was TACTIQL1013 with no name, and <Bar dataKey="txet"> kept the chart's TACTIQL1352.
    const result = compile('nearestField.tsx');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual(
      ['9:55', '13:68', '17:56', '21:55', '25:52', '29:70', '32:70', '36:57', '43:20', '50:52'].map((at) => `${at} TACTIQL1019 nearest-field`));
    const said = (line: number) => result.diagnostics.find((diagnostic) => diagnostic.line === line)!;
    expect(said(9).message).toContain('"txet" names no field of Todo, so nothing is fetched for it and it reads undefined at run time. ' +
      'It is most likely a misspelling of "text" of Todo: write \'text\'.');
    expect(said(36).message).toContain('It is as near to "done" of Todo as to "todos" of User: write the one meant (\'done\' or \'todos\').');
    // The fix writes the field in place of the name, the rest of the path kept, and is a suggestion: a tie has none.
    const source = readFileSync(file('nearestField.tsx'), 'utf8');
    const fixed = (line: number) => {
      const { fix } = said(line);
      expect(fix?.suggested).toBe(true);
      const [edit] = fix!.edits;
      return source.slice(source.lastIndexOf('\n', edit!.start) + 1, edit!.start) + edit!.text + source.slice(edit!.end, source.indexOf('\n', edit!.end));
    };
    expect(fixed(9)).toContain("sortBy(startQuery().todos({ limit: 1 }), 'text')");
    expect(fixed(17)).toContain("orderBy(startQuery().todos({ limit: 3 }), 'text')");
    expect(fixed(25)).toContain("map(startQuery().todos({ limit: 5 }), 'author.name')");
    expect(fixed(32)).toContain("'endCursor')");
    expect(fixed(43)).toContain('<Bar dataKey="text" />');
    expect(fixed(50)).toContain("map(startQuery().todos({ limit: 7 }), 'text')");
    expect(said(36).fix).toBeUndefined();
    // The chart's other key is selected: the misspelt one reads nothing that is fetched.
    expect(rootFields(result.operations.find((operation) => operation.name === 'nearestField_ChartKeyQuery')!.document, 'todos')).toEqual(['done']);
    // Not said: the value of a `[key, value]` pair, a list of iteratees, a name of the rows' own type or as near to one,
    // also a chart's key. Strings too far for their length are TACTIQL1013 (no field, see below); a string in a list of
    // plain strings keeps its TACTIQL1352.
    expect(errors('nearestFieldQuiet.tsx')).toEqual(['45:28 TACTIQL1013', '45:56 TACTIQL1013', '45:86 TACTIQL1013', '45:118 TACTIQL1013', '49:84 TACTIQL1352']);
  });

  it('says a string at a key of the rows that names no field and is near none as TACTIQL1013, as a later name of a path', () => {
    // Was on the merge of AP-b's rule: `map(todos, 'zzzz')` was a call given the data whole (TACTIQL1352, nothing in the
    // call names a field); `sortBy(todos, 'zzzz')` said nothing; <Bar dataKey="zzzz"> kept the chart's TACTIQL1352.
    const result = compile('noFieldKey.tsx');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual(
      ['10:52', '14:55', '21:20'].map((at) => `${at} TACTIQL1013 type-key`));
    expect(failures(result.diagnostics)[0]!.message).toBe(
      '"map" reads "zzzz" of "startQuery().todos({ limit: 1 })" by key, and "zzzz" is no field of Todo: it reads undefined at run time. Name a field of Todo there (for example \'text\').');
    const operations = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    // The chart's other keys are selected, and the rows' own names say nothing.
    expect(rootFields(operations.noFieldKey_ChartKeyQuery!, 'todos')).toEqual(['done']);
    expect(rootFields(operations.noFieldKey_RowsOwnKeyQuery!, 'todos')).toEqual(['text']);
  });

  it("says options a call hands a package that the compiler cannot see, where a member typed plain string names the field it reads, and selects one typed as field names", () => {
    // Was: a parameter, a prop or another module's value at `options: PickOptions<T>` selected nothing and said nothing,
    // where `{ field: 'text' }` written in the call selects text; `{ field: 'text' | 'done' }` selected nothing either.
    const result = compile('libraryKeysUnseen.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`).sort()).toEqual(
      ['8:51', '11:51', '14:51', '22:52'].map((at) => `${at} TACTIQL1352 plain-rows-that-name-the-fields`).sort());
    expect(failures(result.diagnostics)[0]!.message).toContain('by the name in "field", typed string, which nothing ties to Todo, and "options" is not known until the program runs');
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.libraryKeysUnseen_NarrowedQuery!, 'todos')).toEqual(['done', 'text']);
  });

  it('says a string known only when the program runs at a member typed plain string beside the rows, naming where a label goes, and selects a union of field names', () => {
    // Was: `headerName: t('title')` beside `field: 'text'`, `{ field: name }` and `{ label: t('done') }` in a call said
    // nothing, and `{ field: key }` with key typed 'text' | 'done' selected neither (the element was said given rows whole).
    const result = compile('libraryKeysLabels.tsx');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '9:100 TACTIQL1352 label-where-rendered', '12:100 TACTIQL1352 label-where-rendered',
      '15:62 TACTIQL1352 plain-rows-that-name-the-fields', '18:77 TACTIQL1352 plain-rows-that-name-the-fields']);
    expect(failures(result.diagnostics)[0]!.message).toContain('If "headerName" holds a label, give it at "header" or "renderHeader" instead');
    expect(failures(result.diagnostics)[2]!.message).not.toContain('holds a label');
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    for (const name of ['Translated', 'FromProp', 'Rendered', 'Written']) expect(rootFields(all[`libraryKeysLabels_${name}Query`]!, 'todos'), name).toEqual(['text']);
    expect(rootFields(all.libraryKeysLabels_CallLabelQuery!, 'todos')).toEqual(['done']);
    expect(rootFields(all.libraryKeysLabels_UnionQuery!, 'todos')).toEqual(['done', 'text']);
  });

  it("reads a package's class imported by name as the package's, as it does one reached through its module (`new Fuse(rows)`), also under another name in a const or taken out of a module loaded when it runs", () => {
    // Was: `new Finder(rows)` with Finder imported by name was TACTIQL1001, "finder may be the value here": the import was
    // taken for the class, and the import is in sight. So was a class imported under another name. So, TACTIQL1001 and
    // TACTIQL1007, were one under another name in a const (LocalName) and one taken out of `await import(...)` (Loaded):
    // the const was taken for the class. One of several or annotated as another (EitherClass, AnnotatedClass) is still said.
    const result = compile('libraryConstructed.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual(['43 TACTIQL1001', '48 TACTIQL1001']);
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    for (const name of ['SearchedQuery', 'AddedThenSearchedQuery', 'AddedThenSearchedQuery2', 'LoadedQuery', 'LoadedQuery2']) {
      expect(rootFields(all[`libraryConstructed_${name}`]!, 'todos'), name).toEqual(['text']);
    }
    for (const name of ['RenamedQuery', 'LocalNameQuery', 'LocalNameQuery2']) expect(rootFields(all[`libraryConstructed_${name}`]!, 'todos'), name).toEqual(['done']);
  });

  it("says a read off a package's object reached another way than a method called on what holds it, and follows one in a let, made with await or Reflect.construct, filled by an optional method or through another made of the same list", () => {
    // Was: each said here selected on the rows the object was made of alone, and nothing on the row put in, without a
    // word; so did the five followed now (Reassignable to Reflected), which select on both. InRef, the object kept in a
    // ref React keeps for the component and filled through `ref.current`, is followed as a const (libraryFillsHooks.tsx).
    const result = compile('libraryFillsEscapes.tsx');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`).sort()).toEqual(
      [...['14', '19', '25', '30', '36', '47', '53', '59'].map((line) => `${line} TACTIQL1001`),
        // (A row pushed into the object's own list, there and where it hands the list to a function: also said at the push.)
        '29 TACTIQL1007', '46 TACTIQL1007', '52 TACTIQL1007', '58 TACTIQL1007'].sort());
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    for (const name of ['Reassignable', 'Awaited', 'Optional', 'SharedList', 'Reflected', 'InRef']) {
      for (const query of ['Query', 'Query2']) expect(rootFields(all[`libraryFillsEscapes_${name}${query}`]!, 'todos'), name + query).toEqual(['done']);
    }
  });

  it("names the argument a package's method puts a row into, not the object the method is called on", () => {
    // Was: "Cannot see what reads the Todo data put into "adapter"", the adapter, which keeps nothing; the row goes into
    // the state it is handed (Redux Toolkit's `adapter.addOne(state, action.payload)` in a reducer).
    const result = compile('libraryAdapter.ts');
    const said = failures(result.diagnostics);
    expect(said.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual(['8:25 TACTIQL1007 keep-the-id']);
    expect(said[0]!.message).toContain('the Todo data "adapter.addOne" puts into "state" here: "state" is not an object this function makes');
  });

  it("follows a package's object React keeps for the component (useMemo, useRef, useState) or a let set once, and a list of a hook's dependencies is no hand-off", () => {
    // Was: a row put in through `useMemo`'s object or a `let` set once was TACTIQL1007; through `useRef`'s `current` or
    // `useState`'s state, and with no fill at all (`useState(index)`), TACTIQL1001 at the hook; `[box, row]` of `useEffect`
    // was a hand-off (TACTIQL1001); none selected what is read of the rows put in.
    // A ref used only as `ref.current` and assigned whole is followed to what it is given (`heldRef`): read in `KeptOnly`
    // (was TACTIQL1001 at 37:80), assigned another object in `RefSet` and never read (was TACTIQL1007 at 63:17).
    const result = compile('libraryFillsHooks.tsx');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`).sort()).toEqual(
      ['69:22 TACTIQL1001', '71:46 TACTIQL1001', '77:10 TACTIQL1001', '81:27 TACTIQL1001'].sort());
    // Returned after a test (`ok && ref.current`, `ok || kept`): was "handed on ... Fill it where it is read", the advice for
    // one handed to a call; said as returned.
    for (const [line, at] of [[77, 77], [81, 82]] as const) {
      const said = failures(result.diagnostics).find((diagnostic) => diagnostic.line === line)!;
      expect(said.message, String(line)).toContain(`"index" is returned at line ${at}, and where it goes its methods may put other data into it`);
      expect(said.recipe, String(line)).toBe('return-what-is-read');
    }
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    const fields = (name: string) => rootFields(all[`libraryFillsHooks_${name}`]!, 'todos');
    for (const name of ['Memoized', 'InEffect', 'AssignedOnce']) {
      for (const query of ['Query', 'Query2']) expect(fields(name + query), name + query).toEqual(['done']);
    }
    for (const name of ['MemoizedKeys', 'InRef', 'InState']) {
      for (const query of ['Query', 'Query2']) expect(fields(name + query), name + query).toEqual(['done', 'text']);
    }
    // Kept with nothing put in, or replaced: as before objects were followed through their fills.
    // (`KeptOnly` reads `done` through the ref, now followed.)
    expect(fields('KeptOnlyQuery')).toEqual(['done', 'text']);
    for (const name of ['StateSetQuery', 'StateSetQuery2', 'RefSetQuery']) expect(fields(name), name).toEqual(['done', 'text']);
  });

  it("says rows put into a package's object the compiler does not follow to where it is read where they are put in, as a property set is", () => {
    // Was: the row put in selected nothing and said nothing, where the object was a parameter, a property, what a function
    // of the project returns, or one of two picked by a condition.
    const result = compile('libraryFillsUnfollowed.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual(
      ['8:11', '15:17', '23:11', '28:11'].map((at) => `${at} TACTIQL1007 keep-the-id`));
    expect(failures(result.diagnostics)[1]!.message).toContain('Cannot see what reads the Todo data put into "props.box" here');
  });

  it('says where a generic helper spreads the list it is given into a list declared outside it, and follows one it makes and returns', () => {
    // Was: `kept.push(...xs)` selected nothing and said nothing, where `kept.push(x)` for each item was TACTIQL1007.
    const result = compile('genericSpreadInto.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual(['9 TACTIQL1007 keep-in-caller']);
    expect(failures(result.diagnostics)[0]!.message).toContain('"keepAll" stores the data it is given in "kept"');
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.genericSpreadInto_CopiedHereQuery!, 'todos')).toEqual(['done']);
  });

  it("selects what the typed function a memoizing wrapper is given reads where its callback only keys the wrapper's own map with the item, and says any other use", () => {
    const result = compile('genericMemo.ts');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '41 TACTIQL1007 type-with-fields', '52 TACTIQL1007 type-with-fields', '65 TACTIQL1007 type-with-fields', '72 TACTIQL1007 type-with-fields',
    ]);
    expect(failures(result.diagnostics)[3]!.message).toContain('to "memo(textOf)", whose parameter "arg" is typed by a type parameter');
    const all = Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    expect(rootFields(all.genericMemo_MemoTextQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericMemo_WeakMemoDoneQuery!, 'todos')).toEqual(['done']);
  });

  it('follows the data through a chain of generic helpers six deep and says it past the depth followed, the same whichever call comes first', () => {
    const deep = compile('genericDepth.ts');
    const shallow = compile('genericDepthShallow.ts');
    expect(failures(deep.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual([
      '64 TACTIQL1007 type-with-fields', '148 TACTIQL1351 read-fields-by-name',
    ]);
    expect(failures(shallow.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`)).toEqual(['7 TACTIQL1007 type-with-fields']);
    for (const diagnostic of [failures(deep.diagnostics)[0]!, failures(shallow.diagnostics)[0]!]) {
      expect(diagnostic.message).toContain('"deep0" hands the data on through more functions than the compiler follows');
      // The function past the depth: the same whichever call came first and whatever summaries were kept.
      expect(diagnostic.message).toContain('("export function deep17<T, K extends keyof T>(xs: readonly...", ');
    }
    const byName = (result: typeof deep) => Object.fromEntries(result.operations.map((operation) => [operation.name, operation.document]));
    const deepDocs = byName(deep);
    const shallowDocs = byName(shallow);
    expect(rootFields(deepDocs.genericDepth_DeepFirstQuery!, 'todos')).toEqual([]);
    expect(rootFields(deepDocs.genericDepth_DeepFirstQuery2!, 'todos')).toEqual(['text']);
    expect(rootFields(shallowDocs.genericDepthShallow_ShallowFirstQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(shallowDocs.genericDepthShallow_ShallowFirstQuery2!, 'todos')).toEqual([]);
    // (Many uses of the data after the read by the call's key: still selected, and the uses that list every field said.)
    expect(rootFields(deepDocs.genericDepth_ManyUsesQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(deepDocs.genericDepth_ManyWholeUsesQuery!, 'todos')).toEqual(['text']);
  });

  it('says where a generic helper stores the data through a literal or this, returns it from a getter, is given it in a spread, or returns it beside a captured value', () => {
    const diagnostics = failures(compile('genericRolesErrors.ts').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code} ${diagnostic.recipe}`).sort((a, b) => parseInt(a) - parseInt(b))).toEqual([
      '8 TACTIQL1007 keep-in-caller', '16 TACTIQL1007 keep-in-caller', '25 TACTIQL1007 keep-in-caller', '37 TACTIQL1007 type-with-fields',
      '43 TACTIQL1007 type-with-fields', '51 TACTIQL1001 pass-as-parameter',
    ]);
  });

  it("selects what is read of a generic helper's result on every source it can come from: the argument and the callback that supplies another", async () => {
    const all = documents('genericResults.ts');
    expect(rootFields(all.genericResults_ChooseQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericResults_ChooseQuery2!, 'todo')).toEqual(['text']);
    expect((await run('genericResults.ts', 'Choose')).value).toBe('todo 1');
    // (The supplier declared in the module, not written in place: its own query selects what is read of the result.)
    expect(rootFields(all.genericResults_ChooseNamedQuery!, 'todos')).toEqual(['text']);
    expect(rootFields(all.genericResults_secondTodoQuery!, 'todo')).toEqual(['text']);
    expect((await run('genericResults.ts', 'ChooseNamed')).value).toBe('todo 1');
  });

  it("reports where a generic helper lets a row or a key go where the call cannot follow it: a store, an untracked array, a widened key, an opaque source", () => {
    const diagnostics = failures(compile('genericHelpersErrors.ts').diagnostics);
    expect(diagnostics.map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`).sort((a, b) => parseInt(a) - parseInt(b))).toEqual([
      // swap's store in module state, at the store; remember's caller array, at the call; widened's key; restore's cache,
      // at the call whose result may be it; a container filled with what the helper is given and with a row it stored; a
      // function the caller passes, not typed with T; an array the caller passes, filled by a helper the helper calls; a
      // key copied into a list and read back.
      '11 TACTIQL1007', '29 TACTIQL1007', '42 TACTIQL1013', '52 TACTIQL1001', '68 TACTIQL1001',
      '76 TACTIQL1007', '88 TACTIQL1007', '96 TACTIQL1013',
    ]);
    const at = (line: number) => diagnostics.find((diagnostic) => diagnostic.line === line)!;
    expect(at(11).message).toContain('"previous"');
    expect(at(29).message).toContain('"seen"');
    expect(at(52).message).toContain("cache.get('last')");
    expect(at(76).message).toContain('"visit"');
    expect(at(88).message).toContain('"seen"');
    expect([at(11), at(29), at(76), at(96)].map((diagnostic) => diagnostic.recipe)).toEqual(['keep-in-caller', 'keep-in-caller', 'callback-of-type-parameter', 'index-with-parameter']);
  });

  it.each([
    ['GroupAnnotated', ['todo 2']],['GroupAnnotatedUntyped', ['todo 2']], ['MapGroupAnnotated', ['todo 2']], ['FromAnnotated', ['false', 'true']],
  ])('follows a callback annotated with the schema type into a library call generic in it: %s', async (name, value) => {
    expect(compile('annotatedLibraryCallbacks.ts').diagnostics).toEqual([]);
    expect((await run('annotatedLibraryCallbacks.ts', name)).value).toEqual(value);
  });

  it('selects the field named at a call to a keyed or generic helper alongside other fields', async () => {
    expect(compile('gapKeyedPartly.ts').diagnostics).toEqual([]);
    expect((await run('gapKeyedPartly.ts', 'Partly')).value).toEqual(['todo 1: false', 'todo 2: true']);
    expect(compile('genericCellCalls.ts').diagnostics).toEqual([]);
    expect((await run('genericCellCalls.ts', 'GenericCell')).value).toEqual(['todo 1: false', 'todo 2: true']);
    expect((await run('genericCellCalls.ts', 'UnionCell', 'done')).value).toEqual(['false', 'true']);
    expect((await run('genericCellCalls.ts', 'UnionCell', 'id')).value).toEqual(['1', '2']);
  });

  it.each([
    ['KeyOfUnion', ['done'], ['todo 1: false', 'todo 2: true']],
    ['KeysWritten', [], ['todo 1: false/1', 'todo 2: true/2']],
    ['KeyOnly', [], ['false', 'true']],
  ])('selects the keys code reads data by: %s', async (name, args, value) => {
    expect(compile('keyedPartly.ts').diagnostics).toEqual([]);
    expect((await run('keyedPartly.ts', name, ...args)).value).toEqual(value);
  });

  // (Main's keyed helper reads decide these: TACTIQL1013 for a key no call tells, TACTIQL1007 for a helper reading every key.)
  it.each([
    ['KeyUnknown', 'TACTIQL1013[type-key] Cannot tell which field "cell" reads on "todo". Pass a literal field name or a union of field names, or pass an object with the fields it needs.'],
    ['EveryKey', 'TACTIQL1007[type-with-fields] "every" takes a field key and uses the whole object where the compiler cannot follow its indexed reads. ' +
      'Read the field directly in the helper, or pass an object with the fields it needs.'],
  ])('reports a key the compiler cannot tell, whatever else reads the data: %s', async (name, message) => {
    const { diagnostics } = compile('keyedPartlyErrors.ts');
    const line = readFileSync(file('keyedPartlyErrors.ts'), 'utf8').split('\n').findIndex((text) => text.includes(`function ${name}(`)) + 1;
    expect(diagnostics.filter((d) => d.line > line && d.line <= line + 3).map((d) => `${d.severity} ${d.code}[${d.recipe}] ${d.message}`))
      .toEqual([`error ${message}`]);
    // What it advises: send the fields meant.
    expect((await run('keyedPartlyAdvice.ts', 'KeyUnknownSent', 'done')).value).toEqual(['todo 1: false', 'todo 2: true']);
  });

  it('reports reads by key when the caller cannot supply a scalar selection', () => {
    const { diagnostics } = compile('unresolvedCell.ts');
    expect(failures(diagnostics).map((diagnostic) => [diagnostic.line, diagnostic.code])).toEqual([
      [5, 'TACTIQL1007'], [14, 'TACTIQL1013'], [22, 'TACTIQL1007'], [30, 'TACTIQL1007'], [39, 'TACTIQL1007'],
    ]);
  });

  it('selects the field named by a keyed helper and rejects reading whole schema data through an unbounded record', () => {
    const { diagnostics } = compile('keyedReads.ts');
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe}]`))
      .toEqual(['16:43 TACTIQL1013[read-by-name]']);
  });

  it('reports a function handed inside a list or object written in the call to code out of sight', () => {
    // Was: nothing, and what "show" reads (text) never selected.
    const { diagnostics, operations } = compile('nestedCallbacks.ts');
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe}]`))
      .toEqual(['20:20 TACTIQL1018[call-where-data]', '26:27 TACTIQL1018[call-where-data]']);
    // Nothing handed with it carries the data: a generic "schedule" would still call it with data from anywhere.
    expect(diagnostics[0]!.message).toContain('Nothing passed to "schedule" alongside "show" carries the Todo data');
    // A callee generic in the data calls it with the items passed alongside: what it reads is selected on them.
    expect(operations.find((operation) => operation.name === 'nestedCallbacks_GenericQuery')!.document).toContain('note(locale: "en")');
  });

  it('names an untyped component factory when the props carry data and accepts plain options', () => {
    const result = compile('foreignWidget.tsx');
    const diagnostics = failures(result.diagnostics);
    // Data given directly, nested in options, put into a list or returned by a callback.
    expect(diagnostics.map((d) => [d.line, d.code, d.recipe])).toEqual(
      [7, 17, 32, 33, 34, 55, 56, 57].map((line) => [line, 'TACTIQL1055', 'render-typed-component']));
    expect(result.operations.find((op) => op.name === 'foreignWidget_StepsQuery')!.document).toContain('text');
    expect(result.operations.find((op) => op.name === 'foreignWidget_LabelsQuery')!.document).toContain('text');
    expect(diagnostics[0]!.message).toContain('"makeWidget" is typed any here (the module \'missing-widget-package\' it is imported from does not resolve)');
  });

  it('follows a renderer in an object whose other function returns a member of that same object', async () => {
    // Following the return of options.defaults used to ask where options was passed again, until the stack overflowed.
    const { value, sent } = await run('selfReferencingOptions.ts', 'List');
    expect(value).toEqual(['todo 1']);
    expect(sent[0]!.variables).toEqual({ limit: 1 });
  });

  it('reports a read of a list or object of functions changed through an item, a loop, a callback, a copy or what holds it, naming where', () => {
    // Another module (registryItemPlugin.ts) changes each one, the module that declares one, the
    // module that reads one, and a function its own local list: a read is only followed when
    // every use of the list and of what is taken from it is a read.
    const diagnostics = compile('registryItemWrites.ts').diagnostics;
    const names = exported('registryItemWrites.ts').filter((name) => /^[A-Z]/.test(name));
    expect(names).toHaveLength(27);
    expect(diagnostics.map((diagnostic) => diagnostic.code)).toEqual(names.map(() => 'TACTIQL1055'));
    const message = (name: string) => diagnostics.find((diagnostic) => diagnostic.message.includes(`"${name}"`))?.message;
    expect(message('inLoop')).toContain('"inLoop" is changed at registryItemPlugin.ts:');
    expect(message('inLoop')).toContain('(`column.cell = doneCell`)');
    expect(message('found')).toContain("(`found.find((column) => column.title === 'Text')!.cell");
    expect(message('protoPushed')).toContain('"protoPushed" is changed at registryItemPlugin.ts:');
    expect(message('helperPushed')).toContain('(`list.push(doneColumn)`)');
    // (Returned by a function there, and changed where that function is called: `sameList(returned).push(doneColumn)`.)
    expect(message('returned')).toContain('"returned" is changed at registryItemPlugin.ts:');
    expect(message('returned')).toContain('(`sameList(returned).push(doneColumn)`)');
    expect(message('mine')).toContain('(`column.cell = doneCell`)');
  });

  it('selects what every function a call may return reads, or reports the call', async () => {
    // A function a call returns, called with data; a function whose result is read that may
    // be one of several (a parameter typed by one, a `let`, an object's property, a call's
    // result): an error naming where the function comes from, never what the first of them reads.
    expect(errors('returned.ts')).toEqual([
      '35:10 TACTIQL1001', '39:10 TACTIQL1001', '42:10 TACTIQL1001', '45:10 TACTIQL1001', '53:10 TACTIQL1001',
      '19:35 TACTIQL1007', '19:21 TACTIQL1018',
    ]);
    const messages = compile('returned.ts').diagnostics.map((diagnostic) => diagnostic.message);
    // (A function written in the return, `curried(big)`, is followed: see returnedFns.ts.)
    expect(messages).toContainEqual(expect.stringContaining('"new Holder()" keeps "author", and the compiler does not follow what the instance calls it with later'));
    expect(messages).toContainEqual(expect.stringContaining('"get" may run "first" (or any function of its type)'));
    // A function a call returns that is named in the project (a conditional, a key, several returns, an overload, through a const): followed.
    const followed: [string, unknown[], unknown][] = [
      ['Conditional', ['text'], 'todo 1'], ['ByKey', ['author'], 'user 1'], ['Returns', ['author'], 'user 1'],
      ['Overloaded', [], 'user 1'], ['ThroughConst', ['author'], 'user 1'],
    ];
    expect(compile('returnedFollowed.ts').diagnostics).toEqual([]);
    expect(followed.map(([fn]) => fn).sort()).toEqual(exported('returnedFollowed.ts').sort());
    for (const [fn, args, value] of followed) expect([fn, (await run('returnedFollowed.ts', fn, ...args)).value]).toEqual([fn, value]);
    // A `const` holding either of two: each one's query selects the read.
    expect((await run('returnedGetter.ts', 'ConditionalGetter', true)).value).toBe('todo 1');
    expect((await run('returnedGetter.ts', 'ConditionalGetter', false)).value).toBe('todo 2');
  });

  it('runs each form of the registries and hidden calls with an ambient value, a context, a computed argument, an action, a Map and a feed', async () => {
    // Each form combined with one feature (sweep*.ts): every export compiles and runs, and every guard widens.
    // In sweepHiddenAction.ts only the action runs the hidden function.
    const forms = ['Destructured', 'Index', 'ComputedKey', 'Values', 'Entries', 'MappedOut', 'Filtered', 'Helper', 'Conditional', 'Methods'];
    const single = new Set(['Index', 'Conditional']);
    const expected: Record<string, [unknown, unknown, unknown[]]> = {
      Ambient: [['todo 1', 'avatar-40'], 'avatar-40', []],
      Context: [['todo 1', 'avatar-24'], 'avatar-24', []],
      Computed: [['todo 1', 6], 6, [3]],
      Action: [true, true, []],
      Map: [[['todo 1', 'user 1'], ['todo 2', 'user 2']], ['user 1', 'user 2'], []],
      Feed: [[['todo 01', 'user 1'], ['todo 02', 'user 2'], ['todo 03', 'user 3']], ['user 1', 'user 2', 'user 3'], []],
    };
    for (const [feature, [all, one, args]] of Object.entries(expected)) {
      const name = `sweepRegistries${feature}.ts`;
      expect(compile(name).diagnostics).toEqual([]);
      expect(exported(name).sort()).toEqual([...forms].sort());
      for (const form of forms) {
        const want = form === 'Conditional' && feature === 'Map' ? ['user 1', 'todo 2'] : single.has(form) ? one : all;
        expect([feature, form, (await run(name, form, ...args)).value]).toEqual([feature, form, want]);
      }
    }
    const hidden = ['ForEach', 'Executor', 'Memo', 'Handlers', 'Let', 'Getter'];
    for (const guard of ['Ambient', 'Context', 'Action', 'Map']) {
      const name = `sweepHidden${guard}.ts`;
      // A guard read through a Map is decided after the query starts, which the compiler says; the others widen silently.
      const warned = guard === 'Map' ? hidden.map(() => 'warning TACTIQL1101') : [];
      expect(compile(name).diagnostics.map((d) => `${d.severity} ${d.code}`)).toEqual(warned);
      expect(exported(name).sort()).toEqual([...hidden].sort());
      expect(Object.values(documents(name)).join('\n')).not.toContain('@include');
      for (const form of hidden) {
        const p = { on: false };
        expect([guard, form, (await run(name, form, p, () => { p.on = true; })).value]).toEqual([guard, form, 'user 0']);
      }
    }
  });

  it('runs the generic holders and formatters of the registry fixtures', async () => {
    // A formatter written here or made by a call holds no data; a holder holds what it was made with.
    expect((await run('../registry/generics.ts', 'Formatted')).value).toBe('xtodo 1');
    expect((await run('../registry/generics.ts', 'Held')).value).toBe('todo 2');
    expect((await run('../registry/formatterCalls.ts', 'Called')).value).toBe('todo 2');
  });

  it('selects what callbacks in the items of a list read, where the callee calls them', async () => {
    expect((await run('columns.ts', 'Inline')).value).toEqual([['todo 1', 'user 1'], ['todo 2', 'user 2']]);
    expect((await run('columns.ts', 'Named')).value).toEqual([[false, 1]]);
  });

  it('follows data through the built-ins that box it again, callbacks that make boxes, and lists and collections the code fills', async () => {
    const table: [string, unknown][] = [
      ['Entries', 'todo 1'], ['EntriesCallback', ['todo 1']], ['EntriesRoundTrip', 'todo 1'], ['MapFromEntries', 'todo 1'], ['Values', 'todo 1'],
      ['Clone', 'todo 1'], ['CloneArgument', 'comment 0'],
      ['ArrayFromSet', 'todo 1'], ['SetIteration', 'todo 1'], ['SetSpread', 'todo 1'], ['SetValues', 'todo 1'],
      ['ArrayFromMapping', 'todo 1'], ['GroupBy', 'todo 2'], ['MapGroupBy', 'todo 2'], ['FlatMap', 'todo 1'], ['ReduceArray', 'todo 1'],
      ['ReduceWrapper', 'todo 2'], ['MapSet', 'user 0'], ['Filled', [['todo 2', 'todo 3', 'todo 1'], ['user 2']]],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('boxes.ts').sort());
    for (const [fn, value] of table) expect([fn, (await run('boxes.ts', fn)).value]).toEqual([fn, value]);
    // Handed to a project function that puts in what it is not given, a list may hold anything: the read says what and where.
    const [handed] = compile('boxErrors.ts').diagnostics;
    expect([`${handed!.line}:${handed!.column} ${handed!.code}`, handed!.message]).toEqual([
      '13:10 TACTIQL1001',
      expect.stringContaining('"list" is filled by "fill" at line 4 with "{ text: \'made up\' }", which "fill" is not given as an argument, so the compiler cannot tell what it is. ' +
        'Give "fill" what it puts in (fill(list, todo), putting in todo as it is), or fill "list" where it is read.'),
    ]);
    expect(compile('boxErrors.ts').diagnostics).toHaveLength(1);
  });

  it('follows data one step deeper: nested boxes, generic helpers, concatenation, and containers filled through aliases, fields, indexes and hooks', async () => {
    const table: [string, unknown][] = [
      ['EntriesNested', ['atodo 1']], ['ValuesNested', ['todo 1']], ['FromEntriesNested', 'todo 1'], ['CloneNested', 'todo 1'], ['CloneOfHelper', ['user 1', 'todo 1']],
      ['MapOfBoxes', [['todo 1', 'todo 2', 'todo 3', 'false', 'true', 'false', '1', '2', '3'], ['user 1', 'user 2', 'user 3']]],
      ['GroupByBoxes', [[false, ['todo 1', 'todo 3']], [true, ['todo 2']]]],
      ['IndexHelper', 'todo 1'], ['UniqHelper', ['user 1', 'user 2', 'user 3']], ['GroupHelper', ['todo 2']],
      ['ReduceConcat', ['user 1', 'user 2', 'user 3']], ['ConcatAssigned', ['todo 1', 'todo 2', 'todo 3', 'todo 2']],
      ['FilledBoxes', ['todo 1', 'todo 2', 'todo 3']], ['FilledMapOfLists', ['todo 1', 'todo 3', 'todo 2']], ['FilledRest', ['todo 1', [true, false]]],
      ['FilledFields', ['todo 1', 'todo 3']], ['FilledByHook', [['todo 1', 'todo 3'], '2', 2]], ['FilledByIndex', ['todo 1', 'todo 2', 'todo 3']],
      ['FilledAlias', ['todo 1']], ['KeyedBySchemaData', ['user 1todo 1', 'user 2todo 2', 'user 3todo 3']],
      ['FilledRecord', [['todo 1', 'todo 2', 'todo 3'], true]], ['FilledWeakMap', 'user 1'],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('deeperFlows.ts').sort());
    for (const [fn, value] of table) expect([fn, (await run('deeperFlows.ts', fn)).value]).toEqual([fn, value]);
    // Handed to a project function, before or after it is filled, each container may hold other data: every read says where it went.
    const handed = failures(compile('deeperFlowErrors.ts').diagnostics);
    expect(handed.map((diagnostic) => diagnostic.code)).toEqual(Array(handed.length).fill('TACTIQL1001'));
    const source = readFileSync(file('deeperFlowErrors.ts'), 'utf8').split('\n');
    const caught = new Set(handed.map((diagnostic) => source.slice(0, diagnostic.line).reverse().find((line) => line.startsWith('export function'))));
    expect(caught.size).toBe(exported('deeperFlowErrors.ts').length);
    for (const diagnostic of handed) {
      expect(diagnostic.message).toMatch(/is filled at line \d+, and handed on at line \d+ \("(fill|fillMap|fillRecord)\(|is filled by "(fill|fillMap|fillRecord)" at line \d+ with/);
    }
  });

  it('follows the grouping idioms: a Map or record of lists filled in a loop, the lists of an object a hook fills, a reduce into a record', async () => {
    const table: [string, unknown][] = [
      ['MapSpreadForOf', ['todo 1', 'todo 2', 'todo 3']], ['MapSpreadKeyTwice', ['todo 1', 'todo 3', 'todo 2']], ['MapSpreadGet', [true]],
      ['MapSpreadArrayFrom', [['u1', ['1']], ['u2', ['2']], ['u3', ['3']]]], ['RecordNullishAssign', ['todo 1', 'todo 2', 'todo 3']],
      ['RecordNullishAssignValues', [['u1', [false]], ['u2', [true]], ['u3', [false]]]], ['RecordIfMissing', [['1', '3'], ['2']]],
      ['RecordSpread', [['todo 1', 'todo 3'], ['todo 2']]], ['RecordGetOrAssign', [['todo 1'], ['todo 2'], ['todo 3']]],
      ['MapGetOrSet', [['u1', ['todo 1']], ['u2', ['todo 2']], ['u3', ['todo 3']]]], ['MapHasThenGet', [['todo 1', 'todo 3'], ['todo 2']]],
      ['ReduceIntoRecord', 'todo 2'], ['SplitByHook', [['todo 1', 'todo 3'], ['user 2']]], ['SplitByHookNamed', [['todo 1', 'todo 3'], ['user 2']]],
      ['SplitByHookTyped', [['todo 1', 'todo 3'], ['user 2']]],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('grouping.ts').sort());
    expect(compile('grouping.ts').diagnostics).toEqual([]);
    const results: [string, unknown][] = [];
    for (const [fn] of table) results.push([fn, (await run('grouping.ts', fn, 'u2')).value]);
    expect(results).toEqual(table);
  });

  it('follows lists taken out of a Map or record and filled: by iteration, values(), forEach, Object.values, entries, a helper of the module, a Map of Maps', async () => {
    const both = [['todo 1', 'todo 3'], ['todo 2', 'todo 3']];
    const one = [['todo 1', 'todo 3'], ['todo 2']];
    const table: [string, unknown][] = [
      ['ValuesForOf', both], ['MapForEach', both], ['GetThenTest', one], ['RecordValuesForEach', both], ['EntriesForOf', both],
      ['RecordEntriesForOf', both], ['FilledByHelper', one], ['MapOfMaps', [['todo 1', 'todo 3', 'todo 3'], ['todo 2']]], ['MapOfMapsByGet', [['todo 3']]],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('takenOut.ts').sort());
    expect(compile('takenOut.ts').diagnostics).toEqual([]);
    const results: [string, unknown][] = [];
    for (const [fn] of table) results.push([fn, (await run('takenOut.ts', fn)).value]);
    expect(results).toEqual(table);
    // What is not followed (a function named where the lists are handed out, a helper that puts in what it is not given, a
    // helper of another module): the error names it and what to write, and each advice taken compiles and runs (groupingFine.ts).
    expect(compile('groupingErrors.ts').diagnostics.map((diagnostic) => [`${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`, diagnostic.message])).toEqual([
      ['14:47 TACTIQL1001', expect.stringContaining('"m" is handed on at line 13 ("m.forEach(fill);"), where code may put schema data into it that the compiler does not follow. ' +
        '"fill" is given its lists, and what it puts into them is not followed: write the function there, m.forEach((list) => list.push(todo)), ' +
        'or call it with each list and what to put in, fill(list, todo), when it is a function of this module that puts in only what it is given.')],
      ['25:50 TACTIQL1001', expect.stringContaining('"rec" is filled by "addOwn" at line 18 with "startQuery().todo({ id: \'3\' })!", which "addOwn" is not given as an argument, ' +
        'so the compiler cannot tell what it is. Give "addOwn" what it puts in (addOwn(rec, todo), putting in todo as it is), or fill "rec" where it is read.')],
      ['32:47 TACTIQL1001', expect.stringContaining(`"m" is filled by "fillAll" at groupingHelpers.ts:4:44 with "startQuery().todo({ id: '3' })!", which "fillAll" is not given as an argument, ` +
        'so the compiler cannot tell what it is. Give "fillAll" what it puts in (fillAll(m, todo), putting in todo as it is), or fill "m" where it is read.')],
      ['31:11 TACTIQL1001', expect.stringContaining('"m" is filled by "fillAll" at groupingHelpers.ts:4:44')],
    ]);
    const fine: [string, unknown][] = [
      ['CallbackWrittenThere', ['todo 3']], ['CallbackCallsFill', ['todo 3']], ['HelperGiven', [['todo 1'], ['todo 2'], ['todo 3']]],
      ['FilledWhereRead', one], ['FilledInThisModule', both],
    ];
    expect(fine.map(([fn]) => fn).sort()).toEqual(exported('groupingFine.ts').sort());
    expect(compile('groupingFine.ts').diagnostics).toEqual([]);
    const ran: [string, unknown][] = [];
    for (const [fn] of fine) ran.push([fn, (await run('groupingFine.ts', fn)).value]);
    expect(ran).toEqual(fine);
  });

  it('compiles and runs the code the data-flow errors suggest, written as they say', async () => {
    const two = ['todo 1', 'todo 2'];
    const grouped = [['todo 1', 'todo 3'], ['todo 2']];
    const table: [string, unknown[], unknown][] = [
      ['LocalList', [], two], ['FilledMap', [], two], ['FilledSet', [], two], ['FilledRecord', [], two], ['FilledRecordOfLists', [], grouped],
      ['GroupedMap', [], grouped], ['GroupedRecord', [], grouped], ['ArgsInConst', [{ limit: 1 }], two], ['ArgsInConstGuarded', [{ limit: 1 }], two],
      ['ValueInConst', [{ limit: 1 }], two], ['InlineFunction', [], 'todo 1'],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('adviceFine.ts').sort());
    expect(compile('adviceFine.ts').diagnostics).toEqual([]);
    const results: [string, unknown][] = [];
    for (const [fn, args] of table) results.push([fn, (await run('adviceFine.ts', fn, ...args)).value]);
    expect(results).toEqual(table.map(([fn, , value]) => [fn, value]));
    expect(compile('adviceErrors.ts').diagnostics.map((diagnostic) => [`${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`, diagnostic.message])).toEqual([
      ['10:18 TACTIQL1003', 'Arguments of "todos" are what "make(paging)" returns, and calls are not moved to where the query starts, where they are needed. ' +
        'Keep the result in a const before startQuery() (const args = make(paging);) and pass it: q.todos(args)'],
      ['15:27 TACTIQL1003', 'Arguments of "todos" are what "make(paging)" returns, and calls are not moved to where the query starts, where they are needed. ' +
        'Keep the result in a const before startQuery() (const args = paging ? make(paging) : undefined;) and pass it where it is there: args ? q.todos(args) : ...'],
    ]);
  });

  it('compiles and runs the code the recipes of TACTIQL1011, 1005, 1040, 1055, 1085 and 1139 suggest, written as they say', async () => {
    const two = ['comment 0', 'comment 1'];
    const table: [string, unknown[], unknown][] = [
      ['PassProp', [], 'avatar-32'], ['LiteralDefault', [], 'avatar-32'],
      ['TakeAsProp', [], two], ['PropDefault', [], ['comment 0']], ['ComputeInParent', [{ first: 0 }], ['comment 0']],
      ['UnchangedParameter', [], two], ['MoveIntoHook', [1], ['comment 0']],
      ['PassedFromStart', [{ n: 2, f1: true }], [['todo 1'], two]],
      ['FunctionWritten', ['pick'], 'picked 1'], ['ByKey', ['done'], [false, 'todo 1']], ['WrittenOut', [], ['todo 1', false]],
      ['ListWrittenHere', [], ['todo 1']],
      ['ByTypename', [], ['todo 1', 'user 2']], ['ThroughAuthor', [], 'user 1'],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('adviceRecipes.ts').sort());
    expect(compile('adviceRecipes.ts', true).diagnostics).toEqual([]);
    const results: [string, unknown][] = [];
    for (const [fn, args] of table) results.push([fn, (await run('adviceRecipes.ts', fn, ...args)).value]);
    expect(results).toEqual(table.map(([fn, , value]) => [fn, value]));
    // TACTIQL1139: the readers of contextReaders.ts read what the provider's query fetched, with the guard on.
    const provider = compile('adviceContext.tsx');
    expect(provider.diagnostics).toEqual([]);
    const operation = provider.operations[0]!;
    const result = executeSync({ schema, document: parse(operation.document), rootValue: rootValue() });
    expect(result.errors).toBeUndefined();
    const data = guardData(JSON.parse(JSON.stringify(result.data)), operation as Artifact) as { viewer: unknown };
    try {
      provided = { viewer: data.viewer, signOut: () => {} };
      expect((await run('contextReaders.ts', 'Name')).value).toBe('user 0');
      expect((await run('contextReaders.ts', 'Avatar')).value).toBe('avatar-40');
    } finally {
      provided = undefined;
    }
  });

  it('reads a non-null field whose arguments are optional as a plain property, without arguments', async () => {
    const { optionalArgs_PlainQuery: plain } = documents('optionalArgs.ts');
    expect(plain).toContain('    comments {\n      __typename\n      body\n    }');
    expect(plain).toContain('comments_cfae54d3: comments(first: 1)');
    expect((await run('optionalArgs.ts', 'Plain')).value).toEqual([2, 1, 2, ['comment 0', 'comment 1']]);
  });

  it('runs a component on a fixture of mock(): aliased reads answered from the field, with the arguments passed', async () => {
    type Todo = { text: string; comments: (args: { first?: number }) => { body: string }[]; note: unknown; author: unknown };
    const seen: unknown[] = [];
    const todo = mock<Todo>({
      text: 'Write tests',
      comments: [{ body: 'Soon' }],
      // A function of the arguments the component passes, literal or from its parameters.
      author: { avatar: (args: { size: number }) => `/avatar-${args.size}.png` },
      note: (args: unknown) => (seen.push(args), 'Notitie'),
    });
    expect((await run('fixtures.ts', 'Card', todo, 32)).value).toEqual(['Write tests', ['Soon'], '/avatar-32.png', 'Notitie']);
    expect(seen).toEqual([{ locale: 'nl' }]);
    // A field the fixture lacks throws, naming it.
    await expect(run('fixtures.ts', 'Card', mock<Todo>({ text: 'x', comments: [] }), 1)).rejects.toThrow(
      'tactiql: the component reads "author", but the fixture passed to mock() has no "author"',
    );
    await expect(run('fixtures.ts', 'Card', mock<Todo>({ text: 'x', comments: [{}] }), 1)).rejects.toThrow(
      'reads "body" at comments(…).0, but the fixture passed to mock() has no "body"',
    );
  });

  it('reads signals where the query starts, guards included, with the check on', async () => {
    const peeked = await run('signals.ts', 'Peeked', signal(2), signal(true));
    expect(peeked.value).toEqual([['todo 1', 'todo 2'], 'user 0']);
    expect(peeked.sent).toEqual([{ operation: 'soundness_signals_PeekedQuery', variables: { limit: 2, show: true } }]);
    expect((await run('signals.ts', 'Peeked', signal(1), signal(false))).value).toEqual([['todo 1'], null]);
    const effect = await run('signals.ts', 'Effect', signal(1));
    expect(effect.value).toEqual([1, 1]);
    expect(effect.sent).toEqual([{ operation: 'soundness_signals_EffectQuery', variables: { first: 1 } }]);
  });

  it('sends what ambient values of fragments are where the query starts, and catches a provider out of sight at the read', async () => {
    provided = undefined;
    // A signal and a constant read in fragments: the server received what the reads compute.
    const signals = await run('ambient.ts', 'Signal');
    expect(signals.value).toEqual(['avatar-24', 3]);
    expect(signals.sent).toEqual([{ operation: 'ambient_SignalQuery', variables: { size: 24, comments: 3 } }]);
    // A context: read again where the query starts.
    const context = await run('ambient.ts', 'Context');
    expect(context.value).toEqual(['avatar-32', 1]);
    expect(context.sent).toEqual([{ operation: 'ambient_ContextQuery', variables: { size: 32, comments: 1 } }]);
    // A provider between the start and the read gives the reader another value: the check says which context.
    try {
      await expect(run('ambient.ts', 'Nested', provide)).rejects.toThrow(
        'with $size = 32 for it, read from Theme where the query starts: a provider of Theme between that component and this one gives this read another value',
      );
    } finally {
      provided = undefined;
    }
  });

  it('sends a value every query computes that a function receiving data passes on as a child\'s argument, and checks it at the read', async () => {
    provided = undefined;
    const constant = await run('passedAmbient.ts', 'Const');
    expect(constant.value).toEqual(['avatar-40', 'avatar-40']);
    expect(constant.sent).toEqual([{ operation: 'passedAmbient_ConstQuery', variables: { avatar: 40 } }]);
    const context = await run('passedAmbient.ts', 'Context');
    expect(context.value).toEqual(['avatar-25', 'avatar-25']);
    expect(context.sent).toEqual([{ operation: 'passedAmbient_ContextQuery', variables: { size: 25 } }]);
    try {
      await expect(run('passedAmbient.ts', 'Provided', provide)).rejects.toThrow(
        'with $size = 25 for it, read from Theme where the query starts: a provider of Theme between that component and this one gives this read another value',
      );
    } finally {
      provided = undefined;
    }
  });

  it('starts the query with the child\'s literal default where a value every query computes is undefined, at every level', async () => {
    const rows = async (fn: string, settings: Record<string, unknown>) => {
      const { value, sent } = await run('passedDefaults.ts', fn, settings);
      return [value, sent.map((each) => each.variables)];
    };
    expect(await rows('Plain', {})).toEqual([['avatar-32'], [{ avatar: 32 }]]);
    expect(await rows('Plain', { avatar: 8 })).toEqual([['avatar-8'], [{ avatar: 8 }]]);
    expect(await rows('Inner', {})).toEqual([['avatar-32'], [{ avatar: 32 }]]);
    expect(await rows('Inner', { avatar: 8 })).toEqual([['avatar-8'], [{ avatar: 8 }]]);
    expect(await rows('Whole', {})).toEqual([['avatar-32'], [{ size: 32 }]]);
    expect(await rows('Whole', { size: 8 })).toEqual([['avatar-8'], [{ size: 8 }]]);
    expect(await rows('Condition', {})).toEqual([['user 1'], [{ show: true }]]);
    expect(await rows('Condition', { show: false })).toEqual([[null], [{ show: false }]]);
    // The default of the function between applies first.
    expect(await rows('Twice', {})).toEqual([['avatar-16'], [{ avatar: 16 }]]);
    expect(await rows('Twice', { avatar: 8 })).toEqual([['avatar-8'], [{ avatar: 8 }]]);
  });

  it('fetches what every reader of a context reads in the query of its provider, and a provider out of sight is caught at the read', async () => {
    const provider = compile('contextProvider.tsx');
    expect(failures(provider.diagnostics)).toEqual([]);
    /** What a provider's query gives its readers, with the development guard on. */
    const providedBy = (operation: { name: string; id: string; document: string }) => {
      const result = executeSync({ schema, document: parse(operation.document), rootValue: rootValue() });
      expect(result.errors).toBeUndefined();
      const data = guardData(JSON.parse(JSON.stringify(result.data)), { kind: 'query', ...operation }) as { viewer: unknown };
      return { viewer: data.viewer, signOut: () => {} };
    };
    try {
      provided = providedBy(provider.operations[0]!);
      expect((await run('contextReaders.ts', 'Name')).value).toBe('user 0');
      expect((await run('contextReaders.ts', 'Avatar')).value).toBe('avatar-40');
      expect((await run('contextReaders.ts', 'Written')).value).toEqual([]);
      // A provider the compiler cannot see, with data of a query that selected nothing for the readers: the guard catches the read.
      provided = providedBy({ name: 'Elsewhere', id: 'elsewhere', document: 'query Elsewhere { viewer { __typename id } }' });
      await expect(run('contextReaders.ts', 'Name')).rejects.toThrow(/name/);
    } finally {
      provided = undefined;
    }
  });

  it('checks each read with hoisted arguments against its own data, however it is written, and nothing else', async () => {
    const touch = (o: Record<string, unknown>) => {
      for (const key of Object.keys(o)) if (typeof o[key] === 'number') o[key] = (o[key] as number) + 1;
    };
    const stale = /the value changed after that/;
    // A copy is not checked and leaves nothing behind for the next read of another result.
    expect((await run('verifyExact.ts', 'CopyThenParenthesized', 1, 2)).value).toEqual([1, 2]);
    expect((await run('verifyExact.ts', 'HookCopyThenParenthesized', 1, 2)).value).toEqual([1, 2]);
    // Parentheses, `as`, `satisfies`, `!` and `<T>` around the callee: compiled and checked like a plain call.
    for (const form of [0, 1, 2, 3, 4]) {
      expect([form, (await run('verifyExact.ts', 'Wrapped', { n: 1 }, () => {}, form)).value]).toEqual([form, 1]);
      await expect(run('verifyExact.ts', 'Wrapped', { n: 1 }, touch, form)).rejects.toThrow(stale);
    }
    // A receiver that is not a name runs once, and keeps the short circuit of its optional chain.
    expect((await run('verifyExact.ts', 'Receivers', { id: null, first: 1 }, () => {})).value).toEqual([1, 1, null]);
    expect((await run('verifyExact.ts', 'Receivers', { id: '1', first: 1 }, () => {})).value).toEqual([1, 1, 1]);
    await expect(run('verifyExact.ts', 'Receivers', { id: null, first: 1 }, touch)).rejects.toThrow(stale);
    // A read inside another read's computed key or callback keeps its check.
    expect((await run('verifyExact.ts', 'NestedKey', { n: 1, m: 2 }, () => {}, [])).value).toBe(1);
    await expect(run('verifyExact.ts', 'NestedKey', { n: 1, m: 2 }, (o: { n: number }) => void o.n++, [])).rejects.toThrow(
      'with limit = 2, but verifyExact_NestedKeyQuery was started with $n = 1 for it',
    );
    await expect(run('verifyExact.ts', 'NestedCallback', { n: 1 }, touch)).rejects.toThrow(stale);
    // An input object changed in place is compared with what was sent.
    expect((await run('verifyExact.ts', 'InPlace', { done: false }, () => {})).value).toBe(3);
    await expect(run('verifyExact.ts', 'InPlace', { done: false }, (filter: { done: boolean }) => void (filter.done = true))).rejects.toThrow(
      'with filter = {"done":true}, but verifyExact_InPlaceQuery was started with $filter = {"done":false} for it',
    );
    // Values as they are sent.
    expect((await run('verifyExact.ts', 'NegativeZero')).value).toBe(0);
    expect((await run('verifyExact.ts', 'VariableDefault', {})).value).toBe(2);
    expect((await run('verifyExact.ts', 'VariableDefault', { n: null })).value).toBe(2);
    expect((await run('verifyExact.ts', 'VariableDefault', { n: 1 })).value).toBe(1);
    // Names the transform introduces never meet the source's.
    expect((await run('verifyExact.ts', 'Shadowed', 1, () => 'four', 10)).value).toBe(15);
    expect((await run('verifyNames.ts', 'Collides')).value).toBe(1 + 40 + 1 + 1 + 8);
    expect((await run('verifyNames.ts', 'Paged')).value).toEqual(['todo 1', 'todo 2', 'todo 3', '1']);
    const names = compile('verifyNames.ts', true).code!;
    expect(names).toContain('import { verifyArguments as $tactiqlVerify$1 }');
    expect(names).toContain('let $tactiqlReceiver$1;const $tactiql_verifyNames_CollidesQuery$1 = ');
    expect(names).toContain('($tactiql_param$1: string | null = null) => [{ after: $tactiql_param$1 }, $tactiql_param$1]');
    // Spelled with Unicode escapes, they are the same names.
    expect((await run('verifyEscapedNames.ts', 'Escaped')).value).toBe(1 + 40 + 1);
    const escaped = compile('verifyEscapedNames.ts', true).code!;
    expect(escaped).toContain('import { verifyArguments as $tactiqlVerify$1 }');
    expect(escaped).toContain('let $tactiqlReceiver$1;');
  });

  it('runs a getter that may throw before the read like a call that may', async () => {
    expect(errors('throwingGetterErrors.ts')).toEqual(['15:27 TACTIQL1015']);
    expect(compile('throwingGetterErrors.ts').diagnostics[0]!.message).toContain('whether it runs depends on "void o.check;"');
  });

  it('compiles the sound programs of the last review: unawaited async writes, callback keys and getters, helpers, index signatures', async () => {
    const p = { n: 1 };
    // The async function writes after the read, when the caller awaits.
    expect((await run('reviewAccepted.ts', 'Unawaited', p)).value).toEqual([1, 2]);
    for (const fn of ['ComputedKey', 'ComputedKeyOverride', 'GetterAlias', 'GetterMethod', 'Returned']) {
      expect([fn, (await run('reviewAccepted.ts', fn)).value]).toEqual([fn, 'todo 1']);
    }
    expect((await run('reviewAccepted.ts', 'IndexSignature', 'item')).value).toBe('todo 1');
    expect((await run('reviewAccepted.ts', 'IndexSignatureMixed', 'item')).value).toBe('todo 1');
    expect((await run('reviewAccepted.ts', 'IndexSignatureMixed', 'other')).value).toBe('other');
    expect((await run('reviewAccepted.ts', 'Asserted', 2)).value).toEqual([2, 2]);
  });

  it('keeps a feed\'s elements through a hook\'s return, and an object it returns, as in the component', async () => {
    // {flat, flatMap, map, filter, slice, at, spread} x {in the component, returned, in an object}.
    expect(Object.keys(documents('pagesHooks.ts'))).toHaveLength(8);
    expect(documents('pagesHooksSource.ts')).toEqual({
      pagesHooksSource_useFeedPagesQuery: expect.stringContaining('todos_fc46b7e2: todos(limit: 2, offset: $offset) {\n    __typename\n    id\n    text\n  }'),
    });
    expect(compilerOf('pagesHooks.ts').check([file('pagesHooks.ts')]).diagnostics).toEqual([]);
  });

  it("why on a read of another module's value typed any says nothing of this module's TACTIQL1160 at the same offset", () => {
    const name = 'untypedForeign.ts';
    // Line 1's own `any`, which schema data is handed to, at the offset of untypedForeignShared.ts's `sharedTodoText: any`.
    expect(failures(compile(name).diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual(['1:30 TACTIQL1160']);
    expect(untypedReadsOnLine(compilerOf(name), file(name), 1).map((read) => [read.text, read.code, read.at])).toEqual([['todo.text', 'TACTIQL1160', { line: 1, column: 30 }]]);
    // Line 10 reads the other module's value: its declaration's positions are that file's, and no diagnostic here is about it.
    expect(untypedReadsOnLine(compilerOf(name), file(name), 10)).toEqual([]);
  });

  it('says where the compiler loses data it cannot trace, in the module that loses it', async () => {
    const diagnostics = compile('lossErrors.ts').diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1001');
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column}`)).toEqual(['11:10', '26:10']);
    const [library, hook] = diagnostics;
    expect(library!.message).toContain('"sortBy(todos, \'text\')" at lossErrors.ts:10 is where the compiler loses it: "sortBy" is code the compiler does not see into');
    expect(library!.related).toEqual([expect.objectContaining({ line: 10, column: 18 })]);
    expect(library!.help).toContain('Read the fields where the data is still traced and hand "sortBy" those values');
    // Inside the hook another module's caller reads from.
    expect(hook!.message).toContain('"rank(todos)" at lossSource.ts:8 is where the compiler loses it');
    expect(hook!.related).toEqual([expect.objectContaining({ file: file('lossSource.ts'), line: 8 })]);
    // `why` on the read names the same place, and on a line of calls says what each does.
    expect(why(compilerOf('lossErrors.ts'), file('lossErrors.ts'), 26, 21)!.untraced!.lost).toEqual({ file: file('lossSource.ts'), text: 'rank(todos)', line: 8, column: 20 });
    expect(callsOnLine(compilerOf('lossErrors.ts'), file('lossErrors.ts'), 10)!.map((call) => [call.text, call.kind, call.traced])).toEqual([["sortBy(todos, 'text')", 'library', false]]);
    expect(callsOnLine(compilerOf('pagesHooksSource.ts'), file('pagesHooksSource.ts'), 21)!.map((call) => [call.text, call.kind, call.traced])).toEqual([
      ['.flatMap((page) => page.slice(0, 3))', 'array', true],
      ['.slice(0, 3)', 'array', true],
    ]);
    // `why` looks through every module of the fixture app for the operations that read a fragment.
  });

  it('rejects the stale arguments of an earlier review whose write it sees', async () => {
    // Before the static fixes these compiled and threw at the read in development
    // (the commit adding the check runs them so); now each is an error.
    const source = readFileSync(file('staleReproducers.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) => (line.includes('return q.todos(') ? [`${index + 1}:27 TACTIQL1004`] : []));
    expect(reads).toHaveLength(4);
    expect(staleReads('staleReproducers.ts')).toEqual(reads);
  });

  it('sees writes through what built-ins return of what they were given, and not through what they make anew', async () => {
    const source = readFileSync(file('builtinAliasesErrors.ts'), 'utf8').split('\n');
    // Each function, by name, and the line of its read.
    const reads = source.flatMap((line, index) => {
      const at = line.indexOf('q.todos({ limit: ');
      return at < 0 ? [] : [`${index + 1}:${at + 'q.todos({ limit: '.length + 1} TACTIQL1004`];
    });
    const functions = source.filter((line) => line.startsWith('export function')).map((line) => /function (\w+)/.exec(line)![1]);
    expect(functions).toEqual(['AssignReturned', 'AssignAlias', 'SealReturned', 'AtAlias']);
    expect(reads).toHaveLength(functions.length);
    expect(staleReads('builtinAliasesErrors.ts')).toEqual(reads);
    const items = () => ({ items: [{ n: 1 }, { n: 2 }] });
    expect((await run('builtinAliases.ts', 'OwnSlot', items())).value).toEqual([1, 5]);
    expect((await run('builtinAliases.ts', 'OwnPair', { item: { n: 2 } })).value).toEqual([2, 5]);
    expect((await run('builtinAliases.ts', 'ReadOnly', { item: { n: 2 } })).value).toEqual([2, 6]);
  });

  it('sees writes along every syntactic axis: dotted or bracket, object or array pattern, direct, alias or returned, call or new, sync or async', async () => {
    const source = readFileSync(file('writeAxesErrors.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) => {
      const at = line.indexOf('q.todos({ limit: ');
      return at < 0 ? [] : [`${index + 1}:${at + 'q.todos({ limit: '.length + 1} TACTIQL1004`];
    });
    expect(reads).toHaveLength(18);
    expect(staleReads('writeAxesErrors.ts')).toEqual(reads);
    const p = () => ({ n: 1 });
    for (const [fn, limit] of [['NewBefore', 2], ['AwaitedBefore', 2], ['AsyncBeforeAwait', 2], ['CallbackBefore', 2], ['CallbackOverridden', 1]] as const) {
      expect([fn, (await run('writeAxes.ts', fn, p())).sent[0]!.variables]).toEqual([fn, { n: limit }]);
    }
  });

  it('does not hoist values that are changed after the operation starts', async () => {
    expect(staleReads('writeErrors.ts')).toEqual([
      '8:27 TACTIQL1004',
      '14:27 TACTIQL1004',
      '20:27 TACTIQL1004',
      '26:27 TACTIQL1004',
      '32:39 TACTIQL1009',
      '36:128 TACTIQL1009',
      // Changed by a call: Object.assign, a function that writes to its parameter
      // (directly or through another), an array method, defineProperty, Reflect.set.
      '53:27 TACTIQL1004',
      '59:27 TACTIQL1004',
      '65:27 TACTIQL1004',
      '71:27 TACTIQL1004',
      '77:27 TACTIQL1004',
      '83:27 TACTIQL1004',
      // Changed through a destructured binding, an alias, and an imported object.
      '91:27 TACTIQL1004',
      '98:27 TACTIQL1004',
      '105:27 TACTIQL1004',
      // A member of a local object made with a prop: changed directly, replaced whole, and through another name.
      '115:27 TACTIQL1004',
      '122:27 TACTIQL1004',
      '130:27 TACTIQL1004',
      // The required argument then has no value, which is not repeated as an invalid document (TACTIQL2003).
    ]);
    const diagnostics = compile('writeErrors.ts').diagnostics;
    expect(diagnostics[0]!.message).toContain('`p.limit++` at line 7 changes "p.limit" after that (it writes "limit")');
    // The error is at the write, and the argument it makes stale is related.
    expect([diagnostics[0]!.line, diagnostics[0]!.column]).toEqual([7, 3]);
    expect(readFileSync(file('writeErrors.ts'), 'utf8').slice(diagnostics[0]!.start, diagnostics[0]!.end)).toBe('p.limit++');
    expect(diagnostics[0]!.related).toEqual([expect.objectContaining({ line: 8, column: 27, message: 'the argument "p.limit" it makes stale' })]);
    expect(diagnostics[3]!.message).toContain('"count" is a `let` its module can change at any time');
    expect(diagnostics[7]!.message).toContain('`bumpOne(p)` at line 58 (it runs `o.n++` at writeErrors.ts:42:3) changes "p.n" after that');
    expect(diagnostics[12]!.message).toContain('`o.n++` at line 90 changes "p.o.n" after that (it writes "n"), so the value sent would be stale where it is read');
    expect(diagnostics[14]!.message).toContain('`defaults.n++` at line 104 changes "defaults.n" after that');
    expect((await run('writes.ts', 'WrittenBefore', { limit: 1 })).sent).toEqual([{ operation: 'soundness_writes_WrittenBeforeQuery', variables: { limit: 2 } }]);
    // The guard widens: the field is fetched whatever `show` was when the query started.
    expect((await run('writes.ts', 'GuardWritten', { show: false })).value).toBe('todo 1');
    expect((await run('writes.ts', 'OtherProperty', { limit: 2, seen: 0 })).value).toBe(2);
    expect((await run('writes.ts', 'LocalOtherMember', { size: 2 })).value).toBe(3);
    // Changes before the query starts are done by then, through calls and other names too.
    expect((await run('writes.ts', 'CalledBefore', { n: 1 })).sent).toEqual([{ operation: 'soundness_writes_CalledBeforeQuery', variables: { n: 2 } }]);
    expect((await run('writes.ts', 'DestructuredBefore', { o: { n: 1 } })).sent).toEqual([{ operation: 'soundness_writes_DestructuredBeforeQuery', variables: { n: 2 } }]);
    // A binding of the same name in an inner block is another object.
    expect((await run('writes.ts', 'Shadowed', { n: 3 })).value).toBe(3);
  });

  it('sees writes through this, elements, outer bindings and rest parameters', async () => {
    expect(staleReads('unseenWriteErrors.ts')).toEqual([
      // `this` in a method (not hoisted at all), a method called on the object, and one it calls.
      '13:29 TACTIQL1004',
      '26:27 TACTIQL1004',
      '32:27 TACTIQL1004',
      // An element of the list: a callback's parameter of forEach and map, a for...of and a
      // for...in variable, a function passed by name.
      '40:27 TACTIQL1004',
      '46:27 TACTIQL1004',
      '52:27 TACTIQL1004',
      '58:27 TACTIQL1004',
      '68:27 TACTIQL1004',
      // A module-level object, in this module and another, and a captured parameter.
      '79:27 TACTIQL1004',
      '85:27 TACTIQL1004',
      '94:27 TACTIQL1004',
      // Rest parameters and spread arguments.
      '105:27 TACTIQL1004',
      '115:27 TACTIQL1004',
      '121:27 TACTIQL1004',
    ]);
    const diagnostics = compile('unseenWriteErrors.ts').diagnostics;
    expect(diagnostics[1]!.message).toContain('`p.bump()` at line 25 (it runs `this.n++` at unseenWriteErrors.ts:16:5) changes "p.n" after that');
    expect(diagnostics[9]!.message).toContain('`bumpLimits()` at line 84 (it runs `limits.n++` at counter.ts:13:3) changes "limits.n" after that');
    expect((await run('writes.ts', 'MethodBefore')).sent).toEqual([{ operation: 'soundness_writes_MethodBeforeQuery', variables: { n: 2 } }]);
    expect((await run('writes.ts', 'ForEachBefore', [{ n: 1 }])).sent).toEqual([{ operation: 'soundness_writes_ForEachBeforeQuery', variables: { n: 2 } }]);
    expect((await run('writes.ts', 'RestBefore', { n: 1 })).sent).toEqual([{ operation: 'soundness_writes_RestBeforeQuery', variables: { n: 2 } }]);
    expect((await run('writes.ts', 'OtherMember', { n: 3 })).value).toBe(3);
    // The guard widens: the field is fetched whatever the flag was when the query started.
    expect((await run('writes.ts', 'GuardByMethod')).value).toBe('todo 1');
    expect((await run('writes.ts', 'Handler', { n: 1 })).sent).toEqual([{ operation: 'soundness_writes_HandlerQuery', variables: { n: 1 } }]);
  });

  it('sees writes through every other name for an object, and only those', async () => {
    // Table: each way to reach p.o through another name (destructured, a rest or spread
    // copy, a literal holding it, an alias, a helper's result, a let) times each way to
    // change it (assigned, ++, a helper, Object.assign, inside an object passed on, a
    // spread tuple). Then lets assigned a new object only on some ways to the write.
    const source = readFileSync(file('aliasWriteErrors.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) => (line.includes('q.todos(') ? [`${index + 1}:27 TACTIQL1004`] : []));
    expect(reads).toHaveLength(13 * 6);
    expect(staleReads('aliasWriteErrors.ts')).toEqual(reads);
    // Writes that cannot change what the query read: they send the value the source reads.
    const p = () => ({ o: { n: 1 }, n: 1 });
    // One variable each, named after what it reads.
    const limit = async (name: string, ...args: unknown[]) => Object.values((await run('aliasWrites.ts', name, ...args)).sent[0]!.variables!)[0];
    for (const name of ['AssignOther', 'ReflectOther', 'DefineOther', 'CopyOwn', 'CopyAssigned', 'CopyPassed', 'ReassignedInLoop']) {
      expect([name, await limit(name, p())]).toEqual([name, 1]);
    }
    for (const name of ['RestOwn', 'WrapperOwn']) expect([name, await limit(name, p())]).toEqual([name, 1]);
    expect(await limit('ArrayCopyPushed', [{ n: 1 }])).toBe(1);
    expect(await limit('Reassigned', p())).toBe(2);
    expect(await limit('ReassignedInBlock', p(), true)).toBe(1);
  });

  it('sees a write through another name for an object that it follows with certainty, and only on objects that are the one read', async () => {
    // Each makes another name for `p` (or its first element) the compiler follows with
    // certainty and writes `n` through it after the query starts. (Names it does not
    // follow compile, and the development check catches them: fieldWritesCaught.ts.)
    const mechanisms = ['Closure', 'ArrayPattern', 'RestMember', 'CallMethod', 'AliasSpread'];
    const source = readFileSync(file('fieldWriteErrors.ts'), 'utf8').split('\n');
    const functions = source.flatMap((line, index) => {
      const name = /^export (?:async )?function (\w+)/.exec(line)?.[1];
      const at = line.indexOf('q.todos({ limit: ');
      return name ? [{ name, read: `${index + 1}:${at + 'q.todos({ limit: '.length + 1} TACTIQL1004` }] : [];
    });
    expect(functions.map((fn) => fn.name)).toEqual(mechanisms);
    const result = compile('fieldWriteErrors.ts');
    expect(staleReads('fieldWriteErrors.ts')).toEqual(functions.map((fn) => fn.read));
    // The message names the write, and for a call what it runs.
    const message = (name: string) => result.diagnostics[mechanisms.indexOf(name)]!.message;
    expect(message('Closure')).toContain('`get().n++` at line 15 changes "p.n" after that (it writes "n"), so the value sent would be stale where it is read');
    expect(message('CallMethod')).toContain('`bump.call(undefined, p)` at line 18 (it runs `o.n++` at fieldWriteErrors.ts:12:3) changes "p.n"');
    // New objects: copies, a deep copy, a JSON round trip, what `.with()` puts at the index it replaces, a local.
    const list = () => [{ n: 1 }, { n: 2 }];
    for (const [name, arg, value] of [
      ['AliasAssignedCopy', list(), [1, 2]],
      ['AliasWithNew', list(), [1, 8]],
      ['AliasWithReplacement', list(), [1, 2]],
      ['Cloned', list(), [1, 2]],
      ['JsonRoundTrip', { n: 1 }, [1, 2]],
      ['SpreadCopy', { n: 1 }, [1, 3]],
      ['NewMembers', { n: 1 }, [1, 7]],
      ['KeptLocal', { n: 1 }, [1, 5]],
      ['MappedCopies', list(), [1, 6]],
    ] as const) {
      const { value: got, sent } = await run('fieldWrites.ts', name, arg);
      expect([name, got, Object.values(sent[0]!.variables!)]).toEqual([name, value, [1]]);
    }
  });

  it('summarizes a ring of functions that call each other and hand on a callback once per function, not per path through it', async () => {
    // 16 functions, each calling two others of the ring with the callback: 2^16 paths, of which
    // each summary used to walk every one (a feed's request -> answer -> retry closures did the same).
    const { value, sent } = await run('fieldWritesRing.ts', 'Ringed', { n: 1 });
    expect([value, Object.values(sent[0]!.variables!)]).toEqual([[1, 8], [1]]);
  });

  it("counts what a ring's function writes through the ring when its summary was made while the ring was in progress", () => {
    // Was (80792dc6): Both compiled with $n, silently. `member`'s summary made while `head` was being summarized has, for
    // what `head` writes, the assumption made for a function in progress (not counted as a write); it was used again after
    // `head` was done, in the same summary of `both`. Before 80792dc6, and now: TACTIQL1004 at both.
    expect(errors('fieldWritesRingLeak.ts')).toEqual(['25:3 TACTIQL1004', '32:3 TACTIQL1004']);
  });

  it('follows a tagged template as a call of its tag, with the strings and then each substitution (QA12 #1)', async () => {
    // Was (723c9554): a substitution handed to a tag selected nothing of what the tag reads, silently; the compiled
    // code read a field the operation did not select. Now what each function the tag may be reads is fetched.
    for (const [name, args, value] of [
      ['Tagged', [true], 'todo 1'],
      ['Tagged', [false], 'false'],
      ['Named', [], '#todo 1'],
      ['ByKey', ['text'], 'todo 1'],
      ['ByKey', ['done'], 'false'],
      ['Handed', [], ['todo 1', 'false']],
    ] as const) {
      const { value: got } = await run('taggedTemplateCalls.ts', name, ...args);
      expect([name, args, got]).toEqual([name, args, value]);
    }
    // A tag declared without code: what its type says the parameter takes.
    expect(compile('taggedTemplateCalls.ts').operations.find((operation) => operation.name === 'taggedTemplateCalls_DeclaredQuery')!.document).toMatch(/\btext\b/);
    // A tag the compiler cannot follow, handed schema data: TACTIQL1055, not nothing.
    expect(errors('taggedTemplateErrors.ts')).toEqual(['12:10 TACTIQL1055', '22:10 TACTIQL1055']);
    // A tag writes what a substitution holds: the value read after the query starts is stale.
    expect(errors('taggedTemplateWrites.ts')).toEqual(['15:8 TACTIQL1004', '25:3 TACTIQL1004']);
  });

  it('takes functions that hand each other the same object as one flat selection, not a recursive component (QA12 #10)', async () => {
    // Was (723c9554): TACTIQL2002, "Recursive components need a query per level", for first(todo) -> second(todo) ->
    // first(todo): the fragments of the two spread each other on the same object. Only a cycle through a field recurses.
    for (const [name, value] of [
      ['Bound', ['todo 1', 'false']],
      ['FromPong', 'false'],
      ['Both', ['todo 1', 'false']],
    ] as const) {
      for (const depth of [0, 1, 2]) {
        const { value: got } = await run('sameObjectRing.ts', name, depth);
        // (FromPong at depth 1 runs ping, which reads the text.)
        expect([name, depth, got]).toEqual([name, depth, name === 'FromPong' && depth === 1 ? 'todo 1' : name === 'Both' && depth === 1 ? ['false', 'todo 1'] : value]);
      }
    }
    // Functions that return each other's reader: followed so many calls deep, then TACTIQL1055.
    expect(errors('sameObjectRingErrors.ts')).toEqual(['19:10 TACTIQL1055']);
  });

  it('refuses schema data handed to a callee typed Function or (...args: any[]) => any, whatever else is read of it (QA12 #8)', () => {
    // Was (723c9554): with `todo.id` read before the call, nothing was reported, and what the callee reads was not
    // fetched (the compiled code threw at its read). Its type says nothing of the function that runs: TACTIQL1007.
    expect(errors('opaqueCalleeErrors.ts')).toEqual(['12:26 TACTIQL1007', '17:29 TACTIQL1007', '23:26 TACTIQL1007']);
    expect(compile('opaqueCalleeErrors.ts').diagnostics.map((diagnostic) => /is typed ([^,]+), which says nothing/.exec(diagnostic.message)?.[1]))
      .toEqual(['Function', '(...args: any[]) => any', 'Function']);
  });

  it('takes code of a kind not known not to throw as throwing, and a parameter default as the code of its function (QA12 #2, #3)', async () => {
    // Was (723c9554): each compiled, computing `1n / divisor` where the query starts, ahead of code that throws first
    // (a RangeError in place of its error). The rule named what may throw (a call, `in`, a bigint division); now it names
    // what cannot, the same list for the value, the code before it and the functions that code calls, and a function's
    // parameters' defaults are walked with its body (`peer(depth, value = JSON.parse('invalid'))`).
    const source = readFileSync(file('throwingKindsErrors.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) => (line.includes('query.todos(') ? [`${index + 1}:${line.indexOf('1n / divisor') + 1} TACTIQL1015`] : []));
    // (And QA12's Optional and BigIntPower, refused before and now.)
    expect(reads).toHaveLength(8);
    expect(errors('throwingKindsErrors.ts')).toEqual(reads);
    // The same kinds on what they cannot throw on: the value is computed where the query starts. Divided by zero, it
    // throws there the RangeError the code would throw at the read, as nothing before it can throw first.
    const quiet = (divisor: bigint) =>
      run('throwingKinds.ts', 'Quiet', 'ab', [1], new Set([2]), new Map([['k', 3]]), [1, 'x'], { x: 2 }, divisor);
    expect(errors('throwingKinds.ts')).toEqual([]);
    expect((await quiet(1n)).value).toEqual([11, 1]);
    await expect(quiet(0n)).rejects.toThrow(RangeError);
  });

  it('follows the function a getter returns or a binding holds after an await, and names the forms it cannot follow (QA12)', () => {
    // QA12's tests that passed, kept: what both candidates read is selected, or the call is TACTIQL1055, saying why.
    const { operations } = compile('functionValueForms.ts');
    for (const name of ['Getter', 'AfterAwait']) {
      const document = operations.find((operation) => operation.name === `functionValueForms_${name}Query`)!.document;
      expect([name, /\btext\b/.test(document), /\bdone\b/.test(document)]).toEqual([name, true, true]);
    }
    // .bind() and .apply() with a list written out, of a value of several functions, are followed to each since a project
    // function run through them is (they were TACTIQL1055 at 17:10 and 23:10): what both candidates read is selected.
    for (const name of ['Bind', 'Apply']) {
      const document = operations.find((operation) => operation.name === `functionValueForms_${name}Query`)!.document;
      expect([name, /\btext\b/.test(document), /\bdone\b/.test(document)]).toEqual([name, true, true]);
    }
    // A tuple of functions called by an index typed 0 | 1 (`readers[second ? 1 : 0]`) is followed as a list called by a
    // number, to each function the tuple holds, also the one its spread puts in (it was TACTIQL1055 at 42:10).
    const tuple = operations.find((operation) => operation.name === 'functionValueForms_TupleQuery')!.document;
    expect(['Tuple', /\btext\b/.test(tuple), /\bdone\b/.test(tuple)]).toEqual(['Tuple', true, true]);
    expect(errors('functionValueForms.ts')).toEqual([]);
    // A function typed any handed schema data: TACTIQL1160, naming why it is typed any.
    expect(errors('anyCalleeNames.ts')).toEqual(['22:22 TACTIQL1160', '10:10 TACTIQL1160', '15:10 TACTIQL1160']);
    expect(compile('anyCalleeNames.ts').diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
      expect.stringContaining('"value" of (choice === 0 ? text : choice === 1 ? done : id)'),
      expect.stringContaining('"read" is a value of type any'),
      expect.stringContaining('"readers[key]" is a value of type any'),
    ]);
  });

  it('finds the write of a ring of methods, of a parameter default in a ring, and of a ring across modules from either entry (QA12)', async () => {
    // QA12's tests that passed, kept.
    expect(errors('ringWritesMethodDefault.ts')).toEqual(['24:3 TACTIQL1004', '38:3 TACTIQL1004']);
    expect(compile('ringWritesMethodDefault.ts').diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
      expect.stringContaining('changes "second.n"'),
      expect.stringContaining('changes "box.n"'),
    ]);
    // Across two modules, whichever is transformed first in a new session: each knows the other's write, and depends on it.
    const files = ['crossModuleRingHead.ts', 'crossModuleRingPeer.ts'];
    const expected: Record<string, string> = { 'crossModuleRingHead.ts': '15:3 TACTIQL1004', 'crossModuleRingPeer.ts': '11:3 TACTIQL1004' };
    for (const order of [files, [...files].reverse()]) {
      const session = await Compiler.create(resolveConfig({ root: projectOf(files[0]!), schema: 'schema.graphql', backend, keyFields: false }));
      try {
        for (const name of order) {
          const result = session.transform(file(name))!;
          expect([order[0], name, failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)])
            .toEqual([order[0], name, [expected[name]]]);
          expect(result.diagnostics[0]!.message).toContain('changes "box.n"');
          expect(result.dependencies).toContain(file(files.find((other) => other !== name)!));
        }
      } finally {
        session.close();
      }
    }
  });

  it('takes the value of a tagged template as what its tag returns, and a tag typed any as a callee typed any (QA13 #7, #8)', async () => {
    // Was (72b29a08): a tagged template's value was not followed: nested in another tag's substitution it selected only
    // __typename, silently, and read on its own it was TACTIQL1001. A generic tag returns its substitution, as `same(todo)` does.
    for (const [name, value] of [['NestedTag', 'todo 1'], ['GenericTag', 'todo 1'], ['NestedCall', 'todo 1'], ['GenericDone', false]] as const) {
      expect([name, (await run('taggedTemplateValues.ts', name)).value]).toEqual([name, value]);
    }
    expect(errors('taggedTemplateValues.ts')).toEqual([]);
    // Was: silent, the tag's reads of the Todo not fetched.
    expect(errors('taggedTemplateAnyErrors.ts')).toEqual(['6:20 TACTIQL1160', '13:10 TACTIQL1160']);
  });

  it('refuses schema data handed to a callee it cannot see into through .call(), .apply(), Reflect.apply() or as a copy (QA13 #9)', () => {
    // Was (72b29a08): silent for Reflected, Called, Applied, ReflectedAny, Spread and Rest (and Held reported only at `todo`):
    // the callee's reads were not fetched. One error per function; QA13's controls (Member to AnyCall) as before.
    const byLine = (a: string, b: string) => Number(a.split(':')[0]) - Number(b.split(':')[0]);
    expect(errors('opaqueHandoffErrors.ts').sort(byLine)).toEqual([
      '8:50 TACTIQL1007', '13:40 TACTIQL1007', '18:41 TACTIQL1007', '23:20 TACTIQL1160', '28:29 TACTIQL1007', '34:24 TACTIQL1007', '39:37 TACTIQL1007',
      '44:34 TACTIQL1007', '49:34 TACTIQL1007', '54:37 TACTIQL1007', '59:33 TACTIQL1007', '65:29 TACTIQL1160', '70:29 TACTIQL1007', '75:20 TACTIQL1160',
    ]);
    expect(exported('opaqueHandoffErrors.ts')).toHaveLength(14);
  });

  it('refuses schema data handed whole to a function that reads or lists every field (QA13 #10)', () => {
    // Was (66fe9fc7): each compiled, the query selecting `id` only, so the string, keys or response held whatever other code
    // happened to read. Now TACTIQL1351 asks for the fields by name, in the literal that holds the data where one does.
    const byLine = (a: string, b: string) => Number(a.split(':')[0]) - Number(b.split(':')[0]);
    expect(errors('wholeReadErrors.ts').sort(byLine)).toEqual(
      ['7:35', '12:32', '17:35', '23:21', '29:25', '35:34', '40:32', '45:35', '50:35', '56:35'].map((at) => `${at} TACTIQL1351`));
    expect(exported('wholeReadErrors.ts')).toHaveLength(10);
    // The global JSON is the global's under a project's augmentation (AugmentedGlobal), and a package's JSON is not it:
    // its stringify is a library typed to read any field, TACTIQL1352 (was nothing before the library rule).
    expect(errors('wholeReadImported.ts')).toEqual(['7:35 TACTIQL1352']);
    const said = (line: number) => compile('wholeReadErrors.ts').diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
    expect(said(29)).toContain('Name the fields: Object.assign(target, { <field>: todo.<field> }). Write each field the code reads in place of <field>');
    expect(said(45)).toContain('"{ item: todo }" holds Todo data handed whole to JSON.stringify()');
    expect(said(45)).toContain('JSON.stringify({ item: { <field>: todo.<field> } })');
    // A copy (structuredClone(), Object.assign() into an object made there) is followed where it is read, and so are the
    // values of a literal listed; console.log(), an interpolation, named fields and a local JSON stay quiet.
    expect(errors('wholeReadQuiet.ts')).toEqual([]);
    const document = (name: string) => compile('wholeReadQuiet.ts').operations.find((operation) => operation.name === `wholeReadQuiet_${name}Query`)?.document;
    expect([document('Assigned'), document('Cloned')]).toEqual([expect.stringContaining('text'), expect.stringContaining('text')]);
    expect(document('ValuesOfBox')).toContain('done');
    // A list's own keys are its indices: Object.values(), Object.entries() and for...in of a list hand out its items,
    // whose reads are followed (was TACTIQL1351, twice, in the review's fill4_C).
    expect(document('ValuesOfList')).toMatch(/\bdone\s+text\b/);
  });

  it('selects the fields a library names by a string of its type parameter, and refuses data where it may read any (owner #2)', () => {
    // Was (867fe39c): each compiled clean and selected `id` only: a declared parameter typed with a type parameter, `any`,
    // `unknown`, `object` or `{}` was taken to read nothing, so `sortBy(todos, 'text')`, an `accessorKey` and a chart's
    // `data: any[]` read fields that were never fetched.
    const docs = documents('libraryKeys.ts');
    const fields = (name: string) => new Set(docs[`libraryKeys_${name}Query`]!.replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+/g, '').match(/\b[a-z]\w*\b/g));
    expect(Object.fromEntries(exported('libraryKeys.ts').map((name) => [name, [...fields(name)].filter((field) => field !== 'id').sort()]))).toEqual({
      Sorted: ['text'], SortedByCallback: ['done'], Ordered: ['done', 'text'], Matched: ['done', 'text'], Grouped: ['done'],
      Got: ['author', 'done', 'name'], SortedByUnion: ['done', 'text'], Table: ['text'],
    });
    // A key known only at run time (a parameter, columns handed in), and data handed where a library's type lets it
    // read any field. Columns of another module are followed (TableImported selects done); TACTIQL1055 there is
    // `registryHandedOut`'s, for the functions an item of another module's list may hold.
    expect(errors('libraryKeysErrors.ts')).toEqual(
      // Columns handed in, and columns some code adds to, are read by type: their accessorKey and the functions TanStack
      // calls with the rows (cell, ...) are not seen, said in one TACTIQL1352 (was TACTIQL1013, for the keys alone); TACTIQL1001
      // says the list is filled where it is handed on.
      ['11:24 TACTIQL1013', '16:9 TACTIQL1352', '21:17 TACTIQL1352', '27:11 TACTIQL1352', '34:51 TACTIQL1352', '42:60 TACTIQL1055', '50:9 TACTIQL1352',
        '62:60 TACTIQL1352', '62:60 TACTIQL1001']);
    expect(exported('libraryKeysErrors.ts')).toHaveLength(9);
    expect(compile('libraryKeysErrors.ts').operations.find((operation) => operation.name === 'libraryKeysErrors_TableImportedQuery')!.document)
      .toMatch(/\bdone\b/);
    expect(errors('libraryAnyErrors.tsx')).toEqual(['8:26 TACTIQL1352']);
    const chart = compile('libraryAnyErrors.tsx');
    expect(chart.diagnostics[0]!.message).toContain('Hand it the fields it needs as plain rows: [...todos].map((todo) => ({ text: todo.text })).');
    expect(chart.operations.find((operation) => operation.name === 'libraryAnyErrors_ChartAdvisedQuery')!.document).toContain('text');
    // The language's built-ins that only compare, keep or convert a reference, console.log and React's hooks: quiet.
    expect(compile('libraryQuiet.ts').diagnostics).toEqual([]);
  });

  it('says that an entry imported from a module that does not resolve compiles nothing (TACTIQL1353)', () => {
    // Was nothing: the call is not the generated startQuery(), so the module had no query and no diagnostic.
    expect(errors('unresolvedGenerated.ts')).toEqual(['4:28 TACTIQL1353']);
    expect(compile('unresolvedGenerated.ts').diagnostics[0]!.message).toContain('Import it from the generated schema module, "../graphql" from here');
  });

  it('selects what a generic class component\'s columns name and read of its rows, as a generic function component\'s (AG Grid)', () => {
    // Was: nothing selected and nothing said for the class (`class Grid<TData> extends Component<GridProps<TData>>`): its
    // element resolves to `Component`'s constructor, whose type parameters are not the row's, and a const handed to a
    // prop of a component without a body was taken for a list the component may write. A `field` typed by a path type
    // selects the path; a renderer typed `any` is followed through its parameter's annotation.
    const docs = documents('classGrid.tsx');
    const fields = (name: string) => docs[`classGrid_${name}Query`]!.replace(/^query \w+|__typename|todos_\w+:|todos\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    expect(errors('classGrid.tsx')).toEqual([]);
    expect(Object.fromEntries(exported('classGrid.tsx').map((name) => [name, fields(name)]))).toEqual({
      Field: '{ { text } }', FieldFn: '{ { text } }', Path: '{ { author { name todos { } } } }', Inferred: '{ { done } }',
      Rendered: '{ { done } }', RenderedFn: '{ { done } }', ComponentRendered: '{ { text } }', Held: '{ { author { name } text } }',
      HeldFn: '{ { author { name } text } }', Imported: '{ { done text } }', RowId: '{ { id } }', ArrowRendered: '{ { text } }',
    });
    // A renderer whose parameter does not carry the row (TACTIQL1352, where it is given), columns handed in as a prop
    // (TACTIQL1352 at the value, its functions named), and a renderer of another module (TACTIQL1055 at its name; was silent, also for TanStack's
    // `cell`).
    // A renderer typed any in another module's list is said at the name that hands the list (was: silent).
    expect(errors('classGridErrors.tsx')).toEqual(['12:92 TACTIQL1352', '16:100 TACTIQL1352', '25:93 TACTIQL1352', '30:55 TACTIQL1352', '37:63 TACTIQL1352',
      '48:93 TACTIQL1352', '55:92 TACTIQL1055', '59:92 TACTIQL1055', '63:88 TACTIQL1055', '70:55 TACTIQL1055']);
    const said = (line: number) => compile('classGridErrors.tsx').diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
    expect(said(25)).toContain('"PlainCell" is given as "cellRenderer", which "Grid" types any, beside the rows "[...todos]"');
    // (cellRenderer, which AG Grid types any, too.)
    expect(said(30)).toContain('Cannot tell which fields "Grid" reads on "[...todos]": "columns" may hold functions it calls with the data (valueGetter, cellRenderer)');
    expect(said(55)).toContain('"OtherCell" is a function of another module, given as "cellRenderer" to "Grid"');
    expect(said(55)).toContain('Write it in this module (cellRenderer: (...) => ...)');
    expect(said(70)).toContain('"untypedColumns" is a list of another module handed to "Grid" with the rows of "[...todos]", and its function');
  });

  it('selects what a cell function given `{ row }` reads, where the library types its columns with NoInfer (react-data-grid, Shopify trial F2b)', () => {
    // Was: the const form selected nothing and said nothing, and the inline forms were TACTIQL1001 ("receive the data as a
    // parameter"): a function written in the element gets `NoInfer<Todo>`, which was not taken for a Todo, and a const
    // handed to a prop of a package's component was taken for a list the component may write.
    const docs = documents('dataGrid.tsx');
    const fields = (name: string) => docs[`dataGrid_${name}Query`]!.replace(/^query \w+|__typename|todos_\w+:|todos\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    expect(Object.fromEntries(exported('dataGrid.tsx').map((name) => [name, fields(name)]))).toEqual({
      Held: '{ { done text } }', Inline: '{ { text } }', InlineProps: '{ { author { name } } }',
    });
    // A row returned whole: TACTIQL1001 names the library and plain rows. Another module's columns are followed, and
    // TACTIQL1055 says what of their functions is not (`registryHandedOut`); one whose function hands a row on is that one
    // TACTIQL1055 at its name here (was: also a TACTIQL1001 placed in this module's text at the other module's position).
    expect(errors('dataGridErrors.tsx')).toEqual(['9:84 TACTIQL1001', '15:29 TACTIQL1055', '22:29 TACTIQL1055']);
    expect(compile('dataGridErrors.tsx').operations.find((operation) => operation.name === 'dataGridErrors_ImportedQuery')!.document).toMatch(/\btext\b/);
    expect(compile('dataGridErrors.tsx').diagnostics[0]!.message)
      .toContain('"row" is an item of "todos" that "DataGrid" calls "({ row }) => row" with, handed on here where the compiler does not follow it');
    // Not "receive the data as a parameter" (Shopify trial F4): the function has it as one; the fix is plain rows.
    expect(compile('dataGridErrors.tsx').diagnostics[0]!.message).toContain('or give the library plain rows made from the query\'s data (the guide\'s "Tables" section).');
    expect(compile('dataGridErrors.tsx').diagnostics[0]!.recipe).toBe('plain-rows');
  });

  it("says a list is changed where a component or function of another module adds to it, from that module's text", () => {
    // The props parameter of ColumnAdder (propUse) and the parameter of addColumn (unreadUse's `through`) are another
    // module's: their references are asked in that file, and what is done there decides what is said here. With no push
    // there, both pages select text.
    expect(errors('columnsChangedElsewhere.tsx')).toEqual(['10:34 TACTIQL1055', '10:64 TACTIQL1352', '15:13 TACTIQL1055', '16:29 TACTIQL1352']);
    // Each message says what the other module does (it adds to the list), not that it calls the list's functions: it
    // does not, and the compiler only knows that their type lets it.
    const failure = (line: number) => failures(compile('columnsChangedElsewhere.tsx').diagnostics).find((diagnostic) => diagnostic.line === line)!;
    expect(failure(10).message).toMatch(/^Cannot see which functions "changed" holds: "ColumnAdder" may call the "renderCell" of its items with schema data, .* but "changed" is changed at columnsChangedElsewhereParts\.tsx:7:3 \(`props\.columns\.push\(/);
    expect(failure(15).message).toMatch(/^Cannot see which functions "added" holds: "addColumn" may call the "renderCell" of its items with schema data, .* but "added" is changed at columnsChangedElsewhereParts\.tsx:11:3 \(`columns\.push\(/);
    expect([failure(10).recipe, failure(15).recipe]).toEqual(['write-holder-out', 'write-holder-out']);
  });

  it('walks rows and columns handed to a library in a spread as if written as props or arguments, and says a spread it cannot read', () => {
    // Was: nothing selected and nothing said for each, the function component's and the class component's alike.
    const fields = (file: string, operation: string) => [...new Set(documents(file)[operation]!
      .replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+|fragment \w+ on \w+|\.\.\.\s*\w+/g, '').match(/\b[a-z]\w*\b/g) ?? [])]
      .filter((field) => field !== 'on').sort();
    expect(errors('gridSpreads.tsx')).toEqual([]);
    expect(Object.fromEntries(exported('gridSpreads.tsx').map((name) => [name, fields('gridSpreads.tsx', `gridSpreads_${name}Query`)]))).toEqual({
      Held: ['text'], HeldFn: ['text'], Literal: ['done'], LiteralFn: ['done'], Columns: ['text'], ColumnsFn: ['text'],
      LaterProp: ['text'], LaterPropFn: ['text'], LaterSpread: ['done'], LaterSpreadFn: ['done'],
      RestUser: ['text'], RestFnUser: ['text'], Options: ['text'], OptionsUser: ['text'], Args: ['done'],
    });
    // The rows a later prop or spread takes the place of select nothing of the columns.
    for (const name of ['LaterProp', 'LaterPropFn', 'LaterSpread', 'LaterSpreadFn']) expect(fields('gridSpreads.tsx', `gridSpreads_${name}Query2`), name).toEqual([]);
    // A parameter of the whole props: TACTIQL1007 at the spread. Columns from a parameter: TACTIQL1352 at them, the rows in
    // the rest followed. A parameter spread as a library's arguments: TACTIQL1007 at it, with the arguments one by one.
    expect(errors('gridSpreadsErrors.tsx')).toEqual(['8:26 TACTIQL1007', '15:34 TACTIQL1007', '24:34 TACTIQL1352', '31:42 TACTIQL1352', '40:20 TACTIQL1007']);
    // Said once for the spread, by the name of the rows, not of the first member that holds data.
    expect(compile('gridSpreadsErrors.tsx').diagnostics[0]!.message).toContain('Cannot see what "props" passes as "rowData" here');
    const args = compile('gridSpreadsErrors.tsx').diagnostics.find((diagnostic) => diagnostic.line === 40)!;
    expect(args.recipe).toBe('arguments-one-by-one');
    expect(args.message).toContain('Cannot see which arguments "args" hands to "sortBy": it holds Todo data');
    expect(args.message).toContain('Pass the arguments one by one (sortBy(args[0], args[1])).');
  });


  it('says schema data a function handed to code out of sight returns where its type lets that code read anything (react-virtualized rowGetter)', () => {
    // Was: silent, nothing selected for what the columns read of the rows (dataKey, a cellRenderer typed any). One TACTIQL1352
    // at each return (a block's two, both sides of a conditional, a module helper's result, a const of the component, a
    // return typed unknown); a cell function annotating the library's any with the row is TACTIQL1001 where it reads it.
    expect(errors('getterTable.tsx')).toEqual(['29:80 TACTIQL1001', '11:67 TACTIQL1352', '15:91 TACTIQL1352', '15:108 TACTIQL1352',
      '19:76 TACTIQL1352', '19:91 TACTIQL1352', '23:67 TACTIQL1352', '28:62 TACTIQL1352', '35:52 TACTIQL1352', '40:14 TACTIQL1352']);
    const indexed = compile('getterTable.tsx').diagnostics.find((diagnostic) => diagnostic.line === 11)!;
    expect(indexed.recipe).toBe('return-the-fields');
    expect(indexed.message).toContain('"todos[index]" is Todo data that "rowGetter" returns to "Table", whose type for it (any) lets it read any field');
    // (Which fields the table reads is not seen: the fix holds <field>, not fields of Todo that would pass for the answer.)
    expect(indexed.message).toContain('Return the fields it needs as a plain object: ({ <field>: todos[index]?.<field> }). Write each field "Table" reads in place of <field>');
    // The fix: a plain object of the fields, which selects them.
    expect(reportedDocuments('getterTable.tsx').getterTable_PlainQuery).toMatch(/\btext\b/);
  });
  it('selects what a function of the module given by name to a package element reads of the rows beside it (react-select getOptionLabel, Option)', () => {
    // Was: silent, nothing selected, for a function declaration at a prop (a const of a function literal was followed).
    expect(errors('optionByName.tsx')).toEqual(['22:53 TACTIQL1018']);
    const docs = reportedDocuments('optionByName.tsx');
    expect(docs.optionByName_LabelQuery).toMatch(/author\s*\{[^}]*\bname\b/);
    expect(docs.optionByName_ComponentQuery).toMatch(/\bdone\b/);
  });
  it('says nothing of props a package hands a function, spread back into an element of the same package (react-select components.Option)', () => {
    // Was: TACTIQL1007 at each spread. Still said into another package's element, which may read anything of the data, and
    // for a function the module renders itself or exports, whose props may be the project's.
    expect(errors('optionBack.tsx')).toEqual(['22:100 TACTIQL1007', '27:33 TACTIQL1007', '34:33 TACTIQL1007']);
    const docs = reportedDocuments('optionBack.tsx');
    expect(docs.optionBack_NamedQuery).toMatch(/author\s*\{[^}]*\bname\b/);
    expect(docs.optionBack_InlineQuery).toMatch(/\bdone\b/);
  });
  it('follows rows a package is given inside objects the code makes around them (react-select grouped options)', () => {
    // Was: TACTIQL1001 at the function's parameter and nothing selected; with nothing beside the groups, silent.
    expect(errors('optionGroups.tsx')).toEqual(['13:33 TACTIQL1352']);
    const bare = compile('optionGroups.tsx').diagnostics.find((diagnostic) => diagnostic.line === 13)!;
    expect(bare.message).toContain('Cannot tell which fields "Select" reads on "todos"');
    expect(bare.message).toContain('todos.map((todo) => ({');
    expect(reportedDocuments('optionGroups.tsx').optionGroups_LabelledQuery).toMatch(/\btext\b/);
  });
  it('says rows a package call consumes at its own type parameter, where nothing names a field and the result does not hold them (papaparse, useForm values)', () => {
    // Was: silent for Csv, Editor, ConstrainedOpen and Handled. Kept (a result that holds the data), Compared (an item beside
    // the rows, a function given them) and Columned (columns that take a row, beside the rows in the same object) stay as they
    // were. Constrained (`T extends { done: boolean }`) is not this rule's: the fields its constraint names are what it reads.
    expect(errors('consumedWhole.tsx').sort()).toEqual(['13:44 TACTIQL1352', '37:26 TACTIQL1352', '44:45 TACTIQL1001', '49:31 TACTIQL1352', '8:27 TACTIQL1352']);
    const csv = compile('consumedWhole.tsx').diagnostics.find((diagnostic) => diagnostic.line === 8)!;
    expect(csv.message).toContain('Cannot tell which fields "unparse" reads on "todos"');
    expect(csv.message).toContain('todos.map((todo) => ({');
    const docs = reportedDocuments('consumedWhole.tsx');
    expect(docs.consumedWhole_KeptQuery).toMatch(/\bdone\b[^}]*\btext\b/);
    expect(flat(docs.consumedWhole_ComparedQuery!)).toMatch(/author \{ __typename name \}/);
  });
  it('says rows a package class takes when nothing it gives back holds them, and stays quiet where a member, a method or a callback gives them back', () => {
    // Was: silent for Exported, Renamed, Returned and Printed, with nothing selected: the class's type names the rows'
    // type, which was taken for holding them. Picked (a method returns a row), Held (a public member holds the rows) and
    // Fed (an interface calls back with them) stay as they were.
    expect(errors('classCarries.tsx').sort()).toEqual(['13:30 TACTIQL1352', '17:30 TACTIQL1352', '22:26 TACTIQL1352', '7:32 TACTIQL1352']);
    const said = compile('classCarries.tsx').diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    expect(said.map((diagnostic) => diagnostic.recipe)).toEqual(['map-to-fields', 'map-to-fields', 'map-to-fields', 'hand-the-fields']);
    expect(said[1]!.message).toContain('Cannot tell which fields "Export" reads on "todos"');
    const docs = reportedDocuments('classCarries.tsx');
    expect(flat(docs.classCarries_PickedQuery!)).toMatch(/todos \{ __typename text \}/);
    expect(flat(docs.classCarries_HeldQuery!)).toMatch(/todos \{ __typename done \}/);
    expect(flat(docs.classCarries_FedQuery!)).toMatch(/todos \{ __typename text \}/);
    // An optional method, an optional member and a getter give the rows back as a required one does (OptionalPicked was
    // said: TypeFacts.heldTypes asked an optional method, typed with undefined beside it, for no signatures).
    expect(flat(docs.classCarries_OptionalPickedQuery!)).toMatch(/todos \{ __typename text \}/);
    expect(flat(docs.classCarries_OptionalHeldQuery!)).toMatch(/todos \{ __typename done \}/);
    expect(flat(docs.classCarries_GetterPickedQuery!)).toMatch(/todos \{ __typename text \}/);
  });
  it('stays quiet where a test asserts on rows (vitest, Jest, chai, node\'s assert), and says the same shapes from another package', () => {
    // An assertion compares what is there and asks for nothing more: one that compares the whole value cannot hide a
    // missing field, as a field the expected value has and the fetched one lacks fails it out loud, in the test. That holds
    // at a type parameter (`expect<T>(actual: T)`) and at a parameter typed any or unknown (chai's `expect(val: any)`,
    // node's `deepEqual(actual: unknown)`). Another package's `record(todo)` and `keepAny(todo)` are said.
    expect(errors('assertionsQuiet.tsx').sort()).toEqual(['43:10 TACTIQL1352', '49:11 TACTIQL1352']);
    const said = compile('assertionsQuiet.tsx').diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    expect(said.find((diagnostic) => diagnostic.line === 43)!.message).toContain('Cannot tell which fields "record" reads on "todo"');
    expect(said.find((diagnostic) => diagnostic.line === 49)!.message).toContain('handed to "keepAny" as its parameter "value", typed any');
  });
  it('selects what a row component reads of what a list hands it through its own type parameter (react-window 2 rowComponent and rowProps)', () => {
    // Was: TACTIQL1352 at the list for Declared, FromConst, Renamed, TwoLists, Mixed, Height, Remote and Blank, and
    // nothing selected: the members of `rowProps` reach the row component only through the list's type parameter, which
    // its declared props do not name. Packaged (the package's own row component) is still said. Inline and the height
    // function read the members of `rowProps` too, as an object the code made (see madeLists.tsx).
    expect(errors('rowWindow.tsx').sort()).toEqual(['74:30 TACTIQL1352']);
    const docs = reportedDocuments('rowWindow.tsx');
    const reads = (query: string, fragment: string, fields: string) =>
      expect(flat(docs[`rowWindow_${query}Query`]!)).toContain(`fragment ${fragment} on Todo { __typename ${fields} }`);
    reads('Declared', 'rowWindow_TextRow_todos', 'text');
    reads('FromConst', 'rowWindow_TextRow_todos', 'text');
    reads('Renamed', 'rowWindow_ItemRow_items', 'text');
    // Two lists of one type: each member's own reads (`open` text, `closed` done).
    reads('TwoLists', 'rowWindow_PairRow_open', 'text');
    expect(flat(docs.rowWindow_TwoListsQuery2!)).toContain('fragment rowWindow_PairRow_closed on Todo { __typename done }');
    reads('Mixed', 'rowWindow_LabelRow_todos', 'note');
    reads('Height', 'rowWindow_TextRow_todos', 'text');
    expect(flat(docs.rowWindow_HeightQuery!)).toMatch(/todos \{ __typename tags \.\.\.rowWindow_TextRow_todos \}/);
    expect(flat(docs.rowWindow_InlineQuery!)).toMatch(/todos \{ __typename author \{ __typename name \} \}/);
    reads('Remote', 'rowWindowParts_RemoteRow_todos', 'author { __typename id }');
    // A const of a function literal was followed already, by its value.
    expect(flat(docs.rowWindow_ArrowQuery!)).toMatch(/todos \{ __typename done \}/);
    // A row component that reads nothing of the rows: nothing to fetch, nothing said.
    expect(flat(docs.rowWindow_BlankQuery!)).toMatch(/todos \{ __typename \}/);
  });
  it('follows a list in an object the code made into a function given it: a const only placed in a list, a package callback given the object beside it', () => {
    // Was: TACTIQL1001 at each read in ConstObject, ConstRenamed, ConstMember, ConstLooped, TwoConsts, Mixed, the four Row
    // forms and Groups, with nothing selected: an element of a list counted as an object the code made only where written
    // there, and a package's callback given such an object beside it matched its members by type against data of its own,
    // of which it has none. Written to, handed on or assigned through an alias (Assigned, Assign, Handed, Aliased,
    // RowAssigned), the object counts as one from elsewhere and the reads stay said, never selected for the literal's
    // value alone; so are a list from a parameter, a member from a spread, one under a computed key and a `let`.
    expect(errors('madeLists.tsx').sort()).toEqual(['100:69 TACTIQL1001', '104:62 TACTIQL1001', '108:61 TACTIQL1001', '112:15 TACTIQL1001', '113:59 TACTIQL1001', '119:59 TACTIQL1001', '71:15 TACTIQL1007',
      // (78:31: Object.assign onto it, as the assignment of its property at 71:15.)
      '72:59 TACTIQL1001', '78:31 TACTIQL1007', '79:59 TACTIQL1001', '84:8 TACTIQL1352', '85:59 TACTIQL1001', '92:17 TACTIQL1007', '93:59 TACTIQL1001', '99:20 TACTIQL1007']);
    const docs = reportedDocuments('madeLists.tsx');
    const selects = (query: string, fields: string) => expect(flat(docs[`madeLists_${query}`]!)).toContain(fields);
    selects('ConstObjectQuery', 'todos { __typename text }');
    selects('ConstRenamedQuery', 'todos { __typename done }');
    selects('ConstMemberQuery', 'todos { __typename author { __typename name } }');
    selects('ConstLoopedQuery', 'todos { __typename text }');
    // Two consts at one name: each value written there gets the reads.
    selects('TwoConstsQuery', '__typename text }');
    selects('TwoConstsQuery2', '__typename text }');
    selects('MixedQuery', '__typename done }');
    selects('MixedQuery2', '__typename done }');
    selects('RowDestructuredQuery', 'todos { __typename done }');
    selects('RowMappedQuery', 'todos { __typename text }');
    selects('RowPropsQuery', 'todos { __typename author { __typename name } }');
    selects('RowConstQuery', 'todos { __typename text }');
    selects('GroupsQuery', 'todos { __typename text }');
    // Written to: nothing selected for either value; the reads are said.
    for (const query of ['AssignedQuery', 'AssignedQuery2', 'AssignQuery', 'AssignQuery2', 'HandedQuery', 'AliasedQuery', 'AliasedQuery2', 'RowAssignedQuery', 'RowAssignedQuery2']) {
      expect(flat(docs[`madeLists_${query}`]!), query).toMatch(/\{ __typename \} \}/);
    }
  });
  it('follows lists in objects written in place (sections mapped, looped, spread, Object.entries and Object.values, a tuple)', () => {
    const docs = documents('sectionsInPlace.tsx');
    expect(flat(docs.sectionsInPlace_MappedQuery!)).toMatch(/\{ __typename id text \}/);
    expect(flat(docs.sectionsInPlace_MappedQuery2!)).toMatch(/\{ __typename id text \}/);
    expect(flat(docs.sectionsInPlace_MemberQuery!)).toMatch(/\{ __typename done \}/);
    expect(flat(docs.sectionsInPlace_SingleQuery!)).toMatch(/\{ __typename text \}/);
    expect(flat(docs.sectionsInPlace_LoopedQuery!)).toMatch(/\{ __typename text \}/);
    expect(flat(docs.sectionsInPlace_SpreadQuery!)).toContain('fragment sectionsInPlace_Listed_items on Todo { __typename author { __typename name } id }');
    expect(flat(docs.sectionsInPlace_EntriesQuery2!)).toMatch(/\{ __typename text \}/);
    expect(flat(docs.sectionsInPlace_ValuesQuery!)).toMatch(/\{ __typename done \}/);
    expect(flat(docs.sectionsInPlace_TupleQuery!)).toMatch(/\{ __typename text \}/);
    expect(flat(docs.sectionsInPlace_ConstedQuery!)).toMatch(/\{ __typename text \}/);
  });
  it('selects the fields a map of names to keys beside the rows names (chart.js parsing), and says a field a default key may read', () => {
    // Was: TACTIQL1352 at the chart for every one, and nothing selected: the rows sit in objects the code made, and the walk
    // stopped at them, so `parsing` beside them was never read. Unparsed, Plain and ChartWide are said as before (no map
    // beside the rows); Classes too (a map of other strings, no key place). Defaulted: Sample has a field `x` the map leaves
    // out, which the chart may read by its default key.
    expect(errors('chartParsing.tsx')).toEqual(['24:70 TACTIQL1019', '28:70 TACTIQL1013', '34:21 TACTIQL1352', '38:21 TACTIQL1352', '42:63 TACTIQL1352',
      '48:21 TACTIQL1352', '54:60 TACTIQL1352']);
    const said = compile('chartParsing.tsx').diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    expect(said.find((diagnostic) => diagnostic.line === 54)!.message).toContain('Cannot tell whether "Bar" reads "x" on "samples"');
    const docs = reportedDocuments('chartParsing.tsx');
    expect(flat(docs.chartParsing_ParsedQuery!)).toMatch(/todos \{ __typename done text \}/);
    expect(flat(docs.chartParsing_PathQuery!)).toMatch(/todos \{ __typename author \{ __typename name \} done \}/);
    expect(flat(docs.chartParsing_CalledQuery!)).toMatch(/todos \{ __typename text \}/);
    expect(flat(docs.chartParsing_MisspeltQuery!)).toMatch(/todos \{ __typename done \}/);
    expect(flat(docs.chartParsing_ClassesQuery!)).toMatch(/todos \{ __typename \}/);
    expect(flat(docs.chartParsing_DefaultedQuery!)).toMatch(/samples \{ __typename y \}/);
    expect(flat(docs.chartParsing_CoveredQuery!)).toMatch(/samples \{ __typename x y \}/);
  });
  it('selects the fields a list of names beside the rows names, a key object names, and a path written as a list (papaparse fields, Fuse keys)', () => {
    // Was: Columns TACTIQL1352 (nothing beside the rows named a field) and Weighted silent, nothing selected for either.
    // NamedLater and PathLater (a key object's name known only when the program runs): was silent; said once each, by the
    // rule for strings a package reads the rows by (see `childColumns`).
    expect(errors('keysBeside.tsx')).toEqual(['18:49 TACTIQL1352', '22:49 TACTIQL1352']);
    const said = compile('keysBeside.tsx').diagnostics.filter((diagnostic) => diagnostic.severity === 'error');
    expect(said.map((diagnostic) => diagnostic.recipe)).toEqual(['plain-rows-that-name-the-fields', 'plain-rows-that-name-the-fields']);
    expect(said[1]!.message).toContain(`"['author', field]" is not known until the program runs`);
    const docs = reportedDocuments('keysBeside.tsx');
    expect(docs.keysBeside_ColumnsQuery).toMatch(/\bdone\b[^}]*\btext\b/);
    expect(flat(docs.keysBeside_WeightedQuery!)).toMatch(/author \{ __typename name \}[^}]*\btext\b/);
    // A package's class under another name (`const Search = Finder`): its keys select as by its own name.
    expect(flat(docs.keysBeside_RenamedQuery!)).toMatch(/todos \{ __typename done \}/);
  });
  it('does not take a handler beside the rows for how a package reads them (Formik onSubmit), and does take a function that returns what it shows', () => {
    // Was: Handler silent, with only what onSubmit reads selected. Fields selects what its child names (see `childColumns`).
    expect(errors('handlerBeside.tsx')).toEqual(['8:31 TACTIQL1352']);
    const handler = compile('handlerBeside.tsx').diagnostics.find((diagnostic) => diagnostic.line === 8)!;
    expect(handler.message).toContain('Cannot tell which fields "Form" reads on "todo"');
    expect(handler.message).toContain('{ <field>: todo.<field> }');
    const docs = reportedDocuments('handlerBeside.tsx');
    expect(docs.handlerBeside_FieldsQuery).toMatch(/\bdone\b[^}]*\btext\b/);
    expect(docs.handlerBeside_RenderedQuery).toMatch(/\btext\b/);
  });
  it('reads through a deep mapped type of the data as reads of the data (immer drafts), not through one that makes a stream of each field, and says a snapshot hook keeps it across renders (valtio)', () => {
    // Was: the draft's reads selected nothing (text, author.name), and the snapshot's read said nothing.
    const docs = reportedDocuments('draftReads.tsx');
    expect(flat(docs.draftReads_TrimmedQuery!)).toMatch(/author \{ __typename name \}[^}]*\bdone\b[^}]*\btext\b/);
    expect(errors('draftReads.tsx')).toContain('26:28 TACTIQL1001');
    // A type that makes a stream of each field (a subscription's fixture) is not the data: no fragment for a prop of it.
    expect([...compilerOf('draftReads.tsx').analyze(file('draftReads.tsx'))!.fragments.values()].map((fragment) => fragment.name))
      .not.toContain('draftReads_Streamed_streams');
  });
  it("follows what is read of a package function's result where it gives back its argument's type, and says the data handed to one that does not", () => {
    // One row per function: its errors, or the fields its query selects when it has none.
    const result = compile('passThrough.ts');
    const lines = readFileSync(file('passThrough.ts'), 'utf8').split('\n');
    const starts = exported('passThrough.ts').map((name) => [name, lines.findIndex((line) => line.startsWith(`export function ${name}(`)) + 1] as const);
    const rows = Object.fromEntries(starts.map(([name, start], index) => {
      const end = starts[index + 1]?.[1] ?? lines.length + 1;
      const codes = failures(result.diagnostics).filter((diagnostic) => diagnostic.line >= start && diagnostic.line < end).map((diagnostic) => diagnostic.code);
      const document = result.operations.find((operation) => operation.name === `passThrough_${name}Query`)?.document ?? '';
      return [name, codes.length > 0 ? codes.join(' ') : flat(document).match(/todos\([^)]*\) \{ ([^}]*) \}/)?.[1]];
    }));
    expect(rows).toEqual({
      KeptObject: '__typename text',
      KeptRecordAny: '__typename text',
      // The row the generated types' aliases changed: TACTIQL1352 when they were interfaces.
      KeptRecordUnknown: '__typename text',
      SavedObject: 'TACTIQL1352',
      HashedObject: 'TACTIQL1352',
    });
  });
  it("follows what a function reads of a schema object inside a prop typed with some of a schema type's fields, and says what to type where the type is all there is", async () => {
    // Was: each component (as written, memo, forwardRef, Omit, Partial, Readonly, an interface extending a Pick, the object
    // field a list, read two deep, handed on to a child or a package) and the parameter's object TACTIQL1001 at
    // `todo.author` and TACTIQL1007 at the element, `author` selected empty. The parameter and the hook were followed.
    expect(errors('pickedProps.tsx')).toEqual([]);
    // (Text between two expressions in JSX that is only a space is dropped, as the run renders it.)
    const rendered: Record<string, string> = {
      Prop: 'todo 1user 1', Param: 'todo 1user 1', Hook: 'todo 1user 1', Memoized: 'todo 1user 1', Forwarded: 'todo 1user 1',
      Omitted: 'todo 1user 1', Partly: 'todo 1user 1', Frozen: 'todo 1user 1', Extended: 'todo 1user 1', Listed: 'user 1todo 1',
      Deep: 'user 1', Child: 'todo 1user 1', Packaged: 'todo 1user 1', RestPassed: 'todo 1user 1', Boxed: 'user 1',
    };
    expect(exported('pickedProps.tsx')).toEqual(Object.keys(rendered));
    // The oracle: each renders with what its query fetched, and a read the query does not fetch throws.
    for (const [fn, value] of Object.entries(rendered)) expect([fn, (await runProgram('pickedProps.tsx', 'pickedProps.tsx', fn)).value]).toEqual([fn, value]);
    // The type states the selection of its other fields: those of the Omit, read or not.
    expect(flat(documents('pickedProps.tsx').pickedProps_RestPassedQuery!)).toMatch(/todos\(limit: 14\) \{ __typename author \{ __typename \.\.\.pickedProps_ShowRest_todo_author \} done id text \}/);
    expect(compile('pickedPropsErrors.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`)).toEqual([
      expect.stringMatching(/^16:27 TACTIQL1001\[type-the-parameter\] Cannot tell where "todo\.author" comes from: "todo" is a parameter of "Row", but it holds the data inside a type of the project's own, .*Type "todo" by the schema type, or by the fields it reads\./),
      '10:38 TACTIQL1007[type-with-fields] Cannot see what reads the User data passed as "todo": "save" is declared without a body the compiler can see. ' +
        '"todo.author" is the whole User there: type it with only the fields read of it, like author: Pick<User, \'<field>\'> with each field it reads ' +
        'in place of <field>, or pass the data to a component or function defined in this project.',
      expect.stringMatching(/^20:21 TACTIQL1007\[type-with-fields\] Cannot see what reads the User data passed as "todo": "Row" does not get a fragment for it: it takes the data inside a type of the project's own, .*"todo\.author" is the whole User there/),
      '29:26 TACTIQL1016[pick-what-is-read] "rest" is passed as "todo", typed Omit<Todo, \'id\'>, which includes "note": note takes arguments, so the query cannot fetch it as a plain field. ' +
        'Type "todo" by the fields "ShowRest" reads, Pick<Todo, ...>, or leave note out as well: Omit<Todo, \'id\' | \'note\'>.',
      // (Of a union's member: no Pick of one of its types, see unionMembers.tsx.)
      expect.stringMatching(/^35:46 TACTIQL1007\[type-each-type\] Cannot see what reads the SearchResult data passed as "result": "keepResult" is declared without a body the compiler can see\. SearchResult can be any of Todo, User/),
      '43:26 TACTIQL1016[pick-what-is-read] "rest" is passed where Omit<Todo, \'author\' | \'comments\' | \'id\'> is expected, which includes "note": note takes arguments, so the query cannot fetch it as a plain field. ' +
        'Type it by the fields read of it, Pick<Todo, ...>, or leave note out as well: Omit<Todo, \'author\' | \'comments\' | \'id\' | \'note\'>.',
    ]);
  });
  it("follows what is read of a prop typed with some of a schema type's fields where the component that gets it hands it on", async () => {
    // Found by the oracle's generated programs. Was, with the prop's object field given a fragment: each compiled with
    // `author { __typename }` and nothing said, so `author.name` was not fetched (Spread: TACTIQL1007 saying "ShowSpread" gets
    // no fragment, though it does); before that, TACTIQL1001 and TACTIQL1007. WholeSpreadAliased (the whole Todo, props spread
    // on to a const naming a wrapped component) selected nothing of what it reads, and said nothing.
    expect(errors('pickedPropsPassedOn.tsx')).toEqual([]);
    const rendered = ['Aliased', 'Labelled', 'Called', 'SpreadAliased', 'Spread', 'WholeSpreadAliased'];
    expect(exported('pickedPropsPassedOn.tsx')).toEqual(rendered);
    // The oracle: each renders with what its query fetched, and a read the query does not fetch throws.
    for (const fn of rendered) expect([fn, (await runProgram('pickedPropsPassedOn.tsx', 'pickedPropsPassedOn.tsx', fn)).value]).toEqual([fn, 'todo 1user 1']);
  });
  it("refuses a prop typed with some of a schema type's fields where its object field is reached by code the compiler does not follow", () => {
    // Found by QA20a. Was, since such a prop's object field got a fragment: each compiled with `author { __typename }` and
    // nothing said, author.name not fetched (the comparator's author.id neither). Before that, refused as now. A library
    // given the prop and a path (a string, an array, after omit, under memo, through a chain after the props are spread),
    // a table's column (a key that is a path, a cell reading the row through a library, an accessor that does): the
    // prop gets no fragment, said where the data is passed (TACTIQL1007). Memo's comparator: its reads (TACTIQL1001); the
    // row it compares keeps its fragment. A class component's field spreading this.props: TACTIQL1001 there. A class
    // component handing the prop from this.props to a component that reads it out of sight: TACTIQL1001 in the class (was
    // nothing, `author { __typename }`, once the prop had no fragment there). A class component handing this.props' data to
    // a library with a path, or to a table whose column key is one: TACTIQL1001 where it is handed (was nothing since such a
    // prop got a fragment, and never refused before: this.props' data typed with some of Todo's fields held no schema data).
    expect(errors('pickedPropsUnfollowed.tsx')).toEqual([
      '81:10 TACTIQL1001', '81:39 TACTIQL1001',
      '17:29 TACTIQL1007', '23:28 TACTIQL1007', '29:30 TACTIQL1007', '35:30 TACTIQL1007', '40:26 TACTIQL1007', '55:25 TACTIQL1007', '65:30 TACTIQL1007', '76:30 TACTIQL1007',
      '93:40 TACTIQL1001', '109:30 TACTIQL1001', '124:34 TACTIQL1001', '138:32 TACTIQL1001', '151:42 TACTIQL1001',
    ]);
    expect(flat(reportedDocuments('pickedPropsUnfollowed.tsx').pickedPropsUnfollowed_PickedComparatorQuery!)).toMatch(/fragment pickedPropsUnfollowed_ComparedRow_todo_author on User \{ __typename name \}/);
  });
  it('follows what a function handed to a generic function of the project returns where the body calls it, as data handed at its type parameter', () => {
    // Found by AN's probes (main 0af00860): each compiled clean, the field missing (text of MadeByKey) or nothing said of a
    // read of every field: what `make()` returns inside the function was no data at all where its type is `T`.
    expect(flat(documents('genericMade.tsx').genericMade_MadeByKeyQuery!)).toMatch(/todos\(limit: 111\) \{ __typename text \}/);
    expect(errors('genericMadeSaid.tsx')).toEqual(['47:29 TACTIQL1351', '51:32 TACTIQL1351', '55:30 TACTIQL1351', '59:29 TACTIQL1351', '63:29 TACTIQL1351',
      '67:18 TACTIQL1352', '72:32 TACTIQL1351', '77:41 TACTIQL1351', '81:30 TACTIQL1351', '85:29 TACTIQL1351', '92:30 TACTIQL1351', '97:24 TACTIQL1351']);
  });
  it('follows schema data handed to a function of the project at a type parameter that names no schema type by what the data is, not by the declared type', () => {
    // Found by AN's probes (main 0af00860): each compiled clean without author.name (without text and done for the pick):
    // the path get reads, the pick, the spread and the awaited value were resolved on T, which has no fields, or on the
    // fields of its bound (`{ id: string }`), also in a class method, a hook, a list or record of T and a component's props.
    const name = 'genericUnbound.tsx';
    const docs = documents(name);
    const fetched = (fn: string) => flat(docs[`genericUnbound_${fn}Query`] ?? '');
    const selects = (fn: string) => (fn === 'UnboundPick'
      ? /\btext\b/.test(fetched(fn)) && /\bdone\b/.test(fetched(fn))
      : /author \{ __typename name \}/.test(fetched(fn)));
    expect(exported(name).filter((fn) => !selects(fn))).toEqual([]);
    expect(exported(name)).toHaveLength(12);
    // Handed on where every field may be read: said, as where the parameter is typed Todo. Taken in a tuple, a Map or a Set
    // of T, which the compiler does not follow into the body: said (was: clean without author.name).
    expect(errors('genericUnboundSent.tsx').map((each) => each.split(' ')[1]).sort()).toEqual(
      ['TACTIQL1007', 'TACTIQL1007', 'TACTIQL1007', 'TACTIQL1351', 'TACTIQL1352', 'TACTIQL1352']);
  });
  it('refuses data whose schema objects a function reads as fragments of their own, handed whole to a package that reads it by a path or a key', () => {
    // Found by AN's probes (main 0af00860): each compiled clean without author.name (without todo.text for the props object):
    // a parameter typed with some of a schema type's fields, or an object holding schema data, gets its members' fragments,
    // and what get, pick or a table's column read below a member was in none. Also where a generic function of the project
    // hands a prop so typed on, said at the prop, and a class component's props so typed (TACTIQL1001). A key that names no
    // such member (`get(row, 'text')`) reads what the type names.
    const name = 'memberPathsHanded.tsx';
    expect(compile(name).diagnostics.filter((d) => d.severity === 'error').map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '13:21 TACTIQL1007[read-by-member]', '16:30 TACTIQL1007[read-by-member]', '19:21 TACTIQL1007[read-by-member]', '22:40 TACTIQL1007[read-by-member]',
      '25:21 TACTIQL1007[read-by-member]', '35:40 TACTIQL1007[read-by-member]', '43:27 TACTIQL1007[read-by-member]', '85:29 TACTIQL1001[function-component]',
    ]);
    // (Reading only fields the type names, the class's twin and `get(row, 'text')` are followed.)
    const docs = reportedDocuments(name);
    expect(flat(docs.memberPathsHanded_MemberPathQuietQuery!)).toMatch(/\btext\b/);
    expect(flat(docs.memberPathsHanded_MemberPathClassTextQuery!)).toMatch(/\bdone\b.*\btext\b/);
  });
  it("refuses a class component's props handed to a function of the project generic in them, given or made by a function it is given", () => {
    // Found by the oracle's generated programs (seed 50, the first). Was: each compiled clean with `todos { __typename }`:
    // the class's props are not followed, and the function's `T` names no field, so nothing read them and nothing was said.
    expect(errors('genericClassProps.tsx')).toEqual(['26:41 TACTIQL1001', '35:35 TACTIQL1001', '40:35 TACTIQL1001']);
  });
  it("refuses such a prop taken out of the props object below a function written above it that hands it on out of sight", () => {
    // Found by AN's probes of group C. Was: each compiled clean with `author { __typename }`, author.name not fetched: the
    // gate looked at a use of the name only once the walk had reached the props taken apart below it.
    expect(errors('pickedPropsAhead.tsx')).toEqual(['16:37 TACTIQL1007', '28:38 TACTIQL1007', '38:38 TACTIQL1007', '48:41 TACTIQL1007']);
  });
  it("refuses memo's comparator reading schema data, and a memo component renamed by a const given a prop it reads out of sight", () => {
    // The comparator, inline, with typed parameters or named, also of memo called by another name: each read (TACTIQL1001),
    // with what to compare instead; one that compares by identity reads nothing. The renamed component: said where the data is passed (TACTIQL1007), naming
    // the call that takes the prop, as for the component by its own name; also where a component hands its own such prop on
    // to it, spread or by name. A class component handing this.props on to a renamed component: TACTIQL1001 in the class.
    // (The last four compiled with nothing said, the renamed component's fragment without author's fields.)
    const diagnostics = compile('memoComparedAliased.tsx').diagnostics.filter((d) => d.severity === 'error');
    expect(diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}]`)).toEqual([
      '12:23 TACTIQL1001[compare-a-prop]', '12:50 TACTIQL1001[compare-a-prop]', '20:37 TACTIQL1001[compare-a-prop]', '20:58 TACTIQL1001[compare-a-prop]',
      '27:10 TACTIQL1001[compare-a-prop]', '27:37 TACTIQL1001[compare-a-prop]', '104:23 TACTIQL1001[compare-a-prop]', '104:50 TACTIQL1001[compare-a-prop]',
      '52:28 TACTIQL1007[read-in-component]', '60:35 TACTIQL1007[read-in-component]', '68:26 TACTIQL1007[read-in-component]', '71:28 TACTIQL1007[read-in-component]', '83:31 TACTIQL1001[function-component]', '91:30 TACTIQL1001[function-component]',
    ]);
    expect(diagnostics[4]!.message).toMatch(/"sameAuthorId" is memo's comparator, which React calls with the props of "ComparedNamedRow"/);
    expect(diagnostics[8]!.message).toMatch(/"AliasedGet" hands "todo" to get\(\) \(memoComparedAliased\.tsx:48:74\), which the compiler does not follow/);
    expect(flat(reportedDocuments('memoComparedAliased.tsx').memoComparedAliased_ComparatorByIdentityQuery!)).toMatch(/fragment memoComparedAliased_ComparedSameRow_todo on Todo \{ __typename text \}/);
  });
  it('checks where an imported component reads the result of a getter passed by this screen', () => {
    const screen = 'getterScreen.tsx';
    const reader = file('getterReader.tsx');
    const compiler = compilerOf(screen);
    const source = readFileSync(reader, 'utf8');
    const problems = () => failures(compiler.check([file(screen)]).diagnostics);
    // Other reads an untraceable field in this module too, but this screen never renders it.
    expect(problems()).toEqual([]);
    expect(failures(compile(screen).diagnostics)).toEqual([]);
    try {
      compiler.update({ overlay: { [reader]: source.replace("get() === get() ? 'same' : 'different'", 'get().author?.name') } });
      expect(problems()).toMatchObject([{ file: reader, line: 8, code: 'TACTIQL1001', recipe: 'pass-as-parameter' }]);
      expect(failures(compile(screen).diagnostics)).toEqual(problems());
      // Now the component forwards the getter to Other. Only its read matters.
      compiler.update({ overlay: { [reader]: source.replace("get() === get() ? 'same' : 'different'", 'Other({ get })') } });
      expect(problems()).toMatchObject([{ file: reader, line: 4, code: 'TACTIQL1001', recipe: 'pass-as-parameter' }]);
      expect(failures(compile(screen).diagnostics)).toEqual(problems());
    } finally {
      compiler.update({ overlay: { [reader]: source } });
    }
    expect(problems()).toEqual([]);
    expect(failures(compile(screen).diagnostics)).toEqual([]);
  }, compileLimit(1));

  it("checks indirect memo comparators at the call, also after editing only the imported comparator", () => {
    const name = 'memoIndirect.tsx';
    const helper = file('memoCompare.ts');
    const original = readFileSync(helper, 'utf8');
    const compiler = compilerOf(name);
    const diagnosticLines = () => failures(compile(name).diagnostics).map((d) => [d.line, d.code, d.recipe]);
    // Import, member, conditional, local alias, unknown function and passing the props whole to a library.
    const expected = (edited = false) => [
      ...[12, 14, 15, 20, 22, 23, ...(edited ? [26] : []), 33, 34].map((line) => [line, 'TACTIQL1001', 'compare-a-prop']),
      [39, 'TACTIQL1055', 'call-directly'], [43, 'TACTIQL1055', 'call-directly'],
      [47, 'TACTIQL1001', 'compare-a-prop'], [48, 'TACTIQL1001', 'compare-a-prop'],
    ];
    expect(diagnosticLines()).toEqual(expected());
    const imported = failures(compile(name).diagnostics)[0]!;
    expect(imported.related?.[0]).toMatchObject({ file: helper, line: 6 });
    expect(imported.message).toMatch(/byAuthor.*Text.*identity/);
    // A check of the screen sees the comparator of the component it uses, but
    // none of the other (broken) wrappers in the same module.
    const screen = 'memoScreen.tsx';
    const screenErrors = () => failures(compiler.check([file(screen)]).diagnostics);
    expect(screenErrors()).toEqual([]);
    const first = compile(screen);
    expect(failures(first.diagnostics)).toEqual([]);
    expect(first.depends.files).toContain(helper);
    try {
      compiler.update({ overlay: { [helper]: original.replace('before.todo === after.todo', 'before.todo.done === after.todo.done') } });
      expect(screenErrors()).toMatchObject([{ file: file(name), line: 26, recipe: 'compare-a-prop' }]);
      expect(failures(compile(screen).diagnostics)).toEqual(screenErrors());
      expect(diagnosticLines()).toEqual(expected(true));
      compiler.update({ overlay: { [helper]: original.replace('return before === after', 'return before.done === after.done') } });
      expect(screenErrors()).toMatchObject([{ file: file(name), line: 49, recipe: 'compare-a-prop' }]);
      expect(failures(compile(screen).diagnostics)).toEqual(screenErrors());
    } finally {
      compiler.update({ overlay: { [helper]: original } });
    }
    expect(diagnosticLines()).toEqual(expected());
    expect(screenErrors()).toEqual([]);
    expect(errors(screen)).toEqual([]);
  });
  it("follows or refuses a prop typed with some of a schema type's fields inside a package's type, a declaration file's, a container's or a library's", async () => {
    // Fixtures for a check that skips the types of libraries, which cannot hold the app's data: each of these holds it,
    // and a check that took one of them for a library's would leave author.name out of the query and say nothing.
    // Followed: a props type of a workspace package linked into node_modules and read through its declarations, an
    // installed package's generic given the app's type, the app's own declaration file, props with a library's
    // HTMLAttributes (an interface that extends them, an intersection with them).
    expect(errors('pickedPropsInTypes.tsx')).toEqual([]);
    const followed = ['Workspace', 'Installed', 'Declared', 'Extending', 'Intersected'];
    expect(exported('pickedPropsInTypes.tsx')).toEqual(followed);
    for (const fn of followed) expect([fn, (await runProgram('pickedPropsInTypes.tsx', 'pickedPropsInTypes.tsx', fn)).value]).toEqual([fn, 'todo 1user 1']);
    // Refused, at the read and where the data is passed (a class component's, at the read): a list, a tuple, a map or a
    // promise of it, a class component's props.
    expect(errors('pickedPropsInTypesRefused.tsx')).toEqual([
      '10:67 TACTIQL1001', '18:29 TACTIQL1001', '27:27 TACTIQL1001', '36:30 TACTIQL1001', '46:28 TACTIQL1001',
      '14:29 TACTIQL1007', '22:25 TACTIQL1007', '31:29 TACTIQL1007', '40:29 TACTIQL1007',
    ]);
    // The workspace package with symlinks kept, so that its declarations' path is under node_modules (tsconfig.symlinks.json).
    const kept = await Compiler.create(resolveConfig({ root: own, schema: 'schema.graphql', tsconfig: 'tsconfig.symlinks.json', backend, keyFields: false }));
    try {
      const result = kept.transform(file('pickedPropsInTypes.tsx'))!;
      expect(failures(result.diagnostics)).toEqual([]);
      const workspace = flat(result.operations.find((operation) => operation.name === 'pickedPropsInTypes_WorkspaceQuery')!.document);
      expect(workspace).toMatch(/author \{ __typename \.\.\.pickedPropsInTypes_WorkspaceCard_todo_author \}.*fragment pickedPropsInTypes_WorkspaceCard_todo_author on User \{ __typename name \}/);
    } finally {
      kept.close();
    }
  });
  it('says of union or interface data handed to code out of sight which types it can be, and follows the two ways out it gives', () => {
    // Was: "the Todo data" (the union's first type) and "the Comment data" (the interface's), each with a Pick of that one
    // type as the fix, which the data is not.
    expect(compile('unionMembers.tsx').diagnostics.map((d) => `${d.line}:${d.column} ${d.code}[${d.recipe}] ${d.message}`)).toEqual([
      '9:38 TACTIQL1007[type-each-type] Cannot see what reads the SearchResult data passed as "result": "keep" is declared without a body the compiler can see. ' +
        'SearchResult can be any of Todo, User: pass it to a component or function defined in this project, or type the parameter with the fields it reads ' +
        "of each, like Pick<Todo, '<field>'> | Pick<User, '<field>'> with each field it reads in place of <field>, or narrow it by __typename where it is " +
        'passed and type the parameter with the ' +
        'fields it reads of that type.',
      expect.stringMatching(/^15:44 TACTIQL1007\[type-each-type\] Cannot see what reads the Node data passed as "node": .*Node can be any of Comment, Todo, User: .*like Pick<Comment, '<field>'> \| Pick<Todo, '<field>'> \| Pick<User, '<field>'> with each field it reads in place of <field>,/),
    ]);
    const documents = reportedDocuments('unionMembers.tsx');
    expect(flat(documents.unionMembers_PickedQuery!)).toMatch(/search\(text: "b"\) \{ __typename \.\.\. on Todo \{ __typename text \} \.\.\. on User \{ __typename name \} \}/);
    expect(flat(documents.unionMembers_NarrowedQuery!)).toMatch(/search\(text: "c"\) \{ __typename \.\.\. on Todo \{ __typename text \} \}/);
  });
  it('follows a key function in a list in an options object, says a deep copy of the values once, and offers only fixes that apply', () => {
    // Was: TACTIQL1001 at the key function's parameter; TACTIQL1016 and TACTIQL1017 beside the TACTIQL1352 for the defaults.
    expect(errors('packageTexts.tsx')).toEqual(['14:53 TACTIQL1352']);
    expect(flat(reportedDocuments('packageTexts.tsx').packageTexts_MatchesQuery!)).toMatch(/author \{ __typename name \}/);
    // A package element with no place that names a field: the fix is plain rows, not fields written out.
    const bare = compile('optionGroups.tsx').diagnostics.find((diagnostic) => diagnostic.line === 13)!;
    expect(bare.message).not.toContain('Name the fields written out');
    expect(bare.message).toContain('Hand it plain rows of the fields it shows: todos.map((todo) => ({');
  });
  it('walks a grid declared as a const typed by its call signatures as a package component, and says a whole-props spread once (MUI X)', () => {
    const docs = documents('wideGrid.tsx');
    const fields = (name: string) => docs[`wideGrid_${name}Query`]!.replace(/^query \w+|__typename|todos_\w+:|todos\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    expect(errors('wideGrid.tsx')).toEqual([]);
    expect(Object.fromEntries(exported('wideGrid.tsx').map((name) => [name, fields(name)]))).toEqual({ Held: '{ { done text } }', Inline: '{ { done } }' });
    expect(errors('wideGridErrors.tsx')).toEqual(['7:30 TACTIQL1007']);
  });

  it('selects what a cell function reads of a row the library types with a type over it (Readonly, Partial, R & {}, Simplify)', () => {
    // Was: nothing, and nothing said, for each mapped one: a mapped type over the row was not taken for the row.
    const docs = documents('libraryMarkers.tsx');
    const fields = (name: string) => docs[`libraryMarkers_${name}Query`]!.replace(/^query \w+|__typename|todos_\w+:|todos\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
    expect(errors('libraryMarkers.tsx')).toEqual([]);
    expect(Object.fromEntries(exported('libraryMarkers.tsx').map((name) => [name, fields(name)]))).toEqual({
      Readonly: '{ { text } }', Partial: '{ { done } }', Empty: '{ { text } }', Simplify: '{ { done } }', Picked: '{ { text } }', Masked: '{ { text } }',
    });
  });

  it('selects what lodash names of schema data on its published types, by the shape of its declarations, and a record of it is not data (Vendure trial, Dec 12)', () => {
    // Was (the trial on @types/lodash 4.17 and @types/lodash-es 4.17): `sumBy`, `maxBy`, `uniqBy`, `_(xs).sortBy(...)` and
    // `chain(xs)` selected nothing for the key they name, `filter(xs, shape)` with a shape not written in place neither,
    // `iteratee('text')` was taken to read nothing, and `Object.keys(keyBy(xs, 'text'))` and the entries of a `groupBy` were
    // TACTIQL1351 (a record whose values are the data was taken for the data).
    const fields = (file: string, prefix: string) => {
      const docs = documents(file);
      return Object.fromEntries(exported(file).map((name) => [name, [...new Set(docs[`${prefix}_${name}Query`]!
        .replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+|fragment \w+ on \w+|\.\.\.\s*\w+/g, '').match(/\b[a-z]\w*\b/g))]
        .filter((field) => field !== 'id' && field !== 'on').sort()]));
    };
    expect(errors('lodashForms.ts')).toEqual([]);
    expect(fields('lodashForms.ts', 'lodashForms')).toEqual({
      SortBy: ['text'], OrderBy: ['done'], UniqBy: ['text'], MapKey: ['text'], GetPath: ['author', 'name'], PickStringified: ['done'],
      SumBy: ['done'], MaxBy: ['text'], FilterShape: ['done'], FindPair: ['text'], KeyByKeys: ['text'], Predicates: ['done', 'text'],
      ByKey: ['done', 'text'], Paths: ['author', 'done', 'name', 'text'], Wrapped: ['text'], Chained: ['done'], GroupedEntries: ['done', 'text'],
      PickChecked: ['done'],
    });
    expect(errors('lodashEsForms.tsx')).toEqual([]);
    expect(fields('lodashEsForms.tsx', 'lodashEsForms')).toEqual({
      SortBy: ['text'], OrderBy: ['done'], KeyByKeys: ['text'], Grouped: ['author', 'name', 'text'], Counted: ['done'], Parted: ['done', 'text'],
      KeyedValues: ['tags', 'text'], ObjectGroupBy: ['done', 'text'], MapGroupBy: ['done', 'text'], Reduced: ['done', 'text'],
    });
    // A key not known until run time (TACTIQL1013), an iteratee another call makes (TACTIQL1055), a parameter that admits any
    // key (TACTIQL1352), and what `omit` leaves, or a `pick` of data that may be null (typed as an omit's result), handed to
    // JSON.stringify (TACTIQL1351).
    expect(errors('lodashFormsErrors.ts')).toEqual(['6:51 TACTIQL1013', '11:51 TACTIQL1055', '15:48 TACTIQL1055', '19:51 TACTIQL1055', '24:18 TACTIQL1352',
      '28:20 TACTIQL1352', '32:24 TACTIQL1352', '38:25 TACTIQL1351', '42:25 TACTIQL1351', '48:25 TACTIQL1351']);
    expect(exported('lodashFormsErrors.ts')).toHaveLength(10);
    // A pick of data that may be null held in a name: the help says to check it first (as PickChecked does).
    expect(compile('lodashFormsErrors.ts').diagnostics.find((diagnostic) => diagnostic.line === 48)!.message)
      .toContain('"todo" may be null, and pick() of data that may be null is typed with every field of it. Check it first, and what it gives has only the fields it names: todo && JSON.stringify(pick(todo, [\'done\'])).');
    // What omit leaves: the fix names fields it has (not `text`).
    expect(compile('lodashFormsErrors.ts').diagnostics.find((diagnostic) => diagnostic.line === 38)!.message).not.toMatch(/\.text\b/);
    // lodash/fp's curried forms: the call that makes the function names the keys, and the alias it returns passes its
    // type parameter on to the data's (`LodashSortBy1x1<T>`). Made where the data is not (another module) or composed
    // (`flow`, `compose`): TACTIQL1013, naming the function or the keys and the forms that hand keys and data to one call.
    expect(errors('lodashFp.ts')).toEqual([]);
    expect(fields('lodashFp.ts', 'lodashFp')).toEqual({
      Curried: ['text'], BothAtOnce: ['done'], Held: ['text'], Filtered: ['done'], Mapped: ['text'],
    });
    expect(errors('lodashFpErrors.ts')).toEqual(['7:74 TACTIQL1001', '7:84 TACTIQL1013', '12:17 TACTIQL1013', '16:58 TACTIQL1013']);
    const fpMessages = compile('lodashFpErrors.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(fpMessages[1]).toContain("the keys its steps name ('text') meet the data only when the composed function runs");
    expect(fpMessages[1]).toContain("fp.sortBy('text', startQuery().todos({ limit: 2 })), or use lodash's own form, sortBy(startQuery().todos({ limit: 2 }), 'text')");
    expect(fpMessages[2]).toContain('"byDone" reads on "startQuery().todos({ limit: 2 })": it is a function made in "./lodashFpSorter"');
    expect(fpMessages[3]).toContain("fp.sortBy('done', startQuery().todos({ limit: 2 }))");
    // recharts 3 (a copy of its declarations, held to the package by rechartsTypes.test.ts): an element's keys typed by
    // its own `DataPointType` name fields of the data handed to it; children's keys are typed apart from the chart's
    // data, so TACTIQL1352 names each (was TACTIQL1055, "Cannot see which components <BarChart> may render", naming none).
    expect(errors('rechartsCharts.tsx')).toEqual([]);
    expect(fields('rechartsCharts.tsx', 'rechartsCharts')).toEqual({ PieOfTodos: ['done', 'text'], BarOfTodos: ['tags'], Rows: ['done', 'text'] });
    // Children's keys written as strings select (childColumns.tsx, below), and so does a key that is a function the chart
    // calls with each row, its parameter typed as one (annotatedRows.tsx; was TACTIQL1352 with a TACTIQL1001 at the read).
    expect(errors('rechartsChartsErrors.tsx')).toEqual(['17:21 TACTIQL1352']);
    const keyFunction = reportedDocuments('rechartsChartsErrors.tsx').rechartsChartsErrors_KeyFunctionQuery!;
    expect([...new Set(keyFunction.replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+/g, '').match(/\b[a-z]\w*\b/g))].filter((field) => field !== 'id')).toEqual(['tags']);
  });

  it('says a column helper\'s function that reads the row by lodash\'s get with a path, naming the path, with plain rows that keep it (QA20a)', () => {
    // Was: nothing said, `todos { __typename }`, for a string path (a list of keys was said, at 23:47). One cause, the
    // helper's functions: one diagnostic, the others related.
    expect(errors('columnHelperGets.tsx')).toEqual(['11:47 TACTIQL1001']);
    const said = compile('columnHelperGets.tsx').diagnostics.find((diagnostic) => diagnostic.line === 11)!;
    expect((said.related ?? []).map((related) => related.line)).toEqual([17, 23]);
    expect(said.message).toContain('The function handed to "v8.accessor" reads "author.name" of a Todo');
    // The plain row keeps the path where get reads it: `get(row, 'author.name')` finds it there.
    expect(said.message).toContain('const rows = todos.map((row) => ({ id: row.id, author: row.author && { name: row.author.name } }))');
  });

  it('says data handed to a lodash wrapper whose methods it does not all follow: a path, a wrapper of other data, one kept in a name (QA20a)', () => {
    // Was (from the first lodash following, Dec 11): no diagnostic, and the query left out what the methods read.
    // One TACTIQL1352 at the data of each export; lodashForms.ts's Wrapped and Chained, whose methods are all followed, stay
    // quiet (the lodash forms test above).
    expect(errors('lodashWrappers.ts')).toEqual(['13:19 TACTIQL1352', '18:25 TACTIQL1352', '23:23 TACTIQL1352', '29:25 TACTIQL1352',
      '35:25 TACTIQL1352', '40:27 TACTIQL1352', '45:34 TACTIQL1352']);
    expect(exported('lodashWrappers.ts')).toHaveLength(7);
    const said = compile('lodashWrappers.ts').diagnostics;
    const at = (line: number) => said.find((diagnostic) => diagnostic.line === line)!;
    // The fix reads what the program read: the same path, on the data, as the module reaches the function.
    expect(at(18).message).toContain('Call "_.get" on "todo" itself, which the compiler follows: _.get(todo, \'author.name\')');
    expect(at(23).message).toContain('get(todo, \'author.name\')');
    expect(at(29).message).toContain('"get" is called on what "get" gave back');
    // Kept: said for the method that names fields there. One kept whose methods name none (`todos.head()`, the 1001 recipe
    // return-what-is-read) and a package's object filled and read through its methods (libraryFills.ts) stay as they were.
    expect(at(40).message).toContain('it is kept where the compiler does not follow what its methods name ("wrapped.map(\'text\')")');
    expect(at(18).recipe).toBe('call-on-the-data');
  });

  it('gives a fix for data handed to a library that keeps the paths the code names around the call, and null where the data has null (QA20a, C)', () => {
    // Was two of the type's fields (`{ text: todo.text, done: todo.done }`), with which the program read undefined. The paths
    // are the keys in the call, in the call that made its function, and what is read of what it gives back.
    expect(errors('lodashFixTexts.ts')).toEqual(['10:23 TACTIQL1352', '15:36 TACTIQL1352', '19:20 TACTIQL1352', '23:32 TACTIQL1352',
      '34:39 TACTIQL1352', '40:22 TACTIQL1352', '28:32 TACTIQL1352', '28:32 TACTIQL1351']);
    const said = compile('lodashFixTexts.ts').diagnostics;
    const fix = (line: number, code = 'TACTIQL1352') => said.find((diagnostic) => diagnostic.line === line && diagnostic.code === code)!.message;
    const author = 'author: todo.author && { name: todo.author.name }';
    for (const line of [10, 15, 40]) expect(fix(line)).toContain(`as a plain object: { ${author} }.`);
    for (const line of [19, 23]) expect(fix(line)).toContain(`as plain rows: startQuery().todos({ limit: 2 }).map((todo) => ({ ${author} })).`);
    expect(fix(28)).toContain(`read of the copy as a plain object: { ${author} }.`);
    // The other reading of the same data keeps the call as written: what it is handed besides stays.
    expect(fix(28, 'TACTIQL1351')).toContain(`Name the fields: _.omitBy({ ${author} }, (_value, key) => key === 'done').`);
    // Made of the data by another call, whose result is typed by the fields' types: the plain object goes in where the data does.
    expect(fix(34)).toContain(`fp.omitBy((value) => typeof value === 'boolean', { ${author} })`);
  });

  it('gives a fix that fits the program for rows typed with part of a type, a replacer, a box and a list typed by the project (QA20a, C)', () => {
    expect(errors('fixTexts.tsx')).toEqual(['10:49 TACTIQL1001', '30:17 TACTIQL1001', '41:37 TACTIQL1001', '17:38 TACTIQL1007', '34:47 TACTIQL1007',
      '45:39 TACTIQL1007', '23:25 TACTIQL1351']);
    const said = compile('fixTexts.tsx').diagnostics;
    const at = (line: number) => said.find((diagnostic) => diagnostic.line === line)!;
    // Rows typed `Pick<Todo, ...>` through an alias, read in a column helper's function: plain rows of Todo that keep the path
    // and its null (was "read it from a parameter", which `row` is).
    expect(at(10).recipe).toBe('plain-rows');
    expect(at(10).message).toContain('reads "author.name" of a Todo');
    expect(at(10).message).toContain('author: row.author && { name: row.author.name }');
    // The call as written, the data a plain object of what the replacer names (was `{ id: row.author.id, ... }`, a type error).
    expect(at(23).message).toContain("Name the fields: JSON.stringify(row.author && { name: row.author.name }, ['name']).");
    // A property named `value` of the project's own type is no ref (was "keeps its value across renders"), and an item of a
    // list typed by the project names the list's parameter (was "read it from a parameter", which `item` is).
    expect(at(30).recipe).toBe('type-the-parameter');
    expect(at(30).message).not.toContain('across renders');
    expect(at(41).recipe).toBe('type-the-parameter');
    expect(at(41).message).toContain('"items" is a parameter of "FixListItems"');
  });

  it('selects the fields a package element given rows and its children name, once everything handed to them is accounted for (children as columns)', () => {
    // Was TACTIQL1352 for each (recharts' `<XAxis dataKey="text">` in a `<BarChart data>`, PrimeReact's `<Column field>` in a
    // `<DataTable value>`). Each prop is told by its type and value, never by its name (children-columns.ts, rules 1-8).
    const fields = (file: string, prefix: string) => {
      const docs = documents(file);
      return Object.fromEntries(exported(file).map((name) => [name, [...new Set(docs[`${prefix}_${name}Query`]!
        .replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+/g, '').match(/\b[a-z]\w*\b/g))].filter((field) => field !== 'id').sort()]));
    };
    expect(errors('childColumns.tsx')).toEqual([]);
    expect(fields('childColumns.tsx', 'childColumns')).toEqual({
      ChartOfTodos: ['done', 'text'], TableOfTodos: ['author', 'name', 'text'], TableProps: ['author', 'done', 'name', 'text'], SortByUnion: ['done', 'text'],
      Filtered: ['author', 'done', 'name', 'text'], Inert: ['text'], Functions: ['text'], DomProps: ['text'], MappedColumns: ['done', 'text'],
      MappedSeries: ['done', 'tags'],
    });
    // A key known only when the program runs: TACTIQL1013 at it. Anything else not accounted for keeps the table's
    // TACTIQL1352, which names it: a string known only at run time at a prop that is no key, a list or object handed in,
    // a function that reads a row, a spread it cannot read, a component of this project among the columns.
    expect(errors('childColumnsErrors.tsx')).toEqual(['10:22 TACTIQL1013', '16:86 TACTIQL1013', '23:23 TACTIQL1352', '32:23 TACTIQL1352', '41:23 TACTIQL1352',
      '50:23 TACTIQL1352', '59:23 TACTIQL1352', '68:23 TACTIQL1352', '76:28 TACTIQL1352', '85:23 TACTIQL1352']);
    const said = (line: number) => compile('childColumnsErrors.tsx').diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
    expect(said(10)).toContain('<Column field={name}> names one by a value not known until the program runs');
    expect(said(23)).toContain('and <DataTable sortField={by}> may name a field by a value known only when the program runs');
    expect(said(50)).toContain('and <Column body={(row) => row.tags.length}> is a function it calls with a row');
    // Its parameter left untyped, typed any by the library: said in one line (the event of line 59 is typed).
    expect(said(50)).toContain('Its parameter "row" has no type, so the library types it any and nothing ties it to these rows.');
    expect(said(59)).not.toContain('has no type');
    expect(said(59)).toContain('and <DataTable onRowClick={(event) => console.log(event.data.text)}> is a function it calls with a row');
    expect(said(76)).toContain('and <Column {...column}> hands it props the compiler cannot read');
    expect(said(85)).toContain('and <DoneColumn> is a component of this project the library may hand rows to');
  });

  it('takes a string or an element at a prop that also takes a function of the rows for what is shown, no key', () => {
    // Was TACTIQL1013 at PrimeReact's `footer={`In total there are ${n} issues.`}` (and nothing selected), and a field
    // selected for `footer="done"`: `ReactNode | ((options: Options<TValue>) => ReactNode)` holds a string beside a function
    // the table calls with the rows' type in it, which was taken for a name of a field (as lodash's `iteratee?: string`).
    expect(errors('renderedSlot.tsx')).toEqual([]);
    const docs = documents('renderedSlot.tsx');
    expect(Object.fromEntries(exported('renderedSlot.tsx').map((name) => [name, /\{ __typename ([^{}]*?) \}/.exec(docs[`renderedSlot_${name}Query`]!.replace(/\s+/g, ' '))?.[1]])))
      .toEqual({ FooterTemplate: 'text', FooterConst: 'text', HeaderElement: 'text', HeaderConst: 'text', FooterEither: 'text' });
  });

  it('follows a function handed to a package element or its children as called with a row where the app types its parameter as one', () => {
    // Was TACTIQL1352 at the table, with TACTIQL1001 at each read of the parameter: PrimeReact types `body`'s row any, so
    // nothing but the app's annotation ties it to the rows.
    expect(errors('annotatedRows.tsx')).toEqual([]);
    const docs = documents('annotatedRows.tsx');
    expect(Object.fromEntries(exported('annotatedRows.tsx').map((name) => [name, docs[`annotatedRows_${name}Query`]!.replace(/\s+/g, ' ').trim().replace(/^.*?\{ __typename /, '').replace(/ \} \}$/, '')])))
      .toEqual({ Body: 'tags text', BodyConst: 'done text', BodyPicked: 'done text', RowEvent: 'author { __typename name } text', ChartKey: 'tags' });
    // Left untyped, typed so no row fits, typed unknown: the table's TACTIQL1352 names it; untyped and reading a field of
    // the rows, it says to type it as a row (`type-the-row`).
    const result = compile('annotatedRowsErrors.tsx');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`))
      .toEqual(['20:54 TACTIQL1001', '9:23 TACTIQL1352', '18:23 TACTIQL1352', '27:23 TACTIQL1352']);
    const untyped = result.diagnostics.find((diagnostic) => diagnostic.line === 9)!;
    expect(untyped.recipe).toBe('type-the-row');
    expect(untyped.message).toContain('Type it as a row, (todo: Todo) => todo.tags.length, and what it reads is selected; or hand it plain rows');
    expect(result.diagnostics.find((diagnostic) => diagnostic.line === 18)!.message).toContain('and <Column body={(board: Board) => board.name}> is a function it calls with a row');
    // Beside a label known only at run time (libraryKeysLabels.tsx), each rule says what it says alone: the label at a
    // member typed plain string is TACTIQL1352, and what the typed function reads is selected.
    expect(errors('annotatedRowsLabels.tsx')).toEqual(['10:100 TACTIQL1352', '13:77 TACTIQL1352']);
    const labelled = reportedDocuments('annotatedRowsLabels.tsx');
    expect(Object.fromEntries(exported('annotatedRowsLabels.tsx').map((name) => [name, [...new Set(labelled[`annotatedRowsLabels_${name}Query`]!
      .replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+/g, '').match(/\b[a-z]\w*\b/g))].sort()])))
      .toEqual({ GridTyped: ['done', 'text'], SortTyped: ['done', 'id', 'text'], GridWritten: ['tags', 'text'], TableTyped: ['tags', 'text'] });
  });

  it('takes what a library hands a function as a value where it is only formatted or handed to a built-in that converts it', () => {
    // Was TACTIQL1352 at the chart for each: recharts types a tick formatter's value any, and `v.toFixed(1)` or
    // `new Date(v)` was taken to read into a row. On a row, a member no field is named by is undefined: no field is missed.
    expect(errors('tickValues.tsx')).toEqual([]);
    const docs = documents('tickValues.tsx');
    expect(Object.fromEntries(exported('tickValues.tsx').map((name) => [name, docs[`tickValues_${name}Query`]!.replace(/\s+/g, ' ').trim().replace(/^.*?\{ __typename /, '').replace(/ \} \}$/, '')])))
      .toEqual({ ToFixed: 'done text', DateString: 'done text', Formatted: 'done text', RowDate: 'done text' });
    // A field named on the value (`new Date(todo.text)`, untyped: type it as a row), a member that hands it or its keys
    // back, a key in brackets, a function handed to a member, a function that is no built-in: read, and said.
    const result = compile('tickValuesErrors.tsx');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`))
      .toEqual(['11:21 TACTIQL1352', '18:21 TACTIQL1352', '25:21 TACTIQL1352', '32:21 TACTIQL1352', '39:21 TACTIQL1352']);
    expect(result.diagnostics.find((diagnostic) => diagnostic.line === 11)!.recipe).toBe('type-the-row');
  });

  it('looks for a row a component of the project handed to a chart may be given only in the props it destructures where it is declared', () => {
    // Was TACTIQL1352 for each: every prop of the tooltip's type looked into, `content` (an element of unknown props) among them.
    expect(errors('childColumnsTooltip.tsx')).toEqual([]);
    const docs = documents('childColumnsTooltip.tsx');
    expect(exported('childColumnsTooltip.tsx').filter((fn) => !/\btext\b/.test(docs[`childColumnsTooltip_${fn}Query`] ?? ''))).toEqual([]);
    expect(exported('childColumnsTooltip.tsx')).toEqual(['NamesActive', 'NamesActiveDefault', 'MemoNamesActive']);
    // A prop it names that can hold a row (`payload`, defaulted, handed on), or props looked into whole: by name, with a
    // rest element or `arguments`, a class, `forwardRef(...)`, a wrapper of this project. Each named in the chart's 1352.
    const result = compile('childColumnsTooltipErrors.tsx');
    expect(failures(result.diagnostics).map((diagnostic) => `${diagnostic.line} ${diagnostic.code}`)).toEqual(['17 TACTIQL1352', '23 TACTIQL1352',
      '34 TACTIQL1352', '41 TACTIQL1352', '50 TACTIQL1352', '58 TACTIQL1352', '67 TACTIQL1352', '77 TACTIQL1352', '85 TACTIQL1352', '91 TACTIQL1352',
      '100 TACTIQL1352']);
    const tags = ['Payload', 'PayloadDefault', 'HandsOn', 'Tracks', 'ByName', 'Rest', 'Args', 'Classed', 'MemoPayload', 'Forwarded', 'Wrapped'];
    for (const [index, diagnostic] of failures(result.diagnostics).entries()) {
      expect(diagnostic.message).toContain(`<Tooltip content={<${tags[index]} />}> is a component of this project the library may hand rows to`);
    }
  });

  it('follows schema data handed to the project at a place typed loosely into the body, and says where it leaves for code out of sight', () => {
    // Was: nothing selected and a warning (TACTIQL1096) that fell quiet once anything else was read, or nothing at all.
    // Now what the body reads after narrowing is selected (`'text' in x`, `Array.isArray`, a cast inside, a predicate of
    // its own), what only prints or counts it needs nothing, and every reader out of sight is an error at the hand-off.
    // Handed alone where a package is generic (`expect(rows)`), it is taken as the data typed would be.
    expect(errors('looseHandoff.tsx')).toEqual([]);
    const docs = documents('looseHandoff.tsx');
    const selects = exported('looseHandoff.tsx').filter((fn) => /\btext\b/.test(docs[`looseHandoff_${fn}Query`] ?? ''));
    expect(selects).toEqual(exported('looseHandoff.tsx').filter((fn) => fn !== 'Counted'));
    expect(exported('looseHandoff.tsx')).toHaveLength(14);
    // To a package's function or element that takes any value: TACTIQL1352 (also through `object`, `{}`, a tuple, a
    // member with null beside it, a component handed on, React's own type of a chart's props, a cast at the call). To
    // a reader of every field: TACTIQL1351. A predicate to a schema type keeps TACTIQL1215. Beside a key where the package
    // is generic (`sortRows(rows as unknown[], 'text')`), nothing ties the key to its fields: TACTIQL1352.
    expect(errors('looseHandoffErrors.tsx')).toEqual(['190:22 TACTIQL1215', '17:22 TACTIQL1352', '23:23 TACTIQL1352', '27:47 TACTIQL1352',
      '31:47 TACTIQL1352', '40:22 TACTIQL1352', '49:22 TACTIQL1352', '58:28 TACTIQL1352', '67:27 TACTIQL1352', '76:27 TACTIQL1352', '84:27 TACTIQL1352',
      '92:23 TACTIQL1352', '100:23 TACTIQL1352', '109:23 TACTIQL1352', '117:24 TACTIQL1352', '125:22 TACTIQL1352', '129:26 TACTIQL1352',
      '138:22 TACTIQL1351', '147:22 TACTIQL1351', '156:24 TACTIQL1351', '165:25 TACTIQL1351', '176:23 TACTIQL1351', '180:47 TACTIQL1351', '200:19 TACTIQL1352']);
    const said = (line: number) => compile('looseHandoffErrors.tsx').diagnostics.find((diagnostic) => diagnostic.line === line)!.message;
    expect(said(17)).toContain('"one" is Todo data handed to "send" as its parameter "x", typed unknown, and "send" hands it to "track" ("x", line 12), which lets it read any field');
    expect(said(76)).toContain('"[one, 1]" holds Todo data handed to "sendFirst" as its parameter "x", typed readonly [unknown, number]');
    expect(said(92)).toContain('is Todo data handed to <Chart> as <Chart rows>, typed readonly unknown[], and <Chart> hands it to <BarChart> ("props.rows", line 88)');
    expect(said(129)).toContain('as plain rows: startQuery().todos({ limit: 5 }).map((todo) => ({');
    expect(said(138)).toContain('and "json" hands it whole to JSON.stringify() ("x", line 133), which reads every field the object has');
    expect(said(180)).toContain('calls the function it is given with Todo data at its parameter "row", typed unknown, and the function hands it whole to JSON.stringify()');
  });

  it.each(['byReferenceStructural', 'byReferenceGeneric', 'byReferencePicked', 'byReferenceSchema', 'byReferenceSignature', 'byReferenceHandedOn',
    'byReferenceUnknown'])(
    'follows a function of the project handed by name where rows go as if called with the row: %s (library sweep G)', (module) => {
      // Was: `todos.map(byText)`, `.toSorted(compare)`, `Array.from(todos, label)`, `sortBy(todos, key)`, `helpers.byText`, an
      // import, a project function generic in the data: nothing selected and nothing said, unless the parameter was typed Todo
      // (typed unknown and cast inside, a call written out was a warning, TACTIQL1096, and only when nothing else was read).
      const name = `${module}.tsx`;
      expect(errors(name)).toEqual([]);
      const docs = documents(name);
      const missing = exported(name).filter((fn) => !/\btext\b/.test(docs[`${module}_${fn}Query`] ?? ''));
      expect(missing).toEqual([]);
      expect(exported(name)).toHaveLength(22);
    });

  it.each([
    // Said where it cannot be followed: reduce hands `{ todo: Todo }` its accumulator first (TACTIQL1001 in the function),
    // renderAll fixed to the rows' type hands them on out of sight (TACTIQL1018, in renderAll), also to a function typed any.
    ['byReferenceRowsBox', 'text', { TACTIQL1001: 1, TACTIQL1018: 2, TACTIQL1160: 24 }, ['ProjectFixedStructural', 'ProjectFixedGeneric',
      'ProjectFixedPicked', 'ReduceSchema', 'ProjectGenericSchema', 'ProjectFixedSchema', 'ProjectFixedSignature', 'ProjectFixedAny',
      'ProjectFixedUnknown', 'ProjectFixedHandedOn']],
    ['byReferenceRowsList', 'text', { TACTIQL1160: 25 }, []],
    ['byReferenceRowsTuple', 'text', { TACTIQL1160: 25 }, []],
    // A spread copy is the data copied (`TypeFacts.copyOf`): followed as the rows themselves are. (Was: every field one
    // level deep, which missed what a function reads further down, `t.author.name`, and said nothing.)
    ['byReferenceRowsSpread', 'body', { TACTIQL1160: 25 }, []],
  ] as const)('follows a function of the project handed by name where rows that hold the data go: %s', (module, field, codes, unselected) => {
    // Was: `todos.map((todo) => ({ todo })).map(key)`, the tuple `[todo, at]` and the list `[todo]` selected nothing and said
    // nothing at 140, 139 and 139 of the 176 places (main 0a88e29a), where the call written out selects what `key` reads; and
    // written out, `(pair[0] as { text: string })` with `pair: readonly [unknown, number]` selected nothing, and `pair: readonly
    // [any, number]` said nothing.
    const name = `${module}.tsx`;
    const found = errors(name);
    const counts: Record<string, number> = {};
    for (const each of found) counts[each.split(' ')[1]!] = (counts[each.split(' ')[1]!] ?? 0) + 1;
    expect(counts).toEqual(codes);
    const docs = reportedDocuments(name);
    const selects = (fn: string) => new RegExp(`\\b${field}\\b`).test(docs[`${module}_${fn}Query`] ?? '');
    // Typed any, or with any below it: TACTIQL1160 in the function itself, once, unless it is listed as said elsewhere.
    const starts = readFileSync(file(name), 'utf8').split('\n').flatMap((line, at) => /^export function (\w+)/.test(line) ? [{ at: at + 1, fn: /^export function (\w+)/.exec(line)![1]! }] : []);
    const said = new Set(found.filter((each) => each.endsWith('TACTIQL1160')).map((each) => starts.filter(({ at }) => at <= Number(each.split(':')[0])).at(-1)?.fn));
    expect(exported(name).filter((fn) => !selects(fn) && !(fn.endsWith('Any') && said.has(fn)))).toEqual(unselected);
    expect(exported(name)).toHaveLength(176);
  });

  it('judges a function handed to a generic helper of the project where it is passed, as a library list method does', () => {
    // Was: a helper calling `show(item)` with `show: (item: T) => unknown` counted whatever it was given as followed at the
    // call, so a declared function, one picked from a list or record, JSON.stringify, `.bind()`, `arguments`, a rest list
    // typed any or a parameter typed unknown selected nothing and said nothing; and given the list, `show(items)`, every
    // function was TACTIQL1007, also those followed. `todos.map(...)` missed Object.keys, `arguments` and a rest any.
    const name = 'handedToHelper.tsx';
    const expected: Record<string, string> = {
      HhDeclared: 'TACTIQL1055', HhDeclaredConst: 'TACTIQL1055', HhHeld: 'text', HhKeyed: 'TACTIQL1055', HhJson: 'TACTIQL1351',
      HhUnknown: 'text', HhStructural: 'text', HhArguments: 'TACTIQL1160', HhRestAny: 'TACTIQL1160', HhBound: 'TACTIQL1055', HhNamed: 'text',
      hhListDeclared: 'TACTIQL1055', hhListHeld: 'text', hhListJson: 'TACTIQL1351', hhListWritten: 'text', hhListRest: 'text',
      hhListRestAny: 'TACTIQL1160', hhListBound: 'TACTIQL1055', hhListStructural: 'text', hhListNamed: 'text',
      hhMapKeys: 'TACTIQL1351', hhMapArguments: 'TACTIQL1160', hhMapRestAny: 'TACTIQL1160',
    };
    const lines = readFileSync(file(name), 'utf8').split('\n');
    const lineOf = (fn: string) => lines.findIndex((line) => line.startsWith(`export function ${fn}(`)) + 1;
    const found = errors(name);
    expect(found.filter((each) => !Object.keys(expected).some((fn) => lineOf(fn) === Number(each.split(':')[0])))).toEqual([]);
    const docs = reportedDocuments(name);
    const outcome = (fn: string) => {
      const said = found.filter((each) => Number(each.split(':')[0]) === lineOf(fn)).map((each) => each.split(' ')[1]);
      if (said.length) return [...new Set(said)].join(',');
      const doc = Object.entries(docs).find(([op]) => op.toLowerCase() === `handedtohelper_${fn.toLowerCase()}query`)?.[1] ?? '';
      return /\btext\b/.test(doc) ? 'text' : 'silent';
    };
    expect(Object.fromEntries(Object.keys(expected).map((fn) => [fn, outcome(fn)]))).toEqual(expected);
  });

  it('walks a parameter typed by plain values whose body lets the data out of that type, as one typed unknown', () => {
    // Was: `(t as any).text`, `'text' in t`, `(t as Record<string, unknown>)[key]`, a cast to a wider type and a binding
    // typed any, of `t: { id: string }` as a parameter or a prop, type-checked and selected `id` alone, and said nothing.
    const name = 'structuralLetsOut.tsx';
    expect(errors(name)).toEqual([]);
    const docs = reportedDocuments(name);
    expect(exported(name).filter((fn) => !/\btext\b/.test(docs[`structuralLetsOut_${fn}Query`] ?? ''))).toEqual([]);
    expect(exported(name)).toHaveLength(8);
  });

  it('selects what a function another call makes says by its type it reads, where rows go (ramda and remeda prop, library sweep G)', () => {
    // Was: `sortBy(prop('text'), todos)` and `indexBy(prop('text'), todos)` selected no text and said nothing (then TACTIQL1055).
    const name = 'byReferenceMade.ts';
    expect(errors(name)).toEqual(['21:17 TACTIQL1055']);
    const docs = reportedDocuments(name);
    expect(['SortByProp', 'IndexByProp', 'SortRowsByProp'].filter((fn) => !/\btext\b/.test(docs[`byReferenceMade_${fn}Query`] ?? ''))).toEqual([]);
  });

  it('says a library function that lists every key of schema data reads it whole, by its declaration (library sweep B8)', () => {
    // Was: ramda's keys, values and toPairs, lodash's mapValues and forOwn selected nothing and said nothing.
    const name = 'libraryEnumerators.ts';
    expect(errors(name)).toEqual(['7:15 TACTIQL1351', '11:17 TACTIQL1351', '15:18 TACTIQL1351', '19:22 TACTIQL1351', '24:12 TACTIQL1351']);
    const docs = reportedDocuments(name);
    expect(['Clone', 'Pick'].filter((fn) => !/\btext\b/.test(docs[`libraryEnumerators_${fn}Query`] ?? ''))).toEqual([]);
    expect(docs.libraryEnumerators_GetQuery).toMatch(/author \{[^}]*\bname\b/);
  });

  it('follows a library copy of schema data typed by a type the library computes from it (merge, mergeRight, set)', () => {
    // Was: ramda's mergeRight, remeda's merge and set, es-toolkit's merge selected nothing of what was read of the copy and said nothing.
    const name = 'libraryCopies.ts';
    expect(errors(name)).toEqual(['25:22 TACTIQL1351', '35:19 TACTIQL1352']);
    const docs = reportedDocuments(name);
    expect(['MergeRight', 'Merge', 'MergeLater', 'SetField', 'PickValues'].filter((fn) => !/\btext\b/.test(docs[`libraryCopies_${fn}Query`] ?? ''))).toEqual([]);
  });

  it('says that data is written into an object that is there already by lodash or a helper, and follows a copy (assign, defaults, merge)', () => {
    // Was: only Object.assign onto a const was said; the author of the object written into was selected on the data it was a copy of.
    const name = 'mergedIntoErrors.ts';
    expect(errors(name)).toEqual(['10:26 TACTIQL1007', '17:41 TACTIQL1007', '22:33 TACTIQL1007']);
    const docs = reportedDocuments(name);
    for (const fn of ['MergedIntoNew', 'MergedCopy']) expect(docs[`mergedIntoErrors_${fn}Query`]).toMatch(/viewer \{[^}]*\bname\b/);
  });

  it('follows the data a library hands back in a list intersected with more (TanStack Table 9 types its columns so)', () => {
    // Was: the check of what a library enumerates asked the checker for the type arguments of `T[] & { total: number }`,
    // which is no type reference, and the checker process panicked: the compile stopped with a Go stack.
    expect(documents('intersectedList.tsx').intersectedList_TotalledTodosQuery).toMatch(/\btext\b/);
  });

  it('a grid or chart of a package given rows whole selects the fields its columns name written out, or says it cannot (antd, MUI X, recharts)', () => {
    // Was TACTIQL1055 at every such element on main; then, once a const declared without a value counted as the component
    // its type names (recharts 3's), MuiDynamic, ChartsMapped and ChartsAlone selected nothing and said nothing.
    const name = 'libraryGrids.tsx';
    const found = errors(name);
    // ChartsMapped (was TACTIQL1352): a chart's children mapped over a list written in this module name their keys by
    // its items' strings, and those select (children as columns).
    expect(found.filter((each) => /^(4[2-9]|5\d|6\d):/.test(each))).toEqual(['45:79 TACTIQL1352', '49:98 TACTIQL1013', '63:26 TACTIQL1352']);
    const docs = reportedDocuments(name);
    expect(docs.libraryGrids_ChartsMappedQuery).toMatch(/\btext\b/);
    expect(['AntdInline', 'MuiInline', 'MuiMixed'].filter((fn) => !/\btext\b/.test(docs[`libraryGrids_${fn}Query`] ?? ''))).toEqual([]);
    // A header that happens to name a field (`headerName: 'done'`) selects it: fetched and not read, at worst.
    expect(docs.libraryGrids_MuiHeaderQuery).toMatch(/\bdone\b/);
    // Columns written empty read nothing, and say nothing.
    expect(docs.libraryGrids_AntdEmptyQuery).not.toMatch(/\btext\b/);
    expect(found.filter((each) => each.startsWith('32:'))).toEqual([]);
  });

  it('a const of columns the walk does not open, or one a call makes, is said where it is handed (TACTIQL1352, its functions and strings in one)', () => {
    // A const of this module the grid may write (see the host's listWriter) or of another module, and a call's result:
    // their strings and functions are not seen. A const of columns written in this module or another (AntdConst,
    // MuiConst, AntdImported) is opened as written and selects the field it names (were TACTIQL1352, and TACTIQL1001 for
    // AntdImported); another module's list is said once, TACTIQL1055, for the functions its items may hold.
    expect(errors('libraryGrids.tsx').filter((each) => /^(1\d|2\d|41):/.test(each))).toEqual(['24:72 TACTIQL1352', '24:72 TACTIQL1001', '28:72 TACTIQL1055']);
    const selected = reportedDocuments('libraryGrids.tsx');
    for (const name of ['AntdConst', 'MuiConst', 'AntdImported']) expect(selected[`libraryGrids_${name}Query`]).toMatch(/\btext\b/);
    // The functions antd calls with the rows (render) and the strings that name fields (dataIndex), said once.
    const message = compile('libraryGrids.tsx').diagnostics.find((diagnostic) => diagnostic.line === 24)!.message;
    expect(message).toMatch(/\brender\b/);
    expect(message).toMatch(/\bdataIndex\b/);
    // Columns made out of sight (24, `columns={makeColumns()}`): not schema data, so the advice and the recipe say to write
    // the function where its code is seen first (was the fallback, "Receive the data as a parameter").
    const made = failures(compile('libraryGrids.tsx').diagnostics).find((diagnostic) => diagnostic.line === 24 && diagnostic.code === 'TACTIQL1001')!;
    expect(made.message).toContain('so it may return data from anywhere. Write the function where the compiler sees its code (inline, or declared with its body in the project), or read the data');
    expect(made.recipe).toBe('write-the-function-inline');
  });

  it('a table drawn by a call follows a column function written in the call, and says columns another call makes (TACTIQL1352)', () => {
    // Was: `renderTable({ rows, columns: columnsOf<Todo>() })` selected nothing and said nothing: a function typed in place
    // (`cell?: (row: T) => unknown`) was not seen to take the rows.
    expect(errors('libraryCall.ts')).toEqual(['11:73 TACTIQL1352']);
    expect(reportedDocuments('libraryCall.ts').libraryCall_CallInlineQuery).toMatch(/\btext\b/);
  });

  it('selects a key a library names through a type parameter constrained to an item of the data (ramda pluck, library sweep R3)', () => {
    // Was: `pluck('text', todos)` selected no text and said nothing.
    expect(errors('libraryTied.ts')).toEqual([]);
    expect(documents('libraryTied.ts').libraryTied_PluckQuery).toMatch(/\btext\b/);
  });

  it('says schema data spread into an object handed to a library typed any reads any field, as the data itself does (library sweep B5)', () => {
    // Was: `isEqual({ ...todo }, {})` said nothing, where `isEqual(todo, {})` was TACTIQL1352.
    expect(errors('librarySpread.ts')).toEqual(['6:25 TACTIQL1352', '10:20 TACTIQL1352']);
  });

  it('selects the key the call that made a curried function names, where the data is handed to it later (ramda and remeda prop, library sweep R1/M9)', () => {
    // Was: `prop('text')(todo)` selected no text, and `sortBy(prop('text'))(todos)` said nothing.
    const name = 'libraryCurried.ts';
    expect(errors(name)).toEqual(['17:37 TACTIQL1013']);
    const docs = reportedDocuments(name);
    expect(['RamdaProp', 'RemedaProp'].filter((fn) => !/\btext\b/.test(docs[`libraryCurried_${fn}Query`] ?? ''))).toEqual([]);
  });

  it('follows a function written in a list handed to a library call as called with the data beside it (remeda sortBy, library sweep M2)', () => {
    // Was: the reads were selected, and each also gave TACTIQL1001 ("where todo comes from").
    const name = 'libraryCallbackList.ts';
    expect(errors(name)).toEqual(['15:59 TACTIQL1160']);
    const docs = reportedDocuments(name);
    expect(docs.libraryCallbackList_PairQuery).toMatch(/\btext\b/);
    expect(['text', 'done'].filter((field) => !new RegExp(`\\b${field}\\b`).test(docs.libraryCallbackList_TwoPairsQuery ?? ''))).toEqual([]);
  });

  it('says a function handed by name where a call gives it schema data cannot be followed when any stands below its parameter type', () => {
    // Was: `[todo.comments].map(bodies)` and `apply(bodies, todo.comments)` with `bodies(comments: readonly any[])` selected
    // no body and said nothing, where `bodies(todo.comments)` written out is TACTIQL1160.
    // `{ items: any[] }` holding the list is the same; `{ todo: Todo; extra?: any }` given only the todo says nothing.
    expect(new Set(errors('byReferenceAnyBelow.ts'))).toEqual(new Set(['6:27 TACTIQL1160', '10:31 TACTIQL1160', '14:32 TACTIQL1160', '40:25 TACTIQL1160']));
    expect(reportedDocuments('byReferenceAnyBelow.ts').byReferenceAnyBelow_ExtraQuery).toMatch(/\btext\b/);
  });

  it('follows a function a component was given and hands its rows to by name: by its name as called with the row, written in place in the component', () => {
    // Was (stack/next41): the render prop written in place got a fragment of its own, spread from the component's, where
    // `todos.map((todo) => props.renderItem(todo))` reads into the component's fragment.
    expect(errors('byReferenceProp.tsx')).toEqual(['10:22 TACTIQL1160']);
    const docs = compile('byReferenceProp.tsx').operations.map((operation) => operation.document);
    expect(docs).toHaveLength(3);
    for (const doc of docs) expect(doc).toMatch(/fragment byReferenceProp_Items_todos on Todo \{\s*__typename\s*tags\s*text\s*\}/);
    expect(docs.filter((doc) => /renderItem/.test(doc))).toEqual([]);
  });

  it('says a function of the project handed by name where rows go cannot be followed when its parameter is typed any', () => {
    // Was: silent at every place but a call written out (`(t) => key(t)`), where it was TACTIQL1160.
    const name = 'byReferenceAny.tsx';
    const code = 'TACTIQL1160';
    const lines = readFileSync(file(name), 'utf8').split('\n');
    const starts = lines.flatMap((line, index) => (/^export function (\w+)/.test(line) ? [index + 1] : []));
    // One for each function, at each parameter that gets a row (both of a comparator's).
    const reported = failures(compile(name).diagnostics).map((diagnostic) => [starts.filter((start) => start <= diagnostic.line).length, diagnostic.code] as const);
    expect([...new Set(reported.map(([at, found]) => `${at} ${found}`))].sort()).toEqual(starts.map((_, index) => `${index + 1} ${code}`).sort());
  });

  it('compiles a variable assigned a call of itself, and selects what the functions it may be read (AV, Dec 12)', () => {
    // Was (stack/twentyfive37): RangeError, `calleeBodies` and `functionsOf` asking each other about `given(1)` without end.
    expect(errors('selfCallingVariable.ts')).toEqual([]);
    const docs = documents('selfCallingVariable.ts');
    expect(docs.selfCallingVariable_PickedQuery).toMatch(/\bdone\b[^}]*\btext\b/);
    expect(docs.selfCallingVariable_HandedOnlyQuery).toMatch(/\bdone\b[^}]*\btext\b/);
    expect(docs.selfCallingVariable_TwiceQuery).toMatch(/\btext\b/);
    expect(docs.selfCallingVariable_EachShapeQuery).toMatch(/\bdone\b[^}]*\btext\b/);
  });

  it('selects what columns the code makes name or read of the rows, and says where a column hands a row on (merge-21 #2)', () => {
    // Was (9787e5e3, on TanStack Table and lodash in an app on GitHub's schema): an `accessorFn` in a const or written in
    // the call, and `map(todos, 'author.name')`, selected nothing and said nothing; columns made in `useMemo` or by a
    // helper's calls were TACTIQL1001 at `columns`.
    const docs = documents('libraryColumnsMade.tsx');
    const fields = (name: string) => new Set(docs[`libraryColumnsMade_${name}Query`]!.replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+/g, '').match(/\b[a-z]\w*\b/g));
    expect(errors('libraryColumnsMade.tsx')).toEqual([]);
    expect(Object.fromEntries(exported('libraryColumnsMade.tsx').map((name) => [name, [...fields(name)].filter((field) => field !== 'id').sort()]))).toEqual({
      FnColumn: ['done'], ModuleColumnsRowId: ['author', 'done', 'name'], InlineFnColumn: ['author', 'name'], MemoColumns: ['done', 'text'], HelperKeys: ['done', 'text'],
      MappedPath: ['author', 'name'],
    });
    // A column's function that hands the row on whole: TACTIQL1001 at the row, with plain rows.
    expect(errors('libraryColumnsMadeErrors.tsx')).toEqual(['8:85 TACTIQL1001']);
    const handedOn = compile('libraryColumnsMadeErrors.tsx').diagnostics[0]!;
    expect(handedOn.message).toContain('"todo" is an item of "[...todos]" that "useReactTable" calls');
    expect(handedOn.recipe).toBe('plain-rows');
  });

  it('selects what callbacks of a library read of a row they reach through its types, or says where it goes (TanStack cell, Dec 12)', () => {
    // Was (stack/twentyeight40, on TanStack Table 8 and 9): `cell: (info) => info.row.original.text`, a row taken apart in
    // the parameter, a comparator's rows and the rows of a list in the context selected nothing and said nothing: a read
    // was a path from the parameter (`row.original.text`), whose first name is no field. A second table of the same
    // columns selected nothing either: a function was read for the first call it was handed to; a function declaration
    // named in a column was not opened; and a column helper of the library, handed no data, was taken for a list that
    // keeps data (TACTIQL1001, and TACTIQL1013 for the column it made).
    const docs = documents('libraryCallbackReach.tsx');
    const fields = (name: string) => new Set(docs[`libraryCallbackReach_${name}Query`]!.replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+/g, '').match(/\b[a-z]\w*\b/g));
    expect(Object.fromEntries(exported('libraryCallbackReach.tsx').map((name) => [name, [...fields(name)].sort()]))).toEqual({
      Rendered: ['text'], Destructured: ['done'], RenderedAgain: ['text'], Compared: ['text'], Inline: ['author', 'name'], Helped: ['text'],
      Named: ['done'], Valued: ['done', 'text'],
    });
    // A row handed to a function without a body (TACTIQL1007, said once), the item kept and returned, and items given back
    // to the library as rows (TACTIQL1001).
    expect(errors('libraryCallbackReachErrors.tsx')).toEqual(['7:64 TACTIQL1007', '15:92 TACTIQL1001', '25:69 TACTIQL1001']);
    expect(compile('libraryCallbackReachErrors.tsx').diagnostics.find((diagnostic) => diagnostic.line === 25)!.message)
      .toContain('"todo.author?.todos" holds data of the items of "todos" that "useGrid" calls "(todo) => todo.author?.todos" with');
  });

  it('takes no helper of a library that code may hand rows to for one that holds none: what is read of the rows it keeps is selected or said (sealedHelper)', () => {
    // Exported, a `let`, handed whole to the project, kept in an object or returned, given rows by a method (also by a
    // spread or a function naming rows outside it, also on what one of its methods returns), made by a project function
    // or with rows: each export selects what it reads, or its read is an error's location or one of its related ones.
    const name = 'sealedHelperKept.tsx';
    const lines = readFileSync(file(name), 'utf8').split('\n');
    const { operations, diagnostics } = compile(name);
    const said = failures(diagnostics).flatMap((diagnostic) => [diagnostic.line, ...(diagnostic.related ?? []).map((location) => location.line)]);
    const unsaid = exported(name).filter((fn) => {
      const start = lines.findIndex((line) => line.startsWith(`export function ${fn}(`)) + 1;
      const end = lines.indexOf('}', start) + 1;
      const document = operations.find((operation) => operation.name === `sealedHelperKept_${fn}Query`)?.document ?? '';
      return !/\b(?:text|done)\b/.test(document) && !said.some((line) => line > start && line <= end);
    });
    expect(unsaid).toEqual([]);
    expect(exported(name)).toHaveLength(25);
  });

  it('takes a getter of the project to run on any read of its property: by a key, a spread, a pattern (QA13 #1–#4)', () => {
    // Was (88e34511): BracketGetter, ConstantKeyGetter, ObjectSpreadGetter, DestructureGetter, RestGetter,
    // AssignedPatternGetter and ShadowedUndefined compiled, `1n / divisor` hoisted past the getter (or the `valueOf` that
    // `== undefined` runs where `undefined` is a parameter), whose error the code throws first. SubclassSpread was refused.
    expect(errors('throwingAccessorReads.ts')).toEqual(
      ['16:39', '24:39', '30:44', '36:39', '42:44', '49:39', '55:39', '68:45'].map((at) => `${at} TACTIQL1015`));
    expect(exported('throwingAccessorReads.ts')).toHaveLength(8);
    // A plain property, a getter that does not throw, a class's getter under a spread, the global `undefined`, `in` on
    // an object, ordinary operators, and an index getter added with Object.defineProperty (outside the model): hoisted.
    expect(errors('throwingAccessorQuiet.ts')).toEqual([]);
    const quiet = compile('throwingAccessorQuiet.ts').operations;
    expect(quiet).toHaveLength(7);
    for (const operation of quiet) expect([operation.name, operation.document]).toEqual([operation.name, expect.stringContaining('$limit')]);
  });

  it('runs a parameter\'s default where the call leaves its argument out or may pass undefined, not wherever it is called (QA13 #5)', () => {
    // Was (88e34511): AlwaysGiven refused, as `second`'s default was taken to run on each call of `second`, also
    // `first`'s, which passes the argument. Leaving it out (OmittedAndGiven, a getter's, a tag's call), passing what may
    // be undefined, or a spread that may be short runs it: refused, as before.
    expect(errors('throwingDefaults.ts')).toEqual(['28:51', '34:39', '40:39', '48:39', '56:39', '64:39'].map((at) => `${at} TACTIQL1015`));
    const document = (name: string) => compile('throwingDefaults.ts').operations.find((operation) => operation.name === `throwingDefaults_${name}Query`)?.document;
    expect([document('AlwaysGiven'), document('TaggedGiven')]).toEqual([expect.stringContaining('$limit'), expect.stringContaining('$limit')]);
  });

  it('takes React\'s and Preact\'s own hooks that do not suspend not to throw, and walks what they run during the call (QA13 #6)', () => {
    // Was (88e34511): each of libraryHooks.tsx refused, a hook taken as a library function that may throw.
    expect(errors('libraryHooks.tsx')).toEqual([]);
    const quiet = compile('libraryHooks.tsx').operations;
    expect(quiet).toHaveLength(4);
    for (const operation of quiet) expect([operation.name, operation.document]).toEqual([operation.name, expect.stringContaining('$limit')]);
    // What useMemo or useState runs may throw; so may use(), a project's hook, a global one declared without code.
    expect(errors('libraryHooksErrors.tsx')).toEqual(['9:42', '19:42', '25:42', '33:42', '43:42', '49:48'].map((at) => `${at} TACTIQL1015`));
  });

  it('follows a function of the project run through .call(), .apply() with a list written out, or .bind() as the call it is', async () => {
    // Was (merge/an-16): each TACTIQL1055 but Reflected, a correct program refused. Now each parameter gets the argument the
    // built-in hands it (after `this`, and after a function's own `this: T`), and each runs against the server with the guard on.
    expect(errors('invokedProjectFunctions.ts')).toEqual([]);
    const table: [string, unknown][] = [
      ['Called', ['1', 'todo 1']], ['Applied', ['1', 'todo 1']], ['AppliedConst', ['1', 'todo 1']], ['Reflected', ['1', 'todo 1']],
      ['OwnThis', ['1', '2: todo 1']], ['BoundAndCalled', ['1', 'todo 1']], ['BoundEmpty', ['1', 'todo 1']], ['BoundConst', ['1', 'todo 1']],
      ['BoundThenGiven', ['1', '2', ['todo 1', true]]],
      // What a call of what .bind() made returns: the bound arguments come first; each function a value may be.
      ['BoundResult', ['1', 'todo 1', false]], ['BoundResultOfSeveral', ['1', 'todo 1']],
    ];
    expect(table.map(([fn]) => fn).sort()).toEqual(exported('invokedProjectFunctions.ts').sort());
    for (const [fn, value] of table) expect([fn, (await run('invokedProjectFunctions.ts', fn)).value]).toEqual([fn, value]);
    expect((await run('invokedProjectFunctions.ts', 'BoundResultOfSeveral', true)).value).toEqual(['1', 'user 1']);
    // A list whose items cannot be seen, schema data as `this` (and its read in readThis), what .bind() returns handed on.
    // (And what .bind() made of a function with a `this` parameter returns, read: 42:20. A list pushed to before .apply()
    // is not taken from its literal: 54:25.)
    expect(errors('invokedProjectFunctionsErrors.ts')).toEqual([
      '10:10 TACTIQL1001', '42:20 TACTIQL1001', '16:10 TACTIQL1055', '21:34 TACTIQL1055', '26:34 TACTIQL1055', '31:16 TACTIQL1055', '54:25 TACTIQL1055',
    ]);
    // What .bind() made, run (42): call the function by its name (was the fallback, "Receive the data as a parameter").
    expect(failures(compile('invokedProjectFunctionsErrors.ts').diagnostics).find((diagnostic) => diagnostic.line === 42)!.recipe).toBe('call-it-by-name');
  });

  it('counts what a ring writes when it hands a deeper object each round, to any depth', async () => {
    // Was (31e97fe3): each compiled with $n, silently. What a ring writes one step down (`walkB(box.child)` in `walkA`)
    // was the assumption made for a function in progress, which the write rule does not count; entered at its head,
    // the ring's summary named one step more and missed the next. Now a ring's summary is made in rounds until a round
    // finds no more, and four steps down it writes anything (a ring of two ways down ran out of memory at 12 functions).
    expect(errors('fieldWritesRingDeep.ts')).toEqual(
      ['23:3', '29:3', '35:3', '50:3', '55:3', '60:3', '78:3', '95:3'].map((at) => `${at} TACTIQL1004`));
    expect(exported('fieldWritesRingDeep.ts')).toHaveLength(8);
    // A ring that reads only, or writes under another property than the one read: the value sent is the one read.
    const box = () => ({ n: 1, child: { n: 2 }, other: { n: 3, other: { n: 4 } } });
    for (const name of exported('fieldWritesRingDeepFine.ts')) {
      const { sent } = await run('fieldWritesRingDeepFine.ts', name, box());
      expect([name, sent]).toEqual([name, [{ operation: `fieldWritesRingDeepFine_${name}Query`, variables: { n: 2 } }]]);
    }
  });

  it('takes a call to throw when what it runs throws however deep, or in a ring of functions that call each other', () => {
    // Was (stack/trio13): DeepBefore and Answer compiled, hoisting `1n / d` past the call. A call five functions down was
    // taken not to throw past four; Answer's `request(n, d)`, reached while RingBefore's walk was still in `request`, was
    // taken not to throw and kept so. Now each function's code is walked once, and a ring gets its answer when its walk ends.
    expect(errors('throwingRings.ts')).toEqual(['28:35 TACTIQL1015', '41:33 TACTIQL1015', '51:34 TACTIQL1015']);
    // A ring that throws nowhere: the value is a variable of the query, as before.
    const quiet = compile('throwingRings.ts').operations.find((operation) => operation.name === 'throwingRings_QuietRingBeforeQuery');
    expect(quiet?.document).toContain('$limit');
  });

  it('takes a callback a project function runs with an object the caller passed to write that object', async () => {
    // Was: each compiled with $n hoisted, and the development check threw at the read. What the callback writes under its
    // parameter landed on an object the caller cannot name. Now the helper's body says which of its parameters reach which
    // of the callback's (called by name, through a property, with .call, handed on, for each element of a list it got).
    // RingHead and RingMember: handed around a ring of helpers first, entered at either.
    expect(errors('callbackParamWrites.ts')).toEqual(
      ['38:3', '46:3', '52:3', '60:3', '66:3', '72:3', '78:3', '84:3', '90:3', '104:3', '109:3'].map((at) => `${at} TACTIQL1004`));
    // An object the helper makes, another argument, another name: the value sent is the one read.
    for (const name of ['LocalObject', 'OtherObject', 'OtherName']) {
      const p = { n: 2, child: undefined, items: [] };
      const { sent } = await run('callbackParamWritesFine.ts', name, p, { n: 3, child: undefined, items: [] });
      expect([name, sent]).toEqual([name, [{ operation: `callbackParamWritesFine_${name}Query`, variables: { n: 2 } }]]);
    }
    // The callbacks of callbacksCaught.ts that a helper runs with the object (moved, unchanged): each is TACTIQL1004 now.
    expect(errors('callbacksRunErrors.ts')).toEqual(
      ['41:66', '43:68', '45:67', '47:72', '49:66', '51:113', '53:68', '57:3', '63:3', '69:3', '75:3', '81:3'].map((at) => `${at} TACTIQL1004`));
  });

  it('takes the neighbours of a callback a helper runs to write what they write: in a loop, with a method, by a method, returned, bound, handed on, async, in a generator', async () => {
    // Was: ForEachInside, ReturnedThenRun, BoundThenRun, BoundToHelper and StoredThenRun compiled with $n hoisted (the
    // others: since the callback's parameter was followed, da182bdd). ForEachInside: a write under a parameter's element was
    // named `[*]`, which no read's place matched (a write of `box.items[*].n` by `bumpAll(p)` alone too); ReturnedThenRun:
    // `const run = pass(f)` called no function the checker names; bound: `bind` was not followed; StoredThenRun: `emit`
    // runs an element of a list, a function the compiler cannot follow, which was taken to write nothing.
    expect(errors('callbackNeighbours.ts')).toEqual(
      ['20:43', '27:3', '32:3', '37:3', '54:3', '60:3', '71:3', '82:3', '87:3', '94:3', '104:9', '112:3', '128:19', '144:3'].map((at) => `${at} TACTIQL1004`));
    expect(exported('callbackNeighbours.ts')).toHaveLength(14);
    // The review's bound functions (reviewCaught.ts, moved): TACTIQL1004 now too.
    expect(errors('boundWriteErrors.ts')).toEqual(['17:3 TACTIQL1004', '24:3 TACTIQL1004']);
    // Not a write of what is read: the value sent is the one read.
    const box = () => ({ n: 2, items: [{ n: 2, items: [] }] });
    for (const name of exported('callbackNeighboursFine.ts')) {
      const { sent } = await run('callbackNeighboursFine.ts', name, box(), box());
      expect([name, sent]).toEqual([name, [{ operation: `callbackNeighboursFine_${name}Query`, variables: { n: 2 } }]]);
    }
    // Run by a library's helper, or by a helper a parameter holds (typed any here): it compiles, and the development
    // check throws at the read. A guard such a write may change is widened.
    const stale = /the value changed after that/;
    const helper = <T>(value: T, done: (value: T) => void) => done(value);
    for (const name of exported('callbackNeighboursCaught.ts')) {
      await expect(run('callbackNeighboursCaught.ts', name, { n: 1 }, helper).then(() => name), name).rejects.toThrow(stale);
    }
  });

  it('compiles ordinary component code that writes other objects than the one read, after the read, or on a way out before it', async () => {
    // The review's false rejections, its snippets that compiled already, and more of the
    // same kind. Each runs with the development check on, which compares every argument at
    // the read with the value sent: none differs.
    const box = () => ({ n: 1 });
    const args: Record<string, unknown[]> = {
      DOMCanvas: [{ width: 2 }],
      DOMPreexisting: [{ width: 2 }],
      NamedRef: [{ current: 2 }],
      SyntheticEvent: [{ value: 2, input: { value: '' } }],
      ImmerDraft: [{ name: 'a' }],
      ClassMethod: [{ count: 2 }],
      CanvasFactory: [{ width: 2 }],
      SortedCopy: [{ items: [3, 1] }],
      ArrayMapNamed: [{ item: { name: 'a' }, labels: ['x'] }],
      ArrayFromMapped: [{ item: { name: 'a' }, labels: ['x'] }],
      AssignedNestedLiteral: [{ options: { value: 2 } }],
      UnreachableOtherBranch: [{ value: 2, show: true }],
      WriteAfterRead: [{ count: 2 }],
      StoreDraft: [{ name: 'a' }],
      StyleLiteral: [{ width: 2 }],
      ActionObject: [{ value: 2 }],
      ClassLocal: [{ count: 2 }],
      InlineChildCallback: [{ value: 2 }],
      LocalAccumulator: [{ count: 2 }],
      LocalConcat: [{ items: [1, 2] }],
      MapLocal: [{ size: 2 }],
      SetLocal: [{ size: 2 }],
      CanvasContext: [{ width: 2, height: 1, canvas: { width: 0, height: 0 } }],
      RefHoldsObject: [{ value: 2 }],
      FocusRef: [{ current: 2, input: null }],
      LocalEvent: [{ detail: 2 }],
      FormValues: [{ name: ' a ', limit: 2 }],
      FormErrors: [{ values: { name: '' }, limit: 2 }],
      LoopAccumulator: [{ items: [{ count: 1 }], count: 2 }],
      SlicedThenTruncated: [{ items: [3, 1, 2] }],
      GroupsBuilt: [{ todos: [{ done: true }], limit: 2 }],
      InstanceSetter: [{ size: 2 }],
      MapCache: [{ size: 2 }],
      ClonedDraft: [{ todo: { text: 'a' } }],
      JsonDraft: [{ todo: { text: 'a' } }],
      ClampedOptions: [{ limit: 2 }],
      DestructuredIntoLocal: [{ first: 2 }],
      RowsBuilt: [{ items: ['ab'] }],
      Reducer: [{ count: 2 }],
      HelperOnLocal: [{ count: 2 }],
      HandlerOnLocal: [{ value: 2 }],
      LoopOverCopies: [{ items: [box()], n: 2 }],
      EarlyExit: [{ count: 2, ready: true }],
      AssignedCopy: [{ limit: 2 }],
      InstanceAccumulates: [{ total: 2 }],
      StyleSpread: [{ style: { width: 2 } }],
      CellsBuilt: [{ length: 2 }],
      OtherParameter: [{ n: 2 }, box()],
      ElementsOfCopy: [{ items: [{ n: 2 }] }],
    };
    expect(exported('ordinary.ts')).toEqual(Object.keys(args));
    documents('ordinary.ts');
    // What a browser and React would give the code.
    const globals = globalThis as Record<string, unknown>;
    globals.document = { createElement: () => ({ width: 0 }), body: { appendChild() {} } };
    globals.useRef = (current: unknown) => ({ current });
    try {
      for (const [name, values] of Object.entries(args)) {
        const { sent } = await run('ordinary.ts', name, ...values);
        // Each sends the value the source reads (the check above would have thrown otherwise).
        expect([name, sent.length]).toEqual([name, 1]);
      }
      expect((await run('ordinary.ts', 'UnreachableOtherBranch', { value: 2, show: false })).value).toBeNull();
    } finally {
      delete globals.document;
      delete globals.useRef;
    }
  });

  it('compiles what only a write the compiler does not follow could make stale, and the development check throws at the read', async () => {
    const stale = /is read from the data of \w+ with limit = .*, but \w+ was started with \$\w+ = .* for it: the value changed after that/;
    const box = () => ({ n: 1 });
    const boxes = () => [{ n: 1 }, { n: 2 }];
    const shared = () => {
      const one = box();
      return [one, one];
    };
    // Each module, the arguments of its functions, and those that need others.
    const modules: [string, () => unknown[], Record<string, () => unknown[]>][] = [
      ['fieldWritesCaught.ts', () => [box()], {
        OtherArgument: shared, OtherObject: shared,
        ...Object.fromEntries(exported('fieldWritesCaught.ts').filter((name) => name.startsWith('Alias')).map((name) => [name, () => [boxes()]])),
      }],
      ['builtinAliasesCaught.ts', () => [{ items: boxes() }], Object.fromEntries(
        ['EntriesLoop', 'EntriesIndexed', 'ValuesLoop', 'ValuesIndexed'].map((name) => [name, () => [{ item: box() }]]),
      )],
      ['aliasWritesCaught.ts', () => [box(), false], {}],
      ['callbacksCaught.ts', () => [box()], { ProjectEach: () => [boxes()], PassedOn: () => [boxes()] }],
      ['reviewCaught.ts', () => [box()], {
        BoundArrayMethod: () => [[1]],
        ArrayPrototypeCall: () => [[1]],
      }],
    ];
    // Not stale after all: the callback `then` is given runs after the read.
    const fine = ['PromiseThen'];
    let caught = 0;
    for (const [name, standard, special] of modules) {
      documents(name);
      for (const fn of exported(name)) {
        const args = (special[fn] ?? standard)();
        if (fine.includes(fn)) {
          const { sent } = await run(name, fn, ...args);
          expect([fn, sent.length]).toEqual([fn, 1]);
          continue;
        }
        await expect(run(name, fn, ...args).then(() => fn), fn).rejects.toThrow(stale);
        caught++;
      }
    }
    // callbacksCaught.ts had 16: the 12 whose callback a helper runs with the object are TACTIQL1004 now (callbacksRunErrors.ts).
    // reviewCaught.ts had 21: Bind and CrossModuleBind are TACTIQL1004 now (boundWriteErrors.ts).
    expect(caught).toBe(29 - fine.length + 10 + 4 + 4 + 19);
  });

  it('catches at the read a write to what a computed signal out of sight is computed from', async () => {
    // In sight, the write is TACTIQL1004 (signals/signalErrors.tsx); out of sight it compiles.
    expect(failures(compile('computedSignals.ts').diagnostics)).toEqual([]);
    const base = signal(1);
    const total = { get value() { return base.value + 2; }, peek() { return base.value + 2; } };
    await expect(run('computedSignals.ts', 'HiddenComputed', base, total)).rejects.toThrow(/the value changed after that/);
    const fine = await run('computedSignals.ts', 'HiddenComputedFine', signal(1), { get value() { return 2; }, peek: () => 2 });
    expect(fine.value).toBe(2);
    expect(fine.sent).toEqual([{ operation: 'computedSignals_HiddenComputedFineQuery', variables: { total: 2 } }]);
  });

  it('rejects a write of a list\'s length or elements when the other is read', async () => {
    const source = readFileSync(file('lengthWriteErrors.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) => {
      const at = line.indexOf('q.todos({ limit: ');
      return at < 0 ? [] : [`${index + 1}:${at + 'q.todos({ limit: '.length + 1} TACTIQL1004`];
    });
    expect(reads).toHaveLength(exported('lengthWriteErrors.ts').length);
    expect(staleReads('lengthWriteErrors.ts')).toEqual(reads);
  });

  it('widens a guard any write may change, so the field is there whatever the guard is at the read', async () => {
    const operations = documents('guardWrites.ts');
    for (const document of Object.values(operations)) expect(document).not.toContain('@include');
    expect((await run('guardWrites.ts', 'GuardAfterLength', [1, 2])).value).toBe(1);
    expect((await run('guardWrites.ts', 'GuardAfterExtend', [1])).value).toBe(1);
    const p = { show: false };
    expect((await run('guardWrites.ts', 'GuardThroughOther', p, p)).value).toBe('todo 1');
  });

  it('accepts a write no path leads from to the read of an argument: another branch, a finally that returns, a break past it, another element, a handler not run', async () => {
    const rows = () => ({ rows: [{ limit: 1 }, { limit: 2 }, { limit: 3 }] });
    expect((await run('pathWrites.ts', 'EarlyReturnFinally', { limit: 2, disabled: false })).value).toBe(2);
    expect((await run('pathWrites.ts', 'EarlyReturnFinally', { limit: 2, disabled: true })).value).toBe(0);
    expect((await run('pathWrites.ts', 'ConditionalBranches', { limit: 2, hidden: false })).value).toBe(2);
    expect((await run('pathWrites.ts', 'ConditionalExpression', { limit: 2, hidden: false })).value).toBe(2);
    expect((await run('pathWrites.ts', 'OtherNumericIndex', rows(), 1)).value).toBe(1);
    expect((await run('pathWrites.ts', 'OtherProvenIndex', rows(), 2)).value).toBe(1);
    expect((await run('pathWrites.ts', 'OtherMappedEntry', rows(), 1)).value).toBe(1);
    expect((await run('pathWrites.ts', 'EventTiming', { limit: 2 }, {})).value).toBe(2);
    // An unknown index that is the one read after all: the development check says so at the read.
    await expect(run('pathWrites.ts', 'OtherNumericIndex', rows(), 0)).resolves.toBeDefined();
    await expect(run('pathWrites.ts', 'OtherMappedEntry', rows(), 0)).resolves.toBeDefined();
    // Where a path does lead from the write to the read, it is still an error.
    // A `break` that leaves what the read is in, from a block, a switch or a loop the read is in, and on.
    expect((await run('pathWrites.ts', 'LabelBreak', { limit: 2 }, true)).value).toBe(0);
    expect((await run('pathWrites.ts', 'LabelBreak', { limit: 2 }, false)).value).toBe(2);
    expect((await run('pathWrites.ts', 'SwitchBreak', { limit: 2 }, 'a')).value).toBe(0);
    expect((await run('pathWrites.ts', 'SwitchBreak', { limit: 2 }, 'b')).value).toBe(2);
    expect((await run('pathWrites.ts', 'LoopBreak', { limit: 2 }, 3)).value).toBe(2);
    expect((await run('pathWrites.ts', 'DoWhileBreak', { limit: 2 }, false)).value).toBe(2);
    expect((await run('pathWrites.ts', 'SwitchBreakReturn', { limit: 2 }, 'b')).value).toBe(2);
    // Where a path does lead from the write to the read, it is still an error: falling
    // through, a loop around what is left, `continue`, a `finally` that reads, a block left to the read.
    expect(staleReads('pathWriteErrors.ts')).toEqual([
      '14:27 TACTIQL1004', '21:29 TACTIQL1004', '29:27 TACTIQL1004', '38:27 TACTIQL1004', '47:31 TACTIQL1004', '56:31 TACTIQL1004',
      '74:35 TACTIQL1004', '88:31 TACTIQL1004', '97:46 TACTIQL1004', '111:46 TACTIQL1004', '129:32 TACTIQL1004', '144:27 TACTIQL1004',
    ]);
  });

  it('widens a guard a call it cannot see into may change, unless the guard reads locals that never escaped', async () => {
    const operations = documents('guardCalls.ts');
    for (const name of exported('guardCalls.ts').filter((name) => name !== 'GuardLocal' && name.startsWith('Guard'))) expect(operations[`guardCalls_${name}Query`], name).not.toContain('@include');
    expect((await run('guardCalls.ts', 'GuardBound', { on: false })).value).toBe('user 0');
    expect((await run('guardCalls.ts', 'GuardHeld', { on: false, enable(this: { on: boolean }) { this.on = true; } })).value).toBe('user 0');
    expect((await run('guardCalls.ts', 'GuardMade', { on: false }, (o: { on: boolean }) => () => { o.on = true; })).value).toBe('user 0');
    // A callback out of sight run by a helper the compiler follows; an object on the way to the guard held elsewhere.
    for (const name of ['GuardThroughHelper', 'GuardNestedAlias', 'GuardConstructor', 'GuardGetter', 'GuardIterated', 'GuardGetterRuns', 'GuardSpread']) {
      const p = { on: false };
      expect([name, (await run('guardCalls.ts', name, p, () => { p.on = true; })).value]).toEqual([name, 'user 0']);
    }
    // However the call or the object is written.
    const list: { on: boolean }[] = [];
    expect((await run('guardCalls.ts', 'GuardStored', list, () => { list[0]!.on = true; })).value).toBe('user 0');
    const p = { on: false };
    expect((await run('guardCalls.ts', 'GuardClassHeld', p, class { constructor() { p.on = true; } })).value).toBe('user 0');
    const items = [{ on: false }];
    expect((await run('guardCalls.ts', 'GuardEach', items, () => { items[0]!.on = true; })).value).toBe('user 0');
    const tagged = { on: false };
    expect((await run('guardCalls.ts', 'GuardTagged', tagged, () => { tagged.on = true; return ''; })).value).toBe('user 0');
    for (const name of ['GuardOptionalCall', 'GuardInvoked']) {
      expect([name, (await run('guardCalls.ts', name, { on: false, enable(this: { on: boolean }) { this.on = true; } })).value]).toEqual([name, 'user 0']);
    }
    expect((await run('guardCalls.ts', 'GuardClosure', () => {})).value).toBe('user 0');
    // A library's hook, a declared class: widened. Built-ins, helpers that call nothing out of sight, and JSX keep the guard.
    for (const [name, document] of Object.entries(documents('guardCallsDeclared.tsx'))) {
      if (name.includes('_Wide')) expect(document, name).not.toContain('@include');
      else expect(document, name).toContain('@include');
    }
    // Nothing but the function that starts the query holds `o`: the guard stays, and is sent.
    expect(operations.guardCalls_GuardLocalQuery).toContain('@include');
    const local = await run('guardCalls.ts', 'GuardLocal', { on: false }, () => {});
    expect(local.value).toBeNull();
    expect(Object.values(local.sent[0]!.variables!)).toEqual([false]);
  });

  it('keeps a guard nothing between the start and the read can change: a handler, a callback a constructor in sight runs, a library call a helper hands another object', () => {
    for (const [name, document] of Object.entries(documents('guardNeedless.tsx'))) {
      if (name.includes('_Wide')) expect(document, name).not.toContain('@include');
      else expect(document, name).toContain('@include');
    }
  });

  it('widens a guard that code run without a call written may change: coercion, built-ins that iterate, await of a thenable, instanceof', async () => {
    const operations = documents('guardImplicit.ts');
    for (const name of exported('guardImplicit.ts')) {
      const document = operations[`guardImplicit_${name}Query`];
      if (name.startsWith('Wide')) expect(document, name).not.toContain('@include');
      else expect(document, name).toContain('@include');
    }
    // Each runs code that sets the guard after the query started: the field is there.
    const flip = (p: { on: boolean }) => () => { p.on = true; return 1; };
    const coerced = (p: { on: boolean }) => ({ valueOf: flip(p), toString: () => String(flip(p)()) });
    const iterated = function* (p: { on: boolean }) { p.on = true; yield 1; };
    const cases: [string, (p: { on: boolean }) => unknown[]][] = [
      ['WideUnary', (p) => [coerced(p)]],
      ['WideTemplate', (p) => [coerced(p)]],
      ['WideLooseEquals', (p) => [coerced(p)]],
      ['WidePlus', (p) => [coerced(p)]],
      ['WideCompare', (p) => [coerced(p)]],
      ['WideKey', (p) => [coerced(p)]],
      ['WideStringCall', (p) => [coerced(p)]],
      ['WideJson', (p) => [{ toJSON: () => String(flip(p)()) }]],
      ['WideArrayFrom', (p) => [iterated(p)]],
      ['WideNewSet', (p) => [iterated(p)]],
      ['WideNewMap', (p) => [(function* () { p.on = true; yield [1, 1]; })()]],
      ['WideDestructured', (p) => [iterated(p)]],
      ['WideSpreadCall', (p) => [iterated(p)]],
      ['WideFromEntries', (p) => [(function* () { p.on = true; yield ['a', 1]; })()]],
      ['WidePromiseAll', (p) => [iterated(p)]],
      ['WideForAwait', (p) => [(async function* () { p.on = true; yield 1; })()]],
      ['WideAwaitThenable', (p) => [{ then: (resolve: (n: number) => void) => resolve(flip(p)()) }]],
      ['WideInstanceof', (p) => [{}, Object.defineProperty(class {}, Symbol.hasInstance, { value: () => flip(p)() === 0 })]],
      ['WideYieldStar', (p) => [iterated(p)]],
      ['WideHasInstance', () => []],
    ];
    for (const [name, args] of cases) {
      const p = { on: false };
      expect([name, (await run('guardImplicit.ts', name, p, ...args(p))).value]).toEqual([name, 'user 0']);
    }
    // What runs is the language's own: the guard is sent, and holds.
    expect((await run('guardImplicit.ts', 'KeepPrimitives', { on: false, n: 1, s: 'a', list: [1] })).value).toBeNull();
    expect((await run('guardImplicit.ts', 'KeepAwaitPromise', { on: false }, Promise.resolve(1))).value).toBeNull();
  });

  it('takes a library type the project adds members to (`declare global { interface Map<K, V> { ... } }`) as the library\'s', async () => {
    // Was: an interface the project adds counted as code of the project's. KeepAugmented's guard was dropped (each of its
    // statements alone did it), QuietAugmented's value was refused (TACTIQL1015), and a read through a Set or Map of todos
    // could not be traced (TACTIQL1001). The augmentation is global, so every fixture of this project compiles with it too.
    expect(errors('libraryAugmented.ts')).toEqual([]);
    const operations = documents('libraryAugmented.ts');
    expect(operations.libraryAugmented_KeepAugmentedQuery).toContain('@include');
    expect(operations.libraryAugmented_SetOfTodosQuery).toMatch(/\btext\b/);
    expect(operations.libraryAugmented_MapOfTodosQuery).toMatch(/\bdone\b/);
    const p = { on: false, list: [1], at: new Date(0), failure: new Error('failed'), iterator: [1].values() };
    expect((await run('libraryAugmented.ts', 'KeepAugmented', p)).value).toBeNull();
    const quiet = (divisor: bigint) => run('libraryAugmented.ts', 'QuietAugmented', [1], new Set([2]), new Map([['k', 3]]), divisor);
    expect((await quiet(1n)).value).toEqual([2, 1]);
    await expect(quiet(0n)).rejects.toThrow(RangeError);
    expect((await run('libraryAugmented.ts', 'SetOfTodos')).value).toBe('todo 1');
    expect((await run('libraryAugmented.ts', 'MapOfTodos')).value).toBe(false);
  });

  it('reports a member the project adds to a library type, read or called on schema data, as code it cannot see (TACTIQL1007)', () => {
    // Was: `todos.eachItem((todo) => todo.text)` and `todos.firstItem?.text` selected nothing and said nothing (a patched
    // prototype's code reads the data); `new Set(todos).anyItem()` was TACTIQL1001 as a method of a project type. One
    // diagnostic each, at the access, also on a list field read as a property and on a copy (`Array`, not `ReadonlyArray`).
    const source = readFileSync(file('libraryAugmentedErrors.ts'), 'utf8').split('\n');
    const written = ['todos.eachItem(', 'todos.firstItem?', 'new Set(todos).anyItem(', 'todos.countDone(', '[...todos].lastItem(', 'query.todos.firstItem?'];
    const accesses = written.map((text) => {
      const index = source.findIndex((line) => line.includes(` ${text}`));
      return `${index + 1}:${source[index]!.indexOf(` ${text}`) + 2} TACTIQL1007`;
    });
    expect(errors('libraryAugmentedErrors.ts').sort()).toEqual(accesses.sort());
    for (const diagnostic of compile('libraryAugmentedErrors.ts').diagnostics) {
      expect(diagnostic.message).toMatch(/is a member the project adds to (ReadonlyArray|Array|Set) with an interface/);
      expect(diagnostic.recipe).toBe('function-not-added-member');
    }
  });

  it.each(readFileSync(file('adhocCaptures.ts'), 'utf8').split('\n').flatMap((line) => /^export function (\w+)/.exec(line)?.[1] ?? []))(
    'reads what an ad-hoc query captures as of its own call when two are in flight: %s', async (name) => {
      const { code, diagnostics } = compile('adhocCaptures.ts', true);
      expect(diagnostics).toEqual([]);
      const verifyName = /import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/.exec(code!)?.[1] ?? '$tactiqlVerify';
      const source = stripTypeScriptTypes(code!
        .replace(/import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?/g, '')
        .replace(/\bexport\s+(?=function)/g, ''));
      const sent: Record<string, unknown>[] = [];
      // Both calls start before either answers, as overlapping calls of a real client do.
      const connect = () => ({
        async query(artifact: Artifact, variables: () => [Record<string, unknown>, unknown], read: (data: unknown, captured: unknown) => unknown) {
          const [variableValues, captured] = variables();
          sent.push(variableValues);
          await Promise.resolve();
          const result = executeSync({ schema, document: parse(artifact.document), rootValue: rootValue(), variableValues });
          expect(result.errors).toBeUndefined();
          return read(guardData(JSON.parse(JSON.stringify(result.data)), artifact, variableValues), captured);
        },
      });
      const settings = { limit: 1, nested: { limit: 1 }, 'max-limit': 1 };
      const calls = new Function('connect', verifyName, `${source}\nreturn ${name};`)(connect, verifyArguments)(undefined, settings);
      expect(await Promise.all(calls)).toEqual([{ count: 1, requested: 1 }, { count: 2, requested: 2 }]);
      // Each call sent its own values: the first 1, the second 2.
      expect(sent.map((variables) => Object.values(variables))).toEqual([[1], [2]]);
    });

  it('copies what a guard or an argument in an ad-hoc query reads of an object around it at the call: in, computed keys, optional chains', async () => {
    const { code, diagnostics } = compile('adhocGuards.ts', true);
    expect(failures(diagnostics)).toEqual([]);
    const verifyName = /import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/.exec(code!)?.[1] ?? '$tactiqlVerify';
    const source = stripTypeScriptTypes(code!.replace(/import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?/g, '').replace(/\bexport\s+(?=function)/g, ''));
    const sent: Record<string, unknown>[] = [];
    // The response comes in after the function changed the object.
    const connect = () => ({
      async query(artifact: Artifact, variables: () => [Record<string, unknown>, unknown], read: (data: unknown, captured: unknown) => unknown) {
        const [variableValues, captured] = variables();
        sent.push(variableValues);
        await Promise.resolve();
        const result = executeSync({ schema, document: parse(artifact.document), rootValue: rootValue(), variableValues });
        expect(result.errors).toBeUndefined();
        return read(guardData(JSON.parse(JSON.stringify(result.data)), artifact, variableValues), captured);
      },
    });
    const call = (name: string) => new Function('connect', verifyName, `${source}\nreturn ${name};`)(connect, verifyArguments)(undefined);
    for (const name of ['inTest', 'constKey', 'parameterKey', 'keyIn', 'inNested', 'optionalChain']) {
      expect([name, await call(name)]).toEqual([name, ['1']]);
    }
    // Used whole: the guard reads the object when the response is in, and the field is there.
    expect(await call('usedWhole')).toEqual([['todo 1', 3]]);
    expect(await call('passedWhole')).toEqual([['todo 1', 3]]);
    const documents = Object.fromEntries(compile('adhocGuards.ts').operations.map((operation) => [operation.name, operation.document]));
    expect(documents.adhocGuards_usedWhole_promiseQuery).not.toContain('@include');
    expect(documents.adhocGuards_inTest_promiseQuery).toContain('@include');
    // The argument as of the call, and the development check agrees.
    expect(await call('inArgument')).toEqual(['1']);
    expect(sent.at(-1)).toEqual({ limit: 1 });
    // An argument that reads an object the callback uses whole says what to write, and that compiles.
    expect(errors('adhocGuardErrors.ts')).toEqual(['7:52 TACTIQL1004']);
    expect(compile('adhocGuardErrors.ts').diagnostics[0]!.message).toContain('also uses whole ("Object.keys(settings)")');
    expect(compile('adhocGuardErrors.ts').diagnostics[0]!.message).toContain('(const limit = settings.limit;)');
    // `this` that is not the object the call is made in, or used whole: the message names it and what to write, which compiles.
    expect(errors('adhocThis.ts')).toEqual(['11:35 TACTIQL1004', '23:64 TACTIQL1004', '39:66 TACTIQL1004']);
    const [rebound, loose, whole] = compile('adhocThis.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(rebound).toContain('it reads the "this" of the function given to api.query(), which is what api.query() calls it with');
    expect(rebound).toContain('Write it as an arrow function, (query) => ...');
    expect(loose).toContain('here it is what the caller of the function around it makes it');
    expect(loose).toContain('const { limit } = this; and pass limit.');
    expect(whole).toContain('also uses whole ("this.describe()")');
    expect(whole).toContain('(const limit = this.limit;)');
  });

  it('copies what an ad-hoc query reads of "this" at the call, where it is the instance or the object literal the call is made in', async () => {
    const { call, sent, code } = adhoc('adhocThisFine.ts');
    expect(code).toContain('$tactiqlThis: this == null ? this : { limit: this.limit, wide: this.wide }');
    // One todo, as the limit was at the call, and its text, as the guard was.
    for (const name of ['load', 'run', 'pending', 'literal']) {
      expect([name, await call(name)]).toEqual([name, ['todo 1']]);
      expect(sent.at(-1)!.limit).toBe(1);
    }
  });

  it('copies the private names of "this" an ad-hoc query reads at the call, under keys the read reads', async () => {
    const { call, sent, code } = adhoc('adhocPrivate.ts');
    expect(code).toContain('$tactiqlThis: this == null ? this : { ["#offset"]: this.#offset }');
    expect(code).toContain('offset: $tactiqlThis["#offset"]');
    expect(code).toContain('"#offset" in $tactiqlThis');
    expect(await call('argument')).toEqual(['todo 2', 'todo 3']);
    expect(sent.at(-1)).toEqual({ offset: 1 });
    expect(await call('body')).toEqual(['todo 1', 'todo 3']);
    expect(await call('both')).toEqual([['todo 1', 1]]);
    expect(await call('accessor')).toEqual(['todo 1', 'todo 2']);
    expect(await call('brand')).toEqual([['todo 1', true]]);
    expect(await call('method')).toEqual([['todo 1', 'limit 1']]);
    // What the message below says to write: `this` is the live object in the read, the argument a const.
    expect(await call('advised')).toEqual([['todo 1', 'limit 2']]);
    expect(await call('load')).toEqual([['todo 1', 1]]);
    // A private method called in the read: `this` is used whole there, so an argument read of it is not copied.
    expect(errors('adhocPrivateErrors.ts')).toEqual(['11:59 TACTIQL1004']);
    expect(compile('adhocPrivateErrors.ts').diagnostics[0]!.message).toContain('also uses whole ("this.#describe()")');
    expect(compile('adhocPrivateErrors.ts').diagnostics[0]!.message).toContain('(const limit = this.#limit;)');
  });

  it('names the kind of query a message is about (api.query(), startPages(), startQuery(), a definition), and what it says to write compiles', async () => {
    const diagnostics = compile('queryKindErrors.ts').diagnostics;
    expect(diagnostics.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`)).toEqual([
      '13:52 TACTIQL1004', '16:32 TACTIQL1101', '21:33 TACTIQL1004', '25:43 TACTIQL1003', '28:88 TACTIQL1003', '33:10 TACTIQL1101', '35:70 TACTIQL1003', '36:64 TACTIQL1101',
    ]);
    const [call, guard, throws, args, feed, start, defined, definedGuard] = diagnostics.map((diagnostic) => diagnostic.message);
    expect(call).toContain('must be known when api.query() is called');
    expect(call).toContain('Compute the value before api.query() (const limit = next();)');
    expect(guard).toContain('Assign it to a const before api.query() (const ok = check();)');
    expect(throws).toContain('before api.query()');
    expect(args).toContain('Keep the result in a const before api.query() (const args = make(n);) and pass it: query.todos(args)');
    expect(feed).toContain('Keep the result in a const before startPages() (const args = first(n);)');
    expect(start).toContain('Assign it to a const before startQuery() (const ok = check();)');
    expect(defined).toContain('Take them as the definition\'s argument, (query, args) => query.todos(args)');
    expect(defined).toContain('startQuery(defined, make(n))');
    expect(definedGuard).toContain('(query, { ok }) => (ok ? ... : ...)');
    expect(diagnostics.map((diagnostic) => diagnostic.message).join('\n')).not.toMatch(/page is requested|startPages\(\)[^]*api\.query|before startQuery\(\)[^]*api\.query/);
    expect(compile('queryKindAdvised.ts').diagnostics).toEqual([]);
    const { call: run, sent } = adhoc('queryKindAdvised.ts');
    expect(await run('call')).toEqual(['todo 1']);
    expect(await run('guard')).toEqual(['todo 1']);
    expect(await run('argsCall', 2)).toEqual(['todo 1', 'todo 2']);
    expect(sent.at(-1)).toEqual({ limit: 2 });
  });

  it('follows what a generic function returns of a callback it is given, wherever the callback sits', async () => {
    for (const name of ['Direct', 'Property', 'PropertySync', 'Destructured', 'Bracket', 'Method', 'Shorthand', 'Declared', 'Nested', 'Element', 'Either']) {
      expect([name, (await run('heldCallbacks.ts', name)).value]).toEqual([name, 'todo 2']);
    }
    // A callback whose code is out of sight, or a function that is not generic in what it returns.
    expect(errors('heldCallbackErrors.ts')).toEqual(['15:10 TACTIQL1001', '19:10 TACTIQL1001', '23:10 TACTIQL1001', '29:10 TACTIQL1001']);
    // (Out of sight, passed on: write the function in sight. Was the fallback, "Receive the data as a parameter".)
    expect(failures(compile('heldCallbackErrors.ts').diagnostics).filter((diagnostic) => diagnostic.line < 29).map((diagnostic) => diagnostic.recipe))
      .toEqual(Array(3).fill('write-the-function-inline'));
  });

  it('reads a parameter typed by the plain values it reads as the data handed to it, or at the type the call names', async () => {
    // Was nothing: `formatAll<{ text: string }>(formats, todo)` selected no field of what it names, and a function typed
    // `(t: { text: string })` given todos where the place passes them read nothing of them.
    for (const [name, value] of [['StructExplicitLiteral', 'todo 2'], ['StructExplicitInterface', 'user 2'], ['StructAlongside', 'todo 2'],
      ['StructBound', 'user 2'], ['StructListItem', 'todo 2 true'],
      ['StructListNested', 'user 2'], ['StructListFilter', '1'], ['StructMethodSignature', 'todo 2']] as const) {
      expect([name, (await run('structuralHanded.ts', name)).value]).toEqual([name, value]);
    }
  });

  it('follows a method of an object literal handed to a generic function of the project as a function in a property', async () => {
    // Was TACTIQL1020 at each (and for `McStructural`, typed by the plain values it reads, nothing read and nothing said).
    for (const name of ['McExplicit', 'McInferred', 'McAsync', 'McGenerator', 'McAsyncGenerator', 'McComputed', 'McNested', 'McHeld',
      'McPassedOn', 'McStructural', 'McGetter']) {
      expect([name, (await run('methodCallbacks.ts', name)).value]).toEqual([name, 'todo 2']);
    }
  });

  it('follows overloaded functions and methods into their implementation', async () => {
    expect((await run('overloads.ts', 'Overloaded')).value).toBe('todo 1');
    expect((await run('overloads.ts', 'OverloadedMethod')).value).toBe('user 2');
    expect((await run('overloads.ts', 'OverloadedReader')).value).toBe('> todo 3');
    // A global declared in a `.d.ts` and implemented in the project is one function to
    // the checker; a module's `.d.ts` stays out of sight.
    expect(errors('declared.ts')).toEqual(['14:23 TACTIQL1007']);
    // What it returns is followed: `.text` of the todo it hands back is selected (its own fragment selects nothing, so it is left out).
    expect(compile('declared.ts').operations[0]!.document).toMatch(/todo\(id: "1"\) \{\n\s+__typename\n\s+text\n/);
  });

  it('computes the members of an arguments object under the guards the call is under', async () => {
    expect((await run('argumentObjects.ts', 'Conditional', undefined)).value).toBe('none');
    expect((await run('argumentObjects.ts', 'Conditional', { limit: 2 })).value).toEqual(['1', '2']);
    expect((await run('argumentObjects.ts', 'AfterReturn', null)).value).toBe('none');
    expect((await run('argumentObjects.ts', 'AfterReturn', { id: '3' })).value).toBe('todo 3');
    expect((await run('argumentObjects.ts', 'PropOfProps', {})).value).toBeUndefined();
    expect((await run('argumentObjects.ts', 'PropOfProps', { paging: { limit: 1, offset: 1 } })).sent).toEqual([
      { operation: 'soundness_argumentObjects_PropOfPropsQuery', variables: { limit: 1, offset: 1, paging: true } },
    ]);
    const variables = compile('argumentObjects.ts').operations.find((operation) => operation.name === 'soundness_argumentObjects_ConditionalQuery')!.variables;
    expect(variables.map((variable) => `${variable.name} = ${variable.expr}`)).toEqual([
      'limit = paging ? paging.limit : undefined', 'offset = paging ? paging.offset : undefined', 'paging = !!(paging)',
    ]);
  });

  it("follows an action's run however it is handed on: what the action reads of its argument is selected where run is called", async () => {
    // Without `done` selected the guard throws at the read; in production the mutation would be sent with id "".
    for (const form of ['Indexed', 'Later', 'InObject', 'Alone', 'Tuple', 'Whole', 'HandedOn']) {
      const { value, sent } = await run('actions.ts', form);
      expect([form, value, sent.at(-1)]).toEqual([form, true, { operation: expect.stringMatching(/deleteTodoMutation$/), variables: { id: '2' } }]);
    }
    // Two components naming their action the same own a fragment each, named after the component.
    expect((await run('actions.ts', 'Renamed')).value).toBeNull();
    expect((await run('actions.ts', 'RenamedToo')).value).toBeNull();
    const fragments = compile('actions.ts').operations.flatMap((operation) => operation.fragments.map((fragment) => fragment.name));
    expect(fragments).toContain('soundness_actions_Renamed_rename_todo');
    expect(fragments).toContain('soundness_actions_RenamedToo_rename_todo');
  });

  it('compiles arguments objects in every form, each member computed under the guards of the call', async () => {
    const ids = async (fn: string, ...args: unknown[]) => (await run('argumentForms.ts', fn, ...args)).value;
    expect(await ids('Spread', { limit: 1 })).toEqual(['2']);
    expect(await ids('SpreadGuarded')).toBe('none');
    expect(await ids('SpreadGuarded', { limit: 2 })).toEqual(['1', '2']);
    expect(await ids('Either', true)).toEqual(['1', '2', '3']);
    expect(await ids('Either', false)).toEqual(['1']);
    // The offset only one side holds is sent: the type of `?:` alone would not have it.
    expect(await ids('EitherConst', true)).toEqual(['2', '3']);
    expect(await ids('EitherConst', false)).toEqual(['1']);
    expect(await ids('EitherGuarded', true)).toBe('none');
    expect(await ids('EitherGuarded', true, { limit: 2 })).toEqual(['1', '2']);
    expect(await ids('EitherGuarded', false, { limit: 2 })).toEqual(['1']);
    expect(await ids('Defaulted')).toEqual(['1', '2']);
    expect(await ids('Defaulted', { limit: 1, offset: 2 })).toEqual(['3']);
    expect(await ids('DefaultedMember', {})).toEqual(['1', '2']);
    expect(await ids('Renamed', { paging: { limit: 1, offset: 1 } })).toEqual(['2']);
    expect((await run('argumentForms.ts', 'Nested', true)).sent[0]!.variables).toEqual({ done: true });
    expect((await run('argumentForms.ts', 'NestedConst', true)).sent[0]!.variables).toEqual({ filter: { done: true } });
    expect(await ids('NestedObject', { done: false })).toEqual(['1', '2']);
    expect(await ids('AsConst')).toEqual(['1', '2']);
    expect(await ids('Satisfies', 1)).toEqual(['1']);
    expect(await ids('SatisfiesConst', 2)).toEqual(['1', '2']);
    expect(await ids('Assigned', true)).toEqual(['1', '2', '3']);
    expect(await ids('Assigned', false)).toEqual(['1']);
    expect(await ids('AssignedLet', true)).toEqual(['1', '2', '3']);
    expect(await ids('AssignedLet', false)).toEqual(['1']);
    // What cannot be computed where the query starts names the part, and what the message says to write compiles.
    expect(errors('argumentFormErrors.ts')).toEqual(['11:23 TACTIQL1003', '17:23 TACTIQL1003', '23:24 TACTIQL1003', '31:18 TACTIQL1004']);
    const [call, wide, either, after] = compile('argumentFormErrors.ts').diagnostics.map((diagnostic) => diagnostic.message);
    expect(call).toContain('(const args = make(paging);) and pass it: q.todos({ ...args, offset: 1 })');
    expect(wide).toContain('"settings" is Settings. Write them out: q.todos({ limit: settings.limit, offset: 1 })');
    expect(either).toContain('(in "big ? make(paging) : SMALL")');
    expect(either).toContain('pass it: q.todos(big ? args : SMALL)');
    expect(after).toContain('compute the final value before startQuery()');
    const fine = async (fn: string, ...args: unknown[]) => (await run('argumentFormFine.ts', fn, ...args)).value;
    // `{ offset: 1, ...base }`: the spread's offset where it has one, else 1.
    expect(await fine('SpreadUnder', { limit: 1 })).toEqual(['2']);
    expect(await fine('SpreadUnder', { limit: 2, offset: 0 })).toEqual(['1', '2']);
    expect(await fine('SpreadUnder', { limit: 2, offset: undefined })).toEqual(['1', '2']);
    expect(await fine('SpreadOver', { limit: 1 })).toEqual(['2']);
    expect(await fine('SpreadOver', { limit: 2, offset: 0 })).toEqual(['1', '2']);
    expect(await fine('SpreadCall', { limit: 1 })).toEqual(['2', '3']);
    expect(await fine('SpreadWide', { limit: 1, theme: 'dark' })).toEqual(['2']);
    expect(await fine('EitherCall', true, { limit: 1 })).toEqual(['1', '2']);
    expect(await fine('EitherCall', false, { limit: 1 })).toEqual(['1']);
    expect(await fine('AssignedAfter', true)).toEqual(['1', '2', '3']);
  });

  it('copies an arguments object an ad-hoc query reads whole, spreads or picks one of at the call', async () => {
    const { call } = adhoc('argumentFormsAdhoc.ts');
    expect(await call('spread')).toEqual(['1']);
    expect(await call('either', true)).toEqual(['2', '3']);
    expect(await call('either', false)).toEqual(['1']);
    expect(await call('whole')).toEqual(['1']);
    // A nested input object changed in flight: sent as of the call, and read as sent.
    const { call: nested, sent } = adhoc('argumentFormsAdhoc.ts');
    expect(await nested('nested')).toEqual(['1', '2']);
    expect(sent).toEqual([{ limit: 2, filter: { done: true, authorIds: ['u1'] } }]);
    // A recursive input type, nested 11 deep and changed at its deepest while in flight: sent and read as of the call.
    const { call: recursive, sent: sentRecursive } = adhoc('argumentFormsAdhoc.ts');
    expect(await recursive('recursive')).toEqual(['1', '2', '3']);
    let filter: Record<string, unknown> = { done: true };
    for (let depth = 0; depth < 10; depth++) filter = { and: [filter] };
    expect(JSON.parse(JSON.stringify(sentRecursive))).toEqual([{ limit: 3, filter }]);
  });

  it('runs each form of the actions, captures and grouping rounds with a feature of the rounds merged since', async () => {
    const value = async (fn: string, ...args: unknown[]) => (await run('sweep.ts', fn, ...args)).value;
    const flip = (p: { on: boolean }) => () => void (p.on = true);
    // A registry's callbacks read the grouped todos.
    const rows = [['todo 1', 'user 1'], ['todo 3', 'user 3'], ['todo 2', 'user 2']];
    expect(await value('RegistryGroup')).toEqual(rows);
    expect(await value('RegistryTakenOut', 'text')).toEqual(['todo 1', 'todo 2', 'todo 3']);
    expect(await value('RegistryTakenOut', 'done')).toEqual([false, true, false]);
    expect(await value('RegistryRecord')).toEqual(rows);
    // A hidden call turns the guard on between the start and the read: the field is there.
    const off = () => ({ on: false });
    let p = off();
    expect(await value('HiddenGroup', p, flip(p))).toEqual(['user 1', 'user 2', 'user 3']);
    p = off();
    expect(await value('HiddenArguments', p, { limit: 2 }, flip(p))).toEqual(['todo 1', 'todo 2']);
    p = off();
    const action = await run('sweep.ts', 'HiddenAction', p, flip(p));
    expect([action.value, action.sent.at(-1)!.variables]).toEqual([true, { id: '2' }]);
    // A fragment argument computed from a prop, and a value every query computes, on the grouped todos.
    expect(await value('PropArgumentGroup', { size: 5 })).toEqual(['avatar-10', 'avatar-10', 'avatar-10']);
    expect(await value('PropArgumentRecord', { size: 5 })).toEqual([['avatar-12'], ['avatar-12'], ['avatar-12']]);
    expect(await value('AmbientGroup')).toEqual(['avatar-80', 'avatar-80', 'avatar-80']);
    expect(await value('AmbientTakenOut')).toEqual(['avatar-80', 'avatar-80', 'avatar-80']);
    // An action next to a nested feed, run with a node of a later page.
    const feed = await run('sweep.ts', 'FeedAction');
    expect([feed.value, feed.sent.at(-1)!.variables]).toEqual([true, { id: 'todo 03' }]);
    const tuple = await run('sweep.ts', 'FeedActionTuple');
    expect([tuple.value, tuple.sent.at(-1)!.variables]).toEqual([true, { id: 'user 1' }]);
    // A feed in a list or tuple.
    expect((await run('sweepTuple.ts', 'Only')).value).toBe('todo 01');
    expect((await run('sweepTuple.ts', 'Indexed')).value).toBe('todo 01');
    expect((await run('sweepTuple.ts', 'Local')).value).toBe('todo 03');
    const later = await run('sweepTuple.ts', 'TupleFeedAction');
    expect([later.value, later.sent.at(-1)!.variables]).toEqual([true, { id: 'user 3' }]);
    // api.query() captures, changed while the request is in flight.
    const { call } = adhoc('sweepAdhoc.ts');
    expect(await call('registry')).toEqual([['todo 1', 'user 1']]);
    expect(await call('ambient')).toEqual(['avatar-80']);
    expect(await call('hidden', () => {})).toEqual(['1']);
    expect(await call('board')).toEqual(['1']);
    // What does not compile says what to write, and that is sweepAdhoc.ts's Board.
    expect(errors('sweepErrors.ts')).toEqual(['12:67 TACTIQL1003']);
    expect(compile('sweepErrors.ts').diagnostics[0]!.message).toContain('Write them out: query.todos({ limit: this.limit, offset: 0 } as { limit: number; offset: number })');
  });

  it('reads what either of two things a hook returns holds: one of two actions, an early return, own ?? fallback, one of two parameters, its own fields under @include', async () => {
    expect(compile('hookBranches.ts').diagnostics).toEqual([]);
    const sent = async (fn: string, ...args: unknown[]) => {
      const { value, sent } = await run('hookBranches.ts', fn, ...args);
      return [value, sent.at(-1)!.variables];
    };
    // Without `done` and `text` selected on the todo the guard throws at the read.
    expect(await sent('EitherAction', false)).toEqual([true, { id: '2' }]);
    expect(await sent('EitherAction', true)).toEqual([true, { text: 'todo 2' }]);
    expect(await sent('EarlyAction', false)).toEqual([true, { id: '2' }]);
    expect(await sent('EarlyAction', true)).toEqual([true, { text: 'todo 2' }]);
    expect(await sent('FallbackAction')).toEqual([true, { id: '2' }]);
    expect((await run('hookBranches.ts', 'PickParameter', true)).value).toBe('todo 1');
    expect((await run('hookBranches.ts', 'PickParameter', false)).value).toBe('todo 2');
    expect((await run('hookBranches.ts', 'OrParameter')).value).toBe('todo 9');
    const person = await run('hookBranches.ts', 'OwnQuery', false);
    expect([person.value, person.sent[0]!.variables]).toEqual(['user 2', { mine: false, not_mine: true }]);
    expect((await run('hookBranches.ts', 'EarlyEmpty', true)).value).toEqual(['todo 1', 'todo 2']);
    expect((await run('hookBranches.ts', 'EarlyEmpty', false)).value).toEqual([]);
  });

  it("selects what an action reads where a reader of a context its provider puts run in calls it: one action, an object of several, another module", () => {
    // (A provider is JSX, which the runner does not run: each reader's query is checked to select what its action reads.)
    expect(compile('contextActionsProvider.tsx').diagnostics).toEqual([]);
    const selected = Object.entries(documents('contextActions.tsx'))
      .filter(([name]) => name.endsWith('Query'))
      .map(([name, document]) => [name, ['done', 'text'].filter((field) => new RegExp(`\\b${field}\\b`).test(document))]);
    expect(selected).toEqual([
      ['contextActions_LocalReaderQuery', ['done']], ['contextActions_OtherModuleQuery', ['done']], ['contextActions_DestructuredQuery', ['text']],
      ['contextActions_ThroughConstQuery', ['done']], ['contextActions_OnTheReadQuery', ['text']],
    ]);
  });

  it('selects what the readers of a context typed with some of a schema type\'s fields read, an object field among them', () => {
    // Was `author { name }` alone for each: the value was taken as an object of the app's, `text` a member holding no data.
    const selected = Object.entries(documents('contextPicked.tsx'))
      .map(([name, document]) => [name.replace(/^contextPicked_|Query$/g, ''), /\btext\b/.test(document), /\bauthor\b/.test(document) && /\bname\b/.test(document)]);
    expect(selected).toEqual(['ProvidesPicked', 'ProvidesOmitted', 'ProvidesPartlyPicked', 'ProvidesReadonlyPicked', 'ProvidesExtended', 'ProvidesHolder']
      .map((name) => [name, true, true]));
  });

  it("selects what the caller of an action's run reads of the mutation result the action returns", async () => {
    expect((await run('actions.ts', 'ReturnsInline')).value).toBe('inline');
    expect((await run('actions.ts', 'ReturnsFromBlock')).value).toBe('user 9');
    expect((await run('actions.ts', 'ReturnsNamed')).value).toBe(false);
    expect((await run('actions.ts', 'ReturnsUnread')).value).toBe('sent');
    expect((await run('actions.ts', 'ReturnsWithData')).value).toEqual(['todo 2', false]);
    const document = (name: string) => compile('actions.ts').operations.find((operation) => operation.name === `soundness_actions_${name}_addTodoMutation`)!.document.replace(/\s+/g, ' ');
    expect(document('ReturnsUnread')).toContain('addTodo(text: $text) { __typename }');
  });

  it('merges what callers read from a hook\'s mutation or subscription result into its operation', async () => {
    // A returned function that performs the mutation, alone and in an object.
    expect((await run('executorHooks.ts', 'Add')).value).toBe('9');
    // The fixture server has no updateTodo: it resolves to null.
    expect((await run('executorHooks.ts', 'Actions')).value).toEqual(['y', undefined]);
    const operations = compile('executorHooks.ts').operations;
    const fragments = (name: string) => operations.find((operation) => operation.name === `executorHooks_${name}`)!.fragments.map((fragment) => fragment.name);
    // A returned event and a reducer's value; callers in another module too.
    expect(fragments('useLatest_todoAddedSubscription')).toEqual(['executorCallers_Elsewhere_useLatest', 'executorHooks_Latest_useLatest']);
    expect(fragments('useAll_todoAddedSubscription')).toEqual(['executorHooks_All_useAll']);
    expect(fragments('useAddTodo_addTodoMutation')).toEqual(['executorCallers_Elsewhere_useAddTodo_result', 'executorHooks_Add_useAddTodo_result']);
    const document = (name: string) => operations.find((operation) => operation.name === `executorHooks_${name}`)!.document.replace(/\s+/g, ' ');
    expect(document('useLatest_todoAddedSubscription')).toContain('todoAdded(authorId: $authorId) { __typename author { __typename name } text }');
    expect(document('useAll_todoAddedSubscription')).toContain('todoAdded(authorId: $authorId) { __typename done }');
    expect(document('update_updateTodoMutation')).toContain('updateTodo(input: {id: $id}) { __typename done text }');
    expect(compile('../hooks/executorCallers.ts').diagnostics).toEqual([]);
  });

  it('selects what every place a value is handed on to can read', async () => {
    // Each function returns the value as the place it was handed to holds it; the
    // test reads `text` from it, out of the compiler's sight, through the guard.
    const positions = [
      'Annotation', 'Return', 'ArrowBody', 'Cast', 'Satisfies', 'ObjectMember', 'ShorthandMember', 'ArrayElement',
      'ArraySpread', 'CallArgument', 'NewArgument', 'Assignment', 'ParameterDefault', 'BindingDefault', 'Yield',
      'Await', 'Union', 'IndexSignature', 'NumericIndex', 'PatternIndex', 'Computed', 'ComputedSpread', 'Bracket',
    ];
    for (const position of positions) {
      const { value } = await run('sinks.ts', position);
      expect([position, (value as { text: string }).text]).toEqual([position, 'todo 1']);
    }
    const sinks = documents('sinks.ts');
    expect(Object.keys(sinks).sort()).toEqual([...positions, 'TemplateSpan'].map((name) => `soundness_sinks_${name}Query`).sort());
    // A template span reads a string, and hands nothing on.
    expect(sinks.soundness_sinks_TemplateSpanQuery).not.toContain('text');
    const jsx = documents('sinksJsx.tsx');
    for (const name of ['JsxAttribute', 'JsxSpread', 'JsxChild', 'NewArgument']) {
      expect([name, /\btext\b/.test(jsx[`sinksJsx_${name}Query`]!)]).toEqual([name, true]);
    }
  });

  it('selects what an index signature or a union types, however the key is written and wherever the object comes from', async () => {
    // [function prefix, key the caller reads, arguments]: each written inline, returned by
    // a helper, awaited from an async helper and spread into a copy.
    const keys: [string, string | number, unknown[]][] = [
      ['Named', 'item', []],
      ['Numeric', 42, []],
      ['Pattern', 'item-42', []],
      ['ComputedConst', 'item-42', []],
      ['ComputedParam', 'item-42', ['item-42']],
      ['Signed', -2, []],
      ['NotANumber', NaN, []],
    ];
    for (const [key, read, args] of keys) {
      for (const source of ['Inline', 'Helper', 'Awaited', 'Spread']) {
        const { value } = await run('structuralKeys.ts', `${key}${source}`, ...args);
        expect([key, source, (value as Record<string | number, { text: string }>)[read]!.text]).toEqual([key, source, 'todo 1']);
      }
    }
    for (const source of ['Inline', 'Helper', 'Awaited', 'Spread']) {
      const a = (await run('structuralKeys.ts', `Union${source}`, true)).value as { a: { text: string } };
      const b = (await run('structuralKeys.ts', `Union${source}`, false)).value as { b: { done: boolean } };
      expect([source, a.a.text, b.b.done]).toEqual([source, 'todo 1', false]);
    }
  });

  it('selects what each member of a union a value is handed on as can read', async () => {
    expect((await run('unions.ts', 'PropertyUnion', true)).value).toBe('todo 1');
    expect((await run('unions.ts', 'PropertyUnion', false)).value).toBe('todo 1');
    expect(((await run('unions.ts', 'Discriminated', true)).value as { v: { text: string } }).v.text).toBe('todo 1');
    expect(((await run('unions.ts', 'Discriminated', false)).value as { v: { name: string } }).v.name).toBe('user 0');
  });

  it('rejects schema data cast back from a type that says nothing about its fields', () => {
    expect(errors('erased.ts')).toEqual([
      '17:10 TACTIQL1001', '7:11 TACTIQL1001', '12:11 TACTIQL1001', '34:15 TACTIQL1001', '39:25 TACTIQL1001',
    ]);
    expect(compile('erased.ts').diagnostics[1]!.message).toContain('"todo" passes through any here and comes back typed as { text: string; }');
    // Object.entries of an alias takes its index-signature overload, so what it and Object.fromEntries give back holds the
    // schema types: still "todo" passing through them and cast back, not "Object.entries(todo)" that cannot be traced.
    expect(compile('erased.ts').diagnostics[2]!.message).toContain('"todo" passes through Object.entries and Object.fromEntries here and comes back typed as { text: string; }');
    // (Through any or an index signature of any, as through unknown: was the fallback, "Receive the data as a parameter".)
    expect(compile('erased.ts').diagnostics[3]!.message).toContain('A cast hides schema data');
    expect(compile('erased.ts').diagnostics.map((diagnostic) => diagnostic.recipe)).toEqual(Array(5).fill('drop-the-cast'));
    expect(compile('erased.ts').operations.find((operation) => operation.name === 'erased_FieldOnlyQuery')!.document).toContain('text');
    expect(compile('erased.ts').operations.find((operation) => operation.name === 'erased_ScalarFieldQuery')!.document).toContain('text');
  });

  it('knows hooks under other names, and fetches what is read from an earlier render unconditionally', () => {
    const { diagnostics, operations } = compile('renders.ts');
    expect(failures(diagnostics)).toEqual([]);
    const document = (name: string) => operations.find((operation) => operation.name === `renders_${name}Query`)!.document;
    // State given the query's data in its component: followed, and fetched whatever the condition of the read.
    expect(document('AliasedState')).toMatch(/\btext\b(?! @include)/);
    expect(document('Memoized')).toMatch(/\btext\b(?! @include)/);
    expect(document('Deferred')).toMatch(/\btext\b(?! @include)/);
    expect(document('Current')).toContain('text @include(if: $show)');
  });

  it('knows hooks through namespaces, re-exports under other names and literal keys', () => {
    const { diagnostics, operations } = compile('rendersNamespace.ts');
    expect(failures(diagnostics)).toEqual([]);
    const document = (name: string) => operations.find((operation) => operation.name === `rendersNamespace_${name}Query`)!.document;
    expect(document('NamespaceState')).toMatch(/\btext\b(?! @include)/);
    expect(document('NamespaceDeferred')).toMatch(/\btext\b(?! @include)/);
    expect(document('BracketDeferred')).toMatch(/\btext\b(?! @include)/);
  });

  it("follows a function of the project named as a render hook for what its code does, not as React's hook", () => {
    // Found by AN's probes of group C (9b). Was: a provider's value made by the project's own useMemo, which wraps what
    // its function returns, was taken for what the function returns, and what its readers read was in no query (no author).
    const sent = documents('ownRenderHooks.tsx');
    for (const name of ['OwnHookHeld', 'OwnHookStraight']) {
      expect([name, flat(sent[`ownRenderHooks_${name}Query`]!)]).toEqual([name, expect.stringMatching(/on Todo \{ __typename author \{ __typename name \} \}/)]);
    }
  });

  it('classifies a library hook and a built-in mutator however the callee is written', () => {
    // Callee syntax: by name, a dot, a literal or template key, a key the checker knows,
    // a const alias, an alias of a key, a destructured binding.
    const syntaxes = ['Direct', 'Namespace', 'Bracket', 'TemplateKey', 'ConstKey', 'ConstAlias', 'AliasOfKey', 'Destructured'];
    const { diagnostics, operations } = compile('rendersSyntax.ts');
    const document = (name: string) => operations.find((operation) => operation.name === `rendersSyntax_${name}Query`)!.document;
    for (const syntax of syntaxes) {
      // What is read from an earlier render's value is fetched whatever the condition of the read:
      // a deferred value, and state given the query's data in its component.
      expect([syntax, document(`Deferred${syntax}`)]).toEqual([syntax, expect.stringMatching(/\btext\b(?! @include)/)]);
      expect([syntax, document(`State${syntax}`)]).toEqual([syntax, expect.stringMatching(/\btext\b(?! @include)/)]);
    }
    expect(failures(diagnostics)).toEqual([]);
    // Every way of calling Object.assign, Reflect.set and Array#push after the query starts,
    // and a mutator called on a union of array types.
    const source = readFileSync(file('mutatorErrors.ts'), 'utf8').split('\n');
    const reads = source.flatMap((line, index) => (line.includes('q.todos(') ? [`${index + 1}:27 TACTIQL1004`] : []));
    expect(reads).toHaveLength(22);
    expect(staleReads('mutatorErrors.ts')).toEqual(reads);
  });

  it('reads what functions passed to a generic function return', async () => {
    expect((await run('factories.ts', 'Factory')).value).toBe('todo 2');
    expect((await run('factories.ts', 'InlineFactory')).value).toBe('todo 3');
    expect((await run('factories.ts', 'DeclaredFactory')).value).toBe('todo 2');
    // Through an async wrapper that awaits what the callback returns.
    expect((await run('factories.ts', 'AsyncFactory')).value).toBe('todo 2');
    expect(errors('factoryErrors.ts')).toEqual(['10:10 TACTIQL1001']);
    expect(compile('factoryErrors.ts').diagnostics[0]!.message).toContain('"make" is a function whose code the compiler cannot see');
    expect(compile('factoryErrors.ts').diagnostics[0]!.recipe).toBe('write-the-function-inline');
    expect(documents('factoriesJsx.tsx').factoriesJsx_PropFactoryQuery!.replace(/\s+/g, ' ')).toContain('todo(id: "2") { __typename text }');
  });

  it('fetches what callbacks read of the data the function they are passed to calls them with', async () => {
    expect((await run('callbacks.ts', 'Selected')).value).toEqual(['todo 1', false, 'todo 2', true]);
    expect((await run('callbacks.ts', 'RenderProp')).value).toEqual(['0: user 1', '1: user 2']);
    // Passed on through two functions, the second time in a rest spread.
    expect((await run('callbacks.ts', 'Chain')).value).toEqual(['todo 1', 'todo 2', 'todo 3']);
    // The callee starts the query: what every caller reads is in it.
    expect((await run('callbacks.ts', 'PickDone')).value).toEqual([false]);
    expect((await run('callbacks.ts', 'PickAuthor')).value).toEqual(['user 1']);
    // Handed to a list method by reference; an optional one, called with `?.`.
    expect((await run('callbacks.ts', 'MapByReference', true)).value).toEqual(['todo 1', 'todo 2', 'u1', 'u2']);
    expect((await run('callbacks.ts', 'MapByReference', false)).value).toEqual(['todo 1', 'todo 2']);
    // What a callback returns of what it is given, read by the callee.
    expect((await run('callbacks.ts', 'Chosen')).value).toBe('todo 2');
    // Called by a fragment function with the data of a mutation result.
    expect((await run('callbacks.ts', 'Added')).value).toBe('new by user 9');
  });

  it('finds a callback in an object however the object is written, and only the one that runs', async () => {
    for (const fn of ['Held', 'Method', 'Getter', 'ComputedKey', 'SpreadConst', 'Overridden', 'OverriddenBySpread', 'Member', 'TupleSpread']) {
      expect([fn, (await run('callbackObjects.ts', fn)).value]).toEqual([fn, 'todo 1']);
    }
    // Every argument a spread hands the callback, after an explicit one or as a list.
    expect((await run('callbackObjects.ts', 'SpreadAfter')).value).toBe('todo 1 true');
    expect((await run('callbackObjects.ts', 'SpreadList')).value).toBe('todo 1 true');
    // An overridden callback never runs: it adds nothing to the document.
    const docs = documents('callbackObjects.ts');
    expect(docs.callbackObjects_pickOverriddenQuery).not.toContain('author');
    expect(docs.callbackObjects_pickLaterQuery).not.toContain('author');
    expect(errors('callbackObjectErrors.ts')).toEqual([
      // A computed key that may be "cb", and objects from code out of sight.
      '11:56 TACTIQL1001',
      '11:36 TACTIQL1055',
      '15:15 TACTIQL1055',
      '19:20 TACTIQL1055',
    ]);
  });

  it('selects a narrowing by type predicate or assertion through an inline fragment, and rejects a type the data cannot be', async () => {
    expect((await run('narrowedTypes.ts', 'NodePredicate', 'u3')).value).toBe('user 3');
    expect((await run('narrowedTypes.ts', 'NodePredicate', '2')).value).toBe('2');
    expect((await run('narrowedTypes.ts', 'NodeAssertion', '2')).value).toBe('todo 2');
    expect((await run('narrowedTypes.ts', 'SearchPredicate', 'x')).value).toEqual(['todo 1', 'user 2']);
    expect((await run('narrowedTypes.ts', 'OwnProperty')).value).toBe('todo 1 own');
    expect(errors('narrowedTypeErrors.ts')).toEqual([
      // A predicate, an assertion, through unknown, a cast, a structural predicate, an intersection.
      '17:25 TACTIQL1085',
      '24:10 TACTIQL1085',
      '29:28 TACTIQL1085',
      '35:10 TACTIQL1001',
      '40:26 TACTIQL1085',
      '44:10 TACTIQL1085',
      '53:10 TACTIQL1085',
    ]);
    // Each names what gives the data the type it cannot be.
    const messages = compile('narrowedTypeErrors.ts').diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1085').map((diagnostic) => diagnostic.message);
    expect(messages[0]).toContain('a check that narrows "todo" gives it a type it cannot be');
    expect(messages[4]).toContain('the declared type of "props.todo" (Todo & { name: string; })');
    expect(messages[5]).toContain('the declared return type of "lie" (User)');
  });

  it('names a context made inside a function of the project where what it gives or is given is not followed', () => {
    expect(errors('contextFactoryErrors.tsx')).toEqual(['19:14 TACTIQL1001', '24:11 TACTIQL1055']);
    for (const diagnostic of compile('contextFactoryErrors.tsx').diagnostics) {
      expect(diagnostic.message).toContain('is made by "createSafeContext" (`createSafeContext<Todo>()`), which makes a context inside a function');
    }
  });

  it('follows a binding declared again with var', async () => {
    expect((await run('redeclared.ts', 'Redeclared')).value).toBe('todo 2');
    expect((await run('redeclared.ts', 'RedeclaredInLoop')).value).toBe('todo 3');
  });

  it('reads page one of a nested feed from its parent and later pages through the entity, for each entity', async () => {
    const authors = await run('nestedPages.ts', 'Authors', 2, false);
    expect(authors.value).toEqual([['user 1', ['todo 11', 'todo 12', 'todo 13']], ['user 2', ['todo 21', 'todo 22', 'todo 23']]]);
    expect(authors.sent).toMatchInlineSnapshot(`
      [
        {
          "operation": "nestedPages_AuthorsQuery",
          "variables": {
            "done": false,
            "first": 2,
            "not_done": true,
          },
        },
        {
          "operation": "nestedPages_authorTodos_feedPagesQuery",
          "variables": {
            "after": "12",
            "done": false,
            "first": 2,
            "id": "u1",
            "not_done": true,
          },
        },
        {
          "operation": "nestedPages_authorTodos_feedPagesQuery",
          "variables": {
            "after": "22",
            "done": false,
            "first": 2,
            "id": "u2",
            "not_done": true,
          },
        },
      ]
    `);
    expect((await run('nestedPages.ts', 'Authors', 1, true)).value).toEqual([['user 1', [false, false, false]], ['user 2', [false, false, false]]]);
    const root = await run('nestedPages.ts', 'RootFeed', 2);
    expect(root.value).toEqual(['user 0', ['todo 1', 'todo 2', 'todo 3']]);
    expect(root.sent).toMatchInlineSnapshot(`
      [
        {
          "operation": "nestedPages_RootFeedQuery",
          "variables": {
            "size": 2,
          },
        },
        {
          "operation": "nestedPages_RootFeed_feedPagesQuery",
          "variables": {
            "after": "2",
            "size": 2,
          },
        },
      ]
    `);
  });

  it.each([
    ['Const', (value: Record<string, number>): void => void (value.first = 1)],
    ['Signal', (value: Record<string, number>): void => void (value.value = 1)],
    ['Prop', (value: Record<string, number>): void => void (value.first = 1)],
  ] as const)('checks page one of a nested feed against its parent\'s variables and later pages against its own (%s)', async (name, change) => {
    /** Changes the value the page function reads just before the page `on` is read. */
    const touch = (on: number) => {
      let page = 0;
      return (value: Record<string, number>) => void (++page === on && change(value));
    };
    const fine = await run('nestedPagesAmbient.ts', name, touch(0));
    expect(fine.value).toEqual(['todo 01', 'todo 02', 'todo 03']);
    expect(fine.sent.map((sent) => sent.operation)).toEqual([`nestedPagesAmbient_${name}Query`, `nestedPagesAmbient_${name.toLowerCase()}Todos_feedPagesQuery`]);
    // Page one comes with the parent's query, which was started with the value before the change.
    await expect(run('nestedPagesAmbient.ts', name, touch(1))).rejects.toThrow(
      new RegExp(`"todoPages" is read from the data of nestedPagesAmbient_${name}Query at viewer with first = 1, but .* with (\\$\\w+ = )?2 for it`),
    );
    // Page two was requested with the value before the change, made before it is read.
    await expect(run('nestedPagesAmbient.ts', name, touch(2))).rejects.toThrow(
      new RegExp(`"todoPages" is read from the data of nestedPagesAmbient_${name.toLowerCase()}Todos_feedPagesQuery .*with first = 1, but .* with \\$(first|size) = 2 for it`),
    );
  });

  it('checks page one of a nested feed reading a context against the context where the parent\'s query starts', async () => {
    try {
      provided = undefined;
      expect((await run('nestedPagesAmbient.ts', 'Context', () => {})).value).toEqual(['todo 01', 'todo 02', 'todo 03']);
      // A provider out of sight between the start and the reader: page one says which context.
      await expect(run('nestedPagesAmbient.ts', 'Context', () => provide({ first: 1 }))).rejects.toThrow(
        /"todoPages" is read from the data of nestedPagesAmbient_ContextQuery at viewer with first = 1, but .* with \$first = 2 for it, read from Prefs where the query starts/,
      );
    } finally {
      provided = undefined;
    }
  });

  it('fetches what a reader of a feed definition reads, page by page, and checks each page\'s arguments', async () => {
    const first = await run('feedDefinitions.ts', 'DefinedFeed', true, false);
    expect(first.value).toEqual({ items: ['todo 1', 'todo 2', 'todo 3'], viewer: 'user 0', authors: ['user 1', 'user 2', 'user 3'] });
    // The viewer with the first page only: the condition on the page parameter is computed for each page.
    expect(first.sent.map((sent) => sent.operation)).toEqual(['feedDefinitions_todoFeedPagesQuery', 'feedDefinitions_todoFeedPagesQuery']);
    expect(first.sent.map((sent) => sent.variables!.after ?? null)).toEqual([null, '2']);
    expect(Object.values(first.sent[0]!.variables!).filter((value) => typeof value === 'boolean')).toContain(true);
    expect(Object.values(first.sent[1]!.variables!).filter((value) => typeof value === 'boolean')).not.toContain(true);
    expect((await run('feedDefinitions.ts', 'DefinedFeed', false, true)).value).toEqual({ items: [false, true, false], viewer: null, authors: ['user 1', 'user 2', 'user 3'] });
  });

  it('fetches what is read through the pages of startPages(), page by page', async () => {
    const cursor = await run('pages.ts', 'CursorFeed', 2, true);
    expect(cursor.value).toEqual({ texts: ['todo 1', 'todo 2', 'todo 3'], viewer: 'user 0', authors: ['user 1', 'user 2', 'user 3'] });
    expect(cursor.sent).toEqual([
      { operation: 'pages_CursorFeed_feedPagesQuery', variables: { size: 2, after: null, include: true } },
      { operation: 'pages_CursorFeed_feedPagesQuery', variables: { size: 2, after: '2', include: false } },
    ]);
    expect((await run('pages.ts', 'CursorFeed', 5, false)).value).toEqual({ texts: ['todo 1', 'todo 2', 'todo 3'], viewer: null, authors: ['user 1', 'user 2', 'user 3'] });
    const offsets = await run('pages.ts', 'OffsetFeed', true);
    expect(offsets.value).toEqual([false, true, false]);
    expect(offsets.sent.map((sent) => sent.variables)).toEqual([
      { offset: 0, showDone: true, not_showDone: false },
      { offset: 2, showDone: true, not_showDone: false },
    ]);
    expect((await run('pages.ts', 'OffsetFeed', false)).value).toEqual(['todo 1', 'todo 2', 'todo 3']);
  });

  it('makes a guard read with peek() of a module-level signal an @include computed where the query starts, like .value', async () => {
    expect(compile('peekGuards.ts').diagnostics).toEqual([]);
    const { peekGuards_ShownQuery: peeked, peekGuards_ValuedQuery: valued } = documents('peekGuards.ts');
    expect(peeked).toContain('text @include(if: $showDescription)');
    expect(peeked).toContain('author @include(if: $showDescription)');
    expect(valued).toContain('text @include(if: $showDescription)');
    const on = await run('peekGuards.ts', 'Peeked', true);
    expect(on.value).toEqual(['2', 'todo 2', 'user 2']);
    expect(on.sent.map((request) => request.variables)).toEqual([{ id: '2', showDescription: true }]);
    const off = await run('peekGuards.ts', 'Peeked', false);
    expect(off.value).toEqual(['2', false, 'hidden']);
    expect(off.sent.map((request) => request.variables)).toEqual([{ id: '2', showDescription: false }]);
    expect((await run('peekGuards.ts', 'Valued', false)).value).toEqual(['3', false]);
    // A write between the start and the read widens it, as it does `.value`.
    expect(documents('peekGuards.ts').peekGuards_WrittenQuery).toMatch(/\n\s+text\n/);
    expect((await run('peekGuards.ts', 'Written', true)).value).toEqual(['1', 'todo 1']);
  });

  it('reads the pages of a feed handed to a component as a prop, page by page (review F13)', async () => {
    expect(compile('feedProps.ts').diagnostics).toEqual([]);
    const { value, sent } = await run('feedProps.ts', 'FeedAsProp');
    expect(value).toEqual([['todo 01 false', 'todo 02 false', 'todo 03 false'], ['user 1', 'user 2', 'user 3'], 'function', false]);
    expect(sent.map((request) => request.operation)).toEqual(['feedProps_FeedAsPropQuery', 'feedProps_useUserFeedPagesQuery']);
  });

  it.each([
    ['At', [], 'todo 1'],
    ['Spread', [], ['todo 1']],
    ['Loop', [], ['user 1']],
    ['Reduce', [], 6],
    ['ObjectParam', [2], [[['todo 1','todo 2'], ['todo 3']], 'user 0']],
    ['CapturedGuard', [2, true], [['todo 1','todo 2','todo 3'], 'user 0']],
    ['CapturedGuard', [2, false], [['todo 1','todo 2','todo 3'], undefined]],
    ['HookTwoCallers', [], ['todo 1', true]],
    ['LocallyBoundGuard', [true], ['user 1','user 2','todo 3']],
    ['LocallyBoundGuard', [false], ['todo 1','todo 2','todo 3']],
    ['NextGuardOutside', [true], ['1','2','3']],
    ['NextGuardOutside', [false], ['1','2','3']],
    ['ComputedReturn', [], ['todo 1','todo 2','user 3']],
    ['ShadowedGuard', [1], ['todo 1','todo 2','todo 3']],
    ['ShadowedGuard', [0], [false, true, false]],
    ['DestructuredShadowedGuard', [1], ['todo 1','todo 2','todo 3']],
    ['ShadowedHookGuard', [0], [false, true]],
    ['CaptureViaArgument', [true], [false,true]],
    ['CapturedFragmentArg', [16], ['avatar-16','avatar-16','avatar-16']],
    ['ExtractedRest', [], ['todo 3']],
    ['ParamGuardUnknownName', [2], ['1','2','3']],
    ['ParamInFragmentArgument', [], ['1','2','3']],
    ['ConditionalDefault', [2], ['todo 1','todo 2','todo 3']],
    ['StructuredSpread', [], ['todo 1','todo 2','todo 3']],
    ['ParamInPageFragment', [], ['avatar-5','avatar-7']],
  ] as const)('review: %s(%j)', async (fn, args, expected) => {
    expect((await run(`pages-review-${fn}.ts`, fn, ...args)).value).toEqual(expected);
  });
  it('binds the second function\'s page parameter, and values computed from it, to page variables', async () => {
    const [document] = Object.values(documents('pages-review-ParamInFragmentArgument.ts'));
    expect(document).toContain('author @include(if: $include)');
    expect(document).toContain('avatar(size: $size)');
    const { value, sent } = await run('pages-review-ParamInFragmentArgument.ts', 'ParamInFragmentArgument');
    expect(value).toEqual(['1', '2', '3']);
    expect(sent.map(({ variables }) => variables)).toEqual([
      { offset: 0, include: true, size: 5 },
      { offset: 2, include: false, size: 0 },
    ]);
  });

  it('keeps a value of the component named like the page parameter apart from it', async () => {
    for (const name of ['ShadowedGuard', 'DestructuredShadowedGuard']) {
      const [document] = Object.values(documents(`pages-review-${name}.ts`));
      expect([name, document]).toEqual([name, expect.stringContaining('text @include(if: $include)')]);
      const { sent } = await run(`pages-review-${name}.ts`, name, 1);
      expect(sent.map(({ variables }) => variables)).toEqual([
        { offset: 0, include: true, include_2: false },
        { offset: 2, include: true, include_2: false },
      ]);
    }
  });

  it.each([
    ['pagesArrayMethods.ts', {
      Slice: ['todo 3'], Filter: ['todo 1', 'todo 2'], At: ['todo 3'], ToReversed: ['todo 3', 'todo 1', 'todo 2'],
      Concat: ['todo 1', 'todo 2', 'todo 3', 'todo 1', 'todo 2', 'todo 3'], SpreadArray: ['todo 1', 'todo 2', 'todo 3'],
      ForOf: ['todo 1', 'todo 2', 'todo 3'], ReduceSpread: ['todo 1', 'todo 2', 'todo 3'], ReduceConcat: ['todo 1', 'todo 2', 'todo 3'],
      Find: 'todo 3', Entries: ['todo 1', 'todo 3'],
    }],
    ['pagesArrayMethodsStructured.ts', {
      Slice: ['todo 1', 'todo 2', 'todo 3'], Filter: ['todo 1', 'todo 2', 'todo 3'], At: ['todo 1', 'todo 2'],
      ToReversed: ['todo 3', 'todo 1', 'todo 2'], Concat: ['todo 1', 'todo 2', 'todo 3', 'todo 1', 'todo 2', 'todo 3'],
      SpreadArray: ['todo 1', 'todo 2', 'todo 3'], ForOf: ['todo 1', 'todo 2', 'todo 3'], Find: 'todo 1',
    }],
  ] as const)('follows feed.pages through array methods that keep its pages (%s)', async (name, expected) => {
    // With the development guard on, a field the reads need and the document lacks throws.
    expect(compile(name).diagnostics).toEqual([]);
    const values: Record<string, unknown> = {};
    for (const fn of Object.keys(expected)) values[fn] = (await run(name, fn)).value;
    expect(values).toEqual(expected);
  });

  it.each(['StructuredReduce'])('diagnoses untraced fields in %s', (name) => {
    expect(compile(`pages-review-${name}.ts`).diagnostics.map(({ code }) => code)).toEqual(['TACTIQL1001']);
  });

  it('follows the pages of a feed taken apart with an array pattern ({ pages: [, ...rest] })', async () => {
    // Was TACTIQL1001: an array pattern kept only data, not the pages it takes apart.
    expect((await run('pages-review-StructuredRest.ts', 'StructuredRest')).value).toEqual(['todo 3']);
  });

  it('follows props typed by a union of objects that each hold the same schema field, and says where a member holds other data', async () => {
    // Was (Saleor): TACTIQL1007 at each element and TACTIQL1001 at each read. Each component reads in some members only, and
    // a field its fragment lacked would throw here.
    const values: Record<string, unknown> = {};
    for (const fn of exported('propUnions.tsx')) values[fn] = (await runProgram('propUnions.tsx', 'propUnions.tsx', fn)).value;
    expect(values).toEqual({
      PuPlain: ['todo 1', 'todo 2'],
      PuKind: ['1user 1', '1user 2'],
      PuRenamed: [['false', 'todo 1'], ['true', 'todo 2']],
      PuOtherType: [['todo 1', 'user 1']],
      PuAbsent: ['todo 1false', 'todo 2true'],
      PuMixed: [['todo 1', 'bopen', 'auser 1', 'falsetodo 1'], ['todo 2', 'bdone', 'auser 2', 'truetodo 2']],
      PuElsewhere: ['todo 1todo 2', [['-todo 1', 'user 1'], ['-todo 2', 'user 2']]],
    });
    // any, object, a type of the project's own, a record in one member; two types no GraphQL type covers.
    const said = failures(compile('propUnionsErrors.tsx').diagnostics);
    expect(said.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe}]`)).toEqual([
      '9:60 TACTIQL1001[type-each-member]', '18:35 TACTIQL1001[pass-as-parameter]', '22:60 TACTIQL1001[type-each-member]',
      '26:68 TACTIQL1001[type-each-member]', '38:26 TACTIQL1008[split-parameter]', '39:35 TACTIQL1001[type-each-member]',
      '7:28 TACTIQL1160[type-parameter]', '30:25 TACTIQL1007[type-each-member]', '42:83 TACTIQL1007[type-each-member]',
      '32:25 TACTIQL1013[read-by-name]',
    ]);
    expect(said.find((diagnostic) => diagnostic.line === 9)!.message).toContain('"todo" is typed any in a member of the union PueAnyProps');
    expect(said.find((diagnostic) => diagnostic.line === 38)!.message).toContain('Give it a name of its own in each member');
  });

  it('reads an object the code writes of plain values and annotates with a schema type as its own, and says where it may hold data', async () => {
    // Was (Saleor): TACTIQL1001 at each read of it, nothing to fetch.
    const values: Record<string, unknown> = {};
    for (const fn of exported('ownObjects.tsx')) values[fn] = (await runProgram('ownObjects.tsx', 'ownObjects.tsx', fn)).value;
    expect(values).toEqual({ OoInline: 'cfalseuser 0', OoMade: 'c3d1user 0' });
    const said = failures(compile('ownObjectsErrors.tsx').diagnostics);
    expect(said.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe}]`)).toEqual([
      '7:14 TACTIQL1001[drop-the-annotation]', '12:14 TACTIQL1001[drop-the-annotation]', '20:21 TACTIQL1001[drop-the-annotation]',
      '25:14 TACTIQL1001[drop-the-annotation]', '11:24 TACTIQL1007[copy-into-new]',
    ]);
    expect(said[2]!.message).toContain('"start" is an object this code writes, annotated as PageInfo, but it is handed on at ownObjectsErrors.tsx:19:11');
  });

  it('follows a reduce whose seed is Array<Todo>() or new Array<Todo>(), as [] as Todo[]', async () => {
    // Was (Saleor): TACTIQL1001 at the seed.
    expect((await run('emptyListSeeds.ts', 'SeedsCalled')).value).toEqual(['todo 1', 'todo 2']);
    expect((await run('emptyListSeeds.ts', 'SeedsMade')).value).toEqual(['user 2', 'user 1']);
  });

  it('says what to write instead where it refuses a closure, a function a hook writes, a record, a nested reduce, a picked function', async () => {
    // Was (Saleor): each said only that it cannot trace the data, or called a styles hook a store.
    const said = failures(compile('insteadErrors.tsx').diagnostics);
    expect(said.map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}[${diagnostic.recipe}]`)).toEqual([
      '5:94 TACTIQL1001[hand-the-data]', '6:115 TACTIQL1001[hand-the-data]', '9:136 TACTIQL1001[write-at-module-level]',
      '17:76 TACTIQL1001[write-at-module-level]', '20:80 TACTIQL1001[take-a-list]', '23:119 TACTIQL1001[one-list]',
      '24:103 TACTIQL1001[pass-as-parameter]', '21:57 TACTIQL1007[take-a-list]', '27:141 TACTIQL1007[pick-by-own-key]',
      '31:76 TACTIQL1352[hand-the-fields]',
    ]);
    expect(said[3]!.message).toContain('"handleSubmit" is the function of that name, a function written in "useIeSubmit" (insteadErrors.tsx:12:3)');
    // What each says to write instead is followed.
    const values: Record<string, unknown> = {};
    for (const fn of exported('insteadForms.tsx')) values[fn] = (await runProgram('insteadForms.tsx', 'insteadForms.tsx', fn)).value;
    expect(values).toEqual({
      IfCards: [['user 1', 'user 1'], ['user 2', 'user 2']], IfPaged: 'todo 2', IfForm: ['todo 1'], IfRecord: 'todo 1',
      IfAuthors: 'user 9user 9', IfCells: 'todo 1,user 1todo 2,user 2',
    });
  });

  /** A whole check of the soundness project, once: it is what reports what only the whole project shows. */
  let whole: ReturnType<Compiler['check']> | undefined;
  const wholeCheck = () => whole ??= ownCompiler.check();

  // The backstop of a whole check: reads of a function handed on in a way the compiler does not follow land in no
  // operation, and are said at the function (TACTIQL1020). A function nothing uses yet, a member replaced or never
  // read, a component nobody renders, a class method: nothing (orphanReadsQuiet.tsx); nor any other fixture, whose
  // hand-overs are followed or refused by a code of their own.
  it('says where the reads of a function handed on land in no operation, on a whole check only', () => {
    const said = (diagnostics: readonly Diagnostic[]) => diagnostics.filter((diagnostic) => diagnostic.code === 'TACTIQL1020')
      .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.column - b.column)
      .map((diagnostic) => `${basename(diagnostic.file)}:${diagnostic.line}:${diagnostic.column}`);
    expect(said(wholeCheck().diagnostics)).toEqual([
      'orphanReadsErrors.tsx:28:28', 'orphanReadsErrors.tsx:33:22', 'orphanReadsErrors.tsx:37:42', 'orphanReadsErrors.tsx:42:25',
      'orphanReadsErrors.tsx:48:42', 'orphanReadsErrors.tsx:54:34', 'orphanReadsErrors.tsx:59:31', 'orphanReadsErrors.tsx:89:32',
      'orphanReadsErrors.tsx:95:40', 'orphanReadsErrors.tsx:122:41', 'orphanReadsErrors.tsx:122:76', 'orphanReadsErrors.tsx:126:43',
      'orphanReadsErrors.tsx:131:36', 'orphanReadsErrors.tsx:135:47',
      // (139: a method shorthand handed to a generic function, followed now: see methodCallbacks.ts.)
      // Also called by name in another component: said where they are handed on (`{ get: orphTags }` is followed).
      'orphanReadsErrors.tsx:159:25', 'orphanReadsErrors.tsx:164:40', 'orphanReadsErrors.tsx:169:41', 'orphanReadsErrors.tsx:175:31',
      // Typed by the plain values they read, given todos by the bus: read as todos (was nothing at all).
      'orphanReadsStructural.tsx:20:22', 'orphanReadsStructural.tsx:21:22', 'orphanReadsStructural.tsx:22:22',
      'orphanReadsStructural.tsx:24:61', 'orphanReadsStructural.tsx:26:1', 'orphanReadsStructural.tsx:47:35',
    ]);
    // A module compiled alone (dev, the editor) does not see every operation: it says nothing.
    expect(said(compile('orphanReadsErrors.tsx').diagnostics)).toEqual([]);
  }, compileLimit(15));

  it('includes every soundness operation in the persisted manifest', () => {
    const { operations, manifest } = wholeCheck();
    expect(operations.length).toBeGreaterThan(1000);
    for (const operation of operations) {
      expect(manifest[operation.id]).toBe(operation.sent);
      expect(createHash('sha256').update(operation.sent).digest('hex')).toBe(operation.id);
    }
  });
});
