/** What the parts of `soundness.test.ts` share: compiling a fixture, and running what it compiled to against the server. */
import { existsSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join } from 'node:path';
import { executeSync, parse } from 'graphql';
import { afterAll, beforeAll, expect } from 'vitest';
import { isTemporaryKey } from '../../../runtime/src/again.ts';
import { guardData, ownFields, verifyArguments } from '../../../runtime/src/guard.ts';
import { Compiler, resolveConfig, type BackendName, type Diagnostic } from '../../src/index.ts';
import { jsxToCalls } from '../jsxCalls.ts';
import { app, file, own, projectOf, rootValue, schema, unknownPrototype } from './projects.ts';
import {
  JSX_RUNTIME,
  again,
  createContext,
  hooks,
  inlineHelper,
  objectImports,
  signal,
  useAction,
  useContext,
} from './stand-ins.ts';

export interface Artifact {
  kind: 'query' | 'mutation' | 'subscription';
  name: string;
  id: string;
  document: string;
  feed?: { path: string[]; keys: string[]; type: string; via: string };
}

/** What running a compiled module did: the variables each operation was sent with. */
export interface Run {
  value: unknown;
  sent: { operation: string; variables: Record<string, unknown> | undefined }[];
}

/** Compiled code without the installs of the runtime's feeds and mutations above its operations: these runs have a `startPages()` and a `startMutation()` of their own. */
export const runnable = <T extends { code?: string | undefined }>(result: T): T => ({
  ...result,
  ...(result.code === undefined
    ? {}
    : { code: result.code.replace(/import \{ install(?:Feeds|Mutations) as ([\w$]+) \} from "[^"]*";\1\(\);/g, '') }),
});

/** The fields a document selects of the list or object at its root field, without __typename and id. */
export const rootFields = (document: string, field: 'todos' | 'todo') =>
  (new RegExp(`\\b${field}\\([^)]*\\) \\{([^}]*)\\}`).exec(document.replace(/\s+/g, ' '))?.[1] ?? '')
    .trim()
    .split(' ')
    .filter((name) => name && name !== '__typename' && name !== 'id');

/** The names a document selects at any depth, sorted, without __typename. */
export const selectedFields = (document: string) =>
  [
    ...new Set(
      document
        .replace(/^query \w+|__typename|todos?\([^)]*\)|todos?_\w+|fragment \w+ on \w+|\.\.\.\s*\w+/g, '')
        .match(/\b[a-z]\w*\b/g),
    ),
  ]
    .filter((field) => field !== 'on')
    .sort();

/** The compilers of the three projects on one checker, for every part of `soundness.test.ts`, and how a part compiles and runs a fixture. */
export function createSuite(backend: BackendName) {
  const suite = { backend } as {
    readonly backend: BackendName;
    compiler: Compiler;
    ownCompiler: Compiler;
    unknownCompiler: Compiler;
  };

  beforeAll(async () => {
    suite.compiler = await Compiler.create(
      resolveConfig({ root: app, schema: 'schema.graphql', backend, keyFields: false }),
    );
    suite.ownCompiler = await Compiler.create(
      resolveConfig({ root: own, schema: 'schema.graphql', backend, keyFields: false }),
    );
    suite.unknownCompiler = await Compiler.create(
      resolveConfig({
        root: unknownPrototype,
        schema: join(unknownPrototype, '..', 'guards', 'schema.graphql'),
        backend,
        keyFields: false,
      }),
    );
  });
  afterAll(() => {
    suite.compiler.close();
    suite.ownCompiler.close();
    suite.unknownCompiler.close();
  });

  /** The compiler of the project a fixture module is in. */
  const compilerOf = (name: string) => {
    const project = projectOf(name);
    return project === own ? suite.ownCompiler : project === unknownPrototype ? suite.unknownCompiler : suite.compiler;
  };
  const compile = (name: string, verify = false) =>
    runnable(compilerOf(name).transform(file(name), undefined, { verify })!);
  /** Errors only: a warning (a request sent when it need not be) says nothing about soundness. */
  const failures = (diagnostics: readonly Diagnostic[]) =>
    diagnostics.filter((diagnostic) => diagnostic.severity === 'error');

  /** Diagnostics as `line:column CODE`, for fixtures that must be rejected. */
  const errors = (name: string) =>
    failures(compile(name).diagnostics).map(
      (diagnostic: Diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`,
    );

  /**
   * Diagnostics as `line:column CODE` of the read they are about: a stale argument is
   * reported at the write that makes it stale, with the argument as its related location.
   */
  const staleReads = (name: string) =>
    compile(name).diagnostics.map((diagnostic: Diagnostic) => {
      const read = diagnostic.related?.[0];
      return read
        ? `${read.line}:${read.column} ${diagnostic.code}`
        : `${diagnostic.line}:${diagnostic.column} ${diagnostic.code}`;
    });

  /** What a module reports in one of its functions. */
  const diagnosticsIn = (name: string, fn: string) => {
    const lines = readFileSync(file(name), 'utf8').split('\n');
    const start = lines.findIndex((text) => text.includes(`function ${fn}(`)) + 1;
    const end = lines.findIndex((text, index) => index >= start && text.startsWith('}')) + 1;
    return compile(name).diagnostics.filter((d) => d.line >= start && d.line <= end);
  };

  /** The functions a module exports, in order. */
  const exported = (name: string) =>
    readFileSync(file(name), 'utf8')
      .split('\n')
      .flatMap((line) => /^export (?:async )?function (\w+)/.exec(line)?.[1] ?? []);

  /** The documents of a module that must compile cleanly, by operation name. */
  const documents = (name: string): Record<string, string> => {
    const result = compile(name);
    expect(
      failures(result.diagnostics).map((diagnostic) => `${diagnostic.line}:${diagnostic.column} ${diagnostic.message}`),
    ).toEqual([]);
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
      const body = compiled
        .code!.replace(/import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/, (_, name: string) =>
          name === verify ? '' : `const ${name} = ${verify};`,
        )
        .replace(/let \$tactiqlReceiver;/, () =>
          /let \$tactiqlReceiver;/.test(linked) ? '' : 'let $tactiqlReceiver;',
        );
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
        .replace(
          /import\s+([\w$]+)\s+from\s*'((?:react|preact\/compat|next\/dynamic|lodash))';?/g,
          (_, local: string, from: string) => `const ${local} = $libs['${from}'].default;`,
        )
        .replace(
          /import\s*\{([^}]*)\}\s*from\s*'((?:react|preact\/compat|next\/dynamic|lodash))';?/g,
          (_, names: string, from: string) => `const { ${names.replace(/\bas\b/g, ':')} } = $libs['${from}'];`,
        )
        .replace(
          /\bimport\(\s*'\.\/(\w+)'\s*\)/g,
          (_, from: string) => (
            link(from),
            `new Promise((resolve) => setTimeout(resolve, 1)).then(() => $require('${from}'))`
          ),
        )
        .replace(/\bexport\s+default\s+function\s+([\w$]+)/g, (_, local: string) => {
          defaults.push(`Object.defineProperty($exports, 'default', { get: () => ${local}, enumerable: true });`);
          return `function ${local}`;
        })
        .replace(
          /import \{ verifyArguments as ([\w$]+) \} from "[^"]*";/g,
          (_, local: string) => `const ${local} = $verifyAll;`,
        )
        .replace(/import\s*\{[^}]*\}\s*from\s*'\.\.\/graphql';?/g, '')
        .replace(/import\s*\{([^}]*)\}\s*from\s*'\.\/(\w+)';?/g, (_, names: string, from: string) => {
          link(from);
          return `const { ${names.replace(/\bas\b/g, ':')} } = $require('${from}');`;
        })
        .replace(
          /import\s*\*\s*as\s+([\w$]+)\s+from\s*'\.\/(\w+)';?/g,
          (_, local: string, from: string) => (link(from), `const ${local} = $require('${from}');`),
        )
        .replace(/import\s*'\.\/(\w+)';?/g, (_, from: string) => (link(from), `$require('${from}');`))
        .replace(/export\s*\{([^}]*)\}\s*from\s*'\.\/(\w+)';?/g, (_, names: string, from: string) => {
          link(from);
          return names
            .split(',')
            .map((part) => part.trim())
            .filter(Boolean)
            .map((part) => {
              const [inner, outer = inner] = part.split(/\s+as\s+/);
              return `Object.defineProperty($exports, '${outer}', { get: () => $require('${from}').${inner}, enumerable: true });`;
            })
            .join('\n');
        })
        .replace(
          /\bexport\s+((?:async\s+)?function\s*\*?|const|let|class)\s+([\w$]+)/g,
          (_, kind: string, local: string) => (exported.push(local), `${kind} ${local}`),
        );
      const getters = [
        ...exported.map(
          (local) => `Object.defineProperty($exports, '${local}', { get: () => ${local}, enumerable: true });`,
        ),
        ...defaults.splice(0),
      ].join('\n');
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
  const setLater = (parts: typeof later) => void (later = parts);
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
      const result = executeSync({
        schema,
        document: parse(sentDocument(artifact.document)),
        rootValue: rootValue(),
        variableValues,
      });
      expect(result.errors).toBeUndefined();
      return guardData(JSON.parse(JSON.stringify(result.data)), artifact, variables);
    };
    // A definition (`startQuery(defined, arg)`) runs as the runtime runs it: its variables from the argument, then its read.
    type Definition = {
      artifact: Artifact;
      variables: (arg: unknown) => [Record<string, unknown>, unknown];
      read: (data: unknown, captured: unknown) => unknown;
    };
    const startQuery = (artifact: Artifact | Definition, variables?: Record<string, unknown>) => {
      if (!('artifact' in artifact)) return execute(artifact, variables);
      const [values, captured] = artifact.variables(variables);
      return artifact.read(execute(artifact.artifact, values), captured);
    };
    const startMutation = () => async (artifact: Artifact, field: string, variables?: Record<string, unknown>) =>
      (execute(artifact, variables) as Record<string, unknown>)[field];
    // One event, as the server answers the document: the reducer folds it, or it is the value; nothing while paused.
    const startSubscription =
      () =>
      (
        artifact: Artifact,
        field: string,
        variables?: Record<string, unknown>,
        reducerOrOptions?: unknown,
        options?: { pause?: boolean },
      ) => {
        const reducer =
          typeof reducerOrOptions === 'function'
            ? (reducerOrOptions as (previous: unknown, event: unknown) => unknown)
            : undefined;
        if ((reducer ? options : (reducerOrOptions as typeof options))?.pause)
          return void sent.push({ operation: artifact.name, variables: JSON.parse(JSON.stringify(variables ?? {})) });
        const event = (execute(artifact, variables) as Record<string, unknown>)[field];
        return reducer ? reducer(undefined, event) : event;
      };
    // Every page, one after another, as the runtime loads them.
    type Page = (query: unknown, param: unknown) => unknown;
    type FeedDefinition = {
      artifact: Artifact;
      variables: (param: unknown, arg: unknown) => [Record<string, unknown>, unknown];
      read: (query: unknown, param: unknown, arg: unknown) => unknown;
      next: Page;
      pages: true;
    };
    const startPages = (
      given: Artifact | FeedDefinition,
      defined: ((param: unknown) => [Record<string, unknown>, unknown]) | unknown,
      ...more: unknown[]
    ) => {
      // A feed definition (`startPages(todoFeed, arg)`): its functions, with the argument.
      const definition = 'pages' in given ? given : undefined;
      const artifact = definition ? definition.artifact : (given as Artifact);
      const variablesOf = definition
        ? (param: unknown) => definition.variables(param, defined)
        : (defined as (param: unknown) => [Record<string, unknown>, unknown]);
      const rest = definition
        ? [(query: unknown, param: unknown) => definition.read(query, param, defined), definition.next]
        : more;
      // A list whose first page comes with its parent (`startPages(user, page, next)`): page
      // one is read from the parent's data; later pages from the entity read again.
      const feed = artifact.feed;
      const [source, page, next] = (feed ? rest : [undefined, ...rest]) as [
        Record<string, unknown> | undefined,
        Page,
        Page,
      ];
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
        .replace(
          /import \{ ownFields as ([\w$]+) \} from "[^"]*";\1\(([^)]*)\);/g,
          (_, _name: string, names: string) => (ownFields(...JSON.parse(`[${names}]`)), ''),
        )
        // What the compiler installs of the runtime's features (`installLists()`): the stand-ins below have them.
        .replace(/import \{ install\w+ as ([\w$]+) \} from "@tactiql\/runtime\/\w+";\1\(\);/g, '')
        // `startQuery(todo)`: the runtime's own again (the object read again by its key, over startQuery below).
        .replace(
          /import \{ again as ([\w$]+), isTemporaryKey as ([\w$]+) \} from "[^"]*";/g,
          'const $1 = $again, $2 = $isTemporaryKey;',
        )
        // api.query()'s client, which a module of several kinds of query imports: `adhoc` runs those.
        .replace(/import \{ connect \} from "@tactiql\/runtime";/, '')
        // Signals, contexts and React's hooks: the stand-ins below.
        .replace(/import\s*\{[^}]*\}\s*from\s*'@preact\/signals';?/g, '')
        // (What the compiler adds to read a context, `import { useContext as $tactiql_useContext } from "react"`: the stand-in
        // under that name.)
        .replace(/import\s*\{([^}]*)\}\s*from\s*['"]react['"];?/g, (_, names: string) =>
          names
            .split(',')
            .map((part) => part.trim().split(/\s+as\s+/))
            .filter((part) => part.length === 2)
            .map(([inner, outer]) => `const ${outer} = ${inner};`)
            .join(''),
        )
        .replace(/\bexport\s+(?=(?:async\s+)?function|const|let|class|abstract\s+class)/g, ''),
    );
    const module = new Function(
      'startQuery',
      'startMutation',
      'startSubscription',
      'startPages',
      verifyName,
      'signal',
      'createContext',
      'useContext',
      'use',
      'useAction',
      '$later',
      '$again',
      '$isTemporaryKey',
      ...Object.keys(hooks),
      `${source}\nreturn { ${fn} };`,
    );
    const value = await module(
      startQuery,
      startMutation,
      startSubscription,
      startPages,
      verifyArguments,
      signal,
      createContext,
      useContext,
      useContext,
      useAction,
      later,
      again,
      isTemporaryKey,
      ...Object.values(hooks),
    )[fn](...args);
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
    const source = stripTypeScriptTypes(
      objectImports(code!)
        .replace(/import\s*\{[^}]*\}\s*from\s*['"][^'"]+['"];?/g, '')
        .replace(/\bexport\s+(?=(?:async\s+)?function|class|const)/g, ''),
    );
    const sent: Record<string, unknown>[] = [];
    const connect = () => ({
      async query(
        artifact: Artifact,
        variables: () => [Record<string, unknown>, unknown],
        read: (data: unknown, captured: unknown) => unknown,
      ) {
        const [variableValues, captured] = variables();
        sent.push(variableValues);
        await Promise.resolve();
        const result = executeSync({
          schema,
          document: parse(artifact.document),
          rootValue: rootValue(),
          variableValues: JSON.parse(JSON.stringify(variableValues)),
        });
        expect(result.errors).toBeUndefined();
        return read(guardData(JSON.parse(JSON.stringify(result.data)), artifact, variableValues), captured);
      },
    });
    const call = (fn: string, ...args: unknown[]) =>
      new Function('connect', verifyName, `${source}\nreturn ${fn};`)(connect, verifyArguments)(undefined, ...args);
    return { call, sent, code: code! };
  };

  // Each generated program replaces the previous one. Keep these edits out of the full fixture project.
  const matrix = resolveConfig({
    root: own,
    tsconfig: 'tsconfig.matrix.json',
    schema: 'schema.graphql',
    backend,
    keyFields: false,
  });

  return Object.assign(suite, {
    adhoc,
    compile,
    compilerOf,
    diagnosticsIn,
    documents,
    errors,
    exported,
    failures,
    flat,
    matrix,
    reportedDocuments,
    run,
    runCode,
    runLinked,
    runProgram,
    setLater,
    staleReads,
  });
}

export type Suite = ReturnType<typeof createSuite>;
