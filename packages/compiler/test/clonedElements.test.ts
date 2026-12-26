/**
 * An element whose props a `cloneElement()` may change after it is written (`cloneElement(<Tab todo={t} />, { on: true })`,
 * the clone in a `Tabs` that its children reach): what the component reads under a condition on such a prop is fetched, and
 * a field argument from one is said. An element only React holds keeps what is written on it: a field its props rule out is
 * not fetched. The names a clone sets count for the whole project, so each case has a prop name of its own (`ON`).
 * A package's `cloneElement()` counts where the element reaches the package (`elementReach`, `package-clones.ts`).
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig } from '../src/index.ts';
import { clonesIn } from '../src/project/package-clones.ts';
import { runtimeStub } from './projectRuntime.ts';

const TAB =
  "function Tab({ t, ON }: { t: Todo; ON?: boolean }) { return <b>{t.text}{ON ? t.author?.name : ''}</b>; }\n";
/** The author is read once the clone sets the prop. */
const FETCHED: Record<string, readonly [body: string, before?: string]> = {
  'cloned where it is written': ['return cloneElement(<Tab t={t} />, { ON: true });'],
  'cloned over the value written on it': ['return cloneElement(<Tab t={t} ON={false} />, { ON: true });'],
  'chosen, then cloned': ['return cloneElement(t.done ? <Tab t={t} /> : <i />, { ON: true });'],
  'kept in a const': ['const tab = <Tab t={t} />; return cloneElement(tab, { ON: true });'],
  'by the parent of its children': [
    'return <Tabs><Tab t={t} /></Tabs>;',
    'function Tabs({ children }: { children: any }) { return Children.map(children, (c: any) => cloneElement(c, { ON: true })); }\n',
  ],
  'by the parent it is a prop of': [
    'return <Frame icon={<Tab t={t} />} />;',
    'function Frame({ icon }: { icon: any }) { return <p>{cloneElement(icon, { ON: true })}</p>; }\n',
  ],
  'returned by a helper': ['const tab = () => <Tab t={t} />; return cloneElement(tab(), { ON: true });'],
  'of a list of elements': [
    'return list.map((each) => <Tab t={each} />).map((each) => cloneElement(each, { ON: true }));',
  ],
  'by an imported name': ['return copy(<Tab t={t} />, { ON: true });'],
  'by the namespace': ['return React.cloneElement(<Tab t={t} />, { ON: true });'],
  'with props typed': ['return cloneElement(<Tab t={t} />, extra);', 'declare const extra: { ON?: boolean };\n'],
  'with a spread among them': [
    'return cloneElement(<Tab t={t} />, { ...extra, key: 1 });',
    'declare const extra: { ON?: boolean };\n',
  ],
};
/** Nothing clones what React alone holds, though the project clones the name elsewhere (`Elsewhere`). */
const DROPPED: Record<string, readonly [body: string, before?: string]> = {
  'returned by its component': ['return <Tab t={t} />;'],
  'in an element of the DOM': ['return <ul><li>{t.done && <Tab t={t} />}</li></ul>;'],
  'one of a list in an element of the DOM': ['return <ul>{list.map((each) => <Tab t={each} />)}</ul>;'],
  'in a fragment': ['return <><Tab t={t} ON={false} /></>;'],
};
/** A clone sets another name: what is written on the element says all there is to know of this one. */
const UNNAMED = [
  'return <Box><Tab t={t} /></Box>;',
  'function Box({ children }: { children: any }) { return cloneElement(children, { other: 1 }); }\n',
] as const;
/** A size a field argument comes from. */
const SIZED = [
  'return cloneElement(<Sized user={t.author!} />, { size: 64 });',
  "function Sized({ user, size = 32 }: { user: User; size?: number }) { return <img src={user.avatar({ size }) ?? ''} />; }\n",
] as const;

const cases = Object.entries<readonly [string, string?]>({ ...FETCHED, ...DROPPED, UNNAMED, SIZED });
const indexOf = (name: string) => cases.findIndex(([each]) => each === name);
const module = (body: string, before: string, on: string) =>
  `import * as React from 'react';
import { Children, cloneElement, cloneElement as copy } from 'react';
import { startQuery, type Todo, type User } from './graphql';
${TAB}${before}
export function Page() {
  const t = startQuery().todo({ id: 'x' })!;
  const list = startQuery().todos({ limit: 5 });
  ${body}
}
export function Elsewhere({ children }: { children: any }) { return cloneElement(children, { ELSEWHERE: true }); }
`
    .replaceAll('ELSEWHERE', on in DROPPED ? 'ON' : 'none')
    .replaceAll('ON', `on${indexOf(on) + 1}`);

async function project(files: Record<string, string>, packages: Record<string, string> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-cloned-')));
  mkdirSync(join(root, 'src'));
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  for (const name of ['schema.graphql', 'tsconfig.json'])
    copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
  writeFileSync(
    join(root, 'src', 'jsx.d.ts'),
    'declare namespace JSX { interface Element { x: 1 } interface IntrinsicElements { [name: string]: any } }',
  );
  mkdirSync(join(root, 'node_modules', 'react'), { recursive: true });
  writeFileSync(
    join(root, 'node_modules', 'react', 'package.json'),
    JSON.stringify({ name: 'react', version: '19.0.0', types: 'index.d.ts' }),
  );
  writeFileSync(
    join(root, 'node_modules', 'react', 'index.d.ts'),
    'export function cloneElement(element: any, props?: any, ...children: any[]): any;\nexport const Children: { map(children: any, f: (child: any) => any): any };\n',
  );
  for (const [name, text] of Object.entries(packages)) {
    mkdirSync(join(root, 'node_modules', name, '..'), { recursive: true });
    writeFileSync(join(root, 'node_modules', name), text);
  }
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'src', name), text);
  const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: 'tsrs' }));
  return { root, compiler, close: () => (compiler.close(), rmSync(root, { recursive: true, force: true })) };
}
const flat = (documents: readonly { document: string }[]) =>
  documents
    .map(({ document }) => document)
    .join(' ')
    .replace(/\s+/g, ' ');

describe('elements cloneElement() may change', () => {
  let app: Awaited<ReturnType<typeof project>>;
  let checked: ReturnType<Compiler['check']>;
  beforeAll(async () => {
    app = await project(
      Object.fromEntries(
        cases.map(([name, [body, before = '']], index) => [`case${index}.tsx`, module(body, before, name)]),
      ),
    );
    checked = app.compiler.check();
  }, compileLimit(4));
  afterAll(() => app.close());
  const errors = (name: string) =>
    checked.diagnostics.filter((each) => each.file.endsWith(`/case${indexOf(name)}.tsx`));
  const document = (name: string) =>
    flat(checked.operations.filter((each) => each.file?.endsWith(`/case${indexOf(name)}.tsx`)));

  it.each(Object.keys(FETCHED))('fetches what the prop a clone sets asks for: %s', (name) => {
    expect(errors(name).map((each) => each.code)).toEqual([]);
    expect(document(name)).toMatch(/author \{[^}]*name/);
  });

  it.each([...Object.keys(DROPPED), 'UNNAMED'])(
    'leaves out what the element rules out, where no clone changes it: %s',
    (name) => {
      expect(errors(name).map((each) => each.code)).toEqual([]);
      expect(document(name)).toContain('text');
      expect(document(name)).not.toContain('author');
    },
  );

  it('says a field argument from a prop the clone sets, where the clone is', () => {
    expect(errors('SIZED').map((each) => each.code)).toEqual(['TACTIQL1012']);
    expect(errors('SIZED')[0]!.message).toMatch(
      /cloneElement\(\) at \S*case\d+\.tsx:\d+:\d+ may give this element another "size"/,
    );
  });

  it(
    'takes a clone with props of any name, or handed on as a value, for one that may set each prop',
    { timeout: compileLimit(6) },
    async () => {
      const page = module('return <Holder><Tab t={t} /></Holder>;', "import { Holder } from './Holder';\n", 'any');
      const holder = (body: string) => `import { cloneElement } from 'react';\n${body}\n`;
      const plain = holder('export function Holder({ children }: { children: any }) { return children; }').replace(
        /import.*\n/,
        '',
      );
      const { root, compiler, close } = await project({ 'Page.tsx': page, 'Holder.tsx': plain });
      const read = () => flat(compiler.check().operations);
      try {
        expect(read()).not.toContain('author');
        // Another module that starts to clone changes the query of the one that writes the element, and back.
        for (const body of [
          'export function Holder({ children, ...rest }: { children: any; [name: string]: any }) { return cloneElement(children, rest); }',
          'const clone = cloneElement;\nexport function Holder({ children }: { children: any }) { return clone(children, { on: 1 }); }',
          'export function Holder({ children, by }: { children: any; by?: any }) { return cloneElement(children, { [by]: 1 }); }',
        ]) {
          writeFileSync(join(root, 'src', 'Holder.tsx'), holder(body));
          compiler.update({ changed: [join(root, 'src', 'Holder.tsx')] });
          expect(read(), body).toMatch(/author \{[^}]*name/);
          writeFileSync(join(root, 'src', 'Holder.tsx'), plain);
          compiler.update({ changed: [join(root, 'src', 'Holder.tsx')] });
          expect(read(), body).not.toContain('author');
        }
      } finally {
        close();
      }
    },
  );

  /** A component that reads the author under a prop of its own name, and a page that writes `body`, where `Tab` is it. */
  const PACKAGED: Record<string, readonly [read: boolean, body: string, before?: string]> = {
    'a prop the package names': [true, '<Tabs><Tab t={t} /></Tabs>', "import { Tabs } from 'tabs';"],
    'over a constant written on it': [
      true,
      '<Tabs><Tab t={t} active={false} /></Tabs>',
      "import { Tabs } from 'tabs';",
    ],
    'a name the package does not set': [false, '<Tabs><Tab t={t} /></Tabs>', "import { Tabs } from 'tabs';"],
    'props the package hands on': [true, '<Slot title="tip"><Tab t={t} /></Slot>', "import { Slot } from 'slot';"],
    'handed on, but written on the element': [
      false,
      '<Slot title="tip"><Tab t={t} own={false} /></Slot>',
      "import { Slot } from 'slot';",
    ],
    'through a component of the project': [
      true,
      '<Mine><Tab t={t} /></Mine>',
      "import { Slot } from 'slot';\nfunction Mine({ children }: { children?: any }) { return <p><Slot>{children}</Slot></p>; }",
    ],
    'through its props': [
      true,
      '<Mine icon={<Tab t={t} />} />',
      "import { Slot } from 'slot';\nfunction Mine(props: { icon?: any }) { return <p><Slot>{props.icon}</Slot></p>; }",
    ],
    'a tag chosen as the code runs': [
      true,
      '<Button asChild><Tab t={t} /></Button>',
      "import { Slot } from 'slot';\nfunction Button({ asChild, ...rest }: { asChild?: boolean; children?: any }) { const C: any = asChild ? Slot : 'button'; return <C {...rest} />; }",
    ],
    'from a function a prop holds': [true, '<Slot of={() => <Tab t={t} />} />', "import { Slot } from 'slot';"],
    'kept in a const': [true, '<Slot>{tab}</Slot>', "import { Slot } from 'slot';"],
    'a component whose module clones nothing': [
      false,
      '<Card><Tab t={t} /></Card>',
      "import { Card } from 'kit/card';",
    ],
    'a component whose import clones': [true, '<Popup><Tab t={t} /></Popup>', "import { Popup } from 'kit/popup';"],
    'a package without React': [false, '<Tabs><Tab t={t} /></Tabs>', "import { Tabs } from 'no-react';"],
    'React itself': [false, '<Suspense><Tab t={t} /></Suspense>', "import { Suspense } from 'react';"],
    'a context of the project': [
      false,
      '<Theme value={1}><Tab t={t} /></Theme>',
      "import { createContext } from 'react';\nconst Theme = createContext(0);",
    ],
    'a context another package makes, whose element clones': [
      true,
      '<Theme value={1}><Tab t={t} /></Theme>',
      "import { createContext } from 'slot';\nconst Theme = createContext(0);",
    ],
    'a component named in lower case on a namespace': [
      true,
      '<slots.slot title="tip"><Tab t={t} /></slots.slot>',
      "import * as slots from 'slot';",
    ],
    'a const no other module gets': [false, '<p>{tab}</p>'],
    'a const exported to a module that hands it on': [
      true,
      '<p>{own}</p>',
      "import { startQuery as start } from './graphql';\nexport const own = <Tab t={start().todo({ id: 'y' })!} />;",
    ],
    'a const exported by a statement': [
      true,
      '<p>{own}</p>',
      "import { startQuery as start } from './graphql';\nconst own = <Tab t={start().todo({ id: 'y' })!} />;\nexport { own as other };",
    ],
    'a component of the project that renders it': [
      false,
      '<Layout><Tab t={t} /></Layout>',
      'function Layout({ children }: { children?: any }) { return <main><p>{children}</p></main>; }',
    ],
  };
  const NAMES: Record<string, string> = {
    'a prop the package names': 'selected',
    'over a constant written on it': 'active',
    'a name the package does not set': 'compact',
    'handed on, but written on the element': 'own',
  };
  const PACKAGES = {
    'react/package.json': JSON.stringify({ name: 'react', version: '19.0.0', types: 'index.d.ts' }),
    'react/index.d.ts':
      'export const Suspense: (props: { children?: any }) => any;\nexport function createContext<T>(value: T): (props: { value: T; children?: any }) => any;\n',
    // Its code is in another directory than its declarations: all of it is read.
    'tabs/package.json': JSON.stringify({
      name: 'tabs',
      version: '1.0.0',
      types: 'types/index.d.ts',
      peerDependencies: { react: '*' },
    }),
    'tabs/types/index.d.ts': 'export function Tabs(props: { children?: any }): any;\n',
    'tabs/lib/index.js': "exports.Tabs = (p) => r.cloneElement(p.children, { selected: true, 'active': 1 });",
    // Beside its declarations: read with what it imports.
    'kit/package.json': JSON.stringify({ name: 'kit', version: '1.0.0', peerDependencies: { react: '*' } }),
    'kit/card.d.ts': 'export function Card(props: { children?: any }): any;\n',
    'kit/card.js': "import { box } from './box';\nexport const Card = (p) => box(p.children);",
    'kit/box.js': 'export const box = (x) => x;',
    'kit/popup.d.ts': 'export function Popup(props: { children?: any }): any;\n',
    'kit/popup.js': "import { Slot } from 'slot';\nexport const Popup = (p) => jsx(Slot, p);",
    'slot/package.json': JSON.stringify({
      name: 'slot',
      version: '1.0.0',
      main: 'index.js',
      types: 'index.d.ts',
      peerDependencies: { react: '*' },
    }),
    'slot/index.d.ts':
      'export function Slot(props: { [name: string]: any }): any;\nexport { Slot as slot };\nexport function createContext(value: any): typeof Slot;\n',
    'slot/index.js':
      'exports.Slot = ({ children, ...rest }) => React.cloneElement(children, merge(rest, children.props));',
    'no-react/package.json': JSON.stringify({
      name: 'no-react',
      version: '1.0.0',
      main: 'index.js',
      types: 'index.d.ts',
    }),
    'no-react/index.d.ts': 'export function Tabs(props: { children?: any }): any;\n',
    'no-react/index.js': 'exports.Tabs = (p) => p.children;',
  };
  const packaged = (name: string, body: string, before: string, on = NAMES[name] ?? 'title') => `${before}
import { startQuery, type Todo } from './graphql';
function Tab({ t, ${on} }: { t: Todo; ${on}?: any }) { return <b>{t.text}{${on} ? t.author?.name : ''}</b>; }
export function Page() { const t = startQuery().todo({ id: 'x' })!; const tab = <Tab t={t} />; return ${body}; }
`;

  it(
    "fetches what a prop asks for that a package's cloneElement() may set, and leaves out the rest",
    { timeout: compileLimit(3) },
    async () => {
      const all = Object.entries(PACKAGED);
      const { compiler, close } = await project(
        Object.fromEntries(
          all.map(([name, [, body, before = '']], index) => [
            `Packaged${index}.tsx`,
            packaged(name, body, before).replace(body.includes('{tab}') ? /$^/ : 'const tab = <Tab t={t} />; ', ''),
          ]),
        ),
        PACKAGES,
      );
      try {
        const { operations, diagnostics } = compiler.check();
        expect(diagnostics.map((each) => `${each.file} ${each.message}`)).toEqual([]);
        expect(
          Object.fromEntries(
            all.map(([name], index) => [
              name,
              operations.some(
                (each) => each.file!.endsWith(`/Packaged${index}.tsx`) && each.document.includes('author'),
              ),
            ]),
          ),
        ).toEqual(Object.fromEntries(all.map(([name, [read]]) => [name, read])));
      } finally {
        close();
      }
    },
  );

  it('follows an edit of the component between the element and the package', { timeout: compileLimit(3) }, async () => {
    const plain = 'export function Frame({ children }: { children?: any }) { return <p>{children}</p>; }\n';
    const { root, compiler, close } = await project(
      {
        'Page.tsx': packaged('', '<Frame><Tab t={t} /></Frame>', "import { Frame } from './Frame';").replace(
          'const tab = <Tab t={t} />; ',
          '',
        ),
        'Frame.tsx': plain,
      },
      PACKAGES,
    );
    const read = () => flat(compiler.check().operations);
    const write = (text: string) => {
      writeFileSync(join(root, 'src', 'Frame.tsx'), text);
      compiler.update({ changed: [join(root, 'src', 'Frame.tsx')] });
    };
    try {
      expect(read()).not.toContain('author');
      write(
        'import { Slot } from \'slot\';\nexport function Frame({ children }: { children?: any }) { return <Slot title="tip">{children}</Slot>; }\n',
      );
      expect(read()).toMatch(/author \{[^}]*name/);
      write(plain);
      expect(read()).not.toContain('author');
    } finally {
      close();
    }
  });
});

describe('the names a cloneElement() in JavaScript sets', () => {
  it.each<[string, string[]]>([
    ['React.cloneElement(child, { selected: a === b, "aria-x": 1, onChange })', ['aria-x', 'onChange', 'selected']],
    [
      '(0, r.cloneElement)(e, _extends({}, props, { in: true, style: _extends({ top: 1 }, s) }))',
      ['in', 'style', 'top'],
    ],
    ['cloneElement(f(a, { no: 1 }), /* { no: 1 } */ { yes: x ? { deep: 1 } : no, })', ['deep', 'yes']],
    ['const childProps = { open: true, "no:": 1 };\n  return cloneElement(child, childProps);', ['open']],
    ['let e={open:!0,size:"a,b: c"};return(0,n.cloneElement)(t,e)', ['open', 'size']],
    ['cloneElement(child, { onClick: function (e) { stop(e); label: 1 }, last: 1 })', ['last', 'onClick']],
    ['cloneElement(child)', []],
    ['import { cloneElement } from "react"; const all = { none: 1 };', []],
  ])('%s', (text, names) => {
    expect([...clonesIn(text).names].sort()).toEqual(names);
  });

  it.each<[string, boolean]>([
    ['cloneElement(child, { selected: true })', false],
    ['cloneElement(child, void 0, more)', false],
    ['const own = { a: 1 }; cloneElement(child, own)', false],
    ['const own = { a: 1 }; own.b = 2; cloneElement(child, own)', true],
    ['cloneElement(child, { ...props, a: 1 })', true],
    ['cloneElement(child, { [name]: 1 })', true],
    ['cloneElement(child, merge(a, child.props))', true],
    ['(0, r.jsx)(child.type, { ...child.props, a: 1 })', true],
    ['function cloneElement(element, config, children) {}', false],
  ])('may set any prop: %s is %s', (text, open) => {
    expect(clonesIn(text).open).toBe(open);
  });
});
