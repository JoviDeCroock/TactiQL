/**
 * Data that leaves a function at a place typed by some of its fields without being handed to another one: returned, kept
 * in a context, a store, an object or a variable of a module. The functions that get it there hand it on to one that
 * names more (`image(account)`), so the query asks for it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileLimit } from '../../../vitest.shared.ts';
import type { BackendName, CheckResult } from '../src/index.ts';
import { checkEdits, checkProject } from './small-project.ts';

const SDL = `
type Query { account: Account! }
type Account { id: ID! slug: String name: String imageUrl: String }
`;

const IMAGE = `export type Known = { slug?: string | null; name?: string | null };
export type Pictured = { slug?: string | null; imageUrl?: string | null };
export function image(account: Pictured) { return account.imageUrl ?? account.slug; }
export function named(account: Known): Known { return account; }
`;

const HOOKS = `import { createContext, useContext } from 'react';
import { startQuery } from './graphql';
import { image, type Known } from './image';
export function useKnown(): Known { return startQuery().account; }
export const useArrow = (): Known => startQuery().account;
export function useCast() { return startQuery().account as Known; }
export function useBoxed(): { known: Known; loading: boolean } { return { known: startQuery().account, loading: false }; }
export function useGetter(): () => Known { const { account } = startQuery(); return () => account; }
export function useOuter(): Known { return useInner(); }
function useInner(): Known { return startQuery().account; }
export function useUnread(): Known { return startQuery().account; }
export const Current = createContext<Known | null>(null);
export const useCurrent = () => useContext(Current);
export const Direct = createContext<Known | null>(null);
export const Boxed = createContext<{ known: Known | null }>({ known: null });
export const Unread = createContext<Known | null>(null);
export const holder: { known?: Known } = {};
export const byId = new Map<string, Known>();
function makeStore() {
  let state: Known = {};
  return { set(next: Known) { state = next; }, get: (): Known => state };
}
export const store = makeStore();
export class Shelf {
  private known: Known = {};
  put(known: Known) { this.known = known; }
  show() { return image(this.known); }
}
`;

const APP = `import { useContext } from 'react';
import { startQuery } from './graphql';
import { image, named } from './image';
import { Boxed, byId, Current, Direct, holder, Shelf, store, Unread, useArrow, useBoxed, useCast, useCurrent, useGetter, useKnown, useOuter, useUnread } from './hooks';
export function A() { return <i>{image(useKnown())}</i>; }
export function B() { const known = useArrow(); return <i>{image(known)}</i>; }
export function C() { return <i>{image(useCast())}</i>; }
export function D() { const { known } = useBoxed(); return <i>{image(known)}</i>; }
export function E() { const get = useGetter(); return <i>{image(get())}</i>; }
export function F() { return <i>{image(useOuter())}</i>; }
export function G() { return <i>{useUnread().name}</i>; }
export function HasCurrent() { return <Current.Provider value={startQuery().account}><H /></Current.Provider>; }
function H() { const known = useCurrent(); return <i>{known && image(known)}</i>; }
export function HasDirect() { return <Direct value={startQuery().account}><I /></Direct>; }
function I() { const known = useContext(Direct); return <i>{known && image(known)}</i>; }
export function HasBoxed() { return <Boxed.Provider value={{ known: startQuery().account }}><J /></Boxed.Provider>; }
function J() { const { known } = useContext(Boxed); return <i>{known && image(known)}</i>; }
export function HasUnread() { return <Unread.Provider value={startQuery().account}><K /></Unread.Provider>; }
function K() { return <i>{useContext(Unread)?.name}</i>; }
export function HasHolder() { const { account } = startQuery(); return <button onClick={() => { holder.known = account; }} />; }
export function L() { return <i>{holder.known && image(holder.known)}</i>; }
export function HasMap() { const { account } = startQuery(); return <button onClick={() => { byId.set(account.id, account); }} />; }
export function M() { const known = byId.get('1'); return <i>{known && image(known)}</i>; }
export function HasStore() { const { account } = startQuery(); return <button onClick={() => store.set(account)} />; }
export function N() { return <i>{image(store.get())}</i>; }
const shelf = new Shelf();
export function HasShelf() { const { account } = startQuery(); return <button onClick={() => shelf.put(account)}>{shelf.show()}</button>; }
export function HasBack() { return <i>{image(named(startQuery().account))}</i>; }
`;

describe.each<BackendName>(['typescript', 'tsrs'])(
  'data that leaves a function at a place that names less of it than its readers, on %s',
  (backend) => {
    let result: CheckResult;
    beforeAll(async () => {
      result = await checkProject(SDL, { 'image.ts': IMAGE, 'hooks.ts': HOOKS, 'App.tsx': APP }, backend);
    }, compileLimit(6));
    const query = (name: string) => result.operations.find((each) => each.name === `${name}Query`)?.document;

    it('is no error', () => {
      expect(result.diagnostics.map((each) => `${each.file}:${each.line}: ${each.code}: ${each.message}`)).toEqual([]);
    });

    it.each(['useKnown', 'useArrow', 'useCast', 'useBoxed', 'useGetter', 'useInner'])('returned by %s', (name) => {
      expect(query(`hooks_${name}`)).toContain('imageUrl');
    });

    it.each(['HasCurrent', 'HasDirect', 'HasBoxed', 'HasHolder', 'HasMap', 'HasStore', 'HasShelf', 'HasBack'])(
      'kept by %s',
      (name) => {
        expect(query(`App_${name}`)).toContain('imageUrl');
      },
    );

    it('asks for no more where nothing reads more', () => {
      expect(query('hooks_useUnread')).toMatch(/name/);
      expect(query('hooks_useUnread')).not.toContain('imageUrl');
      expect(query('App_HasUnread')).toMatch(/name/);
      expect(query('App_HasUnread')).not.toContain('imageUrl');
    });

    it(
      'follows an edit of what reads it, in a module the hook does not import',
      async () => {
        const image = (field: string) => `export type Pictured = { slug?: string | null; ${field}?: string | null };
export function image(account: Pictured) { return account.${field}; }`;
        const results = await checkEdits(
          SDL,
          {
            'hook.ts': `import { startQuery } from './graphql';
export function useKnown(): { slug?: string | null; name?: string | null } { return startQuery().account; }`,
            'image.ts': image('imageUrl'),
            'A.tsx': `import { useKnown } from './hook'; export function A() { return <i>{useKnown().name}</i>; }`,
          },
          [
            {
              'B.tsx': `import { useKnown } from './hook'; import { image } from './image'; export function B() { return <i>{image(useKnown())}</i>; }`,
            },
            { 'image.ts': image('name') },
            { 'image.ts': image('imageUrl') },
            { 'B.tsx': undefined },
          ],
          backend,
        );
        const asked = results.map((each) => each.operations[0]!.document.includes('imageUrl'));
        expect(asked).toEqual([false, true, false, true, false]);
      },
      compileLimit(5),
    );
  },
);
