/**
 * One call of a package that names fields of the data by their keys (`libraryKeys`): the data and the call as found
 * before the walk, and what the walk of the call's other arguments and props collects (the paths named, where each is
 * written, the values it cannot see), which the end of `libraryKeys` selects or says.
 */
import { ANY_FIELD, type CallLike, type FnNode, type Input, type Target } from '../analysis-types.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import type { SchemaModel } from '../../schema/schema.ts';

/** Whether a segment of a path is an index of a list (`0` of `comments.0.body`): no field of a schema is named by digits. */
export const isIndex = (segment: string) => /^\d+$/.test(segment);

/** A string at a member typed as a list of field names or a plain name, not known here or naming no field (see `plainList`). */
export interface ListOther {
  name: string;
  declared: Sync.Type | undefined;
  value: Ast.Node;
  why: 'unknown' | 'no-field';
  whole: boolean;
  single?: boolean;
  seen?: boolean;
  containers?: readonly Sync.Type[];
}

/** What `libraryKeys` found of the call and the data before it walks the call. */
export interface KeyCallGiven {
  node: CallLike;
  input: Input;
  inside: boolean;
  call: boolean;
  declared: Sync.Signature;
  declaration: Ast.Node;
  own: readonly number[];
  curried: Ast.CallExpression | undefined;
  given: Sync.Type;
  item: Sync.Type;
  targets: readonly Target[];
  typenames: readonly string[];
  rowsInside: Ast.Node | undefined;
  rowsText: string;
  rowsOperand: string;
  holder: readonly string[];
  routes: readonly (readonly string[])[];
  boxed: boolean;
  untracedRows: boolean;
  untracedWhy: string | undefined;
  saidBefore: number;
  tied: Set<number>;
}

export class KeyCall {
  readonly node: CallLike;
  readonly input: Input;
  /** (`inside`: the data is spread into the object the call is given, `t('title', { ...todo, count })`, whose other members name nothing.) */
  readonly inside: boolean;
  readonly call: boolean;
  readonly declared: Sync.Signature;
  readonly declaration: Ast.Node;
  readonly own: readonly number[];
  readonly curried: Ast.CallExpression | undefined;
  readonly given: Sync.Type;
  readonly item: Sync.Type;
  readonly targets: readonly Target[];
  readonly typenames: readonly string[];
  /** The names the code wrote into copies of the data (`owner` of `{ ...todo, owner: viewer }`): a path may start with one. */
  private readonly written: ReadonlySet<string>;
  readonly rowsInside: Ast.Node | undefined;
  // The rows as the messages name them: a spread's member by its way (`props.rows`).
  readonly rowsText: string;
  // Before `.map(...)` in a fix: in parentheses unless a member can follow it as written (`(todos as Todo[]).map`).
  readonly rowsOperand: string;
  readonly holder: readonly string[];
  readonly routes: readonly (readonly string[])[];
  readonly routed: boolean;
  readonly boxed: boolean;
  readonly untracedRows: boolean;
  readonly untracedWhy: string | undefined;
  // What this call has said (a renderer of another module, TACTIQL1055): then the fallback below does not say it again.
  readonly saidBefore: number;
  /** The type parameters a string names a field of the data through (see `tiedParameters`). */
  readonly tied: Set<number>;

  // Each field path a key names, with the argument of the call that names it: the read is recorded there, so `why` and
  // `print --fields` give the key as the reason (the data itself may start where its own root read does).
  readonly names = new Map<string, Ast.Node>();
  namingArgument: Ast.Node | undefined;
  /** The string written in the code that names a path, where one does: a name that is no field is said there. */
  readonly writtenAt = new Map<string, Ast.Node>();
  /** Paths written as one string at a position known to take a key, not a value (see `walk`): a name in it that is no field and is near one is TACTIQL1019. */
  readonly certainKeys = new Set<string>();
  /** Strings at a name position known to take a key whose first name is no field: TACTIQL1019 where a field is near. */
  readonly unfielded = new Map<string, Ast.Node>();
  // The names written in a map of names to keys beside the rows (see `recordKeys`), and where the first one is.
  readonly recordNamed: string[] = [];
  recordAt: Ast.Node | undefined;
  insideRecords = false;
  /** Strings at key positions not known here: the value, and the members of it they are (`accessorKey` of `columns`). */
  readonly unknown: { value: Ast.Node; where: readonly string[] }[] = [];
  // Functions the library calls with the data, in a value the walk cannot open (see `typed`): what they read is not seen.
  readonly opaque: { value: Ast.Node; where: readonly string[] }[] = [];
  // What `typed` walked in this call: a library's types share their members' types (antd's ColumnType<T> holds ReactNode,
  // CSSProperties and itself in `children`), and walking each again on every path asked the checker millions of times.
  readonly typedSeen = new Set<string>();
  // A string at a member typed `string` (MUI's `field`, react-data-grid's `key`) that names a field of the data: selected
  // where it is written, at worst fetched and not read (`headerName: 'title'`). The members that named one, and values
  // there that are no literal (TACTIQL1013 where the same member names a field elsewhere, below).
  readonly plainNamed = new Set<string>();
  readonly plainOther: { name: string; value: Ast.Node; types: readonly Sync.Type[]; containers: readonly Sync.Type[] }[] = [];
  // A list of such strings (minisearch's `fields: string[]` of `Options<T>`): each string as one at that member, the member
  // naming fields where one of its strings names one. The member a list is walked for (`plainList`), and what is said at
  // the end: a string of such a member not known here or naming no field, and a list the walk does not see.
  plainList: string | undefined;
  // (`single`: a member typed plain `string` in a value the walk cannot open, said after the functions it may hold.)
  // (`declared`: the member's declared type, named in the message only when one is said.)
  readonly listOther: ListOther[] = [];
  // The `id` of a state of the library's own type, no part of it in terms of the rows (TanStack Table's `state: { sorting }`,
  // `{ id: string; desc: boolean }[]`): it names one of the columns, whose own reads are followed where they are given.
  readonly columnIds: ListOther[] = [];
  // A function the walk followed (a column's `render` written in place): what it reads is selected where it is read.
  followedFunction = false;
  // Whether the call has a place that names a field of the data (a key of `T`, a member typed as a field name): only then
  // is writing the field there a fix (see the end).
  keyPlace = false;
  // What an element is given beside the data that may name its fields (props typed by `T`, its children), and whether each
  // is written empty (`columns={[]}`): see the end.
  readonly beside: { value: Ast.Node; empty: boolean }[] = [];
  // (By the size of `tied` too: a curried form adds the parameters of the call that made it, below.)
  readonly mentions = new Map<string, boolean>();
  readonly visited = new Set<string>();
  currentCall: CallLike;
  readonly namedElements = new Set<string>();
  argumentIndex: number | undefined;
  /** The name in this module of another module's list the walk is in (`columnDefs={importedColumns}`). */
  entered: Ast.Node | undefined;

  private readonly schema: SchemaModel;

  constructor(schema: SchemaModel, given: KeyCallGiven) {
    this.schema = schema;
    this.node = given.node;
    this.input = given.input;
    this.inside = given.inside;
    this.call = given.call;
    this.declared = given.declared;
    this.declaration = given.declaration;
    this.own = given.own;
    this.curried = given.curried;
    this.given = given.given;
    this.item = given.item;
    this.targets = given.targets;
    this.typenames = given.typenames;
    this.written = new Set(given.targets.flatMap((target) => [...target.written?.keys() ?? []]).filter((name) => name !== ANY_FIELD));
    this.rowsInside = given.rowsInside;
    this.rowsText = given.rowsText;
    this.rowsOperand = given.rowsOperand;
    this.holder = given.holder;
    this.routes = given.routes;
    this.routed = given.routes.some((route) => route.length > 0);
    this.boxed = given.boxed;
    this.untracedRows = given.untracedRows;
    this.untracedWhy = given.untracedWhy;
    this.saidBefore = given.saidBefore;
    this.tied = given.tied;
    this.currentCall = given.node;
  }

  addName(name: string): void {
    if (!this.names.has(name)) this.names.set(name, this.namingArgument ?? this.input.expression);
  }

  /** Whether a path starts with a field of the data, or with a member the code gave a copy of it. */
  fielded(data: string): boolean {
    const name = data.split('.')[0]!;
    return this.written.has(name) || this.typenames.some((typename) => !!this.schema.field(typename, name));
  }

  toData(text: string): string | undefined {
    const segments = text.split('.');
    let first: string | undefined;
    for (const route of this.routes) {
      let reached = 0;
      let off = false;
      const rest: string[] = [];
      for (const segment of segments) {
        if (reached < route.length) {
          // (`*`: a key of an index signature, any name; see `typeRoutes`.)
          if (segment === route[reached] || route[reached] === '*') reached++;
          else if (!isIndex(segment)) {
            off = true;
            break;
          }
        } else if (!isIndex(segment)) rest.push(segment);
      }
      if (off || reached < route.length || !rest.length) continue;
      if (this.fielded(rest.join('.'))) return rest.join('.');
      first ??= rest.join('.');
    }
    return first;
  }

  // Whether a path ends where the data is, past a holder's members (`row` of `{ row: todo }`), no field after.
  reachesData(text: string): boolean {
    const segments = text.split('.').filter((segment) => !isIndex(segment));
    return this.routes.some((route) => route.length > 0 && segments.length === route.length &&
      route.every((step, at) => step === '*' || step === segments[at]));
  }

  startsField(text: string): boolean {
    const data = this.toData(text);
    return data !== undefined && this.fielded(data);
  }

  // (A path through a member of a holder, `row` of `{ row: todo }`, that ends before the data or leaves it.)
  throughHolder(text: string): boolean {
    return this.routes.some((route) => route.length > 0 && (route[0] === '*' || text.split('.').find((segment) => !isIndex(segment)) === route[0]));
  }
}
