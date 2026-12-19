/**
 * Layer 14 of the chain listed at the top of analyze.ts, the section "Provenance, for
 * `tactiql why`" of a module's analysis: what `tactiql why` and the editor ask of a read: where
 * it lands, what it was given, the reads of a module or a range, and the checks of the
 * generated module's API methods. What it calls further up the chain is declared as abstract
 * members in the layers below, or here when no other layer calls it.
 */
import { getNamedType, getNullableType, isListType, type GraphQLInputType } from 'graphql';
import type { Entry, LineCall, Lost, ReadProvenance, StructuralSelection } from './analysis-results.ts';
import type { Callback, CallLike, FnNode, Value } from './analysis-types.ts';
import { pathText, responsePath, within } from './analyze-functions.ts';
import { LOSS_CAUSES } from './analyze-messages.ts';
import { ArgumentSites } from './argument-sites.ts';
import type { Ast, Sync } from './backend.ts';
import { LIVE } from './codegen.ts';
import { codes, type Diagnostic } from './diagnostics.ts';
import type { FragmentIR, OperationIR, RootIR, SelectionSet, VariableDef } from './ir.ts';
import { keyOf, same } from './node-keys.ts';
import { isRequiredInput } from './schema-defaults.ts';

/** Identities of a symbol's declarations, comparable between modules of one program. */
const declarationKeys = (symbol: Sync.Symbol): string[] =>
  symbol.declarations.map((declaration) => `${declaration.path}:${declaration.index}`);

export abstract class Provenance extends ArgumentSites {
  /** Declarations holding a method taken off `connect(client)`, reported as TACTIQL1120. */
  protected takenMethods = new Set<string>();
  protected provenance = new Map<string, ReadProvenance>();
  /** Fields selected for structural types this module passes schema data to, for `why`. */
  readonly structural: StructuralSelection[] = [];

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** For a function literal handed to a call, where its parameters get their schema data. A callee declared outside the project cannot make up schema data, so it can only pass what it was given: the receiver (`todos` in `todos.map(cb)`) and, for parameters it must be inferring, the other inputs. A project function can get data from anywhere, unless its declared signature makes the callback's parameter a type parameter (`<T>(items: T[], render: (item: T) => ...)`): then the data must come from what is passed alongside the callback. Undefined when the function is not such a callback or gets no schema data (in `FragmentOwners`). */
  protected abstract callbackOf(fn: FnNode): Callback | undefined;
  /** The text of what a call or a tagged template calls (in `FragmentOwners`). */
  protected abstract calleeText(node: CallLike): string;
  /** The fragments a function owns, one per parameter slot that receives schema data (in `FragmentOwners`). */
  abstract entryOf(fn: FnNode): Entry | undefined;
  /** The state of a `useState` set and read in one component (`const [selected, setSelected] = useState<Todo | null>(null)`, then `setSelected(todo)`): one more name for the data it is given, like `cond ? a : b`. Every value it gets is seen (`boundValues`): the initial one, what a lazy initializer returns, each call of the setter and what each updater returns (`previous`, the state as it was, adds nothing). Each is null or undefined, an empty list, or data the compiler traces; the setter is only called, never handed on. A read through it is selected whatever its conditions (late): the state may hold an object of an earlier render's result, fetched under that render's conditions. Undefined for anything else, which stays the diagnostic of state that keeps data across renders (in `BindingWrites`). */
  protected abstract heldState(element: Ast.BindingElement): Value | undefined;
  /** A call of a function declared outside the project's own code (a library, a `.d.ts`) (in `FragmentSpreads`). */
  protected abstract isExternalCall(call: Ast.CallExpression): boolean;
  /** Whether values of a type are records keyed by strings or numbers (`Record<string, Todo[]>`), not lists, collections or schema objects (in `BindingWrites`). */
  protected abstract isRecordType(type: Sync.Type): boolean;
  /** An identifier that names a value where it stands: not a property name, a key or a label. */
  protected abstract isValueReference(node: Ast.Node): boolean;
  /** `node` as the place data is lost, with what kind of expression loses it (in `Resolution`). */
  protected abstract lostAt(node: Ast.Node): Lost;
  /** Analyses the module once: what it reads, the operations and fragments it makes, and the checks on them. */
  abstract run(): this;
  /** The state whose setter a function is handed to as an update (`setSelected((previous) => ...)`): the element that declares it, for its first parameter. Undefined otherwise (in `BindingWrites`). */
  protected abstract updatedState(fn: FnNode): Ast.BindingElement | undefined;

  // ---------------------------------------------------------------------------
  // Provenance, for `tactiql why`
  // ---------------------------------------------------------------------------

  private provenanceOf(read: Ast.Node): ReadProvenance {
    const key = keyOf(read);
    let entry = this.provenance.get(key);
    if (!entry) {
      const start = read.getStart(this.sourceFile);
      entry = { start, end: read.end, at: this.nameStart(read) ?? start, callEnd: this.callOf(read)?.end, field: undefined, lands: [] };
      this.provenance.set(key, entry);
    }
    return entry;
  }

  /** Where the name of a property read starts: `name` in `user.name`, `"name"` in `user["name"]`. */
  private nameStart(read: Ast.Node): number | undefined {
    const k = this.kind;
    if (read.kind === k.PropertyAccessExpression) return (read as Ast.PropertyAccessExpression).name.getStart(this.sourceFile);
    if (read.kind === k.ElementAccessExpression) return (read as Ast.ElementAccessExpression).argumentExpression.getStart(this.sourceFile);
    if (read.kind === k.BindingElement) {
      const binding = read as Ast.BindingElement;
      return (binding.propertyName ?? binding.name)?.getStart(this.sourceFile);
    }
    return undefined;
  }

  protected recordRead(read: Ast.Node, land: ReadProvenance['lands'][number], structural?: Sync.Symbol): void {
    const entry = this.provenanceOf(read);
    if (structural) {
      land.structural = true;
      const seen = this.structural.some((other) => other.start === entry.start && other.end === entry.end && other.set === land.set && other.key === land.key);
      if (!seen) this.structural.push({
        declarations: declarationKeys(structural),
        start: entry.start,
        end: entry.end,
        field: land.field,
        root: land.root,
        set: land.set,
        key: land.key,
      });
    } else {
      entry.field ??= land.field;
    }
    if (!entry.lands.some((other) => other.set === land.set && other.key === land.key)) entry.lands.push(land);
  }

  protected recordUntraced(read: Ast.Node, field: string, lost: Ast.Node, at?: Lost): void {
    const entry = this.provenanceOf(read);
    entry.field ??= field;
    entry.untraced = { start: lost.getStart(this.sourceFile), end: lost.end, text: this.text(lost) };
    if (at) entry.untraced.lost = { file: at.file, start: at.start, end: at.end, text: at.text };
  }

  /**
   * The innermost read of schema data around an offset of this module. A position in
   * the argument list of a called read (`avatar({ size: 48 })`) means that read.
   */
  /**
   * The state of a `useState` that a read at this span is made through, when the compiler
   * follows it (`selected.author.name`, an update's `previous.id`; see `heldState`): its name
   * and where it is declared. For `tactiql why` and the snapshot's `#@` lines.
   */
  stateOf(start: number, end: number): { name: string; start: number } | undefined {
    const k = this.kind;
    let node = this.nodeAt(start, end);
    while (node && (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.CallExpression ||
        node.kind === k.NonNullExpression || node.kind === k.ParenthesizedExpression)) {
      node = (node as Ast.PropertyAccessExpression).expression;
    }
    if (node?.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (declaration?.getSourceFile() !== this.sourceFile) return undefined;
    const element = declaration?.kind === k.Parameter && this.isFnNode(declaration.parent) && same((declaration.parent as FnNode).parameters[0], declaration)
      ? this.updatedState(declaration.parent as FnNode)
      : declaration?.kind === k.BindingElement && declaration.parent.kind === k.ArrayBindingPattern ? declaration as Ast.BindingElement : undefined;
    if (!element || element.name?.kind !== k.Identifier || !this.heldState(element)) return undefined;
    return { name: (element.name as Ast.Identifier).text, start: element.getStart(this.sourceFile) };
  }

  /** The reads that landed in a root of this module, for checks across modules (see test-reads.ts). */
  readsOf(root: RootIR): ReadProvenance[] {
    this.run();
    return [...this.provenance.values()].filter((entry) => entry.lands.some((land) => land.root === root));
  }

  readAt(offset: number): ReadProvenance | undefined {
    let best: ReadProvenance | undefined;
    const size = (entry: ReadProvenance) => (entry.callEnd ?? entry.end) - entry.start;
    for (const entry of this.provenance.values()) {
      if (offset < entry.start || offset > (entry.callEnd ?? entry.end)) continue;
      if (!best || size(entry) < size(best)) best = entry;
    }
    return best;
  }

  /**
   * For a read the compiler cannot follow (`ReadProvenance.untraced`), which lands nowhere: the schema types of what it
   * reads from, whose field it would select (reads.ts, `readAt`). The type of the receiver (`x` in `x.text`), or of the
   * pattern a destructured name is taken from. Asked once per such read, on demand.
   */
  /**
   * The schema types the value at a range of this module carries (itself, or what a list or other container of it
   * holds): what a place the compiler does not follow, such as data handed to a library typed any (TACTIQL1352), may
   * read the fields of (`tactiql usage`). Asked once per such place, on demand.
   */
  carriedTypesAt(start: number, end: number): readonly string[] {
    const node = this.nodeAt(start, end);
    return node ? this.facts.carried(this.withoutNullish(this.typeAt(node))) : [];
  }

  untracedTypes(start: number, end: number): readonly string[] {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found || node.end < start || node.pos > end) return;
      if ((node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.BindingElement) &&
          node.end === end && node.getStart(this.sourceFile) === start) {
        found = node;
        return;
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    if (!found) return [];
    const from = found.kind === k.BindingElement ? found.parent : (found as Ast.PropertyAccessExpression | Ast.ElementAccessExpression).expression;
    return this.facts.direct(this.withoutNullish(this.typeAt(from)));
  }

  /**
   * `Pick<Todo, 'id' | 'text'>` for a schema type: a type naming a few of its fields,
   * for messages that suggest declaring only what a callback reads.
   */
  protected pickHint(typename: string | undefined): string {
    if (!typename) return 'a type that names only those fields';
    const type = this.schema.type(typename);
    const fields = type && 'getFields' in type ? Object.values(type.getFields()).filter((field) => !field.args.length).map((field) => field.name) : [];
    const picked = [...(fields.includes('id') ? ['id'] : []), ...fields.filter((name) => name !== 'id')].slice(0, 2);
    return picked.length ? `Pick<${typename}, ${picked.map((name) => `'${name}'`).join(' | ')}>` : typename;
  }

  /**
   * Who a fragment of this module belongs to, for `print`: the function whose reads it
   * holds and, for a consumer fragment, the function whose query it is read from. For a
   * function literal handed to a project function that calls it, that function and the
   * parameter it is passed as (`calledBy`), and the named function it is written in.
   */
  /**
   * What a definition's variable is computed from besides its argument: the declarations
   * (file and position) of the names its expression reads that are declared outside the
   * definition's function, module constants and imports. Two definitions whose
   * expressions read alike are the same query only when these are the same too: `size`
   * in two modules is two constants. A variable whose expression is not at hand (a
   * condition) and names anything but the function's parameters is told apart by module.
   */
  variableOrigin(operation: OperationIR, variable: VariableDef): string {
    const k = this.kind;
    const fn = this.operationMeta.get(operation)?.pages?.page;
    const node = this.variableNodes.get(variable);
    if (!fn) return operation.file;
    if (!node) {
      const params = new Set(fn.parameters.flatMap((parameter) => this.namesBound(parameter.name).map((name) => name.text)));
      const names = variable.expr.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').match(/(?<![\w$.])[A-Za-z_$][\w$]*/g) ?? [];
      return names.every((name) => params.has(name) || name === 'null' || name === 'undefined' || name === 'true' || name === 'false') ? '' : operation.file;
    }
    const origins = new Set<string>();
    const visit = (child: Ast.Node) => {
      if (child.kind === k.Identifier && this.isValueReference(child)) {
        const declaration = this.declarationOf(child);
        if (!declaration) origins.add(`?${this.text(child)}`);
        else if (!within(declaration, fn)) {
          let file: Ast.Node | undefined = declaration;
          while (file && file.kind !== k.SourceFile) file = file.parent;
          origins.add(`${(file as Ast.SourceFile | undefined)?.fileName ?? '?'}:${declaration.pos}`);
        }
      }
      child.forEachChild(visit);
    };
    visit(node);
    return [...origins].sort().join(',');
  }

  /**
   * The parameter slot a fragment of a function is the data of, for printing its
   * fixture: the parameter's index, the property of it (a component's prop), and how
   * many lists the data is in there (`todos: readonly Todo[]` is one). Asked only by
   * `print --fixture`, so the types are looked at then.
   */
  fixtureSlotOf(fragment: FragmentIR): { index: number; property: string | undefined; list: number; boxes?: string[] } | undefined {
    const fn = this.fragmentFns.get(fragment);
    const slot = fn && this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === fragment.name);
    const parameter = slot && fn.parameters[slot.index];
    if (!slot || !parameter) return undefined;
    let type: Sync.Type | undefined = this.typeAt(parameter);
    for (const name of slot.path) {
      const base = this.checker.getNonNullableType(type);
      const property = this.checker.getPropertiesOfType(base).find((candidate) => candidate.name === name);
      type = property && this.facts.typesOfSymbols([property])[0];
      if (!type) break;
    }
    // The lists, Maps, Sets and records the data is in, outside in: each printed around it (`$` is what it holds).
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    const boxes: string[] = [];
    let list = 0;
    let lists = true;
    let base = type && this.checker.getNonNullableType(type);
    for (; base && boxes.length < 8;) {
      // A tuple (`readonly [Todo, number]`, a row of `todos.map((todo, at) => [todo, at])`): the data at its place, a value
      // of each other element's type around it.
      if (this.checker.isTupleType(base)) {
        const elements = this.facts.typeArguments(base);
        const at = elements.findIndex((element) => this.heldTypenames(this.checker.getNonNullableType(element)).length > 0);
        if (at < 0) break;
        const placeholder = (element: Sync.Type) => element.flags & TypeFlags.NumberLike ? '0' : element.flags & TypeFlags.StringLike ? "''"
          : element.flags & TypeFlags.BooleanLike ? 'false' : element.flags & TypeFlags.Null ? 'null'
          : element.flags & (TypeFlags.Undefined | TypeFlags.Void) ? 'undefined' : 'undefined as never';
        boxes.push(`[${elements.map((element, index) => (index === at ? '$' : placeholder(element))).join(', ')}]`);
        lists = false;
        base = this.checker.getNonNullableType(elements[at]!);
        continue;
      }
      if (this.facts.isList(base)) {
        const [element] = this.listItemTypes(base);
        boxes.push('[$]');
        if (lists) list++;
        base = element && this.checker.getNonNullableType(element);
        continue;
      }
      const name = base.getSymbol()?.name ?? '';
      const args = /^(Readonly)?(Map|Set)$/.test(name) ? this.facts.typeArguments(base) : [];
      const keyOf = (key: Sync.Type | undefined) =>
        !key ? undefined : key.flags & TypeFlags.StringLike ? "'key'" : key.flags & TypeFlags.NumberLike ? '0' : key.flags & TypeFlags.BooleanLike ? 'true' : undefined;
      let inner: Sync.Type | undefined;
      if (/Map$/.test(name) && args.length === 2 && keyOf(args[0])) {
        boxes.push(`new Map([[${keyOf(args[0])}, $]])`);
        inner = args[1];
      } else if (/Set$/.test(name) && args.length === 1) {
        boxes.push('new Set([$])');
        inner = args[0];
      } else if (this.isRecordType(base) && !this.facts.direct(base).length) {
        inner = this.checker.getIndexTypeOfType(base, IndexKind.String) ?? this.checker.getIndexTypeOfType(base, IndexKind.Number);
        if (inner) boxes.push('{ key: $ }');
      }
      if (!inner) break;
      lists = false;
      base = this.checker.getNonNullableType(inner);
    }
    // A parameter of a library's type that holds the data deeper (`info: CellContext<Todo>`, its `row.original`): the
    // fixture is the data, not a value of the parameter.
    if (base && base.flags & TypeFlags.Object && !this.facts.direct(base).length && this.heldTypenames(base).length) return undefined;
    return lists ? { index: slot.index, property: slot.path[0], list } : { index: slot.index, property: slot.path[0], list, boxes };
  }

  /**
   * Where the first read that adds a field to each selection set of this module is, for
   * printing a fixture as the type the component narrows to first.
   */
  firstReads(): ReadonlyMap<SelectionSet, number> {
    if (this.firstReadsOf) return this.firstReadsOf;
    const out = new Map<SelectionSet, number>();
    for (const entry of this.provenance.values()) {
      for (const land of entry.lands) {
        if (land.structural) continue;
        const known = out.get(land.set);
        if (known === undefined || entry.at < known) out.set(land.set, entry.at);
      }
    }
    return (this.firstReadsOf = out);
  }

  private firstReadsOf: Map<SelectionSet, number> | undefined;

  ownerOf(fragment: FragmentIR): {
    function: string | undefined;
    readsFrom: string | undefined;
    /** `readsFrom` is a definition (`defineQuery()`), not a function. */
    definition?: true;
    /** `readsFrom` is a context its providers' queries select for. */
    context?: true;
    /** Read from a live query (`api.live(definition)`, the definition is `readsFrom`) held by this name. */
    live?: string;
    /** `readsFrom` is a module-level `computed()` signal of another module, merged into its function's query. */
    signal?: true;
    calledBy?: { function: string; as: string } | undefined;
  } {
    const readsFrom = this.consumers.get(fragment);
    let fn = this.fragmentFns.get(fragment);
    const bound = fn && this.callbackOf(fn)?.bound;
    if (fn && bound) {
      const callee = this.functionName(bound.callee) ?? this.calleeText(bound.node);
      const as = bound.path.length ? pathText(bound.path) : `argument ${bound.index + 1}`;
      return { function: this.ownerName(fn) ?? this.moduleName, readsFrom, calledBy: { function: callee, as } };
    }
    if (!fn && this.signalReaders.has(fragment)) {
      // One per named function that reads the signal, named for it.
      const owner = this.signalReaders.get(fragment);
      return {
        function: owner,
        readsFrom,
        ...(this.definitionConsumers.has(fragment) ? { definition: true as const } : {}),
        ...(this.liveReaders.has(fragment) ? { live: this.liveReaders.get(fragment)! } : { signal: true as const }),
      };
    }
    if (!fn) {
      // A consumer fragment spans the call it reads from: the owner is the function around it.
      const find = (node: Ast.Node): Ast.Node | undefined => {
        if (node.getStart(this.sourceFile) === fragment.start && node.end === fragment.end) return node;
        if (node.getStart(this.sourceFile) > fragment.start || node.end < fragment.end) return undefined;
        return node.forEachChild(find);
      };
      for (let node = find(this.sourceFile)?.parent; node && !fn; node = node.parent) if (this.isFnNode(node)) fn = node;
    }
    return {
      function: fn && (this.functionName(fn) ?? '(anonymous)'),
      readsFrom,
      ...(this.definitionConsumers.has(fragment) ? { definition: true as const } : {}),
      ...(this.contextReaders.has(fragment) ? { context: true as const } : {}),
      ...(this.liveReaders.has(fragment) ? { live: this.liveReaders.get(fragment)! } : this.signalReaders.has(fragment) ? { signal: true as const } : {}),
    };
  }

  /**
   * For what a function reads of a live query (a fragment of `current.data.value`, or of a member
   * of what its definition returns, `current.data.value.todo`): the live query as the function
   * names it (`current`, `queries.current`), whether its data is a list (a feed's pages, a list
   * the definition returns), where in it the fragment reads (`['todo']`; empty for all of it) and
   * whether that part is a list, for `mockLive(current, ...)` of `print --fixture`. Undefined for
   * any other fragment.
   */
  liveFixtureOf(fragment: FragmentIR): { live: string; list: boolean; path: readonly string[]; partList: boolean } | undefined {
    const path = this.livePaths.get(fragment);
    if (!this.liveReaders.has(fragment) || !path) return undefined;
    const find = (node: Ast.Node): Ast.Node | undefined => {
      if (node.getStart(this.sourceFile) === fragment.start && node.end === fragment.end) return node;
      if (node.getStart(this.sourceFile) > fragment.start || node.end < fragment.end) return undefined;
      return node.forEachChild(find);
    };
    let node = find(this.sourceFile);
    if (!node) return undefined;
    // `queries.current` for a member of a namespace import.
    const parent = node.parent;
    if (parent?.kind === this.kind.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) node = parent;
    // A live feed's data is `pages`: a list, one entry per page.
    const type = this.typeAt(node);
    const data = this.facts.propertyType(type, 'data') ?? this.facts.propertyType(type, 'pages');
    const value = data && this.facts.propertyType(data, 'value');
    let part = value && this.withoutNullish(value);
    const list = !!part && this.facts.isList(part);
    if (!path.length) return { live: this.text(node), list, path, partList: false };
    // The member's type, from an entry of the list.
    const { IndexKind } = this.host.backend.sync;
    if (part && list) part = this.checker.getIndexTypeOfType(part, IndexKind.Number);
    for (const key of path) {
      const member = part && this.facts.propertyType(this.checker.getNonNullableType(part), key);
      part = member && this.withoutNullish(member);
    }
    return { live: this.text(node), list, path, partList: !!part && this.facts.isList(part) };
  }

  /** Every read that starts in a range of this module (a line), in source order. */
  /** The reads whose field lands at a response path of an operation or fragment of this module. */
  readsLandingAt(root: string, path: readonly string[]): ReadProvenance[] {
    return [...this.provenance.values()]
      .filter((entry) => !entry.untraced && entry.lands.some((land) => {
        if (land.structural || land.root.name !== root) return false;
        const at = responsePath(land.root.set, land.set);
        return !!at && at.length + 1 === path.length && at.every((key, index) => key === path[index]) && land.key === path.at(-1);
      }))
      .sort((a, b) => a.at - b.at);
  }

  readsIn(start: number, end: number): ReadProvenance[] {
    return [...this.provenance.values()]
      .filter((entry) => entry.at >= start && entry.at < end)
      .sort((a, b) => a.at - b.at || a.end - b.end);
  }

  /**
   * The reads in a range the compiler does not follow because what they read from is declared
   * with a type a TACTIQL1160 or TACTIQL1215 is reported on (`issue: any`, then `issue.title`), each
   * with that diagnostic: what `why` says on a line without reads. Asking does not change what the
   * analysis reported.
   */
  untypedReadsIn(start: number, end: number): { at: number; text: string; name: string; diagnostic: Diagnostic }[] {
    const k = this.kind;
    const reported = this.diagnostics.filter((diagnostic) => diagnostic.code === codes.typedAny || diagnostic.code === codes.castBack);
    if (!reported.length) return [];
    const out: { at: number; text: string; name: string; diagnostic: Diagnostic }[] = [];
    const visit = (node: Ast.Node): void => {
      if (node.end < start || node.getStart(this.sourceFile) > end) return;
      node.forEachChild(visit);
      if (node.kind !== k.PropertyAccessExpression) return;
      const receiver = (node as Ast.PropertyAccessExpression).expression;
      const at = node.getStart(this.sourceFile);
      if (receiver.kind !== k.Identifier || at < start || at > end) return;
      // The diagnostics are this module's, at positions in its own file: a receiver declared in another file has none here.
      const declaration = this.declarationOf(receiver);
      const type = declaration?.getSourceFile() === this.sourceFile ? (declaration as { type?: Ast.Node }).type : undefined;
      if (!type) return;
      const from = type.getStart(this.sourceFile);
      const diagnostic = reported.find((each) => each.start >= from && each.end <= type.end);
      if (diagnostic) out.push({ at, text: this.text(node), name: this.text(receiver), diagnostic });
    };
    visit(this.sourceFile);
    return out.sort((a, b) => a.at - b.at);
  }

  /**
   * The calls in a range that are not reads of schema data, for `why` on a line without
   * reads: each with what it is (an array method, a project function, code outside the
   * project), whether schema data goes in or comes out, and whether the compiler follows
   * what it returns. Asking does not change what the analysis reported.
   */
  callsIn(start: number, end: number): LineCall[] {
    const k = this.kind;
    const out: LineCall[] = [];
    const reported = this.diagnostics.length;
    const visit = (node: Ast.Node): void => {
      if (node.end < start || node.getStart(this.sourceFile) > end) return;
      node.forEachChild(visit);
      if (node.kind !== k.CallExpression || this.provenance.has(keyOf(node))) return;
      const call = node as Ast.CallExpression;
      const callee = this.skipOuter(call.expression);
      const member = this.calleeMember(callee);
      const nameNode = member?.nameNode ?? callee;
      const at = nameNode.getStart(this.sourceFile);
      if (at < start || at > end || this.provenance.has(keyOf(call.expression))) return;
      const inputs = [...(member ? [member.receiver] : []), ...call.arguments];
      const data = this.carriedAt(call).length > 0 || inputs.some((input) => this.carriedAt(input).length > 0);
      const list = !!member && this.facts.isList(this.withoutNullish(this.typeAt(member.receiver)));
      // Like `lostAt`: a function of the project only when its code is in sight.
      const own = !this.isExternalCall(call) && this.calleeBodies(call).length > 0;
      const kind = own ? 'function' : list ? 'array' : 'library';
      const name = member ? `.${member.name ?? this.text(nameNode)}()` : `${this.text(callee)}()`;
      const result = data && this.carriedAt(call).length ? this.resolve(call) : undefined;
      const traced = result && (result.targets.length > 0 || !!(result.param || result.members || result.lazy || result.result || result.feed || result.page || result.computed));
      let note: string;
      if (!data) note = `${name} takes and returns no schema data`;
      else if (!result) note = `${name} takes schema data and returns none: reads inside it are explained on their own lines`;
      else if (traced) note = `${name} returns schema data the compiler follows: reads of what it returns are explained where they are read`;
      else note = `${name} returns schema data the compiler cannot follow: ${LOSS_CAUSES[this.lostAt(call).cause](this.lostAt(call))}`;
      // From its name on: `.map((edge) => ...)` rather than the whole chain before it.
      const from = member ? member.nameNode.getStart(this.sourceFile) : call.getStart(this.sourceFile);
      const written = `${member ? '.' : ''}${this.sourceFile.text.slice(from, call.end)}`.replace(/\s+/g, ' ');
      const text = written.length > 60 ? `${written.slice(0, 57)}...` : written;
      out.push({ start: call.getStart(this.sourceFile), end: call.end, at, text, kind, data, traced: !!traced, note });
    };
    visit(this.sourceFile);
    this.diagnostics.length = reported;
    return out.sort((a, b) => a.at - b.at);
  }

  /** An expression's text on one line, cut at 60 characters. */
  protected shortText(node: Ast.Node): string {
    const text = node.getText().replace(/\s+/g, ' ');
    return text.length > 60 ? `${text.slice(0, 57)}...` : text;
  }

  /**
   * Property reads in a range that no query or fragment selects, with the declarations
   * of the property they read: inside a function typed structurally (`{ name: string }`),
   * `why` matches these against the `structural` selections of the callers.
   */
  plainReadsIn(start: number, end: number): { start: number; end: number; at: number; callEnd: number | undefined; field: string; declarations: string[] }[] {
    const k = this.kind;
    const out: { start: number; end: number; at: number; callEnd: number | undefined; field: string; declarations: string[] }[] = [];
    // The destructured names' types and properties in a few round trips, not two per name.
    const named: { element: Ast.BindingElement; field: string }[] = [];
    const collect = (node: Ast.Node): void => {
      if (node.end < start || node.getStart(this.sourceFile) > end) return;
      if (node.kind === k.BindingElement && node.parent.kind === k.ObjectBindingPattern && !this.provenance.has(keyOf(node))) {
        const element = node as Ast.BindingElement;
        const key: Ast.Node | undefined = element.propertyName ?? element.name;
        const field = element.dotDotDotToken || !key ? undefined : this.nameOfProperty(key);
        if (field !== undefined && key!.getStart(this.sourceFile) >= start && key!.getStart(this.sourceFile) <= end) named.push({ element, field });
      }
      node.forEachChild(collect);
    };
    collect(this.sourceFile);
    if (named.length > 1) {
      this.prefetchTypes(named.map(({ element }) => element.parent));
      this.facts.prefetchProperties(named.map(({ element, field }) => ({ type: this.typeAt(element.parent), name: field })));
    }
    const visit = (node: Ast.Node): void => {
      if (node.end < start || node.getStart(this.sourceFile) > end) return;
      if (node.kind === k.PropertyAccessExpression && !this.provenance.has(keyOf(node))) {
        const name = (node as Ast.PropertyAccessExpression).name;
        const at = name.getStart(this.sourceFile);
        const symbol = at >= start && at <= end ? this.symbolAt(name) : undefined;
        if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Property) {
          out.push({ start: node.getStart(this.sourceFile), end: node.end, at, callEnd: this.callOf(node)?.end, field: name.text, declarations: declarationKeys(symbol) });
        }
      } else if (node.kind === k.BindingElement && node.parent.kind === k.ObjectBindingPattern && !this.provenance.has(keyOf(node))) {
        // `{ name }` destructured from a structurally typed value: a read of its property.
        const element = node as Ast.BindingElement;
        const key: Ast.Node | undefined = element.propertyName ?? element.name;
        const field = element.dotDotDotToken || !key ? undefined : this.nameOfProperty(key);
        const at = key ? key.getStart(this.sourceFile) : -1;
        if (field !== undefined && at >= start && at <= end) {
          const symbol = this.facts.propertySymbol(this.facts.nonNullable(this.typeAt(element.parent)), field);
          if (symbol && symbol.flags & this.host.backend.sync.SymbolFlags.Property) {
            out.push({ start: node.getStart(this.sourceFile), end: node.end, at, callEnd: undefined, field, declarations: declarationKeys(symbol) });
          }
        }
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    return out.sort((a, b) => a.at - b.at);
  }

  /**
   * `const { fetch } = api; fetch(definition)` → `api.fetch(definition)` (and
   * `const run = api.fetch` alike): every call of the name the method is held in, written as
   * a call on the api, and the name taken out. Only when every use of the name is a call, it
   * is not exported, and the api is a name the whole module sees (a module-level const, or
   * an import) that nothing in the module declares again.
   */
  private methodFix(holder: Ast.VariableDeclaration | Ast.BindingElement, method: string, api: Ast.Node | undefined): Pick<Diagnostic, 'fix'> | undefined {
    const k = this.kind;
    const receiver = api && this.skipOuter(api);
    const held = holder.name;
    if (!receiver || receiver.kind !== k.Identifier || !held || held.kind !== k.Identifier) return undefined;
    const apiSymbol = this.symbolAt(receiver);
    const apiDeclaration = this.declarationOf(receiver);
    const moduleWide = apiSymbol && (apiSymbol.flags & this.host.backend.sync.SymbolFlags.Alias ||
      (apiDeclaration?.kind === k.VariableDeclaration && this.isModuleLevel(apiDeclaration as Ast.VariableDeclaration) && this.isConstName((apiDeclaration as Ast.VariableDeclaration).name)));
    if (!moduleWide) return undefined;
    // The statement the name is declared in, and what to take out of it.
    let declaration: Ast.Node = holder;
    while (declaration.kind !== k.VariableDeclaration) declaration = declaration.parent!;
    const list = declaration.parent as Ast.VariableDeclarationList;
    const statement = list.parent;
    if (statement.kind !== k.VariableStatement || list.declarations.length !== 1 ||
      (statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) return undefined;
    let removal: { start: number; end: number };
    if (holder.kind === k.BindingElement && ((holder.parent as Ast.ObjectBindingPattern).elements.length > 1)) {
      const elements = (holder.parent as Ast.ObjectBindingPattern).elements;
      const index = elements.findIndex((element) => same(element, holder));
      removal = index < elements.length - 1
        ? { start: holder.getStart(this.sourceFile), end: elements[index + 1]!.getStart(this.sourceFile) }
        : { start: elements[index - 1]!.end, end: holder.end };
    } else {
      const text = this.sourceFile.text;
      let end = statement.end;
      while (text[end] === ' ' || text[end] === '\t') end++;
      if (text[end] === '\n') end++;
      removal = { start: statement.getStart(this.sourceFile), end };
    }
    const local = (held as Ast.Identifier).text;
    const target = this.symbolAt(held);
    const apiName = (receiver as Ast.Identifier).text;
    const uses: Ast.Node[] = [];
    let ok = !!target;
    const visit = (node: Ast.Node) => {
      if (!ok) return;
      if (node.kind === k.Identifier && !same(node, held)) {
        const text = (node as Ast.Identifier).text;
        if (text === local && this.symbolAt(node)?.id === target!.id) {
          const parent = node.parent;
          if (parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).expression, node)) uses.push(node);
          else ok = false;
        }
        // A second declaration of the api's name would be what a call written elsewhere sees.
        if (text === apiName && this.symbolAt(node) && this.symbolAt(node)!.id !== apiSymbol!.id) ok = false;
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    if (!ok || !uses.length) return undefined;
    return {
      fix: {
        description: `Call ${method}() on ${apiName}`,
        edits: [
          { file: this.file, start: removal.start, end: removal.end, text: '' },
          ...uses.map((use) => ({ file: this.file, start: use.getStart(this.sourceFile), end: use.end, text: `${apiName}.${method}` })),
        ],
      },
    };
  }

  /**
   * `api.fetch`, `preload`, `watch` and `query` are compiled where they are called on
   * what `connect(client)` returned: the definition they run (or the ad-hoc callback) is
   * found at the call. A method taken off the object and called later is not seen as one.
   */
  protected checkApiMethods(accesses: readonly Ast.Node[], bindings: readonly Ast.BindingElement[]): void {
    const k = this.kind;
    const methods = new Set(['fetch', 'preload', 'watch', 'query', LIVE]);
    const message = (name: string) =>
      `Call ${name}() on what connect(client) returned, api.${name}(...), instead of taking it off the object: the compiler ` +
      `finds what api.${name}() runs at that call, and what is read from its result would not be fetched otherwise.`;
    for (const access of accesses) {
      // `api.fetch`, or `api['fetch']`: the same method.
      const name = access.kind === k.PropertyAccessExpression
        ? (access as Ast.PropertyAccessExpression).name.text
        : access.kind === k.ElementAccessExpression
          ? this.stringKey((access as Ast.ElementAccessExpression).argumentExpression)
          : undefined;
      if (!name || !methods.has(name)) continue;
      let callee: Ast.Node = access;
      while (callee.parent && this.isWrapper(callee.parent)) callee = callee.parent;
      if (callee.parent?.kind === k.CallExpression && same((callee.parent as Ast.CallExpression).expression, callee)) continue;
      if (!this.facts.isApi(this.typeAt((access as Ast.PropertyAccessExpression).expression))) continue;
      const holder = callee.parent;
      const held = holder?.kind === k.VariableDeclaration && same((holder as Ast.VariableDeclaration).initializer, callee);
      this.report('error', codes.apiMethodNotCalled, access, message(name),
        held ? this.methodFix(holder as Ast.VariableDeclaration, name, (access as Ast.PropertyAccessExpression).expression) : undefined);
      if (held) this.takenMethods.add(keyOf(holder));
    }
    for (const binding of bindings) {
      const name = this.nameOfProperty(binding.propertyName ?? binding.name);
      if (!name || !methods.has(name) || binding.parent.kind !== k.ObjectBindingPattern) continue;
      if (!this.facts.isApi(this.typeAt(binding.parent))) continue;
      const declaration = binding.parent.parent;
      this.report('error', codes.apiMethodNotCalled, binding, message(name),
        declaration.kind === k.VariableDeclaration && !binding.dotDotDotToken ? this.methodFix(binding, name, (declaration as Ast.VariableDeclaration).initializer) : undefined);
      this.takenMethods.add(keyOf(binding));
    }
  }

  /** The text of a string literal key (`'fetch'`, `` `fetch` ``), else undefined. */
  protected stringKey(key: Ast.Node): string | undefined {
    const node = this.skipOuter(key);
    return node.kind === this.kind.StringLiteral || node.kind === this.kind.NoSubstitutionTemplateLiteral ? (node as Ast.StringLiteral).text : undefined;
  }

  /** Whether a callee names a method reported as taken off `connect(client)` (see `checkApiMethods`). */
  protected isTakenMethod(callee: Ast.Node): boolean {
    const name = this.skipOuter(callee);
    if (name.kind !== this.kind.Identifier) return false;
    const declaration = this.declarationOf(name);
    return !!declaration && this.takenMethods.has(keyOf(declaration));
  }

  /**
   * TACTIQL1010's recipe written for a field read off an executor, `mutation.closeIssue`: the field as
   * a function that calls it, its required arguments as parameters typed with the generated types;
   * in the declaration that stores it, when it is stored.
   */
  private wrapExample(access: Ast.Node): { before: string; after: string } | undefined {
    if (access.kind !== this.kind.PropertyAccessExpression) return undefined;
    const { expression, name } = access as Ast.PropertyAccessExpression;
    const kind = this.facts.executorKind(this.typeAt(expression));
    const root = kind === 'mutation' ? this.schema.mutationType : kind === 'subscription' ? this.schema.subscriptionType : undefined;
    const field = root && this.schema.field(root, this.text(name));
    if (!field) return undefined;
    const BUILTIN: Record<string, string> = { ID: 'string', String: 'string', Int: 'number', Float: 'number', Boolean: 'boolean' };
    const typeOf = (type: GraphQLInputType): string => {
      const own = getNullableType(type);
      return isListType(own) ? `readonly ${typeOf(own.ofType)}[]` : BUILTIN[getNamedType(own).name] ?? getNamedType(own).name;
    };
    const required = field.args.filter(isRequiredInput);
    const call = `(${required.map((arg) => `${arg.name}: ${typeOf(arg.type)}`).join(', ')}) => ${this.text(access)}(${required.length ? `{ ${required.map((arg) => arg.name).join(', ')} }` : ''})`;
    const declaration = access.parent;
    if (declaration.kind === this.kind.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer === access) {
      const list = this.text(declaration.parent);
      return { before: `${list};`, after: `${list.replace(this.text(access), call)};` };
    }
    return { before: this.text(access), after: call };
  }

  /**
   * Executor fields compile to operations only where they are called directly; a field
   * read off an executor and called later cannot be tied to a call site.
   */
  protected checkExecutorUses(accesses: readonly Ast.Node[], bindings: readonly Ast.BindingElement[]): void {
    const message = (name: string) =>
      `Call "${name}" directly, like ${name}({ ... }): each call of a mutation or subscription field is compiled into its ` +
      'own operation, so the field cannot be stored, passed around or picked at runtime.';
    for (const access of accesses) {
      if (!this.facts.executorKind(this.typeAt((access as Ast.PropertyAccessExpression).expression))) continue;
      const call = this.callOf(access);
      if (call && this.operationsByCall.get(keyOf(call))) continue;
      // A key that names no single field is already reported as such.
      if (access.kind === this.kind.ElementAccessExpression) {
        const key = (access as Ast.ElementAccessExpression).argumentExpression;
        if (this.reported.has(`${codes.executorKey}:${key.getStart(this.sourceFile)}:${key.end}`)) continue;
      }
      this.report('error', codes.executorNotCalled, access, message(this.text(access)), { example: this.wrapExample(access) });
    }
    for (const binding of bindings) {
      if (!this.facts.executorKind(this.typeAt(binding.parent))) continue;
      this.report('error', codes.executorNotCalled, binding, message(this.text(binding.propertyName ?? binding)));
    }
  }
}
