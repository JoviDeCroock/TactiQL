/**
 * Layer 19 of the chain listed at the top of analyze.ts, the section "Writes: bindings
 * that are assigned after their declaration" of a module's analysis: bindings assigned after
 * their declaration: the writes a binding has, destructured and pattern writes, and the
 * containers a package fills. What it calls further up the chain is declared as abstract
 * members in the layers below, or here when no other layer calls it.
 */
import type { CallLike, FnNode, OperationMeta, PagesMeta, ParamPath, PropertyValues, Target, Value, Write } from './analysis-types.ts';
import { dedupeTargets, lateTargets, lazyValue, within } from './analyze-functions.ts';
import { CYCLE, DEPENDENCY_HOOKS, EMPTY, REPORTED, RESERVED } from './analyze-tables.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import {
  ARRAY_CALLBACKS, ARRAY_MUTATORS, ARRAY_READS, COERCION_METHODS, NEW_LISTS, COLLECTION_MUTATORS, FILLER_CALLS, FILLERS, isExternalPath, ITEM_CALLBACKS,
  ITEM_RESULTS, MAP_READS, ONE_ITEM, RETURNS_RECEIVER, SAME_ITEMS,
} from './builtins.ts';
import { START_PAGES, START_QUERY } from '../schema/codegen.ts';
import { codes } from '../diagnostics/diagnostics.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import { Resolution } from './resolution.ts';
import { framed, type Lazy } from '../checker/text-reads.ts';

/** A `useReducer` the compiler follows (see `heldReducer`). */
interface ReducerUse {
  reducer: FnNode;
  initial: Ast.Node;
  /** What the reducer returns, each way out. */
  returned: readonly Ast.Node[];
  /** What each call of `dispatch` here is given. */
  dispatched: readonly Ast.Node[];
}

/** A walk of `changeFrom`: what a value the compiler follows is handed back through, and the names already walked. */
interface ChangeWalk {
  /** Functions whose `return` of it hands it back where it is followed: the reducer, an updater, a callback of a read. */
  returns: ReadonlySet<Ast.Node>;
  /** The names walked, each with whether as the value itself (`deep`) or only as a new array or object of it. */
  seen: Map<Ast.Node, boolean>;
}

/** Functions that only read what they are handed (see `changeFrom`). */
const READ_CALLS = new Set([
  'String', 'Number', 'Boolean', 'BigInt', 'JSON.stringify', 'Object.keys', 'Object.is', 'Array.isArray', 'structuredClone', 'Object.freeze',
  'Object.isFrozen', 'Number.isFinite', 'Number.isInteger', 'Number.isNaN', 'isNaN', 'isFinite', 'parseInt', 'parseFloat', 'encodeURIComponent',
]);

/**
 * The bindings resolved together, from the first one asked for: what was found of each in the round before (`known`) and in
 * this one (`found`), those being resolved now, and of those read for their own value how many places set them.
 */
export interface BindingRound {
  known: Map<string, Value>;
  found: Map<string, Value>;
  running: Set<string>;
  sources: Map<string, { declaration: Ast.Node; count: number }>;
}

/** A call given a value of a name, and which argument it is (see `handedTo`). */
interface HandedCall {
  call: Ast.CallExpression;
  index: number;
}

/** How many members down a reducer's state is followed again to see whether it is complete (`state.panel.todo`). */
const HELD_DEPTH = 3;

/** The values a state is given as one, each member already found (see `lateValue`). */
function mergeHeld(values: readonly Value[]): Value {
  const names = new Set(values.flatMap((value) => [...value.lazy?.keys() ?? []]));
  const lazy = new Map([...names].map((name): [string, Lazy<Value>] => {
    const member = mergeHeld(values.flatMap((value) => value.lazy?.get(name)?.() ?? []));
    return [name, framed(() => member)];
  }));
  return { targets: dedupeTargets(values.flatMap((value) => value.targets)), ...(lazy.size ? { lazy } : {}) };
}

function heldSize(value: Value): number {
  return [...value.lazy?.values() ?? []].reduce((sum, get) => sum + 1 + heldSize(get()), value.targets.length);
}

export abstract class BindingWrites extends Resolution {
  /** See `changeable`, by type id. */
  private changeables = new Map<number, boolean>();
  /** See `refChangedInPlace`. */
  private refChanges = new Map<Ast.Node, boolean>();
  /** The bindings set from their own value being resolved now (see `resolveDeclaration`). */
  protected round: BindingRound | undefined;
  /** What `heldState` found for each state, null when it is not followed. */
  protected heldStates = new Map<string, Value | null>();
  /** The states `heldStates` follows, by the same key. */
  protected heldElements = new Map<string, Ast.BindingElement>();
  /** See `setterNames`. */
  private setters: ReadonlySet<string> | undefined;
  /** The `useReducer` calls of this module by the reducer function each is handed (see `reducerSite`). */
  private reducerCalls: Map<FnNode, Ast.CallExpression[]> | undefined;
  /** What `reducerUse` found for each `useReducer` call, by its key: a string says why it is not followed. */
  private reducerUses = new Map<string, ReducerUse | string>();
  /** Functions whose fills of a parameter are being worked out (see `helperFills`). */
  private helpersFilling = new Set<FnNode>();
  /** Names this module assigns to anywhere; bindings with other names are never written. */
  private writtenNames: Set<string> | undefined;
  private writes = new Map<string, readonly Write[]>();
  /** Why what a Map, a ref or state keeps is not followed, by the node `mapValues`, `refValues` or `boundValues` gives as unknown. */
  protected keptLost = new Map<string, string>();
  private fillerNames: Set<string> | undefined;
  /** See `handedTo` and `filledElsewhere`. */
  private callsHanding: Map<string, HandedCall[]> | undefined;
  private readonly filledByOthers = new Map<string, boolean>();
  /** See `namesGiven`. */
  private givenNames: Set<string> | undefined;
  private fillSearches = new Map<string, 'none' | 'local' | 'references'>();
  /**
   * What `fillsOf` took as put into a package's object it follows (see `checkPackageFills`), with the call that made the
   * object, whose keys are read of it too (see `filledKeys`).
   */
  protected readonly packageFills = new Map<string, Ast.Node | undefined>();
  /** The call that made the package's object whose fills `fillsOf` is finding. */
  private fillMadeBy: Ast.Node | undefined;
  private readonly takenIn = new Map<string, 'direct' | 'hidden' | 'none'>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** What a name a pattern binds holds, where the pattern is one the compiler follows itself: the state of `useState` (`const [render, setRender] = useState(() => renderText)`: what its initializer returns, as React calls a function it is given, or the value; and what each call of the setter here sets, a function being an update React calls); a computed key (`const { [kind]: Widget } = widgets`: what `widgets[kind]` picks). Undefined for any other declaration (in `FragmentSpreads`). */
  protected abstract boundValues(declaration: Ast.Node | undefined, depth: number): PropertyValues | undefined;
  protected abstract refValues(variable: Ast.VariableDeclaration): PropertyValues | undefined;
  protected abstract callAround(expression: Ast.Node): Ast.CallExpression | Ast.NewExpression | undefined;
  /** The call or element a function is handed to where a form gives it values: a function literal written there (through object and array literals and a JSX attribute), or a function of this module (declared, or a `const` of a function literal) every use of which is so handed to the same form. Undefined otherwise (in `PackageForms`). */
  protected abstract formCallbackSite(fn: Ast.Node): Ast.Node | undefined;
  /** The accumulator of a `reduce` callback written inline, starting from a list, record or collection made there (`todos.reduce((acc, todo) => { acc[todo.id] = todo; return acc; }, {})`): nothing else holds it, so what the callback puts in is what the result holds (in `PackageForms`). */
  protected abstract isReduceAccumulator(parameter: Ast.ParameterDeclaration, part?: boolean): boolean;
  /** `useMemo(() => value, deps)`: the value its factory returns, when it returns one expression (in `PackageForms`). */
  protected abstract memoValue(call: Ast.CallExpression): Ast.Node | undefined;
  /** Whether what a call or element runs is a package's code: a function declared in a package (not the language's, as `Object.keys` or `list.push`, nor the generated module's or the runtime's, as a `useAction()` run), or a package's component (`tagComponent`) (in `FragmentSpreads`). */
  protected abstract packageCode(node: CallLike): boolean;
  /** How to keep schema data across renders without storing it (in `PackageForms`). */
  protected abstract storageHint(): string;
  /** Whether a type is built from a type parameter: it, a type or alias applied to it, `keyof` it, a list of it (in `PackageForms`). */
  protected abstract typeMentions(type: Sync.Type, parameter: number, depth: number): boolean;
  /** Where a name is used, for `lostKept`: `"ref" is handed on at a.ts:3:5 (\`keep(ref)\`)` (in `FragmentSpreads`). */
  protected abstract usedAt(name: string, how: string, node: Ast.Node): string;

  // ---------------------------------------------------------------------------
  // Writes: bindings that are assigned after their declaration
  // ---------------------------------------------------------------------------

  /** An assignment that leaves the value written in the target: `=`, `??=`, `||=`, `&&=`. */
  protected keepsWhatIsSet(assignment: Ast.BinaryExpression): boolean {
    const k = this.kind;
    return [k.EqualsToken, k.QuestionQuestionEqualsToken, k.BarBarEqualsToken, k.AmpersandAmpersandEqualsToken].includes(assignment.operatorToken.kind);
  }

  protected isAssignment(node: Ast.Node): node is Ast.BinaryExpression {
    const k = this.kind;
    if (node.kind !== k.BinaryExpression) return false;
    const operator = (node as Ast.BinaryExpression).operatorToken.kind;
    return operator >= k.FirstAssignment && operator <= k.LastAssignment;
  }

  /** Every name this module may assign to: a cheap filter before asking the checker. */
  protected assignedNames(): Set<string> {
    if (this.writtenNames) return this.writtenNames;
    const k = this.kind;
    const names = new Set<string>();
    const { NodeFlags } = this.host.backend.ast;
    const collect = (node: Ast.Node) => {
      if (node.kind === k.Identifier) names.add((node as Ast.Identifier).text);
      node.forEachChild(collect);
    };
    const visit = (node: Ast.Node) => {
      if (this.isAssignment(node)) collect(node.left);
      else if (node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression) {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.PlusPlusToken || unary.operator === k.MinusMinusToken) collect(unary.operand);
      } else if (node.kind === k.ForOfStatement || node.kind === k.ForInStatement) {
        const initializer = (node as Ast.ForOfStatement).initializer;
        if (initializer.kind !== k.VariableDeclarationList) collect(initializer);
      } else if (node.kind === k.VariableDeclarationList && !(node.flags & (NodeFlags.Let | NodeFlags.Const | NodeFlags.Using))) {
        // `var` may declare the same binding again, which assigns it.
        for (const declaration of (node as Ast.VariableDeclarationList).declarations) collect(declaration.name);
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
    return (this.writtenNames = names);
  }

  /** How the binding a declaration name introduces is written after it is declared. */
  protected writesOf(name: Ast.Node): readonly Write[] {
    if (name.kind !== this.kind.Identifier || !this.assignedNames().has((name as Ast.Identifier).text)) return [];
    if (this.isConstName(name)) return [];
    const key = keyOf(name);
    const known = this.writes.get(key);
    if (known) return known;
    const out: Write[] = [];
    const symbol = this.checker.getSymbolAtLocation(name);
    if (symbol) {
      for (const handle of this.referencesTo(symbol)) {
        const reference = handle.resolve();
        if (reference && !same(reference, name)) this.classifyWrite(reference, out);
      }
    }
    this.writes.set(key, out);
    return out;
  }

  /** A name declared by `const` (or `using`), possibly inside a destructuring pattern. */
  protected isConstName(name: Ast.Node): boolean {
    const k = this.kind;
    let node = name.parent;
    while (node && (node.kind === k.BindingElement || node.kind === k.ObjectBindingPattern || node.kind === k.ArrayBindingPattern)) node = node.parent;
    if (!node || node.kind !== k.VariableDeclaration) return false;
    const list = node.parent;
    const { NodeFlags } = this.host.backend.ast;
    return !!list && list.kind === k.VariableDeclarationList && !!(list.flags & (NodeFlags.Const | NodeFlags.Using));
  }

  /** An imported binding declared with `let` or `var`, which its own module may change. */
  protected importedLet(expression: Ast.Node): string | undefined {
    const k = this.kind;
    let found: string | undefined;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
        const declaration = this.declarationOf(node);
        // (A global the language declares with `var`, `Number` of `Number(x)`, is not a module's.)
        if (declaration && declaration.getSourceFile().fileName !== this.file && declaration.kind === k.VariableDeclaration &&
            !this.isConstName((declaration as Ast.VariableDeclaration).name) && !this.isGlobalObject(node, (node as Ast.Identifier).text)) {
          found = this.text(node);
        }
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** The first call in an expression, outside the functions written in it. */
  /**
   * The first part of a fragment's argument that is neither a constant nor a value every
   * query can compute (see `ambientOf`): a call, or a name, `prop` when it is a parameter
   * of the fragment's function. For TACTIQL1005.
   */
  /**
   * Schema data an argument is computed from (`query.viewer` in `const n = query.viewer?.name.length`):
   * the reads in the expression, and in the initializers of this module's consts it reads.
   */
  protected queryDataIn(expression: Ast.Node, depth = 0): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found || this.isFunctionLiteral(node)) return;
      if ((node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression || node.kind === k.CallExpression) &&
          this.carriedAt(node).length && this.resolve(node).targets.length) {
        found = node;
        return;
      }
      if (node.kind === k.Identifier && depth < 3) {
        const declaration = this.declarationOf(node as Ast.Identifier);
        // (A name taken out of data, `const { name: text } = query.viewer`, is read from what it is taken out of.)
        let from: Ast.Node | undefined = declaration;
        while (from?.kind === k.BindingElement) from = from.parent.parent;
        const initializer = from?.kind === k.VariableDeclaration && from.getSourceFile().fileName === this.file
          ? (from as Ast.VariableDeclaration).initializer : undefined;
        if (initializer) found = this.queryDataIn(initializer, depth + 1);
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** A const of this module an argument reads that is declared after the query starts, in the same function. */
  protected declaredAfter(expression: Ast.Node, meta: OperationMeta): Ast.VariableDeclaration | undefined {
    for (const reference of this.referencesIn(expression)) {
      const root = this.rootOf(reference);
      const declaration = root.kind === this.kind.Identifier ? this.declarationOf(root as Ast.Identifier) : undefined;
      if (declaration?.kind !== this.kind.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) continue;
      if (declaration.getStart(this.sourceFile) > meta.callStart && meta.boundary && within(declaration, meta.boundary)) return declaration as Ast.VariableDeclaration;
    }
    return undefined;
  }

  protected unknownLeaf(expression: Ast.Node, fn: FnNode | undefined): { node: Ast.Node; prop: boolean } | undefined {
    const call = this.firstCall(expression);
    for (const reference of this.referencesIn(expression)) {
      if (call && within(reference, call)) continue;
      const ambient = this.ambientOf(reference);
      if (ambient && !('fail' in ambient)) continue;
      // A `const` of a literal is a constant.
      const root = this.rootOf(reference);
      const declaration = root.kind === this.kind.Identifier ? this.declarationOf(root as Ast.Identifier) : undefined;
      const initializer = declaration?.kind === this.kind.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (initializer && this.isLiteralish(initializer)) continue;
      const prop = !!fn && !!this.slotOf(reference, fn);
      return { node: reference, prop };
    }
    return call && !this.signalRead(call as Ast.CallExpression) && !this.contextHook(call as Ast.CallExpression) ? { node: call, prop: false } : undefined;
  }

  /** A literal, under parentheses and `as`. */
  protected isLiteralish(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    return inner.kind === k.StringLiteral || inner.kind === k.NumericLiteral || inner.kind === k.NoSubstitutionTemplateLiteral ||
      inner.kind === k.TrueKeyword || inner.kind === k.FalseKeyword || inner.kind === k.NullKeyword;
  }

  protected firstCall(expression: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node) => {
      if (found || this.isFnNode(node)) return;
      if ((node.kind === k.CallExpression || node.kind === k.NewExpression || node.kind === k.TaggedTemplateExpression) && !this.signalRead(node)) {
        found = node;
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /**
   * The first call in an expression that is not computed where the query starts: not a signal's read and not one of the
   * language's conversions (`pureCall`), whose operands are looked in. Outside the functions written in it.
   */
  protected firstImpureCall(expression: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node) => {
      if (found || this.isFnNode(node)) return;
      if ((node.kind === k.CallExpression || node.kind === k.NewExpression || node.kind === k.TaggedTemplateExpression) && !this.signalRead(node)) {
        if (!this.pureCall(node)) {
          found = node;
          return;
        }
        for (const operand of this.pureOperands(node as Ast.CallExpression)) visit(operand);
        return;
      }
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** The call a message says to compute a value before, by the kind of query: a feed's `startPages()`, `api.query()`, `startQuery()`. */
  protected startName(pages: PagesMeta | undefined): string {
    return pages?.kind === 'pages' ? `${START_PAGES}()` : pages?.kind === 'adhoc' ? 'api.query()' : `${START_QUERY}()`;
  }

  /** The page function of a feed, the function of api.query() or the definition a node is in, if any. */
  protected pagesAround(node: Ast.Node): PagesMeta | undefined {
    for (const meta of this.operationMeta.values()) if (meta.pages && within(node, meta.pages.page)) return meta.pages;
    return undefined;
  }

  /** TACTIQL1004 for an argument that calls a function: compute it first, then pass the result. */
  protected callNotHoisted(expression: Ast.Node, call: Ast.Node, hint: string, kind: 'pages' | 'adhoc' | undefined): void {
    const text = this.text(expression);
    const callee = this.text((call as Ast.CallExpression).expression ?? (call as Ast.TaggedTemplateExpression).tag);
    // Named after the argument (a GraphQL name), unless the expression already uses it.
    const name = /^[A-Za-z_]\w*$/.test(hint) && !new RegExp(`\\b${hint}\\b`).test(text) && !RESERVED.has(hint) ? hint : `${/^[A-Za-z_]\w*$/.test(hint) ? hint : 'value'}Value`;
    // Named by the kind of query it is in: a feed's page, an api.query() call, a startQuery().
    const when = kind === 'pages' ? 'a page is requested' : kind === 'adhoc' ? 'api.query() is called' : `${START_QUERY}() runs`;
    const before = this.startName(kind ? ({ kind } as PagesMeta) : undefined);
    const start = kind === 'adhoc' ? 'api.query((query) => ...)' : `const query = ${before}`;
    // One of the language's conversions on what it cannot take: why, then the rule.
    const why = this.whyNotPure(call);
    this.report('error', codes.notHoistable, expression,
      `"${text}" must be known when ${when}, but it calls ${callee}()${why ? `: ${why}` : ''}. Of calls, only the language's conversions ` +
      'of strings, numbers and booleans are computed where the query starts (Number(x), parseInt(x), Math.max(a, b), text.trim(), n.toFixed(2)). ' +
      `Compute the value before ${before} (const ${name} = ${text};) and pass ${name} instead.`,
      {
        example: {
          before: `${start};\n... { ${hint}: ${text} } ...`,
          after: `const ${name} = ${text};\n${start};\n... { ${hint === name ? name : `${hint}: ${name}`} } ...`,
          note: 'When it needs data of this query, read that in a child component with a query of its own, and pass it as a prop.',
        },
        recipe: 'compute-before-call',
      });
  }

  /** The first binding in an expression that is assigned after it is declared, if any. */
  protected reassignedBinding(expression: Ast.Node): Ast.Identifier | undefined {
    const k = this.kind;
    let found: Ast.Identifier | undefined;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (node.kind === k.Identifier) {
        const declaration = this.declarationOf(node);
        const name = declaration && (declaration as Ast.VariableDeclaration).name;
        if (
          declaration &&
          name &&
          declaration.getSourceFile().fileName === this.file &&
          (declaration.kind === k.VariableDeclaration || declaration.kind === k.BindingElement || declaration.kind === k.Parameter) &&
          this.writesOf(name).length
        ) {
          found = node as Ast.Identifier;
        }
        return;
      }
      // Only the object of `a.b` is a binding; `b` is a property name.
      if (node.kind === k.PropertyAccessExpression) return visit((node as Ast.PropertyAccessExpression).expression);
      if (this.isFunctionBoundary(node)) return;
      node.forEachChild(visit);
    };
    visit(expression);
    return found;
  }

  /** Adds what a reference to a binding writes to it, if it is written there at all. */
  protected classifyWrite(reference: Ast.Node, out: Write[]): void {
    const k = this.kind;
    let node = reference;
    let parent = node.parent;
    while (
      parent &&
      (parent.kind === k.ParenthesizedExpression ||
        parent.kind === k.NonNullExpression ||
        parent.kind === k.AsExpression ||
        parent.kind === k.SatisfiesExpression ||
        parent.kind === k.TypeAssertionExpression)
    ) {
      node = parent;
      parent = node.parent;
    }
    if (parent && this.isAssignment(parent) && same(parent.left, node)) {
      const operator = parent.operatorToken.kind;
      // Arithmetic and concatenation (`+=`) cannot produce schema objects.
      if (
        operator === k.EqualsToken ||
        operator === k.QuestionQuestionEqualsToken ||
        operator === k.BarBarEqualsToken ||
        operator === k.AmpersandAmpersandEqualsToken
      ) {
        out.push({ kind: 'value', node: parent.right });
      } else {
        out.push({ kind: 'other', node: parent });
      }
      // `[x = fallback] = list`: the default is one value, the element another.
      if (operator === k.EqualsToken) this.destructuredWrite(parent, reference, out);
      return;
    }
    if (
      parent &&
      (parent.kind === k.PrefixUnaryExpression || parent.kind === k.PostfixUnaryExpression) &&
      ((parent as Ast.PrefixUnaryExpression).operator === k.PlusPlusToken || (parent as Ast.PrefixUnaryExpression).operator === k.MinusMinusToken)
    ) {
      out.push({ kind: 'other', node: parent });
      return;
    }
    if (parent && parent.kind === k.ForInStatement && same((parent as Ast.ForInStatement).initializer, node)) {
      out.push({ kind: 'other', node: parent });
      return;
    }
    // `var t = a; var t = b;`: every declaration after the first assigns the same binding.
    if (parent && parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).name, node)) {
      const declaration = parent as Ast.VariableDeclaration;
      if (declaration.initializer) out.push({ kind: 'value', node: declaration.initializer });
      else if (declaration.parent?.parent?.kind === k.ForOfStatement) {
        out.push({ kind: 'element', source: (declaration.parent.parent as Ast.ForOfStatement).expression });
      } else if (declaration.parent?.parent?.kind === k.ForInStatement) out.push({ kind: 'other', node: declaration });
      return;
    }
    if (parent && (parent.kind === k.BindingElement) && this.isVarRedeclaration(parent)) {
      out.push({ kind: 'opaque', node: reference });
      return;
    }
    this.destructuredWrite(node, reference, out);
  }

  /** A binding element of a `var` pattern (`var { t } = view`), which may declare a binding again. */
  private isVarRedeclaration(element: Ast.Node): boolean {
    const k = this.kind;
    let node: Ast.Node | undefined = element;
    while (node && (node.kind === k.BindingElement || node.kind === k.ObjectBindingPattern || node.kind === k.ArrayBindingPattern)) node = node.parent;
    return !!node && node.kind === k.VariableDeclaration && !this.isConstName((node as Ast.VariableDeclaration).name) &&
      !!node.parent && !(node.parent.flags & this.host.backend.ast.NodeFlags.Let);
  }

  /** `({ a: x } = value)`, `[x] = list`, `for (x of list)`: what `x` gets out of a pattern. */
  private destructuredWrite(start: Ast.Node, reference: Ast.Node, out: Write[]): void {
    const k = this.kind;
    // From the binding up to the pattern: property names, or null for list elements.
    const steps: (string | null)[] = [];
    let opaque = false;
    let node = start;
    for (;;) {
      const parent = node.parent;
      if (!parent) return;
      if (parent.kind === k.ShorthandPropertyAssignment && same((parent as Ast.ShorthandPropertyAssignment).name, node)) {
        const fallback = (parent as Ast.ShorthandPropertyAssignment).objectAssignmentInitializer;
        if (fallback) out.push({ kind: 'value', node: fallback });
        steps.push((node as Ast.Identifier).text);
        node = parent.parent;
      } else if (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, node)) {
        const name = this.nameOfProperty((parent as Ast.PropertyAssignment).name);
        if (name === undefined) opaque = true;
        steps.push(name ?? '');
        node = parent.parent;
      } else if (parent.kind === k.SpreadAssignment) {
        opaque = true; // `{ ...rest } = value`: a copy of the remaining properties
        node = parent.parent;
      } else if (parent.kind === k.SpreadElement || parent.kind === k.ArrayLiteralExpression) {
        steps.push(null);
        node = parent.kind === k.SpreadElement ? parent.parent : parent;
      } else if (this.isAssignment(parent) && parent.operatorToken.kind === k.EqualsToken && same(parent.left, node)) {
        if (!steps.length) return; // a plain assignment, handled by the caller
        return this.pushPatternWrite(steps.reverse(), parent.right, reference, opaque, out);
      } else if (parent.kind === k.ForOfStatement && same((parent as Ast.ForOfStatement).initializer, node)) {
        return this.pushPatternWrite([null, ...steps.reverse()], (parent as Ast.ForOfStatement).expression, reference, opaque, out);
      } else {
        return; // a read
      }
      if (!node) return;
    }
  }

  private pushPatternWrite(steps: (string | null)[], source: Ast.Node, at: Ast.Node, opaque: boolean, out: Write[]): void {
    const names = steps.filter((step) => step !== null);
    if (opaque || names.length > 1 || (names.length === 1 && steps[0] === null)) out.push({ kind: 'opaque', node: at });
    else if (names.length === 1) out.push({ kind: 'member', source, name: names[0]!, at });
    else out.push({ kind: 'element', source });
  }

  /**
   * A list, `Map` or `Set` the code makes (`const byId = new Map()`) with what is put into
   * it afterwards: `push`, `unshift`, `splice`, `set` and `add` on the binding add what
   * they are given to what reads of it select on. Only while the binding is not handed
   * to project code or kept somewhere else, which could put more in: then it cannot be
   * traced, and the error says where it goes.
   */
  protected withFills(value: Value, name: Ast.Node, initializer: Ast.Node): Value {
    const k = this.kind;
    if (name.kind !== k.Identifier) return value;
    const label = (name as Ast.Identifier).text;
    const inner = this.skipOuter(initializer);
    // `const acc = { open: [], done: [] }`: each list in it is filled through `acc.open`.
    if (inner.kind === k.ObjectLiteralExpression && (inner as Ast.ObjectLiteralExpression).properties.length && value.members && !value.lazy) {
      let members: Map<string, readonly Ast.Node[]> | undefined;
      for (const property of (inner as Ast.ObjectLiteralExpression).properties) {
        if (property.kind !== k.PropertyAssignment || !this.isContainer((property as Ast.PropertyAssignment).initializer)) continue;
        const member = this.nameOfProperty(property.name!);
        if (!member) continue;
        const fills = this.fillsOf(name as Ast.Identifier, `${label}.${member}`, member);
        if (!fills?.length) continue;
        if (typeof fills === 'string') return { targets: EMPTY.targets, why: fills };
        const filled: Map<string, readonly Ast.Node[]> = members ??= new Map(value.members);
        filled.set(member, [...(filled.get(member) ?? []), ...fills]);
      }
      return members ? { ...value, members } : value;
    }
    // `const box = createBox(rows)`, `const fuse = new Fuse(rows)`: a package's object made of the data, filled through its
    // methods that take what it holds (`box.add(row)`, `fuse.setCollection(rows)`).
    const typedBy = this.packageContainer(initializer, name);
    if (typedBy) {
      // (Made of rows that are not followed into it, `new Imported(rows)` where the class is not found: as it is, said. Not
      // options beside no rows, `new MiniSearch<Todo>({ fields: ['text'] })`, at a position that takes none of what it holds.)
      const args = (this.makingCall(initializer) as Ast.CallExpression).arguments ?? [];
      const { TypeFlags } = this.host.backend.sync;
      if (!value.targets.length && args.some((arg) => {
        const expected = this.checker.getContextualType(arg as Ast.Expression);
        if (expected && !(expected.flags & (TypeFlags.Any | TypeFlags.Unknown)) && this.takesIn(expected, typedBy, true, 0) === 'none') return false;
        const given = this.resolve(arg);
        return given === CYCLE || given.targets.length > 0 || !!given.why || !!given.members || !!given.lazy || !!given.param;
      })) return value;
      const outer = this.fillMadeBy;
      this.fillMadeBy = initializer;
      const own = this.fillsOf(name as Ast.Identifier, label, undefined, false, typedBy);
      this.fillMadeBy = outer;
      if (typeof own === 'string') return { targets: EMPTY.targets, why: own };
      const shared = this.sharedFills(args, name, label);
      if (typeof shared === 'string') return { targets: EMPTY.targets, why: shared };
      const fills = [...own ?? [], ...shared];
      if (!fills.length) return value;
      return this.mergeLost([value, this.union(fills)]);
    }
    if (!this.isContainer(initializer) && !this.filledHere(name as Ast.Identifier)) return value;
    // Typed to hold schema data and holding none where it is made: what is put in elsewhere is why it cannot be read.
    const fills = this.fillsOf(name as Ast.Identifier, label) ??
      (this.isEmptyContainer(inner) && !value.targets.length && !value.why && this.carriedAt(name).length ? this.fillsOf(name as Ast.Identifier, label, undefined, true) : undefined);
    if (!fills?.length) return value;
    if (typeof fills === 'string') return { targets: EMPTY.targets, why: fills };
    const put = this.union(fills);
    // (`{}` has no members of its own: what it holds is what is put in.)
    const merged = this.mergeLost([this.isEmptyLiteral(inner) ? EMPTY : value, put]);
    // What is put in is read out of the container itself (`m.set(key, [...(m.get(key) ?? []), todo])`): the other fills say what it holds.
    if (!merged.targets.length && !merged.why && !merged.members && !merged.lazy && fills.some((node) => this.resolve(node) === CYCLE)) return CYCLE;
    // A list of objects the code makes (`rows.push({ todo })`): each item has their members.
    return (put.members || put.lazy) && this.facts.isArray(this.withoutNullishType(this.typeAt(name)))
      ? { ...merged, page: true } : merged;
  }

  /**
   * A binding of a list, Map, Set or record the code gets some other way than by writing it out (`todos.filter(...)`,
   * `copyOf(todos)`, `useMemo(() => [...todos], [todos])`), typed so that it can be filled, where the module puts something
   * into one of its name. (What else may read it, `putElsewhere` in package-forms.ts says.)
   */
  private filledHere(name: Ast.Identifier): boolean {
    const key = name.text + '\0';
    let search = this.fillSearches.get(key);
    if (!search) this.fillSearches.set(key, search = this.fillSearch(name.text, undefined));
    if (search !== 'none' && this.syntacticPuts(name, undefined).length > 0) return this.isFillableType(this.typeAt(name));
    return this.handedTo(name.text).length > 0 && this.isFillableType(this.typeAt(name)) && this.filledElsewhere(name.text, undefined);
  }

  /** A type its values can be put into: `isContainerType`, not a readonly one. */
  protected isFillableType(type: Sync.Type): boolean {
    const base = this.withoutNullishType(type);
    return this.isContainerType(base) && !/^Readonly/.test(base.getSymbol()?.name ?? '');
  }

  /**
   * The call that makes what a binding is given (`createBox(rows)`): through `await` (the object the promise gives) and
   * `useMemo(() => createBox(rows), [rows])` (the object React keeps for the component, made by the function it is given).
   */
  protected makingCall(initializer: Ast.Node): Ast.Node {
    const k = this.kind;
    let inner = this.skipOuter(initializer);
    const memo = inner.kind === k.CallExpression ? this.memoValue(inner as Ast.CallExpression) : undefined;
    if (memo) inner = this.skipOuter(memo);
    if (inner.kind === k.AwaitExpression) inner = this.skipOuter((inner as Ast.AwaitExpression).expression);
    return inner;
  }

  /**
   * The types a package's object held in a `const` holds of the data it is made of (`createBox(rows)`, `new Fuse(rows)`:
   * `Todo` of `Box<Todo>`), where its methods that take one of them put more in (see `fillsOf`). Undefined for anything
   * else: a value the project makes, a package's value whose type arguments hold no schema data, or one the module holds.
   */
  private packageContainer(initializer: Ast.Node, name: Ast.Node): readonly Sync.Type[] | undefined {
    const k = this.kind;
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    const inner = this.makingCall(initializer);
    // (`Reflect.construct(Bag, [rows])`: the language's call, the package's object.)
    const reflected = inner.kind === k.CallExpression && this.text(this.skipOuter((inner as Ast.CallExpression).expression)) === 'Reflect.construct';
    // (A `let` too: what it is set to later is followed with its writes, and what is put into either counts.)
    if ((inner.kind !== k.CallExpression && inner.kind !== k.NewExpression) || name.kind !== k.Identifier || name.parent?.kind !== k.VariableDeclaration ||
        !(reflected || this.packageCode(inner as CallLike))) return undefined;
    // (In a function: one the module holds keeps data across renders and queries, which is said where it is read.)
    let scope: Ast.Node | undefined = name.parent;
    while (scope && !this.isFnNode(scope)) scope = scope.parent;
    if (!scope) return undefined;
    // (A hook's: kept across renders, see `stateHook`.)
    const callee = this.nameNodeOf((inner as Ast.CallExpression).expression);
    if (callee?.kind === k.Identifier && /^use[A-Z]/.test((callee as Ast.Identifier).text)) return undefined;
    // (As written: `Reflect.construct(Bag, [rows]) as Bag<Todo>` is a Bag of them.)
    const type = this.withoutNullish(this.typeAt(initializer));
    if (!(type.flags & TypeFlags.Object) || !((type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) || this.isContainerType(type) ||
        this.checker.isTupleType(type)) return undefined;
    const held = this.facts.typeArguments(type).filter((argument) => this.facts.direct(this.withoutNullish(argument)).length > 0 || this.heldTypenames(argument).length > 0);
    // (One that takes what it holds: a list, a Map or a promise of rows is not filled through its methods here.)
    return held.length && this.takesIn(type, held, false, 0) !== 'none' ? held : undefined;
  }

  /**
   * How a value of `type` may carry one of `types` into what it is handed to (`positive`) or out of it: 'direct' where
   * it is one, or a list or union of them (`add(row: T)`, `reset(rows: readonly T[])`); 'hidden' where one comes through
   * a function's result or a property (`from(get: () => T[])`, `merge(other: Box<T>)`, `{ rows: T[] }`); 'none' where
   * it only comes out (`each(visit: (row: T) => void)`: a callback given rows reads them).
   */
  protected takesIn(type: Sync.Type, types: readonly Sync.Type[], positive: boolean, depth: number, seen?: Set<string>): 'direct' | 'hidden' | 'none' {
    const { TypeFlags, SignatureKind } = this.host.backend.sync;
    // (Asked again of the same types from the top: the answer it gave.)
    if (!seen) {
      const asked = `${type.id}:${positive}:${types.map((each) => each.id).join(',')}`;
      let answer = this.takenIn.get(asked);
      if (answer === undefined) this.takenIn.set(asked, answer = this.takesIn(type, types, positive, depth, new Set()));
      return answer;
    }
    if (depth > 6) return 'none';
    if (types.some((each) => each.id === type.id)) return positive ? 'direct' : 'none';
    const key = `${type.id}:${positive}`;
    if (seen.has(key)) return 'none';
    seen.add(key);
    const strongest = (ways: Iterable<'direct' | 'hidden' | 'none'>) => {
      let found: 'direct' | 'hidden' | 'none' = 'none';
      for (const way of ways) if (way === 'direct' || (way === 'hidden' && found === 'none')) found = way;
      return found;
    };
    if (type.flags & TypeFlags.UnionOrIntersection) {
      return strongest((type as Sync.UnionOrIntersectionType).getTypes().map((member) => this.takesIn(member, types, positive, depth + 1, seen)));
    }
    // A method's own type parameter takes what its constraint does (`addNamed<U extends T & { text: string }>(item: U)`).
    if (type.isTypeParameter()) {
      const constraint = this.checker.getBaseConstraintOfType(type);
      return constraint && constraint.id !== type.id ? this.takesIn(constraint, types, positive, depth + 1, seen) : 'none';
    }
    if (!(type.flags & TypeFlags.Object)) return 'none';
    if (this.facts.isArray(type) || this.checker.isTupleType(type)) {
      const held = strongest(this.facts.typeArguments(type).map((element) => this.takesIn(element, types, positive, depth + 1, seen)));
      // A list that can be changed (`T[]`, not `readonly T[]`) handed to a callback as its own parameter takes in what it
      // holds (`update((items) => items.push(todo))`). (Deeper, `info.rows` of what a renderer is given, it is read.)
      if (held === 'none' && !positive && depth <= 1 && type.getSymbol()?.name === 'Array' &&
          this.facts.typeArguments(type).some((element) => this.takesIn(element, types, true, depth + 1, seen) !== 'none')) return 'hidden';
      return held;
    }
    for (const kind of [SignatureKind.Call, SignatureKind.Construct]) {
      for (const signature of this.checker.getSignaturesOfType(type, kind)) {
        if (this.takesIn(this.checker.getReturnTypeOfSignature(signature), types, positive, depth + 1, seen) !== 'none') return 'hidden';
        for (let index = 0; index < signature.getParameters().length; index++) {
          if (this.takesIn(this.facts.parameterType(signature, index), types, !positive, depth + 1, seen) !== 'none') return 'hidden';
        }
      }
    }
    for (const property of this.checker.getPropertiesOfType(type)) {
      if (this.takesIn(this.checker.getTypeOfSymbol(property), types, positive, depth + 1, seen) !== 'none') return 'hidden';
    }
    return 'none';
  }

  /**
   * What other package objects made of the same list as this one (`const a = store(list); const b = store(list)`) put in:
   * one may keep the list it is given and put into it, so what goes into `b` may come out of `a`. Why not, where the
   * other is not held in a `const` of a function (`store(list).add(todo)`).
   */
  private sharedFills(args: readonly Ast.Node[], name: Ast.Node, label: string): Ast.Node[] | string {
    const k = this.kind;
    const out: Ast.Node[] = [];
    for (const arg of args) {
      const list = this.skipOuter(arg);
      const symbol = list.kind === k.Identifier ? this.checker.getSymbolAtLocation(list) : undefined;
      if (!symbol) continue;
      for (const handle of this.referencesTo(symbol)) {
        const reference = handle.resolve();
        if (!reference || same(reference, list)) continue;
        let at = reference;
        while (at.parent && (at.parent.kind === k.ParenthesizedExpression || at.parent.kind === k.NonNullExpression || at.parent.kind === k.AsExpression)) at = at.parent;
        const made = at.parent;
        if (!made || (made.kind !== k.CallExpression && made.kind !== k.NewExpression) || !(made as Ast.CallExpression).arguments?.some((given) => same(given, at)) ||
            !this.packageCode(made as CallLike)) continue;
        const typedBy = this.facts.typeArguments(this.withoutNullish(this.typeAt(made)));
        if (!typedBy.length || this.takesIn(this.withoutNullish(this.typeAt(made)), typedBy, false, 0) === 'none') continue;
        let outer: Ast.Node = made;
        while (outer.parent && (outer.parent.kind === k.ParenthesizedExpression || outer.parent.kind === k.NonNullExpression || outer.parent.kind === k.AsExpression)) outer = outer.parent;
        const held = outer.parent?.kind === k.VariableDeclaration && same((outer.parent as Ast.VariableDeclaration).initializer, outer) ? (outer.parent as Ast.VariableDeclaration).name : undefined;
        const kept = held && !same(held, name) ? this.packageContainer(made, held) : undefined;
        if (!kept) {
          return `"${label}" is made of "${this.text(list)}", which is also given to "${this.shortText(made)}" at line ${this.lineOf(made)}, and what that puts into it ` +
            `is not followed. Make "${label}" of a copy ([...${this.text(list)}]), or put the data in through "${label}" alone`;
        }
        const madeBy = this.fillMadeBy;
        this.fillMadeBy = made;
        const fills = this.fillsOf(held as Ast.Identifier, this.text(held!), undefined, false, kept);
        this.fillMadeBy = madeBy;
        if (typeof fills === 'string') return fills;
        out.push(...fills ?? []);
      }
    }
    return out;
  }

  /**
   * Schema data put into a package's object through its methods (`box.add(todo)`, `box.from(() => todos)`) where the
   * object is not one the compiler follows (`fillsOf`: a binding of a function made by the package's call): a parameter, a
   * property, a value a function of the project returns. What reads it reads what is put in, and that cannot be followed
   * back to here, as with a property set (`storeInProperty`).
   */
  protected checkPackageFills(calls: readonly CallLike[]): void {
    const k = this.kind;
    const { SignatureKind } = this.host.backend.sync;
    for (const call of calls) {
      if (call.kind !== k.CallExpression || call.getSourceFile().fileName !== this.file) continue;
      const callee = this.skipOuter((call as Ast.CallExpression).expression);
      if (callee.kind !== k.PropertyAccessExpression || !this.packageCode(call)) continue;
      const receiver = this.withoutNullish(this.typeAt((callee as Ast.PropertyAccessExpression).expression));
      if (!(receiver.flags & this.host.backend.sync.TypeFlags.Object) || this.isContainerType(receiver) || this.checker.isTupleType(receiver)) continue;
      const held = this.facts.typeArguments(receiver).filter((argument) => this.facts.direct(this.withoutNullish(argument)).length > 0 || this.heldTypenames(argument).length > 0);
      if (!held.length) continue;
      // (A method whose result holds what the object does, `_(todos).sortBy('text')`, hands what it is given on in it: followed there.)
      const mentions = (type: Sync.Type, depth: number): boolean => held.some((each) => each.id === type.id) || (depth < 3 &&
        (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection ? (type as Sync.UnionOrIntersectionType).getTypes().some((member) => mentions(member, depth + 1))
          : this.facts.typeArguments(type).some((argument) => mentions(argument, depth + 1))));
      if (mentions(this.withoutNullish(this.typeAt(call)), 0)) continue;
      const signatures = this.checker.getSignaturesOfType(this.withoutNullish(this.typeAt(callee)), SignatureKind.Call);
      (call as Ast.CallExpression).arguments.forEach((arg, index) => {
        if (this.packageFills.has(keyOf(arg))) return;
        const ways = signatures.map((signature) => this.takesIn(this.facts.parameterType(signature, index), held, true, 0));
        const given = arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg;
        const data = ways.includes('direct') ? this.carriedAt(given) : ways.includes('hidden') ? ['schema'] : [];
        if (!data.length) return;
        // (Followed where it is made: what is put in here is counted when what holds it is resolved.)
        let root: Ast.Node = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
        while (root.kind === k.PropertyAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
        if (root.kind === k.Identifier) this.resolve(root);
        if (this.packageFills.has(keyOf(arg))) return;
        // (The method puts it into another argument that holds such rows and is not itself put in, `adapter.addOne(state,
        // row)` of Redux Toolkit: that one holds it, not the object the method is called on.)
        const into = (call as Ast.CallExpression).arguments.find((other, at) => at !== index && other.kind !== k.SpreadElement &&
          held.some((each) => this.typeMentions(this.withoutNullish(this.typeAt(other)), each.id, 0)) &&
          signatures.every((signature) => this.takesIn(this.facts.parameterType(signature, at), held, true, 0) === 'none'));
        if (into) {
          const holder = this.text(into);
          this.report('error', codes.slotNotTraceable, given,
            `Cannot see what reads the ${data.join(' | ')} data "${this.text(callee)}" puts into "${holder}" here: "${holder}" is not an object this function makes ` +
            `and keeps in a variable, and reads of what is put into it cannot be followed back to here. Make it and fill it in the function that reads it, or ${this.storageHint()}`,
            { recipe: 'keep-the-id' });
          return;
        }
        const target = this.text((callee as Ast.PropertyAccessExpression).expression);
        this.report('error', codes.slotNotTraceable, given,
          `Cannot see what reads the ${data.join(' | ')} data put into "${target}" here: "${target}" is not an object this function makes with the package's call and ` +
          `keeps in a variable, and reads of what is put into it cannot be followed back to here. Make it and fill it in the function that reads it, or ${this.storageHint()}`,
          { recipe: 'keep-the-id' });
      });
    }
  }

  /**
   * For `fillsOf`: a package's object kept by React for the component, in a binding of its own (`const ref = useRef(box)`,
   * `const [kept] = useState(box)`): the same object under another name, followed as a const is. Through the ref, what
   * `ref.current` is used for (`ref.current.add(row)`); through the state, its first element. Where the ref leaves (handed
   * on, returned, kept), what goes into it is not followed (`hidden`). False where the call is no such hook, for the
   * caller to go on.
   */
  private keptByHook(call: Ast.CallExpression, depth: number, to: { put(current: Ast.Node): void; held(binding: Ast.Node, symbol: Sync.Symbol): void; hidden(at: Ast.Node): void }): boolean {
    const k = this.kind;
    if (depth >= 8) return false;
    const hook = this.hookName(call.expression);
    if ((hook !== 'useRef' && hook !== 'useState') || !this.isExternalCall(call)) return false;
    let made: Ast.Node = call;
    while (made.parent && (made.parent.kind === k.ParenthesizedExpression || made.parent.kind === k.NonNullExpression || made.parent.kind === k.AsExpression ||
      made.parent.kind === k.SatisfiesExpression)) made = made.parent;
    const declaration = made.parent;
    if (declaration?.kind !== k.VariableDeclaration || !same((declaration as Ast.VariableDeclaration).initializer, made)) return false;
    const bound = (declaration as Ast.VariableDeclaration).name;
    const outer = (at: Ast.Node) => {
      let node = at;
      while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.NonNullExpression || node.parent.kind === k.AsExpression ||
        node.parent.kind === k.SatisfiesExpression)) node = node.parent;
      return node;
    };
    if (hook === 'useRef' && bound.kind === k.Identifier) {
      const ref = this.checker.getSymbolAtLocation(bound);
      if (!ref) return false;
      for (const handle of this.referencesTo(ref)) {
        const reference = handle.resolve();
        if (!reference || same(reference, bound)) continue;
        const at = outer(reference);
        const access = at.parent;
        if (access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, at) && (access as Ast.PropertyAccessExpression).name.text === 'current') {
          // (Set to another object, `ref.current = other`: that one is the ref's from then on, and this one holds what it did.)
          const current = outer(access);
          const set = current.parent;
          if (!(set && this.isAssignment(set) && same(set.left, current))) to.put(current);
        } else if (!this.isDependencyList(access)) to.hidden(call);
      }
      return true;
    }
    if (hook === 'useState' && bound.kind === k.ArrayBindingPattern) {
      // (Its setter puts another object in its place, followed as the state's values are; one changed in an updater,
      // `setKept((prev) => (prev.add(row), prev))`, is said there, as a parameter's is.)
      const first = (bound as Ast.ArrayBindingPattern).elements[0];
      const named = (element: Ast.Node | undefined) => {
        const name = element?.kind === k.BindingElement ? (element as Ast.BindingElement).name : undefined;
        return name?.kind === k.Identifier ? name : undefined;
      };
      const firstName = named(first);
      const held = firstName && this.checker.getSymbolAtLocation(firstName);
      if (held) to.held(firstName, held);
      return true;
    }
    return false;
  }

  /**
   * The names some binding of the module has that is not made where it is declared (a parameter, `for (const rows of lists)`, a
   * pattern, `const rows = box.rows`): it may be a list another binding of the same name holds. By the syntax alone.
   */
  private namesGiven(): ReadonlySet<string> {
    if (this.givenNames) return this.givenNames;
    const k = this.kind;
    const names = this.givenNames = new Set<string>();
    const visit = (node: Ast.Node): void => {
      const { name, initializer } = node as Ast.VariableDeclaration;
      if ((node.kind === k.Parameter || node.kind === k.BindingElement || node.kind === k.VariableDeclaration) && name?.kind === k.Identifier) {
        const made = node.kind === k.VariableDeclaration && initializer ? this.skipOuter(initializer).kind : undefined;
        if (made !== k.ArrayLiteralExpression && made !== k.ObjectLiteralExpression && made !== k.NewExpression) names.add((name as Ast.Identifier).text);
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    return names;
  }

  /** This filter only inspects the source text. Bindings with the same spelling
   * share it; their actual writes are still resolved in their own lexical scopes. */
  private fillSearch(name: string, member: string | undefined): 'none' | 'local' | 'references' {
    const escaped = name.replaceAll('$', '\\$');
    // A cheap filter before asking the checker for references: the module puts something into it
    // (`list.push(...)`, `(open ? a : b).push(...)`, `acc.open.push(...)`, `list[i] = ...`), or names it again (`const out = list`).
    const text = this.sourceFile.text;
    const path = member ? `\\s*\\.\\s*${member.replaceAll('$', '\\$')}` : '';
    // Its lists taken out, where they may be filled (`m.values()`, `m.forEach(...)`, `Object.values(m)`, `for (... of m)`, `[...m]`), or it handed to a function.
    const takenOutText = new RegExp(`(^|[^\\w$])${escaped}\\s*\\.\\s*(values|entries|forEach|map|flatMap|filter|find|findLast|some|every|reduce|reduceRight|at|pop|shift)\\s*\\(|` +
      `(\\bof\\s+|\\.\\.\\.\\s*|[(,]\\s*)${escaped}\\s*[),\\]]`);
    // (Only where something else is filled: a list taken out, or a function given it.)
    let elsewhere = false;
    if (!member && takenOutText.test(text)) {
      this.fillerNames ??= new Set(Array.from(text.matchAll(FILLER_CALLS), (match) => match[1]!));
      // (Also something else of the same name: `function add(items, todo) { items.push(todo); }`, given another `items`.)
      elsewhere = this.fillerNames.size > (this.fillerNames.has(name) ? 1 : 0) || (this.fillerNames.has(name) && this.namesGiven().has(name));
    }
    // Copied (`new Map(groups)`): the copy holds the same lists, and may be filled however it is named.
    const copied = !member && new RegExp(`new\\s+(Map|Set|WeakMap|WeakSet|Array)\\s*(<[^(]*>)?\\s*\\(\\s*${escaped}\\s*[,)]`).test(text);
    // A member's list named again (`const out = acc.open`): found through the checker (see `fillsOf`).
    const aliased = !!member && new RegExp(`=\\s*${escaped}${path}\\s*[;\\n]`).test(text);
    if (!new RegExp(`(^|[^\\w$])${escaped}${path}\\s*(:[^;)]*)?(\\)\\s*)?([!?]?\\s*\\.\\s*(push|unshift|splice|fill|set|add)\\s*\\(|\\[[^\\]]*\\]\\s*(\\?\\?|\\|\\||&&)?=[^=])`).test(text) &&
        (member || !new RegExp(`=\\s*${escaped}\\s*[;\\n]`).test(text)) && !aliased &&
        // A list kept in it, filled where it is read by key (`m.get(key)!.push(todo)`, `(rec[key] ??= []).push(todo)`).
        (member || !new RegExp(`(^|[^\\w$])${escaped}\\s*(\\[|\\.\\s*get\\s*\\(|[!?]?\\s*\\.\\s*[\\w$]+\\s*([!?]?\\s*\\.\\s*(push|unshift|splice|fill|set|add)\\s*\\(|(\\?\\?|\\|\\|)=))`).test(text)) &&
        // Its member filled through a key computed where it is filled (`groups[todo.done ? 'a' : 'b'].push(todo)`).
        !(member && new RegExp(`(^|[^\\w$])${escaped}\\s*\\[[^\\]]*\\]\\s*\\.\\s*(push|unshift|splice|fill|set|add)\\s*\\(`).test(text)) &&
        !elsewhere && !copied) return 'none';
    return elsewhere || copied || aliased ? 'references' : 'local';
  }

  /**
   * What the code puts into a container it makes (`list.push(todo)`, `list[i] = todo`,
   * `map.set(key, todo)`), through its name, a `const` that names it again, or, with
   * `member`, a property of the object it is made in (`acc.open.push(todo)`). Undefined
   * when nothing put in may be schema data; why not, when it is handed to code that may
   * put other data in.
   */
  protected fillsOf(name: Ast.Identifier, label: string, member?: string, force = false, typedBy?: readonly Sync.Type[]): Ast.Node[] | string | undefined {
    const k = this.kind;
    const key = name.text + '\0' + (member ?? '');
    let search = force || typedBy ? 'references' as const : this.fillSearches.get(key);
    if (!search) {
      search = this.fillSearch(name.text, member);
      this.fillSearches.set(key, search);
    }
    if (search !== 'references' && this.filledElsewhere(name.text, member)) search = 'references';
    if (search === 'none') return undefined;
    // Without asking the checker: what is put in through the names it has in its scope. Values that are
    // not schema data (`out.push(value * 2)`) leave the binding as it is.
    // (Nothing put in at all: undefined, as when the filter above fails, so a list handed on before it is filled is still found.)
    if (search === 'local') {
      const syntactic = this.syntacticPuts(name, member);
      if (!syntactic.some((node) => {
        const put = this.resolve(node.kind === k.SpreadElement ? (node as Ast.SpreadElement).expression : node);
        return put === CYCLE || put.targets.length > 0 || !!put.why || !!put.members || !!put.lazy || !!put.param;
      })) return syntactic.length ? [] : undefined;
    }
    const symbol = this.checker.getSymbolAtLocation(name);
    if (!symbol) return undefined;
    const filled: Ast.Node[] = [];
    let escape: Ast.Node | undefined;
    // (A package's object returned: where it goes, its methods may put other data in, whether or not anything is put in here.)
    let returned: Ast.Node | undefined;
    // (A package's object given data some other way than as what it holds: `from(() => rows)`, `group().add(row)`.)
    let hiddenBy: Ast.Node | undefined;
    let heldWhy: string | undefined;
    const unwrap = (start: Ast.Node) => {
      let node = start;
      while (node.parent && (node.parent.kind === k.ParenthesizedExpression || node.parent.kind === k.NonNullExpression || node.parent.kind === k.AsExpression ||
        node.parent.kind === k.SatisfiesExpression)) node = node.parent;
      return node;
    };
    const putBy = (access: Ast.PropertyAccessExpression) => {
      const call = access.parent;
      const called = call?.kind === k.CallExpression && same((call as Ast.CallExpression).expression, access);
      // A package's object: what its method takes where its type is what the object holds (`add(doc: T)`, `reset(docs: T[])`).
      // Taken another way (`from(() => docs)`), or given back in something that takes more (`group()`, a builder's `this`,
      // a list of its own changed in place: `rows().push(doc)`, `items.push(doc)`), or a method taken off it (`box.add.bind(box)`,
      // `const f = box.add`), what goes in is not followed: handed on. (A property set, `box.items = rows`, is said where it is set.)
      if (typedBy) {
        if (called) {
          const signatures = this.checker.getSignaturesOfType(this.withoutNullish(this.typeAt(access)), this.host.backend.sync.SignatureKind.Call);
          (call as Ast.CallExpression).arguments.forEach((arg, index) => {
            const ways = signatures.map((signature) => this.takesIn(this.facts.parameterType(signature, index), typedBy, true, 0));
            if (ways.includes('direct')) filled.push(arg);
            else if (ways.includes('hidden')) hiddenBy ??= call;
            if (ways.some((way) => way !== 'none')) this.packageFills.set(keyOf(arg), this.fillMadeBy);
          });
        } else {
          const set = unwrap(access).parent;
          if (set && this.isAssignment(set) && same(set.left, unwrap(access))) return;
        }
        const at = called ? call! : access;
        const result = this.withoutNullish(this.typeAt(at));
        if (!this.facts.isArray(result) && !this.checker.isTupleType(result) && this.takesIn(result, typedBy, false, 0) !== 'none') hiddenBy ??= at;
        else if (this.facts.isArray(result) && this.takesIn(result, typedBy, true, 0) !== 'none') {
          const outer = unwrap(at).parent;
          if (outer?.kind === k.PropertyAccessExpression && ['push', 'unshift', 'splice', 'fill', 'copyWithin'].includes((outer as Ast.PropertyAccessExpression).name.text) ||
              outer?.kind === k.ElementAccessExpression && outer.parent && this.isAssignment(outer.parent) && same(outer.parent.left, outer) ||
              outer?.kind === k.VariableDeclaration && (outer as Ast.VariableDeclaration).name.kind === k.Identifier && !this.isConstName((outer as Ast.VariableDeclaration).name)) {
            hiddenBy ??= at;
          } else if (outer?.kind === k.VariableDeclaration && (outer as Ast.VariableDeclaration).name.kind === k.Identifier) {
            // `const rows = helper.rows(); rows.push(doc)`: what goes into the list it gives back may go into it.
            const alias = this.checker.getSymbolAtLocation((outer as Ast.VariableDeclaration).name);
            if (alias && this.fillsOf((outer as Ast.VariableDeclaration).name as Ast.Identifier, label, undefined, true)) hiddenBy ??= at;
          }
        }
        return;
      }
      if (!called) return;
      const method = access.name.text;
      const args = (call as Ast.CallExpression).arguments;
      if (method === 'push' || method === 'unshift' || method === 'add') filled.push(...args);
      else if (method === 'splice') filled.push(...args.slice(2));
      else if (method === 'fill') filled.push(...args.slice(0, 1));
      // A Map's keys and values both: `[...map]` hands out pairs of them.
      else if (method === 'set') filled.push(...args.slice(0, 2));
    };
    // `shared`: a copy of it (`new Map(groups)`), which shares the lists in it but not itself: what is put into those
    // lists counts, and what is put into the copy itself (`copy.set(key, other)`) is the copy's alone.
    const scan = (binding: Ast.Node, owner: Sync.Symbol, depth: number, shared = false) => {
      for (const handle of this.referencesTo(owner)) {
        const reference = handle.resolve();
        if (!reference || same(reference, binding)) continue;
        let node = unwrap(reference);
        if (member) {
          // Only `acc.open` puts into or hands on the list; `acc.done` is another, and `acc` handed on hands on all of them.
          const access = node.parent;
          if (access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, node)) {
            if ((access as Ast.PropertyAccessExpression).name.text !== member) continue;
            node = unwrap(access);
          } else if (access?.kind === k.ElementAccessExpression && same((access as Ast.ElementAccessExpression).expression, node)) {
            // `groups[todo.done ? 'a' : 'b']` is this member's list when the key may name it, another's when it cannot;
            // written whole (`groups[key] = list`), it may be any.
            const outer = unwrap(access).parent;
            const assigned = !!outer && this.isAssignment(outer) && same(this.skipOuter(outer.left), access);
            if (assigned) escape ??= node;
            else if (this.mayBeKey((access as Ast.ElementAccessExpression).argumentExpression, member)) use(unwrap(access), depth);
            continue;
          }
        }
        use(node, depth, shared);
      }
    };
    // A list in it, or taken out of it, is the container's own: what is put into it is put into the container.
    const list = (node: Ast.Node, depth: number) => {
      if (depth >= 8) escape ??= node;
      else if (node.kind === k.Identifier) {
        const alias = this.checker.getSymbolAtLocation(node);
        if (alias) scan(node, alias, depth + 1);
      } else if (node.kind === k.ArrayBindingPattern || node.kind === k.ObjectBindingPattern) {
        for (const element of (node as Ast.ArrayBindingPattern).elements) {
          const bound = element.kind === k.BindingElement ? (element as Ast.BindingElement).name : undefined;
          if (bound && this.isContainerType(this.typeAt(bound))) list(bound, depth);
        }
      } else use(node, depth + 1);
    };
    const use = (start: Ast.Node, depth: number, shared = false): void => {
      let node = start;
      // Each list of it handed to a function of the project (`fill(todo, ...lists)`): handed on.
      const spread = node.parent?.kind === k.SpreadElement && node.parent.parent?.kind === k.CallExpression ? node.parent.parent as Ast.CallExpression : undefined;
      if (spread && !typedBy && this.holdsContainers(this.typeAt(node))) {
        const at = spread.arguments.findIndex((each) => same(each, node.parent));
        const put = this.calleeBodies(spread).flatMap((fn) => this.putsOf(fn, at))[0];
        if (put) heldWhy ??= `"${label}" is handed on at line ${this.lineOf(spread)} ("${this.shortText(spread)}"), where data is put into its lists at ${this.host.position(put.at)}, ` +
          `which the compiler does not follow through a rest parameter. Hand "${label}" itself to a parameter of its own, or fill it where it is read`;
        return;
      }
      if (!member && !typedBy) {
        // A list in it (`m.get(key)!.push(todo)`, `(rec[key] ??= []).push(todo)`, `const list = rec[key] ?? (rec[key] = [])`):
        // what is put into that list is put into it (what reads it hands out the lists' items too).
        const element = this.elementOfContainer(node, unwrap);
        // `rows[1] ??= todo`: put in where nothing was there.
        const place = node.parent?.kind === k.ElementAccessExpression || node.parent?.kind === k.PropertyAccessExpression ? unwrap(node.parent) : undefined;
        if (!shared && element && place?.parent && this.isAssignment(place.parent) && same(place.parent.left, place) && this.keepsWhatIsSet(place.parent)) filled.push(place.parent.right);
        if (element) {
          let at = element;
          while (at.parent?.kind === k.ConditionalExpression && !same((at.parent as Ast.ConditionalExpression).condition, at)) at = unwrap(at.parent);
          const up = at.parent;
          if (up?.kind === k.VariableDeclaration && same((up as Ast.VariableDeclaration).initializer, at) && (up as Ast.VariableDeclaration).name.kind === k.Identifier) {
            // (An item, `const selected = byId.get(id)`, is data: what is written into it is said there.)
            if (!this.facts.direct(this.withoutNullish(this.typeAt((up as Ast.VariableDeclaration).name))).length) list((up as Ast.VariableDeclaration).name, depth);
          } else if (this.isContainerType(this.typeAt(at))) list(at, depth);
          else if (up?.kind === k.PropertyAccessExpression && same((up as Ast.PropertyAccessExpression).expression, at)) putBy(up as Ast.PropertyAccessExpression);
          return;
        }
        // Lists taken out of it (`for (const list of m.values())`, `m.forEach((list) => ...)`, `Object.values(rec)`).
        const taken = this.takenOut(node, unwrap);
        if (taken) {
          for (const item of taken) list(item, depth);
          return;
        }
      }
      // `(open ? a : b).push(todo)`: either one is filled. (A package's object after a test, `return ok && box`: where the
      // whole goes, it goes.)
      const after = (at: Ast.Node) => !!typedBy && at.parent?.kind === k.BinaryExpression && same((at.parent as Ast.BinaryExpression).right, at) &&
        [k.AmpersandAmpersandToken, k.BarBarToken, k.QuestionQuestionToken].includes((at.parent as Ast.BinaryExpression).operatorToken.kind);
      while ((node.parent?.kind === k.ConditionalExpression && !same((node.parent as Ast.ConditionalExpression).condition, node)) || after(node)) node = unwrap(node.parent!);
      const parent = node.parent;
      if (!parent) return;
      // A list of a hook's dependencies (`useEffect(() => ..., [box])`): React compares what is in it, nothing reads through it.
      if (this.isDependencyList(parent)) return;
      // Rendered, or a prop (`<List rows={open} />`): a component of the project that puts data into it is refused there.
      // So too in an object or a list written in the prop (`<Rows value={{ open, done }}>`).
      if (!typedBy) {
        let written: Ast.Node | undefined = parent;
        while (written && (written.kind === k.ShorthandPropertyAssignment || written.kind === k.PropertyAssignment || written.kind === k.ObjectLiteralExpression ||
          written.kind === k.ArrayLiteralExpression || this.isWrapper(written))) written = written.parent;
        if (written?.kind === k.JsxExpression || written?.kind === k.JsxSpreadAttribute) return;
      }
      if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, node)) {
        if (shared) return;
        // `rec.own = todo` on a record puts it in, as `rec[key] = todo` does.
        const outer = parent.parent;
        if (!member && outer && this.isAssignment(outer) && same(outer.left, parent) && this.keepsWhatIsSet(outer) && this.isRecordType(this.typeAt(node))) {
          filled.push(outer.right);
          return;
        }
        putBy(parent as Ast.PropertyAccessExpression);
        return;
      }
      // Tested (`if (!list)`, `list === undefined`, `list ? ... : ...`, `list && ...`): read.
      if ((parent.kind === k.ConditionalExpression && same((parent as Ast.ConditionalExpression).condition, node)) ||
          (parent.kind === k.BinaryExpression && (parent as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken && same((parent as Ast.BinaryExpression).left, node))) return;
      if ((parent.kind === k.PrefixUnaryExpression && (parent as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) ||
          (parent.kind === k.IfStatement && same((parent as Ast.IfStatement).expression, node)) ||
          (parent.kind === k.BinaryExpression && [k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken]
            .includes((parent as Ast.BinaryExpression).operatorToken.kind))) return;
      if (parent.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, node)) {
        // `list[i] = todo` puts it in; `list[0]` reads. (A package's object by key, `box['add'](todo)`: not followed.)
        const outer = parent.parent;
        if (!shared && outer && this.isAssignment(outer) && same(outer.left, parent) && this.keepsWhatIsSet(outer)) filled.push(outer.right);
        else if (typedBy) hiddenBy ??= parent;
        return;
      }
      // Assigned (`list = list.concat(todo)`): what it is assigned is followed with the binding's writes.
      if (this.isAssignment(parent) && same(parent.left, node)) return;
      // Read where it is: iterated (also its keys), spread into a list, returned, or given to code out of sight (which does not write it).
      // (Copied into an object, `{ ...acc, [key]: [...(acc[key] ?? []), todo] }`, it is read: the copy is another object.)
      // (A package's object returned or exported leaves sight: where it goes, its methods may put more in.)
      if (typedBy && (parent.kind === k.ReturnStatement || parent.kind === k.ExportAssignment || parent.kind === k.ExportSpecifier ||
          (parent.kind === k.ArrowFunction && same((parent as Ast.ArrowFunction).body, node)))) {
        escape ??= node;
        returned ??= node;
        return;
      }
      // (A package's object spread into another, `{ ...box }`: the copy shares what it keeps.)
      if (typedBy && parent.kind === k.SpreadAssignment) {
        hiddenBy ??= parent.parent;
        return;
      }
      if (parent.kind === k.ForOfStatement || parent.kind === k.ForInStatement || parent.kind === k.SpreadElement || parent.kind === k.SpreadAssignment ||
          parent.kind === k.ReturnStatement) return;
      // Returned as an arrow function's body (`(kept, todo) => (todo.done ? kept : [...kept, todo])`).
      if (parent.kind === k.ArrowFunction && same((parent as Ast.ArrowFunction).body, node)) return;
      // Returned in an object the function makes (`return { open, done }`): read where it is too.
      if ((parent.kind === k.ShorthandPropertyAssignment || (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, node))) &&
          this.skipOuterUp(parent.parent?.parent).kind === k.ReturnStatement) {
        if (typedBy) {
          escape ??= node;
          returned ??= node;
        }
        return;
      }
      // Kept in an object made here (`const lists = { open, done }`), and filled through it (`lists.open.push(todo)`).
      if (!member && node.kind === k.Identifier &&
          (parent.kind === k.ShorthandPropertyAssignment || (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, node)))) {
        const literal = parent.parent;
        const holder = literal && this.skipOuterUp(literal.parent);
        const property = this.nameOfProperty((parent as Ast.PropertyAssignment).name);
        if (literal?.kind === k.ObjectLiteralExpression && holder?.kind === k.VariableDeclaration && property &&
            same(this.skipOuter((holder as Ast.VariableDeclaration).initializer!), literal) &&
            (holder as Ast.VariableDeclaration).name.kind === k.Identifier && this.isConstName((holder as Ast.VariableDeclaration).name)) {
          const held = (holder as Ast.VariableDeclaration).name as Ast.Identifier;
          const through = this.fillsOf(held, `${held.text}.${property}`, property, false, typedBy);
          if (typeof through === 'string') heldWhy ??= through;
          else if (through) filled.push(...through);
          return;
        }
      }
      if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node)) {
        const declared = (parent as Ast.VariableDeclaration).name;
        // Taken apart (`const [first, ...rest] = list`): read. (A package's object's methods taken off it, `const { add } = box`: not followed.)
        if (declared.kind === k.ArrayBindingPattern || declared.kind === k.ObjectBindingPattern) {
          if (typedBy) hiddenBy ??= parent;
          return;
        }
        // Another name for it (`const out = list`): what goes through that name counts too. (For a member, `const out =
        // acc.open`, the list itself.)
        if (member && declared.kind === k.Identifier && this.isConstName(declared) && depth < 8) {
          const through = this.fillsOf(declared as Ast.Identifier, label, undefined, true, typedBy);
          if (typeof through === 'string') heldWhy ??= through;
          else if (through) filled.push(...through);
          return;
        }
        const alias = !member && declared.kind === k.Identifier && this.isConstName(declared) ? this.checker.getSymbolAtLocation(declared) : undefined;
        if (alias && depth < 8) {
          scan(declared, alias, depth + 1, shared);
          return;
        }
      }
      // A copy (`const copy = new Map(groups)`, `new Map(groups).get(key)!.push(todo)`) holds the same lists: what is put
      // into them through it is put into these. What is put into the copy itself (`copy.set(key, other)`) is not (see `shared`).
      if (!member && parent.kind === k.NewExpression && this.isContainer(parent) && same((parent as Ast.NewExpression).arguments?.[0], node) && depth < 8) {
        // Held in a `let` too: what it holds later only adds.
        const copy = unwrap(parent);
        const declared = copy.parent?.kind === k.VariableDeclaration && same((copy.parent as Ast.VariableDeclaration).initializer, copy) ? (copy.parent as Ast.VariableDeclaration).name : undefined;
        const alias = declared?.kind === k.Identifier ? this.checker.getSymbolAtLocation(declared) : undefined;
        if (alias) scan(declared!, alias, depth + 1, true);
        else use(copy, depth + 1, true);
        return;
      }
      if (typedBy && parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node) && this.keptByHook(parent as Ast.CallExpression, depth, {
        put: (current) => use(current, depth + 1),
        held: (binding, symbol) => scan(binding, symbol, depth + 1),
        hidden: (at) => { hiddenBy ??= at; },
      })) return;
      if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && !same((parent as Ast.CallExpression).expression, node)) {
        // `Array.prototype.push.call(list, todo)`: a method run on it, which may put data in.
        const callee = this.skipOuter((parent as Ast.CallExpression).expression);
        // (The container itself, not the member filled.)
        const whole = node.kind === k.Identifier;
        const indirect = callee.kind === k.PropertyAccessExpression && ['call', 'apply'].includes((callee as Ast.PropertyAccessExpression).name.text);
        // `const add = flag ? addTodo : addOther; add(list, todo)`: what each function it may be puts in, not the one the
        // checker names; one the compiler cannot follow, or code that does not show what it puts in, hands it on.
        const values = !indirect && parent.kind === k.CallExpression ? this.valueCallees(parent as Ast.CallExpression) : undefined;
        if (values) {
          const fns = values.unknown || (member && whole) ? [] : values.fns.map((fn) => this.implementationOf(fn) ?? fn);
          const puts = fns.map((fn) => (fn.body ? this.helperFills(parent as Ast.CallExpression, fn, node, label, typedBy) : undefined));
          if (fns.length && puts.every((put) => put !== undefined)) {
            for (const put of puts) {
              if (typeof put === 'string') heldWhy ??= put;
              else filled.push(...put!);
            }
            return;
          }
          escape ??= node;
          return;
        }
        const declaration = this.signatureOf(parent as Ast.CallExpression).declaration;
        const fn = declaration && !isExternalPath(declaration.path) ? declaration.resolve() : undefined;
        if (!indirect && (!fn || (this.isFnNode(fn) && !fn.body))) {
          // A package's object handed to code out of sight with what it holds (`addAll(box, rows)`), or that gives it back or
          // keeps it (`useRef(box)`, `keep(box)`, `list.push(box)`): what goes into it there is not followed.
          if (typedBy) {
            const callee = this.skipOuter((parent as Ast.CallExpression).expression);
            const itself = [this.withoutNullish(this.typeAt(node))];
            if ((parent as Ast.CallExpression).arguments?.some((arg) => !same(arg, node) && this.takesIn(this.typeAt(arg), typedBy, true, 0) !== 'none') ||
                this.takesIn(this.typeAt(parent), itself, true, 0) !== 'none' ||
                (callee.kind === k.PropertyAccessExpression && this.takesIn(this.typeAt((callee as Ast.PropertyAccessExpression).expression), itself, true, 0) !== 'none')) hiddenBy ??= parent;
          }
          return;
        }
        // A function of this module that fills it (`addTo(groups, key, todo)`): what it puts in, as this call passes it.
        if (!indirect && fn && this.isFnNode(fn) && parent.kind === k.CallExpression) {
          const put = this.helperFills(parent as Ast.CallExpression, fn, node, label, typedBy, whole ? member : undefined);
          if (put) {
            if (typeof put === 'string') heldWhy ??= put;
            else filled.push(...put);
            return;
          }
        }
      }
      escape ??= node;
    };
    scan(name, symbol, 0);
    if (heldWhy) return heldWhy;
    if (hiddenBy) {
      return `"${label}" is given data at line ${this.lineOf(hiddenBy)} ("${this.shortText(hiddenBy)}") in a way the compiler does not follow: through a function, ` +
        'code out of sight, or something it gives back. Put the data in where it is read, with a method that takes it as it is, or read the data you put in';
    }
    if (returned) {
      return `"${label}" is returned at line ${this.lineOf(returned)}, and where it goes its methods may put other data into it, which the compiler ` +
        'does not follow. Read it in the function that makes it, or return what is read of it';
    }
    const puts = filled.map((node) => (node.kind === k.SpreadElement ? (node as Ast.SpreadElement).expression : node));
    // Nothing put in is schema data (`out.push(value * 2)`): the binding is as it is.
    if (!puts.some((node) => {
      const put = this.resolve(node);
      return put === CYCLE || put.targets.length > 0 || !!put.why || !!put.members || !!put.lazy || !!put.param;
    })) {
      // Typed to hold schema data, and handed on before anything is put in (`fill(list, todo)`): that is where it may be filled.
      // (A package's object handed on: its methods may put data in where it goes.)
      if (typedBy && escape) {
        return `"${label}" is handed on at line ${this.lineOf(escape)} ("${this.shortText(escape.parent!.kind === k.ShorthandPropertyAssignment ? escape.parent!.parent! : escape.parent!)}"), ` +
          'where its methods may put data into it that the compiler does not follow. Fill it where it is read, with its methods that take the data, and pass on what is read of it';
      }
      if (!force || !escape) return undefined;
      const nested = this.nestedReduce(label, escape);
      if (nested) return nested;
      return `"${label}" is handed on at line ${this.lineOf(escape)} ("${this.shortText(escape.parent!.kind === k.ShorthandPropertyAssignment ? escape.parent!.parent! : escape.parent!)}"), where code may put schema data into it that the compiler does not follow. ` +
        this.fillAdvice(name, label, escape);
    }
    if (!escape) return puts;
    const nested = this.nestedReduce(label, escape);
    if (nested) return nested;
    return `"${label}" is filled at line ${this.lineOf(filled[0]!)}, and handed on at line ${this.lineOf(escape)} ("${this.shortText(escape.parent!.kind === k.ShorthandPropertyAssignment ? escape.parent!.parent! : escape.parent!)}"), ` +
      'where code may put other data into it. ' + (typedBy ? 'Fill it where it is read, with its methods that take the data, and pass on what is read of it' : this.fillAdvice(name, label, escape));
  }

  /**
   * The accumulator of a reduce handed on as the seed of another reduce inside its callback (`todos.reduce((all, todo) =>
   * todo.comments()?.reduce((all, comment) => ..., all) ?? all, [])`): what to write instead, one list reduced once.
   */
  private nestedReduce(label: string, escape: Ast.Node): string | undefined {
    const k = this.kind;
    let callback: Ast.Node | undefined = escape.parent;
    while (callback && !this.isFunctionLiteral(callback)) callback = callback.parent;
    const accumulator = callback && (callback as FnNode).parameters[0]?.name;
    if (accumulator?.kind !== k.Identifier || this.text(accumulator) !== label) return undefined;
    const outer = this.skipOuterUp(callback!.parent);
    const outerMember = outer.kind === k.CallExpression && same((outer as Ast.CallExpression).arguments[0], this.outermost(callback!))
      ? this.calleeMember((outer as Ast.CallExpression).expression) : undefined;
    if (!outerMember?.name?.startsWith('reduce') || !outerMember.receiver) return undefined;
    // The reduce inside the callback that is seeded with the accumulator.
    let inner: { call: Ast.CallExpression; receiver: Ast.Node } | undefined;
    const visit = (node: Ast.Node): void => {
      if (inner) return;
      if (node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const member = this.calleeMember(call.expression);
        const seed = call.arguments[1] && this.skipOuter(call.arguments[1]);
        if (member?.name?.startsWith('reduce') && member.receiver && seed?.kind === k.Identifier && this.text(seed) === label) {
          inner = { call, receiver: member.receiver };
          return;
        }
      }
      node.forEachChild(visit);
    };
    visit((callback as FnNode).body!);
    if (!inner) return undefined;
    const { call, receiver } = inner;
    const item = (callback as FnNode).parameters[1]?.name;
    const items = this.shortText(receiver);
    // `todo.comments()?.reduce(...)`: the list may be missing.
    const each = (call.expression as Ast.PropertyAccessExpression).questionDotToken ? `${items} ?? []` : items;
    const flat = item?.kind === k.Identifier
      ? `${this.shortText(outerMember.receiver)}.flatMap((${this.text(item)}) => ${each}).reduce(...)`
      : `list.flatMap((item) => ${each}).reduce(...)`;
    return `"${label}" is handed on at line ${this.lineOf(call)} as the seed of the reduce over "${items}" inside the ` +
      `reduce that fills it, and the compiler does not follow what that reduce puts into it. Make one list of the items first and ` +
      `reduce it once: ${flat}`;
  }

  /**
   * What to write instead of handing a container on: a callback written where its lists
   * are handed to it (`m.forEach((list) => list.push(todo))`), or the fill where it is read,
   * in the form its kind takes (`m.set(key, todo)`, `rec[key] = todo`).
   */
  private fillAdvice(name: Ast.Node, label: string, escape: Ast.Node): string {
    const k = this.kind;
    if (escape.kind === k.CallExpression) {
      const callee = this.skipOuter((escape as Ast.CallExpression).expression);
      const callback = (escape as Ast.CallExpression).arguments.find((arg) => !this.isFunctionLiteral(this.skipOuter(arg)) &&
        this.checker.getSignaturesOfType(this.typeAt(arg), this.host.backend.sync.SignatureKind.Call).length > 0);
      if (callee.kind === k.PropertyAccessExpression && callback) {
        return `"${this.text(callback)}" is given its lists, and what it puts into them is not followed: write the function there, ` +
          `${this.text(callee)}((list) => list.push(todo)), or call it with each list and what to put in, ${this.text(callback)}(list, todo), when it is a function of this module that puts in only what it is given`;
      }
    }
    const type = this.withoutNullishType(this.typeAt(name));
    const kind = type.getSymbol()?.name ?? '';
    const { IndexKind } = this.host.backend.sync;
    const held = /Map$/.test(kind) ? this.facts.typeArguments(type)[1]
      : this.isRecordType(type) ? this.checker.getIndexTypeOfType(type, IndexKind.String) ?? this.checker.getIndexTypeOfType(type, IndexKind.Number) : undefined;
    const lists = !!held && this.facts.isList(this.withoutNullishType(held));
    const form = /Map$/.test(kind) ? (lists ? `${label}.set(key, [...(${label}.get(key) ?? []), todo])` : `${label}.set(key, todo)`)
      : /Set$/.test(kind) ? `${label}.add(todo)`
      : this.isRecordType(type) ? (lists ? `(${label}[key] ??= []).push(todo)` : `${label}[key] = todo`)
      : `${label}.push(todo)`;
    return `Fill it where it is read (${form}), and pass on what is read of it, or fill it in a function of this module given what it puts in (fill(${label}, todo))`;
  }

  /**
   * The expression standing for a list kept in a container (`m.get(key)`, `rec[key]`), past
   * what makes one when it is missing (`rec[key] ??= []`, `m.get(key) ?? []`,
   * `rec[key] ?? (rec[key] = [])`). Undefined when the container is not read by key, or the
   * element is assigned (`rec[key] = list`, a put of its own).
   */
  private elementOfContainer(container: Ast.Node, unwrap: (node: Ast.Node) => Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    const parent = container.parent;
    let element: Ast.Node | undefined;
    if (parent?.kind === k.ElementAccessExpression && same((parent as Ast.ElementAccessExpression).expression, container)) element = parent;
    else if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, container) &&
        (parent as Ast.PropertyAccessExpression).name.text === 'get' && parent.parent?.kind === k.CallExpression &&
        same((parent.parent as Ast.CallExpression).expression, parent)) element = parent.parent;
    // A record's list under a name (`rec.own.push(todo)`, `(rec.own ??= []).push(todo)`).
    else if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, container) &&
        !(parent.parent?.kind === k.CallExpression && same((parent.parent as Ast.CallExpression).expression, parent)) &&
        this.isRecordType(this.typeAt(container)) && this.isContainerType(this.typeAt(parent))) element = parent;
    if (!element) return undefined;
    let at = unwrap(element);
    for (;;) {
      const up = at.parent;
      if (!up || up.kind !== k.BinaryExpression || !same((up as Ast.BinaryExpression).left, at)) return at;
      const operator = (up as Ast.BinaryExpression).operatorToken.kind;
      if (operator === k.EqualsToken) return undefined;
      if (![k.QuestionQuestionToken, k.BarBarToken, k.QuestionQuestionEqualsToken, k.BarBarEqualsToken].includes(operator)) return at;
      at = unwrap(up);
    }
  }

  /**
   * The lists a container hands out where they may be filled (`for (const list of
   * m.values())`, `m.forEach((list) => ...)`, `Object.values(rec)`, `const [first] =
   * lists`): the bindings or expressions that are its lists, which are followed as it is.
   * Only items that are lists or collections themselves; a list of todos hands out
   * todos, which nothing fills. Undefined when `node` is not used this way.
   */
  private takenOut(node: Ast.Node, unwrap: (node: Ast.Node) => Ast.Node): Ast.Node[] | undefined {
    const k = this.kind;
    const parent = node.parent;
    if (!parent) return undefined;
    const iterable = (expression: Ast.Node) => (this.holdsContainers(this.typeAt(expression)) ? [expression] : []);
    const item = (expression: Ast.Node) => (this.isContainerType(this.typeAt(expression)) ? [expression] : []);
    const bound = (name: Ast.Node) => (name.kind !== k.Identifier || this.isContainerType(this.typeAt(name)) ? [name] : []);
    // A function named elsewhere (`lists.forEach(fill)`) is not followed: it is where they may be filled.
    const parameter = (callback: Ast.Node | undefined, index: number, at: Ast.Node): Ast.Node[] => {
      const fn = callback && this.skipOuter(callback);
      if (!fn || !this.isFunctionLiteral(fn)) return iterable(node).length ? [at] : [];
      const declared = fn.parameters[index];
      return declared ? bound(declared.name) : [];
    };
    if (parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).expression, node)) {
      const call = parent.parent;
      if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, parent)) return undefined;
      const method = (parent as Ast.PropertyAccessExpression).name.text;
      const args = (call as Ast.CallExpression).arguments;
      const result = unwrap(call);
      const out: Ast.Node[] = [];
      if (ITEM_CALLBACKS.has(method)) out.push(...parameter(args[0], 0, call));
      else if (method === 'reduce' || method === 'reduceRight') out.push(...parameter(args[0], 1, call));
      if (SAME_ITEMS.has(method)) out.push(...iterable(result));
      if (ONE_ITEM.has(method)) out.push(...item(result));
      return ITEM_CALLBACKS.has(method) || SAME_ITEMS.has(method) || ONE_ITEM.has(method) || method === 'reduce' || method === 'reduceRight' ? out : undefined;
    }
    // `Object.values(rec)`, `Object.entries(rec)`, `Array.from(m)`, `Array.from(m, ([key, list]) => ...)`.
    if (parent.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], node)) {
      const callee = this.text(this.skipOuter((parent as Ast.CallExpression).expression));
      if (callee === 'Object.values' || callee === 'Object.entries' || (callee === 'Array.from' && (parent as Ast.CallExpression).arguments.length === 1)) {
        return iterable(unwrap(parent));
      }
      if (callee === 'Array.from') return parameter((parent as Ast.CallExpression).arguments[1], 0, parent);
      return undefined;
    }
    // `for (const list of lists)`, `for (const [key, list] of m)`.
    if (parent.kind === k.ForOfStatement && same((parent as Ast.ForOfStatement).expression, node)) {
      const initializer = (parent as Ast.ForOfStatement).initializer;
      if (initializer.kind === k.VariableDeclarationList) {
        const declared = (initializer as Ast.VariableDeclarationList).declarations[0];
        return declared ? bound(declared.name) : [];
      }
      return iterable(node).length ? [initializer] : [];
    }
    // `[...m.values()]`.
    if (parent.kind === k.SpreadElement && parent.parent?.kind === k.ArrayLiteralExpression) return iterable(unwrap(parent.parent));
    // `const [first] = lists`, `const { open } = rec`.
    if (parent.kind === k.VariableDeclaration && same((parent as Ast.VariableDeclaration).initializer, node) &&
        ((parent as Ast.VariableDeclaration).name.kind === k.ArrayBindingPattern || (parent as Ast.VariableDeclaration).name.kind === k.ObjectBindingPattern)) {
      return [(parent as Ast.VariableDeclaration).name];
    }
    return undefined;
  }

  /** Whether values of a type are lists or collections the code can put into: an array, a `Map`, a `Set`, a record, or a tuple holding one. */
  protected isContainerType(type: Sync.Type, depth = 0): boolean {
    const { TypeFlags, SignatureKind } = this.host.backend.sync;
    const base = this.withoutNullishType(type);
    if (base.flags & TypeFlags.Union) return (base as Sync.UnionOrIntersectionType).getTypes().some((member) => this.isContainerType(member, depth));
    if (!(base.flags & TypeFlags.Object)) return false;
    if (this.facts.isArray(base)) return true;
    if (this.checker.isTupleType(base)) return depth < 3 && this.facts.typeArguments(base).some((arg) => this.isContainerType(arg, depth + 1));
    if (/^(Readonly)?(Weak)?(Map|Set)$/.test(base.getSymbol()?.name ?? '')) return true;
    if (this.facts.direct(base).length || this.checker.getSignaturesOfType(base, SignatureKind.Call).length) return false;
    return this.checker.getIndexInfosOfType(base).length > 0;
  }

  /** Whether values of a type are records keyed by strings or numbers (`Record<string, Todo[]>`), not lists, collections or schema objects. */
  protected isRecordType(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const base = this.withoutNullishType(type);
    return !!(base.flags & TypeFlags.Object) && !this.facts.isArray(base) && !this.checker.isTupleType(base) &&
      !/^(Readonly)?(Weak)?(Map|Set)$/.test(base.getSymbol()?.name ?? '') && this.isContainerType(base);
  }

  /** Whether a list, collection, record or iterator holds lists or collections (see `isContainerType`). */
  private holdsContainers(type: Sync.Type): boolean {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    const base = this.withoutNullishType(type);
    if (base.flags & TypeFlags.Union) return (base as Sync.UnionOrIntersectionType).getTypes().some((member) => this.holdsContainers(member));
    if (!(base.flags & TypeFlags.Object)) return false;
    if (this.facts.isArray(base) || this.checker.isTupleType(base) || /^(Readonly)?(Weak)?(Map|Set)$|Iterator|Iterable|Generator/.test(base.getSymbol()?.name ?? '')) {
      return this.facts.typeArguments(base).some((arg) => this.isContainerType(arg));
    }
    const index = this.checker.getIndexTypeOfType(base, IndexKind.String) ?? this.checker.getIndexTypeOfType(base, IndexKind.Number);
    return !!index && this.isContainerType(index);
  }

  /**
   * The calls of the module that hand on a value of a name, something in it or a `const` that names it again (`add(rows,
   * todo)`, `add(byKind.open, todo)`, `const more = rows; add(more, todo)`). By the syntax alone.
   */
  private handedTo(name: string): readonly HandedCall[] {
    if (!this.callsHanding) {
      const k = this.kind;
      const found = this.callsHanding = new Map<string, HandedCall[]>();
      const names: { name: string; of: string }[] = [];
      const visit = (node: Ast.Node): void => {
        if (node.kind === k.CallExpression) {
          const callee = this.skipOuter((node as Ast.CallExpression).expression);
          const builtin = callee.kind === k.PropertyAccessExpression && /^(Object|Array|JSON|Math|Promise|console)$/.test(this.text((callee as Ast.PropertyAccessExpression).expression));
          if (!builtin) for (const [index, argument] of (node as Ast.CallExpression).arguments.entries()) {
            const given = this.rootName(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument);
            if (given !== undefined) found.set(given, [...found.get(given) ?? [], { call: node as Ast.CallExpression, index }]);
          }
        } else if (node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).name.kind === k.Identifier && (node as Ast.VariableDeclaration).initializer) {
          const of = this.rootName((node as Ast.VariableDeclaration).initializer!);
          if (of !== undefined) names.push({ name: ((node as Ast.VariableDeclaration).name as Ast.Identifier).text, of });
        }
        node.forEachChild(visit);
      };
      visit(this.sourceFile);
      for (let pass = 0, grew = true; grew && pass < 4; pass++) {
        grew = false;
        for (const { name: again, of } of names) for (const each of found.get(again) ?? []) {
          if (again === of || found.get(of)?.includes(each)) continue;
          found.set(of, [...found.get(of) ?? [], each]);
          grew = true;
        }
      }
    }
    return this.callsHanding.get(name) ?? [];
  }

  /** The name a value is read from (`rows`, `byKind.open!`, `m.get(key)`), by the syntax. */
  private rootName(value: Ast.Node): string | undefined {
    const k = this.kind;
    let at = this.skipOuter(value);
    for (;;) {
      if (at.kind === k.Identifier) return (at as Ast.Identifier).text;
      if (at.kind === k.PropertyAccessExpression || at.kind === k.ElementAccessExpression) at = this.skipOuter((at as Ast.PropertyAccessExpression).expression);
      else if (at.kind === k.CallExpression && this.calleeMember((at as Ast.CallExpression).expression)?.name === 'get') at = this.skipOuter((at as Ast.CallExpression).expression);
      else return undefined;
    }
  }

  /** Whether a function is handed a value of this name, or its member, and puts something into it (see `putsOf`). */
  private filledElsewhere(name: string, member: string | undefined): boolean {
    const key = name + '\0' + (member ?? '');
    let answer = this.filledByOthers.get(key);
    if (answer === undefined) {
      this.filledByOthers.set(key, false);
      answer = this.handedTo(name).some(({ call, index }) => this.calleeBodies(call).some((fn) => fn.body && !fn.typeParameters?.length &&
        // (The container itself, whose member the function fills, or the member.)
        this.putsOf(fn, index, member !== undefined && this.skipOuter(call.arguments[index]!).kind === this.kind.Identifier ? member : undefined).length > 0));
      this.filledByOthers.set(key, answer);
    }
    return answer;
  }

  /**
   * What a function puts into the container it is given as its parameter `index`, or into its `member` (`rows.push(extra)`,
   * `rows[0] = extra`, also through a function it hands it to): for each, the parameters it is or is made of,
   * undefined when it is something else, and where. Its nodes may be of another module: only its syntax and types are asked, nothing in it is resolved.
   */
  protected putsOf(fn: FnNode, index: number, member?: string, depth = 0): { from: readonly number[] | undefined; at: Ast.Node }[] {
    const k = this.kind;
    // (One of a rest parameter's too: `fill(todo, ...lists)`.)
    const last = fn.parameters.at(-1);
    const parameter = fn.parameters[index] ?? (last?.dotDotDotToken ? last : undefined);
    if (!fn.body || !parameter || parameter.name.kind !== k.Identifier || depth > 4) return [];
    // (`extra = other; rows.push(extra)`: not what the call gives.)
    const assigned = new Set<string>();
    const assignments = (node: Ast.Node): void => {
      if (this.isAssignment(node) && node.left.kind === k.Identifier) assigned.add((node.left as Ast.Identifier).text);
      node.forEachChild(assignments);
    };
    assignments(fn.body);
    // The parameters a value put in is (`extra`, `[extra]`, an item of `extras`), undefined for anything else that may be data.
    const from = (value: Ast.Node, deep = 0): number[] | undefined => {
      const inner = this.skipOuter(value.kind === k.SpreadElement ? (value as Ast.SpreadElement).expression : value);
      const all = (values: readonly Ast.Node[]) => {
        const each = values.map((one) => from(one, deep + 1));
        return each.every((one) => one) ? each.flatMap((one) => one!) : undefined;
      };
      if (deep > 6) return undefined;
      if (inner.kind === k.ArrayLiteralExpression) return all((inner as Ast.ArrayLiteralExpression).elements);
      if (inner.kind === k.ConditionalExpression) return all([(inner as Ast.ConditionalExpression).whenTrue, (inner as Ast.ConditionalExpression).whenFalse]);
      if (inner.kind !== k.Identifier) return this.holdsSchema(inner) ? undefined : [];
      if (assigned.has((inner as Ast.Identifier).text)) return undefined;
      const declaration = this.declarationOf(inner);
      const at = fn.parameters.findIndex((each) => same(each, declaration));
      if (at >= 0) return fn.parameters[at]!.dotDotDotToken ? undefined : [at];
      const list = declaration?.parent;
      if (declaration?.kind === k.VariableDeclaration && list?.parent?.kind === k.ForOfStatement) return from((list.parent as Ast.ForOfStatement).expression, deep + 1);
      if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer) return from((declaration as Ast.VariableDeclaration).initializer!, deep + 1);
      if (declaration?.kind === k.Parameter && list && this.isFunctionLiteral(list) && same(list.parameters[0], declaration) && list.parent?.kind === k.CallExpression) {
        const member = this.calleeMember((list.parent as Ast.CallExpression).expression);
        if (member?.name === 'forEach') return from(member.receiver, deep + 1);
      }
      return this.holdsSchema(inner) ? undefined : [];
    };
    const wide: { names?: (node: Ast.Node) => boolean } = {};
    const puts = this.syntacticPuts(parameter.name as Ast.Identifier, member, wide).map((at) => ({ from: from(at), at }));
    const name = (parameter.name as Ast.Identifier).text;
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const callee = this.skipOuter(call.expression);
        for (const [position, argument] of call.arguments.entries()) {
          // The container (also whole where its member is what is filled), or a list taken out of it.
          const given = this.skipOuter(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument);
          const whole = given.kind === k.Identifier && (given as Ast.Identifier).text === name && same(this.declarationOf(given), parameter);
          if (!whole && !wide.names?.(given)) continue;
          // `Array.prototype.push.call(rows, extra)`
          const run = position === 0 ? this.calleeMember(callee) : undefined;
          if ((run?.name === 'call' || run?.name === 'apply') && FILLERS.has(this.calleeMember(run.receiver)?.name ?? '')) {
            puts.push(...call.arguments.slice(1).map((at) => ({ from: from(at), at: at as Ast.Node })));
            continue;
          }
          for (const inner of this.calleeBodies(call)) {
            if (same(inner, fn)) continue;
            for (const put of this.putsOf(inner, position, whole ? member : undefined, depth + 1)) {
              const passed = put.from?.map((each) => call.arguments[each]);
              if (!passed || passed.some((each) => !each || each.kind === k.SpreadElement)) puts.push({ from: undefined, at: put.at });
              else puts.push(...passed.map((each) => ({ from: from(each!), at: each! as Ast.Node })));
            }
          }
        }
      }
      node.forEachChild(visit);
    };
    visit(fn.body);
    return puts.filter((put) => !put.from || put.from.some((each) => each !== index));
  }

  /** Whether a value carries schema data, or holds some. */
  private holdsSchema(value: Ast.Node): boolean {
    return this.carriedAt(value).length > 0 || this.heldTypenames(this.typeAt(value)).length > 0;
  }

  /** `helperFills` of a function of another module: the arguments it puts in, or why not. */
  private foreignFills(call: Ast.CallExpression, fn: FnNode, index: number, label: string, member: string | undefined): Ast.Node[] | string | undefined {
    if (fn.typeParameters?.length) return undefined;
    const out: Ast.Node[] = [];
    for (const { from, at } of this.putsOf(fn, index, member)) {
      const given = from?.filter((each) => each !== index).map((each) => call.arguments[each]);
      if (!given || given.some((each) => !each || each.kind === this.kind.SpreadElement)) {
        const name = this.functionName(fn) ?? this.text(call.expression);
        return `"${label}" is filled by "${name}" at ${this.host.position(at)} with "${this.shortText(at)}", which "${name}" is not given as an argument, ` +
          `so the compiler cannot tell what it is. Give "${name}" what it puts in (${name}(${label}, todo), putting in todo as it is), or fill "${label}" where it is read`;
      }
      out.push(...given as Ast.Node[]);
    }
    return out;
  }

  /**
   * What a function of this module puts into the container a call hands it (`addTo(groups,
   * key, todo)`), as this call passes it: the arguments it puts in. Why not, when it puts
   * in what it does not get through its parameters or hands the container on. Undefined
   * when the function is not one whose fills are followed.
   */
  private helperFills(call: Ast.CallExpression, fn: FnNode, node: Ast.Node, label: string, typedBy?: readonly Sync.Type[], member?: string): Ast.Node[] | string | undefined {
    const k = this.kind;
    const index = call.arguments.findIndex((arg) => same(arg, node));
    const parameter = index >= 0 ? fn.parameters[index] : undefined;
    if (!parameter || parameter.dotDotDotToken || parameter.name.kind !== k.Identifier || !fn.body || this.helpersFilling.has(fn)) return undefined;
    if (fn.getSourceFile().fileName !== this.file) return typedBy ? undefined : this.foreignFills(call, fn, index, label, member);
    // A package's object (`typedBy`): what the function's parameter takes is what its type's arguments are there
    // (`addTo<T>(box: Box<T>, row: T)`); a parameter typed without them hides what goes in.
    const inner = typedBy ? this.facts.typeArguments(this.withoutNullish(this.typeAt(parameter.name))) : undefined;
    if (inner && !inner.length) return `"${label}" is handed to "${this.functionName(fn) ?? this.text(call.expression)}" at line ${this.lineOf(call)} as a "${this.text(parameter.type ?? parameter.name)}", whose methods may put other data into it that the compiler does not follow. Type the parameter with what it holds (Box<Todo>), or fill "${label}" where it is read`;
    this.helpersFilling.add(fn);
    let puts: Ast.Node[] | string | undefined;
    try {
      puts = this.fillsOf(parameter.name as Ast.Identifier, label, member, true, inner);
    } finally {
      this.helpersFilling.delete(fn);
    }
    if (puts === undefined) return [];
    if (typeof puts === 'string') return puts;
    const name = this.functionName(fn) ?? this.text(call.expression);
    const out: Ast.Node[] = [];
    for (const put of puts) {
      const value = this.resolve(put.kind === k.SpreadElement ? (put as Ast.SpreadElement).expression : put);
      if (value === CYCLE) continue;
      const indexes = new Set<number>();
      let lost = !!value.why || !!value.members || !!value.lazy;
      for (const target of value.targets) {
        const root = target.root;
        const slot = root.kind === 'fragment' && this.fragmentFns.get(root) === fn ? this.entryOf(fn)?.slots.find((candidate) => candidate.fragment === root.name) : undefined;
        if (slot && !slot.path.length && target.set === root.set) indexes.add(slot.index);
        else lost = true;
      }
      if (value.param) {
        if (same(value.param.fn, fn) && !value.param.path.length) indexes.add(value.param.index);
        else lost = true;
      }
      for (const at of indexes) {
        const arg = call.arguments[at];
        if (at === index) continue;
        if (!arg || arg.kind === k.SpreadElement) lost = true;
        else out.push(arg);
      }
      if (lost) {
        return `"${label}" is filled by "${name}" at line ${this.lineOf(put)} with "${this.shortText(put)}", which "${name}" is not given as an argument, ` +
          `so the compiler cannot tell what it is. Give "${name}" what it puts in (${name}(${label}, todo), putting in todo as it is), or fill "${label}" where it is read`;
      }
    }
    return out;
  }

  /** Whether a value is made of a container's own lists: they are taken out of it, or held in a list or object written there (see `syntacticPuts`). */
  private partOf(inner: Ast.Node, named: (node: Ast.Node) => boolean, whole: (node: Ast.Node) => boolean): boolean {
    const k = this.kind;
    if (inner.kind === k.ArrayLiteralExpression) return (inner as Ast.ArrayLiteralExpression).elements.some((each) => (each.kind === k.SpreadElement
      ? named((each as Ast.SpreadElement).expression) && this.holdsContainers(this.typeAt((each as Ast.SpreadElement).expression)) : named(each)));
    if (inner.kind === k.ObjectLiteralExpression) return (inner as Ast.ObjectLiteralExpression).properties.some((each) =>
      (each.kind === k.PropertyAssignment && named((each as Ast.PropertyAssignment).initializer)) || (each.kind === k.ShorthandPropertyAssignment && named((each as Ast.ShorthandPropertyAssignment).name)));
    if (inner.kind === k.BinaryExpression) return named((inner as Ast.BinaryExpression).right) && !this.isComparison((inner as Ast.BinaryExpression).operatorToken.kind);
    if (inner.kind !== k.CallExpression) return false;
    const { expression, arguments: given } = inner as Ast.CallExpression;
    const member = this.calleeMember(expression);
    // The same list (`rows.sort()`), or what holds its lists: `groups.values()`, `lists.filter(...)`, `Object.values(rec)`.
    if (member && named(member.receiver)) return RETURNS_RECEIVER.has(member.name ?? '') || this.isContainerType(this.typeAt(inner)) && this.holdsContainers(this.typeAt(member.receiver)) || this.holdsContainers(this.typeAt(inner));
    // (By the identifier: `text` reads this module's source, and the code may be another's.)
    const global = member && this.skipOuter(member.receiver);
    return global?.kind === k.Identifier && /^(Object|Array)$/.test((global as Ast.Identifier).text) && given.some((each) => (named(each) || whole(each)) && this.holdsContainers(this.typeAt(each)));
  }

  private isComparison(operator: number): boolean {
    const k = this.kind;
    return ([k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken, k.InKeyword, k.InstanceOfKeyword] as number[]).includes(operator);
  }

  /** The names a node binds to lists taken out of a container (`for (const list of groups.values())`, `lists.forEach((list) => ...)`, a pattern, `at = groups.get(key)`). */
  private takenFrom(node: Ast.Node, named: (node: Ast.Node) => boolean): string[] {
    const k = this.kind;
    const out: string[] = [];
    const bind = (name: Ast.Node | undefined, value?: Ast.Node): void => {
      if (name?.kind === k.Identifier) {
        const type = this.typeAt(value ?? name);
        if (this.isContainerType(type) || this.holdsContainers(type)) out.push((name as Ast.Identifier).text);
      } else if (name?.kind === k.ArrayBindingPattern || name?.kind === k.ObjectBindingPattern) {
        for (const each of (name as Ast.ArrayBindingPattern).elements) if (each.kind === k.BindingElement) bind((each as Ast.BindingElement).name);
      }
    };
    if (node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).initializer && named((node as Ast.VariableDeclaration).initializer!)) bind((node as Ast.VariableDeclaration).name);
    else if (node.kind === k.ForOfStatement && named((node as Ast.ForOfStatement).expression)) {
      const { initializer } = node as Ast.ForOfStatement;
      if (initializer.kind === k.VariableDeclarationList) for (const each of (initializer as Ast.VariableDeclarationList).declarations) bind(each.name);
    } else if (this.isAssignment(node) && node.left.kind === k.Identifier && named(node.right)) bind(node.left, node.right);
    else if (node.kind === k.CallExpression) {
      const member = this.calleeMember((node as Ast.CallExpression).expression);
      const fn = (node as Ast.CallExpression).arguments[0] && this.skipOuter((node as Ast.CallExpression).arguments[0]!);
      if (fn && this.isFunctionLiteral(fn) && member && (named(member.receiver) || (node as Ast.CallExpression).arguments.some((each) => named(each)))) {
        for (const parameter of fn.parameters) bind(parameter.name);
      }
    }
    return out;
  }

  /**
   * What the code in a container's scope puts into it, read from the syntax alone: the
   * arguments of `push`/`set`/... called on its name, on a `const` that names it again
   * or on either branch of a conditional, and what is assigned to an element of it. With
   * `member`, through that property of it (`acc.open.push(todo)`). A superset of what
   * `fillsOf` finds through the checker's references. `wide`: for a function whose code only
   * the syntax is asked of, also the lists taken out of it any way (`for (const list of
   * groups.values())`); it is given what tells whether a value is one of them.
   */
  private syntacticPuts(name: Ast.Identifier, member: string | undefined, wide?: { names?: (node: Ast.Node) => boolean }): Ast.Node[] {
    const k = this.kind;
    let scope: Ast.Node = name;
    while (scope.parent && !this.isFunctionBoundary(scope) && scope.kind !== k.SourceFile) scope = scope.parent;
    const names = new Set([name.text]);
    /** Names of lists taken out of it (`wide`). */
    const lists = new Set<string>();
    const whole = (node: Ast.Node) => {
      const inner = this.skipOuter(node);
      return inner.kind === k.Identifier && names.has((inner as Ast.Identifier).text);
    };
    const named = (node: Ast.Node): boolean => {
      const inner = this.skipOuter(node);
      if (inner.kind === k.ConditionalExpression) {
        return named((inner as Ast.ConditionalExpression).whenTrue) || named((inner as Ast.ConditionalExpression).whenFalse);
      }
      if (wide && (inner.kind === k.Identifier ? lists.has((inner as Ast.Identifier).text) : this.partOf(inner, named, whole))) return true;
      if (member) {
        // `groups[todo.done ? 'a' : 'b']`: the member, when the key may name it.
        if (inner.kind === k.ElementAccessExpression) {
          const base = this.skipOuter((inner as Ast.ElementAccessExpression).expression);
          return base.kind === k.Identifier && names.has((base as Ast.Identifier).text) && this.mayBeKey((inner as Ast.ElementAccessExpression).argumentExpression, member);
        }
        return inner.kind === k.PropertyAccessExpression && (inner as Ast.PropertyAccessExpression).name.text === member &&
          this.skipOuter((inner as Ast.PropertyAccessExpression).expression).kind === k.Identifier &&
          names.has((this.skipOuter((inner as Ast.PropertyAccessExpression).expression) as Ast.Identifier).text);
      }
      if (inner.kind === k.Identifier) return names.has((inner as Ast.Identifier).text);
      // A list kept in it (`m.get(key)!`, `rec[key] ??= []`, `rec[key] ?? (rec[key] = [])`).
      if (inner.kind === k.ElementAccessExpression || inner.kind === k.PropertyAccessExpression) return named((inner as Ast.ElementAccessExpression).expression);
      if (inner.kind === k.CallExpression) {
        const get = this.calleeMember((inner as Ast.CallExpression).expression);
        return get?.name === 'get' && named(get.receiver);
      }
      if (inner.kind === k.BinaryExpression) {
        const operator = (inner as Ast.BinaryExpression).operatorToken.kind;
        return [k.QuestionQuestionToken, k.BarBarToken, k.QuestionQuestionEqualsToken, k.BarBarEqualsToken].includes(operator) &&
          named((inner as Ast.BinaryExpression).left);
      }
      return false;
    };
    if (wide) wide.names = named;
    const puts: Ast.Node[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.CallExpression) {
        const member = this.calleeMember((node as Ast.CallExpression).expression);
        if (member && FILLERS.has(member.name ?? '') && named(member.receiver)) puts.push(...(node as Ast.CallExpression).arguments);
      } else if (this.isAssignment(node) && node.left.kind === k.ElementAccessExpression && named((node.left as Ast.ElementAccessExpression).expression)) {
        puts.push(node.right);
      } else if (!member && node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).name.kind === k.Identifier &&
          (node as Ast.VariableDeclaration).initializer && named((node as Ast.VariableDeclaration).initializer!)) {
        // `const out = list`: what is put in through `out` counts too (a later declaration is found on the next pass).
        names.add(((node as Ast.VariableDeclaration).name as Ast.Identifier).text);
      }
      if (wide) for (const taken of this.takenFrom(node, named)) lists.add(taken);
      node.forEachChild(visit);
    };
    for (let pass = 0, size = 0; pass < 4 && size !== names.size + lists.size; pass++) {
      size = names.size + lists.size;
      puts.length = 0;
      visit(scope);
    }
    return puts;
  }

  /** The node a parenthesized or asserted expression is in, past the wrappers. */
  protected skipOuterUp(node: Ast.Node | undefined): Ast.Node {
    const k = this.kind;
    let up = node;
    while (up && (up.kind === k.ParenthesizedExpression || up.kind === k.AsExpression || up.kind === k.SatisfiesExpression)) up = up.parent;
    return up ?? this.sourceFile;
  }

  /** `[]`, `{}`, `new Map()`: a container the code makes empty. */
  protected isEmptyContainer(inner: Ast.Node): boolean {
    if (inner.kind === this.kind.NewExpression) return !(inner as Ast.NewExpression).arguments?.length && this.isContainer(inner);
    return this.isEmptyLiteral(inner);
  }

  /**
   * `[]`, `[a, b]`, `new Map(...)`, `new Set(...)`, `new Array()`, and the new list a built-in gives back (`todos.filter(...)`,
   * `Array.from(todos)`, `[...todos].sort(...)`): a list or collection the code makes.
   */
  protected isContainer(node: Ast.Node): boolean {
    const k = this.kind;
    const inner = this.skipOuter(node);
    if (inner.kind === k.ArrayLiteralExpression) return true;
    if (inner.kind === k.CallExpression) return this.makesList(inner as Ast.CallExpression);
    if (inner.kind === k.ConditionalExpression) {
      return this.isContainer((inner as Ast.ConditionalExpression).whenTrue) && this.isContainer((inner as Ast.ConditionalExpression).whenFalse);
    }
    // `const byId: Record<string, Todo> = {}`, filled with `byId[todo.id] = todo`.
    if (inner.kind === k.ObjectLiteralExpression) return !(inner as Ast.ObjectLiteralExpression).properties.length;
    // `m.get(key) ?? []`: the list in a container, or a new one.
    if (inner.kind === k.BinaryExpression) {
      const binary = inner as Ast.BinaryExpression;
      return (binary.operatorToken.kind === k.QuestionQuestionToken || binary.operatorToken.kind === k.BarBarToken) && this.isContainer(binary.right);
    }
    if (inner.kind !== k.NewExpression) return false;
    const callee = this.skipOuter((inner as Ast.NewExpression).expression);
    if (callee.kind !== k.Identifier || !['Map', 'Set', 'WeakMap', 'WeakSet', 'Array'].includes((callee as Ast.Identifier).text)) return false;
    const declaration = this.declarationOf(callee);
    return !declaration || isExternalPath(declaration.getSourceFile().fileName);
  }

  /** What a `reduce` callback puts into the lists of the object it starts from (`acc.open.push(todo)` from `{ open: [], done: [] }`). */
  private accumulatorFills(parameter: Ast.ParameterDeclaration): Ast.Node[] | string | undefined {
    const k = this.kind;
    const name = parameter.name;
    const call = this.skipOuterUp(parameter.parent!.parent) as Ast.CallExpression;
    const start = this.skipOuter(call.arguments[1]!);
    if (name.kind !== k.Identifier || start.kind !== k.ObjectLiteralExpression) return undefined;
    const out: Ast.Node[] = [];
    for (const property of (start as Ast.ObjectLiteralExpression).properties) {
      const member = property.kind === k.PropertyAssignment && this.isContainer((property as Ast.PropertyAssignment).initializer) ? this.nameOfProperty(property.name) : undefined;
      const fills = member && this.fillsOf(name as Ast.Identifier, `${(name as Ast.Identifier).text}.${member}`, member);
      if (typeof fills === 'string') return fills || undefined;
      if (fills) out.push(...fills);
    }
    return out.length ? out : undefined;
  }

  /** For `isContainer`: a call of a built-in that returns a list nothing else holds. */
  private makesList(call: Ast.CallExpression): boolean {
    const member = this.calleeMember(call.expression);
    const name = member?.name;
    if (!member || !name) {
      const callee = this.text(this.skipOuter(call.expression));
      return callee === 'Array' || (callee === 'structuredClone' && !!call.arguments[0] && this.isContainerType(this.typeAt(call.arguments[0])));
    }
    // (Asked by name first, before the checker is.)
    if (RETURNS_RECEIVER.has(name) && name !== 'set' && name !== 'add') return this.isContainer(member.receiver);
    const owner = this.text(member.receiver);
    if (owner === 'Array') return name === 'from' || name === 'of';
    if (owner === 'Object') {
      return ['values', 'entries', 'fromEntries', 'groupBy'].includes(name) || (name === 'assign' && !!call.arguments[0] && this.isContainer(call.arguments[0]));
    }
    if (owner === 'Map') return name === 'groupBy';
    return NEW_LISTS.has(name) && this.facts.isArray(this.withoutNullishType(this.typeAt(member.receiver)));
  }

  /** A binding's value together with every value it is assigned later. */
  protected withWrites(value: Value, name: Ast.Identifier, writes: readonly Write[]): Value {
    const label = name.text;
    if (value.param) {
      return { targets: EMPTY.targets, why: `"${label}" is a parameter that is assigned to, so it does not hold what callers pass` };
    }
    const targets = [...value.targets];
    // Assigned what it held before and more (`list = list.concat(todos)`): resolved again from inside that.
    let cyclic = false;
    for (const write of writes) {
      let written: Value;
      let node: Ast.Node;
      const { unknownYet } = this;
      switch (write.kind) {
        case 'other':
          continue;
        case 'opaque':
          return {
            targets: EMPTY.targets,
            why: `"${label}" is assigned at line ${this.lineOf(write.node)} in a way the compiler cannot follow; assign it with "${label} = value" instead`,
          };
        case 'value':
          node = write.node;
          written = this.resolve(write.node);
          break;
        case 'element':
          node = write.source;
          written = { targets: this.resolve(write.source).targets };
          break;
        case 'member':
          node = write.at;
          written = this.resolveMember(write.at, write.source, write.name);
          break;
      }
      // Made of a binding nothing is known of yet (`rows = rows.map((row) => ({ ...row, text }))`): known in the next round.
      if (this.unknownYet !== unknownYet && !written.targets.length) written = CYCLE;
      if (written !== CYCLE && !written.targets.length && (this.carriedAt(node).length || this.isLooseWhy(written.why))) {
        return {
          targets: EMPTY.targets,
          why: written.why ?? `"${label}" is assigned at line ${this.lineOf(node)} a value that cannot be traced`,
        };
      }
      if (written === CYCLE) cyclic = true;
      targets.push(...written.targets);
    }
    return targets.length ? { targets: dedupeTargets(targets) } : cyclic && !value.why ? CYCLE : EMPTY;
  }

  protected resolveVariable(declaration: Ast.VariableDeclaration): Value {
    if (declaration.initializer) return this.resolve(declaration.initializer);
    // `for (const todo of todos)`
    const statement = declaration.parent?.parent;
    if (statement && statement.kind === this.kind.ForOfStatement) {
      const list = this.resolve((statement as Ast.ForOfStatement).expression);
      // The pages of a feed: each page keeps the members the page function returns.
      if (list !== CYCLE && list.page) return list;
      // What is iterated is reported already (a definition passed without its name): its elements say nothing more.
      if (list !== CYCLE && list.why === REPORTED && !list.targets.length) return list;
      // Data a container gives back typed loosely (`for (const key of m.keys())` of a `Map<object, number>`): why.
      if (list !== CYCLE && !list.targets.length && this.isLooseWhy(list.why)) return { targets: EMPTY.targets, why: list.why };
      return { targets: list.targets };
    }
    return EMPTY;
  }

  /**
   * An item (or a Map's key) an item callback of a list, Map or Set is handed (`m.forEach((value, key) => ...)`), typed so
   * that it says nothing of it (`object`, `unknown`), where the code put schema data in: what is read of it by a field's
   * name says why (see `heldLoosely`). Undefined for any other parameter.
   */
  private itemTypedLoosely(fn: FnNode, parameter: Ast.ParameterDeclaration): Value | undefined {
    const k = this.kind;
    let at: Ast.Node = fn;
    while (at.parent?.kind === k.ParenthesizedExpression) at = at.parent;
    const call = at.parent;
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], at)) return undefined;
    const member = this.calleeMember((call as Ast.CallExpression).expression);
    if (!member?.name || !ITEM_CALLBACKS.has(member.name)) return undefined;
    const index = fn.parameters.indexOf(parameter);
    if (index !== 0 && index !== 1) return undefined;
    if (!this.saysNothing(this.withoutNullish(this.typeAt(parameter)))) return undefined;
    if (index === 1 && !/^(Readonly)?(Map|Set)$/.test(this.withoutNullish(this.typeAt(member.receiver)).getSymbol()?.name ?? '')) return undefined;
    const held = this.resolve(member.receiver);
    if (held === CYCLE) return undefined;
    if (!held.targets.length) return this.isLooseWhy(held.why) ? { targets: EMPTY.targets, why: held.why } : undefined;
    const typenames = [...new Set(held.targets.map((target) => target.set.type))].join(' | ');
    return { targets: EMPTY.targets, why: this.looseWhy(`"${this.shortText((call as Ast.CallExpression).expression)}" hands "${this.text(parameter.name)}" ` +
      `the ${typenames} data put into "${this.shortText(member.receiver)}" typed ${this.checker.typeToString(this.typeAt(parameter))}, which says nothing of ` +
      `what is read of it (type what it holds as ${typenames})`, this.shortText(member.receiver)) };
  }

  protected resolveBindingElement(element: Ast.BindingElement): Value {
    const key = `binding:${keyOf(element)}`;
    const known = this.values.get(key);
    if (known) return known;
    const cycles = this.cycles;
    const value = this.resolveBindingElementUncached(element);
    // (Not while a state or a binding it depends on is worked out: what it found is incomplete, see `resolve`.)
    if (this.cycles === cycles || (!this.statesResolving.size && !this.inRounds)) this.values.set(key, value);
    return value;
  }

  private resolveBindingElementUncached(element: Ast.BindingElement): Value {
    const k = this.kind;
    const pattern = element.parent;
    const owner = pattern.parent;
    // `const [selected, setSelected] = useState<Todo | null>(null)`: one more name for what it is given.
    // `const [state, dispatch] = useReducer(reducer, initial)`: what the first state and the reducer's returns hold.
    const held = pattern.kind === k.ArrayBindingPattern && owner.kind === k.VariableDeclaration ? this.heldState(element) ?? this.heldReducer(element) : undefined;
    if (held) return held;
    // The state of a `useReducer` it does not follow, holding data: what the reducer returns may be any query's, whatever
    // the first state holds (which is all the library's result would say, see `libraryResult`).
    if (pattern.kind === k.ArrayBindingPattern && owner.kind === k.VariableDeclaration && same((pattern as Ast.ArrayBindingPattern).elements[0], element) &&
        element.name?.kind === k.Identifier) {
      const made = (owner as Ast.VariableDeclaration).initializer && this.skipOuter((owner as Ast.VariableDeclaration).initializer!);
      if (made?.kind === k.CallExpression && this.hookName((made as Ast.CallExpression).expression) === 'useReducer' && this.isExternalCall(made as Ast.CallExpression) &&
          (this.carriedAt(element.name).length || this.typeHolds(this.typeAt(element.name)))) {
        return { targets: EMPTY.targets, why: this.acrossRenders('"useReducer"') };
      }
    }
    let source: Value;
    if (owner.kind === k.VariableDeclaration) source = this.resolveVariable(owner as Ast.VariableDeclaration);
    else if (owner.kind === k.Parameter) source = this.resolveParameter(owner as Ast.ParameterDeclaration);
    else if (owner.kind === k.BindingElement) source = this.resolveBindingElement(owner as Ast.BindingElement);
    else return EMPTY;

    // Array patterns and rest elements keep reading from the same selection; the rest
    // of an object is the same object as far as reads go.
    if (pattern.kind === k.ArrayBindingPattern) {
      // A tuple kept by position (see the array literal in `resolveUncached`): the element at this one.
      const position = element.dotDotDotToken ? undefined : String((pattern as Ast.ArrayBindingPattern).elements.indexOf(element));
      if (position && !source.targets.length && (source.members?.has(position) || source.lazy?.has(position))) {
        return this.memberOf(source, position, element.name ?? element, undefined);
      }
      // A feed in a tuple (`const [feed, remove] = useFeed(user)`), or a list of pages: each element may be it.
      if (source.page || source.feed || source.lazy?.has('pages')) return source;
      return source.targets.length || !source.why ? { targets: source.targets } : { targets: EMPTY.targets, why: source.why };
    }
    if (element.dotDotDotToken) return source;

    const typenames = this.facts.direct(this.typeAt(pattern));
    const property = element.propertyName;
    if (property && property.kind === k.ComputedPropertyName && typenames.length) {
      const keys = this.keysOf((property as Ast.ComputedPropertyName).expression, element);
      return keys ? this.unionValues(keys.map((key) => this.bindingMember(element, source, typenames, key))) : EMPTY;
    }
    const name = this.nameOfProperty(property ?? element.name);
    if (name === undefined) return EMPTY;
    if (typenames.length) return this.bindingMember(element, source, typenames, name);
    // The pattern stands for the object it takes apart: a box a library made of schema data is read through it.
    return this.memberOf(source, name, element.name ?? element, source.targets.length && !source.members && !source.lazy ? pattern : undefined);
  }

  /** Whether a node is the list of dependencies of a React hook (`useEffect(fn, [a, b])`), which React compares and never calls. */
  protected isDependencyList(node: Ast.Node | undefined): boolean {
    const k = this.kind;
    if (node?.kind !== k.ArrayLiteralExpression) return false;
    let call: Ast.Node = node;
    while (call.parent && this.isWrapper(call.parent)) call = call.parent;
    const parent = call.parent;
    if (parent?.kind !== k.CallExpression || !same((parent as Ast.CallExpression).arguments[1], call)) return false;
    const hook = this.hookName((parent as Ast.CallExpression).expression);
    return !!hook && DEPENDENCY_HOOKS.has(hook) && this.isExternalCall(parent as Ast.CallExpression);
  }

  /**
   * The state of a `useState` set and read in one component (`const [selected, setSelected] =
   * useState<Todo | null>(null)`, then `setSelected(todo)`): one more name for the data it is
   * given, like `cond ? a : b`. Every value it gets is seen (`boundValues`): the initial one,
   * what a lazy initializer returns, each call of the setter and what each updater returns
   * (`previous`, the state as it was, adds nothing). Each is null or undefined, an empty list,
   * or data the compiler traces; the setter is only called, never handed on. A read through it is
   * selected whatever its conditions (late): the state may hold an object of an earlier render's
   * result, fetched under that render's conditions. Undefined for anything else, which stays
   * the diagnostic of state that keeps data across renders.
   */
  protected heldState(element: Ast.BindingElement): Value | undefined {
    const k = this.kind;
    const pattern = element.parent as Ast.ArrayBindingPattern;
    // State is followed in the module that declares it: another file's is never this component's.
    if (element.getSourceFile() !== this.sourceFile || element.dotDotDotToken || !same(pattern.elements[0], element)) return undefined;
    const initializer = (pattern.parent as Ast.VariableDeclaration).initializer;
    const made = initializer && this.skipOuter(initializer);
    if (made?.kind !== k.CallExpression || this.hookName((made as Ast.CallExpression).expression) !== 'useState' ||
        !this.isExternalCall(made as Ast.CallExpression)) return undefined;
    const key = keyOf(element);
    const known = this.heldStates.get(key);
    if (known !== undefined) return known ?? undefined;
    // The state set from what it holds (`setOrder([...order].reverse())`, an updater's `previous`):
    // what it was found to hold so far, while that is worked out. Nothing computed meanwhile is
    // kept, as for any value that depends on itself (see `resolve`).
    const partial = this.heldSoFar(key);
    if (partial) return partial;
    this.statesResolving.set(key, CYCLE);
    const back = this.apart();
    const cycles = this.cycles;
    let result: Value | undefined;
    // Why it is not followed, for the diagnostic of the state (see `keptMessage`).
    const refuse = (why: string | undefined): undefined => {
      if (why) this.stateRefusals.set(`state:${pattern.parent.getStart(this.sourceFile)}`, why);
      return undefined;
    };
    try {
      result = this.heldStateValue(element, made as Ast.CallExpression, key, refuse);
      return result;
    } finally {
      this.statesResolving.delete(key);
      back();
      // What was worked out with nothing else in progress is complete (see `resolve`).
      if (this.cycles === cycles || !this.statesResolving.size) {
        this.heldStates.set(key, result ?? null);
        if (result) this.heldElements.set(key, element);
      }
    }
  }

  /** What `heldState` finds once nothing else is in progress for the state: the union of its values, or why not. */
  private heldStateValue(element: Ast.BindingElement, made: Ast.CallExpression, key: string, refuse: (why: string | undefined) => undefined): Value | undefined {
    const k = this.kind;
    const pattern = element.parent as Ast.ArrayBindingPattern;
    const bound = this.boundValues(element, 0);
    if (!bound) return undefined;
    if (bound.unknown || bound.params.length) return refuse(bound.unknown && this.keptLost.get(keyOf(bound.unknown)));
    const changed = this.stateChanged(element);
    if (changed) {
      const name = this.text(element.name!);
      // (With no setter declared: the one it would be.)
      const second = pattern.elements[1];
      const setter = second?.kind === this.kind.BindingElement ? this.text(second) : `set${name[0]!.toUpperCase()}${name.slice(1)}`;
      const fresh = this.facts.isList(this.withoutNullishType(this.typeAt(element.name!))) ? `[...${name}, todo]` : `{ ...${name}, picked: todo }`;
      return refuse(`"${name}" may be changed in place at ${this.host.position(changed)} (\`${this.shortText(changed)}\`), which the compiler does not follow ` +
        `(give ${setter} a new value instead: ${setter}(${fresh}))`);
    }
    // Values that need the state come last, so they see what the others give it.
    const values = [...bound.values].sort((a, b) => Number(this.mentions(a, element)) - Number(this.mentions(b, element)));
    const targets: Target[] = [];
    for (const value of values) {
      if (this.isNullish(value) || this.isEmptyArray(value)) continue;
      const { unknownYet } = this;
      const found = this.resolve(value);
      if (found === CYCLE || (this.unknownYet !== unknownYet && !found.targets.length)) continue;
      if (!found.targets.length || found.why) {
        // Given in useState(...) itself, or to the setter (in a call or an update).
        const setter = pattern.elements[1];
        const inside = value.getStart(this.sourceFile) >= made.getStart(this.sourceFile) && value.end <= made.end;
        const by = !inside && setter?.kind === k.BindingElement && (setter as Ast.BindingElement).name?.kind === k.Identifier
          ? ((setter as Ast.BindingElement).name as Ast.Identifier).text : 'useState';
        return refuse(`${this.usedAt(by, 'given', value)}, which is not data of a query the compiler follows here`);
      }
      targets.push(...found.targets);
      this.statesResolving.set(key, { targets: lateTargets(dedupeTargets(targets)) });
    }
    return targets.length ? this.heldRounds(key, this.text(element.name!), values) : undefined;
  }

  /**
   * Has a state worked out by itself, whatever it is read from: a binding being resolved that is set from the state, and the
   * state from it (`const next = todo.author.todos[0]` given to `setTodo`), is resolved for the state again. What is found
   * meanwhile is not kept as complete (see `resolve`). Returns what goes back to what was in progress.
   */
  private apart(): () => void {
    const { resolving, round, inRounds } = this;
    this.resolving = new Set(['']);
    this.round = undefined;
    this.inRounds = false;
    return () => {
      this.resolving = resolving;
      this.round = round;
      this.inRounds = inRounds;
    };
  }

  /** What a state, a ref or a reducer's state still being worked out was found to hold so far; undefined for any other. */
  private heldSoFar(key: string): Value | undefined {
    const partial = this.statesResolving.get(key);
    if (partial) {
      this.cycles++;
      this.heldPartials++;
      if (partial === CYCLE) this.unknownYet++;
    }
    return partial;
  }

  /**
   * What a state holds once the values set from the state itself (`setPath([...path, todo])`) are followed again until they
   * add nothing. When they add data each time, the state goes one level further down whenever it is set
   * (`setTodo(todo.author.todos[0])`, `{ ...state, todo: state.todo.author.todos[0] }`): an error, as in a loop.
   */
  private heldRounds(key: string, name: string, values: readonly Ast.Node[]): Value {
    let size = 0;
    for (let round = 0; ; round++) {
      const found: Value[] = [];
      let last: Ast.Node | undefined;
      for (const value of values) {
        const partials = this.heldPartials;
        found.push(this.lateValue(this.resolve(value), HELD_DEPTH));
        if (this.heldPartials !== partials) last = value;
      }
      const held = mergeHeld(found);
      const grown = heldSize(held);
      // (A state read here while another is worked out is followed again by itself.)
      if (!last || grown <= size || this.statesResolving.size > 1) return held;
      if (round > values.length + 1) {
        this.reportEndless(name, last);
        return held;
      }
      size = grown;
      this.statesResolving.set(key, held);
    }
  }

  /** Data that goes one level further down each time what is at `at` runs, which no query with a fixed number of levels holds. */
  protected reportEndless(name: string, at: Ast.Node): void {
    const k = this.kind;
    const outside = [k.ExpressionStatement, k.ReturnStatement, k.VariableDeclaration, k.IfStatement, k.ForStatement, k.ForOfStatement, k.ForInStatement, k.WhileStatement, k.DoStatement, k.Block];
    let statement = at;
    while (statement.parent && !outside.includes(statement.parent.kind) && !this.isFunctionBoundary(statement.parent)) statement = statement.parent;
    this.report('error', codes.fragmentCycle, at,
      `"${name}" goes one level further down the data each time "${this.shortText(statement)}" runs, and a query has a fixed number ` +
        'of levels: what is read below the last one would be missing. Read each level the code needs by itself (const next = ' +
        'todo.author?.todos[0]), or start a query for each level in a component that is passed its id.',
      { recipe: 'read-each-level' });
  }

  /**
   * `ref.current` of a `const ref = useRef<Todo | null>(null)` of a component or a hook, set and read there
   * (`ref.current = todo` in a handler, then `ref.current.author.name`): one more name for the data it is given, as
   * the state of `heldState` is. Every value it gets is seen (`refValues`): what it is made with, and each assignment
   * to `ref.current` in this module. The ref is used only as `ref.current`, never handed on (`<input ref={ref} />`,
   * `keep(ref)`), and what it holds is not changed in place (`ref.current.push(todo)`). A read through it is
   * selected whatever its conditions (late): it may hold an object of an earlier render's result. Undefined for anything
   * else, which stays the diagnostic of data kept across renders.
   */
  protected heldRef(variable: Ast.VariableDeclaration): Value | undefined {
    const k = this.kind;
    if (variable.getSourceFile() !== this.sourceFile || variable.name.kind !== k.Identifier) return undefined;
    // In a function: a ref of a component or a hook, not a module's.
    let owner: Ast.Node | undefined = variable.parent;
    while (owner && owner.kind !== k.SourceFile && !this.isFnNode(owner)) owner = owner.parent;
    if (!owner || owner.kind === k.SourceFile) return undefined;
    const key = `ref:${keyOf(variable)}`;
    const known = this.heldStates.get(key);
    if (known !== undefined) return known ?? undefined;
    const partial = this.heldSoFar(key);
    if (partial) return partial;
    this.statesResolving.set(key, CYCLE);
    const back = this.apart();
    const cycles = this.cycles;
    let result: Value | undefined;
    const refuse = (why: string | undefined): undefined => {
      if (why) this.stateRefusals.set(`state:${variable.getStart(this.sourceFile)}`, why);
      return undefined;
    };
    try {
      result = this.heldRefValue(variable, key, refuse);
      return result;
    } finally {
      this.statesResolving.delete(key);
      back();
      if (this.cycles === cycles || !this.statesResolving.size) this.heldStates.set(key, result ?? null);
    }
  }

  /**
   * Where a state may be changed in place (see `changeFrom`): each use of it, and of an updater's `previous`. Undefined
   * when each only reads it, or nothing it holds can change.
   */
  private stateChanged(element: Ast.BindingElement): Ast.Node | undefined {
    const k = this.kind;
    if (element.name?.kind !== k.Identifier || !this.changeable(this.typeAt(element.name))) return undefined;
    const walk: ChangeWalk = { returns: this.rendering(element), seen: new Map() };
    const changed = this.namesChanged(element.name, walk, true, 0);
    if (changed) return changed;
    const setter = (element.parent as Ast.ArrayBindingPattern).elements[1];
    if (setter?.kind !== k.BindingElement || (setter as Ast.BindingElement).name?.kind !== k.Identifier) return undefined;
    for (const reference of this.usesOfName((setter as Ast.BindingElement).name as Ast.Identifier)) {
      const call = reference.parent;
      const update = call?.kind === k.CallExpression && same((call as Ast.CallExpression).expression, reference) && (call as Ast.CallExpression).arguments[0];
      const fn = update && this.skipOuter(update);
      const previous = fn && this.isFunctionLiteral(fn) ? fn.parameters[0] : undefined;
      const found = previous && this.namesChanged(previous.name, { returns: new Set([...walk.returns, fn as Ast.Node]), seen: walk.seen }, true, 0, true);
      if (found) return found;
    }
    return undefined;
  }

  /** What `heldRef` finds once nothing else is in progress for the ref: the union of its values, or why not. */
  private heldRefValue(variable: Ast.VariableDeclaration, key: string, refuse: (why: string | undefined) => undefined): Value | undefined {
    const k = this.kind;
    const bound = this.refValues(variable);
    if (!bound) return undefined;
    if (bound.unknown || bound.params.length) return refuse(bound.unknown && this.keptLost.get(keyOf(bound.unknown)));
    const label = (variable.name as Ast.Identifier).text;
    if (this.refChangedInPlace(variable)) return undefined;
    const made = this.skipOuter(variable.initializer!) as Ast.CallExpression;
    const targets: Target[] = [];
    for (const value of bound.values) {
      if (this.isNullish(value) || this.isEmptyArray(value)) continue;
      const { unknownYet } = this;
      const found = this.resolve(value);
      if (found === CYCLE || (this.unknownYet !== unknownYet && !found.targets.length)) continue;
      if (!found.targets.length || found.why) {
        const inside = value.getStart(this.sourceFile) >= made.getStart(this.sourceFile) && value.end <= made.end;
        return refuse(`${this.usedAt(inside ? 'useRef' : `${label}.current`, 'given', value)}, which is not data of a query the compiler follows here`);
      }
      targets.push(...found.targets);
      this.statesResolving.set(key, { targets: lateTargets(dedupeTargets(targets)) });
    }
    return targets.length ? this.heldRounds(key, `${label}.current`, bound.values) : undefined;
  }

  /**
   * Whether what a `const ref = useRef(...)` of a component or a hook holds may be changed in place (see `refChanged`),
   * kept with why for the diagnostic of the ref (see `keptMessage`).
   */
  protected refChangedInPlace(variable: Ast.VariableDeclaration): boolean {
    const k = this.kind;
    let known = this.refChanges.get(variable);
    if (known !== undefined) return known;
    known = false;
    const made = variable.initializer && this.skipOuter(variable.initializer);
    let owner: Ast.Node | undefined = variable.parent;
    while (owner && owner.kind !== k.SourceFile && !this.isFnNode(owner)) owner = owner.parent;
    if (variable.getSourceFile() === this.sourceFile && variable.name.kind === k.Identifier && owner && owner.kind !== k.SourceFile &&
        made?.kind === k.CallExpression && this.hookName((made as Ast.CallExpression).expression) === 'useRef') {
      const changed = this.refChanged(variable);
      if (changed) {
        known = true;
        // `ref.current = [...ref.current, todo]` with `useRef<Todo[]>`: assigned whole, but what it held goes on under a type
        // that lets it be changed in place. (Typed `readonly Todo[]`, the same assignment is followed.)
        const whole = this.isAssignment(changed) && changed.operatorToken.kind === k.EqualsToken;
        this.stateRefusals.set(`state:${variable.getStart(this.sourceFile)}`, `"${this.text(variable.name)}.current" ` +
          (whole
            ? `is typed ${this.checker.typeToString(this.typeAt(changed.left))}, a value that can be changed in place, and what it held is handed on at ` +
              `${this.host.position(changed)} (\`${this.shortText(changed)}\`), which the compiler does not follow`
            : `may be changed in place at ${this.host.position(changed)} (\`${this.shortText(changed)}\`), which the compiler does not follow`));
      }
    }
    this.refChanges.set(variable, known);
    return known;
  }

  /**
   * Where what a ref holds may be changed in place (see `changeFrom`): each use of `ref.current` but an assignment of
   * it whole, which `refValues` sees. Undefined when each only reads it, or nothing it holds can change.
   */
  private refChanged(variable: Ast.VariableDeclaration): Ast.Node | undefined {
    const k = this.kind;
    const name = (variable.name as Ast.Identifier).text;
    const walk: ChangeWalk = { returns: this.rendering(variable), seen: new Map() };
    let changeable: boolean | undefined;
    let found: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (node.kind === k.PropertyAccessExpression && (node as Ast.PropertyAccessExpression).name.text === 'current') {
        const receiver = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
        if (receiver.kind === k.Identifier && (receiver as Ast.Identifier).text === name && same(this.declarationOf(receiver), variable)) {
          let outer: Ast.Node = node;
          while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
          const assigned = !!outer.parent && this.isAssignment(outer.parent) && same(outer.parent.left, outer) &&
            outer.parent.operatorToken.kind === k.EqualsToken;
          if (!assigned) {
            changeable ??= this.changeable(this.typeAt(node));
            if (changeable) found = this.changeFrom(node, walk);
          }
        }
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    return found;
  }

  /**
   * Where a value the compiler follows as it was given (a state, a reducer's state, what a ref holds) may be changed in
   * place out of its sight; undefined when each use of it, and of each name or pattern it is bound to, is known to only
   * read it. Known to read: a member or element read (then the uses of that, at any depth), a test or a comparison, a
   * spread into a new object or array and a member of one (then what is read of that), a method that does not change
   * what it is called on (with what its callback is given and what it gives back), iteration, a name or pattern bound
   * to it (then its uses), a function of this module handed it (then the uses of its parameter), a state's setter or a
   * reducer's dispatch (whose state is checked as its own), JSX, a dependency list, and a `return` that hands it back
   * to the hook (`walk.returns`). A write of a string, a number or a boolean into it adds no data, nor does removing
   * or reordering what it holds. A part whose type holds nothing that can change (schema data is read-only) is not
   * followed further. Anything else is where it may be changed: a call that puts an object into it, an assignment of
   * one, a function that is not this module's.
   */
  private changeFrom(start: Ast.Node, walk: ChangeWalk, deep = true, depth = 0): Ast.Node | undefined {
    const k = this.kind;
    if (depth > 8) return start;
    let outer = start;
    // Handed where the compiler does not follow it: fine when nothing of it can change.
    const out = (at: Ast.Node): Ast.Node | undefined => (this.changeable(this.typeAt(outer)) ? at : undefined);
    for (;;) {
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      const parent = outer.parent;
      if (!parent) return undefined;
      switch (parent.kind) {
        case k.PropertyAccessExpression:
        case k.ElementAccessExpression: {
          // As a key (`rows[state.index]`), not read from.
          if (!same((parent as Ast.PropertyAccessExpression).expression, outer)) return undefined;
          let around: Ast.Node = parent;
          while (around.parent && this.isWrapper(around.parent)) around = around.parent;
          const user = around.parent;
          if (parent.kind === k.PropertyAccessExpression && user?.kind === k.CallExpression && same((user as Ast.CallExpression).expression, around)) {
            return this.methodChanged((parent as Ast.PropertyAccessExpression).name.text, user as Ast.CallExpression, outer, walk, deep, depth);
          }
          if (user && this.isAssignment(user) && same(user.left, around)) {
            // A slot of a new object or array made of it (`next.picked = todo` of `const next = { ...state }`) is not its own.
            if (!deep) return undefined;
            return this.addsNoData(this.typeAt(user.right)) ? undefined : user;
          }
          // `delete state.picked`, `state.count++`: nothing added.
          if (user && (user.kind === k.DeleteExpression || user.kind === k.PrefixUnaryExpression || user.kind === k.PostfixUnaryExpression)) return undefined;
          outer = parent;
          deep = true;
          continue;
        }
        case k.BinaryExpression: {
          const binary = parent as Ast.BinaryExpression;
          const operator = binary.operatorToken.kind;
          if (operator === k.QuestionQuestionToken || operator === k.BarBarToken) {
            outer = parent;
            continue;
          }
          if (operator === k.AmpersandAmpersandToken || operator === k.CommaToken) {
            if (!same(binary.right, outer)) return undefined;
            outer = parent;
            continue;
          }
          // Stored under another name or in another object, or given a new value (see `namesChanged`).
          if (this.isAssignment(binary)) return same(binary.right, outer) && operator !== k.PlusEqualsToken ? out(parent) : undefined;
          // A comparison, arithmetic, `in`, `instanceof`.
          return undefined;
        }
        case k.ConditionalExpression:
          if (same((parent as Ast.ConditionalExpression).condition, outer)) return undefined;
          outer = parent;
          continue;
        case k.AwaitExpression:
          outer = parent;
          continue;
        case k.PrefixUnaryExpression:
        case k.PostfixUnaryExpression:
        case k.TypeOfExpression:
        case k.VoidExpression:
        case k.DeleteExpression:
        case k.ExpressionStatement:
        case k.IfStatement:
        case k.WhileStatement:
        case k.DoStatement:
        case k.ForStatement:
        case k.SwitchStatement:
        case k.CaseClause:
        case k.ForInStatement:
        // The name a predicate is about (`(user): user is Admin => ...`).
        case k.TypePredicate:
        // Rendered, or a prop: a component of this project is analysed as its own.
        case k.JsxExpression:
        case k.JsxSpreadAttribute:
          return undefined;
        case k.TemplateSpan: {
          // In a string; a tag function (`tag\`${state.list}\``) gets the value itself.
          const template = parent.parent;
          if (template?.parent?.kind !== k.TaggedTemplateExpression) return undefined;
          const tag = template.parent as Ast.TaggedTemplateExpression;
          const fn = this.reducerFunction(tag.tag);
          const index = (template as Ast.TemplateExpression).templateSpans.findIndex((span) => same(span, parent)) + 1;
          const parameter = fn?.parameters[index];
          if (!fn || !parameter || parameter.dotDotDotToken) return out(parent);
          return this.namesChanged(parameter.name, { returns: new Set([...walk.returns, fn]), seen: walk.seen }, true, depth + 1);
        }
        case k.SpreadElement:
          if (parent.parent?.kind === k.ArrayLiteralExpression) {
            outer = parent.parent;
            deep = false;
            continue;
          }
          return parent.parent && (parent.parent.kind === k.CallExpression || parent.parent.kind === k.NewExpression)
            ? this.argumentChanged(parent.parent as Ast.CallExpression, parent, outer, walk, depth)
            : out(parent);
        case k.SpreadAssignment:
        case k.ShorthandPropertyAssignment:
          outer = parent.parent!;
          deep = false;
          continue;
        case k.PropertyAssignment:
          if (!same((parent as Ast.PropertyAssignment).initializer, outer)) return undefined;
          outer = parent.parent!;
          deep = false;
          continue;
        case k.ArrayLiteralExpression:
          if (this.isDependencyList(parent)) return undefined;
          outer = parent;
          deep = false;
          continue;
        case k.VariableDeclaration:
          if (!same((parent as Ast.VariableDeclaration).initializer, outer)) return undefined;
          return this.namesChanged((parent as Ast.VariableDeclaration).name, walk, deep, depth + 1);
        case k.BindingElement:
        case k.Parameter:
          return this.namesChanged((parent as Ast.BindingElement).name, walk, deep, depth + 1);
        case k.ForOfStatement: {
          const statement = parent as Ast.ForOfStatement;
          if (!same(statement.expression, outer)) return undefined;
          if (statement.initializer.kind !== k.VariableDeclarationList) return out(parent);
          for (const declaration of (statement.initializer as Ast.VariableDeclarationList).declarations) {
            const found = this.namesChanged(declaration.name, walk, true, depth + 1);
            if (found) return found;
          }
          return undefined;
        }
        case k.ReturnStatement:
        case k.ArrowFunction: {
          if (parent.kind === k.ArrowFunction && !same((parent as Ast.ArrowFunction).body, outer)) return undefined;
          let fn: Ast.Node | undefined = parent;
          while (fn && !this.isFnNode(fn)) fn = fn.parent;
          if (!fn || walk.returns.has(fn)) return undefined;
          // What `useMemo(() => state.list.filter(...), [state])` gives back.
          let callback: Ast.Node = fn;
          while (callback.parent && this.isWrapper(callback.parent)) callback = callback.parent;
          const memo = callback.parent;
          if (memo?.kind === k.CallExpression && same((memo as Ast.CallExpression).arguments[0], callback) &&
              this.hookName((memo as Ast.CallExpression).expression) === 'useMemo') {
            outer = memo;
            continue;
          }
          return out(parent);
        }
        case k.CallExpression:
        case k.NewExpression:
          // Called: a function it holds, not data.
          if (same((parent as Ast.CallExpression).expression, outer)) return undefined;
          return this.argumentChanged(parent as Ast.CallExpression, outer, outer, walk, depth);
        default:
          return out(parent);
      }
    }
  }

  /** `changeFrom` for a method called on the value (`receiver`), or on a new array or object of it (not `deep`). */
  private methodChanged(name: string, call: Ast.CallExpression, receiver: Ast.Node, walk: ChangeWalk, deep: boolean, depth: number): Ast.Node | undefined {
    // The names below are the language's methods (of a list, a Map, a Set, a string) only where the language declares
    // the one called: a method of the project's own object named `get` may put into it. Any other method: what it does
    // is out of sight, unless nothing of the value can change (a field of schema data).
    const method = this.checker.getSymbolAtLocation((this.skipOuter(call.expression) as Ast.PropertyAccessExpression).name);
    // A field with arguments (`draft.comments({ first: 3 })`): read, as one without.
    if (method?.declarations.length && method.declarations.every((declaration) => declaration.path === this.host.generatedPath)) return this.changeFrom(call, walk, true, depth + 1);
    if (!method || !this.libraryType(method)) return this.changeable(this.typeAt(receiver)) ? call : undefined;
    // What its callbacks are given: items of the value, the value itself. What they return is in what the call gives back.
    const callbacks = (): Ast.Node | undefined => {
      for (const [index, argument] of call.arguments.entries()) {
        const fn = this.skipOuter(argument);
        if (this.isFunctionLiteral(fn)) {
          const inside: ChangeWalk = { returns: new Set([...walk.returns, fn]), seen: walk.seen };
          for (const parameter of fn.parameters) {
            const found = this.namesChanged(parameter.name, inside, true, depth + 1);
            if (found) return found;
          }
        } else if (index === 0 && ARRAY_CALLBACKS.has(name)) {
          // A function handed items (`list.map(renderRow)`): this module's is followed, any other gets what cannot change.
          const own = this.reducerFunction(argument);
          if (own) {
            const inside: ChangeWalk = { returns: new Set([...walk.returns, own]), seen: walk.seen };
            for (const parameter of own.parameters) {
              const found = this.namesChanged(parameter.name, inside, true, depth + 1);
              if (found) return found;
            }
          } else if (this.changeable(this.typeAt(receiver))) {
            const items = this.facts.typeArguments(this.withoutNullishType(this.typeAt(receiver)));
            if (!items.length || items.some((item) => this.changeable(item))) return call;
          }
        }
      }
      return undefined;
    };
    if (ARRAY_MUTATORS.has(name) || COLLECTION_MUTATORS.has(name)) {
      // In place, only what adds no data: a string, a number, a boolean (`ids.push(todo.id)`), or nothing.
      if (deep && (FILLERS.has(name) || name === 'fill') &&
          call.arguments.some((argument) => !this.addsNoData(this.typeAt(argument)))) return call;
      const found = callbacks();
      if (found) return found;
      // `sort` and the like give back what they are called on, `pop` and the like an item of it.
      if (RETURNS_RECEIVER.has(name)) return this.changeFrom(call, walk, deep, depth + 1);
      return name === 'pop' || name === 'shift' || name === 'splice' ? this.changeFrom(call, walk, true, depth + 1) : undefined;
    }
    if (ARRAY_READS.has(name) || MAP_READS.has(name) || COERCION_METHODS.has(name) || name === 'hasOwnProperty') {
      const found = callbacks();
      if (found) return found;
      // An item (`find`, `at`, `get`) or a new list of items or of what the callback returns (`filter`, `map`).
      if (name === 'find' || name === 'findLast' || name === 'at' || name === 'get' || name === 'reduce' || name === 'reduceRight') {
        return this.changeFrom(call, walk, true, depth + 1);
      }
      if (ITEM_RESULTS.has(name) || name === 'map' || name === 'flatMap' || name === 'keys') return this.changeFrom(call, walk, false, depth + 1);
      return undefined;
    }
    // Any other method: what it does is out of sight, unless nothing of the value can change (a field of schema data).
    return this.changeable(this.typeAt(receiver)) ? call : undefined;
  }

  /** `changeFrom` for the value handed to a call (`argument`, or the spread of it) as `value`. */
  private argumentChanged(call: Ast.CallExpression | Ast.NewExpression, argument: Ast.Node, value: Ast.Node, walk: ChangeWalk, depth: number): Ast.Node | undefined {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    const name = this.text(callee);
    const out = (): Ast.Node | undefined => (this.changeable(this.typeAt(value)) ? call : undefined);
    // The functions named below are the language's only where it declares the one called (not a `JSON` of the module).
    const symbol = callee.kind === k.Identifier || callee.kind === k.PropertyAccessExpression ? this.checker.getSymbolAtLocation(callee.kind === k.Identifier ? callee : (callee as Ast.PropertyAccessExpression).name) : undefined;
    const language = !!symbol && this.libraryType(symbol);
    if (call.kind === k.NewExpression) {
      // A new list or collection of its items.
      return language && /^(Weak)?(Map|Set)$|^Array$/.test(name) ? this.changeFrom(call, walk, false, depth + 1) : out();
    }
    if (language && (READ_CALLS.has(name) || name.startsWith('Math.') || name.startsWith('console.'))) return undefined;
    // A new list or object of its items or members.
    if (language && (name === 'Object.values' || name === 'Object.entries' || name === 'Array.from' || name === 'Object.fromEntries' || name === 'Array.of')) {
      return this.changeFrom(call, walk, false, depth + 1);
    }
    if (language && name === 'Object.assign') {
      const target = call.arguments?.[0] && this.skipOuter(call.arguments[0]);
      return target && !same(call.arguments![0], argument) && target.kind === k.ObjectLiteralExpression ? this.changeFrom(call, walk, false, depth + 1) : call;
    }
    // A state's setter or a reducer's dispatch: the state it sets is checked as its own.
    if (callee.kind === k.Identifier && this.setterNames().has((callee as Ast.Identifier).text) && this.isStateSetter(callee)) return undefined;
    // A function of this module: what it does with its parameter, and with what it gives back.
    const fn = this.reducerFunction(call.expression);
    const index = (call.arguments ?? []).findIndex((each) => same(each, argument));
    const parameter = fn && index >= 0 && argument.kind !== k.SpreadElement ? fn.parameters[index] : undefined;
    if (!fn || !parameter || parameter.dotDotDotToken) return out();
    const inside: ChangeWalk = { returns: new Set([...walk.returns, fn]), seen: walk.seen };
    return this.namesChanged(parameter.name, inside, true, depth + 1) ?? this.changeFrom(call, walk, true, depth + 1);
  }

  /**
   * `changeFrom` for each use of the names a declaration binds to the value (`const s = state`, `const { list } = state`,
   * a parameter): the rest of a pattern is a new object of it. `fixed`: a name that stands for the value itself, which a
   * new value would hide (the reducer's `state = ...`, which `return state` would not show). Another name given a new
   * value no longer names it.
   */
  private namesChanged(name: Ast.Node | undefined, walk: ChangeWalk, deep: boolean, depth: number, fixed = false): Ast.Node | undefined {
    const k = this.kind;
    if (!name) return undefined;
    if (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) {
      for (const element of (name as Ast.ObjectBindingPattern).elements) {
        if (element.kind !== k.BindingElement) continue;
        const found = this.namesChanged((element as Ast.BindingElement).name, walk, !(element as Ast.BindingElement).dotDotDotToken, depth, fixed);
        if (found) return found;
      }
      return undefined;
    }
    // (Walked as the value itself, it was walked as a copy too; walked as a copy, it is walked again as the value.)
    const before = walk.seen.get(name);
    if (name.kind !== k.Identifier || before === true || (before === false && !deep)) return undefined;
    walk.seen.set(name, deep);
    for (const reference of this.usesOfName(name as Ast.Identifier)) {
      let at: Ast.Node = reference;
      while (at.parent && this.isWrapper(at.parent)) at = at.parent;
      if (at.parent && this.isAssignment(at.parent) && same(at.parent.left, at)) {
        if (fixed) return at.parent;
        continue;
      }
      const found = this.changeFrom(reference, walk, deep, depth);
      if (found) return found;
    }
    return undefined;
  }

  /** The uses of a name a declaration binds, in the function it is declared in (or the module). */
  protected usesOfName(name: Ast.Identifier): Ast.Identifier[] {
    const k = this.kind;
    const declaration = name.parent;
    let scope: Ast.Node = declaration;
    while (scope.parent && !this.isFnNode(scope) && scope.kind !== k.SourceFile) scope = scope.parent;
    const found: Ast.Identifier[] = [];
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        if ((node as Ast.Identifier).text === name.text && !same(node, name) &&
            !(parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) &&
            !(parent?.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).name, node)) &&
            !(parent?.kind === k.BindingElement && same((parent as Ast.BindingElement).propertyName, node)) &&
            same(this.declarationOf(node), declaration)) found.push(node as Ast.Identifier);
        return;
      }
      node.forEachChild(visit);
    };
    visit(scope);
    return found;
  }

  /**
   * The component a state or a ref is declared in, whose `return` hands what it renders to React (see `changeFrom`); none
   * for a hook (`useTodos`), whose caller gets what it returns.
   */
  private rendering(declaration: Ast.Node): ReadonlySet<Ast.Node> {
    const k = this.kind;
    let fn: Ast.Node | undefined = declaration.parent;
    while (fn && !this.isFnNode(fn)) fn = fn.parent;
    if (!fn) return new Set();
    const name = (fn as Ast.FunctionDeclaration).name ?? (fn.parent?.kind === k.VariableDeclaration ? (fn.parent as Ast.VariableDeclaration).name : undefined);
    return name?.kind === k.Identifier && /^use[A-Z0-9]/.test((name as Ast.Identifier).text) ? new Set() : new Set([fn]);
  }

  /** Whether a callee is the setter of a `useState` or the dispatch of a `useReducer` of this module. */
  private isStateSetter(callee: Ast.Node): boolean {
    return !!this.stateOfSetter(callee);
  }

  /**
   * The `useState` or `useReducer` call of this module whose setter or dispatch a callee is, with the element that names
   * its state (none in `const [, setPicked] = ...`). Undefined for any other callee.
   */
  protected stateOfSetter(callee: Ast.Node): { made: Ast.CallExpression; state: Ast.BindingElement | undefined; hook: 'useState' | 'useReducer' } | undefined {
    const k = this.kind;
    const setter = this.declarationOf(callee);
    if (setter?.kind !== k.BindingElement || setter.getSourceFile() !== this.sourceFile || setter.parent.kind !== k.ArrayBindingPattern) return undefined;
    const pattern = setter.parent as Ast.ArrayBindingPattern;
    const variable = pattern.parent;
    const made = variable.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).initializer
      ? this.skipOuter((variable as Ast.VariableDeclaration).initializer!) : undefined;
    const hook = made?.kind === k.CallExpression ? this.hookName((made as Ast.CallExpression).expression) : undefined;
    if (!same(pattern.elements[1], setter) || (hook !== 'useState' && hook !== 'useReducer')) return undefined;
    const state = pattern.elements[0];
    return { made: made as Ast.CallExpression, state: state?.kind === k.BindingElement ? state as Ast.BindingElement : undefined, hook };
  }

  /**
   * Whether a value of a type may be changed in place: a list, tuple or collection that is not read-only, an object with
   * a member or an index that is not, or anything (`any`, a type parameter) at any depth. Schema data, primitives and
   * functions cannot.
   */
  private changeable(type: Sync.Type, depth = 0): boolean {
    const { TypeFlags, SignatureKind, SymbolFlags, CheckFlags } = this.host.backend.sync;
    if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
    if (type.flags & TypeFlags.TypeParameter) {
      const constraint = this.facts.constraintOf(type);
      return constraint.id === type.id || this.changeable(constraint, depth);
    }
    if (type.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
      return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.changeable(member, depth));
    }
    if (!(type.flags & TypeFlags.Object)) return false;
    let known = this.changeables.get(type.id);
    if (known !== undefined) return known;
    this.changeables.set(type.id, false);
    const name = type.getSymbol()?.name ?? '';
    const parts = (types: readonly Sync.Type[]) => types.some((part) => this.changeable(part, depth + 1));
    if (depth > 4) known = true;
    else if (this.facts.objectName(type)) known = false;
    else if (this.facts.isArray(type)) known = name !== 'ReadonlyArray' || parts(this.facts.typeArguments(type));
    else if (this.checker.isTupleType(type) || /^(Weak)?(Map|Set)$/.test(name)) known = true;
    else if (/^Readonly(Map|Set)$/.test(name)) known = parts(this.facts.typeArguments(type));
    else if (this.checker.getSignaturesOfType(type, SignatureKind.Call).length) known = false;
    else {
      known = this.checker.getIndexInfosOfType(type).some((index) => !index.isReadonly || this.changeable(index.valueType, depth + 1)) ||
        this.checker.getPropertiesOfType(type).some((property) => !(property.flags & SymbolFlags.Method) &&
          ((!(property.checkFlags & CheckFlags.Readonly) && !this.checker.isReadonlySymbol(property)) ||
            this.changeable(this.checker.getTypeOfSymbol(property), depth + 1)));
    }
    this.changeables.set(type.id, known);
    return known;
  }

  /** Whether a value of a type is a string, a number, a boolean, null or undefined: no data. */
  private addsNoData(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().every((member) => this.addsNoData(member));
    return !!(type.flags & (TypeFlags.StringLike | TypeFlags.NumberLike | TypeFlags.BigIntLike | TypeFlags.BooleanLike | TypeFlags.EnumLike |
      TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Never));
  }

  /**
   * The state of a `const [state, dispatch] = useReducer(reducer, initial)` of a component or a hook, whose reducer is
   * a function of this module handed to this call alone (written in place, or declared here and not exported): one more
   * name for the data it is given, as the state of `heldState` is. What it holds is what `initial` and each value the
   * reducer returns hold (`state`, returned as it was, adds nothing); the reducer's `state` is the state, and its
   * `action` each value `dispatch` is given here (`dispatch({ type: 'pick', todo })`). `dispatch` is only called, never
   * handed on. A read through the state is selected whatever its conditions (late), each member too. Undefined for
   * anything else, which stays the diagnostic of data kept across renders.
   */
  protected heldReducer(element: Ast.BindingElement): Value | undefined {
    const k = this.kind;
    const pattern = element.parent as Ast.ArrayBindingPattern;
    if (element.getSourceFile() !== this.sourceFile || element.dotDotDotToken || !same(pattern.elements[0], element)) return undefined;
    const variable = pattern.parent as Ast.VariableDeclaration;
    const made = variable.initializer && this.skipOuter(variable.initializer);
    if (made?.kind !== k.CallExpression || this.hookName((made as Ast.CallExpression).expression) !== 'useReducer' ||
        !this.isExternalCall(made as Ast.CallExpression)) return undefined;
    const key = `reducer:${keyOf(element)}`;
    const known = this.heldStates.get(key);
    if (known !== undefined) return known ?? undefined;
    // The reducer's own `state` (`{ ...state, picked }`): what the other values give it.
    const partial = this.heldSoFar(key);
    if (partial) return partial;
    this.statesResolving.set(key, CYCLE);
    const back = this.apart();
    const cycles = this.cycles;
    let result: Value | undefined;
    try {
      const use = this.reducerUse(made as Ast.CallExpression);
      if (typeof use === 'string') {
        this.stateRefusals.set(`state:${variable.getStart(this.sourceFile)}`, use);
        return undefined;
      }
      const stateParameter = use.reducer.parameters[0];
      const leaves = use.returned.filter((leaf) => {
        const name = this.skipOuter(leaf);
        return !(name.kind === k.Identifier && stateParameter && same(this.declarationOf(name), stateParameter));
      });
      const value = this.union([use.initial, ...leaves]);
      if (value === CYCLE || (!value.targets.length && !value.members && !value.lazy && !value.why)) return undefined;
      const why = value.why ?? (value.computed?.length || value.param || value.result || value.feed
        ? `${this.usedAt('useReducer', 'given', use.reducer)} as its reducer, whose state the compiler does not follow (a computed key, a function, a feed)` : undefined);
      if (why) {
        this.stateRefusals.set(`state:${variable.getStart(this.sourceFile)}`, why);
        return undefined;
      }
      const { targets } = this.heldRounds(key, this.text(element.name!), [use.initial, ...leaves]);
      result = { ...this.lateValue(value), targets };
    } finally {
      this.statesResolving.delete(key);
      back();
      if (this.cycles === cycles || !this.statesResolving.size) this.heldStates.set(key, result ?? null);
    }
    // Each member of what it is given, once the state is known (a member read of the state, `[...state.seen, todo]`, is then
    // complete): data the compiler cannot trace there is said here, of the state, rather than where it is read.
    if (result && this.heldStates.get(key) === result) {
      const use = this.reducerUse(made as Ast.CallExpression) as ReducerUse;
      const why = this.untracedMember([use.initial, ...use.returned]);
      if (why) {
        this.heldStates.set(key, null);
        this.stateRefusals.set(`state:${variable.getStart(this.sourceFile)}`, why);
        return undefined;
      }
    }
    return result;
  }

  /**
   * Where the first state or a value the reducer returns puts data the compiler cannot trace into a member (`{ picked:
   * JSON.parse(text) as Todo }`), said like a state's (see `heldStateValue`); undefined when each member is data it
   * follows, plain values or nothing. (A member deeper down is said where it is read.)
   */
  private untracedMember(values: readonly Ast.Node[]): string | undefined {
    const k = this.kind;
    for (const value of values) {
      const literal = this.skipOuter(value);
      if (literal.kind !== k.ObjectLiteralExpression) continue;
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        const member = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : undefined;
        if (!member || this.isNullish(member) || this.isEmptyArray(member)) continue;
        const found = this.resolve(member);
        if (found === CYCLE || found.targets.length || found.members || found.lazy || found.param) continue;
        if (found.why || this.carriedAt(member).length) {
          return value === values[0]
            ? `${this.usedAt('useReducer', 'given', member)}, which is not data of a query the compiler follows here`
            : `its reducer returns \`${this.foreignText(member)}\` at ${this.host.position(member)}, which is not data of a query the compiler follows here`;
        }
      }
    }
    return undefined;
  }

  /** A value whose targets, and those of each member, are late (see `Target`): it may be one of an earlier render. */
  private lateValue(value: Value, eager = 0): Value {
    if (value === CYCLE) return value;
    const lazy = new Map<string, Lazy<Value>>();
    if (eager) {
      // Each member as it is now, `eager` levels down.
      const now = (found: Value): Lazy<Value> => { const late = this.lateValue(found, eager - 1); return framed(() => late); };
      for (const [name, nodes] of value.members ?? []) lazy.set(name, now(this.union(nodes)));
      for (const [name, get] of value.lazy ?? []) lazy.set(name, now(get()));
      return { targets: lateTargets(value.targets), ...(lazy.size ? { lazy } : {}) };
    }
    for (const [name, nodes] of value.members ?? []) lazy.set(name, this.settled(() => this.lateValue(this.union(nodes))));
    for (const [name, get] of value.lazy ?? []) lazy.set(name, this.settled(() => this.lateValue(get())));
    return { targets: lateTargets(value.targets), ...(lazy.size ? { lazy } : {}), ...(value.open ? { open: true } : {}), ...(value.page ? { page: true } : {}) };
  }

  /**
   * A member computed when read, kept once it is complete: a read made while it depends on itself (`[...state.seen, todo]`
   * read for `state.seen`) gives what is found so far, and is computed again next time (see `resolve`).
   */
  private settled(get: () => Value): Lazy<Value> {
    let done = false;
    let value: Value = EMPTY;
    return framed(() => {
      if (done) return value;
      const cycles = this.cycles;
      const found = get();
      if (this.cycles === cycles || (!this.resolving.size && !this.statesResolving.size)) {
        done = true;
        value = found;
      }
      return found;
    });
  }

  /**
   * The reducer, the first state, what the reducer returns and what `dispatch` is given, of a `useReducer` call the
   * compiler follows (see `heldReducer`), or why it does not.
   */
  private reducerUse(made: Ast.CallExpression): ReducerUse | string {
    const key = keyOf(made);
    const known = this.reducerUses.get(key);
    if (known !== undefined) return known;
    const found = this.findReducerUse(made);
    this.reducerUses.set(key, found);
    return found;
  }

  private findReducerUse(made: Ast.CallExpression): ReducerUse | string {
    const k = this.kind;
    const [given, initial, init] = made.arguments;
    if (init) return `${this.usedAt('useReducer', 'given an init function', init)}, whose result the compiler does not follow (compute the first state in place: useReducer(reducer, init(arg)))`;
    const reducer = given && this.reducerFunction(given);
    if (!reducer || !initial) return `${this.usedAt('useReducer', 'given a reducer', given ?? made)} that is not a function of this module the compiler sees`;
    // A reducer declared by name is handed to this call alone: called or handed anywhere else, its `action` is more than what is dispatched here.
    if (!this.isFunctionLiteral(reducer)) {
      const name = (reducer as Ast.FunctionDeclaration).name ?? ((reducer.parent as Ast.VariableDeclaration | undefined)?.name);
      const symbol = name?.kind === k.Identifier ? this.symbolAt(name) : undefined;
      if (!symbol) return `${this.usedAt('useReducer', 'given a reducer', given!)} that is not a function of this module the compiler sees`;
      const statement = reducer.kind === k.FunctionDeclaration ? reducer : reducer.parent?.parent?.parent;
      if ((statement as Ast.FunctionDeclaration | undefined)?.modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) {
        return `its reducer "${this.text(name!)}" is exported, and another module may call it with actions of its own`;
      }
      for (const handle of this.referencesTo(symbol)) {
        const reference = handle.resolve();
        if (!reference || same(reference, name) || this.within(reference, given!)) continue;
        return `its reducer ${this.usedAt(this.text(name!), 'used', this.callAround(reference) ?? reference)} besides this useReducer, where it may be given actions of its own`;
      }
    }
    if (this.reducerSite(reducer) !== made) return `its reducer is handed to more than one useReducer`;
    // The state as the reducer is given it, and what dispatch is given (which may hold a part of it, `{ list: state.list }`),
    // and the state as the component reads it: each use only reads them.
    let changed: Ast.Node | undefined;
    let what = 'the state';
    for (const [index, parameter] of reducer.parameters.slice(0, 2).entries()) {
      if (changed) break;
      changed = parameter.name.kind !== k.Identifier || this.changeable(this.typeAt(parameter.name))
        ? this.namesChanged(parameter.name, { returns: new Set([reducer]), seen: new Map() }, true, 0, index === 0) : undefined;
      if (changed && index) what = 'what dispatch is given';
    }
    if (changed) {
      return `its reducer may change ${what} in place at ${this.host.position(changed)} (\`${this.shortText(changed)}\`), which the compiler does not follow ` +
        '(return a new state instead: { ...state, list: [...state.list, action.todo] })';
    }
    const returned = this.returnedExpressions(reducer);
    if (!returned) return `${this.usedAt('useReducer', 'given a reducer', given!)} whose returns the compiler does not see`;
    // What `dispatch` is given: each call of it here. Handed on (a prop, a hook of the project), it may be given anything.
    const dispatched: Ast.Node[] = [];
    const pattern = made.parent?.kind === k.VariableDeclaration ? (made.parent as Ast.VariableDeclaration).name : undefined;
    const second = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[1] : undefined;
    const dispatch = second?.kind === k.BindingElement ? (second as Ast.BindingElement).name : undefined;
    const state = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[0] : undefined;
    const stateName = state?.kind === k.BindingElement ? (state as Ast.BindingElement).name : undefined;
    const changedHere = stateName?.kind === k.Identifier && this.changeable(this.typeAt(stateName))
      ? this.namesChanged(stateName, { returns: this.rendering(made), seen: new Map() }, true, 0) : undefined;
    if (changedHere) {
      return `"${this.text(stateName!)}" may be changed in place at ${this.host.position(changedHere)} (\`${this.shortText(changedHere)}\`), which the compiler ` +
        'does not follow (change it only in its reducer, which returns a new state)';
    }
    if (dispatch && dispatch.kind !== k.Identifier) return `its dispatch is destructured, and the compiler does not follow what it is given`;
    const symbol = dispatch && this.symbolAt(dispatch);
    if (dispatch && !symbol) return `its dispatch is not a name the compiler can follow`;
    for (const handle of symbol ? this.referencesTo(symbol) : []) {
      const reference = handle.resolve();
      if (!reference || same(reference, dispatch)) continue;
      const call = reference.parent;
      if (this.isDependencyList(call)) continue;
      if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, reference)) {
        const use = this.callAround(reference) ?? reference;
        return `${this.usedAt(this.text(dispatch!), 'handed on', use)}, where what it is given is out of sight (hand on a function that calls it instead: (todo) => ${this.text(dispatch!)}({ type: 'pick', todo }))`;
      }
      const [action] = (call as Ast.CallExpression).arguments;
      if (action) dispatched.push(action);
    }
    return { reducer, initial, returned: this.returnedLeaves(returned), dispatched };
  }

  /** The function a `useReducer` is handed as its reducer: one written in place, or a function or a `const` of one declared in this module. */
  protected reducerFunction(given: Ast.Node): FnNode | undefined {
    const k = this.kind;
    const inner = this.skipOuter(given);
    if (this.isFunctionLiteral(inner)) return inner as FnNode;
    if (inner.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(inner);
    if (declaration?.getSourceFile() !== this.sourceFile) return undefined;
    if (declaration.kind === k.FunctionDeclaration && (declaration as Ast.FunctionDeclaration).body) return declaration as FnNode;
    if (declaration.kind !== k.VariableDeclaration || !this.isConstName((declaration as Ast.VariableDeclaration).name)) return undefined;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    const fn = initializer && this.skipOuter(initializer);
    return fn && this.isFunctionLiteral(fn) ? fn as FnNode : undefined;
  }

  /** The one `useReducer` call of this module a function is handed to as its reducer. */
  protected reducerSite(fn: FnNode): Ast.CallExpression | undefined {
    const k = this.kind;
    if (!this.reducerCalls) {
      const calls = new Map<FnNode, Ast.CallExpression[]>();
      const visit = (node: Ast.Node): void => {
        if (node.kind === k.CallExpression && (node as Ast.CallExpression).arguments.length && this.hookName((node as Ast.CallExpression).expression) === 'useReducer') {
          const reducer = this.reducerFunction((node as Ast.CallExpression).arguments[0]!);
          if (reducer) calls.set(reducer, [...(calls.get(reducer) ?? []), node as Ast.CallExpression]);
        }
        node.forEachChild(visit);
      };
      visit(this.sourceFile);
      this.reducerCalls = calls;
    }
    const calls = this.reducerCalls.get(fn);
    return calls?.length === 1 ? calls[0] : undefined;
  }

  /** A parameter of the reducer of a `useReducer` the compiler follows: the state as it was (the first), what `dispatch` is given (the second). */
  private reducerParameter(fn: FnNode, parameter: Ast.ParameterDeclaration): Value | undefined {
    const k = this.kind;
    if (fn.getSourceFile() !== this.sourceFile) return undefined;
    // (By the syntax first: a function handed to a `useReducer` of this module.)
    const made = this.reducerSite(fn);
    if (!made || !this.isExternalCall(made)) return undefined;
    const use = this.reducerUse(made);
    if (typeof use === 'string') return undefined;
    const pattern = made.parent?.kind === k.VariableDeclaration ? (made.parent as Ast.VariableDeclaration).name : undefined;
    const first = pattern?.kind === k.ArrayBindingPattern ? (pattern as Ast.ArrayBindingPattern).elements[0] : undefined;
    if (first?.kind !== k.BindingElement) return undefined;
    const working = this.statesResolving.has(`reducer:${keyOf(first)}`);
    // A state the compiler does not follow: its reducer's parameters are what they were without it.
    if (!working && !this.heldReducer(first as Ast.BindingElement)) return undefined;
    if (same(fn.parameters[0], parameter)) {
      // Being worked out: what the other values give it.
      if (working) return this.heldSoFar(`reducer:${keyOf(first)}`)!;
      return this.resolveBindingElement(first as Ast.BindingElement);
    }
    if (same(fn.parameters[1], parameter)) return use.dispatched.length ? this.union(use.dispatched) : EMPTY;
    return undefined;
  }

  /** Whether a callee is the `dispatch` of a `useReducer` the compiler follows (see `heldReducer`). */
  protected followedDispatch(callee: Ast.Node): boolean {
    const k = this.kind;
    const name = this.skipOuter(callee);
    if (name.kind !== k.Identifier || !this.setterNames().has((name as Ast.Identifier).text)) return false;
    const dispatch = this.declarationOf(name);
    if (dispatch?.kind !== k.BindingElement || dispatch.getSourceFile() !== this.sourceFile || dispatch.parent.kind !== k.ArrayBindingPattern) return false;
    const pattern = dispatch.parent as Ast.ArrayBindingPattern;
    const state = pattern.elements[0];
    return same(pattern.elements[1], dispatch) && state?.kind === k.BindingElement && pattern.parent.kind === k.VariableDeclaration &&
      !!this.heldReducer(state as Ast.BindingElement);
  }

  /**
   * Whether an expression names the state a pattern element declares (`order` in
   * `[...order].reverse()`), or an updater's `previous` of it.
   */
  private mentions(node: Ast.Node, element: Ast.BindingElement): boolean {
    const k = this.kind;
    let found = false;
    const visit = (at: Ast.Node): void => {
      if (found) return;
      if (at.kind === k.Identifier) {
        const declaration = this.declarationOf(at);
        found = same(declaration, element) || (declaration?.kind === k.Parameter && this.isFnNode(declaration.parent) &&
          same((declaration.parent as FnNode).parameters[0], declaration) && same(this.updatedState(declaration.parent as FnNode), element));
      } else at.forEachChild(visit);
    };
    visit(node);
    return found;
  }

  /** Whether a callee is the setter of a `useState` the compiler follows (see `heldState`). */
  protected followedSetter(callee: Ast.Node): boolean {
    const k = this.kind;
    const name = this.skipOuter(callee);
    if (name.kind !== k.Identifier || !this.setterNames().has((name as Ast.Identifier).text)) return false;
    const setter = this.declarationOf(name);
    if (setter?.kind !== k.BindingElement || setter.getSourceFile() !== this.sourceFile || setter.parent.kind !== k.ArrayBindingPattern) return false;
    const pattern = setter.parent as Ast.ArrayBindingPattern;
    const state = pattern.elements[0];
    return same(pattern.elements[1], setter) && state?.kind === k.BindingElement && pattern.parent.kind === k.VariableDeclaration &&
      !!this.heldState(state as Ast.BindingElement);
  }

  /** The names the second element of `const [a, b] = call(...)` declares anywhere in this module: what may be a state's setter. */
  protected setterNames(): ReadonlySet<string> {
    if (this.setters) return this.setters;
    const k = this.kind;
    const names = new Set<string>();
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.VariableDeclaration) {
        const name = (node as Ast.VariableDeclaration).name;
        const second = name.kind === k.ArrayBindingPattern ? (name as Ast.ArrayBindingPattern).elements[1] : undefined;
        if (second?.kind === k.BindingElement && (second as Ast.BindingElement).name?.kind === k.Identifier) {
          names.add(((second as Ast.BindingElement).name as Ast.Identifier).text);
        }
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    return this.setters = names;
  }

  /**
   * The state whose setter a function is handed to as an update (`setSelected((previous) =>
   * ...)`): the element that declares it, for its first parameter. Undefined otherwise.
   */
  protected updatedState(fn: FnNode): Ast.BindingElement | undefined {
    const k = this.kind;
    let argument: Ast.Node = fn;
    while (argument.parent && this.isWrapper(argument.parent)) argument = argument.parent;
    const call = argument.parent;
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], argument)) return undefined;
    const callee = this.skipOuter((call as Ast.CallExpression).expression);
    // (By name first: most calls given a function are not of a setter, and the checker is asked only for those that may be.)
    if (callee.kind !== k.Identifier || !this.setterNames().has((callee as Ast.Identifier).text)) return undefined;
    const setter = this.declarationOf(callee);
    if (setter?.kind !== k.BindingElement || setter.getSourceFile() !== this.sourceFile || setter.parent.kind !== k.ArrayBindingPattern) return undefined;
    const pattern = setter.parent as Ast.ArrayBindingPattern;
    const state = pattern.elements[0];
    if (!same(pattern.elements[1], setter) || state?.kind !== k.BindingElement) return undefined;
    const initializer = pattern.parent.kind === k.VariableDeclaration ? (pattern.parent as Ast.VariableDeclaration).initializer : undefined;
    const made = initializer && this.skipOuter(initializer);
    return made?.kind === k.CallExpression && this.hookName((made as Ast.CallExpression).expression) === 'useState' &&
      this.isExternalCall(made as Ast.CallExpression) ? state as Ast.BindingElement : undefined;
  }

  private bindingMember(element: Ast.BindingElement, source: Value, typenames: readonly string[], name: string): Value {
    if (name !== '__typename' && !typenames.some((typename) => this.schema.field(typename, name))) {
      return (this.mayCarry(element.name ?? element) ? this.addedMember(source, name) : undefined) ?? EMPTY;
    }
    if (!source.targets.length) {
      this.untraceable(element, source.why, element, name);
      return source.why === REPORTED ? { targets: EMPTY.targets, why: REPORTED } : EMPTY;
    }
    return this.fieldValue(this.selectField(source.targets, typenames, name, element), element);
  }

  /** What a field read selects; nothing, already reported, when its arguments were rejected. */
  protected fieldValue(targets: readonly Target[], access: Ast.Node): Value {
    return !targets.length && this.rejectedFields.has(keyOf(access)) ? { targets, why: REPORTED } : { targets };
  }

  protected resolveParameter(parameter: Ast.ParameterDeclaration): Value {
    const fn = parameter.parent as FnNode;
    if (!this.isFnNode(fn)) return EMPTY;
    // memo's comparator: React gives it the component's props, which the compiler does not follow there (see `comparatorWhy`).
    const compared = this.comparatorWhy(fn);
    if (compared) return { targets: EMPTY.targets, why: compared };
    // A function written where a form, or a method or hook of one, is given it (`handleSubmit((values) => ...)`): what the
    // form gives it (see `formValue`).
    const formSite = this.isFunctionLiteral(fn) || fn.kind === this.kind.FunctionDeclaration ? this.formCallbackSite(fn) : undefined;
    const form = formSite && this.formSite(formSite);
    if (form) return this.formValue(this.typeAt(parameter), form.made, form.keys, parameter, 0);
    // A function of `startPages()` whose shape is wrong (TACTIQL1063): that error is why its reads have no query.
    if (this.rejectedPages.has(keyOf(fn))) return { targets: EMPTY.targets, why: REPORTED };

    // `setSelected((previous) => ...)`: the state as it was.
    const state = same(fn.parameters[0], parameter) ? this.updatedState(fn) : undefined;
    if (state) return this.resolveBindingElement(state);
    // The reducer of a `useReducer` the compiler follows: the state as it was, and what `dispatch` is given.
    const reduced = this.reducerParameter(fn, parameter);
    if (reduced) return reduced;

    // `<Ctx.Consumer>{(value) => ...}</Ctx.Consumer>`: what the context holds, read like useContext(Ctx).
    const consumers = this.consumerElementsOf(fn);
    if (consumers.length) {
      if (!same(fn.parameters[0], parameter)) return EMPTY;
      return this.mergeValues(consumers.map((consumer) => this.contextRead(consumer) ?? EMPTY));
    }

    // The listener of `api.watch(def, arg, (state) => ...)`: `state.data` is what the
    // definition's callback returns, read like the result of `startQuery(def, arg)`.
    const watched = this.watchOf(fn);
    if (watched) {
      if (!same(fn.parameters[0], parameter)) return EMPTY;
      const { call, use } = watched;
      const data = lazyValue(() => (use.fn ? this.callResult(call, use.fn) ?? EMPTY : { targets: EMPTY.targets, why: REPORTED }));
      return { targets: EMPTY.targets, lazy: new Map([['data', data]]) };
    }

    // A reducer's event comes from its subscription; its previous value is whatever
    // it returned before, which is what the subscription call evaluates to.
    const subscription = this.reducerOf(fn);
    if (subscription) {
      const index = fn.parameters.findIndex((candidate) => same(candidate, parameter));
      const typenames = this.carriedAt(parameter);
      if (index > 1 || !typenames.length) return EMPTY;
      const { call, executor } = this.operationMeta.get(subscription)!;
      const event = executor!.target;
      const previous = index === 0 ? this.resolve(call) : undefined;
      // While the call itself is being resolved, the previous value adds nothing yet.
      if (previous === CYCLE) return CYCLE;
      const source = previous ? previous.targets : event ? [{ set: event, root: subscription }] : [];
      const targets = this.compatible(source, typenames);
      return targets.length ? { targets } : EMPTY;
    }

    // `startPages()`: the page function reads from the query root; the second function
    // gets what the page function returns. The page parameter is never schema data.
    const pages = this.pagesOf(fn);
    if (pages) {
      // Schema data as the page parameter is an error of its own (see `checkPages`).
      if (!same(fn.parameters[0], parameter)) return pages.role === 0 && this.carriedAt(parameter).length ? { targets: EMPTY.targets, why: REPORTED } : EMPTY;
      const nested = pages.meta.nested;
      if (pages.role === 0 && nested) {
        // Read twice: where the function reads `source` (page one, with the parent), and
        // in the pages operation under the refetch path (every later page).
        const source = this.resolve(nested.source);
        const path = this.nestedPath(pages.operation, pages.meta);
        const entity = path && path.entity !== pages.operation.set ? [{ set: path.entity, root: pages.operation }] : [];
        // A source the compiler cannot read page one from is TACTIQL1169 (see `buildNestedPath`): reads stay quiet.
        if (!source.targets.length && !path) return { targets: EMPTY.targets, why: REPORTED };
        if (path?.via === 'root') return { targets: [...source.targets, { set: pages.operation.set, root: pages.operation }] };
        return { targets: [...source.targets, ...entity], why: source.why };
      }
      if (pages.role === 0) return { targets: [{ set: pages.operation.set, root: pages.operation }] };
      return this.pageValue(pages.meta);
    }

    // `refetchFrom: (query) => ...` of a nested feed reads from the root of its pages operation.
    const refetchFrom = this.refetchFromOf(fn);
    if (refetchFrom) return same(fn.parameters[0], parameter) ? { targets: [{ set: refetchFrom.operation.set, root: refetchFrom.operation }] } : EMPTY;

    // Objects a page function returns, handed to an array callback: `feed.pages.map((page) => page.list)`.
    if (same(fn.parameters[0], parameter) && this.isArrayCallback(fn)) {
      const member = this.calleeMember((fn.parent as Ast.CallExpression).expression)!;
      const list = member.name !== undefined && !member.name.startsWith('reduce') ? this.resolve(member.receiver) : undefined;
      if (list?.page) return list;
    }

    const callback = this.callbackOf(fn);
    if (!callback) {
      const loose = this.itemTypedLoosely(fn, parameter);
      if (loose) return loose;
    }
    if (callback?.why === REPORTED) return { targets: EMPTY.targets, why: REPORTED };
    if (callback?.why) {
      // Reported once, at the callback, rather than at each read.
      this.report('error', codes.callbackData, parameter, `Cannot tell which query the data in "${this.text(parameter.name)}" comes from: ${callback.why}.`,
        { recipe: 'type-callback-parameter' });
      return { targets: EMPTY.targets, why: REPORTED };
    }
    if (callback && !callback.bound) {
      // (A parameter typed by the fields it reads is the data the place it is handed to gives it, see `parameterDataType`.)
      const given = this.parameterDataType(fn, parameter);
      const typenames = this.facts.carried(given);
      // The accumulator of a `reduce` is also what the callback returned before (`(list, todo) => list.concat(todo.author)`).
      const member = same(fn.parameters[0], parameter) && fn.parent?.kind === this.kind.CallExpression
        ? this.calleeMember((fn.parent as Ast.CallExpression).expression)
        : undefined;
      const accumulated = member?.name?.startsWith('reduce') && same((fn.parent as Ast.CallExpression).arguments[0], fn) && this.isListValue(member.receiver)
        ? this.returnsOf(fn)
        : [];
      // And what the callback puts into it (`(acc, todo) => { acc[todo.id] = todo; return acc; }` from `{}`).
      const put = accumulated.length && this.isReduceAccumulator(parameter)
        ? this.fillsOf(parameter.name as Ast.Identifier, (parameter.name as Ast.Identifier).text, undefined, true)
        : accumulated.length && this.isReduceAccumulator(parameter, true) ? this.accumulatorFills(parameter) : undefined;
      if (typeof put === 'string') return { targets: EMPTY.targets, why: put };
      const cycles = this.cycles;
      const source = this.union([...(callback.sources ?? []), ...accumulated, ...(put ?? [])]);
      const sources = source.targets;
      // A parameter typed as the data, given objects the code made around it (react-select's groups,
      // `options={[{ label: 'Todos', options: todos }]}`): the library hands it the data inside, wherever that is in them.
      if (!sources.length && (source.members || source.lazy) && typenames.length && this.facts.direct(this.withoutNullish(given)).length) {
        const inside = this.heldWithin(source, typenames, fn, 0);
        if (inside.length) return { targets: inside };
      }
      // Objects the code made around the data, with no data of their own (tuples kept by position): each item has their members.
      if (source.page && !sources.length && (source.members || source.lazy) && same(fn.parameters[0], parameter)) return source;
      // In a generic function, the items of a list it is given (`a.map((item) => ...)` in `zip<A, B>(a: A[], ...)`): whatever the caller passes.
      if (!sources.length && source.param && !source.members && !source.lazy && !accumulated.length) return { targets: EMPTY.targets, param: source.param };
      if (typenames.length) {
        // A pair or tuple of data and boxes of it (`[author, items]` of a `Map.groupBy`): what the boxes hold too.
        const type = given;
        const held = this.facts.direct(this.withoutNullish(type)).length ? typenames : this.heldTypenames(type);
        const targets = this.compatible(sources, held);
          // Resolved again from inside what the callback returns: what it holds is still being found.
        if (!targets.length && accumulated.length && this.cycles !== cycles) return CYCLE;
        // Elements of data that cannot be traced (what an out-of-sight `getRows()` returns, a rejected field call): the reads say why.
        return targets.length ? { targets } : source.why ? { targets, why: source.why } : EMPTY;
      }
      // Objects the code made around the data (`todos.map((todo) => ({ todo }))`): each item has their members.
      if (source.page && !source.targets.length && same(fn.parameters[0], parameter)) return source;
      // An object of data (`renderItem={({ item }) => ...}`): each property reads from
      // the data passed alongside that it can hold.
      const lazy = new Map<string, Lazy<Value>>();
      // Given objects the code made with no data of their own (`rowProps={{ todos }}` beside a package's callback): each member
      // is what is written at that name in them, every one of them; by type only where nothing is written there.
      // (Each an object written there, or a `const` of one that is only placed, see `placedObject`: not a list of them, whose
      // items count as made only where the list's resolution says so, `page`, returned above.)
      const made = !sources.length && (source.members || source.lazy) && !!callback.sources?.length && callback.sources.every((node) =>
        this.skipOuter(node).kind === this.kind.ObjectLiteralExpression || this.placedObject(node));
      for (const slot of this.recordSlots(given)) {
        lazy.set(slot.name, framed(() => {
          const written = made && (source.members?.has(slot.name) || source.lazy?.has(slot.name) || source.computed || source.open)
            ? this.memberOf(source, slot.name, parameter, undefined) : undefined;
          if (written) return written;
          const targets = this.compatible(sources, slot.carried);
          return targets.length ? { targets } : source.why ? { targets, why: source.why } : EMPTY;
        }));
      }
      if (lazy.size) return { targets: EMPTY.targets, lazy };
      // Objects around the data deeper down (`{ inner: { todo } }`): a box of what it can hold, read like a library's.
      const held = this.heldTypenames(given);
      const boxed = held.length ? this.compatible(sources, held) : [];
      return boxed.length ? { targets: boxed } : held.length && source.why ? { targets: boxed, why: source.why } : EMPTY;
    }

    const index = fn.parameters.findIndex((candidate) => same(candidate, parameter));
    const entry = this.entryOf(fn);
    // A value of a type parameter (`<T>(t: T) => ({ item: t })`, `items: readonly T[]`):
    // whatever the caller passes, which a summary of what the function returns hands back to it.
    if (!entry && index >= 0 && (this.typeParameterOf(fn, parameter) ||
        (!!fn.typeParameters?.length && !parameter.dotDotDotToken && this.isGenericData(this.typeAt(parameter))))) {
      return { targets: EMPTY.targets, param: { fn, index, path: [] } };
    }
    if (!entry || index < 0) return EMPTY;
    const param: ParamPath = { fn, index, path: [] };
    const whole = entry.slots.some((slot) => slot.index === index && !slot.path.length);
    return whole ? { targets: this.slotTarget(param) } : { targets: EMPTY.targets, param };
  }
}
