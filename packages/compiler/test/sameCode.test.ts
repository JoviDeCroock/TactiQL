/**
 * An edit that changes no code of a module (`Compiler.changedNoCode`): comments, white space, the text between a host
 * element's tags, a class. No other module compiles to something else by it, so a session compiles none: the pairs below say
 * what is such an edit and what is not, and the last test holds the claim itself, that the other modules of the fixture
 * app compile to the same output after such edits of half of it.
 */
import { createHash } from 'node:crypto';
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig, type BackendName } from '../src/index.ts';

const app = join(import.meta.dirname, 'fixtures', 'app');
const page = (body: string, before = '') =>
  `${before}import type { Todo } from './graphql';\nexport function Row({ todo, n }: { todo: Todo; n: number }) {\n${body}\n}\n`;
const jsx = (element: string) => page(`  return ${element};`);

/** The same code: [before, after]. */
const SAME: Record<string, readonly [string, string]> = {
  'a comment before a statement': [
    jsx('<b>{todo.text}</b>'),
    page('  // the text\n  /* and more */\n  return <b>{todo.text}</b>;'),
  ],
  'a comment and blank lines at the start': [
    jsx('<b>{todo.text}</b>'),
    page('  return <b>{todo.text}</b>;', '// A row.\n\n'),
  ],
  'the layout of the markup': [
    jsx('<p><b>{todo.text}</b><i>{n}</i></p>'),
    jsx('(\n    <p>\n      <b>{todo.text}</b>\n      <i>{n}</i>\n    </p>\n  )')
      .replace('(\n', '')
      .replace('\n  )', ''),
  ],
  'the text of a host element': [jsx('<b>{todo.text} left</b>'), jsx('<b>Still {todo.text}, to do</b>')],
  'text where there was none': [jsx('<b></b>'), jsx('<b>none</b>')],
  'a class': [jsx('<b className="a">{todo.text}</b>'), jsx('<b className="b c">{todo.text}</b>')],
  'a class added': [jsx('<b>{todo.text}</b>'), jsx('<b className="b">{todo.text}</b>')],
  'attributes the page alone shows, removed and put in another order': [
    jsx('<b title="t" onClick={() => n} aria-label="x">{n}</b>'),
    jsx('<b data-kind="k" onClick={() => n} title="u">{n}</b>'),
  ],
  'a class beside a spread': [
    jsx('<b {...{ tabIndex: n }} className="a" />'),
    jsx('<b {...{ tabIndex: n }} className="b" />'),
  ],
  'a comment in the markup': [jsx('<p><b>{n}</b></p>'), jsx('<p>{/* the number */}<b>{n}</b></p>')],
  'markup in a callback': [
    jsx('<ul>{[n].map((each) => <li key={each}>{todo.text}</li>)}</ul>'),
    jsx('<ul>{[n].map((each) => <li key={each} className="row">{todo.text}</li>)}</ul>'),
  ],
  'markup by a condition': [
    jsx('todo.done ? <b>{n}</b> : <i>{n}</i>'),
    jsx('todo.done ? <b>yes {n}</b> : <i className="no">{n}</i>'),
  ],
};

/** Another code, or one the comparison does not know. */
const OTHER: Record<string, readonly [string, string]> = {
  'another field': [jsx('<b>{todo.text}</b>'), jsx('<b>{todo.id}</b>')],
  'a field more': [jsx('<b>{todo.text}</b>'), jsx('<b>{todo.text}{todo.id}</b>')],
  'an element more': [jsx('<b>{todo.text}</b>'), jsx('<b><i>{todo.text}</i></b>')],
  'the text a component is given': [
    `${jsx('<Said>{n} left</Said>')}declare function Said(props: { children: unknown }): null;\n`,
    `${jsx('<Said>{n} still left</Said>')}declare function Said(props: { children: unknown }): null;\n`,
  ],
  'the class a component is given': [
    `${jsx('<Said className="a" />')}declare function Said(props: { className: string }): null;\n`,
    `${jsx('<Said className="text" />')}declare function Said(props: { className: string }): null;\n`,
  ],
  'the name of a field of a form': [jsx('<input name="text" />'), jsx('<input name="done" />')],
  'a key': [jsx('<b key="a">{n}</b>'), jsx('<b key="b">{n}</b>')],
  'a class added beside a spread': [
    jsx('<b {...{ className: "x" }} />'),
    jsx('<b {...{ className: "x" }} className="b" />'),
  ],
  'a class computed': [jsx('<b className={todo.text} />'), jsx('<b className="text" />')],
  'a string of the code': [
    page('  const kind = "a";\n  return <b>{kind}</b>;'),
    page('  const kind = "b";\n  return <b>{kind}</b>;'),
  ],
  'const to let': [
    page('  const kind = "a";\n  return <b>{kind}</b>;'),
    page('  let kind = "a";\n  return <b>{kind}</b>;'),
  ],
  'an operator': [jsx('todo.text || <b>{n}</b>'), jsx('todo.text ?? <b>{n}</b>')],
  'a function made async': [jsx('<b onClick={() => { n; }} />'), jsx('<b onClick={async () => { n; }} />')],
  'code put in a comment': [page('  todo.id;\n  return <b>{n}</b>;'), page('  // todo.id;\n  return <b>{n}</b>;')],
  'a return cut off by its line': [jsx('<b>{n}</b>'), page('  return\n  <b>{n}</b>;')],
  'a directive for the checker': [jsx('<b>{n}</b>'), page('  return <b>{n}</b>;', '/** @jsxImportSource preact */\n')],
  'a comment for the compiler': [jsx('<b>{n}</b>'), page('  // tactiql-ignore TACTIQL1372\n  return <b>{n}</b>;')],
  'an export': [jsx('<b>{n}</b>'), jsx('<b>{n}</b>').replace('export function', 'function')],
  'a type': [jsx('<b>{n}</b>'), jsx('<b>{n}</b>').replace('n: number', 'n: string')],
};

const closing: (() => void)[] = [];
afterAll(() => {
  for (const close of closing) close();
});

describe.each<BackendName>(['typescript', 'tsrs'])('an edit that changes no code, on %s', (backend) => {
  let compiler: Compiler;
  let file: string;
  beforeAll(async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-same-code-')));
    for (const name of ['runtime.d.ts', 'jsx.d.ts']) copyFileSync(join(app, 'src', name), join(root, name));
    writeFileSync(
      join(root, 'schema.graphql'),
      'type Query { todo: Todo }\ntype Todo { id: ID! text: String! done: Boolean! }\n',
    );
    writeFileSync(
      join(root, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          strict: true,
          noEmit: true,
          target: 'esnext',
          module: 'esnext',
          moduleResolution: 'bundler',
          skipLibCheck: true,
          jsx: 'preserve',
          types: [],
        },
        include: ['.'],
      }),
    );
    file = join(root, 'row.tsx');
    writeFileSync(file, jsx('<b>{n}</b>'));
    const config = resolveConfig({ root, schema: 'schema.graphql', output: 'graphql.ts', backend });
    compiler = await Compiler.create(config);
    closing.push(() => {
      compiler.close();
      rmSync(root, { recursive: true, force: true });
    });
  }, compileLimit(3));

  /** What the compiler says of an edit from one text to the other, and back. */
  const judged = ([before, after]: readonly [string, string]) => {
    compiler.update({ overlay: { [file]: before } });
    return [after, before].map((text) => {
      compiler.update({ overlay: { [file]: text } });
      return compiler.changedNoCode(file);
    });
  };

  it.each(Object.keys(SAME))('takes it for no change of the code: %s', (name) => {
    expect(judged(SAME[name]!)).toEqual([true, true]);
  });

  it.each(Object.keys(OTHER))('takes it for a change of the code: %s', (name) => {
    expect(judged(OTHER[name]!)).toEqual([false, false]);
  });

  it(
    'leaves what every other module of the fixture app compiles to as it was',
    async () => {
      const own = await Compiler.create(resolveConfig({ root: app, schema: 'schema.graphql', backend }));
      try {
        const shown = (module: string) => {
          const result = own.transform(module);
          // (A line a diagnostic or the code names in an edited module moves with it.)
          return JSON.stringify([
            result?.code,
            result?.diagnostics.map(({ code, message }) => [code, message]),
          ]).replace(/(\.[cm]?[jt]sx?):\d+(:\d+)?/g, '$1');
        };
        const files = [...own.sourceFiles()];
        const before = new Map(files.map((module) => [module, shown(module)]));
        const overlay: Record<string, string> = {};
        for (const module of files) {
          if (!module.endsWith('.tsx') || createHash('md5').update(module.slice(app.length)).digest()[0]! & 1) continue;
          overlay[module] = readFileSync(module, 'utf8')
            .replace(/<(b|p|li|ul|div|span|section|h1|h2|td|button)(?=>)/g, '<$1 className="edited"')
            .replace(/^(export function |export const |function |const )/gm, '// a note\n\n$1');
        }
        own.update({ overlay });
        const edited = Object.keys(overlay).filter((module) => own.changedNoCode(module));
        expect(edited.length).toBeGreaterThan(50);
        const changed = files.filter((module) => !(module in overlay) && shown(module) !== before.get(module));
        expect(changed).toEqual([]);
      } finally {
        own.close();
      }
    },
    compileLimit(30),
  );
});
