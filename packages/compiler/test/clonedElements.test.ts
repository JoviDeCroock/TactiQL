/**
 * An element whose props a `cloneElement()` may change after it is written (`cloneElement(<Tab todo={t} />, { on: true })`,
 * the clone in a `Tabs` that its children reach): what the component reads under a condition on such a prop is fetched, and
 * a field argument from one is said. An element only React holds keeps what is written on it: a field its props rule out is
 * not fetched. The names a clone sets count for the whole project, so each case has a prop name of its own (`ON`).
 */
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import { Compiler, resolveConfig } from '../src/index.ts';
import { runtimeStub } from './projectRuntime.ts';

const TAB = "function Tab({ t, ON }: { t: Todo; ON?: boolean }) { return <b>{t.text}{ON ? t.author?.name : ''}</b>; }\n";
/** The author is read once the clone sets the prop. */
const FETCHED: Record<string, readonly [body: string, before?: string]> = {
  'cloned where it is written': ['return cloneElement(<Tab t={t} />, { ON: true });'],
  'cloned over the value written on it': ['return cloneElement(<Tab t={t} ON={false} />, { ON: true });'],
  'chosen, then cloned': ['return cloneElement(t.done ? <Tab t={t} /> : <i />, { ON: true });'],
  'kept in a const': ['const tab = <Tab t={t} />; return cloneElement(tab, { ON: true });'],
  'by the parent of its children': ['return <Tabs><Tab t={t} /></Tabs>;', 'function Tabs({ children }: { children: any }) { return Children.map(children, (c: any) => cloneElement(c, { ON: true })); }\n'],
  'by the parent it is a prop of': ['return <Frame icon={<Tab t={t} />} />;', 'function Frame({ icon }: { icon: any }) { return <p>{cloneElement(icon, { ON: true })}</p>; }\n'],
  'returned by a helper': ['const tab = () => <Tab t={t} />; return cloneElement(tab(), { ON: true });'],
  'of a list of elements': ['return list.map((each) => <Tab t={each} />).map((each) => cloneElement(each, { ON: true }));'],
  'by an imported name': ['return copy(<Tab t={t} />, { ON: true });'],
  'by the namespace': ['return React.cloneElement(<Tab t={t} />, { ON: true });'],
  'with props typed': ['return cloneElement(<Tab t={t} />, extra);', 'declare const extra: { ON?: boolean };\n'],
  'with a spread among them': ['return cloneElement(<Tab t={t} />, { ...extra, key: 1 });', 'declare const extra: { ON?: boolean };\n'],
};
/** Nothing clones what React alone holds, though the project clones the name elsewhere (`Elsewhere`). */
const DROPPED: Record<string, readonly [body: string, before?: string]> = {
  'returned by its component': ['return <Tab t={t} />;'],
  'in an element of the DOM': ['return <ul><li>{t.done && <Tab t={t} />}</li></ul>;'],
  'one of a list in an element of the DOM': ['return <ul>{list.map((each) => <Tab t={each} />)}</ul>;'],
  'in a fragment': ['return <><Tab t={t} ON={false} /></>;'],
};
/** A clone sets another name: what is written on the element says all there is to know of this one. */
const UNNAMED = ['return <Box><Tab t={t} /></Box>;', 'function Box({ children }: { children: any }) { return cloneElement(children, { other: 1 }); }\n'] as const;
/** A size a field argument comes from. */
const SIZED = ['return cloneElement(<Sized user={t.author!} />, { size: 64 });', "function Sized({ user, size = 32 }: { user: User; size?: number }) { return <img src={user.avatar({ size }) ?? ''} />; }\n"] as const;

const cases = Object.entries<readonly [string, string?]>({ ...FETCHED, ...DROPPED, UNNAMED, SIZED });
const indexOf = (name: string) => cases.findIndex(([each]) => each === name);
const module = (body: string, before: string, on: string) => `import * as React from 'react';
import { Children, cloneElement, cloneElement as copy } from 'react';
import { startQuery, type Todo, type User } from './graphql';
${TAB}${before}
export function Page() {
  const t = startQuery().todo({ id: 'x' })!;
  const list = startQuery().todos({ limit: 5 });
  ${body}
}
export function Elsewhere({ children }: { children: any }) { return cloneElement(children, { ELSEWHERE: true }); }
`.replaceAll('ELSEWHERE', on in DROPPED ? 'ON' : 'none').replaceAll('ON', `on${indexOf(on) + 1}`);

async function project(files: Record<string, string>) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'tactiql-cloned-')));
  mkdirSync(join(root, 'src'));
  copyFileSync(runtimeStub, join(root, 'src', 'runtime.d.ts'));
  for (const name of ['schema.graphql', 'tsconfig.json']) copyFileSync(join(import.meta.dirname, 'fixtures', 'app', name), join(root, name));
  writeFileSync(join(root, 'src', 'jsx.d.ts'), 'declare namespace JSX { interface Element { x: 1 } interface IntrinsicElements { [name: string]: any } }');
  mkdirSync(join(root, 'node_modules', 'react'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'react', 'package.json'), JSON.stringify({ name: 'react', version: '19.0.0', types: 'index.d.ts' }));
  writeFileSync(join(root, 'node_modules', 'react', 'index.d.ts'), 'export function cloneElement(element: any, props?: any, ...children: any[]): any;\nexport const Children: { map(children: any, f: (child: any) => any): any };\n');
  for (const [name, text] of Object.entries(files)) writeFileSync(join(root, 'src', name), text);
  const compiler = await Compiler.create(resolveConfig({ root, schema: 'schema.graphql', backend: 'tsrs' }));
  return { root, compiler, close: () => (compiler.close(), rmSync(root, { recursive: true, force: true })) };
}
const flat = (documents: readonly { document: string }[]) => documents.map(({ document }) => document).join(' ').replace(/\s+/g, ' ');

describe('elements cloneElement() may change', () => {
  let app: Awaited<ReturnType<typeof project>>;
  let checked: ReturnType<Compiler['check']>;
  beforeAll(async () => {
    app = await project(Object.fromEntries(cases.map(([name, [body, before = '']], index) => [`case${index}.tsx`, module(body, before, name)])));
    checked = app.compiler.check();
  }, compileLimit(4));
  afterAll(() => app.close());
  const errors = (name: string) => checked.diagnostics.filter((each) => each.file.endsWith(`/case${indexOf(name)}.tsx`));
  const document = (name: string) => flat(checked.operations.filter((each) => each.file?.endsWith(`/case${indexOf(name)}.tsx`)));

  it.each(Object.keys(FETCHED))('fetches what the prop a clone sets asks for: %s', (name) => {
    expect(errors(name).map((each) => each.code)).toEqual([]);
    expect(document(name)).toMatch(/author \{[^}]*name/);
  });

  it.each([...Object.keys(DROPPED), 'UNNAMED'])('leaves out what the element rules out, where no clone changes it: %s', (name) => {
    expect(errors(name).map((each) => each.code)).toEqual([]);
    expect(document(name)).toContain('text');
    expect(document(name)).not.toContain('author');
  });

  it('says a field argument from a prop the clone sets, where the clone is', () => {
    expect(errors('SIZED').map((each) => each.code)).toEqual(['TACTIQL1012']);
    expect(errors('SIZED')[0]!.message).toMatch(/cloneElement\(\) at \S*case\d+\.tsx:\d+:\d+ may give this element another "size"/);
  });

  it('takes a clone with props of any name, or handed on as a value, for one that may set each prop', { timeout: compileLimit(6) }, async () => {
    const page = module('return <Holder><Tab t={t} /></Holder>;', "import { Holder } from './Holder';\n", 'any');
    const holder = (body: string) => `import { cloneElement } from 'react';\n${body}\n`;
    const plain = holder('export function Holder({ children }: { children: any }) { return children; }').replace(/import.*\n/, '');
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
  });
});
