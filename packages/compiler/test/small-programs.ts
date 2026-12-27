/** Many small components over one schema, each in a module of its own, compiled as one project: what each asks for. */
import { Kind, parse, type SelectionSetNode } from 'graphql';
import type { BackendName } from '../src/index.ts';
import { checkProject } from './small-project.ts';

const SDL = `
type Query { first: Todo! other: Todo! list: [Todo!]! page: TodoPage }
type TodoPage { edges: [TodoEdge] total: Int! }
type TodoEdge { cursor: String! node: Todo }
type Todo { id: ID! text: String! done: Boolean! author: User }
type User { id: ID! name: String! }
`;
const HEAD = `import { useReducer, useRef } from 'react';
import { startQuery, type Todo, type User } from './graphql';
type Read = (todo: Todo) => string;
const readText: Read = (todo) => todo.text;
const readAuthor: Read = (todo) => todo.author?.name ?? '';
const pick = (): Read => readAuthor;
`;

/**
 * The body of a component with `query`, `first` (one todo), `list` and `flag`, what stands before it, and what it comes to:
 * the fields asked for (`first{text} list{text}`), or the codes of its errors. `modules` stand beside it, by name.
 */
export interface Program {
  body: string;
  before?: string;
  comes: string;
  modules?: Readonly<Record<string, string>>;
  /** Written in a .ts file (`<Todo[]>rows`). */
  ts?: true;
}

/** The fields a document asks for, through its fragments, without the ones the compiler adds and without data nothing is read of. */
function fieldsOf(document: string): string {
  const { definitions } = parse(document);
  const fragments = new Map<string, SelectionSetNode>(
    definitions.flatMap((each) =>
      each.kind === Kind.FRAGMENT_DEFINITION ? [[each.name.value, each.selectionSet]] : [],
    ),
  );
  type Fields = Map<string, Fields | undefined>;
  const collect = (set: SelectionSetNode, into: Fields): Fields => {
    for (const each of set.selections) {
      if (each.kind === Kind.FIELD) {
        const name = each.name.value;
        if (['id', '__typename'].includes(name)) continue;
        into.set(name, each.selectionSet ? collect(each.selectionSet, into.get(name) ?? new Map()) : undefined);
      } else collect(each.kind === Kind.INLINE_FRAGMENT ? each.selectionSet : fragments.get(each.name.value)!, into);
    }
    return into;
  };
  const print = (fields: Fields): string =>
    [...fields]
      .flatMap(([name, below]) => (below ? (print(below) ? [`${name}{${print(below)}}`] : []) : [name]))
      .sort()
      .join(' ');
  const operation = definitions.find((each) => each.kind === Kind.OPERATION_DEFINITION);
  return operation ? print(collect(operation.selectionSet, new Map())) : '';
}

/** What each program comes to, by its name. */
export async function outcomesOf(
  programs: Readonly<Record<string, Program>>,
  backend: BackendName,
): Promise<Map<string, string>> {
  const names = Object.keys(programs);
  const modules: Record<string, string> = {
    'box.d.ts': `declare module 'box' {
  export interface Boxed<T> { add(row: T): void; first(): T }
  export function createBox<T>(rows: T[]): Boxed<T>;
}
declare module 'grid' {
  export interface Cell<T> { row: { original: T } }
  export type Column<T> = { header: string; cell?: (info: Cell<T>) => any; accessorFn?: (row: T) => unknown };
  export function useTable<T>(options: { data: T[]; columns: Column<T>[] }): { render(): any };
  export function Grid<T>(props: { data: T[]; columns: Column<T>[] }): any;
}
`,
  };
  names.forEach((name, index) => {
    const { body, before = '', modules: beside = {}, ts } = programs[name]!;
    const own = (code: string) =>
      code.replaceAll("'./", `'./p${index}_`).replaceAll(`./p${index}_graphql`, './graphql');
    modules[`p${index}_page.${ts ? 'ts' : 'tsx'}`] = own(`${HEAD}${before}
export function Page({ flag, key }: { flag: boolean; key: string }) {
  const query = startQuery();
  const { first, list } = query;
  ${body}
}
`);
    for (const [file, code] of Object.entries(beside)) modules[`p${index}_${file}`] = own(code);
  });
  const { diagnostics, operations } = await checkProject(SDL, modules, backend);
  return new Map(
    names.map((name, index) => {
      const mine = (file: string | undefined) => !!file?.includes(`/p${index}_`);
      const codes = diagnostics.filter((each) => mine(each.file) && each.severity === 'error').map((each) => each.code);
      const page = operations.find((each) => mine(each.file) && each.name.includes('Page'));
      return [name, codes.length ? [...new Set(codes)].join(' ') : page ? fieldsOf(page.document) : 'no query'];
    }),
  );
}
