/**
 * Children as columns: a package's element given rows (`<DataTable value={rows}>`, `<BarChart data={rows}>`) whose
 * children name fields of the rows by props of their own (`<Column field="title" />`, `<Bar dataKey="number" />`), which
 * nothing in their types ties to the rows. The library may read the rows by any string handed to the element or to its
 * children, so what they read is known only when every prop handed to them is accounted for; until then the element's
 * TACTIQL1352 stands, naming the prop that keeps it. Each prop is told by its type and its value, never by its name:
 * 1. the rows prop itself (not here);
 * 2. a key: typed by a key of the child's own type parameter (recharts' `DataKey<T>`), or typed as a plain string where
 *    one child of the same component names a field there and another child has that prop too. A string, or strings in
 *    sight, select the fields they name (one that names no field is `unnamed`, or `misspelt` where it is written at a key
 *    of the child's type parameter and a field is near it: TACTIQL1019); a value known only when the program runs is
 *    TACTIQL1013 (`computed`);
 * 3.-5. any other string written there (in place, a list of them, the keys of an object for a prop typed with a string
 *    index signature, the members of a union of string literals): a field it names is selected (a coincidence costs one
 *    field, which is sound); one that names no field is inert;
 * 6. a value that cannot carry a field name (a number, a boolean, an element, a prop typed as what React renders, an
 *    object with no string in its type): inert;
 * 7. a function: inert when its parameters cannot reach a row, or a parameter that can is never read into (formatted,
 *    compared, handed to `String`, `Number` or a template), or when the app types its parameter as a row of the element's
 *    (`body={(issue: Issue) => ...}`: followed as called with one, `followed`); `opaque` otherwise;
 * 8. a value for a prop the element also takes from React's DOM attribute types (`className`, `stroke`): passed to the
 *    DOM, inert.
 * Anything else (a string known only at run time anywhere else, a spread it cannot read, a component of the project
 * among the children) is `unaccounted`, and keeps the TACTIQL1352.
 */

/** A prop of the element or of one child, as `childInstances` (analyze.ts) saw it. */
export interface ChildProp<N> {
  name: string;
  value: N;
  /** The string written there (in the element, or in the item of the list the child is made from), when it is one. */
  literal?: string | undefined;
  /** The strings it holds where the compiler sees them all (a list of strings, an object's keys, a union of literals). */
  literals?: readonly string[] | undefined;
  /** The library types it by a key of the child's own type parameter (`DataKey<T>`). */
  typedKey: boolean;
  /** Typed as a plain string (`field?: string`): a key where a sibling's string says so. */
  plainString: boolean;
  /** Rules 6-8: it names no field, whatever it holds. */
  inert: boolean;
  /** What leaves the rows' reads unseen: a function that reads into a row, a spread, a component of the project. */
  opaque?: 'function' | 'spread' | 'component' | undefined;
  /** Rule 7: a function the analysis follows as called with a row, its parameter typed as one (inert here). */
  followed?: boolean | undefined;
  /** How a message shows it (`<Bar dataKey="number">`). */
  text: string;
}

/** The element itself (`parent`), or one child: an element, or one item of the list it is made from. */
export interface ChildInstance<N> {
  /** The component, by its tag's text. */
  component: string;
  parent?: boolean;
  props: readonly ChildProp<N>[];
}

export interface ChildColumns<N> {
  /** Field paths named where the compiler sees them, with the prop that names each. */
  keys: { path: string; prop: ChildProp<N> }[];
  /** Keys whose value is known only when the program runs: TACTIQL1013. */
  computed: ChildProp<N>[];
  /** Strings at keys that name no field of the rows. */
  unnamed: ChildProp<N>[];
  /**
   * A string at a key typed by the child's own type parameter that names no field and is near one (`misspelt` says):
   * TACTIQL1019 at it, and the rest selected, as it reads nothing that is fetched.
   */
  misspelt: { path: string; prop: ChildProp<N> }[];
  /** What leaves the rows' reads unseen. */
  opaque: ChildProp<N>[];
  /** Values that may name a field, known only when the program runs, at a prop that is no key. */
  unaccounted: ChildProp<N>[];
  /** The prop that keeps the element's TACTIQL1352, when one does: the first opaque, unaccounted or unnamed one. */
  blocking?: ChildProp<N> | undefined;
}

/**
 * The props sorted by the rules above; `namesField` says whether a name is a field of the rows, and `misspelt` whether
 * a string that names none is near one.
 */
export function childColumns<N>(instances: readonly ChildInstance<N>[], namesField: (name: string) => boolean,
  misspelt: (literal: string) => boolean = () => false): ChildColumns<N> {
  const names = (literal: string | undefined) => literal !== undefined && namesField(literal.split('.')[0]!);
  // A plain string prop of a component is a key where one child's string there names a field and another child has it too.
  const plainKeys = new Set<string>();
  for (const [index, instance] of instances.entries()) {
    if (instance.parent) continue;
    for (const prop of instance.props) {
      if (!prop.plainString || !names(prop.literal)) continue;
      const other = instances.some((each, at) => at !== index && each.component === instance.component &&
        each.props.some((sibling) => sibling.name === prop.name));
      if (other) plainKeys.add(`${instance.component}\u0000${prop.name}`);
    }
  }
  const out: ChildColumns<N> = { keys: [], computed: [], unnamed: [], misspelt: [], opaque: [], unaccounted: [] };
  for (const instance of instances) {
    for (const prop of instance.props) {
      if (prop.opaque) {
        out.opaque.push(prop);
        continue;
      }
      const strings = prop.literal !== undefined ? [prop.literal] : prop.literals;
      if (prop.typedKey || (!instance.parent && plainKeys.has(`${instance.component}\u0000${prop.name}`))) {
        if (!strings) out.computed.push(prop);
        for (const string of strings ?? []) {
          if (names(string)) out.keys.push({ path: string, prop });
          else if (prop.typedKey && prop.literal !== undefined && misspelt(string)) out.misspelt.push({ path: string, prop });
          else if (!out.unnamed.includes(prop)) out.unnamed.push(prop);
        }
        continue;
      }
      if (prop.inert) continue;
      if (strings) {
        for (const string of strings) if (names(string)) out.keys.push({ path: string, prop });
        continue;
      }
      out.unaccounted.push(prop);
    }
  }
  out.blocking = out.opaque[0] ?? out.unaccounted[0] ?? out.unnamed[0];
  return out;
}
