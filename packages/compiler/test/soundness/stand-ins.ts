/** What compiled fixtures run with in place of React, signals and the libraries they import, and helper modules put in place of their imports. */
import { existsSync, readFileSync } from 'node:fs';
import { createAgain } from '../../../runtime/src/again.ts';
import { file } from './projects.ts';

/** The view library's again: the test server's startQuery answers at once, and no key is temporary, so it never reads the client. */
export const again = createAgain(() => undefined as never, {
  useState: (initial) => [initial(), undefined],
  useLayoutEffect: () => {},
});

/** Stand-ins for `@preact/signals` and React's contexts in compiled modules (see `run`). */
export const signal = <T>(value: T) => ({
  value,
  peek() {
    return this.value;
  },
});
/** What a provider gives `useContext` instead of the context's default; `provide` sets it, as a provider in between would. */
let provided: unknown;
export const provide = (value: unknown) => void (provided = value);
export const createContext = <T>(value: T) => ({ value });
export const useContext = <T>(context: { value: T }): T => (provided ?? context.value) as T;
/** `useAction(fn)` as the runtime runs it: `run` resolves to what `fn` does, or `undefined` when it throws. */
export const useAction = <A extends unknown[], R>(fn: (...args: A) => Promise<R>) =>
  [
    async (...args: A) => {
      try {
        return await fn(...args);
      } catch {
        return undefined;
      }
    },
    false,
    undefined,
  ] as const;

/** The source of a helper module of the soundness fixtures with its own helpers inlined, each once (`seen`), and the schema module's imports dropped. */
export const inlineHelper = (helper: string, seen: Set<string>): string => {
  if (seen.has(helper) || !existsSync(file(`${helper}.ts`))) return '';
  seen.add(helper);
  return (
    readFileSync(file(`${helper}.ts`), 'utf8')
      .replace(/import\s*\{[^}]*\}\s*from\s*'\.\.\/graphql';?/g, '')
      // React's hooks and contexts: the stand-ins `runCode` gives.
      .replace(/import\s*\{[^}]*\}\s*from\s*'react';?/g, '')
      .replace(/import\s*\{[^}]*\}\s*from\s*'\.\/(\w+)';?/g, (_, inner: string) => inlineHelper(inner, seen))
      .replace(/import\s*'\.\/(\w+)';?/g, (_, inner: string) => inlineHelper(inner, seen))
  );
};

/**
 * What `runProgram` gives a program for JSX and the libraries its fixtures import: components called with their props,
 * elements as their text; `lazy()` (React, `preact/compat`) and `dynamic()` (`next/dynamic`) as React runs them: the first
 * render throws the promise of the chunk, which `import()` loads a tick later, and the render after it renders what it loaded.
 * `<Later>`: as the runtime decides from what the compiler hands it (`$parts`): its children once, on every object each part
 * is reached by, every path of `has` is there (`has: []`: once the response is complete), else its `pending`; `'leak'`
 * renders them whatever the data has, what the oracle has to catch.
 */
export const JSX_RUNTIME = `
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

/**
 * Imports of helper modules a module reads as an object (`import * as settings`, a default
 * import, or what compiled code imports under its own names: `{ AVATAR as $tactiql_AVATAR }`),
 * each helper run once as a module whose exports the imports name.
 */
export const objectImports = (code: string): string => {
  const helpers = new Set<string>();
  for (const match of code.matchAll(
    /import\s+(?:\*\s+as\s+[\w$]+|[\w$]+\s*,[^;]*|[\w$]+|\{[^}]*\bas\b[^}]*\})\s+from\s*['"]\.\/(\w+)['"];?/g,
  ))
    if (existsSync(file(`${match[1]!}.ts`))) helpers.add(match[1]!);
  let out = code;
  for (const helper of helpers) {
    const exports: string[] = [];
    const body = readFileSync(file(`${helper}.ts`), 'utf8')
      .replace(/import\s*\{[^}]*\}\s*from\s*'\.\.\/graphql';?/g, '')
      .replace(/\bexport\s+default\s+/, () => (exports.push('default: $default'), 'const $default = '))
      .replace(
        /\bexport\s+((?:async\s+)?function\s*\*?|const|let|class)\s+([\w$]+)/g,
        (_, kind: string, name: string) => (exports.push(name), `${kind} ${name}`),
      );
    const object = `$module_${helper}`;
    let first = true;
    out = out.replace(
      new RegExp(`import\\s+([^;]*?)\\s+from\\s*['"]\\.\\/${helper}['"];?`, 'g'),
      (_, clause: string) => {
        const parts: string[] = [];
        if (first) parts.push(`const ${object} = (() => { ${body}\nreturn { ${exports.join(', ')} }; })();`);
        first = false;
        const namespace = /^\*\s+as\s+([\w$]+)$/.exec(clause.trim());
        if (namespace) return [...parts, `const ${namespace[1]} = ${object};`].join('\n');
        const [, name, named] = /^([\w$]+)?\s*,?\s*(?:\{([^}]*)\})?$/.exec(clause.trim())!;
        if (name) parts.push(`const ${name} = ${object}.default;`);
        if (named?.trim())
          parts.push(
            `const { ${named
              .split(',')
              .filter((each) => each.trim())
              .map((each) => each.trim().replace(/\s+as\s+/, ': '))
              .join(', ')} } = ${object};`,
          );
        return parts.join('\n');
      },
    );
  }
  return out;
};

/** The hooks of `hooks.d.ts` while a component renders once: what they run then, they run. */
export const hooks = {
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
  sub: (base: new () => object, f: () => void) =>
    new (class extends base {
      run() {
        f();
      }
    })(),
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
