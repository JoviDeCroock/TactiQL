/**
 * Linking: resolves the fragments an operation spreads, across modules, into documents.
 *
 * Fragment arguments are settled here rather than in the analysis of each module,
 * because which parameters of a function are fragment arguments depends on the
 * functions it passes them on to, which may live in other modules. Analysis records
 * what every call passes (`SpreadNode.passed`); linking matches that against the
 * arguments each fragment turns out to have.
 *
 * Two documents come out of it. The inline one, which the client sends, compiles
 * fragment arguments away by specializing each fragment per distinct set of argument
 * values. The native one keeps them in the syntax of the fragment arguments RFC, except
 * where GraphQL could not tell that two fragments' arguments agree (`specializeNative`).
 */
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import {
  getNamedType,
  getNullableType,
  isAbstractType,
  isCompositeType,
  isEnumType,
  isInterfaceType,
  isInputObjectType,
  isListType,
  isNonNullType,
  isObjectType,
  parse,
  parseType,
  typeFromAST,
  TypeInfo,
  validate,
  visit,
  visitWithTypeInfo,
  GraphQLError,
  type ASTNode,
  type DocumentNode,
  type GraphQLInputType,
  type GraphQLOutputType,
  type GraphQLSchema,
} from 'graphql';
import { START_QUERY } from './codegen.ts';
import { directiveVariables, type DirectiveVariable, type OperationDirective } from './directives.ts';
import { codes, formatRecipe, infoOf, type Code, type ExtraArgs, type Fix, type RecipeId } from './diagnostics.ts';
import {
  atomicText,
  computedKey,
  computedText,
  createSelectionSet,
  defaultsKey,
  passedValueKey,
  mixedArgumentAdvice,
  slotKey,
  walkSelectionSets,
  type Argument,
  type ArgSlot,
  type ArgValue,
  type ComputedArgument,
  type FieldNode,
  type FragmentArgument,
  type FragmentIR,
  type JsLiteral,
  type OperationIR,
  type PassedValue,
  type ProviderSite,
  type RootIR,
  type SelectionSet,
  type SlotDefault,
  type SpreadNode,
  type VariableDef,
  type AmbientValue,
  type AmbientLive,
  type AmbientPlace,
  type AmbientWrite,
  ambientBindingKey,
  ambientKey,
} from './ir.ts';
import { literalToValue, placeholderFor, truthy } from './literal.ts';
import { printArguments, printFragment, printOperation, printValue, type KeyFragment } from './print.ts';

export type FragmentArgumentsMode = 'inline' | 'native';

export interface LinkHost {
  readonly schema: GraphQLSchema;
  /** The config's operation directives, checked against the schema: written on every operation of the kinds each is declared for. */
  readonly operationDirectives?: readonly OperationDirective[] | undefined;
  /** The fragment a spread refers to, from the analysis of the module defining it. */
  fragmentOf(spread: SpreadNode): FragmentIR | undefined;
  /** Whether a module is part of the TypeScript project, so the compiler analyzes it. */
  inProject?(file: string): boolean;
  /** Whether the analysis of a module of the project reported an error, which says what it could not make. */
  failed?(file: string): boolean;
  /**
   * A fragment that stands in for one whose reads this operation leaves out (a test
   * module's, see `Compiler.appLinker`): it selects nothing, so its name cannot clash with
   * another fragment's (`Foo.test.tsx` and `Foo.tsx` make the same names).
   */
  leftOut?(fragment: FragmentIR): boolean;
  /** `file:line:column` of an offset, for messages that point at a second place. */
  position(file: string, offset: number): string;
  /** A file as messages name it: from the project's root (its absolute path when absent). */
  relative?(file: string): string;
  /** Fields every selection set of a type selects (`id`), for normalized caches. */
  keyFields?(type: string): readonly string[];
  /** For an interface or union: the inline fragments that select the key fields of each type it can be (see `keyFragmentsOf`). */
  keyFragments?(type: string): readonly KeyFragment[];
  /**
   * The fields without arguments that queries, feeds, definitions and fragments of the
   * project select on a type: what a mutation result or subscription event also selects
   * on each object of that type with key fields (`mutationResults: 'shared'`). Absent
   * when results select only what their callers read.
   */
  sharedFields?(type: string): readonly string[];
  /**
   * Every field queries and fragments of the project read on a type: by name, and those with
   * arguments as `name(args)` (`reactors(first: 0)`): what an optimistic value written whole
   * selects below it.
   */
  readsOn?(type: string): readonly string[];
  /** The arguments of a `name(args)` entry of `readsOn`. */
  argumentsRead?(type: string, entry: string): readonly Argument[] | undefined;
  /** The operations and fragments of a module of the project, for the keys of its JSX sites (see `KeyPlan`). */
  rootsOf?(file: string): readonly RootIR[];
  /**
   * Why the function owning a fragment cannot take the hidden prop `$tactiql` that names its
   * response keys (a rest parameter, a props object passed on whole); undefined when it can.
   * Without this, no site gets keys of its own.
   */
  keyParameter?(fragment: FragmentIR, keys: ReadonlySet<string>): KeyRefusal | undefined;
  /** The source text of a range of a module, for help that shows code. */
  textOf?(file: string, start: number, end: number): string;
  /** The function a fragment is the data of (`Chip` for `Keys_Chip_user`), for messages. */
  functionOf?(fragment: FragmentIR): string | undefined;
}

/**
 * Response keys of their own for JSX sites that would otherwise put different arguments
 * under one key of one object: `<Chip user={viewer} size={24} />` next to
 * `<Card user={viewer} size={96} />`, both reading `user.avatar({ size })`, whose key
 * (`avatar_8958ccf1`) is a hash of the field and its arguments as the reader writes them.
 * The first site keeps that key; a later one that would put another value there gets
 * the field under an alias of the same form (`avatar_5f0e11aa: avatar(size: 96)`), and
 * compiled code passes it the renames as a constant in a hidden prop
 * (`$tactiql={{ avatar_8958ccf1: 'avatar_5f0e11aa' }}`), which the child reads its keys
 * through and passes on wherever it passes the argument on. The data stays the
 * response's object.
 *
 * Decided per module, from what each root (operation or fragment) passes in its own
 * terms, so the constant is the same in every operation the root is part of. The alias
 * is a hash of the key and the arguments in the root's terms (and of a fragment root's
 * name when they hold its variables): equal values share it, also across the operations
 * of one element (a feed's page one and its later pages). A site is keyed only when
 * compiled code can pass the prop and the child can take it (`refused` says why not);
 * otherwise the collision stays an error.
 */
/**
 * Why a site cannot read under keys of its own, by cause: each cause has its recipes in the
 * registry's TACTIQL2005 (see `KEY_RECIPES`). `call`: rendered by a call, not by name in JSX;
 * `whole`: the component hands its props on as a whole, or does not take them as one
 * destructured or read object (a rest parameter); `helper`: the read is in a function the value
 * is passed to; `feed`: the field is a feed's page; `insert`: the field is named in
 * `insert.into`; `shared`: the read is of data not only the component's; `readers`: two
 * components read one query's data; `element`: one element passes data whose fields
 * would need two keys.
 */
export type KeyRefusalCause = 'call' | 'whole' | 'helper' | 'feed' | 'insert' | 'shared' | 'readers' | 'element';

/** The TACTIQL2005 recipe for each cause a site cannot have keys of its own, which its help shows. */
export const KEY_RECIPES: Readonly<Record<KeyRefusalCause, RecipeId<'TACTIQL2005'>>> = {
  call: 'render-by-name', whole: 'destructure-props', helper: 'read-in-component', feed: 'one-page-size',
  insert: 'one-list-arguments', shared: 'read-on-each-prop', readers: 'one-reader', element: 'element-each',
};

/** The help of a cause's recipe (see `KEY_RECIPES`). */
function keyRecipeHelp(cause: KeyRefusalCause): string {
  return formatRecipe(infoOf(codes.argumentConflict)!.recipes.find((recipe) => recipe.id === KEY_RECIPES[cause])!);
}

export interface KeyRefusal {
  cause: KeyRefusalCause;
  why: string;
}

export interface KeyPlan {
  /** Spreads linked under keys of their own: each key their fields have, and the alias it becomes. */
  readonly keyed: ReadonlyMap<SpreadNode, ReadonlyMap<string, string>>;
  /** The constant each JSX element passes as `$tactiql`, by its offset (see `SpreadNode.elements`). */
  readonly elements: ReadonlyMap<number, ReadonlyMap<string, string>>;
  /** Spreads that would need keys of their own and cannot have them: why. */
  readonly refused: ReadonlyMap<SpreadNode, KeyRefusal>;
  /** For each keyed spread, the site whose value it would have collided with, for notes. */
  readonly against: ReadonlyMap<SpreadNode, { start: number; field: string }>;
}

/**
 * A route of a nested feed whose entity has no key lookup (see `OperationIR.derived`):
 * where an operation selects the feed's page one, and the pages operation that walks the
 * same path to read later pages. `bind` maps the variables of `pages` that the path
 * reads to the operation's own, whose values the request was sent with.
 */
export interface DerivedRoute {
  feed: OperationIR;
  /** Response keys from the operation's root to the entity. */
  path: string[];
  pages: OperationIR;
  bind: Record<string, string>;
}

export interface LinkProblem {
  code: Code;
  message: string;
  /** Where the problem is; the operation itself when absent. */
  at?: { file: string; start: number; end: number } | undefined;
  /** Other places that explain it, such as the first of two conflicting spreads. */
  related?: { file: string; start: number; end: number; message: string }[] | undefined;
  /** How to fix it here, in the terms of the code involved; the registry's recipes otherwise. */
  help?: string | undefined;
  /** A machine fix (see `Diagnostic.fix`). */
  fix?: Fix | undefined;
  /** The registry's recipe for this cause (see `Diagnostic.recipe`). */
  recipe?: string | undefined;
  /** For an invalid document: the parts of it the error is about, to find the code they come from. */
  origins?: DocumentOrigin[] | undefined;
}

/**
 * A part of a generated document a validation error names: a field, by the definition
 * (operation or fragment) it is in and its response path there, or a variable.
 */
export type DocumentOrigin = { definition: string; path: string[] } | { definition: string; variable: string };

/** The fields and variables a validation error points at, by where they are in the document. */
const lackingBySchema = new WeakMap<GraphQLSchema, Map<string, string[]>>();

/** Per `Interface.field`, the object types the schema says implement the interface that lack the field. */
function lackingFields(schema: GraphQLSchema): Map<string, string[]> {
  let lacking = lackingBySchema.get(schema);
  if (lacking) return lacking;
  lacking = new Map();
  for (const type of Object.values(schema.getTypeMap())) {
    if (!isInterfaceType(type) || type.name.startsWith('__')) continue;
    for (const implementation of schema.getPossibleTypes(type)) {
      const own = implementation.getFields();
      for (const field of Object.keys(type.getFields())) {
        if (own[field]) continue;
        const key = `${type.name}.${field}`;
        lacking.set(key, [...lacking.get(key) ?? [], implementation.name].sort());
      }
    }
  }
  lackingBySchema.set(schema, lacking);
  return lacking;
}

export function originsOf(document: DocumentNode, error: GraphQLError): DocumentOrigin[] {
  const nodes = new Set<ASTNode>(error.nodes ?? []);
  if (!nodes.size) return [];
  const origins: DocumentOrigin[] = [];
  let definition = '';
  const at = (node: ASTNode, ancestors: readonly (ASTNode | readonly ASTNode[])[]) => {
    if (!nodes.has(node)) return;
    if (node.kind === 'VariableDefinition' || node.kind === 'Variable') {
      origins.push({ definition, variable: node.kind === 'Variable' ? node.name.value : node.variable.name.value });
      return;
    }
    const fields = [...ancestors, node].flatMap((each) => ('kind' in each && each.kind === 'Field' ? [each.alias?.value ?? each.name.value] : []));
    origins.push({ definition, path: fields });
  };
  visit(document, {
    OperationDefinition: (node) => void (definition = node.name?.value ?? ''),
    FragmentDefinition: (node) => void (definition = node.name.value),
    enter: (node, _key, _parent, _path, ancestors) => at(node, ancestors),
  });
  return origins;
}

export interface LinkResult {
  /** Project field reads used to fill the result of a mutation or subscription. */
  sharedReads?: ReadonlyMap<string, readonly string[]> | undefined;
  /** Plain GraphQL with fragment arguments compiled away: what the client sends. */
  document: string;
  /** The document with fragment arguments in RFC syntax, when configured. */
  native: string | undefined;
  /** Operation variables either document uses, in definition order. */
  variables: VariableDef[];
  /**
   * The variables of the config's operation directives, declared after `variables`: their values
   * come from the client, not from the code that starts the operation.
   */
  directiveVariables?: readonly DirectiveVariable[] | undefined;
  /** Fragments the documents are built from (before specialization), by name. */
  fragments: FragmentIR[];
  /**
   * Modules a spread's fragment was to come from that reported an error and did not make it: the
   * spread is left out (that error is the cause), and the operation depends on them as on the others.
   */
  failedModules: string[];
  /** Fragments whose reads were left out (see `LinkHost.leftOut`), by name and module. */
  leftOut: FragmentIR[];
  /** Names of the fragments whose selections are merged where they are spread, never printed. */
  merged: string[];
  /**
   * Where each merged fragment's fields landed: the operation, or the fragments as
   * printed (specializations by their printed name), whose selection holds them.
   */
  mergedInto: Map<string, string[]>;
  /**
   * The values each fragment's value arguments take in this operation (by fragment and
   * argument name), for fragments that every spread passes the same values to.
   */
  bindings: Map<string, ReadonlyMap<string, ArgValue | undefined>>;
  /**
   * Each specialization of a fragment with arguments, by printed name: the fragment it
   * was made from and the values its arguments take there. When spreads pass different
   * values, `bindings` has none for the fragment, and these tell them apart.
   */
  specialized: Map<string, { fragment: string; env: ReadonlyMap<string, ArgValue | undefined>; keys?: Readonly<Record<string, string>>; site?: string }>;
  /**
   * Every object type the response can contain, sorted. Caches use them to know which
   * results a mutation may change, even when a list came back empty.
   */
  typenames: string[];
  /**
   * For a mutation or subscription: the objects with key fields its result can hold, by
   * typename, with their key fields and the fields without arguments it selects on them
   * (lists of objects left out). The runtime writes them on the same objects on screen.
   */
  entities: Record<string, { keys: readonly string[]; fields: readonly string[] }> | undefined;
  /** The document with comments on what was selected for the cache or for other queries; when anything was. */
  annotated: string | undefined;
  /**
   * A subscription: what queries read of the objects its event holds that the event cannot
   * bring (`User.avatar`, a field with arguments; a list of objects with key fields; what they
   * read on the members of an interface the event does not narrow to), sorted.
   */
  unbrought?: string[] | undefined;
  /** The routes of nested feeds without a key lookup that the operation selects page one of. */
  routes: DerivedRoute[];
  problems: LinkProblem[];
}

/** Whether a field in the set, or below it, carries a note for `tactiql print`. */
const hasNote = (set: SelectionSet): boolean =>
  [...set.fields.values()].some((field) => field.note !== undefined || (!!field.set && hasNote(field.set))) ||
  [...set.inline.values()].some(hasNote);

/** Values of a fragment's arguments; `undefined` is an argument that is not passed. */
type Env = ReadonlyMap<string, ArgValue | undefined>;

/** In the stack of fragments being linked: a step into a field (see `resolve`). */
const FIELD_STEP = '\u0000field';
const TRUE: ArgValue = { kind: 'constant', text: 'true' };
const constant = (text: string): ArgValue => ({ kind: 'constant', text });
const variable = (name: string): ArgValue => ({ kind: 'variable', name });
const hash = (text: string): string => createHash('sha256').update(text).digest('hex');

/** String values: urql leaves them as they are, and changes the text between them. */
const GRAPHQL_STRING = /("{3}[\s\S]*"{3}|"(?:\\.|[^"])*")/g;
/** A comment to the end of its line, and the line breaks after it; or the end of a stretch between strings. */
const LINE_END = /(?:#[^\n\r]+)?(?:[\r\n]+|$)/g;

/**
 * The text urql sends for a document: it prints the document again (as the compiler does, see
 * `printSelections`), then drops comments and blank lines, ends each stretch of text before a string value with
 * a line break (`todo(id: \n"1")`) and trims the end. Emitting that text, rather than letting
 * urql change it, keeps it equal to the manifest's text whichever cache exchange formats it.
 * This is `sanitizeDocument` of @urql/core; a test sends every operation of the fixture app and
 * of examples/todos through urql's own fetchExchange to pin it (`persisted-wire.test.ts`).
 */
export const asSent = (text: string): string =>
  text.split(GRAPHQL_STRING).map((part, index) => (index % 2 === 0 ? part.replace(LINE_END, '\n') : part)).join('').trim();
const graphqlName = (text: string): string => {
  const name = text.replace(/[^A-Za-z0-9_]/g, '_');
  return /^[0-9]/.test(name) ? `_${name}` : name;
};
const printed = (value: ArgValue | undefined): string => (value ? printValue(value) : '');
/** The prop a fragment argument is passed as, for messages. */
const propOf = (arg: FragmentArgument): string => (arg.computed ? computedText(arg.computed) : arg.slot.path.at(-1) ?? arg.name);

const byKey = <T>(map: ReadonlyMap<string, T>): T[] =>
  [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, value]) => value);

/** Spreads in source order, so "first" and "second" in messages mean what they say. */
const bySite = (set: SelectionSet): SpreadNode[] =>
  byKey(set.spreads).sort((a, b) => a.start - b.start);

/** Map key a linked spread prints under; sorting by it sorts by the printed line. */
const spreadKey = (spread: SpreadNode): string =>
  spread.name + (spread.include === undefined ? '' : ` @include(if: $${spread.include})`) + (spread.defer === undefined ? '' : ` @defer ${spread.defer}`);

/** A field that ends up in a response object, and the spread of the set it came through. */
interface ReachedField {
  readonly field: FieldNode;
  /** The type the field is selected on. */
  readonly parent: string;
  readonly via: SpreadNode | undefined;
}

/** What a selection set puts into its response object, through fragments too. */
interface Flat {
  readonly fields: Map<string, ReachedField[]>;
  /** Every fragment spread applying to the object, with the spread of the set it came through. */
  readonly spreads: { node: SpreadNode; via: SpreadNode | undefined }[];
}

/** Everything that ends up in one response object. */
type ResponseObject = Flat;

function flatten(set: SelectionSet, fragments: ReadonlyMap<string, FragmentIR>, memo: Map<SelectionSet, Flat>): Flat {
  const known = memo.get(set);
  if (known) return known;
  const flat: Flat = { fields: new Map(), spreads: [] };
  memo.set(set, flat);
  // What one spread brings in is listed once, however many ways it gets there inside
  // the fragment: fragments spread on every level would otherwise multiply.
  const seen = new Map<SpreadNode | undefined, Set<FieldNode | SpreadNode>>();
  const first = (via: SpreadNode | undefined, item: FieldNode | SpreadNode) => {
    let items = seen.get(via);
    if (!items) seen.set(via, (items = new Set()));
    return items.has(item) ? false : (items.add(item), true);
  };
  const add = (key: string, reached: ReachedField) => {
    if (!first(reached.via, reached.field)) return;
    const list = flat.fields.get(key);
    if (list) list.push(reached);
    else flat.fields.set(key, [reached]);
  };
  const addSpread = (node: SpreadNode, via: SpreadNode | undefined) => {
    if (first(via, node)) flat.spreads.push({ node, via });
  };
  for (const [key, field] of set.fields) add(key, { field, parent: set.type, via: undefined });
  for (const inline of set.inline.values()) {
    const inner = flatten(inline, fragments, memo);
    for (const [key, list] of inner.fields) for (const reached of list) add(key, reached);
    for (const spread of inner.spreads) addSpread(spread.node, spread.via);
  }
  for (const node of set.spreads.values()) {
    addSpread(node, undefined);
    const fragment = fragments.get(node.name);
    if (!fragment) continue;
    const inner = flatten(fragment.set, fragments, memo);
    for (const [key, list] of inner.fields) for (const reached of list) add(key, { ...reached, via: node });
    for (const spread of inner.spreads) addSpread(spread.node, node);
  }
  return flat;
}

/**
 * Visits the response objects selection sets build together, from the outside in:
 * fields with one response key merge into one object, whichever fragment they come
 * from. `via` is the spread of the outermost sets everything came through.
 */
function visitObjects(
  groups: readonly { set: SelectionSet; via: SpreadNode | undefined }[],
  fragments: ReadonlyMap<string, FragmentIR>,
  memo: Map<SelectionSet, Flat>,
  visit: (object: ResponseObject) => void,
): void {
  const object: ResponseObject = { fields: new Map(), spreads: [] };
  for (const { set, via } of groups) {
    const flat = flatten(set, fragments, memo);
    for (const [key, list] of flat.fields) {
      const merged = object.fields.get(key) ?? [];
      for (const reached of list) merged.push({ ...reached, via: via ?? reached.via });
      object.fields.set(key, merged);
    }
    for (const spread of flat.spreads) object.spreads.push({ node: spread.node, via: via ?? spread.via });
  }
  visit(object);
  for (const list of object.fields.values()) {
    const children = list.flatMap(({ field, via }) => (field.set ? [{ set: field.set, via }] : []));
    if (children.length) visitObjects(children, fragments, memo, visit);
  }
}

/** A fragment specialized for one set of argument values, and the spreads that use it. */
interface Specialization {
  readonly child: FragmentIR;
  /** Every argument value, in a form no two different sets of values share. */
  readonly signature: string;
  /** The argument values themselves. */
  readonly env: ReadonlyMap<string, ArgValue | undefined>;
  readonly fragment: FragmentIR;
  readonly uses: { set: SelectionSet; node: SpreadNode }[];
  /** The keys of its own it is linked with, for a site that has them (see `KeyPlan`). */
  readonly keys?: Keys | undefined;
}

/** What a specialization under a site with keys of its own aliases (see `KeyPlan`). */
interface Keys {
  readonly renames: ReadonlyMap<string, string>;
  /** Why, for `tactiql print`. */
  readonly note: string;
  /** Where the site is (`Page.tsx:12:7`), for the development check. */
  readonly site: string;
  /** Tells specializations apart. */
  readonly id: string;
}

const isRecord = (value: JsLiteral | undefined): value is { readonly [key: string]: JsLiteral } =>
  !!value && typeof value === 'object' && !Array.isArray(value);

/** `expr?.segment`, as JavaScript source; `atomic` when `expr` needs no parentheses. */
const member = (expr: string, atomic: boolean, segment: string): string =>
  (atomic ? expr : `(${expr})`) + (/^[A-Za-z_$][\w$]*$/.test(segment) ? `?.${segment}` : `?.[${JSON.stringify(segment)}]`);

/**
 * What a child's argument gets when a caller passes `value` for the level `level` of
 * its slot's path (`undefined`: nothing): JavaScript reads the rest of the path from
 * it, taking each level's default where a value is `undefined`. Undefined when the
 * last level is not passed either, which leaves the argument to its own default.
 */
function fromLevel(spread: SpreadNode, arg: FragmentArgument, level: number, value: JsLiteral | undefined): PassedValue | undefined {
  const { path } = arg.slot;
  for (let at = level; at <= path.length; at++) {
    if (at > level) value = isRecord(value) ? value[path[at - 1]!] : undefined;
    if (value !== undefined) continue;
    if (at === path.length) return undefined;
    const fallback = arg.defaults[at]!;
    if (fallback.kind === 'dynamic') {
      return { kind: 'unknown', reason: 'default', text: fallback.text, start: spread.start, end: spread.end };
    }
    if (fallback.kind === 'literal') value = fallback.value;
  }
  return { kind: 'literal', value: value! };
}

/**
 * Follows the rest of a child's slot path from what a caller passes for level `level`
 * of it, in the caller's terms. Defaults of the levels in between are applied as
 * JavaScript applies them; the last level's is left to the argument.
 */
function follow(spread: SpreadNode, arg: FragmentArgument, level: number, value: PassedValue): PassedValue | undefined {
  const { path } = arg.slot;
  const rest = path.slice(level);
  switch (value.kind) {
    case 'literal':
      return fromLevel(spread, arg, level, value.value);
    case 'hoist': {
      let expr = value.expr;
      let atomic = /^[\w$.?]+$/.test(expr);
      for (let at = level; at < path.length; at++) {
        const fallback = arg.defaults[at]!;
        if (fallback.kind === 'dynamic') {
          return { kind: 'unknown', reason: 'default', text: fallback.text, start: spread.start, end: spread.end };
        }
        if (fallback.kind === 'literal') {
          const operand = atomic ? expr : `(${expr})`;
          expr = `(${operand} === undefined ? ${JSON.stringify(fallback.value)} : ${operand})`;
          atomic = true;
        }
        expr = member(expr, atomic, path[at]!);
        atomic = true;
      }
      return { ...value, expr, hint: rest.at(-1) ?? value.hint };
    }
    case 'slot': {
      // The caller's own slot, one level per segment deeper. The caller's defaults
      // apply first; where it has none at the level it passes, the child's does, and
      // below that level only the child's can.
      const slot: ArgSlot = { index: value.slot.index, path: [...value.slot.path, ...rest] };
      const own = value.defaults;
      const defaults: SlotDefault[] = own.slice(0, -1);
      defaults.push(own.at(-1)!.kind === 'none' ? arg.defaults[level]! : own.at(-1)!);
      defaults.push(...arg.defaults.slice(level + 1));
      const label = rest.length ? graphqlName(slot.path.join('_')) : value.label;
      return { ...value, slot, label, defaults };
    }
    case 'computed':
      // A primitive: nothing below it.
      return rest.length ? { kind: 'unknown', reason: 'local', text: computedText(value.computed), start: spread.start, end: spread.end } : value;
    case 'ambient': {
      // Read further into what it holds, as JavaScript does: each level's literal default where it is `undefined`.
      let { template, text } = value.value;
      for (let at = level; at < path.length; at++) {
        const fallback = arg.defaults[at]!;
        if (fallback.kind === 'dynamic') {
          return { kind: 'unknown', reason: 'default', text: fallback.text, start: spread.start, end: spread.end };
        }
        if (fallback.kind === 'literal') template = ['((', ...template, ') === undefined ? ', JSON.stringify(fallback.value), ' : (', ...template, '))'];
        const segment = path[at]!;
        template = ['(', ...template, ')', /^[A-Za-z_$][\w$]*$/.test(segment) ? `?.${segment}` : `?.[${JSON.stringify(segment)}]`];
        text = member(text, /^[\w$.?]+$/.test(text), segment);
      }
      return level === path.length ? value : { kind: 'ambient', value: { ...value.value, template, text, expr: text, hint: rest.at(-1) ?? value.value.hint } };
    }
    case 'object': {
      // The object as a whole is no argument's value: only its members are followed.
      if (!rest.length) return { kind: 'unknown', reason: 'local', text: value.text, start: value.start, end: value.end };
      const member = value.members.find(([name]) => name === path[level]);
      return member ? follow(spread, arg, level + 1, member[1]) : fromLevel(spread, arg, level + 1, undefined);
    }
    case 'unknown':
      return value;
  }
}

/** Most arguments a fragment passes through to the fragments it spreads. */
const MAX_PASSED_THROUGH = 32;

/** Identifies an argument by what it stands for: one per slot, use, type and defaults. */
const argumentKey = (arg: Pick<FragmentArgument, 'use' | 'type' | 'slot' | 'defaults' | 'computed'>): string =>
  JSON.stringify([arg.use, arg.type, slotKey(arg.slot), defaultsKey(arg.defaults), ...(arg.computed ? [computedKey(arg.computed)] : [])]);

/** Whether `arg` is the argument a caller's slot passed on as `passed` becomes. */
function sameArgument(arg: FragmentArgument, use: FragmentArgument['use'], type: string, passed: { slot: ArgSlot; defaults: readonly SlotDefault[] }): boolean {
  return !arg.computed && arg.use === use && arg.type === type && slotKey(arg.slot) === slotKey(passed.slot) &&
    defaultsKey(arg.defaults) === defaultsKey(passed.defaults);
}

/**
 * What a spread passes for a child's argument, in the spreading root's terms;
 * `undefined` when the slot itself is not passed and the argument's default applies.
 */
function lookup(spread: SpreadNode, arg: FragmentArgument): PassedValue | undefined {
  const { passed } = spread;
  const { slot } = arg;
  const unknown = (reason: 'whole' | 'opaque'): PassedValue =>
    ({ kind: 'unknown', reason, text: '', start: spread.start, end: spread.end });
  if (passed.restFrom !== undefined && slot.index >= passed.restFrom) return unknown('opaque');
  const [first] = slot.path;
  if (first !== undefined && passed.literal.has(slot.index)) {
    const property = passed.values.get(passedValueKey(slot.index, first));
    if (property) return follow(spread, arg, 1, property);
    // Not passed by name: only a spread attribute could hold it.
    return passed.open.has(slot.index) ? unknown('whole') : fromLevel(spread, arg, 1, undefined);
  }
  const whole = passed.values.get(passedValueKey(slot.index));
  // JSX props as a whole are an object the compiler never sees as one value.
  if (!whole && first === undefined && passed.literal.has(slot.index)) return unknown('opaque');
  return whole ? follow(spread, arg, 0, whole) : fromLevel(spread, arg, 0, undefined);
}

/** One leaf of a computed argument, as the plain argument of its slot. */
const leafArgument = (arg: FragmentArgument, leaf: ComputedArgument['leaves'][number]): FragmentArgument =>
  ({ name: arg.name, slot: leaf.slot, use: 'value', type: arg.type, default: undefined, defaults: leaf.defaults });

/**
 * A computed argument in the terms of a spread's root, when what the spread passes for
 * its leaves is literals and the root's own slots: the same computation over those
 * slots, which the root takes as an argument of its own; with one slot passed as it is,
 * that slot (`passed`). Undefined when a leaf is passed anything else, or no slot at all.
 */
function composed(spread: SpreadNode, arg: FragmentArgument):
  | { computed: ComputedArgument; passed?: undefined }
  | { passed: { slot: ArgSlot; label: string; defaults: readonly SlotDefault[] }; computed?: undefined }
  | undefined {
  const computed = arg.computed!;
  const leaves: { slot: ArgSlot; defaults: readonly SlotDefault[]; label: string }[] = [];
  const add = (leaf: { slot: ArgSlot; defaults: readonly SlotDefault[]; label: string }) => {
    const index = leaves.findIndex((other) => slotKey(other.slot) === slotKey(leaf.slot) && defaultsKey(other.defaults) === defaultsKey(leaf.defaults));
    return index < 0 ? leaves.push({ slot: leaf.slot, defaults: leaf.defaults, label: leaf.label }) - 1 : index;
  };
  const texts: (string | number)[][] = [];
  for (const leaf of computed.leaves) {
    const passed = lookup(spread, leafArgument(arg, leaf));
    const text = leafText(passed, leaf);
    if (text !== undefined) {
      texts.push([text]);
      continue;
    }
    if (passed?.kind === 'computed') {
      // The caller's computation over its own slots, with the leaf's default where it is undefined.
      const parts = passed.computed.template.map((part) => (typeof part === 'number' ? add(passed.computed.leaves[part]!) : part));
      const fallback = leaf.defaults.at(-1)!;
      const atomic = parts.length === 1 && typeof parts[0] === 'number';
      texts.push(fallback.kind === 'literal'
        ? ['((', ...parts, `) === undefined ? ${atomicText(JSON.stringify(fallback.value))} : (`, ...parts, '))']
        : atomic ? parts : ['(', ...parts, ')']);
      continue;
    }
    if (passed?.kind !== 'slot' || passed.defaults.at(-1)!.kind === 'dynamic') return undefined;
    texts.push([add(passed)]);
  }
  if (!leaves.length) return undefined;
  const template: (string | number)[] = [];
  for (const part of computed.template.flatMap((part) => (typeof part === 'number' ? texts[part]! : [part]))) {
    if (typeof part === 'string' && typeof template.at(-1) === 'string') template[template.length - 1] += part;
    else template.push(part);
  }
  // `n` passed on as `size` itself: an argument like any prop passed through.
  if (template.length === 1 && template[0] === 0) return { passed: leaves[0]! };
  return { computed: { template, leaves } };
}

/** A plain value argument as a computation of its one slot, for a caller that computes what it passes. */
const asComputed = (arg: FragmentArgument): FragmentArgument =>
  ({ ...arg, computed: { template: [0], leaves: [{ slot: arg.slot, defaults: arg.defaults, label: propOf(arg) }] } });

/**
 * A value every query can compute passed for a child's prop, with the prop's literal
 * default where the value is `undefined`, as when the child destructures it.
 */
function ambientDefaulted(value: Extract<PassedValue, { kind: 'ambient' }>['value'], leaf: SlotDefault): Extract<PassedValue, { kind: 'ambient' }>['value'] {
  if (leaf.kind !== 'literal') return value;
  const instead = atomicText(JSON.stringify(leaf.value));
  const text = atomicText(value.text);
  const defaulted = `(${text} === undefined ? ${instead} : ${text})`;
  return { ...value, template: ['((', ...value.template, `) === undefined ? ${instead} : (`, ...value.template, '))'], text: defaulted, expr: defaulted };
}

/** A leaf's value as JavaScript text, when it is a literal or left to a literal default. */
function leafText(passed: PassedValue | undefined, leaf: ComputedArgument['leaves'][number]): string | undefined {
  if (passed?.kind === 'literal') return atomicText(JSON.stringify(passed.value));
  if (passed !== undefined) return undefined;
  const fallback = leaf.defaults.at(-1)!;
  return fallback.kind === 'literal' ? atomicText(JSON.stringify(fallback.value)) : fallback.kind === 'none' ? 'undefined' : undefined;
}

/**
 * The value of a computation of literals. Its text is the compiler's own: literals and
 * operators that run no code of the program (see `ComputedArgument`).
 */
function evaluate(text: string): unknown {
  return new Function(`"use strict"; return (${text});`)() as unknown;
}

function substitute(value: ArgValue, env: Env | undefined): ArgValue | undefined {
  if (!env) return value;
  switch (value.kind) {
    case 'constant':
      return value;
    case 'variable':
      return env.has(value.name) ? env.get(value.name) : value;
    case 'list':
      return { kind: 'list', items: value.items.map((item) => substitute(item, env) ?? constant('null')) };
    case 'object':
      return { kind: 'object', fields: substituteArguments(value.fields, env) };
  }
}

/** Arguments whose fragment argument is not passed are left out, as GraphQL does. */
function substituteArguments(args: readonly Argument[], env: Env | undefined): Argument[] {
  const out: Argument[] = [];
  for (const arg of args) {
    const value = substitute(arg.value, env);
    if (value) out.push({ name: arg.name, value });
  }
  return out;
}

/** An `@include` guard after substitution: a variable, none (`true`), or dropped (`false`). */
function resolveInclude(name: string | undefined, env: Env | undefined): string | undefined | false {
  if (name === undefined || !env || !env.has(name)) return name;
  const value = env.get(name);
  if (!value) return name;
  if (value.kind === 'variable') return value.name;
  if (value.kind === 'constant' && value.text === 'false') return false;
  return undefined;
}

function collectVariables(value: ArgValue, used: Set<string>): void {
  if (value.kind === 'variable') used.add(value.name);
  else if (value.kind === 'list') for (const item of value.items) collectVariables(item, used);
  else if (value.kind === 'object') for (const field of value.fields) collectVariables(field.value, used);
}

/**
 * The fields of a fragment whose arguments use some of `args`, as its source reads them:
 * `comments({ first: comments })`, the path below the fragment's parameter included.
 */
function readsWith(set: SelectionSet, args: readonly FragmentArgument[], path: readonly string[] = []): string[] {
  const byName = new Map(args.map((arg) => [arg.name, arg]));
  const shown = (value: ArgValue): string =>
    value.kind === 'variable' && byName.has(value.name) ? propOf(byName.get(value.name)!) : printValue(value);
  const found: string[] = [];
  for (const field of set.fields.values()) {
    const used = new Set<string>();
    for (const arg of field.args) collectVariables(arg.value, used);
    const name = [...path, field.name].join('.');
    if ([...used].some((variable) => byName.has(variable))) {
      found.push(`${name}({ ${field.args.map((arg) => `${arg.name}: ${shown(arg.value)}`).join(', ')} })`);
    }
    if (field.set) found.push(...readsWith(field.set, args, [...path, field.name]));
  }
  for (const inline of set.inline.values()) found.push(...readsWith(inline, args, path));
  return [...new Set(found)];
}

/** Variables a selection set uses, without crossing into fragments. */
function usedVariables(set: SelectionSet, used = new Set<string>()): Set<string> {
  walkSelectionSets(set, (inner) => {
    for (const field of inner.fields.values()) {
      for (const arg of field.args) collectVariables(arg.value, used);
      if (field.include !== undefined) used.add(field.include);
    }
    for (const spread of inner.spreads.values()) {
      for (const arg of spread.bindings ?? []) collectVariables(arg.value, used);
      if (spread.include !== undefined) used.add(spread.include);
    }
  });
  return used;
}

/**
 * Linking state that outlives a single operation: the complete argument list of each
 * fragment, including the arguments it only passes on to the fragments it spreads.
 */

/**
 * The ambient values a fragment's function reads: its own, and those it passes on as a
 * child's argument (see `PassedValue`), computed where the query starts all the same.
 */
function ambientRead(fragment: FragmentIR): readonly Pick<AmbientValue, 'text' | 'contextKeys' | 'places' | 'file' | 'start' | 'end'>[] {
  const out: Pick<AmbientValue, 'text' | 'contextKeys' | 'places' | 'file' | 'start' | 'end'>[] = [...(fragment.ambient ?? [])];
  walkSelectionSets(fragment.set, (set) => {
    for (const spread of set.spreads.values()) {
      const add = (passed: PassedValue): void => {
        if (passed.kind === 'object') for (const [, member] of passed.members) add(member);
        if (passed.kind === 'ambient' && !out.some((other) => other.start === passed.value.start && other.file === passed.value.file)) out.push(passed.value);
      };
      for (const passed of spread.passed.values.values()) add(passed);
    }
  });
  return out;
}

/** Whether a write changes what is read at a place below the same binding (see `checkWrites`). */
function writeReaches(write: AmbientWrite, place: AmbientPlace): boolean {
  if (write.binding !== place.binding) return false;
  const shared = Math.min(write.path.length, place.path.length);
  for (let index = 0; index < shared; index++) {
    const step = write.path[index]!;
    const other = place.path[index]!;
    if (step !== other && step !== '*' && other !== '*') return false;
  }
  // At or inside the value read; on the way there, only the next step's name.
  if (write.path.length >= place.path.length) return true;
  const next = place.path[write.path.length]!;
  return write.names === '*' || next === '*' || write.names.includes(next);
}

export class Linker {
  readonly host: LinkHost;
  private complete = new Map<FragmentIR, readonly FragmentArgument[]>();
  private computing = new Set<FragmentIR>();
  /** Fragments that would pass more than `MAX_PASSED_THROUGH` arguments on. */
  readonly overflowing = new Set<FragmentIR>();

  constructor(host: LinkHost) {
    this.host = host;
  }

  inputType(type: string): GraphQLInputType {
    return typeFromAST(this.host.schema, parseType(type)) as GraphQLInputType;
  }

  /**
   * A fragment's arguments: those its own reads use, then one for each slot it passes
   * through to a child's argument (`<Child first={comments} />` makes `comments` an
   * argument of the caller too, bound by whoever calls it).
   */
  argumentsOf(fragment: FragmentIR): readonly FragmentArgument[] {
    const known = this.complete.get(fragment);
    if (known) return known;
    if (this.computing.has(fragment)) return fragment.arguments; // a cycle, reported when linking
    this.computing.add(fragment);

    const own = fragment.arguments;
    const args = [...own];
    const keys = new Set(args.map(argumentKey));
    const names = new Set(args.map((arg) => arg.name));
    const valueSlots = new Set(args.flatMap((arg) => (arg.use === 'value' ? [slotKey(arg.slot)] : [])));
    const spreads: SpreadNode[] = [];
    walkSelectionSets(fragment.set, (set) => spreads.push(...bySite(set)));
    for (const spread of spreads) {
      const child = this.host.fragmentOf(spread);
      if (!child) continue;
      for (const original of this.argumentsOf(child)) {
        // A plain value the spread computes from this fragment's slots is computed like one.
        const plain = original.computed ? undefined : lookup(spread, original);
        const arg = original.use === 'value' && plain?.kind === 'computed' ? asComputed(original) : original;
        if (arg.computed) {
          // Computed from slots this fragment passes on: computed from its own slots.
          const passedOn = composed(spread, arg);
          if (!passedOn?.computed) {
            if (!passedOn) continue;
          } else {
            const key = argumentKey({ use: 'value', type: arg.type, slot: passedOn.computed.leaves[0]!.slot, defaults: passedOn.computed.leaves[0]!.defaults, computed: passedOn.computed });
            if (keys.has(key)) continue;
            keys.add(key);
            let name = arg.name;
            for (let suffix = 2; names.has(name); suffix++) name = `${arg.name}_${suffix}`;
            names.add(name);
            const [first] = passedOn.computed.leaves;
            args.push({ name, slot: first!.slot, use: 'value', type: arg.type, default: undefined, defaults: first!.defaults, computed: passedOn.computed });
            continue;
          }
        }
        const passed = arg.computed ? { kind: 'slot' as const, timely: true, ...composed(spread, arg)!.passed! } : plain;
        // Anything else is bound to a constant, or is an error at the spread site.
        if (passed?.kind !== 'slot') continue;
        const leaf = passed.defaults.at(-1)!;
        if (leaf.kind === 'dynamic') continue;
        if (arg.use !== 'value' && !passed.timely) continue;
        // One argument per slot, use, type and defaults: a slot this fragment reads
        // without a default and passes on to a child that has one is two arguments.
        const key = argumentKey({ use: arg.use, type: arg.type, slot: passed.slot, defaults: passed.defaults });
        if (keys.has(key)) continue;
        keys.add(key);

        let fallback: ArgValue | undefined;
        if (arg.use === 'value') {
          if (leaf.kind === 'literal') {
            fallback = literalToValue(leaf.value, this.inputType(arg.type));
            if (!fallback) continue;
          }
        } else {
          const value = leaf.kind === 'literal' && truthy(leaf.value);
          fallback = constant(String(arg.use === 'guard' ? value : !value));
        }
        const hasValue = valueSlots.has(slotKey(passed.slot));
        const base =
          arg.use === 'value' ? passed.label : arg.use === 'not' ? `not_${passed.label}` : hasValue ? `has_${passed.label}` : passed.label;
        let name = base;
        for (let suffix = 2; names.has(name); suffix++) name = `${base}_${suffix}`;
        names.add(name);
        if (arg.use === 'value') valueSlots.add(slotKey(passed.slot));
        args.push({ name, slot: passed.slot, use: arg.use, type: arg.type, default: fallback, defaults: passed.defaults });
      }
    }
    // Each prop path a component passes on is an argument, and paths multiply with
    // every level that passes parts of an object to several children. Past a limit
    // nothing is passed through: the guards bound here widen, values are errors.
    if (args.length - own.length > MAX_PASSED_THROUGH) {
      this.overflowing.add(fragment);
      args.length = own.length;
    }

    // Sorted, so the order the component happens to read its props in changes neither
    // the specialization hashes nor the printed argument lists, nor the persisted id.
    args.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    this.computing.delete(fragment);
    this.complete.set(fragment, args);
    return args;
  }

  /**
   * `skip`: labels of `<Later>` parts spread without `@defer`: the first part has every field they select
   * (see `emptyParts` in later.ts), so a part of their own would cost a payload for nothing.
   */
  link(operation: OperationIR, mode: FragmentArgumentsMode, skip?: ReadonlySet<string>): LinkResult {
    return new OperationLink(this, operation, mode, skip).run();
  }

  private plans = new Map<string, KeyPlan>();
  private planning = new Set<string>();
  private valueNamesOf = new Map<FragmentIR, ReadonlySet<string>>();

  /** The names of a fragment's value arguments: a field whose arguments use one has a key that depends on who spreads it. */
  valueNames(fragment: FragmentIR): ReadonlySet<string> {
    let names = this.valueNamesOf.get(fragment);
    if (!names) this.valueNamesOf.set(fragment, (names = new Set(this.argumentsOf(fragment).flatMap((arg) => (arg.use === 'value' ? [arg.name] : [])))));
    return names;
  }

  /** Whether a field's response key depends on the values of the fragment's arguments it is read in. */
  /** The keys of a fragment's fields whose arguments come from its own (see `dependsOnArguments`). */
  dependentKeys(fragment: FragmentIR): ReadonlySet<string> {
    const keys = new Set<string>();
    const walk = (set: SelectionSet) => {
      for (const field of set.fields.values()) {
        if (this.dependsOnArguments(field, fragment)) keys.add(field.key);
        if (field.set) walk(field.set);
      }
      for (const inline of set.inline.values()) walk(inline);
    };
    walk(fragment.set);
    return keys;
  }

  dependsOnArguments(field: FieldNode, fragment: FragmentIR): boolean {
    if (!field.args.length) return false;
    const names = this.valueNames(fragment);
    if (!names.size) return false;
    const used = new Set<string>();
    for (const arg of field.args) collectVariables(arg.value, used);
    return [...used].some((name) => names.has(name));
  }

  /**
   * Whether a spread inside a fragment passes one of the fragment's value arguments on
   * (`<Chip user={todo.author} size={size} />` in `Line({ todo, size })`): under a site with
   * keys of its own, the child's fields get them too, and compiled code passes them on there.
   */
  forwards(spread: SpreadNode, child: FragmentIR, root: RootIR): boolean {
    if (root.kind !== 'fragment' || child.consumer || spread.merge) return false;
    const names = this.valueNames(root);
    if (!names.size) return false;
    for (const value of this.termsOf(spread, child, root).values()) {
      if (!value) continue;
      const used = new Set<string>();
      collectVariables(value, used);
      if ([...used].some((name) => names.has(name))) return true;
    }
    return false;
  }

  /**
   * What a spread binds the child's value arguments to, in the terms of the root it is
   * written in, as the key plan compares them: the root's own arguments as variables of
   * their names, literals as GraphQL values; anything else as a variable whose name
   * says what it is (`$@hoist:count`), which no two different values share. No side
   * effects, unlike the bindings of an operation's link.
   */
  termsOf(spread: SpreadNode, child: FragmentIR, root: RootIR): Map<string, ArgValue | undefined> {
    const out = new Map<string, ArgValue | undefined>();
    const rootArgs = root.kind === 'fragment' ? this.argumentsOf(root) : [];
    const opaque = (name: string) => variable(`@?${root.name}:${spread.start}:${name}`);
    for (const arg of this.argumentsOf(child)) {
      if (arg.use !== 'value') continue;
      const plain = arg.computed ? undefined : lookup(spread, arg);
      if (arg.computed || plain?.kind === 'computed') {
        const computed = arg.computed ? arg : asComputed(arg);
        const passedOn = composed(spread, computed);
        if (passedOn?.computed) {
          const own = rootArgs.find((other) => other.computed && other.type === arg.type && computedKey(other.computed) === computedKey(passedOn.computed));
          out.set(arg.name, own ? variable(own.name) : opaque(arg.name));
          continue;
        }
        if (passedOn?.passed) {
          const own = rootArgs.find((other) => sameArgument(other, 'value', arg.type, passedOn.passed));
          out.set(arg.name, own ? variable(own.name) : opaque(arg.name));
          continue;
        }
        const texts = computed.computed!.leaves.map((leaf) => {
          const passed = lookup(spread, leafArgument(computed, leaf));
          return leafText(passed, leaf) ?? (passed?.kind === 'hoist' ? `@hoist(${passed.expr})` : passed?.kind === 'ambient' ? `@ambient(${passed.value.text})` : undefined);
        });
        if (texts.some((text) => text === undefined)) {
          out.set(arg.name, opaque(arg.name));
          continue;
        }
        const text = computed.computed!.template.map((part) => (typeof part === 'number' ? texts[part]! : part)).join('');
        if (texts.some((each) => each!.startsWith('@'))) {
          out.set(arg.name, variable(`@(${text})`));
          continue;
        }
        let value: unknown;
        try {
          value = evaluate(text);
        } catch {
          value = undefined;
        }
        out.set(arg.name, (value === undefined ? undefined : literalToValue(value as JsLiteral, this.inputType(arg.type))) ?? opaque(arg.name));
        continue;
      }
      switch (plain?.kind) {
        case undefined:
          out.set(arg.name, arg.default);
          break;
        case 'literal':
          out.set(arg.name, literalToValue(plain.value, this.inputType(arg.type)) ?? opaque(arg.name));
          break;
        case 'hoist':
          out.set(arg.name, variable(`@hoist(${plain.expr})${plain.when ? ` if ${plain.when}` : ''}`));
          break;
        case 'slot': {
          const own = rootArgs.find((other) => sameArgument(other, 'value', arg.type, plain));
          out.set(arg.name, own ? variable(own.name) : opaque(arg.name));
          break;
        }
        case 'ambient':
          out.set(arg.name, variable(`@ambient(${ambientKey({ ...plain.value, type: arg.type })})`));
          break;
        default:
          out.set(arg.name, opaque(arg.name));
      }
    }
    return out;
  }

  /** The function a fragment is the data of (`Chip`), for messages; the fragment's name without one. */
  nameOf(fragment: FragmentIR): string {
    return this.host.functionOf?.(fragment) ?? fragment.name;
  }

  /** The keys of a module's JSX sites (see `KeyPlan`); none without the host's help. */
  plan(file: string): KeyPlan {
    const known = this.plans.get(file);
    if (known) return known;
    const empty: KeyPlan = { keyed: new Map(), elements: new Map(), refused: new Map(), against: new Map() };
    if (!this.host.rootsOf || !this.host.keyParameter || this.planning.has(file)) return empty;
    this.planning.add(file);
    try {
      const plan = this.makePlan(file);
      this.plans.set(file, plan);
      return plan;
    } finally {
      this.planning.delete(file);
    }
  }

  private makePlan(file: string): KeyPlan {
    const roots = this.host.rootsOf!(file);
    const keyed = new Map<SpreadNode, ReadonlyMap<string, string>>();
    const refused = new Map<SpreadNode, KeyRefusal>();
    const against = new Map<SpreadNode, { start: number; field: string }>();
    /** Each spread's renames, and what keeps it from taking them (asked only when needed). */
    const sites = new Map<SpreadNode, { renames: Map<string, string>; refusal: () => KeyRefusal | undefined }>();
    for (const root of roots) this.planRoot(root, sites, keyed, refused, against);

    // One element passes one constant, which every spread it makes is linked with: all
    // keyed, with renames that agree, or none.
    const byElement = new Map<number, SpreadNode[]>();
    for (const root of roots) {
      walkSelectionSets(root.set, (set) => {
        for (const spread of set.spreads.values()) {
          for (const element of spread.elements ?? []) {
            const list = byElement.get(element) ?? [];
            if (!list.includes(spread)) list.push(spread);
            byElement.set(element, list);
          }
        }
      });
    }
    const union = (spreads: readonly SpreadNode[]): Map<string, string> | KeyRefusal => {
      const out = new Map<string, string>();
      for (const spread of spreads) {
        const site = sites.get(spread);
        if (!site) return { cause: 'element', why: 'the element hands data to a part of the component the compiler cannot give keys of its own' };
        const refusal = site.refusal();
        if (refusal) return refusal;
        for (const [key, alias] of site.renames) {
          if (out.has(key) && out.get(key) !== alias) return { cause: 'element', why: `the element reads ${key.replace(/_[0-9a-f]{8}$/, '')} on two objects with different arguments` };
          out.set(key, alias);
        }
      }
      return out;
    };
    for (let changed = true; changed; ) {
      changed = false;
      for (const spreads of byElement.values()) {
        if (!spreads.some((spread) => keyed.has(spread))) continue;
        const renames = union(spreads);
        for (const spread of spreads) {
          if (!(renames instanceof Map)) {
            if (keyed.delete(spread)) changed = true;
            if (!refused.has(spread)) refused.set(spread, renames);
          } else if (!keyed.has(spread)) {
            keyed.set(spread, sites.get(spread)!.renames);
            changed = true;
          }
        }
      }
    }
    const elements = new Map<number, ReadonlyMap<string, string>>();
    for (const [element, spreads] of byElement) {
      if (!spreads.every((spread) => keyed.has(spread))) continue;
      const renames = union(spreads);
      if (renames instanceof Map && renames.size) elements.set(element, renames);
    }
    // A keyed spread whose element passes nothing (it reads nothing under a key of its own) is linked as it is.
    for (const spread of [...keyed.keys()]) if (!keyed.get(spread)!.size) keyed.delete(spread);
    return { keyed, elements, refused, against };
  }

  /**
   * The sites of one root, in source order: the root's own reads hold their keys, and so
   * does the first site to put a value under a key; a later site that would put another
   * value there takes keys of its own when it can.
   */
  private planRoot(
    root: RootIR,
    sites: Map<SpreadNode, { renames: Map<string, string>; refusal: () => KeyRefusal | undefined }>,
    keyed: Map<SpreadNode, ReadonlyMap<string, string>>,
    refused: Map<SpreadNode, KeyRefusal>,
    against: Map<SpreadNode, { start: number; field: string }>,
  ): void {
    const held = new Map<string, { text: string; start: number; field: string }>();
    const spreads: { spread: SpreadNode; path: readonly string[] }[] = [];
    const at = (path: readonly string[], key: string) => [...path, key].join('.');
    const walk = (set: SelectionSet, path: readonly string[]) => {
      for (const field of set.fields.values()) {
        if (field.args.length && !held.has(at(path, field.key))) {
          held.set(at(path, field.key), { text: printArguments(field.args), start: root.start, field: `${field.name}${printArguments(field.args)}` });
        }
        if (field.set) walk(field.set, [...path, field.key]);
      }
      for (const inline of set.inline.values()) walk(inline, path);
      for (const spread of set.spreads.values()) spreads.push({ spread, path });
    };
    walk(root.set, []);
    spreads.sort((a, b) => a.spread.start - b.spread.start);
    for (const { spread, path } of spreads) {
      const child = this.host.fragmentOf(spread);
      if (!child || child.consumer || spread.merge) continue;
      const entries: { at: string; key: string; name: string; text: string }[] = [];
      const problems: (() => KeyRefusal | undefined)[] = [];
      this.entriesOf(child, this.termsOf(spread, child, root), path, entries, problems, [child.name]);
      if (!entries.length && !spread.elements?.length) continue;
      const renames = new Map<string, string>();
      for (const entry of entries) {
        // A fragment's values are its own variables, which mean another thing in another fragment;
        // an operation is never part of another, so a feed's page one and later pages agree.
        const scope = root.kind === 'fragment' && entry.text.includes('$') ? `|${root.name}` : '';
        const alias = `${entry.name}_${hash(`${entry.key}${scope}|${entry.text}`).slice(0, 8)}`;
        const known = renames.get(entry.key);
        if (known !== undefined && known !== alias) {
          problems.push(() => ({ cause: 'element', why: `it reads ${entry.name} with two different sets of arguments under one key` }));
          continue;
        }
        renames.set(entry.key, alias);
      }
      let refusal: KeyRefusal | undefined | null = null;
      const site = {
        renames,
        refusal: () => {
          if (refusal !== null) return refusal;
          refusal = undefined;
          if (!spread.elements?.length) refusal = { cause: 'call', why: `${this.nameOf(child)} is not rendered by name in JSX here, so the compiler cannot pass it keys of its own` };
          refusal ??= this.host.keyParameter!(child, this.dependentKeys(child));
          for (const problem of problems) refusal ??= problem();
          return refusal;
        },
      };
      sites.set(spread, site);
      const collision = entries.find((entry) => {
        const holder = held.get(entry.at);
        return holder !== undefined && holder.text !== entry.text;
      });
      if (!collision) {
        for (const entry of entries) if (!held.has(entry.at)) held.set(entry.at, { text: entry.text, start: spread.start, field: `${entry.name}${entry.text}` });
        continue;
      }
      const why = site.refusal();
      if (why) refused.set(spread, why);
      else {
        keyed.set(spread, renames);
        const holder = held.get(collision.at)!;
        against.set(spread, { start: holder.start, field: holder.field });
      }
    }
  }

  /**
   * The fields of a fragment spread with the values `env` (in the spreading root's terms)
   * whose keys depend on those values, at their response paths from the root: what a site
   * of its own would alias. Followed into the fragments it passes the values on to.
   */
  private entriesOf(
    fragment: FragmentIR,
    env: Env,
    path: readonly string[],
    out: { at: string; key: string; name: string; text: string }[],
    problems: (() => KeyRefusal | undefined)[],
    stack: readonly string[],
  ): void {
    const walk = (set: SelectionSet, at: readonly string[]) => {
      for (const field of set.fields.values()) {
        if (this.dependsOnArguments(field, fragment)) {
          out.push({ at: [...at, field.key].join('.'), key: field.key, name: field.name, text: printArguments(substituteArguments(field.args, env)) });
        }
        if (field.set) walk(field.set, [...at, field.key]);
      }
      for (const inline of set.inline.values()) walk(inline, at);
      for (const spread of set.spreads.values()) {
        const child = this.host.fragmentOf(spread);
        if (!child || stack.includes(child.name) || !this.forwards(spread, child, fragment)) continue;
        if (!spread.elements?.length) {
          problems.push(() => ({ cause: 'helper', why: `${this.nameOf(fragment)} passes the value on to ${this.nameOf(child)} in a call, not a JSX element, so the compiler cannot pass the keys on` }));
        } else {
          problems.push(() => this.host.keyParameter!(child, this.dependentKeys(child)));
        }
        const terms = new Map<string, ArgValue | undefined>();
        for (const [name, value] of this.termsOf(spread, child, fragment)) terms.set(name, value && substitute(value, env));
        this.entriesOf(child, terms, at, out, problems, [...stack, child.name]);
      }
    };
    walk(fragment.set, path);
  }
}

class OperationLink {
  private sharedReads?: Map<string, readonly string[]>;
  private readonly linker: Linker;
  private readonly host: LinkHost;
  private readonly operation: OperationIR;
  private readonly mode: FragmentArgumentsMode;
  private readonly variables: VariableDef[];
  private readonly problems = new Map<string, LinkProblem>();
  private readonly fragments = new Map<string, FragmentIR>();
  /** Modules whose fragment a spread names but whose analysis reported an error and did not make it (see `failedModules` in `LinkResult`). */
  private readonly failedModules = new Set<string>();
  /** See `leftOut` in `LinkResult`. */
  private readonly leftOut = new Set<FragmentIR>();
  private readonly inlineFragments = new Map<string, FragmentIR>();
  private readonly specializations = new Map<string, Specialization>();
  /** The fragment each specialization was made from, by the specialization's name. */
  private readonly specializedFrom = new Map<string, string>();
  /** The root whose selections each spread (of either document) was written in. */
  private readonly spreadRoots = new Map<SpreadNode, RootIR>();
  private readonly nativeFragments = new Map<string, FragmentIR>();
  /** Names in `nativeFragments` whose entry is a specialization of the inline document. */
  private readonly nativeInlined = new Set<string>();
  /** Each spread of the native document, with the spread it was made from and its fragment. */
  private readonly nativeOrigins = new Map<SpreadNode, { spread: SpreadNode; child: FragmentIR }>();
  private readonly bindings = new Map<SpreadNode, Map<string, ArgValue | undefined>>();
  /** Arguments a spread passes a value for that is not known as the query starts (reported as TACTIQL1012). */
  private readonly unknownBound = new Map<SpreadNode, Set<string>>();
  /** Those arguments, by the env of the specialization they are missing from. */
  private readonly unknownEnvs = new WeakMap<Env, ReadonlySet<string>>();
  /** Fields read without an argument whose value was not known: a conflict of theirs is that TACTIQL1012, not another code. */
  private readonly unknownFields = new WeakSet<FieldNode>();
  /** Each fragment's argument values; null when two spreads pass different ones. */
  private readonly envs = new Map<string, { signature: string; env: Env } | null>();
  /** Fragments merged into a set at some spread, and those printed at another. */
  private readonly mergedNames = new Set<string>();
  private readonly printedNames = new Set<string>();
  /** For each merged fragment, the roots (operation or fragment) whose set it was merged into. */
  private readonly mergedRoots = new Map<string, Set<string>>();
  /** Fields that only callers of a hook read, merged in from consumer fragments (see `isMerged`). */
  private readonly consumerFields = new WeakSet<FieldNode>();
  /** Fragments that select nothing (see `selectsNothing`). */
  private readonly empty = new Map<FragmentIR, boolean>();
  /** `sameLevelCycle`, by fragment name. */
  private readonly sameLevel = new Map<string, boolean>();
  /** Each fragment's ambient values, bound to the operation's variables (see `ambientEnv`). */
  private readonly ambientEnvs = new Map<FragmentIR, Map<string, ArgValue | undefined>>();
  /** Spreads of the inline document linked under keys of their own. */
  private readonly keyedNodes = new Set<SpreadNode>();
  /** Each spread of the inline document, with the spread of the analysis it was made from. */
  private readonly originals = new Map<SpreadNode, SpreadNode>();
  private readonly siteKeys = new Map<SpreadNode, Keys>();

  /** Labels of parts spread without `@defer` (see `Linker.link`). */
  private readonly skip: ReadonlySet<string> | undefined;

  constructor(linker: Linker, operation: OperationIR, mode: FragmentArgumentsMode, skip?: ReadonlySet<string>) {
    this.skip = skip;
    this.linker = linker;
    this.host = linker.host;
    this.operation = operation;
    this.mode = mode;
    this.variables = [...operation.variables];
  }

  run(): LinkResult {
    const operation = this.operation;
    this.checkProviders(operation.set, operation, [], []);
    this.checkWrites(operation.set, operation, [], []);
    const inlineSet = this.inline(operation.set, operation, undefined, []);
    this.nameSpecializations();
    this.checkMerged(inlineSet);
    this.dropSelected(inlineSet, this.inlineFragments);
    for (const fragment of this.inlineFragments.values()) this.dropSelected(fragment.set, this.inlineFragments);
    for (const set of [inlineSet, ...[...this.inlineFragments.values()].map((fragment) => fragment.set)]) this.keysBeforeParts(set, this.inlineFragments);
    let nativeSet: SelectionSet | undefined;
    if (this.mode === 'native') {
      nativeSet = this.native(operation.set, operation, []);
      this.widenNative(nativeSet);
      this.pruneNative(nativeSet);
      // Native fragments may read their own arguments, which are not the operation's.
      this.dropSelected(nativeSet, this.nativeFragments);
      for (const set of [nativeSet, ...[...this.nativeFragments.values()].map((fragment) => fragment.set)]) this.keysBeforeParts(set, this.nativeFragments);
    }

    // Folding constant guards can leave a variable unused, which GraphQL rejects.
    const inlineUsed = usedVariables(inlineSet);
    for (const fragment of this.inlineFragments.values()) usedVariables(fragment.set, inlineUsed);
    const nativeUsed = nativeSet && usedVariables(nativeSet);
    // Specializations in the native document use the operation's variables directly.
    for (const name of this.nativeInlined) usedVariables(this.nativeFragments.get(name)!.set, nativeUsed);
    // So do the ambient values of fragments (see `ambientEnv`).
    if (nativeUsed) {
      const ambient = new Set(this.variables.flatMap((v) => (v.ambient ? [v.name] : [])));
      for (const fragment of this.nativeFragments.values()) for (const name of usedVariables(fragment.set)) if (ambient.has(name)) nativeUsed.add(name);
    }
    const variables = this.variables.filter((v) => inlineUsed.has(v.name) || nativeUsed?.has(v.name));
    const routes = operation.operation === 'query' && !operation.derived && !operation.route ? this.derivedRoutes(inlineSet, variables) : [];

    // A mutation's result and a subscription's events are written over what is on screen:
    // they select the objects a payload leads to, and what other queries show of them.
    let noted = false;
    if (operation.operation !== 'query') {
      this.optimisticValues(inlineSet);
      if (nativeSet) this.optimisticValues(nativeSet);
      noted = this.forTheCache(inlineSet, this.inlineFragments);
      if (nativeSet) this.forTheCache(nativeSet, this.nativeFragments);
      // The lists an event carries for other queries are filled as the ones it selects itself.
      if (operation.operation === 'subscription') {
        this.optimisticValues(inlineSet);
        if (nativeSet) this.optimisticValues(nativeSet);
      }
    }
    // A first page that comes with its parent is noted where it is selected (`startPages(issue, ...)`).
    noted ||= hasNote(inlineSet) || [...this.inlineFragments.values()].some((fragment) => hasNote(fragment.set));

    // The config's operation directives: their variables are named so that none is one of the operation's own.
    const list = this.host.operationDirectives ?? [];
    const directiveVars = directiveVariables(list, operation.operation, this.variables.map((v) => v.name));
    const directives = list.some((directive) => directive.on.includes(operation.operation)) ? { list, variables: directiveVars } : undefined;
    const options = { keyFields: this.host.keyFields?.bind(this.host), keyFragments: this.host.keyFragments?.bind(this.host), directives };
    const print = (set: SelectionSet, used: Set<string>, fragments: Map<string, FragmentIR>, notes = false) =>
      [
        printOperation({ ...operation, set, variables: variables.filter((v) => used.has(v.name)) }, { ...options, notes }),
        ...byKey(fragments).map((fragment) => printFragment(fragment, { ...options, notes })),
      ].join('\n\n') + '\n';
    const document = print(inlineSet, inlineUsed, this.inlineFragments);
    const native = nativeSet && print(nativeSet, nativeUsed!, this.nativeFragments);

    if (!this.problems.size) {
      this.validate(document, false);
      if (native !== undefined) this.validate(native, true);
    }

    return {
      sharedReads: this.sharedReads,
      document,
      native,
      variables,
      ...(directiveVars.length ? { directiveVariables: directiveVars } : {}),
      fragments: byKey(this.fragments),
      failedModules: [...this.failedModules].sort(),
      leftOut: [...this.leftOut].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.file < b.file ? -1 : 1)),
      merged: [...this.mergedNames].filter((name) => !this.printedNames.has(name)).sort(),
      mergedInto: this.landings(),
      bindings: new Map([...this.envs].flatMap(([name, known]) => (known ? [[name, known.env] as const] : []))),
      specialized: new Map([...this.specializations.values()].flatMap(({ child, env, fragment, keys }) =>
        this.linker.argumentsOf(child).length
          ? [[fragment.name, { fragment: child.name, env, ...(keys ? { keys: Object.fromEntries([...keys.renames].sort(([a], [b]) => (a < b ? -1 : 1))), site: keys.site } : {}) }] as const]
          : [])),
      typenames: this.typenames(inlineSet),
      entities: operation.operation === 'query' ? undefined : this.entities(inlineSet),
      ...(this.unbrought.size ? { unbrought: [...this.unbrought].sort() } : {}),
      annotated: noted ? print(inlineSet, inlineUsed, this.inlineFragments, true) : undefined,
      routes,
      problems: [...this.problems.values()],
    };
  }

  /**
   * The routes of the nested feeds without a key lookup whose page one this query selects
   * (a field noted `first page of`, see `OperationIR.derived`): the path from the root to
   * the set that field is in, replayed by a pages operation of its own, with the same fields
   * and arguments (aliases as here) and what the feed's page function reads of the entity
   * at the end. A path is replayed when it can be: fields that are not lists, not under
   * `@include` or `@skip`, a type condition only on the entity itself, and arguments that
   * are literals or variables of this operation. Otherwise TACTIQL1165 names the hop.
   * Identical routes share one pages operation.
   */
  private derivedRoutes(root: SelectionSet, sent: readonly VariableDef[]): DerivedRoute[] {
    const operation = this.operation;
    const schema = this.host.schema;
    interface Hop { field: FieldNode; on: string; narrowed: string | undefined; guarded: boolean }
    const found: { feed: OperationIR; hops: Hop[]; guarded: boolean }[] = [];
    const walk = (set: SelectionSet, hops: Hop[], narrowed: string | undefined, guarded: boolean, stack: readonly string[]) => {
      for (const field of set.fields.values()) {
        const feed = field.firstPageOf;
        if (feed?.derived && !found.some((other) => other.feed === feed && other.hops.length === hops.length && other.hops.every((hop, index) => hop.field === hops[index]!.field))) {
          found.push({ feed, hops, guarded });
        }
        if (field.set) walk(field.set, [...hops, { field, on: set.type, narrowed, guarded: guarded || field.include !== undefined }], undefined, false, stack);
      }
      for (const [type, inner] of set.inline) walk(inner, hops, type, guarded, stack);
      for (const spread of set.spreads.values()) {
        const fragment = this.inlineFragments.get(spread.name);
        if (!fragment || stack.includes(fragment.name)) continue;
        walk(fragment.set, hops, fragment.on !== set.type ? fragment.on : narrowed, guarded || spread.include !== undefined, [...stack, fragment.name]);
      }
    };
    walk(root, [], undefined, false, []);
    if (!found.length) return [];

    const queryType = schema.getQueryType()!;
    const typeOf = (on: string, name: string) => {
      const type = schema.getType(on);
      return type && (isObjectType(type) || isInterfaceType(type)) ? type.getFields()[name]?.type : undefined;
    };
    const variableNames = new Set(sent.map((v) => v.name));
    const routes: DerivedRoute[] = [];
    const byDocument = new Map<string, OperationIR>();
    /** The fields of each pages operation's path, which say why they are there once it is named. */
    const stepsOf = new Map<OperationIR, FieldNode[]>();
    const base = operation.name.replace(/Query$/, '');
    for (const { feed, hops, guarded } of found) {
      const type = feed.derived!.entity.type;
      const last = hops.at(-1);
      const lastType = last ? getNamedType(typeOf(last.on, last.field.name)!).name : queryType.name;
      const printedPath = (hops.map((hop) => `${hop.field.name}${printArguments(hop.field.args)}`).join('.') || '(the query root)') +
        (lastType !== type ? ` on ${type}` : '');
      // Why the path cannot be replayed, at the first hop that says so.
      let why: string | undefined;
      for (const [index, hop] of hops.entries()) {
        const at = `${hops.slice(0, index + 1).map((each) => each.field.name).join('.')}`;
        const fieldType = typeOf(hop.on, hop.field.name);
        if (hop.guarded) why = `${at} is under @include or @skip, so the request may not have read it`;
        else if (hop.narrowed) why = `${at} is read under a type condition (... on ${hop.narrowed}) before the entity`;
        else if (fieldType && isListType(getNullableType(fieldType))) why = `${at} is a list, so the path does not say which item the entity is`;
        else {
          const bad = hop.field.args.find((arg) => !replayable(arg.value, variableNames));
          if (bad) why = `the argument ${bad.name} of ${at} is not a literal or a variable of ${operation.name}`;
        }
        if (why) break;
      }
      if (!why && guarded) why = `the ${type} at ${printedPath} is read under @include or @skip, so the request may not have read it`;
      if (why) {
        this.problem(codes.nestedNoRefetchPath,
          `Later pages of this list are read from ${type} again, and ${operation.name} reaches it by a path the compiler cannot replay: ${why}. ` +
          feed.derived!.advice,
          { file: feed.file, start: feed.start, end: feed.end },
          { related: [{ file: operation.file, start: operation.start, end: operation.end, message: `${operation.name} reaches the ${type} by ${printedPath}` }], recipe: 'config-refetch' });
        continue;
      }
      // The pages operation: the feed's own variables, and those of this operation the path reads.
      const variables: VariableDef[] = [...feed.variables];
      const taken = new Set(variables.map((v) => v.name));
      const bind: Record<string, string> = {};
      const renamed = new Map<string, string>();
      const rename = (name: string): string => {
        let own = renamed.get(name);
        if (own) return own;
        own = name;
        while (taken.has(own)) own = `${own}_`;
        taken.add(own);
        renamed.set(name, own);
        bind[own] = name;
        const def = sent.find((v) => v.name === name)!;
        variables.push({ name: own, type: def.type, expr: `$${name} of ${operation.name}`,...(def.default !== undefined ? { default: def.default } : {}) });
        return own;
      };
      const top = createSelectionSet(queryType.name);
      let set = top;
      const steps: FieldNode[] = [];
      for (const hop of hops) {
        const named = getNamedType(typeOf(hop.on, hop.field.name)!);
        const node: FieldNode = { key: hop.field.key, name: hop.field.name, args: hop.field.args.map((arg) => ({ name: arg.name, value: renameIn(arg.value, rename) })), set: createSelectionSet(named.name), cond: null };
        set.fields.set(node.key, node);
        steps.push(node);
        set = node.set!;
      }
      // The entity's own selection, under a type condition when the path's field returns an abstract type.
      const entity = cloneSet(feed.derived!.entity);
      if (set.type === entity.type) Object.assign(set, { fields: entity.fields, inline: entity.inline, spreads: entity.spreads });
      else set.inline.set(entity.type, entity);
      const pages: OperationIR = {
        ...feed,
        name: '',
        file: operation.file,
        set: top,
        variables,
        start: operation.start,
        end: operation.end,
        argsStart: operation.argsStart,
        derived: undefined,
        definition: undefined,
        feed: { path: hops.map((hop) => hop.field.key), keys: feed.feed?.keys ?? [], type, via: 'path', parent: operation.name },
        route: { feed, parent: operation.name, path: printedPath },
      };
      const key = `${feed.name} ${printOperation({ ...pages, name: 'X' })}`;
      const shared = byDocument.get(key);
      if (shared) {
        routes.push({ feed, path: hops.map((hop) => hop.field.key), pages: shared, bind: routes.find((route) => route.pages === shared)!.bind });
        continue;
      }
      byDocument.set(key, pages);
      stepsOf.set(pages, steps);
      routes.push({ feed, path: hops.map((hop) => hop.field.key), pages, bind });
    }
    // Named after this operation and the feed (\`module_Parent_Feed_feedPagesQuery\`); a feed with two routes here numbers them in order.
    const module = `${operation.name.split('_')[0]}_`;
    const counts = new Map<OperationIR, OperationIR[]>();
    for (const route of routes) {
      const list = counts.get(route.feed) ?? [];
      if (!list.includes(route.pages)) list.push(route.pages);
      counts.set(route.feed, list);
    }
    for (const [feed, list] of counts) {
      const own = feed.name.startsWith(module) ? feed.name.slice(module.length) : feed.name;
      list.forEach((pages, index) => {
        pages.name = `${base}_${list.length > 1 ? `${index + 1}_` : ''}${own}`;
        for (const step of stepsOf.get(pages) ?? []) step.note = `how ${pages.name} finds its entity`;
      });
    }
    return routes;
  }

  /**
   * What a mutation result or subscription event selects for the cache, whatever its
   * caller reads: a payload's objects with key fields (`IssuePayload { issue { id } }`),
   * so a caller that reads only `userErrors` still updates the issue on screen; and, with
   * `mutationResults: 'shared'`, on every object with key fields, the fields without
   * arguments that other queries of the project select on its type (an object field with
   * its key fields only). Fields added are noted for `tactiql print`. Returns whether any was.
   *
   * An interface or union is selected per type it can be: the key fields of each where the
   * interface does not have them (`... on Bot { id }`), and what queries select only on the
   * types the code narrowed to (`... on Todo { id text }`). Which fields are what queries
   * select is the host's to say (`sharedFields`): with urql's document cache, those that
   * leave a query alone after the mutation (see `Compiler.link`). A field two of those types return
   * differently (`Todo.author: User`, `Comment.author: User!`) cannot be selected under one
   * name, which GraphQL rejects: it is left out where it would be added, for every type, and
   * a field the caller reads itself always stays.
   */
  private forTheCache(root: SelectionSet, fragments: ReadonlyMap<string, FragmentIR>): boolean {
    const { schema } = this.host;
    const keysOf = (type: string) => this.host.keyFields?.(type) ?? [];
    const shared = this.host.sharedFields;
    let noted = false;
    const add = (set: SelectionSet, name: string, child: string | undefined, note: string) => {
      if (set.fields.has(name)) return;
      set.fields.set(name, { key: name, name, args: [], set: child === undefined ? undefined : createSelectionSet(child), cond: null, note });
      noted = true;
    };
    const keyedTypes = (name: string) => {
      const type = schema.getType(name);
      if (!type) return [];
      const types = isAbstractType(type) ? schema.getPossibleTypes(type).map((each) => each.name) : [name];
      return types.filter((each) => keysOf(each).length > 0);
    };
    const keyed = (type: string) => !!schema.getType(type) && keysOf(type).length > 0;
    const objectType = (name: string) => {
      const type = schema.getType(name);
      return isObjectType(type) ? type : undefined;
    };
    // The types the code narrowed to at an interface or union: what it wrote `... on Todo` for.
    // Only those carry what other queries read (see below); the rest get their keys.
    const narrowed = new Set<SelectionSet>();
    for (const field of root.fields.values()) if (field.set) walkSelectionSets(field.set, (set) => { for (const inline of set.inline.values()) narrowed.add(inline); });
    /** An interface or union set: a set per type it can be that has key fields, with those the set does not select. */
    const concrete = (set: SelectionSet) => {
      const type = schema.getType(set.type);
      if (!type || !isAbstractType(type)) return;
      const inherited = keysOf(set.type);
      for (const possible of schema.getPossibleTypes(type)) {
        const keys = keysOf(possible.name);
        if (!keys.length) continue;
        let inline = set.inline.get(possible.name);
        const missing = keys.filter((key) => !inherited.includes(key) && !inline?.fields.has(key));
        if (!inline && !missing.length) continue;
        if (!inline) set.inline.set(possible.name, (inline = createSelectionSet(possible.name)));
        for (const key of missing) add(inline, key, undefined, 'selected for the cache');
      }
    };

    // The payload: the root field's object, when it has no key fields itself.
    for (const field of root.fields.values()) {
      if (this.operation.operation !== 'mutation' || !field.set) continue;
      const payload = objectType(field.set.type);
      if (!payload || keysOf(payload.name).length) continue;
      for (const definition of Object.values(payload.getFields())) {
        if (definition.args.length) continue;
        const named = getNamedType(definition.type);
        if (isCompositeType(named) && keyedTypes(named.name).length) add(field.set, definition.name, named.name, 'selected for the cache');
      }
    }
    for (const field of root.fields.values()) if (field.set) walkSelectionSets(field.set, concrete);

    if (!shared) return noted;
    const sharedReads = this.sharedReads ??= new Map<string, readonly string[]>();
    const readsOf = (type: string) => {
      let reads = sharedReads.get(type);
      if (!reads) sharedReads.set(type, (reads = shared(type)));
      return reads;
    };
    // The sets written now, before any is added to, with the set each inline one merges into.
    const sets: SelectionSet[] = [];
    const parents = new Map<SelectionSet, SelectionSet>();
    for (const field of root.fields.values()) {
      if (!field.set) continue;
      walkSelectionSets(field.set, (set) => {
        sets.push(set);
        for (const inline of set.inline.values()) parents.set(inline, parents.get(set) ?? set);
      });
    }
    // A subscription's event asks nothing again: what it carries is all a screen gets of an
    // object it moves a link to. Below the links it adds, it carries what queries read there
    // too, at every level, and a list of objects without keys whole (see `optimisticValues`).
    const event = this.operation.operation === 'subscription';
    const varies = (value: ArgValue): boolean =>
      value.kind === 'variable' || (value.kind === 'list' && value.items.some(varies)) || (value.kind === 'object' && value.fields.some((field) => varies(field.value)));
    const keylessList = (type: GraphQLOutputType) => {
      const named = getNamedType(type);
      return isListType(getNullableType(type)) && isCompositeType(named) && !keyedTypes(named.name).length;
    };
    const collect = (sets: readonly SelectionSet[]) => {
      const candidates: { set: SelectionSet; name: string; child: string | undefined }[] = [];
      for (const set of sets) {
        if (!keysOf(set.type).length) continue;
        const type = schema.getType(set.type);
        // At an interface or union, only the types the code narrowed to: the document does not
        // depend on what every screen reads of every type a `Node` can be.
        if (!isObjectType(type) || (parents.has(set) && !narrowed.has(set))) {
          // A link to an interface or union an event moves: what queries read only on its members
          // (`owner.__typename === 'Team' ? owner.size : …`) it cannot narrow to.
          if (event && added.has(set) && type && isAbstractType(type)) {
            const shared = isInterfaceType(type) ? type.getFields() : {};
            const members = schema.getPossibleTypes(type).map((each) => each.name)
              .filter((member) => [...readsOf(member), ...(this.host.readsOn?.(member) ?? [])].some((entry) => !Object.hasOwn(shared, entry.replace(/\(.*$/, ''))));
            if (members.length) this.unbrought.add(`what queries read on the members of ${set.type} (${members.sort().join(', ')})`);
          }
          continue;
        }
        const fields = type.getFields();
        const names = new Set(readsOf(set.type));
        // What queries select on an interface the object implements is selected on it too.
        if (isObjectType(type)) for (const parent of type.getInterfaces()) for (const name of readsOf(parent.name)) names.add(name);
        // A read with arguments (`avatar(size: 32)`), which these names leave out: no event can carry
        // it for every query, unless it selects the read itself with the same literal arguments.
        if (event) {
          for (const owner of [set.type, ...type.getInterfaces().map((each) => each.name)]) {
            for (const entry of this.host.readsOn?.(owner) ?? []) {
              if (!entry.includes('(')) continue;
              const field = entry.slice(0, entry.indexOf('('));
              const args = this.host.argumentsRead?.(owner, entry);
              const printed = args && !args.some((arg) => varies(arg.value)) ? printArguments(args) : undefined;
              if (printed !== undefined && [...set.fields.values()].some((node) => node.name === field && printArguments(node.args) === printed)) continue;
              this.unbrought.add(`${set.type}.${field}`);
            }
          }
        }
        for (const name of [...names].sort()) {
          const definition = fields[name];
          if (!definition || name.startsWith('__') || set.fields.has(name)) continue;
          if (definition.args.length) {
            if (event) this.unbrought.add(`${set.type}.${name}`);
            continue;
          }
          // The key fields of a type an interface can be: printed where the interface's are not.
          if (parents.has(set) && keysOf(set.type).includes(name)) continue;
          // A link an event added: its key fields are selected as its key, not for other queries.
          if (added.has(set) && keysOf(set.type).includes(name)) continue;
          const named = getNamedType(definition.type);
          if (!isCompositeType(named)) candidates.push({ set, name, child: undefined });
          else if (!isListType(getNullableType(definition.type)) && keyed(named.name)) candidates.push({ set, name, child: named.name });
          else if (event && keylessList(definition.type)) candidates.push({ set, name, child: named.name });
          else if (event && isListType(getNullableType(definition.type))) this.unbrought.add(`${set.type}.${name}`);
        }
      }

      // Each response key, in the set fields merge into (with its inline fragments and the
      // fragments spread there), by the shape of its response as GraphQL compares them: the
      // field, its lists and non-nulls, and which scalar or enum it ends in (`author: {}`
      // and `author: {}!` cannot merge).
      const shapes = new Map<SelectionSet, Map<string, Set<string>>>();
      const shapeOf = (owner: string, name: string) => {
        const type = schema.getType(owner);
        const definition = isObjectType(type) || isInterfaceType(type) ? type.getFields()[name] : undefined;
        if (!definition) return `${name}: ?`;
        const print = (of: GraphQLOutputType): string =>
          isNonNullType(of) ? `${print(of.ofType)}!` : isListType(of) ? `[${print(of.ofType)}]` : isCompositeType(of) ? '{}' : of.name;
        return `${name}: ${print(definition.type)}`;
      };
      const keysIn = (group: SelectionSet) => {
        let known = shapes.get(group);
        if (known) return known;
        known = new Map();
        const seen = new Set<string>();
        const collect = (set: SelectionSet) => {
          for (const field of set.fields.values()) {
            if (field.name.startsWith('__')) continue;
            let at = known!.get(field.key);
            if (!at) known!.set(field.key, (at = new Set()));
            at.add(shapeOf(set.type, field.name));
          }
          for (const inline of set.inline.values()) collect(inline);
          for (const spread of set.spreads.values()) {
            const fragment = fragments.get(spread.name);
            if (fragment && !seen.has(spread.name)) {
              seen.add(spread.name);
              collect(fragment.set);
            }
          }
        };
        collect(group);
        shapes.set(group, known);
        return known;
      };
      for (const { set, name } of candidates) {
        const known = keysIn(parents.get(set) ?? set);
        let at = known.get(name);
        if (!at) known.set(name, (at = new Set()));
        at.add(shapeOf(set.type, name));
      }
      const next: SelectionSet[] = [];
      for (const { set, name, child } of candidates) {
        if ((shapes.get(parents.get(set) ?? set)!.get(name)?.size ?? 0) > 1) continue;
        add(set, name, child, 'for other queries');
        const node = set.fields.get(name);
        if (event && child !== undefined && node?.set && node.note === 'for other queries') {
          // Followed once per type on the way down: a type below itself (`User.manager`) stops there.
          const above = new Set([...(trail.get(set) ?? []), set.type]);
          if (above.has(child)) continue;
          trail.set(node.set, above);
          added.add(node.set);
          concrete(node.set);
          walkSelectionSets(node.set, (each) => {
            next.push(each);
            for (const inline of each.inline.values()) parents.set(inline, parents.get(each) ?? each);
          });
        }
      }
      return next;
    };
    // The sets a subscription added below a link, and the types above each on the way down.
    const added = new Set<SelectionSet>();
    const trail = new Map<SelectionSet, ReadonlySet<string>>();
    for (let todo: readonly SelectionSet[] = sets; todo.length; todo = collect(todo));
    return noted;
  }

  /** Fields an optimistic value (or a subscription's event) writes whole whose every read in the project the result carries (see `optimisticValues`). */
  private readonly carriedWhole = new Set<FieldNode>();
  /** A subscription: what queries read of the objects its event holds that the event cannot bring (see `forTheCache`). */
  private readonly unbrought = new Set<string>();

  /**
   * What a field an optimistic value writes whole (`FieldNode.whole`) selects: below a list or
   * object, every field the project's queries and fragments read on its type (and the types
   * below it, those with key fields to their fields that are not objects); a field with
   * arguments, once per set of literal arguments it is read with, under the response key those
   * reads have (none without such a read). The result then carries what each query shows of it,
   * except a read with a variable argument (`reactors(first: $n)`), which the mutation cannot
   * repeat: a field below which such a read is left out of `carriedWhole`, and the queries that
   * show it are asked again after the mutation (see the runtime's `optimistic.ts`).
   *
   * A subscription's event asks nothing again, so what it carries is all a screen gets: a list of
   * objects without arguments that the event selects is filled the same way, as if a value wrote
   * it whole, and listed in `entities` where every read below it is carried; the runtime then
   * writes it in place of a query's, as it does a mutation's (its `wholeList`).
   */
  private optimisticValues(root: SelectionSet): void {
    const { schema } = this.host;
    const readsOn = this.host.readsOn;
    if (!readsOn) return;
    const consulted = this.sharedReads ??= new Map<string, readonly string[]>();
    const entriesOf = (type: string) => {
      const object = schema.getType(type);
      const own = [type, ...(isObjectType(object) ? object.getInterfaces().map((each) => each.name) : [])];
      const out: { owner: string; entry: string }[] = [];
      for (const owner of own) {
        let entries = consulted.get(`${owner}()`);
        if (!entries) consulted.set(`${owner}()`, (entries = readsOn(owner)));
        for (const entry of entries) out.push({ owner, entry });
      }
      return out;
    };
    const keysOf = (type: string) => this.host.keyFields?.(type) ?? [];
    const variable = (value: ArgValue): boolean =>
      value.kind === 'variable' || (value.kind === 'list' && value.items.some(variable)) || (value.kind === 'object' && value.fields.some((field) => variable(field.value)));
    /** The sets of `name` of a type read with arguments: the literal ones, and whether one has a variable. */
    const argumentSets = (type: string, name: string) => {
      const sets: Argument[][] = [];
      let varies = false;
      for (const { owner, entry } of entriesOf(type)) {
        if (!entry.startsWith(`${name}(`)) continue;
        const args = this.host.argumentsRead?.(owner, entry);
        if (!args) continue;
        if (args.some((arg) => variable(arg.value))) varies = true;
        else if (!sets.some((each) => printArguments(each) === printArguments(args))) sets.push([...args]);
      }
      return { sets, varies };
    };
    /** Adds the read with these arguments to `set` (merging into one there), filled below; false when something below cannot be carried. */
    const select = (set: SelectionSet, name: string, args: readonly Argument[], seen: ReadonlySet<string>): boolean => {
      const definition = fieldOf(set.type, name);
      if (!definition) return true;
      const named = getNamedType(definition.type);
      const composite = isCompositeType(named);
      const key = args.length ? `${name}_${hash(printArguments(args)).slice(0, 8)}` : name;
      let node = set.fields.get(key);
      if (!node) set.fields.set(key, (node = { key, name, args, set: composite ? createSelectionSet(named.name) : undefined, cond: null, note: 'in an optimistic value' }));
      return !node.set || fill(node.set, seen);
    };
    const fieldOf = (type: string, name: string) => {
      const object = schema.getType(type);
      return isObjectType(object) || isInterfaceType(object) ? object.getFields()[name] : undefined;
    };
    /** What the project reads below a set of a type, selected in it; false when a read there takes a variable argument. */
    const fill = (set: SelectionSet, seen: ReadonlySet<string>): boolean => {
      const type = schema.getType(set.type);
      if (!type || seen.has(set.type)) return true;
      const inner = new Set([...seen, set.type]);
      let carried = true;
      const members = isAbstractType(type) ? schema.getPossibleTypes(type).map((each) => each.name) : [set.type];
      if (isAbstractType(type) && !set.fields.has('__typename')) set.fields.set('__typename', { key: '__typename', name: '__typename', args: [], set: undefined, cond: null, note: 'in an optimistic value' });
      for (const member of members) {
        let target = set;
        if (member !== set.type) {
          target = set.inline.get(member) ?? createSelectionSet(member);
          set.inline.set(member, target);
        }
        // An object with key fields below: what it shows that is not an object (its key fields are selected anyway).
        const keyed = keysOf(member).length > 0;
        const names = new Set<string>();
        for (const { entry } of entriesOf(member)) names.add(entry.includes('(') ? entry.slice(0, entry.indexOf('(')) : entry);
        for (const name of [...names].sort()) {
          const definition = fieldOf(member, name);
          if (!definition || name.startsWith('__')) continue;
          if (keyed && isCompositeType(getNamedType(definition.type))) continue;
          if (definition.args.length) {
            const { sets, varies } = argumentSets(member, name);
            if (varies) carried = false;
            for (const args of sets) carried = select(target, name, args, inner) && carried;
          } else carried = select(target, name, [], inner) && carried;
        }
      }
      return carried;
    };
    const event = this.operation.operation === 'subscription';
    /**
     * A list of objects without key fields and without arguments that an event selects on an
     * object with key fields: written whole, like an optimistic value's (see above). A list of
     * objects with key fields is not: the patch writes its items by key, never the list.
     */
    const eventList = (owner: string, field: FieldNode) => {
      if (!event || field.args.length || field.key !== field.name || !field.set || !keysOf(owner).length) return false;
      const definition = fieldOf(owner, field.name);
      if (!definition || definition.args.length || !isListType(getNullableType(definition.type))) return false;
      const named = schema.getType(getNamedType(definition.type).name);
      if (!named || !isCompositeType(named)) return false;
      const items = isAbstractType(named) ? schema.getPossibleTypes(named).map((each) => each.name) : [named.name];
      return !items.some((item) => keysOf(item).length);
    };
    const visit = (set: SelectionSet): void => {
      for (const field of [...set.fields.values()]) {
        if (field.perSet && !field.args.length) {
          // Patched for every set of arguments: what is written, once per literal set the project reads it with.
          set.fields.delete(field.key);
          for (const args of argumentSets(set.type, field.name).sets) {
            const key = `${field.name}_${hash(printArguments(args)).slice(0, 8)}`;
            const node: FieldNode = { ...field, key, args, set: field.set && cloneSet(field.set), perSet: undefined };
            const existing = set.fields.get(key);
            // The mutation's own read of it with these arguments: what is written is selected there too.
            if (existing?.set && node.set) for (const [name, child] of node.set.fields) if (!existing.set.fields.has(name)) existing.set.fields.set(name, child);
            if (!existing) set.fields.set(key, node);
            const target = existing ?? node;
            if (target.set) visit(target.set);
          }
          continue;
        }
        if (field.whole) {
          const definition = fieldOf(set.type, field.name);
          if (definition?.args.length && !field.args.length) {
            // Written for every set of arguments: one read per literal set the project reads it with.
            set.fields.delete(field.key);
            const { sets, varies } = argumentSets(set.type, field.name);
            for (const args of sets) select(set, field.name, args, new Set());
            if (!varies && sets.length) for (const each of set.fields.values()) if (each.name === field.name && each.args.length) this.carriedWhole.add(each);
            continue;
          }
          if (field.set && fill(field.set, new Set())) this.carriedWhole.add(field);
        } else if (eventList(set.type, field) && fill(field.set!, new Set())) this.carriedWhole.add(field);
        if (field.set) visit(field.set);
      }
      for (const inline of set.inline.values()) visit(inline);
    };
    visit(root);
  }

  /** The objects with key fields a result can hold, by typename (see `LinkResult.entities`). */
  private entities(root: SelectionSet): LinkResult['entities'] {
    const { schema } = this.host;
    const out: Record<string, { keys: string[]; fields: Set<string> }> = {};
    const visit = (set: SelectionSet) => {
      const type = schema.getType(set.type);
      if (!type) return;
      const concrete = isAbstractType(type) ? schema.getPossibleTypes(type).map((each) => each.name) : [type.name];
      for (const name of concrete) {
        const keys = this.host.keyFields?.(name) ?? [];
        const object = objectType(name);
        if (!keys.length || !object) continue;
        const entry = (out[name] ??= { keys: [...keys], fields: new Set() });
        for (const field of set.fields.values()) {
          const definition = object.getFields()[field.name];
          if (!definition || field.args.length || field.key !== field.name || field.name.startsWith('__')) continue;
          // A list an optimistic value writes whole, every read below which the result carries (see `optimisticValues`).
          if (isCompositeType(getNamedType(definition.type)) && isListType(getNullableType(definition.type)) && !this.carriedWhole.has(field)) continue;
          entry.fields.add(field.name);
        }
      }
    };
    const objectType = (name: string) => {
      const type = schema.getType(name);
      return isObjectType(type) ? type : undefined;
    };
    for (const field of root.fields.values()) if (field.set) walkSelectionSets(field.set, visit);
    for (const fragment of this.inlineFragments.values()) walkSelectionSets(fragment.set, visit);
    const names = Object.keys(out).sort();
    if (!names.length) return undefined;
    return Object.fromEntries(names.map((name) => [name, { keys: out[name]!.keys, fields: [...out[name]!.fields].sort() }]));
  }

  /**
   * Where each merged fragment landed, by printed name: a fragment merged into another
   * merged one landed where that one did, and a fragment with arguments is printed as
   * its specializations.
   */
  private landings(): Map<string, string[]> {
    const printedAs = (name: string) => {
      const names = [...this.inlineFragments.keys()].filter((printed) => (this.specializedFrom.get(printed) ?? printed) === name);
      return names.length ? names : [name];
    };
    const resolve = (name: string, seen: Set<string>): string[] => {
      if (seen.has(name)) return [];
      seen.add(name);
      return [...(this.mergedRoots.get(name) ?? [])].flatMap((root) =>
        root === this.operation.name ? [root] : this.mergedRoots.has(root) && !this.printedNames.has(root) ? resolve(root, seen) : printedAs(root));
    };
    return new Map([...this.mergedRoots.keys()].map((name) => [name, [...new Set(resolve(name, new Set()))].sort()]));
  }

  /** Object types of every selection set below the root, through the fragments it spreads. */
  private typenames(root: SelectionSet): string[] {
    const { schema } = this.host;
    const names = new Set<string>();
    const visit = (set: SelectionSet) => {
      if (set === root) return;
      const type = schema.getType(set.type);
      if (isAbstractType(type)) for (const possible of schema.getPossibleTypes(type)) names.add(possible.name);
      else if (type) names.add(type.name);
    };
    walkSelectionSets(root, visit);
    for (const fragment of this.inlineFragments.values()) walkSelectionSets(fragment.set, visit);
    return [...names].sort();
  }

  private validate(document: string, native: boolean): void {
    const name = this.operation.name;
    const label = native ? ' (with fragment arguments)' : '';
    try {
      const parsed = parse(document, { experimentalFragmentArguments: native });
      for (const error of validate(this.host.schema, parsed)) {
        const problem = this.problem(codes.invalidDocument, `The query built for ${name}${label} is not valid: ${error.message}`, undefined, { recipe: 'report-bug' });
        const origins = originsOf(parsed, error);
        if (origins.length && !problem.origins) problem.origins = origins;
      }
      this.incomplete(parsed);
    } catch (cause) {
      this.problem(codes.invalidDocument, `The query built for ${name}${label} could not be parsed: ${(cause as Error).message}`, undefined, { recipe: 'report-bug' });
    }
  }

  /**
   * A field of an interface the document selects that a type the schema says implements the interface does not
   * have (graphql-js calls such a schema invalid, and TactiQL compiles against it as it is): the server's answer for
   * that type has no such field, so it is an error at the read (TACTIQL2007), naming the types and the field.
   */
  private incomplete(document: DocumentNode): void {
    const lacking = lackingFields(this.host.schema);
    if (!lacking.size) return;
    const info = new TypeInfo(this.host.schema);
    visit(document, visitWithTypeInfo(info, {
      Field: (node) => {
        const parent = info.getParentType();
        const types = parent && isInterfaceType(parent) ? lacking.get(`${parent.name}.${node.name.value}`) : undefined;
        if (!types) return;
        const field = `${parent!.name}.${node.name.value}`;
        const which = types.length === 1 ? types[0]! : `${types.slice(0, -1).join(', ')} and ${types.at(-1)}`;
        const problem = this.problem(codes.incompleteImplementation,
          `${field}, which ${which} ${types.length === 1 ? 'does' : 'do'} not have, though the schema says ${types.length === 1 ? 'it implements' : 'they implement'} ${parent!.name}: ` +
          `the server's answer for ${types.length === 1 ? `a ${which}` : 'those types'} has no ${node.name.value}.`,
          undefined, { recipe: 'narrow-to-types' });
        const origins = originsOf(document, new GraphQLError(problem.message, { nodes: [node] }));
        if (origins.length && !problem.origins) problem.origins = origins;
      },
    }));
  }

  /** A file as messages name it (see `LinkHost.relative`). */
  private named(file: string): string {
    return this.host.relative?.(file) ?? file;
  }

  /** A code with several causes names the recipe for this one (`extra.recipe`). */
  private problem<C extends Code>(code: C, message: string, at?: LinkProblem['at'], ...[extra]: ExtraArgs<C, Pick<LinkProblem, 'related' | 'help' | 'fix'>>): LinkProblem {
    const id = `${code}:${at?.file}:${at?.start}:${at?.end}:${message}`;
    const known = this.problems.get(id);
    if (known) return known;
    const problem: LinkProblem = { code, message, at };
    if (extra?.related) problem.related = extra.related;
    if (extra?.help) problem.help = extra.help;
    if (extra?.fix) problem.fix = extra.fix;
    if (extra?.recipe) problem.recipe = extra.recipe;
    this.problems.set(id, problem);
    return problem;
  }

  /**
   * A value bound to an argument as the source writes it, for help: an operation
   * variable is the expression it is computed from where the query starts.
   */
  private sourceOf(value: ArgValue | undefined): string {
    if (!value) return '(not passed)';
    if (value.kind !== 'variable') return printValue(value);
    const expr = this.variables.find((each) => each.name === value.name)?.expr;
    if (expr === undefined) return `$${value.name}`;
    return expr.length > 60 ? `${expr.slice(0, 59)}…` : expr;
  }

  /** `$size is props.big ? 64 : 24`, for each operation variable some arguments use. */
  private variablesOf(args: readonly Argument[]): string[] {
    const used = new Set<string>();
    for (const arg of args) collectVariables(arg.value, used);
    return [...used].flatMap((name) => {
      const source = this.sourceOf(variable(name));
      return source === `$${name}` ? [] : [`$${name} is ${source}`];
    });
  }

  private resolve(spread: SpreadNode, stack: readonly string[], root: RootIR): FragmentIR | undefined {
    const again = stack.lastIndexOf(spread.name);
    if (again >= 0) {
      // Spread again on the same object (`first(todo)` -> `second(todo)` -> `first(todo)`, QA12 #10): what it selects is
      // selected there already (see `sameLevelCycle`). Only a cycle through a field is a data path that recurses.
      if (!stack.slice(again + 1).includes(FIELD_STEP)) return undefined;
      this.problem(codes.fragmentCycle,
        `Fragments cannot be recursive, but ${[...stack, spread.name].filter((name) => name !== FIELD_STEP).join(' → ')} spreads itself. Recursive components need a query per level.`);
      return undefined;
    }
    const fragment = this.host.fragmentOf(spread);
    if (!fragment) {
      // What a caller reads through a function it gets back: none, when it never reads through it.
      if (spread.optional) return undefined;
      // A module of the project whose analysis reported an error: that error is the cause, where the code to change is.
      if (this.host.failed?.(spread.file)) {
        this.failedModules.add(spread.file);
        return undefined;
      }
      // A module of the project that did not make it: nothing in the user's setup to change.
      if (this.host.inProject?.(spread.file)) {
        this.problem(codes.missingFragment,
          `Fragment "${spread.name}" was not found in ${spread.file}: that module is part of the project, and its analysis made no fragment of that name.`,
          undefined, {
            recipe: 'report-bug',
            help: `This is a compiler bug, not a problem with your setup: report it with the code that reads the data the fragment is named after ` +
              `(tactiql print ${root.name} shows the document). Until it is fixed, read what you need where the data is.`,
          });
      } else {
        this.problem(codes.missingFragment,
          `Fragment "${spread.name}" was not found in ${spread.file}: that module is not part of the TypeScript project. Include it in tsconfig.json ("include").`,
          undefined, { recipe: 'include-module' });
      }
      return undefined;
    }
    if (this.host.leftOut?.(fragment)) {
      this.leftOut.add(fragment);
      return fragment;
    }
    const existing = this.fragments.get(spread.name);
    if (existing && existing !== fragment) {
      this.problem(codes.duplicateName,
        `Two different fragments are named "${spread.name}" (${this.named(existing.file)} and ${this.named(fragment.file)}), and this query uses both. ` +
        'Rename one of the functions or modules.',
        { file: root.file, start: spread.start, end: spread.end });
      return undefined;
    }
    this.fragments.set(spread.name, fragment);
    return fragment;
  }

  /**
   * The operation's variables for a fragment's ambient values, by the names its reads use:
   * the operation computes each where its query starts (see `AmbientValue`).
   */
  private ambientEnv(fragment: FragmentIR): Map<string, ArgValue | undefined> {
    let env = this.ambientEnvs.get(fragment);
    if (env) return env;
    env = new Map();
    this.ambientEnvs.set(fragment, env);
    // In the native document the fragment's own arguments would hide variables of the same name.
    const own = new Set(this.linker.argumentsOf(fragment).map((arg) => arg.name));
    const operation = this.operation;
    // One error per fragment: the fix (a prop instead of the context) is the same for its reads.
    const outside = operation.outsideRender ? fragment.ambient?.find((value) => value.contexts.length) : undefined;
    if (outside) {
      this.problem(codes.ambientContextOutsideRender,
        `"${outside.text}" reads ${outside.contexts.join(', ')}, which ${operation.name} would compute where its query starts, but ${operation.outsideRender}: ` +
        'no context can be read there. Take the value as a prop instead, passed from a component that reads the context' +
        (operation.definition ? `, and make it part of the definition's argument: (query, { value }) => ..., startQuery(${operation.definition}, { value }).` : '.'),
        { file: outside.file, start: outside.start, end: outside.end },
        { related: [{ file: operation.file, start: operation.start, end: operation.end, message: `${operation.name} starts here` }] });
    }
    for (const value of fragment.ambient ?? []) {
      const self = this.ownLive(value);
      if (self) env.set(value.name, value.guard ? TRUE : this.ownLiveArgument(value, self));
      else env.set(value.name, value.contexts.length && outside ? undefined : this.ambientVariable(value, own));
    }
    return env;
  }

  /**
   * The live query running this operation, when an ambient value reads one of its signals
   * (`current.loading.value`, `current.data.value?.done`). The operation cannot compute it:
   * the live query computes its variables before it has a result (and a query cannot depend
   * on its own), so a condition on it selects the field unconditionally, and an argument is
   * an error (`ownLiveArgument`).
   */
  private ownLive(value: AmbientValue): AmbientLive | undefined {
    const operation = this.operation;
    if (operation.definition === undefined) return undefined;
    return value.lives?.find((live) => live.file === operation.file && live.at >= operation.start && live.at < operation.end);
  }

  /** TACTIQL1149: a field argument computed from the live query whose operation selects the field. */
  private ownLiveArgument(value: AmbientValue, live: AmbientLive): undefined {
    this.problem(codes.liveOwnResult,
      `"${value.text}" is read from ${live.name}, and ${this.operation.name}, which ${live.name} runs, would need it to start: a query ` +
      `cannot depend on its own result. Make a second definition that takes the value as its argument, and run it on ${live.name}'s ` +
      `data: export const second = api.live(secondQuery, computed(() => ${value.text})).`,
      { file: value.file, start: value.start, end: value.end });
    return undefined;
  }

  private ambientVariable(value: AmbientValue, hidden: ReadonlySet<string>): ArgValue | undefined {
    const operation = this.operation;
    const at = { file: value.file, start: value.start, end: value.end };
    for (const binding of value.bindings) {
      if (binding.file === undefined || binding.file === operation.file || binding.export !== undefined) continue;
      this.problem(codes.ambientNotExported,
        `"${value.text}" is computed again where ${operation.name} starts (${this.host.position(operation.file, operation.start)}), which imports ` +
        `"${binding.local}" from ${basename(binding.file)} for it, but that module does not export it. ` +
        (binding.declares === 'class' ? `Export the class: export class ${binding.local} { ... }` : `Export it: export const ${binding.local} = ...`),
        at, {
          related: [{ file: operation.file, start: operation.start, end: operation.end, message: `${operation.name} starts here` }],
          ...(binding.exportAt !== undefined ? { fix: { description: `Export "${binding.local}" from ${basename(binding.file)}`, edits: [{ file: binding.file, start: binding.exportAt, end: binding.exportAt, text: 'export ' }] } } : {}),
        });
      return undefined;
    }
    const key = ambientKey(value);
    const existing = this.variables.find((v) => v.ambient && ambientKey({ ...v.ambient, type: v.type }) === key && !hidden.has(v.name));
    if (existing) return variable(existing.name);
    const base = graphqlName(value.hint);
    let name = base;
    for (let suffix = 2; this.variables.some((v) => v.name === name) || hidden.has(name); suffix++) name = `${base}_${suffix}`;
    const { template, bindings, contexts, contextKeys, file, start, end } = value;
    this.variables.push({ name, type: value.type, expr: value.expr, ambient: { template, bindings, contexts, contextKeys, file, start, end } });
    return variable(name);
  }

  /**
   * TACTIQL1137: a fragment reads a context in an ambient value (computed where the query
   * starts), and a component on the way there renders the spread inside a provider of
   * that context, which gives the reader another value. Only providers in sight count.
   */
  private checkProviders(set: SelectionSet, root: RootIR, providers: readonly (ProviderSite & { file: string })[], stack: readonly string[]): void {
    const spreads: SpreadNode[] = [];
    walkSelectionSets(set, (inner) => spreads.push(...bySite(inner)));
    for (const spread of spreads) {
      if (stack.includes(spread.name)) continue;
      const child = this.host.fragmentOf(spread);
      if (!child) continue;
      const around = [...providers, ...(spread.providers ?? []).map((provider) => ({ ...provider, file: provider.file ?? root.file }))];
      const reported = new Set<number>();
      for (const value of around.length ? ambientRead(child) : []) {
        const provider = around.find((each) => value.contextKeys.includes(each.context));
        if (!provider || reported.has(provider.start)) continue;
        reported.add(provider.start);
        this.problem(codes.ambientProvider,
          `"${value.text}" reads ${provider.name}, which ${this.operation.name} reads where its query starts (${this.host.position(this.operation.file, this.operation.start)}), ` +
          `but a provider of ${provider.name} at ${this.host.position(provider.file, provider.start)}` +
          (provider.spread ? ' (its props are spread, so whatever they hold, it provides a value)' : '') +
          ' is between them and gives this component another value. ' +
          // A reader of a hook's or a context's data takes no prop for its field arguments (TACTIQL1005).
          `Provide ${provider.name} above the component that starts the query, or ` +
          (child.consumer ? `render this component outside the provider at ${this.host.position(provider.file, provider.start)}.` : 'pass the value as a prop.'),
          { file: value.file, start: value.start, end: value.end },
          { related: [{ file: provider.file, start: provider.start, end: provider.end, message: `the provider of ${provider.name}` }], recipe: 'provide-above' });
      }
      this.checkProviders(child.set, child, around, [...stack, spread.name]);
    }
  }

  /**
   * TACTIQL1004: a fragment reads a module-level value in an ambient value (computed where
   * the query starts), and a function on the way there writes it while it renders, after
   * the start (`const query = startQuery(); CFG.size = 64; <Avatar user={query.viewer} />`):
   * the query would send the value from before the write.
   */
  private checkWrites(set: SelectionSet, root: RootIR, writes: readonly (AmbientWrite & { file: string })[], stack: readonly string[]): void {
    const spreads: SpreadNode[] = [];
    walkSelectionSets(set, (inner) => spreads.push(...bySite(inner)));
    for (const spread of spreads) {
      if (stack.includes(spread.name)) continue;
      const child = this.host.fragmentOf(spread);
      if (!child) continue;
      const around = [...writes, ...(spread.writes ?? []).map((write) => ({ ...write, file: write.file ?? root.file }))];
      for (const value of around.length ? ambientRead(child) : []) {
        const write = around.find((each) => value.places?.some((place) => writeReaches(each, place)));
        if (!write) continue;
        this.problem(codes.notHoistable,
          `"${value.text}" is computed where ${this.operation.name} starts its query (${this.host.position(this.operation.file, this.operation.start)}), ` +
          `but \`${write.text}\` changes it after that, before the component reading it renders, so the value sent would be stale where it is read. ` +
          'Compute the final value before the query starts, pass it in as a prop, or change a copy ({ ...x }) instead.',
          { file: write.file, start: write.start, end: write.end },
          { related: [{ file: value.file, start: value.start, end: value.end, message: `the read of "${value.text}" it makes stale` }], recipe: 'compute-final-value' });
      }
      this.checkWrites(child.set, child, around, [...stack, spread.name]);
    }
  }

  private addVariable(hint: string, type: string, expr: string, fallback?: string): string {
    const existing = this.variables.find((v) => !v.ambient && v.expr === expr && v.type === type && v.default === fallback);
    if (existing) return existing.name;
    const base = graphqlName(hint);
    let name = base;
    for (let suffix = 2; this.variables.some((v) => v.name === name); suffix++) name = `${base}_${suffix}`;
    this.variables.push(fallback === undefined ? { name, type, expr } : { name, type, expr, default: fallback });
    return name;
  }

  /**
   * The values a spread binds the child's arguments to, in terms of the spreading
   * root: constants, operation variables (in an operation) or the root's own
   * arguments (in a fragment). `undefined` leaves an argument to its default.
   */
  private bindingsOf(spread: SpreadNode, child: FragmentIR, root: RootIR): Map<string, ArgValue | undefined> {
    let out = this.bindings.get(spread);
    if (out) return out;
    out = new Map();
    this.bindings.set(spread, out);
    const rootArgs = root.kind === 'fragment' ? this.linker.argumentsOf(root) : [];
    for (const arg of this.linker.argumentsOf(child)) {
      if (arg.computed) {
        out.set(arg.name, this.computedBinding(arg, rootArgs, spread, child, root));
        continue;
      }
      const passed = lookup(spread, arg);
      if (arg.use === 'value' && passed?.kind === 'computed') {
        out.set(arg.name, this.computedBinding(asComputed(arg), rootArgs, spread, child, root));
        continue;
      }
      out.set(arg.name, arg.use === 'value'
        ? this.valueBinding(arg, passed, rootArgs, spread, child, root)
        : this.guardBinding(arg, passed, rootArgs, root));
      if (arg.use === 'value' && passed?.kind === 'unknown' && out.get(arg.name) === undefined) {
        this.unknownBound.set(spread, (this.unknownBound.get(spread) ?? new Set()).add(arg.name));
      }
    }
    return out;
  }

  /** Guards widen whenever the value is not known as the query starts: fetch regardless. */
  private guardBinding(arg: FragmentArgument, passed: PassedValue | undefined, rootArgs: readonly FragmentArgument[], root: RootIR): ArgValue | undefined {
    if (!passed) return undefined;
    const negate = arg.use === 'not';
    switch (passed.kind) {
      case 'literal':
        return constant(String(negate ? !truthy(passed.value) : truthy(passed.value)));
      case 'hoist': {
        if (!passed.timely) return TRUE;
        const prefix = negate ? 'not_' : arg.name.startsWith('has_') ? 'has_' : '';
        const hint = passed.hint ? prefix + passed.hint : arg.name;
        // `undefined` takes the child's default before it is tested, as in JavaScript;
        // `null` does not.
        const leaf = arg.defaults.at(-1)!;
        const expr = leaf.kind === 'literal' && truthy(leaf.value)
          ? negate ? `(${passed.expr}) !== undefined && !(${passed.expr})` : `(${passed.expr}) === undefined || !!(${passed.expr})`
          : `${negate ? '!' : '!!'}(${passed.expr})`;
        return variable(this.addVariable(hint, 'Boolean!', expr));
      }
      case 'slot': {
        if (!passed.timely) return TRUE;
        const own = rootArgs.find((other) => sameArgument(other, arg.use, arg.type, passed));
        return own ? variable(own.name) : TRUE;
      }
      case 'ambient': {
        // An `@include` the operation computes where it starts, as when the child tests the value itself (after its default).
        const value = ambientDefaulted(passed.value, arg.defaults.at(-1)!);
        const template = [negate ? '!(' : '!!(', ...value.template, ')'];
        const expr = `${negate ? '!' : '!!'}(${value.text})`;
        return this.passedAmbient({ ...value, name: '', template, expr, hint: (negate ? 'not_' : '') + (value.hint || arg.name), type: 'Boolean!', guard: true }, root);
      }
      case 'computed':
      case 'unknown':
        return TRUE;
    }
  }

  /**
   * A value the child computes from its props (`size: n * 2`), computed from what this
   * spread passes for them: folded when they are literals, the root's own argument for
   * the same computation over its slots in a fragment, and in an operation a variable
   * computed where the query starts from the expressions passed (`count * 2`).
   */
  private computedBinding(arg: FragmentArgument, rootArgs: readonly FragmentArgument[], spread: SpreadNode, child: FragmentIR, root: RootIR): ArgValue | undefined {
    const computed = arg.computed!;
    const site = { file: root.file, start: spread.start, end: spread.end };
    const leaves = computed.leaves.map((leaf) => ({ leaf, plain: leafArgument(arg, leaf), passed: lookup(spread, leafArgument(arg, leaf)) }));
    // What cannot be passed is reported as for the prop alone.
    const unknown = leaves.filter(({ passed }) => passed?.kind === 'unknown' || (passed?.kind === 'slot' && passed.defaults.at(-1)!.kind === 'dynamic'));
    if (unknown.length) {
      for (const { plain, passed } of unknown) this.valueBinding(plain, passed, rootArgs, spread, child, root);
      return undefined;
    }
    // Values every query can compute, passed on by a component that receives data: computed where the query starts.
    const ambient = leaves.filter(({ passed }) => passed?.kind === 'ambient');
    if (ambient.length) {
      const own = leaves.find(({ passed }) => passed?.kind === 'slot' || passed?.kind === 'computed')?.passed;
      if (own) {
        const first = ambient[0]!.passed as Extract<PassedValue, { kind: 'ambient' }>;
        const label = own.kind === 'slot' ? own.label : own.kind === 'computed' ? computedText(own.computed) : '';
        this.problem(codes.unknownArgument,
          `"${computedText(computed)}" of ${child.name} is a field argument computed from "${label}", which ${root.name} gets as a prop, and from ` +
          `"${first.value.text}", a value every query computes for itself: ` + mixedArgumentAdvice(first.value.text, label),
          site, { recipe: 'ambient-or-prop' });
        return undefined;
      }
      return this.computedAmbient(arg, leaves, root);
    }
    if (leaves.some(({ passed }) => passed?.kind === 'slot' || passed?.kind === 'computed')) {
      const passedOn = composed(spread, arg)!;
      const own = passedOn.computed
        ? rootArgs.find((other) => other.computed && other.type === arg.type && computedKey(other.computed) === computedKey(passedOn.computed))
        : rootArgs.find((other) => sameArgument(other, 'value', arg.type, passedOn.passed));
      if (own) return variable(own.name);
      this.problem(codes.tooManyPassedThrough,
        `"${computedText(computed)}" of ${child.name} is computed from props ${root.name} passes on, but ${root.name} passes more than ${MAX_PASSED_THROUGH} ` +
        'props on to the components it renders, which the query does not follow. Pass fewer parts of its props on, or render the component that reads it from the component that starts the query, and pass the value from there.',
        site, { recipe: 'pass-from-start' });
      return undefined;
    }
    const texts: string[] = [];
    const whens: string[] = [];
    for (const { leaf, plain, passed } of leaves) {
      const text = leafText(passed, leaf);
      if (text !== undefined) {
        texts.push(text);
        continue;
      }
      if (passed?.kind !== 'hoist') return undefined;
      // A required argument with no value where the call does not run: reported as for the prop alone.
      if (passed.unsure && arg.type.endsWith('!')) return this.valueBinding(plain, passed, rootArgs, spread, child, root);
      if (passed.when && !whens.includes(passed.when)) whens.push(passed.when);
      // The leaf's default applies where the value passed is undefined, as when the prop is destructured.
      const fallback = leaf.defaults.at(-1)!;
      const value = atomicText(passed.expr);
      texts.push(fallback.kind === 'literal' ? `(${value} === undefined ? ${atomicText(JSON.stringify(fallback.value))} : ${value})` : value);
    }
    const text = computed.template.map((part) => (typeof part === 'number' ? texts[part]! : part)).join('');
    const type = this.linker.inputType(arg.type);
    if (texts.length === leaves.length && leaves.every(({ passed }) => passed?.kind !== 'hoist')) {
      let value: unknown;
      try {
        value = evaluate(text);
      } catch {
        value = undefined;
      }
      const printed = value === undefined ? undefined : literalToValue(value as JsLiteral, type);
      if (printed) return printed;
      if (value === undefined && !arg.type.endsWith('!')) return undefined;
      this.problem(codes.unknownArgument,
        `"${computedText(computed)}" of ${child.name} is ${value === undefined ? 'undefined' : JSON.stringify(value) ?? String(value)} with the values passed here, ` +
        `which is not a valid ${arg.type}. Pass values it computes a valid ${arg.type} from.`,
        site, { recipe: 'valid-value' });
      return undefined;
    }
    let expr = text;
    if (whens.length && arg.type.endsWith('!')) {
      const placeholder = placeholderFor(type);
      if (placeholder === undefined) {
        this.problem(codes.unknownArgument,
          `"${computedText(computed)}" of ${child.name} is a required field argument, but the call passing its props only runs behind a condition ` +
          'the query cannot evaluate when it starts, so it may have no value then. Pass values that are always defined.',
          site, { recipe: 'always-defined' });
        return undefined;
      }
      expr = `${whens.join(' && ')} ? ${expr} : ${JSON.stringify(placeholder)}`;
    }
    return variable(this.addVariable(arg.name, arg.type, expr));
  }

  /**
   * A value the child computes from its props, when what is passed for them is values
   * every query can compute (and literals): one such value, the computation over them,
   * with each prop's literal default where the value passed is `undefined`.
   */
  private computedAmbient(
    arg: FragmentArgument,
    leaves: readonly { leaf: ComputedArgument['leaves'][number]; passed: PassedValue | undefined }[],
    root: RootIR,
  ): ArgValue | undefined {
    const computed = arg.computed!;
    const bindings: AmbientValue['bindings'][number][] = [];
    const contexts: string[] = [];
    const contextKeys: string[] = [];
    const lives: AmbientLive[] = [];
    const places: AmbientPlace[] = [];
    const templates: (string | number)[][] = [];
    const texts: string[] = [];
    let first: Omit<AmbientValue, 'name' | 'type'> | undefined;
    for (const { leaf, passed } of leaves) {
      const literal = leafText(passed, leaf);
      if (literal !== undefined) {
        templates.push([literal]);
        texts.push(literal);
        continue;
      }
      if (passed?.kind !== 'ambient') return undefined;
      const value = passed.value;
      first ??= value;
      const own = value.template.map((part) => {
        if (typeof part !== 'number') return part;
        const binding = value.bindings[part]!;
        const index = bindings.findIndex((other) => ambientBindingKey(other) === ambientBindingKey(binding));
        return index < 0 ? bindings.push(binding) - 1 : index;
      });
      value.contextKeys.forEach((key, index) => {
        if (contextKeys.includes(key)) return;
        contextKeys.push(key);
        contexts.push(value.contexts[index]!);
      });
      for (const live of value.lives ?? []) if (!lives.some((other) => other.file === live.file && other.at === live.at)) lives.push(live);
      places.push(...(value.places ?? []));
      // The prop's default applies where the value passed is undefined, as when the prop is destructured.
      const fallback = leaf.defaults.at(-1)!;
      const text = atomicText(value.text);
      if (fallback.kind === 'literal') {
        const instead = atomicText(JSON.stringify(fallback.value));
        templates.push(['((', ...own, `) === undefined ? ${instead} : (`, ...own, '))']);
        texts.push(`(${text} === undefined ? ${instead} : ${text})`);
      } else {
        templates.push(['(', ...own, ')']);
        texts.push(text);
      }
    }
    if (!first) return undefined;
    const template: (string | number)[] = [];
    for (const part of computed.template.flatMap((part) => (typeof part === 'number' ? templates[part]! : [part]))) {
      if (typeof part === 'string' && typeof template.at(-1) === 'string') template[template.length - 1] += part;
      else template.push(part);
    }
    const text = computed.template.map((part) => (typeof part === 'number' ? texts[part]! : part)).join('');
    return this.passedAmbient({
      name: '', type: arg.type, text, expr: text, hint: arg.name, template, bindings, contexts, contextKeys,
      file: first.file, start: first.start, end: first.end,
      ...(lives.length ? { lives } : {}),
      ...(places.length ? { places } : {}),
    }, root);
  }

  /**
   * The operation's variable for a value every query can compute that a function on the
   * way passes on as a child's argument (see `PassedValue`): as for a fragment's own
   * ambient values (see `ambientEnv`), never one of the spreading fragment's names.
   */
  private passedAmbient(value: AmbientValue, root: RootIR): ArgValue | undefined {
    const self = this.ownLive(value);
    if (self) return value.guard ? TRUE : this.ownLiveArgument(value, self);
    const operation = this.operation;
    if (value.contexts.length && operation.outsideRender) {
      this.problem(codes.ambientContextOutsideRender,
        `"${value.text}" reads ${value.contexts.join(', ')}, which ${operation.name} would compute where its query starts, but ${operation.outsideRender}: ` +
        'no context can be read there. Read the context in the component that receives the value instead.',
        { file: value.file, start: value.start, end: value.end });
      return undefined;
    }
    const hidden = new Set(root.kind === 'fragment' ? [...this.linker.argumentsOf(root).map((arg) => arg.name), ...(root.ambient ?? []).map((each) => each.name)] : []);
    return this.ambientVariable(value, hidden);
  }

  /** Values change which data comes back, so one that is not known is an error. */
  private valueBinding(
    arg: FragmentArgument,
    passed: PassedValue | undefined,
    rootArgs: readonly FragmentArgument[],
    spread: SpreadNode,
    child: FragmentIR,
    root: RootIR,
  ): ArgValue | undefined {
    const prop = propOf(arg);
    const site = { file: root.file, start: spread.start, end: spread.end };
    if (!passed) {
      if (arg.type.endsWith('!') && !arg.default) {
        this.problem(codes.missingArgument,
          `${child.name} needs "${prop}" (${arg.type}) for a field argument, but it is not passed here. Pass "${prop}", or give it a literal default where it is destructured.`,
          site, { related: [{ file: child.file, start: child.start, end: child.end, message: `${child.name} is defined here` }], recipe: 'pass-prop' });
      }
      return undefined;
    }
    switch (passed.kind) {
      case 'literal': {
        const value = literalToValue(passed.value, this.linker.inputType(arg.type));
        if (!value) {
          this.problem(codes.unknownArgument, `The value passed as "${prop}" here is not a valid ${arg.type}. Pass a ${arg.type}.`, site, { recipe: 'valid-value' });
        }
        return value;
      }
      case 'hoist': {
        let expr = passed.expr;
        // Where the call is not reached the value does not matter, but a field that
        // needs one still needs a valid one: the hoisted guards pick a placeholder.
        if (arg.type.endsWith('!') && !arg.default && (passed.when || passed.unsure)) {
          const value = placeholderFor(this.linker.inputType(arg.type));
          const placeholder = value === undefined ? undefined : JSON.stringify(value);
          if (passed.unsure || placeholder === undefined) {
            this.problem(codes.unknownArgument,
              `"${prop}" of ${child.name} is a required field argument, but the call passing it only runs behind a condition the query ` +
              `cannot evaluate when it starts, so it may have no value then. Give "${prop}" a literal default, or pass a value that is always defined.`,
              site, { recipe: 'always-defined' });
            return undefined;
          }
          expr = `${passed.when} ? ${/^[\w$.?]+$/.test(expr) ? expr : `(${expr})`} : ${placeholder}`;
        }
        return variable(this.addVariable(passed.hint ?? arg.name, arg.type, expr, arg.default && printValue(arg.default)));
      }
      case 'slot': {
        const own = rootArgs.find((other) => sameArgument(other, 'value', arg.type, passed));
        if (own) return variable(own.name);
        if (root.kind === 'fragment' && this.linker.overflowing.has(root)) {
          this.problem(codes.tooManyPassedThrough,
            `"${passed.label}" is passed on as "${prop}" of ${child.name}, but ${root.name} passes more than ${MAX_PASSED_THROUGH} props on to the ` +
            'components it renders, which the query does not follow. Pass fewer parts of its props on, or render the component that reads it from the component that starts the query, and pass the value from there.',
            site, { recipe: 'pass-from-start' });
          return undefined;
        }
        const leaf = passed.defaults.at(-1)!;
        const reason = leaf.kind === 'dynamic'
          ? `its default value (${leaf.text}) is not a literal. Use a literal default, or compute the value in the component that starts the query`
          : 'it is not known when the query starts';
        this.problem(codes.unknownArgument, `"${passed.label}" is passed on as "${prop}" of ${child.name}, but ${reason}.`, site,
          { recipe: leaf.kind === 'dynamic' ? 'literal-default' : 'pass-literal-or-prop' });
        return undefined;
      }
      case 'ambient':
        return this.passedAmbient({ ...ambientDefaulted(passed.value, arg.defaults.at(-1)!), name: '', type: arg.type, hint: passed.value.hint || prop }, root);
      case 'unknown': {
        const at = { file: root.file, start: passed.start, end: passed.end };
        const what = `"${prop}" of ${child.name} is a field argument, so its value must be known when the query starts`;
        const messages = {
          late: `${what}, but "${passed.text}" is not: use values declared before ${START_QUERY}() runs, without calling functions or reading query data.`,
          throws: `${what}, but "${passed.text}" may throw where the query starts, and the guards around this call cannot keep it from running there. Compute the value with property reads only, guard the call with values known when the query starts (if, ?:, &&, ||, ??), or compute the value in the component that starts the query.`,
          written: `${what}, but "${passed.text}" is assigned to after it is declared, so the value the query starts with may not be the one passed here. Pass a value that is never reassigned or changed.`,
          local: `${what}, but ` + (passed.part ? `"${passed.part}" in "${passed.text}" is not` : `"${passed.text}" is not`) + '. Read the value in the child ' +
            'itself if every query can compute it there (a module-level const or signal, a context), pass a literal or one of this ' +
            `component's own props, or compute the value in the component that starts the query.`,
          definition: `${what}, but "${passed.text}" is not: this data comes from the definition "${passed.definition}", whose query starts with its argument ` +
            `and nothing else, not with this component's props or state. Make "${prop}" part of the argument ((query, { ..., ${prop} }) => ...), read the ` +
            `field with it in the definition, and pass it where the definition runs: startQuery(${passed.definition}, { ..., ${prop}: ${passed.text} }).`,
          spread: `${what}, but a spread attribute after it may override it. Pass "${prop}" after the spread.`,
          whole: `${what}, but it is not passed by name here: only the spread attribute could hold it, and the compiler does not see ` +
            `into a props object handed on as a whole. Destructure the props this component uses and pass "${prop}" by name ` +
            `(<${this.host.functionOf?.(child) ?? 'Child'} ${prop}={${prop}} />).`,
          computed: `${what}, but the computed key in "${passed.text}" after it may override it. Use a plain property name, or pass "${prop}" after it.`,
          opaque: `${what}, but the compiler cannot see what is passed as "${prop}" here. Call it directly with "${prop}" as a literal or a prop.`,
          default: `${what}, but nothing is passed for it here and the default that applies (${passed.text}) is not a literal. Pass "${prop}", or use a literal default.`,
        };
        // A reader of a live query: no component starts it, and only literals and module-level values are computed where it runs.
        const live = passed.reason === 'local' && passed.live &&
          `${what}, but "${passed.text}" is not known where ${passed.live} runs, outside any render: it computes the arguments its readers ` +
          `pass from literals and module-level signals and values only. Pass one of those: keep the value in a module-level signal, which ` +
          `${passed.live} then follows.`;
        // The data comes from a function of the module that starts the query (`const three = () => startQuery().todos(...)`):
        // what the component that calls it has is not known there.
        const helper = passed.reason === 'local' && !passed.live && passed.startsIn &&
          `${what}, but "${passed.part ?? passed.text}" is not: this data comes from a query that starts in "${passed.startsIn}", a function ` +
          `called here, and "${passed.part ?? passed.text}" is not known in "${passed.startsIn}". Start the query in this component ` +
          `(startQuery() in place of the call of "${passed.startsIn}"), where "${passed.part ?? passed.text}" is known, or pass a literal.`;
        const recipes = {
          late: 'declare-before', throws: 'guard-or-property-reads', written: 'never-reassigned', local: 'pass-literal-or-prop',
          definition: 'definition-argument', spread: 'pass-after-spread', whole: 'pass-by-name', computed: 'plain-key', opaque: 'call-directly', default: 'literal-default',
        } as const;
        this.problem(codes.unknownArgument, live || helper || messages[passed.reason], at,
          { recipe: live ? 'read-in-reader' : helper ? 'start-in-component' : recipes[passed.reason], ...(passed.reason === 'spread' && passed.fix ? { fix: { description: passed.fix.description, edits: [...passed.fix.edits] } } : {}) });
        return undefined;
      }
    }
  }

  /**
   * The keys of its own a spread is linked with: those of the site around it when it passes
   * that site's values on, else its own when its root's plan gives it some (see `KeyPlan`).
   */
  private keysOf(spread: SpreadNode, child: FragmentIR, root: RootIR, outer: Keys | undefined): Keys | undefined {
    if (outer && this.linker.forwards(spread, child, root)) return outer;
    const known = this.siteKeys.get(spread);
    if (known) return known;
    const plan = this.linker.plan(root.file);
    const renames = plan.keyed.get(spread);
    if (!renames) return undefined;
    const other = plan.against.get(spread);
    const keys: Keys = {
      renames,
      site: this.host.position(root.file, spread.start),
      id: JSON.stringify([...renames].sort(([a], [b]) => (a < b ? -1 : 1))),
      note: `own key of the site at ${this.host.position(root.file, spread.start)}` +
        (other ? `: ${other.field} is read on this object at ${this.host.position(root.file, other.start)}` : ''),
    };
    this.siteKeys.set(spread, keys);
    return keys;
  }

  /** Spreads of one fragment in one selection set must agree on its value arguments. */
  private checkConflict(
    seen: Map<string, { values: string; spread: SpreadNode; env: Env; root: RootIR }>,
    spread: SpreadNode,
    child: FragmentIR,
    env: Env,
    root: RootIR,
  ): void {
    const valueArgs = this.linker.argumentsOf(child).filter((arg) => arg.use === 'value');
    const values = valueArgs.map((arg) => `${propOf(arg)}: ${printed(env.get(arg.name)) || '(not passed)'}`).join(', ');
    const first = seen.get(child.name);
    if (!first) {
      seen.set(child.name, { values, spread, env, root });
      return;
    }
    if (first.values === values) return;
    // A value that is not known is reported as such (TACTIQL1012): not a conflict too.
    if (this.unknownBound.get(first.spread)?.size || this.unknownBound.get(spread)?.size) return;
    // The help names only the props that differ, as the source passes them.
    const differing = valueArgs.filter((arg) => printed(first.env.get(arg.name)) !== printed(env.get(arg.name)));
    const props = [...new Set(differing.map(propOf))].map((prop) => `"${prop}"`).join(', ');
    const [here, there] = [this.host.position(first.root.file, first.spread.start), this.host.position(root.file, spread.start)];
    const width = Math.max(here.length, there.length);
    const passedAt = (position: string, bound: Env) =>
      `  ${position.padEnd(width)}  ` + differing.map((arg) => `${propOf(arg)}: ${this.sourceOf(bound.get(arg.name))}`).join(', ');
    // The field it reads with them: in the child itself, or in a component the child renders.
    let read: FieldNode | undefined;
    walkSelectionSets(child.set, (set) => {
      for (const field of set.fields.values()) if (!read && this.linker.dependsOnArguments(field, child)) read = field;
    });
    const recipe = read
      ? this.liftRecipe(read.name, [
        { position: here, data: this.dataText(first.root, first.spread), args: substituteArguments(read.args, first.env) },
        { position: there, data: this.dataText(root, spread), args: substituteArguments(read.args, env) },
      ])
      : [];
    const name = this.linker.nameOf(child);
    const refusal = this.refusalOf(root, spread, first.root);
    const help = [
      ...recipe,
      `${recipe.length ? 'Or pass' : 'Pass'} ${name} the same ${props} in both places:`,
      passedAt(here, first.env),
      passedAt(there, env),
      read ? 'Or render one of them from a component that starts its own query.' : 'Or give one of them its own query: render it from a component that starts one.',
      ...(refusal ? [keyRecipeHelp(refusal.cause)] : []),
    ].join('\n');
    // What the child reads with them, as its source reads them (`comments({ first: comments })`).
    const reads = readsWith(child.set, differing);
    const component = child.name.split('_').at(-2) ?? child.name;
    this.problem(codes.argumentConflict,
      `${name} is given the same object at ${this.host.position(first.root.file, first.spread.start)} with ${first.values}, ` +
      `and here with ${values}` + (reads.length ? `, and ${component} reads ${reads.join(' and ')} with them` : '') +
      '. Both would read the same fields with different arguments' + this.refusalText(refusal) + '. ' +
      (read ? 'Read the field where both are rendered and pass the value, pass the same values, ' : 'Pass the same values, ') +
      'or move one of them to its own query.',
      { file: root.file, start: spread.start, end: spread.end },
      {
        related: [{ file: first.root.file, start: first.spread.start, end: first.spread.end, message: `first site of ${name}, with ${first.values}` }],
        help,
        recipe: read ? 'read-in-parent' : 'same-values',
      });
  }

  /** Whether a field's arguments use one of the env's arguments that was not known (see `unknownEnvs`). */
  private readsUnknown(field: FieldNode, env: Env | undefined): boolean {
    const missing = env && this.unknownEnvs.get(env);
    if (!missing) return false;
    const used = new Set<string>();
    for (const arg of field.args) collectVariables(arg.value, used);
    return [...used].some((name) => missing.has(name));
  }

  /** Why a site that collides did not get response keys of its own (see `KeyPlan`). */
  private refusalOf(root: RootIR, spread: SpreadNode | undefined, other?: RootIR): KeyRefusal | undefined {
    return (spread && this.linker.plan(root.file).refused.get(spread)) ?? this.apart(root, other);
  }

  /** That reason, as messages say it. */
  private refusalText(refusal: KeyRefusal | undefined): string {
    return refusal ? `, and this site cannot read under keys of its own: ${refusal.why}` : '';
  }

  /**
   * Two readers of one query's data (a definition's, a hook's), each a part of a component of
   * its own: keys of its own are planned between the sites of one root.
   */
  private apart(root: RootIR, other: RootIR | undefined): KeyRefusal | undefined {
    if (!other || other === root || root.kind !== 'fragment' || other.kind !== 'fragment' || !root.consumer) return undefined;
    const name = (fragment: FragmentIR) => this.linker.nameOf(fragment);
    return {
      cause: 'readers',
      why: `${name(root)} and ${name(other)} each read ${root.consumer}'s data, which one query fetches for both, ` +
        'and the compiler gives keys of their own only to the sites of one component',
    };
  }

  /** The expression a site passes the data as (`viewer`), for help that shows code. */
  private dataText(root: RootIR, spread: SpreadNode): string {
    const text = this.host.textOf?.(root.file, spread.start, spread.end) ?? '';
    return /^[\w$.?!]+$/.test(text) ? text : `(${text || 'data'})`;
  }

  /**
   * The fix that keeps both values when the read is in the component spread: read the field
   * where the sites are, once per site, and pass the value (`viewer.avatar({ size: 96 })`).
   */
  private liftRecipe(field: string, sites: readonly { position: string; data: string; args: readonly Argument[] }[]): string[] {
    const width = Math.max(...sites.map((site) => site.position.length));
    const call = (site: (typeof sites)[number]) =>
      `${site.data}.${field}(${site.args.length ? `{ ${site.args.map((arg) => `${arg.name}: ${this.sourceOf(arg.value)}`).join(', ')} }` : ''})`;
    return [
      `Read ${field} where both are rendered, once for each, and pass the value as a prop instead of the object (the child can still take the object for its other fields):`,
      ...sites.map((site) => `  ${site.position.padEnd(width)}  ${call(site)}`),
    ];
  }

  /**
   * A copy of a selection set with fragment arguments compiled away: `env` holds the
   * values of the root fragment's arguments. Spreads point at specializations of their
   * fragment, one per distinct set of argument values. Consumer fragments are merged
   * into `out` instead (see `isMerged`).
   */
  private inline(
    set: SelectionSet,
    root: RootIR,
    env: Env | undefined,
    stack: readonly string[],
    out = createSelectionSet(set.type),
    seen = new Map<string, { values: string; spread: SpreadNode; env: Env; root: RootIR }>(),
    merged = false,
    keys?: Keys,
  ): SelectionSet {
    for (const [original, field] of set.fields) {
      const include = resolveInclude(field.include, env);
      if (include === false) continue;
      const args = substituteArguments(field.args, env);
      // Under a site with keys of its own, a field whose key depends on the values passed has its alias there.
      const alias = keys && root.kind === 'fragment' && this.linker.dependsOnArguments(field, root) ? keys.renames.get(original) : undefined;
      const key = alias ?? original;
      const existing = out.fields.get(key);
      if (existing) {
        if (args.length < field.args.length && this.readsUnknown(field, env)) this.unknownFields.add(existing);
        this.mergeField(existing, { ...field, key, args, include }, root);
        if (field.set && existing.set) this.inline(field.set, root, env, [...stack, FIELD_STEP], existing.set, undefined, merged, keys);
        continue;
      }
      const node = { ...field, key, args, include, set: field.set && this.inline(field.set, root, env, [...stack, FIELD_STEP], undefined, undefined, merged, keys) };
      if (args.length < field.args.length && this.readsUnknown(field, env)) this.unknownFields.add(node);
      if (alias) node.note = keys!.note;
      if (merged) this.consumerFields.add(node);
      out.fields.set(key, node);
    }
    for (const [type, inner] of set.inline) {
      if (this.mayBe(out.type, type)) out.inline.set(type, this.inline(inner, root, env, stack, out.inline.get(type), undefined, false, keys));
    }

    for (const spread of bySite(set)) {
      // A part the first part already has all of: spread as one of it (`@defer` would cost a payload for nothing).
      const skipped = spread.defer !== undefined && !!this.skip?.has(spread.defer);
      const child = this.resolve(spread, stack, root);
      if (!child) continue;
      if (this.isMerged(spread, child, env, set.type)) {
        this.mergedNames.add(child.name);
        const roots = this.mergedRoots.get(child.name) ?? new Set<string>();
        this.mergedRoots.set(child.name, roots.add(root.name));
        const ambient = this.ambientEnv(child);
        if (ambient.size && !this.envs.has(child.name)) this.envs.set(child.name, { signature: '', env: ambient });
        this.inline(child.set, child, ambient, [...stack, child.name], this.mergeTarget(out, child), seen, true);
        continue;
      }
      // A fragment that selects nothing (a helper that hands its parameters back, `({ viewer, todos })`)
      // adds only what every selection prints anyway: left out, as the same object written in place.
      if (this.selectsNothing(child, new Set())) continue;
      this.printedNames.add(child.name);
      const args = this.linker.argumentsOf(child);
      const bindings = this.bindingsOf(spread, child, root);
      const childEnv = new Map<string, ArgValue | undefined>();
      for (const arg of args) {
        const bound = bindings.get(arg.name);
        childEnv.set(arg.name, (bound && substitute(bound, env)) ?? arg.default);
      }
      // Ambient values are the operation's own variables, whoever spreads the fragment.
      for (const [name, value] of this.ambientEnv(child)) childEnv.set(name, value);
      const unknown = new Set([...this.unknownBound.get(spread) ?? [], ...(env && this.unknownEnvs.get(env)) ?? []]);
      if (unknown.size) {
        // Missing here, or passed on from an argument missing around it.
        for (const arg of args) {
          const bound = bindings.get(arg.name);
          const used = new Set<string>();
          if (bound) collectVariables(bound, used);
          if ([...used].some((name) => unknown.has(name))) this.unknownBound.set(spread, (this.unknownBound.get(spread) ?? new Set()).add(arg.name));
        }
        const missing = this.unknownBound.get(spread);
        if (missing?.size) this.unknownEnvs.set(childEnv, missing);
      }
      // Fragments that spread each other on the same object: one flat selection there, not a spread of each.
      if (this.sameLevelCycle(child)) {
        this.inline(child.set, child, childEnv, [...stack, child.name], out, seen, merged, keys);
        continue;
      }
      const childKeys = this.keysOf(spread, child, root, keys);
      // A site with keys of its own reads under them: it cannot conflict with the other sites.
      if (!childKeys) this.checkConflict(seen, spread, child, childEnv, root);

      const include = resolveInclude(spread.include, env);
      if (include === false) continue;
      // Spreads get their final names once every specialization is known; until then
      // they carry an id that cannot clash with a fragment name.
      const signature = JSON.stringify(args.map((arg) => [arg.name, printed(childEnv.get(arg.name))]));
      const known = this.envs.get(child.name);
      if (known === undefined) this.envs.set(child.name, { signature, env: childEnv });
      else if (known && known.signature !== signature) this.envs.set(child.name, null);
      const id = `${child.name} ${signature}${childKeys ? ` ${childKeys.id}` : ''}`;
      let specialization = this.specializations.get(id);
      if (!specialization) {
        const fragment: FragmentIR = { ...child, arguments: [], set: createSelectionSet(child.on) };
        specialization = { child, signature, env: childEnv, fragment, uses: [], ...(childKeys ? { keys: childKeys } : {}) };
        this.specializations.set(id, specialization);
        fragment.set = this.inline(child.set, child, childEnv, [...stack, child.name], undefined, undefined, false, childKeys);
      }
      const node: SpreadNode = { ...spread, name: id, include, bindings: undefined, ...(skipped ? { defer: undefined } : {}) };
      if (childKeys) this.keyedNodes.add(node);
      this.originals.set(node, spread);
      this.spreadRoots.set(node, root);
      specialization.uses.push({ set: out, node });
      out.spreads.set(spreadKey(node), node);
    }
    return out;
  }

  /**
   * Whether a fragment spreads itself again on the same object, through fragments spread there (not under a field):
   * functions that hand each other the same object (`first(todo)` -> `second(todo)` -> `first(todo)`). Their fields are one
   * flat selection; a cycle through a field (a component rendering its own kind below) is TACTIQL2002 (see `resolve`).
   */
  private sameLevelCycle(fragment: FragmentIR): boolean {
    const known = this.sameLevel.get(fragment.name);
    if (known !== undefined) return known;
    const seen = new Set<string>();
    let found = false;
    const walk = (set: SelectionSet) => {
      for (const inner of set.inline.values()) walk(inner);
      for (const spread of set.spreads.values()) {
        if (found) return;
        if (spread.name === fragment.name) {
          found = true;
          return;
        }
        if (seen.has(spread.name)) continue;
        seen.add(spread.name);
        const child = this.host.fragmentOf(spread);
        if (child) walk(child.set);
      }
    };
    walk(fragment.set);
    this.sameLevel.set(fragment.name, found);
    return found;
  }

  /** Whether a fragment selects no field, at any depth of what it spreads, and takes no argument or value of its own. */
  private selectsNothing(fragment: FragmentIR, seen: Set<string>): boolean {
    const known = this.empty.get(fragment);
    if (known !== undefined) return known;
    if (seen.has(fragment.name)) return false;
    seen.add(fragment.name);
    const { set } = fragment;
    const empty = !set.fields.size && !set.inline.size && !fragment.ambient?.length && !this.linker.argumentsOf(fragment).length &&
      [...set.spreads.values()].every((spread) => {
        const child = this.host.fragmentOf(spread);
        return !!child && spread.include === undefined && this.selectsNothing(child, seen);
      });
    this.empty.set(fragment, empty);
    return empty;
  }

  /**
   * Whether a spread's fragment is merged into the set it is spread on rather than
   * printed: a consumer fragment, which is the compiler's own bookkeeping of what a
   * call reads of a function's query, not a component's, or what a callback reads of
   * the data it is called with, spread where it is called (on a set of its own type).
   * Spread unconditionally (the compiler spreads them so) and without arguments, its
   * fields land in the same response object either way. Merged, any number of callers
   * make one selection, and one that reads what is already selected leaves the document
   * as it is.
   */
  private isMerged(spread: SpreadNode, child: FragmentIR, env: Env | undefined, type: string): boolean {
    // (A part of the response is a spread: its fields come later.)
    if (spread.defer !== undefined) return false;
    const bookkeeping = child.consumer !== undefined || (spread.merge === true && child.on === type);
    return bookkeeping && resolveInclude(spread.include, env) === undefined && !this.linker.argumentsOf(child).length;
  }

  /**
   * The key fields of each type a part (`<Later>`, a spread with `@defer`) selects inline fragments
   * on, outside the part, where it is spread on a union or an interface without keys of its own
   * (`result { ... on Todo { id } ... on User { id } ...Result @defer }`): an object's keys come with
   * the first part. On a type with keys, `withKeys` (print.ts) selects them already.
   */
  private keysBeforeParts(root: SelectionSet, fragments: ReadonlyMap<string, FragmentIR>): void {
    const keysOf = (type: string) => this.host.keyFields?.(type) ?? [];
    // The types a set selects inline fragments on, through spreads that come with it.
    const typesOf = (set: SelectionSet, seen: ReadonlySet<string>, out: Set<string>): void => {
      for (const [type, inline] of set.inline) {
        out.add(type);
        typesOf(inline, seen, out);
      }
      for (const spread of set.spreads.values()) {
        const fragment = spread.defer === undefined && !seen.has(spread.name) ? fragments.get(spread.name) : undefined;
        if (!fragment) continue;
        out.add(fragment.on);
        typesOf(fragment.set, new Set([...seen, spread.name]), out);
      }
    };
    walkSelectionSets(root, (set) => {
      if (keysOf(set.type).length) return;
      for (const spread of set.spreads.values()) {
        const fragment = spread.defer !== undefined ? fragments.get(spread.name) : undefined;
        if (!fragment) continue;
        const types = new Set([fragment.on]);
        typesOf(fragment.set, new Set([spread.name]), types);
        for (const type of types) {
          const keys = type === set.type ? [] : keysOf(type);
          if (!keys.length) continue;
          let inline = set.inline.get(type);
          if (!inline) set.inline.set(type, (inline = { type, fields: new Map(), inline: new Map(), spreads: new Map() }));
          for (const key of keys) if (!inline.fields.has(key)) inline.fields.set(key, { key, name: key, args: [], set: undefined, cond: null });
        }
      }
    });
  }

  /**
   * Leaves out what a hook's caller reads when a fragment spread beside it already
   * selects it, always and with the same arguments: the response holds it either way,
   * and a caller that reads what the query fetches leaves the document as it is.
   * Only sets whose variables are the operation's are looked at, and only fragments
   * without arguments of their own cover.
   */
  private dropSelected(root: SelectionSet, fragments: ReadonlyMap<string, FragmentIR>): void {
    const selects = (set: SelectionSet, field: FieldNode, seen: Set<string>): boolean => {
      const own = set.fields.get(field.key);
      if (own && own.include === undefined && own.name === field.name && printArguments(own.args) === printArguments(field.args) &&
          (!field.set || (own.set && covers(own.set, field.set, seen)))) {
        return true;
      }
      return [...set.spreads.values()].some((spread) => {
        const fragment = spread.include === undefined && spread.defer === undefined && !seen.has(spread.name) ? fragments.get(spread.name) : undefined;
        if (!fragment || fragment.on !== set.type || fragment.arguments.length || spread.bindings?.length) return false;
        return selects(fragment.set, field, new Set([...seen, spread.name]));
      });
    };
    const covers = (set: SelectionSet, wanted: SelectionSet, seen: Set<string>): boolean =>
      !wanted.inline.size && !wanted.spreads.size && [...wanted.fields.values()].every((field) => selects(set, field, seen));
    walkSelectionSets(root, (set) => {
      for (const [key, field] of set.fields) {
        if (!this.consumerFields.has(field)) continue;
        const others = { ...set, fields: new Map([...set.fields].filter(([other]) => other !== key)) };
        if (selects(others, field, new Set())) set.fields.delete(key);
      }
    });
  }

  /** A field read again into a set that selects it: one selection, included whenever either is. */
  private mergeField(existing: FieldNode, field: FieldNode, root: RootIR): void {
    if (existing.name !== field.name || printArguments(existing.args) !== printArguments(field.args)) {
      this.problem(codes.argumentConflict,
        `${root.name} reads ${field.name}${printArguments(field.args)} where ${existing.name}${printArguments(existing.args)} is read under the ` +
        `same response key "${existing.key}": one would overwrite the other. Read one of them from its own query.`,
        { file: root.file, start: root.start, end: root.end }, {
          recipe: 'own-query',
          help: `Read ${existing.name}${printArguments(existing.args)} or ${field.name}${printArguments(field.args)} in a component that starts its own query.`,
        });
      return;
    }
    if (existing.include !== field.include) existing.include = undefined;
    existing.note ??= field.note;
  }

  /**
   * Names each specialization after its fragment and a hash of its argument values.
   * The hash is cut to 8 characters, longer where that is needed to tell two
   * specializations apart, so names never depend on the order fragments were linked in.
   */
  private nameSpecializations(): void {
    // A site with keys of its own is another specialization for the same values (unkeyed ones are named as before).
    const all = [...this.specializations.values()].map((specialization) =>
      ({ specialization, hash: hash(specialization.signature + (specialization.keys ? ` ${specialization.keys.id}` : '')) }));
    all.sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
    const taken = new Set([...this.fragments.keys()]);
    const named = new Map<Specialization, string>();
    for (const { specialization, hash: full } of all) {
      const { child } = specialization;
      if (!this.linker.argumentsOf(child).length) {
        named.set(specialization, child.name);
        continue;
      }
      const siblings = all.filter((other) => other.specialization.child === child && other.specialization !== specialization);
      let length = 8;
      const clashes = (name: string) =>
        taken.has(name) || siblings.some((other) => other.hash.slice(0, length) === full.slice(0, length));
      while (length < full.length && clashes(`${child.name}_${full.slice(0, length)}`)) length++;
      const name = `${child.name}_${full.slice(0, length)}`;
      taken.add(name);
      named.set(specialization, name);
    }

    const sets = new Set<SelectionSet>();
    for (const [specialization, name] of named) {
      specialization.fragment.name = name;
      this.specializedFrom.set(name, specialization.child.name);
      this.inlineFragments.set(name, specialization.fragment);
      for (const { set, node } of specialization.uses) {
        node.name = name;
        sets.add(set);
      }
    }
    for (const set of sets) {
      const spreads = [...set.spreads.values()];
      set.spreads.clear();
      for (const node of spreads) set.spreads.set(spreadKey(node), node);
    }
  }

  /**
   * Fields of one response object must agree on their arguments, however they got
   * there: two wrappers can pass different values to the same child fragment. Each
   * root's selections are checked, comparing what came through different spreads of
   * that root (what came through one spread is checked in that fragment).
   */
  private checkMerged(inlineSet: SelectionSet): void {
    const memo = new Map<SelectionSet, Flat>();
    const roots: [SelectionSet, RootIR][] = [[inlineSet, this.operation]];
    for (const specialization of this.specializations.values()) roots.push([specialization.fragment.set, specialization.child]);
    for (const [set, root] of roots) {
      visitObjects([{ set, via: undefined }], this.inlineFragments, memo, (object) => {
        for (const list of object.fields.values()) this.checkField(list, root);
      });
    }
  }

  private checkField(list: readonly ReachedField[], root: RootIR): void {
    const printedArgs = (reached: ReachedField) => printArguments(reached.field.args);
    const origin = (via: SpreadNode | undefined) => via && this.specializedFrom.get(via.name);
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const [a, b] = [list[i]!, list[j]!];
        if (a.via === b.via || printedArgs(a) === printedArgs(b) || this.exclusive(a.parent, b.parent)) continue;
        if (this.unknownFields.has(a.field) || this.unknownFields.has(b.field)) continue;
        // Spreads of one fragment side by side are reported by `checkConflict` (which leaves out those with keys of their own).
        if (origin(a.via) !== undefined && origin(a.via) === origin(b.via) && !this.keyedNodes.has(a.via!) && !this.keyedNodes.has(b.via!)) continue;
        const [first, second] = (a.via?.start ?? -1) <= (b.via?.start ?? -1) ? [a, b] : [b, a];
        // The component a spread is of, as the source names it.
        const label = (via: SpreadNode) => {
          const original = this.originals.get(via);
          const fragment = original && this.host.fragmentOf(original);
          return fragment ? this.linker.nameOf(fragment) : origin(via) ?? via.name;
        };
        const describe = (reached: ReachedField) =>
          reached.via
            ? `through ${label(reached.via)} (${this.host.position(root.file, reached.via.start)})`
            : `by ${root.name} itself`;
        const field = `${first.field.name}${printedArgs(first)}`;
        const other = `${second.field.name}${printedArgs(second)}`;
        const read = (reached: ReachedField, text: string) =>
          `  ${text} ${reached.via ? `through ${label(reached.via)}, at ${this.host.position(root.file, reached.via.start)}` : `in ${root.name} itself`}`;
        const where = this.variablesOf([...first.field.args, ...second.field.args]);
        // Read in the components spread here (not deeper): they can be handed the value instead.
        const direct = [first, second].every((reached) => !reached.via || this.readsDirectly(reached));
        const lift = direct && [first, second].every((reached) => reached.via && this.originals.has(reached.via))
          ? this.liftRecipe(first.field.name, [first, second].map((reached) => ({
            position: this.host.position(root.file, reached.via!.start),
            data: this.dataText(root, this.originals.get(reached.via!)!),
            args: reached.field.args,
          })))
          : [];
        const help = [
          ...lift,
          `${lift.length ? 'Or read' : 'Read'} ${first.field.name} with the same arguments on both paths:`,
          read(first, field),
          read(second, other),
          ...(where.length ? [`  where ${where.join(', ')}`] : []),
          direct ? 'Or move one of them to a component that starts its own query.' : 'Or give one of them its own query: render it from a component that starts one.',
        ];
        const refusal = second.via ? this.refusalOf(this.spreadRoots.get(second.via) ?? root, this.originals.get(second.via)) : undefined;
        if (refusal) help.push(keyRecipeHelp(refusal.cause));
        this.problem(codes.argumentConflict,
          `The same object gets ${field} ${describe(first)} and ${other} ${describe(second)}: one field cannot be read with ` +
          `two sets of arguments${this.refusalText(refusal)}. Pass the same values, or move one of them to its own query.`,
          second.via && { file: root.file, start: second.via.start, end: second.via.end },
          { related: first.via && [{ file: root.file, start: first.via.start, end: first.via.end, message: `the other read: ${field}` }], help: help.join('\n'), recipe: 'same-values' });
        return;
      }
    }
  }

  /** Whether a field reached through a spread is read by the spread's own component, not one it renders. */
  private readsDirectly(reached: ReachedField): boolean {
    const fragment = reached.via && this.inlineFragments.get(reached.via.name);
    if (!fragment) return false;
    let found = false;
    walkSelectionSets(fragment.set, (set) => {
      for (const field of set.fields.values()) if (field === reached.field) found = true;
    });
    return found;
  }

  /**
   * Where a merged consumer fragment's fields go: into the set itself, or, when the
   * fragment is on a narrower type than the set (a context of `User` provided a search
   * result narrowed to one, `result.__typename === 'User' && <Person value={result}>`),
   * under `... on User`, as a fragment spread there would apply.
   */
  private mergeTarget(out: SelectionSet, child: FragmentIR): SelectionSet {
    if (child.on === out.type || !this.mayBe(out.type, child.on)) return out;
    const possible = (name: string) => {
      const type = this.host.schema.getType(name);
      return isAbstractType(type) ? this.host.schema.getPossibleTypes(type).map((object) => object.name) : [name];
    };
    const covered = new Set(possible(child.on));
    if (possible(out.type).every((name) => covered.has(name))) return out;
    let inline = out.inline.get(child.on);
    if (!inline) out.inline.set(child.on, (inline = createSelectionSet(child.on)));
    return inline;
  }

  /**
   * Whether an object of type `a` may be of type `b`. A consumer fragment merged into the
   * selection of one root holds what readers read under every type its definition returns
   * (`[query.todo(...), query.viewer]`, `mine ? query.todo(...) : query.viewer`): the
   * inline fragments of the other types can never match there, and are left out.
   */
  private mayBe(a: string, b: string): boolean {
    if (a === b) return true;
    const possible = (name: string) => {
      const type = this.host.schema.getType(name);
      return isAbstractType(type) ? this.host.schema.getPossibleTypes(type).map((object) => object.name) : [name];
    };
    const of = new Set(possible(a));
    return possible(b).some((name) => of.has(name));
  }

  /** Two object types never describe the same object. */
  private exclusive(a: string, b: string): boolean {
    if (a === b) return false;
    const [typeA, typeB] = [this.host.schema.getType(a), this.host.schema.getType(b)];
    return isObjectType(typeA) && isObjectType(typeB);
  }

  /**
   * A copy of a selection set for the RFC syntax: spreads carry their arguments and
   * every fragment is printed once. Which arguments each fragment declares is settled
   * by `widenNative`, once guards that cannot be passed as they are have widened.
   */
  private native(set: SelectionSet, root: RootIR, stack: readonly string[], out = createSelectionSet(set.type), merged = false): SelectionSet {
    // Ambient values are operation variables, never fragment arguments.
    const ambient = root.kind === 'fragment' && root.ambient?.length ? this.ambientEnv(root) : undefined;
    for (const [key, original] of set.fields) {
      const include = resolveInclude(original.include, ambient);
      const field = ambient ? { ...original, args: substituteArguments(original.args, ambient), include: include === false ? undefined : include } : original;
      const existing = out.fields.get(key);
      if (existing) {
        this.mergeField(existing, field, root);
        if (field.set && existing.set) this.native(field.set, root, [...stack, FIELD_STEP], existing.set, merged);
        continue;
      }
      const node = { ...field, set: field.set && this.native(field.set, root, [...stack, FIELD_STEP], undefined, merged) };
      if (merged) this.consumerFields.add(node);
      out.fields.set(key, node);
    }
    for (const [type, inner] of set.inline) {
      if (this.mayBe(out.type, type)) out.inline.set(type, this.native(inner, root, stack, out.inline.get(type)));
    }

    for (const spread of bySite(set)) {
      // A part the first part already has all of: spread as one of it (`@defer` would cost a payload for nothing).
      const skipped = spread.defer !== undefined && !!this.skip?.has(spread.defer);
      const child = this.resolve(spread, stack, root);
      if (!child) continue;
      if (this.isMerged(spread, child, undefined, set.type)) {
        this.native(child.set, child, [...stack, child.name], this.mergeTarget(out, child), true);
        continue;
      }
      // Fragments that spread each other on the same object: one flat selection there (see `inline`).
      if (this.sameLevelCycle(child)) {
        this.native(child.set, child, [...stack, child.name], out, merged);
        continue;
      }
      const bindings = this.bindingsOf(spread, child, root);
      const args: Argument[] = [];
      for (const arg of this.linker.argumentsOf(child)) {
        const value = bindings.get(arg.name);
        if (value) args.push({ name: arg.name, value });
      }
      const include = resolveInclude(spread.include, ambient);
      const node: SpreadNode = { ...spread, include: include === false ? undefined : include, bindings: args, ...(skipped ? { defer: undefined } : {}) };
      if (skipped && [...out.spreads.values()].some((other) => other.name === node.name && other.defer === undefined && other.include === node.include &&
        JSON.stringify(other.bindings?.map((binding) => [binding.name, printed(binding.value)])) === JSON.stringify(args.map((binding) => [binding.name, printed(binding.value)])))) continue;
      this.spreadRoots.set(node, root);
      this.nativeOrigins.set(node, { spread, child });
      out.spreads.set(`${spreadKey(node)} ${out.spreads.size}`, node);
      if (!this.nativeFragments.has(child.name)) {
        const copy: FragmentIR = { ...child, arguments: [], set: createSelectionSet(child.on) };
        this.nativeFragments.set(child.name, copy);
        copy.set = this.native(child.set, child, [...stack, child.name]);
      }
    }
    return out;
  }

  /**
   * GraphQL rejects one fragment reaching one object through spreads whose arguments
   * differ, or read variables of the fragments around them (which it cannot compare),
   * wherever those spreads are. Guard arguments that do so widen to \`true\` in every
   * such spread, until none does; values that differ are reported by \`checkMerged\`.
   * Then each fragment declares the arguments its body still uses, and spreads pass
   * only those.
   */
  private widenNative(nativeSet: SelectionSet): void {
    const memo = new Map<SelectionSet, Flat>();
    const local = (node: SpreadNode, value: ArgValue) => {
      if (this.spreadRoots.get(node)?.kind !== 'fragment') return false;
      const used = new Set<string>();
      collectVariables(value, used);
      return used.size > 0;
    };
    for (let changed = true; changed; ) {
      changed = false;
      visitObjects([{ set: nativeSet, via: undefined }], this.nativeFragments, memo, (object) => {
        const byFragment = new Map<string, SpreadNode[]>();
        for (const { node } of object.spreads) {
          const list = byFragment.get(node.name) ?? [];
          if (!list.includes(node)) list.push(node);
          byFragment.set(node.name, list);
        }
        for (const [name, nodes] of byFragment) {
          if (nodes.length < 2) continue;
          const child = this.fragments.get(name);
          if (!child) continue;
          for (const arg of this.linker.argumentsOf(child)) {
            if (arg.use === 'value') continue;
            const values = nodes.map((node) => node.bindings?.find((binding) => binding.name === arg.name)?.value);
            const texts = new Set(values.map(printed));
            // The same variable of the same fragment is the same value; of two, it may not be.
            const scoped = nodes.some((node, index) => values[index] !== undefined && local(node, values[index]!)) &&
              new Set(nodes.map((node) => this.spreadRoots.get(node))).size > 1;
            if (texts.size < 2 && !scoped) continue;
            for (const node of nodes) {
              const others = (node.bindings ?? []).filter((binding) => binding.name !== arg.name);
              const current = node.bindings?.find((binding) => binding.name === arg.name);
              if (current?.value.kind === 'constant' && current.value.text === 'true') continue;
              node.bindings = [...others, { name: arg.name, value: TRUE }].sort((x, y) => (x.name < y.name ? -1 : x.name > y.name ? 1 : 0));
              changed = true;
            }
          }
        }
      });
    }

    this.specializeNative(nativeSet);

    // A guard widened can leave an argument a fragment passes on unused, and GraphQL
    // rejects unused variables: declare only what the body uses, until that settles.
    // Specializations are the inline document's, which has no fragment arguments.
    const copies = [...this.nativeFragments].filter(([name]) => !this.nativeInlined.has(name));
    const sets: SelectionSet[] = [nativeSet, ...copies.map(([, fragment]) => fragment.set)];
    for (let changed = true; changed; ) {
      changed = false;
      for (const [name, copy] of copies) {
        const used = usedVariables(copy.set);
        const declared = this.linker.argumentsOf(this.fragments.get(name)!).filter((arg) => used.has(arg.name));
        if (declared.length !== copy.arguments.length) changed = true;
        copy.arguments = declared;
      }
      for (const set of sets) {
        walkSelectionSets(set, (inner) => {
          for (const node of inner.spreads.values()) {
            if (this.nativeInlined.has(node.name)) continue;
            const declared = new Set(this.nativeFragments.get(node.name)?.arguments.map((arg) => arg.name));
            const kept = (node.bindings ?? []).filter((binding) => declared.has(binding.name));
            if (kept.length !== node.bindings?.length) {
              node.bindings = kept;
              changed = true;
            }
          }
        });
      }
    }
    // Spreads that now print the same are one.
    for (const set of sets) {
      walkSelectionSets(set, (inner) => {
        const nodes = [...inner.spreads.values()];
        inner.spreads.clear();
        for (const node of nodes) inner.spreads.set(spreadKey(node) + printArguments(node.bindings ?? []), node);
      });
    }
  }
  /**
   * GraphQL compares the arguments of a field, or of a fragment's spreads, that meet in
   * one response object as text, and cannot compare variables of different fragments:
   * `...Child(first: $n)` next to a `...Wrapper(first: $n)` that spreads
   * `...Child(first: $first)` is rejected, although both are `$n`. Values cannot widen
   * like guards, so where they meet like that, the spreads of the operation they came
   * through use the inline document's specializations instead, whose values
   * `checkMerged` has found to agree, until nothing meets like that any more.
   */
  private specializeNative(nativeSet: SelectionSet): void {
    if (this.problems.size) return;
    // A site with keys of its own is in the inline document only (GraphQL rejects one fragment
    // spread on one object with different arguments): the operation's spreads that lead to one use it.
    walkSelectionSets(nativeSet, (inner) => {
      for (const node of [...inner.spreads.values()]) {
        const origin = this.nativeOrigins.get(node);
        if (origin && (this.siteKeys.has(origin.spread) || this.containsKeys(origin.child, new Set()))) this.specializeSpread(node);
      }
    });
    for (let changed = true; changed; ) {
      changed = false;
      const owners = this.nativeOwners(nativeSet);
      const local = (node: FieldNode | SpreadNode, args: readonly Argument[]) => {
        const owner = owners.get(node);
        if (owner === undefined || this.nativeInlined.has(owner)) return false;
        const names = new Set(this.linker.argumentsOf(this.fragments.get(owner)!).map((arg) => arg.name));
        const used = new Set<string>();
        for (const arg of args) collectVariables(arg.value, used);
        return [...used].some((name) => names.has(name));
      };
      const conflict = (a: FieldNode | SpreadNode, aArgs: readonly Argument[], b: FieldNode | SpreadNode, bArgs: readonly Argument[]) =>
        printArguments(aArgs) !== printArguments(bArgs) || ((local(a, aArgs) || local(b, bArgs)) && owners.get(a) !== owners.get(b));

      const replace = new Set<SpreadNode>();
      visitObjects([{ set: nativeSet, via: undefined }], this.nativeFragments, new Map(), (object) => {
        for (const list of object.fields.values()) {
          for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
              const [a, b] = [list[i]!, list[j]!];
              if (this.exclusive(a.parent, b.parent) || !conflict(a.field, a.field.args, b.field, b.field.args)) continue;
              if (a.via) replace.add(a.via);
              if (b.via) replace.add(b.via);
            }
          }
        }
        const byFragment = new Map<string, { node: SpreadNode; via: SpreadNode | undefined }[]>();
        for (const entry of object.spreads) {
          const list = byFragment.get(entry.node.name) ?? [];
          if (!list.some((other) => other.node === entry.node)) list.push(entry);
          byFragment.set(entry.node.name, list);
        }
        for (const list of byFragment.values()) {
          for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
              const [a, b] = [list[i]!, list[j]!];
              if (!conflict(a.node, a.node.bindings ?? [], b.node, b.node.bindings ?? [])) continue;
              replace.add(a.via ?? a.node);
              replace.add(b.via ?? b.node);
            }
          }
        }
      });
      for (const node of replace) if (this.specializeSpread(node)) changed = true;
    }
  }

  /** Whether a fragment spreads, at any depth, a site with keys of its own. */
  private containsKeys(fragment: FragmentIR, seen: Set<FragmentIR>): boolean {
    if (seen.has(fragment)) return false;
    seen.add(fragment);
    let found = false;
    walkSelectionSets(fragment.set, (set) => {
      for (const spread of set.spreads.values()) {
        if (found) return;
        const child = this.host.fragmentOf(spread);
        found = this.siteKeys.has(spread) || (!!child && this.containsKeys(child, seen));
      }
    });
    return found;
  }

  /** The fragment of the native document each field and spread is written in; `undefined` for the operation. */
  private nativeOwners(nativeSet: SelectionSet): Map<FieldNode | SpreadNode, string | undefined> {
    const owners = new Map<FieldNode | SpreadNode, string | undefined>();
    const own = (set: SelectionSet, owner: string | undefined) =>
      walkSelectionSets(set, (inner) => {
        for (const field of inner.fields.values()) owners.set(field, owner);
        for (const node of inner.spreads.values()) owners.set(node, owner);
      });
    own(nativeSet, undefined);
    for (const [name, fragment] of this.nativeFragments) own(fragment.set, name);
    return owners;
  }

  /**
   * Points a spread of the operation (in the native document) at the specialization the
   * inline document has for it, which brings in the specializations it spreads. A
   * fragment without arguments has one specialization under its own name: its body
   * replaces the native one, which, without arguments, selects the same.
   */
  private specializeSpread(node: SpreadNode): boolean {
    const origin = this.nativeOrigins.get(node);
    if (!origin) return false;
    const { spread, child } = origin;
    const bindings = this.bindings.get(spread)!;
    const args = this.linker.argumentsOf(child);
    const signature = JSON.stringify(args.map((arg) => [arg.name, printed(bindings.get(arg.name) ?? arg.default)]));
    const keys = this.siteKeys.get(spread);
    const specialization = this.specializations.get(`${child.name} ${signature}${keys ? ` ${keys.id}` : ''}`);
    if (!specialization) return false;
    this.nativeOrigins.delete(node);
    node.name = specialization.fragment.name;
    node.bindings = undefined;
    this.useInlined(specialization.fragment);
    return true;
  }

  private useInlined(fragment: FragmentIR): void {
    if (this.nativeFragments.get(fragment.name) === fragment) return;
    this.nativeFragments.set(fragment.name, fragment);
    this.nativeInlined.add(fragment.name);
    walkSelectionSets(fragment.set, (inner) => {
      for (const node of inner.spreads.values()) {
        const inlined = this.inlineFragments.get(node.name);
        if (inlined) this.useInlined(inlined);
      }
    });
  }

  /** Leaves out the fragments the native document no longer spreads: GraphQL rejects unused ones. */
  private pruneNative(nativeSet: SelectionSet): void {
    const reached = new Set<string>();
    const visit = (set: SelectionSet) =>
      walkSelectionSets(set, (inner) => {
        for (const node of inner.spreads.values()) {
          if (reached.has(node.name)) continue;
          reached.add(node.name);
          const fragment = this.nativeFragments.get(node.name);
          if (fragment) visit(fragment.set);
        }
      });
    visit(nativeSet);
    for (const name of [...this.nativeFragments.keys()]) {
      if (reached.has(name)) continue;
      this.nativeFragments.delete(name);
      this.nativeInlined.delete(name);
    }
  }
}

/** Whether an argument value can be sent again: literals and the operation's own variables. */
function replayable(value: ArgValue, variables: ReadonlySet<string>): boolean {
  switch (value.kind) {
    case 'constant': return true;
    case 'variable': return variables.has(value.name);
    case 'list': return value.items.every((item) => replayable(item, variables));
    case 'object': return value.fields.every((field) => replayable(field.value, variables));
  }
}

/** An argument value with its variables renamed. */
function renameIn(value: ArgValue, rename: (name: string) => string): ArgValue {
  switch (value.kind) {
    case 'constant': return value;
    case 'variable': return { kind: 'variable', name: rename(value.name) };
    case 'list': return { kind: 'list', items: value.items.map((item) => renameIn(item, rename)) };
    case 'object': return { kind: 'object', fields: value.fields.map((field) => ({ name: field.name, value: renameIn(field.value, rename) })) };
  }
}

/** A deep copy of a selection set (its fields' sets copied too; spreads shared). */
function cloneSet(set: SelectionSet): SelectionSet {
  return {
    type: set.type,
    fields: new Map([...set.fields].map(([key, field]) => [key, { ...field, set: field.set && cloneSet(field.set) }])),
    inline: new Map([...set.inline].map(([type, inner]) => [type, cloneSet(inner)])),
    spreads: new Map(set.spreads),
  };
}
