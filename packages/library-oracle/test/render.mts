// node test/render.mts <request.json> (the test runs it; `renderer` is its path)
//
// Runs one probe module's components in jsdom with the libraries' own code, on the oracle's data, and prints one line
// of JSON: for each component, every field it read and those its documents do not select, and whether it renders the
// same HTML when the data holds only what the documents select. The request names the module and each component's
// documents ({ file, schema, components: [{ name, documents }] }). A process of its own: the run sets jsdom's globals,
// and a library may keep state between renders in its module.
//
// No request leaves the process: fetch, jsdom's resource loading and every socket's connect are replaced before
// anything runs, and what reached them is printed (`network`), which the test expects empty.
import { build } from 'esbuild';
import { JSDOM, requestInterceptor } from 'jsdom';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { documentsOf, Recorder, selects } from '../../compiler/test/oracleRecorder.ts';

// The schema is built by the oracle's own graphql, whose functions read it.
const { buildSchema } = createRequire(new URL('../../compiler/test/oracleRecorder.ts', import.meta.url))('graphql') as {
  buildSchema(text: string): ConstructorParameters<typeof Recorder>[0];
};

/** This module's path, which the test runs with node. */
export const renderer = fileURLToPath(import.meta.url);

/** What the test asks: a probe module, the schema, and each component's documents. */
export interface Asked {
  file: string;
  schema: string;
  components: { name: string; documents: string[] }[];
}

/** What a component read in its four runs, and how its renders compare. */
export interface Row {
  name: string;
  /** Every field read by name, in any run. */
  read: string[];
  /** The fields read by name in a run on what the documents select that they do not select. */
  unselected: string[];
  /** Where the render on every field and the one on what is selected first part, per variant. */
  differs: string[];
  /** What a run threw or logged (React's and the libraries' messages about their own use left out). */
  errors: string[];
  empty: boolean;
}

export interface Rendered {
  results: Row[];
  /** What reached fetch, jsdom's resource loading or a socket's connect: none is let through. */
  network: string[];
}

/** Ids a library numbers per render (React's useId, react-select's instance, recharts' clip paths, AG Grid's grid). */
const settled = (html: string) =>
  html.replace(/:r[0-9a-z]+:|«r[0-9a-z]+»|_r_[0-9a-z]+_|react-select-\d+|recharts\d+-clip|grid-id="\d+"/g, 'ID');
/** Messages of a library about its own use in a test (act, keys, nesting), not about the data. */
const noise = /act\(|key" prop|validateDOMNesting|cannot be a child|width\(0\)|MUI X/;

async function main(path: string) {
  const network: string[] = [];
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
    network.push(`connect ${JSON.stringify(args[0])}`);
    process.nextTick(() => this.destroy(new Error('the library oracle makes no connection')));
    return this;
  } as typeof connect;
  globalThis.fetch = (async (input: unknown) => {
    network.push(`fetch ${String(input instanceof Request ? input.url : input)}`);
    throw new TypeError('the library oracle makes no request');
  }) as typeof fetch;

  const request = JSON.parse(readFileSync(path, 'utf8')) as Asked;
  const schema = buildSchema(readFileSync(request.schema, 'utf8'));

  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    pretendToBeVisual: true,
    url: 'http://127.0.0.1:9/',
    resources: {
      interceptors: [
        requestInterceptor((asked) => {
          network.push(`jsdom ${asked.url}`);
          return Promise.resolve(new Response('', { status: 204 }));
        }),
      ],
    },
  });
  const g = globalThis as Record<string, unknown>;
  const window = dom.window as unknown as Record<string, unknown>;
  for (const key of [
    'window',
    'document',
    'navigator',
    'HTMLElement',
    'Element',
    'Node',
    'getComputedStyle',
    'requestAnimationFrame',
    'cancelAnimationFrame',
    'MutationObserver',
    'DocumentFragment',
    'Text',
    'HTMLDivElement',
    'HTMLInputElement',
    'Event',
    'KeyboardEvent',
    'MouseEvent',
    'CustomEvent',
    'FocusEvent',
    'SVGElement',
    'DOMParser',
    'HTMLTableElement',
    'HTMLCanvasElement',
    'location',
  ]) {
    Object.defineProperty(g, key, { value: window[key], configurable: true, writable: true });
  }
  g.IS_REACT_ACT_ENVIRONMENT = true;
  // Sizes, so that virtual lists and grids lay out their rows.
  const element = dom.window.HTMLElement.prototype;
  for (const [key, value] of Object.entries({
    offsetHeight: 600,
    offsetWidth: 800,
    clientHeight: 600,
    clientWidth: 800,
    scrollHeight: 600,
    scrollWidth: 800,
  })) {
    Object.defineProperty(element, key, { configurable: true, get: () => value });
  }
  element.getBoundingClientRect = () => ({
    x: 0,
    y: 0,
    top: 0,
    left: 0,
    bottom: 600,
    right: 800,
    width: 800,
    height: 600,
    toJSON() {},
  });
  dom.window.Element.prototype.scrollTo = () => {};
  class Resizes {
    private readonly callback: (entries: unknown[], observer: unknown) => void;
    constructor(callback: (entries: unknown[], observer: unknown) => void) {
      this.callback = callback;
    }
    observe(target: unknown) {
      const box = [{ inlineSize: 800, blockSize: 600 }];
      this.callback(
        [{ target, contentRect: { width: 800, height: 600 }, borderBoxSize: box, contentBoxSize: box }],
        this,
      );
    }
    unobserve() {}
    disconnect() {}
  }
  g.ResizeObserver = window.ResizeObserver = Resizes;
  g.IntersectionObserver = window.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  };
  g.matchMedia = window.matchMedia = () => ({
    matches: false,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
  });

  // The generated module, as the recording API of the current run.
  const out = mkdtempSync(join(tmpdir(), 'tactiql-library-oracle-'));
  const shim = join(out, 'graphql.mjs');
  const api = '(globalThis.__oracleApi)';
  const shimText = [
    `export const startQuery = (...args) => ${api}.startQuery(...args);`,
    `export const startMutation = (...args) => ${api}.startMutation(...args);`,
    'export const Later = ({ children }) => children;',
    'export const QueryBoundary = ({ children }) => children;',
  ].join('\n');
  const bundle = join(out, 'probe.mjs');
  await build({
    entryPoints: [request.file],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    outfile: bundle,
    jsx: 'automatic',
    logLevel: 'error',
    define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.css': 'empty' },
    plugins: [
      {
        name: 'generated-module',
        setup(on) {
          on.onResolve({ filter: /^\.\.\/graphql$/ }, () => ({ path: shim, namespace: 'generated' }));
          on.onLoad({ filter: /.*/, namespace: 'generated' }, () => ({ contents: shimText, loader: 'js' }));
        },
      },
    ],
  });
  const module = await import(pathToFileURL(bundle).href);
  const React = module.__React;
  const { createRoot } = module.__ReactDOM;
  const { act } = React;

  const results: Row[] = [];
  for (const component of request.components) {
    const documents = documentsOf(component.documents);
    const selected = (root: string, path: { type: string; field: string }[]) =>
      selects(schema, documents, { root, path, whole: false, stack: [], passed: false }) !== false;
    const read = new Set<string>();
    const unselected = new Set<string>();
    const errors: string[] = [];
    const html = new Map<string, string>();
    for (const [variant, strict] of [
      [0, false],
      [1, false],
      [0, true],
      [1, true],
    ] as const) {
      const recorder = new Recorder(schema, variant, { selected, strict, stable: true });
      g.__oracleApi = recorder.api();
      const container = document.createElement('div');
      document.body.appendChild(container);
      const root = createRoot(container);
      const error = console.error;
      const warn = console.warn;
      console.error = (...args: unknown[]) => {
        const text = args.map(String).join(' ');
        if (!noise.test(text)) errors.push(`${strict ? 'selected only' : 'every field'}: ${text.slice(0, 200)}`);
      };
      console.warn = () => {};
      try {
        const made = React.createElement(module[component.name]);
        await act(async () => root.render(module.__Wrap ? React.createElement(module.__Wrap, null, made) : made));
        for (let i = 0; i < 3; i++) await act(() => new Promise((done) => setTimeout(done, 20)));
      } catch (thrown) {
        errors.push(
          `${strict ? 'selected only' : 'every field'}: ${String((thrown as Error)?.message ?? thrown).slice(0, 200)}`,
        );
      }
      html.set(`${variant} ${strict}`, settled(container.innerHTML));
      try {
        await act(async () => root.unmount());
      } catch {}
      console.error = error;
      console.warn = warn;
      container.remove();
      for (const one of recorder.reads) {
        if (one.root !== 'query' || one.whole) continue;
        const key = one.path.map((step) => step.field).join('.');
        read.add(key);
        // A run on every field also records what a library walks (immer's freeze, a chart's comparison): a read of a
        // field the response does not hold is one of a run on what is selected.
        if (strict && !selects(schema, documents, one)) unselected.add(key);
      }
    }
    const differs = [0, 1].flatMap((variant) => {
      const full = html.get(`${variant} false`)!;
      const real = html.get(`${variant} true`)!;
      if (full === real) return [];
      let at = 0;
      while (at < full.length && full[at] === real[at]) at++;
      return [
        `variant ${variant}: "${full.slice(Math.max(0, at - 60), at + 60)}" with every field, "${real.slice(Math.max(0, at - 60), at + 60)}" with what is selected`,
      ];
    });
    results.push({
      name: component.name,
      read: [...read].sort(),
      unselected: [...unselected].sort(),
      differs,
      errors: [...new Set(errors)],
      empty: !html.get('0 false'),
    });
  }
  rmSync(out, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify({ results, network } satisfies Rendered)}\n`);
}

if (process.argv[1] === renderer) {
  await main(process.argv[2]!);
  process.exit(0);
}
