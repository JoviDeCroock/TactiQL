/**
 * Layer 7 of the chain listed at the top of analyze.ts, the section "Places" of a module's
 * analysis: which object an expression reaches, where the compiler can tell for certain
 * (`placeOf`), and what rests on it: the writes a call may make to an object's fields
 * (`fieldWrites`), whether a value differs where the query starts (`differs`), the slots,
 * defaults and guards of a fragment's arguments, and how a value passed in a fragment root is
 * classified (`classifyPassed`). What it calls in the rest of the analysis is declared as
 * abstract members in `AnalysisSurface`, or here when no other section calls it.
 */
import type { GraphQLInputType } from 'graphql';
import type { Edit, Entry } from './analysis-results.ts';
import type { AmbientValueRead, CallLike, DiffersContext, FieldSite, FnNode, Guard, OperationMeta, ParamPath, Place, PropertyEntry, StaleWrite, WriteRule } from './analysis-types.ts';
import { constant, joinParts, within } from './analyze-functions.ts';
import { EFFECT_HOOKS, ELEMENT, INDEX_NAME, LATER_BUILTINS, LATER_HOOKS, LIST_NAMES, NO_DEFAULT, NO_NAMES, NO_ROOTS } from './analyze-tables.ts';
import type { ModuleAnalysis } from './analyze.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { ARRAY_CALLBACKS, ARRAY_MUTATORS, COLLECTION_MUTATORS, copyOf, isExternalPath, OBJECT_MUTATORS, REFLECT_MUTATORS, RETURNS_RECEIVER, RETURNS_TARGET, type CopyHooks, type LeafHooks } from './builtins.ts';
import { codes } from '../diagnostics/diagnostics.ts';
import type { PropertyNames } from '../checker/facts.ts';
import { ANY_NAMES, mergeWrite, unionNames, type FieldWrite, type FieldWriteCycles, type FieldWrites, type HandedArg, type HandedRun } from './field-writes.ts';
import { ambientKey, atomicText, computedKey, defaultsKey, passedValueKey, slotKey, walkSelectionSets, type AmbientValue, type ArgSlot, type ArgUse, type ArgValue, type ComputedArgument, type Condition, type FragmentIR, type JsLiteral, type OperationIR, type PassedFix, type PassedValue, type PassedValues, type RootIR, type SelectionSet, type SlotDefault, type SlotDefaults } from '../ir.ts';
import { literalToValue, truthy } from '../shared/literal.ts';
import { graphqlName } from '../project/module-names.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import { QueriesAsSignals } from './queries-as-signals.ts';

/** The methods of a list that give their callback each item's index second. */
const ITEM_INDEX_METHODS = new Set(['map', 'flatMap', 'forEach', 'filter', 'some', 'every', 'find', 'findIndex']);

export abstract class Places extends QueriesAsSignals {
  protected operationMeta = new Map<OperationIR, OperationMeta>();
  /** The function each fragment belongs to; its non-schema slots are fragment arguments. */
  protected fragmentFns = new Map<FragmentIR, FnNode>();
  private guards = new Map<FragmentIR, Map<string, Guard>>();
  private passedCache = new Map<string, PassedValues>();
  /** See `binaryOperators`. */
  private computedOperators: ReadonlyMap<number, string> | undefined;
  /** Where each guard of a fragment is written, by its key (see `guardOf`). */
  protected fragmentGuardSites = new Map<FragmentIR, Map<string, { start: number; end: number }[]>>();
  private fieldSummaries = new Map<string, FieldWrites>();
  /** Writes by property name in a function or module (see `fieldSitesIn`). */
  private fieldSites = new Map<string, { sites: readonly FieldSite[]; pending: ReadonlySet<string> }>();
  /** Whether a binding's object (`deep`: or anything in it) is only reached through the binding (see `contained`). */
  private containedBindings = new Map<string, boolean>();
  /** Places of expressions, by node and path (see `placeOf`). */
  private places = new Map<string, Place | null>();
  /** Declarations `readRoots` found, by key. */
  protected rootDeclarations = new Map<string, Ast.Node>();
  /** Consumer fragments of what a function of the module that starts a query returns. */
  protected callConsumers = new Set<FragmentIR>();


  // What only this section calls in the rest of the analysis (the rest is in `AnalysisSurface`).
  /** Completed summaries live with the module. Recursion can cross into any module of this compiler (`ModuleAnalysis`'s constructor sets it). */
  protected abstract readonly writeCycles: FieldWriteCycles;
  /** The name of the operation variable an ambient value of a fragment becomes, added to the fragment's ambient values once per value and type (in `ArgumentSites`). */
  protected abstract ambientArgument(root: FragmentIR, read: AmbientValueRead, expression: Ast.Node, type: string, hint: string, expr?: string, guard?: boolean): string;
  /** An ambient value as an operation computes it where it starts, and where it is read (see `AmbientValue`) (in `ArgumentSites`). */
  protected abstract ambientSource(_root: FragmentIR, read: AmbientValueRead, expression: Ast.Node, hint: string, expr?: string): Omit<AmbientValue, 'name' | 'type'>;
  /** TACTIQL1004 at a write, in the function reading a fragment's data, that runs while it renders and before an ambient value of it is read (`CFG.size = 64; user.avatar({ size: CFG.size })`) (in `ArgumentSites`). */
  protected abstract ambientWritten(expression: Ast.Node, root: FragmentIR): boolean;
  /** Schema data an argument is computed from (in `BindingWrites`). */
  protected abstract queryDataIn(expression: Ast.Node, depth?: number): Ast.Node | undefined;
  /** What the built-in classifiers (builtins.ts) ask of this analysis, made once (in `WriteRuleAnalysis`). */
  protected abstract get builtins(): CopyHooks & LeafHooks;
  /** One of the language's conversions on primitives (`Number(n)`, `text.trim()`): `quiet` when it cannot throw (in `Hoisting`). */
  protected abstract pureCall(node: Ast.Node): 'quiet' | 'throws' | undefined;
  /** Whether an expression can be evaluated where the query starts: free of side effects, using only bindings that exist by then, and unchanged before the read (see `writtenAfter`) (in `Hoisting`). */
  protected abstract canHoist(expression: Ast.Node, operation: OperationIR, rule?: WriteRule): boolean;
  /** The value of an expression made of literals, constants, `+ - / %` and templates (in `ArgumentSites`). */
  protected abstract fold(expression: Ast.Node, depth: number): string | number | undefined;
  /** One guard as tested where the query starts, remembering the name its variable gets (in `Hoisting`). */
  protected abstract guardPart(expression: Ast.Node, text: string, positive: boolean, nullish: boolean | undefined): string;
  /** Whether a node holds the call that starts the query (`meta.callStart`): a branch that does was taken when the query started, so what guards it is no condition of the query (in `Hoisting`). */
  protected abstract heldAtStart(meta: OperationMeta): (node: Ast.Node) => boolean;
  /** Source text of an expression evaluated where a page's variables are computed (in `Hoisting`). */
  protected abstract hoistText(expression: Ast.Node): string;
  /** The name a callee is declared with, through imports and re-exports under another name (`useState as state`), namespaces (`R.state`), keys (`R['state']`, `R[key]`) and `const` aliases (see `calleeTarget`) (in `ReturnSummaries`). */
  protected abstract hookName(callee: Ast.Node): string | undefined;
  /** A function literal passed to an array method (`todos.map(...)`), which runs it right away (in `Hoisting`). */
  protected abstract isArrayCallback(fn: Ast.Node): boolean;
  /** Whether `child` of `node` runs only under a condition that is not a guard: the body of a loop, a `switch` case, a `try` block (what throws there is caught) or `catch` clause, a labeled statement (it can be left with `break`) (in `Hoisting`). */
  protected abstract isConditionalStatement(node: Ast.Node, child: Ast.Node): boolean;
  /** Whether the checker types a node, without null and undefined, as a list (in `Resolution`). */
  protected abstract isListValue(node: Ast.Node): boolean;
  /** A literal, under parentheses and `as` (in `BindingWrites`). */
  protected abstract isLiteralish(node: Ast.Node): boolean;
  /** The key fields printing selects in each set whatever the code reads (see `withKeys` in print.ts): a read of one behind a guard gets no variable, which would go unused. */
  protected abstract keyedFields(set: SelectionSet, inherited: readonly string[] | undefined): Map<SelectionSet, Set<string>>;
  /** Whether a statement may leave the code after it unrun: it returns, throws, or breaks out of or continues a loop around it (in `Hoisting`). */
  protected abstract mayLeave(statement: Ast.Node): boolean;
  /** Remembers where a guard of a fragment is written (see `guardSourcesOf`) (in `Hoisting`). */
  protected abstract noteFragmentGuard(fragment: FragmentIR, key: string, node: Ast.Node): void;
  /** Records the guards a variable (an operation's) or argument (a fragment's) tests (see `guardSourcesOf`) (in `Hoisting`). */
  protected abstract noteGuardVariable(root: RootIR, name: string, sites: readonly { start: number; end: number }[]): void;
  /** Edits that rename the names a page parameter binds within a range (see `pageParamText`) (in `Hoisting`). */
  protected abstract pageParamEdits(root: Ast.Node): Edit[];
  /** The first binding in an expression that is assigned after it is declared, if any (in `BindingWrites`). */
  protected abstract reassignedBinding(expression: Ast.Node): Ast.Identifier | undefined;
  /** Whether the callee of a call declares a function for its parameter `index` (any parameter, for undefined): a callback it may call (in `WriteRuleAnalysis`). */
  protected abstract takesFunctionAt(call: Ast.CallExpression | Ast.NewExpression, index: number | undefined): boolean;
  /** The first of the statements run between the query start and a read (see `guardsOnPath`) that may throw (see `codeMayThrow`) (in `Hoisting`). */
  protected abstract throwingCallIn(statements: readonly Ast.Node[]): Ast.Node | undefined;
  /** Whether evaluating an expression can throw other than by reading a property of null or undefined (see `codeMayThrow`) (in `Hoisting`). */
  protected abstract throwsOtherwise(expression: Ast.Node): boolean;
  /** The first part of a value passed on that no query can compute where it starts, when the value has others; undefined when it is all of it or the compiler cannot tell (in `ArgumentSites`). */
  protected abstract unknownPart(expression: Ast.Node, fn: FnNode | undefined): string | undefined;
  /** The name of the variable an argument value becomes: that of the expression when it is a plain name or member (`continent`, `props.continent`, a signal's `.value`), else the path of input fields it is written at (`filter_continent_eq`) (in `ArgumentSites`). */
  protected abstract variableHint(expression: Ast.Node, path: readonly string[]): string;
  /** A write that changes, between the start of the query and the read, what a hoisted expression reads (in `WriteRuleAnalysis`). */
  protected abstract writtenAfter(expression: Ast.Node, meta: OperationMeta, rule: WriteRule): StaleWrite | undefined;

  // ---------------------------------------------------------------------------
  // Places: which object an expression reaches, where the compiler can tell for certain
  // ---------------------------------------------------------------------------

  /**
   * The place of the value at `path` below an expression (see `Place`), following only
   * names that cannot hold another object: a binding never assigned again, through what
   * it was declared with; a destructured binding; a member of a literal; what a project
   * function returns of a parameter; what a built-in returns of its receiver or target.
   * Undefined: a new object, or one the compiler cannot name.
   */
  protected placeOf(expression: Ast.Node, path: readonly string[] = [], depth = 0): Place | undefined {
    if (depth > 12) return undefined;
    const key = `${keyOf(expression)}|${path.join('\0')}`;
    const known = this.places.get(key);
    if (known !== undefined) return known ?? undefined;
    const found = this.findPlace(expression, path, depth);
    this.places.set(key, found ?? null);
    return found;
  }

  private findPlace(expression: Ast.Node, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.PropertyAccessExpression: {
        const access = node as Ast.PropertyAccessExpression;
        return this.placeOf(access.expression, [access.name.text, ...path], depth + 1);
      }
      case k.ElementAccessExpression: {
        const access = node as Ast.ElementAccessExpression;
        return this.placeOf(access.expression, [this.literalKey(access.argumentExpression) ?? '*', ...path], depth + 1);
      }
      case k.ThisKeyword: {
        // An arrow's `this` is its maker's; a class field's, the instance's.
        let owner = this.functionOf(node);
        while (owner && owner.kind === k.ArrowFunction) {
          if (owner.parent?.kind === k.PropertyDeclaration) return { root: `this:${keyOf(owner.parent.parent!)}`, path };
          owner = this.functionOf(owner);
        }
        return owner ? { root: `this:${keyOf(owner)}`, path } : undefined;
      }
      case k.ObjectLiteralExpression:
      case k.ArrayLiteralExpression:
        return path.length ? this.literalPlace(node, path, depth) : undefined;
      case k.CallExpression:
        return this.returnedPlace(node as Ast.CallExpression, path, depth);
      case k.Identifier:
        return this.bindingPlace(node as Ast.Identifier, path, depth);
    }
    return undefined;
  }

  /** A binding's place: its own, or, for one never assigned again, that of what it was declared with. */
  private bindingPlace(identifier: Ast.Identifier, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const declaration = this.declarationOf(identifier);
    if (!declaration) return undefined;
    const own: Place = { root: keyOf(declaration), path };
    this.rootDeclarations.set(own.root, declaration);
    if (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement && declaration.kind !== k.Parameter) return own;
    const name = (declaration as Ast.VariableDeclaration).name;
    // Assigned again: which object it holds at the write depends on the way there.
    if (name.kind !== k.Identifier) return own;
    // A parameter of another module's function, as it is when the function starts.
    if (declaration.kind === k.Parameter && declaration.getSourceFile().fileName !== this.file) return own;
    if (!this.isConstName(name) && (declaration.getSourceFile().fileName !== this.file || this.writesOf(name).length)) return undefined;
    if (declaration.kind === k.Parameter) return this.elementPlace(declaration as Ast.ParameterDeclaration, path, depth) ?? own;
    if (declaration.kind === k.BindingElement) return this.patternPlace(declaration as Ast.BindingElement, path, depth) ?? own;
    return this.declaredPlace(declaration as Ast.VariableDeclaration, path, depth) ?? own;
  }

  /** What a variable holds: what it is declared with, or, for a `for...of` variable, an element of the list. */
  private declaredPlace(variable: Ast.VariableDeclaration, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    if (variable.initializer) return this.placeOf(variable.initializer, path, depth + 1);
    const loop = variable.parent?.parent;
    if (loop?.kind !== k.ForOfStatement || (loop as Ast.ForOfStatement).awaitModifier) return undefined;
    const list = (loop as Ast.ForOfStatement).expression;
    return this.mayBeList(list) ? this.placeOf(list, ['*', ...path], depth + 1) : undefined;
  }

  /** What the element parameter of an array method's callback holds: an element of the list (`items.forEach((item) => ...)`). */
  private elementPlace(parameter: Ast.ParameterDeclaration, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    let fn: Ast.Node = parameter.parent;
    if (!this.isFunctionLiteral(fn)) return undefined;
    while (fn.parent && this.isWrapper(fn.parent)) fn = fn.parent;
    const call = fn.parent;
    if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], fn)) return undefined;
    const member = this.calleeMember((call as Ast.CallExpression).expression);
    if (!member || !ARRAY_CALLBACKS.has(member.name ?? '') || !this.isListValue(member.receiver)) return undefined;
    const index = (parameter.parent as FnNode).parameters.findIndex((other) => same(other, parameter));
    const element = member.name!.startsWith('reduce') ? index === 1 : member.name === 'sort' || member.name === 'toSorted' ? index <= 1 : index === 0;
    return element ? this.placeOf(member.receiver, ['*', ...path], depth + 1) : undefined;
  }

  /** The place of what a destructured binding holds: through the pattern, at what it destructures. */
  private patternPlace(element: Ast.BindingElement, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const full = [...path];
    let node: Ast.Node = element;
    while (node.kind === k.BindingElement) {
      const binding = node as Ast.BindingElement;
      // A default may stand in for what is there.
      if (binding.initializer) return undefined;
      const pattern = binding.parent;
      if (pattern.kind === k.ObjectBindingPattern) {
        if (binding.dotDotDotToken) {
          // `...rest`: a new object with the other properties of the same object.
          const elements = (pattern as Ast.ObjectBindingPattern).elements;
          if (!full.length || elements.some((other) => !other.dotDotDotToken && this.nameOfProperty(other.propertyName ?? other.name) === full[0])) return undefined;
        } else {
          const name = this.nameOfProperty(binding.propertyName ?? binding.name);
          if (name === undefined) return undefined;
          full.unshift(name);
        }
      } else {
        const index = (pattern as Ast.ArrayBindingPattern).elements.findIndex((other) => same(other, binding));
        if (binding.dotDotDotToken) {
          // `...rest`: a new list of the elements from `index` on.
          const head = full[0];
          if (head === undefined || (head !== '*' && !INDEX_NAME.test(head))) return undefined;
          if (head !== '*') full[0] = String(index + Number(head));
        } else full.unshift(String(index));
      }
      node = pattern.parent;
    }
    if (node.kind === k.Parameter) {
      this.rootDeclarations.set(keyOf(node), node);
      return this.elementPlace(node as Ast.ParameterDeclaration, full, depth) ?? { root: keyOf(node), path: full };
    }
    return node.kind === k.VariableDeclaration ? this.declaredPlace(node as Ast.VariableDeclaration, full, depth) : undefined;
  }

  /** What is at `path` in a literal: a member it was made with, or what it spreads there. */
  private literalPlace(literal: Ast.Node, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const head = path[0]!;
    const rest = path.slice(1);
    if (head === '*') return undefined;
    if (literal.kind === k.ArrayLiteralExpression) {
      if (!INDEX_NAME.test(head)) return undefined;
      const elements = (literal as Ast.ArrayLiteralExpression).elements;
      const index = Number(head);
      const spread = elements.findIndex((element) => element.kind === k.SpreadElement);
      if (spread < 0 || index < spread) {
        const element = elements[index];
        return element && element.kind !== k.OmittedExpression ? this.placeOf(element, rest, depth + 1) : undefined;
      }
      // `[a, ...list]`: from the spread on, element `n` is the list's `n - spread`, when nothing follows it.
      if (spread !== elements.length - 1) return undefined;
      return this.placeOf((elements[spread] as Ast.SpreadElement).expression, [String(index - spread), ...rest], depth + 1);
    }
    // The last property that may give `head` its value; a spread only when nothing before it may.
    let found: { value: Ast.Node | undefined; spread?: true } | undefined;
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) {
        found = found ? { value: undefined } : { value: (property as Ast.SpreadAssignment).expression, spread: true };
        continue;
      }
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) found = { value: undefined };
      else if (name === head) {
        found = {
          value: property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
            : undefined,
        };
      }
    }
    if (!found?.value) return undefined;
    return found.spread ? this.placeOf(found.value, path, depth + 1) : this.placeOf(found.value, rest, depth + 1);
  }

  /**
   * The place of what a call returns, when it is something it was given: a built-in's
   * receiver (`list.sort()`) or target (`Object.assign(x, ...)`), the parameter a
   * project function returns (or a module-level object it returns).
   */
  private returnedPlace(call: Ast.CallExpression, path: readonly string[], depth: number): Place | undefined {
    const k = this.kind;
    const target = this.calleeTarget(call.expression);
    if (!target) return undefined;
    const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    if (!handle || isExternalPath(handle.path)) {
      const owner = target.receiver?.kind === k.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
      if (owner === 'Object' && RETURNS_TARGET.has(target.text) && call.arguments[0]) return this.placeOf(call.arguments[0], path, depth + 1);
      if (target.receiver && RETURNS_RECEIVER.has(target.text) && (this.mayBeList(target.receiver) || this.isCollection(target.receiver))) {
        return this.placeOf(target.receiver, path, depth + 1);
      }
      // `list.at(0)` is `list[0]`.
      const index = target.text === 'at' && call.arguments.length === 1 ? this.literalKey(call.arguments[0]!) : undefined;
      if (target.receiver && index !== undefined && INDEX_NAME.test(index) && this.mayBeList(target.receiver)) {
        return this.placeOf(target.receiver, [index, ...path], depth + 1);
      }
      return undefined;
    }
    const callees = this.calleeBodies(call);
    const fn = callees.length === 1 ? callees[0]! : undefined;
    const returned = fn && this.returnedExpressions(fn);
    if (!fn || returned?.length !== 1) return undefined;
    const inner = this.placeOf(returned[0]!, path, depth + 1);
    const declaration = inner && this.rootDeclarations.get(inner.root);
    if (!inner || !declaration) return undefined;
    // A binding from outside the function (a module's, or one it closes over) is the same at every call.
    if (declaration.kind !== k.Parameter || !same(declaration.parent, fn)) return within(declaration, fn) ? undefined : inner;
    const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
    const args = call.arguments;
    if (index < 0 || (declaration as Ast.ParameterDeclaration).dotDotDotToken || !args[index] || args.slice(0, index + 1).some((arg) => arg.kind === k.SpreadElement)) {
      return undefined;
    }
    return this.placeOf(args[index]!, inner.path, depth + 1);
  }

  /** The first line of a node's code, shortened, for messages. */
  /** The first line of a node of any module, shortened, for messages. */
  protected foreignText(node: Ast.Node): string {
    const source = node.getSourceFile();
    const first = source.text.slice(node.getStart(source), node.end).split('\n')[0]!.trim();
    return first.length > 60 ? `${first.slice(0, 57)}...` : first;
  }

  protected codeLine(node: Ast.Node): string {
    const first = this.text(node).split('\n')[0]!.trim();
    return first.length > 60 ? `${first.slice(0, 57)}...` : first;
  }

  /**
   * The writes that may run between the start of a query and a read: those of the
   * function that starts it, and for a binding declared outside it, those of the
   * function or module that declares it.
   */
  protected windowSites(roots: ReadonlySet<string>, boundary: Ast.Node | undefined): readonly FieldSite[] {
    const region = boundary ?? this.sourceFile;
    const own = this.fieldSitesIn(region).sites;
    if (!boundary) return own;
    const scopes: Ast.Node[] = [];
    for (const root of roots) {
      const declaration = this.rootDeclarations.get(root);
      if (!declaration) continue;
      const scope = declaration.getSourceFile().fileName !== this.file ? this.sourceFile : this.scopeNode(declaration);
      if (!same(scope, boundary) && within(boundary, scope) && !scopes.some((other) => same(other, scope))) scopes.push(scope);
    }
    if (!scopes.length) return own;
    return [...own, ...scopes.flatMap((scope) => this.fieldSitesIn(scope, boundary).sites)];
  }

  /** The function a declaration is local to, or its module. */
  protected scopeNode(declaration: Ast.Node): Ast.Node {
    let scope: Ast.Node = declaration;
    while (scope.parent && !this.isFunctionBoundary(scope.parent)) scope = scope.parent;
    return scope.parent ?? scope;
  }

  /** Whether a node is in a loop inside `boundary`, so that it may run again after what follows it. */
  protected inLoop(node: Ast.Node, boundary: Ast.Node): boolean {
    const k = this.kind;
    for (let parent = node.parent; parent && !same(parent, boundary); parent = parent.parent) {
      if (parent.kind === k.ForStatement || parent.kind === k.ForInStatement || parent.kind === k.ForOfStatement ||
          parent.kind === k.WhileStatement || parent.kind === k.DoStatement) return true;
    }
    return false;
  }

  /**
   * Whether the function made in `boundary` that `site` is in cannot have run by the
   * time of `read`: it is not used before it (`const onClick = () => ...` handed out in
   * what is returned), so nothing can call it in between.
   */
  protected unusedBefore(site: Ast.Node, boundary: Ast.Node, read: Ast.Node, rule: WriteRule): boolean {
    const k = this.kind;
    let top: Ast.Node | undefined;
    for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
      // A class's methods run on its instances, wherever they are.
      if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) return false;
      if (this.isFunctionBoundary(node)) top = node;
    }
    if (!top) return false;
    let holder: Ast.Node = top;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    // `el.onclick = () => ...`: assigning a function does not run it. For an argument, what
    // may run it later is out of sight, for the development check; a guard stays wary.
    const assigned = holder.parent && this.isAssignment(holder.parent) && same(holder.parent.right, holder) &&
      holder.parent.operatorToken.kind === k.EqualsToken && this.skipOuter(holder.parent.left).kind !== k.Identifier;
    if (assigned && rule === 'argument') return true;
    const variable = holder.parent?.kind === k.VariableDeclaration && same((holder.parent as Ast.VariableDeclaration).initializer, holder)
      ? holder.parent as Ast.VariableDeclaration
      : undefined;
    const name = top.kind === k.FunctionDeclaration ? (top as Ast.FunctionDeclaration).name
      : variable && variable.name.kind === k.Identifier && this.isConstName(variable.name) ? variable.name
      : undefined;
    if (!name) return top.pos >= read.end && !variable;
    const symbol = this.symbolAt(name);
    if (!symbol) return false;
    return this.referencesTo(symbol).every((handle) => {
      const reference = handle.resolve();
      return !reference || same(reference, name) || (reference.pos >= read.end && same(this.functionOf(reference), boundary));
    });
  }

  /** Whether a write is an assignment to a signal's value (`count.value = 1`, `count.value++`). */
  protected isSignalWrite(site: FieldSite): boolean {
    const k = this.kind;
    if (!site.receiver || site.inner) return false;
    const at = site.at;
    const written = this.isAssignment(at) ? at.left
      : at.kind === k.PrefixUnaryExpression || at.kind === k.PostfixUnaryExpression ? (at as Ast.PrefixUnaryExpression).operand
      : undefined;
    const target = written && this.skipOuter(written);
    return !!target && target.kind === k.PropertyAccessExpression && same((target as Ast.PropertyAccessExpression).expression, site.receiver) &&
      this.isSignalMember((target as Ast.PropertyAccessExpression).name);
  }

  /** Whether `node` runs while `boundary` renders: in it, or in callbacks called right away there. */
  protected inRender(node: Ast.Node, boundary: Ast.Node): boolean {
    for (let parent = node.parent; parent && !same(parent, boundary); parent = parent.parent) {
      if (this.isFunctionBoundary(parent)) {
        const now = this.runsNow(parent);
        if (!now || now === 'never') return false;
      }
    }
    return true;
  }

  /**
   * Whether the function made in `boundary` that `site` is in only runs after rendering:
   * it is given to JSX (`onClick={() => ...}`: an element calls it on an event, a child
   * component when it renders, after `boundary` returned) or to an effect, directly, in
   * `useCallback`, or through a `const` used only there.
   */
  protected runsAfterRender(site: Ast.Node, boundary: Ast.Node): boolean {
    const k = this.kind;
    let top: Ast.Node | undefined;
    for (let node = site.parent; node && !same(node, boundary); node = node.parent) {
      if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) return false;
      if (this.isFunctionBoundary(node)) top = node;
    }
    if (!top || !this.isFnNode(top)) return false;
    const handedOut = (value: Ast.Node): Ast.Node | undefined => {
      let holder = value;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const parent = holder.parent;
      if (parent?.kind === k.JsxExpression && parent.parent?.kind === k.JsxAttribute) return parent;
      if (parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], holder)) {
        const hook = this.hookName((parent as Ast.CallExpression).expression) ?? '';
        if (EFFECT_HOOKS.has(hook)) return parent;
        if (hook === 'useCallback') return handedOut(parent);
      }
      return undefined;
    };
    if (handedOut(top)) return true;
    // `const onClick = () => ...` (or `useCallback(...)`), used only where it is handed out.
    let value: Ast.Node = top;
    if (top.kind !== k.FunctionDeclaration) {
      let holder: Ast.Node = top;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const call = holder.parent;
      if (call?.kind === k.CallExpression && same((call as Ast.CallExpression).arguments[0], holder) &&
          this.hookName((call as Ast.CallExpression).expression) === 'useCallback') value = call;
    }
    const name = top.kind === k.FunctionDeclaration ? (top as Ast.FunctionDeclaration).name : this.variableHolding(value);
    if (!name) return false;
    const symbol = this.symbolAt(name);
    if (!symbol) return false;
    const references = this.referencesTo(symbol).map((handle) => handle.resolve());
    return references.every((reference) => !!reference && (same(reference, name) || !!handedOut(reference)));
  }

  /** The `const` name a value is the whole initializer of (`const f = value`), if any. */
  private variableHolding(value: Ast.Node): Ast.Identifier | undefined {
    const k = this.kind;
    let holder = value;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const variable = holder.parent;
    if (variable?.kind !== k.VariableDeclaration || !same((variable as Ast.VariableDeclaration).initializer, holder)) return undefined;
    const name = (variable as Ast.VariableDeclaration).name;
    return name.kind === k.Identifier && this.isConstName(name) ? name as Ast.Identifier : undefined;
  }

  /**
   * The property names a reference depends on: each name on its way (`p.opts.size`
   * reads `opts` and `size`), and every name inside the value when it is an object.
   */
  protected namesRead(reference: Ast.Node): PropertyNames {
    const k = this.kind;
    const names = new Set<string>();
    let index = false;
    let any = false;
    let node = this.skipOuter(reference);
    let value = node;
    // `count.peek`: what it returns is the signal's `value`.
    if (node.kind === k.PropertyAccessExpression && node.parent?.kind === k.CallExpression && this.signalRead(node.parent)) {
      names.add('value');
      value = node.parent;
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    while (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      if (node.kind === k.PropertyAccessExpression) names.add((node as Ast.PropertyAccessExpression).name.text);
      else {
        const access = node as Ast.ElementAccessExpression;
        const key = this.literalKey(access.argumentExpression);
        const keys = key !== undefined ? [key] : this.computedNames(access.argumentExpression);
        if (keys) for (const name of keys) names.add(name);
        else if (this.mayBeList(access.expression)) index = true;
        else any = true;
      }
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    const type = this.typeAt(value);
    if (this.mayBeObject(type)) {
      const inside = this.facts.deepNames(type);
      for (const name of inside.names) names.add(name);
      index ||= !!inside.index;
      any ||= !!inside.any;
    }
    return { names, ...(index ? { index } : {}), ...(any ? { any } : {}) };
  }

  /**
   * The declarations a reference starts from, and those of the `const`s it is another
   * name for (`const { o } = p` starts from `p` too): the read reaches their objects, so
   * none of them is ever another object.
   */
  protected readRoots(reference: Ast.Node): ReadonlySet<string> {
    const k = this.kind;
    const out = new Set<string>();
    const visit = (node: Ast.Node, depth: number) => {
      const root = this.rootOf(node);
      if (root.kind !== k.Identifier || depth > 8) return;
      const declaration = this.declarationOf(root);
      if (!declaration || out.has(keyOf(declaration))) return;
      out.add(keyOf(declaration));
      this.rootDeclarations.set(keyOf(declaration), declaration);
      let variable: Ast.Node | undefined = declaration;
      while (variable && (variable.kind === k.BindingElement || variable.kind === k.ObjectBindingPattern || variable.kind === k.ArrayBindingPattern)) {
        variable = variable.parent;
      }
      const initializer = variable?.kind === k.VariableDeclaration ? (variable as Ast.VariableDeclaration).initializer : undefined;
      if (initializer) visit(initializer, depth + 1);
    };
    visit(reference, 0);
    return out;
  }

  /** A name both sides have (`*`: one the compiler cannot name), or undefined when a write cannot change the read. */
  protected overlap(write: PropertyNames, read: PropertyNames): string | undefined {
    const reads = read.names.size > 0 || !!read.index || !!read.any;
    if (write.any && reads) return '*';
    for (const name of write.names) {
      if (read.any || read.names.has(name) || (read.index && INDEX_NAME.test(name))) return name;
      // A list's length and its elements change each other: `length = 1` drops `[1]`, `[2] = x` makes `length` 3.
      if (name === 'length' && (read.index || [...read.names].some((other) => INDEX_NAME.test(other)))) return name;
      if (INDEX_NAME.test(name) && read.names.has('length')) return name;
    }
    if (write.index) {
      if (read.any || read.index) return '*';
      for (const name of read.names) if (INDEX_NAME.test(name)) return name;
    }
    return undefined;
  }

  protected named(...names: (string | undefined)[]): PropertyNames {
    return { names: new Set(names.filter((name) => name !== undefined)) };
  }

  /** The names an element write (`x[key] = ...`) may write. */
  private keyNames(key: Ast.Node, receiver: Ast.Node): PropertyNames {
    const { TypeFlags } = this.host.backend.sync;
    const list = this.mayBeList(receiver);
    const literal = this.literalKey(key);
    if (literal !== undefined) return this.named(literal, list && INDEX_NAME.test(literal) ? 'length' : undefined);
    const names = this.computedNames(key);
    if (names) return this.named(...names, list ? 'length' : undefined);
    return list && this.typeAt(this.skipOuter(key)).flags & TypeFlags.NumberLike ? LIST_NAMES : ANY_NAMES;
  }

  /** The names a value has of its own, which `Object.assign` copies onto its target. */
  private ownNames(source: Ast.Node): PropertyNames {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const node = this.skipOuter(source);
    if (node.kind === k.ObjectLiteralExpression) {
      let out = NO_NAMES;
      for (const property of (node as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) out = unionNames(out, this.ownNames((property as Ast.SpreadAssignment).expression));
        else {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          const computed = name === undefined && (property as Ast.PropertyAssignment).name?.kind === k.ComputedPropertyName
            ? this.computedNames(((property as Ast.PropertyAssignment).name as Ast.ComputedPropertyName).expression)
            : undefined;
          out = unionNames(out, name !== undefined ? this.named(name) : computed ? this.named(...computed) : ANY_NAMES);
        }
      }
      return out;
    }
    const type = this.checker.getNonNullableType(this.typeAt(node));
    if (this.facts.isList(type)) return LIST_NAMES;
    if (!(type.flags & TypeFlags.Object) || this.checker.getIndexInfosOfType(type).length) return type.flags & TypeFlags.Primitive ? NO_NAMES : ANY_NAMES;
    return this.named(...this.checker.getPropertiesOfType(type).map((property) => property.name));
  }

  /** The names a built-in that changes its first argument writes (`Object.assign`, `Reflect.set`, ...). */
  private mutatorNames(name: string, args: readonly Ast.Node[]): PropertyNames {
    const k = this.kind;
    if (args.some((arg) => arg.kind === k.SpreadElement)) return ANY_NAMES;
    if (name === 'assign') return args.slice(1).reduce((names, source) => unionNames(names, this.ownNames(source)), NO_NAMES);
    if (name === 'defineProperties') return args[1] ? this.ownNames(args[1]) : ANY_NAMES;
    if ((name === 'defineProperty' || name === 'set' || name === 'deleteProperty') && args[1]) {
      const literal = this.literalKey(args[1]);
      const names = literal !== undefined ? [literal] : this.computedNames(args[1]);
      return names ? this.named(...names) : ANY_NAMES;
    }
    // `setPrototypeOf` changes what every inherited name reads.
    return ANY_NAMES;
  }

  /**
   * The writes code in `container` makes, by property name (functions made in it
   * included, `skip` left out): assignments, updates, `delete`, destructuring
   * assignments, built-ins that change their argument, array mutators, and what calls
   * of project functions, getters and setters write (see `fieldWrites`). `pending` names
   * the summaries used before they were complete: the answer is not kept then.
   */
  protected fieldSitesIn(container: Ast.Node, skip?: Ast.Node): { sites: readonly FieldSite[]; pending: ReadonlySet<string> } {
    const key = skip ? `${keyOf(container)}-${keyOf(skip)}` : keyOf(container);
    const known = this.fieldSites.get(key);
    if (known) return known;
    const k = this.kind;
    const sites: FieldSite[] = [];
    const pending = new Set<string>();
    const calls: { call: Ast.CallExpression | Ast.NewExpression; site: Ast.Node | undefined; later: boolean }[] = [];
    const tagged: { call: Ast.TaggedTemplateExpression; site: Ast.Node | undefined; later: boolean }[] = [];
    const accessors: { access: Ast.PropertyAccessExpression; value: Ast.Node | undefined; site: Ast.Node | undefined; later: boolean }[] = [];
    const stored: { value: Ast.Node; at: Ast.Node }[] = [];
    const add = (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra: Partial<FieldSite> = {}) => {
      sites.push({ names, ...(receiver ? { receiver } : {}), at, site: site ?? at, ...(later ? { later } : {}), ...extra });
    };
    const target = (node: Ast.Node, at: Ast.Node, site: Ast.Node | undefined, later: boolean): void => {
      node = this.skipOuter(node);
      if (node.kind === k.PropertyAccessExpression) {
        const access = node as Ast.PropertyAccessExpression;
        add(this.named(access.name.text), access.expression, at, site, later);
      } else if (node.kind === k.ElementAccessExpression) {
        const access = node as Ast.ElementAccessExpression;
        add(this.keyNames(access.argumentExpression, access.expression), access.expression, at, site, later);
      } else if (node.kind === k.Identifier) {
        sites.push({ names: NO_NAMES, binding: node, at, site: site ?? at, ...(later ? { later } : {}) });
      } else if (node.kind === k.ObjectLiteralExpression) {
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.PropertyAssignment) target((property as Ast.PropertyAssignment).initializer, at, site, later);
          else if (property.kind === k.ShorthandPropertyAssignment) target((property as Ast.ShorthandPropertyAssignment).name, at, site, later);
          else if (property.kind === k.SpreadAssignment) target((property as Ast.SpreadAssignment).expression, at, site, later);
        }
      } else if (node.kind === k.ArrayLiteralExpression) {
        for (const element of (node as Ast.ArrayLiteralExpression).elements) {
          if (element.kind === k.SpreadElement) target((element as Ast.SpreadElement).expression, at, site, later);
          else if (element.kind !== k.OmittedExpression) target(element, at, site, later);
        }
      } else if (this.isAssignment(node) && node.operatorToken.kind === k.EqualsToken) {
        target(node.left, at, site, later); // `[x.n = 1] = list`: the default
      }
    };
    const visit = (node: Ast.Node, site: Ast.Node | undefined, later: boolean): void => {
      if (skip && same(node, skip)) return;
      if (!same(node, container)) {
        if (this.isFunctionBoundary(node)) {
          // A callback a call runs right away runs where the call is; any other function, whenever it is called.
          const now = this.runsNow(node);
          if (now === 'never') return;
          node.forEachChild((child) => visit(child, now ? site ?? now : undefined, later));
          return;
        }
        if (node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) {
          node.forEachChild((child) => visit(child, undefined, true));
          return;
        }
      }
      if (this.isAssignment(node)) {
        target(node.left, node, site, later);
        const left = this.skipOuter(node.left);
        if (left.kind === k.PropertyAccessExpression) accessors.push({ access: left as Ast.PropertyAccessExpression, value: node.right, site, later });
        // A function stored by name may be called by anything that reaches it.
        const right = this.skipOuter(node.right);
        if (left.kind !== k.Identifier && (right.kind === k.Identifier || right.kind === k.PropertyAccessExpression)) stored.push({ value: right, at: node });
      } else if (node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression) {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.PlusPlusToken || unary.operator === k.MinusMinusToken) target(unary.operand, node, site, later);
      } else if (node.kind === k.DeleteExpression) {
        target((node as Ast.DeleteExpression).expression, node, site, later);
      } else if (node.kind === k.ForOfStatement || node.kind === k.ForInStatement) {
        const initializer = (node as Ast.ForOfStatement).initializer;
        if (initializer.kind !== k.VariableDeclarationList) target(initializer, node, site, later);
      } else if (node.kind === k.CallExpression || node.kind === k.NewExpression) {
        calls.push({ call: node as Ast.CallExpression, site, later });
      } else if (node.kind === k.TaggedTemplateExpression) {
        tagged.push({ call: node as Ast.TaggedTemplateExpression, site, later });
      } else if (node.kind === k.PropertyAccessExpression) {
        // A getter runs when it is read.
        const parent = node.parent;
        const written = parent && this.isAssignment(parent) && same(parent.left, node) && parent.operatorToken.kind === k.EqualsToken;
        if (!written) accessors.push({ access: node as Ast.PropertyAccessExpression, value: undefined, site, later });
      }
      node.forEachChild((child) => visit(child, site, later));
    };
    visit(container, undefined, false);
    this.prefetchSymbols([
      ...calls.flatMap(({ call }) => (this.calleeName(call) ? [this.calleeName(call)!] : [])),
      ...accessors.map(({ access }) => access.name),
    ]);
    const { SymbolFlags } = this.host.backend.sync;
    for (const { access, value, site, later } of accessors) {
      const symbol = this.symbolAt(access.name);
      if (!symbol || !(symbol.flags & SymbolFlags.Accessor)) continue;
      const kind = value ? k.SetAccessor : k.GetAccessor;
      for (const handle of symbol.declarations) {
        if (handle.kind !== kind || isExternalPath(handle.path)) continue;
        const accessor = handle.resolve() as FnNode | undefined;
        if (!accessor?.body) continue;
        this.summaryWrites(accessor, access, access.expression, value ? [value] : [], site, later, false, pending, add);
      }
    }
    for (const { call, site, later } of calls) this.callWrites(call, site, later, pending, add, container);
    for (const { call, site, later } of tagged) this.tagWrites(call, site, later, pending, add, container);
    for (const { value, at } of stored) for (const fn of this.functionsOf(value)) this.handedWrites(fn, at, undefined, true, pending, add);
    sites.sort((a, b) => a.at.pos - b.at.pos);
    const out = { sites, pending };
    if (!pending.size) this.fieldSites.set(key, out);
    return out;
  }

  /**
   * Whether a function is a callback a call runs right away, and which call: one an
   * array method is given, one called where it is written, or one a project function
   * calls before it returns (see `FieldWrites.callsNow`). `never` for a method of an
   * object literal that a later property of the same name replaces.
   */
  protected runsNow(fn: Ast.Node): Ast.Node | 'never' | undefined {
    const k = this.kind;
    if (!this.isFunctionLiteral(fn) && fn.kind !== k.MethodDeclaration) return undefined;
    const path: string[] = [];
    let node: Ast.Node = fn;
    for (let depth = 0; depth < 8; depth++) {
      let parent = node.parent;
      while (parent && this.isWrapper(parent)) {
        node = parent;
        parent = node.parent;
      }
      if (!parent) return undefined;
      const method = same(node, fn) && fn.kind === k.MethodDeclaration && parent.kind === k.ObjectLiteralExpression;
      if (method || (parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).initializer, node))) {
        const property = method ? node : parent;
        const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (name === undefined) return undefined;
        const literal = property.parent as Ast.ObjectLiteralExpression;
        if (this.replacedAfter(literal, property, name)) return 'never';
        path.unshift(name);
        node = literal;
        continue;
      }
      if (parent.kind === k.SpreadAssignment) {
        const outer = parent.parent as Ast.ObjectLiteralExpression;
        if (path.length && this.replacedAfter(outer, parent, path[0]!)) return 'never';
        node = outer;
        continue;
      }
      if (parent.kind !== k.CallExpression && parent.kind !== k.NewExpression) return undefined;
      const call = parent as Ast.CallExpression;
      if (same(call.expression, node)) return path.length ? undefined : call;
      const args = call.arguments ?? [];
      const index = args.findIndex((arg) => same(arg, node));
      if (index < 0 || args.slice(0, index).some((arg) => arg.kind === k.SpreadElement)) return undefined;
      if (!path.length) {
        const member = this.calleeMember(call.expression);
        if (member && ARRAY_CALLBACKS.has(member.name ?? '') && this.isListValue(member.receiver)) return call;
      }
      const callees = this.calleeBodies(call);
      // Any of the functions the call may run that calls it before returning runs it now (an override that does, say).
      const now = callees.some((callee) =>
        this.host.fieldWritesFor(callee).callsNow.some((entry) => entry.index === index && entry.path.join('\0') === path.join('\0')));
      return now ? call : undefined;
    }
    return undefined;
  }

  /**
   * The call of code out of sight (a built-in, a hook, a library) a function written in
   * place is handed to, where the callee declares a function there and may call it before
   * it returns (`JSON.parse(text, (key, value) => ...)`, `new Promise((resolve) => ...)`,
   * `useMemo(() => ...)`, `ext.run(() => ...)`): its code runs there. Not one that keeps
   * it for later (`setTimeout`, `useEffect`, see `LATER_BUILTINS`).
   */
  protected runByHidden(fn: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (!this.isFunctionLiteral(fn)) return undefined;
    let node: Ast.Node = fn;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const call = node.parent;
    if (call?.kind !== k.CallExpression && call?.kind !== k.NewExpression) return undefined;
    const args = (call as Ast.CallExpression).arguments ?? [];
    const index = args.findIndex((arg) => same(arg, node));
    if (index < 0 || args.slice(0, index).some((arg) => arg.kind === k.SpreadElement)) return undefined;
    const target = this.calleeTarget((call as Ast.CallExpression).expression);
    const handles = target?.symbol?.declarations ?? [];
    if (!this.outOfSight(handles) || handles.some((handle) => handle.path === this.host.generatedPath)) return undefined;
    if (LATER_BUILTINS.has(target!.text) || LATER_HOOKS.has(target!.text)) return undefined;
    return this.takesFunctionAt(call as Ast.CallExpression, index) ? call : undefined;
  }

  /** Whether a property of an object literal is replaced by a later one of the same name. */
  private replacedAfter(literal: Ast.ObjectLiteralExpression, property: Ast.Node, name: string): boolean {
    const k = this.kind;
    let after = false;
    for (const other of literal.properties) {
      if (same(other, property)) after = true;
      else if (after && other.kind !== k.SpreadAssignment && this.nameOfProperty((other as Ast.PropertyAssignment).name) === name) return true;
    }
    return false;
  }

  /** The writes a call makes: a built-in's on its argument or the array, a project function's (see `fieldWrites`). */
  private callWrites(
    call: Ast.CallExpression | Ast.NewExpression,
    site: Ast.Node | undefined,
    later: boolean,
    pending: Set<string>,
    add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
    container?: Ast.Node,
  ): void {
    const k = this.kind;
    const args = call.arguments ?? [];
    const callee = this.skipOuter(call.expression);
    const target = this.calleeTarget(callee);
    if (target?.receiver) {
      const name = target.text;
      const owner = this.calleeTarget(target.receiver);
      const mutators = owner?.text === 'Object' ? OBJECT_MUTATORS : owner?.text === 'Reflect' ? REFLECT_MUTATORS : undefined;
      if (owner && mutators?.has(name) && args[0]) {
        const handle = owner.symbol && (owner.symbol.valueDeclaration ?? owner.symbol.declarations[0]);
        if (!handle || isExternalPath(handle.path)) {
          add(this.mutatorNames(name, args), args[0], call, site, later);
          return;
        }
      }
      const builtin = (() => {
        const handle = target.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
        return !handle || isExternalPath(handle.path);
      })();
      if (builtin && ARRAY_MUTATORS.has(name) && this.mayBeList(target.receiver)) {
        add(LIST_NAMES, target.receiver, call, site, later);
        return;
      }
      if (builtin && COLLECTION_MUTATORS.has(name) && this.isCollection(target.receiver)) {
        add(this.named('size'), target.receiver, call, site, later);
        return;
      }
    }
    // `g()` of `const g = f.bind(self, a)`, `f.bind(self, a)()`: `f` runs with `a` first.
    const bound = call.kind === k.CallExpression ? this.boundOf(call.expression) : undefined;
    if (bound) {
      const writers = this.writersOf(bound.fn, container);
      for (const fn of writers.fns) this.summaryWrites(fn, call, bound.self, [...bound.args, ...args], site, later, false, pending, add);
      if (writers.unknown) this.unfollowedWrites(call, [...bound.args, ...args], site, later, add);
      return;
    }
    // `f.call(self, ...args)`, `f.apply(self, args)`, `Reflect.apply(f, self, args)`: `f` runs.
    const invoked = this.invokedBy(call);
    if (invoked) {
      const writers = this.writersOf(invoked.fn, container);
      for (const fn of writers.fns) {
        this.summaryWrites(fn, call, invoked.self, invoked.args ?? [], site, later, false, pending, add, !invoked.args);
      }
      // `f.apply(self, list)`: each element of the list.
      if (writers.unknown) this.unfollowedWrites(call, invoked.args ?? args.slice(1), site, later, add, !invoked.args);
      return;
    }
    const self = call.kind === k.NewExpression ? undefined : target?.receiver;
    // Every function the callee may be (`box[flag ? 'a' : 'b'](p)`), as for what it reads; not the one the checker names.
    const values = call.kind === k.CallExpression ? this.valueCallees(call as Ast.CallExpression) : undefined;
    const callees = values ? (values.unknown ? [] : values.fns.map((fn) => this.implementationOf(fn) ?? fn)) : this.calleeBodies(call);
    for (const fn of callees) this.summaryWrites(fn, call, self, args, site, later, call.kind === k.NewExpression, pending, add);
    // A function the compiler cannot follow (a value typed any, an element of a list, what a parameter of another function
    // holds): it may write any property of what it is handed. (A library's sees it too: the development check's, see
    // `opaqueCall` for a guard. A parameter of the function summarized is followed at its callers, see `HandedRun`.)
    if (!callees.length && this.unfollowedCallee(call, !!values?.unknown, container)) this.unfollowedWrites(call, args, site, later, add);
    // A function the call is handed that a callee runs with objects it was given: what it
    // writes under its parameters lands on those (`apply(p, (v) => v.n++)` writes `p.n`).
    for (const fn of callees) this.runWrites(fn, call, args, site, later, pending, add, container);
    // `new C()` also runs the field initializers of `C` and of the classes it extends.
    if (call.kind === k.NewExpression) {
      for (const made of this.classesOf(callee)) this.summaryWrites(made as unknown as FnNode, call, undefined, [], site, later, true, pending, add);
    }
    // Functions handed to the call by name (those written here are visited where they
    // are) run when it calls them, with objects this module cannot name: right away for
    // an array method or a project function that calls them before it returns, else at
    // any time.
    const member = this.calleeMember(callee);
    const arrayMethod = !!member && ARRAY_CALLBACKS.has(member.name ?? '') && this.isListValue(member.receiver);
    args.forEach((arg, index) => {
      const held = this.skipOuter(arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg);
      const values: Ast.Node[] = held.kind === k.ObjectLiteralExpression
        ? (held as Ast.ObjectLiteralExpression).properties.flatMap((property): Ast.Node[] =>
          property.kind === k.PropertyAssignment ? [(property as Ast.PropertyAssignment).initializer]
            : property.kind === k.ShorthandPropertyAssignment ? [(property as Ast.ShorthandPropertyAssignment).name] : [])
        : [held];
      for (const value of values) {
        const node = this.skipOuter(value);
        if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) continue;
        const now = same(value, held) && arg.kind !== k.SpreadElement && (arrayMethod || (callees.some((fn) =>
          this.host.fieldWritesFor(fn).callsNow.some((entry) => entry.index === index && !entry.path.length))));
        // `items.forEach(bump)`: what it writes of its element parameter lands on the list's elements.
        const elements = arrayMethod && index === 0 && now ? this.placeOf(member!.receiver, ['*']) : undefined;
        const param = member?.name?.startsWith('reduce') ? 1 : 0;
        for (const fn of this.functionsOf(node)) {
          this.handedWrites(fn, call, site, later || !now, pending, add);
          if (!elements) continue;
          for (const write of this.host.fieldWritesFor(fn).writes) {
            const target = write.target;
            if (write.assumed || !target || !('param' in target) || target.param !== param || target.rest) continue;
            add(write.names, undefined, call, site, later || !!write.later, { inner: write.text, place: { root: elements.root, path: [...elements.path, ...target.path] } });
          }
        }
      }
    });
  }

  /** The writes of a function handed on as a value, which runs with objects this module cannot name. */
  private handedWrites(
    fn: FnNode,
    at: Ast.Node,
    site: Ast.Node | undefined,
    later: boolean,
    pending: Set<string>,
    add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
  ): void {
    const summary = this.host.fieldWritesFor(fn);
    for (const key of summary.pending ?? []) pending.add(key);
    for (const write of summary.writes) {
      const place = write.target && 'binding' in write.target ? { place: { root: write.target.binding, path: write.target.path } } : {};
      add(write.names, undefined, at, site, later || !!write.later, { inner: write.text, ...place });
    }
  }

  /**
   * What the functions handed to a call of `callee` write under their parameters, where
   * the callee runs them with objects it was given (see `HandedRun`): on the arguments of
   * the call those are, at the path below them. A parameter the callee runs a function
   * with an object its callers cannot name is not one of them: such a write is an
   * object's this module cannot name (see `handedWrites`), as before.
   */
  private runWrites(
    callee: FnNode,
    call: Ast.CallExpression | Ast.NewExpression | Ast.TaggedTemplateExpression,
    args: readonly Ast.Node[],
    site: Ast.Node | undefined,
    later: boolean,
    pending: Set<string>,
    add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
    container?: Ast.Node,
  ): void {
    const k = this.kind;
    const runs = this.host.fieldWritesFor(callee).runs;
    if (!runs?.length) return;
    const spread = args.findIndex((arg) => arg.kind === k.SpreadElement);
    for (const run of runs) {
      // Behind a spread, which argument is the function is not known.
      if (spread >= 0 && spread <= run.index) continue;
      const value = args[run.index];
      if (!value) continue;
      // `apply(p, bump.bind(null, q))`: what it is bound to comes first, from this module.
      const bound = run.path.length ? undefined : this.boundOf(value);
      const before = bound?.args ?? [];
      const unbound = before.findIndex((arg) => arg.kind === k.SpreadElement);
      // A function below the depth a ring's summary keeps: one the compiler does not follow.
      const writers = run.deep ? { fns: [], unknown: true } : run.path.length ? { fns: this.functionsAt(value, run.path), unknown: false } : this.writersOf(bound?.fn ?? value, container);
      if (writers.unknown) {
        // A function the compiler cannot follow, run with what the call was given: it may write any of it.
        const given = [...before, ...run.args.flatMap((passed) => {
          if (!passed || 'binding' in passed) return [];
          return this.argumentsFor(callee, args, { param: passed.param, path: passed.path }).flatMap(({ receiver }) => (receiver ? [receiver] : []));
        })];
        this.unfollowedWrites(call, given, site, later || !!run.later, add);
      }
      for (const fn of writers.fns) {
        const summary = this.host.fieldWritesFor(fn);
        for (const key of summary.pending ?? []) pending.add(key);
        for (const write of summary.writes) {
          const target = write.target;
          if (write.assumed || !target || !('param' in target)) continue;
          const last = target.rest ? Math.max(before.length + run.args.length - 1, target.param) : target.param;
          for (let index = target.param; index <= last; index++) {
            const when = later || !!run.later || !!write.later;
            if (unbound >= 0 && index >= unbound) {
              // Behind a spread of what it is bound to: any of those, or what the callee passes.
              for (const arg of before.slice(unbound)) {
                const spread = arg.kind === k.SpreadElement;
                add(write.names, spread ? (arg as Ast.SpreadElement).expression : arg, call, site, when, { inner: write.text, path: spread ? ['*', ...target.path] : target.path });
              }
              continue;
            }
            if (index < before.length) {
              add(write.names, before[index], call, site, when, { inner: write.text, path: target.path });
              continue;
            }
            const passed = run.args[index - before.length];
            if (!passed) continue;
            // Anything below the depth a ring's summary keeps: any name there.
            const path = passed.deep ? passed.path : [...passed.path, ...target.path];
            const names = passed.deep ? ANY_NAMES : write.names;
            if ('binding' in passed) {
              add(names, undefined, call, site, when, { inner: write.text, place: { root: passed.binding, path } });
              continue;
            }
            for (const { receiver, path: below } of this.argumentsFor(callee, args, { param: passed.param, path })) {
              add(names, receiver, call, site, when, { inner: write.text, path: below });
            }
          }
        }
      }
    }
  }

  /**
   * The writes a tagged template makes (`tag\`${p}\``): its tag's, as a call's (see `callWrites`) with the strings
   * (a new list) and then each substitution, of every function the tag may be; one the compiler cannot follow may
   * write any property of each substitution.
   */
  private tagWrites(
    call: Ast.TaggedTemplateExpression,
    site: Ast.Node | undefined,
    later: boolean,
    pending: Set<string>,
    add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
    container?: Ast.Node,
  ): void {
    const k = this.kind;
    const values = call.template.kind === k.TemplateExpression ? (call.template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : [];
    const args = [call.template, ...values];
    const self = this.calleeTarget(this.skipOuter(call.tag))?.receiver;
    const writers = this.writersOf(call.tag, container);
    for (const fn of writers.fns) this.summaryWrites(fn, call, self, args, site, later, false, pending, add);
    if (writers.unknown) this.unfollowedWrites(call, values, site, later, add);
    for (const fn of writers.fns) this.runWrites(fn, call, args, site, later, pending, add, container);
  }

  /**
   * `f.bind(self, ...args)` with the built-in `bind`, or a `const` that holds one: the
   * function, and the `this` and the first arguments it runs with.
   */
  protected boundOf(value: Ast.Node, depth = 0): { fn: Ast.Node; self: Ast.Node | undefined; args: readonly Ast.Node[] } | undefined {
    const k = this.kind;
    const node = this.skipOuter(value);
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (depth > 4 || declaration?.kind !== k.VariableDeclaration) return undefined;
      const variable = declaration as Ast.VariableDeclaration;
      return variable.initializer && this.isConstName(variable.name) ? this.boundOf(variable.initializer, depth + 1) : undefined;
    }
    if (node.kind !== k.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    const member = this.calleeMember(call.expression);
    if (member?.name !== 'bind') return undefined;
    const target = this.calleeTarget(call.expression);
    const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    if (handle && !isExternalPath(handle.path)) return undefined;
    const [self, ...args] = call.arguments;
    if (self?.kind === k.SpreadElement) return undefined;
    return { fn: member.receiver, self, args };
  }

  /**
   * What a function the compiler cannot follow may write, run at `call` with `given`: any
   * property of each object (of each element, for a list it is given as `elements`).
   */
  private unfollowedWrites(
    call: Ast.CallExpression | Ast.NewExpression | Ast.TaggedTemplateExpression,
    given: readonly Ast.Node[],
    site: Ast.Node | undefined,
    later: boolean,
    add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
    elements = false,
  ): void {
    const k = this.kind;
    const text = `a function the compiler cannot follow, called at ${this.host.position(call)}`;
    for (const arg of given) {
      const spread = arg.kind === k.SpreadElement || elements;
      const value = arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg;
      if (this.mayBeObject(this.typeAt(value))) add(ANY_NAMES, value, call, site, later, { inner: text, ...(spread ? { path: ['*'] } : {}) });
    }
  }

  /**
   * The functions a value may be (see `functionsCalled`), and whether it may be one the
   * compiler cannot follow: one it does not find, one a parameter of another function
   * than `container` holds (those of `container` are followed at its callers).
   */
  private writersOf(value: Ast.Node, container: Ast.Node | undefined): { fns: FnNode[]; unknown: boolean } {
    const found = this.functionsCalled(value);
    const fns: FnNode[] = [];
    for (const fn of [...found.fns, ...this.functionsOf(value)]) {
      const body = this.implementationOf(fn) ?? fn;
      if (!fns.some((other) => same(other, body))) fns.push(body);
    }
    const own = !!container && found.params.every((param) => same(param.fn, container));
    if (found.unknown || (found.params.length && !own)) return { fns, unknown: true };
    if (fns.length || found.params.length) return { fns, unknown: false };
    // Nothing found: a function of a library's (or the language's) is its own; any other, unknown.
    const node = this.skipOuter(value);
    if (!this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(node))).length) return { fns, unknown: false };
    if (container && this.isFnNode(container) && this.ownParamPath(node, container as FnNode)) return { fns, unknown: false };
    return { fns, unknown: !this.libraryFunction(node) };
  }

  /** Whether a value names a function a library or the language declares (in a `.d.ts`), not a value such a declaration holds. */
  private libraryFunction(node: Ast.Node): boolean {
    const k = this.kind;
    const handles = this.calleeTarget(this.skipOuter(node))?.symbol?.declarations ?? [];
    if (handles.some((handle) => handle.path === this.host.generatedPath)) return true;
    return handles.length > 0 && handles.every((handle) => isExternalPath(handle.path) && handle.kind !== k.PropertySignature && handle.kind !== k.PropertyDeclaration);
  }

  /**
   * Whether a call whose functions were not found runs code of the project the compiler
   * cannot follow: not a library's or the language's (declared in a `.d.ts`), the generated
   * module's, `super`, or a parameter of `container`: what its callers pass there is
   * followed at each call (see `HandedRun`), and in its own window it is the development
   * check's, as any function a caller hands in.
   */
  private unfollowedCallee(call: Ast.CallExpression | Ast.NewExpression, unknown: boolean, container: Ast.Node | undefined): boolean {
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    if (callee.kind === k.SuperKeyword || call.kind === k.NewExpression) return false;
    if (container && this.isFnNode(container) && this.ownParamPath(callee, container as FnNode)) return false;
    if (unknown) return true;
    return !this.libraryFunction(callee);
  }

  /** The project functions at `path` below a value (`{ cb: (v) => ... }` at `cb`), as `functionsOf` finds them. */
  private functionsAt(value: Ast.Node, path: readonly string[]): FnNode[] {
    let values: Ast.Node[] = [value];
    for (const step of path) values = values.flatMap((held) => this.propertyValues(held, step).values);
    return values.flatMap((held) => this.functionsOf(held));
  }

  /**
   * The function a built-in runs for a call, with `this` and the arguments it is given:
   * `f.call(self, ...args)`; for `f.apply(self, list)` and `Reflect.apply(f, self, list)`
   * the arguments are not known (undefined).
   */
  protected invokedBy(call: Ast.CallExpression | Ast.NewExpression): { fn: Ast.Node; self: Ast.Node | undefined; args: readonly Ast.Node[] | undefined } | undefined {
    const k = this.kind;
    if (call.kind !== k.CallExpression) return undefined;
    const member = this.calleeMember(call.expression);
    if (!member || (member.name !== 'call' && member.name !== 'apply')) return undefined;
    const target = this.calleeTarget(call.expression);
    const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    if (handle && !isExternalPath(handle.path)) return undefined;
    const args = call.arguments ?? [];
    if (member.receiver.kind === k.Identifier && (member.receiver as Ast.Identifier).text === 'Reflect') {
      return member.name === 'apply' && args[0] ? { fn: args[0], self: args[1], args: undefined } : undefined;
    }
    return member.name === 'call' ? { fn: member.receiver, self: args[0], args: args.slice(1) } : { fn: member.receiver, self: args[0], args: undefined };
  }

  /** The project classes `new` makes an instance of: the class, and those it extends. */
  /**
   * The class a `const` of the project holds: a class expression written there (`const Done =
   * class extends Base {}`), or the one class expression a function of the project returns
   * (`const Done = WithDone(Base)`, a mixin).
   */
  private heldClass(symbol: Sync.Symbol | undefined): Ast.ClassLikeDeclaration | undefined {
    const k = this.kind;
    const handle = symbol?.declarations.find((declaration) => declaration.kind === k.VariableDeclaration);
    const variable = handle && !isExternalPath(handle.path) ? handle.resolve() as Ast.VariableDeclaration | undefined : undefined;
    if (!variable?.initializer || !this.isConstName(variable.name)) return undefined;
    const value = this.skipOuter(variable.initializer);
    if (value.kind === k.ClassExpression) return value as Ast.ClassLikeDeclaration;
    if (value.kind !== k.CallExpression) return undefined;
    const [fn, ...others] = this.calleeBodies(value as Ast.CallExpression);
    const returned = fn && !others.length ? this.returnedExpressions(fn) : undefined;
    const classes = (returned ?? []).map((expression) => this.skipOuter(expression));
    return classes.length === 1 && classes[0]!.kind === k.ClassExpression ? classes[0] as Ast.ClassLikeDeclaration : undefined;
  }

  protected classesOf(callee: Ast.Node): Ast.ClassLikeDeclaration[] {
    const k = this.kind;
    const out: Ast.ClassLikeDeclaration[] = [];
    let node: Ast.Node | undefined = callee;
    for (let depth = 0; node && depth < 8; depth++) {
      const symbol: Sync.Symbol | undefined = this.calleeTarget(node)?.symbol;
      const handle: Sync.Symbol['declarations'][number] | undefined = symbol?.declarations.find((declaration) => declaration.kind === k.ClassDeclaration || declaration.kind === k.ClassExpression);
      const declaration: Ast.ClassLikeDeclaration | undefined = handle && !isExternalPath(handle.path) ? handle.resolve() as Ast.ClassLikeDeclaration | undefined
        : this.heldClass(symbol);
      if (!declaration || out.some((other) => same(other, declaration))) break;
      out.push(declaration);
      const heritage: Ast.HeritageClause | undefined = declaration.heritageClauses?.find((clause) => clause.token === k.ExtendsKeyword);
      node = (heritage?.types[0] as Ast.ExpressionWithTypeArguments | undefined)?.expression;
    }
    return out;
  }

  /**
   * What an instance of the first of `chain` (a class, then those it extends: `classesOf`)
   * holds under a member name: the method, a field's initializer, or what a getter returns, of the nearest class
   * that declares it. `unknown` for a getter with a setter, a parameter property, a field a constructor
   * or method assigns, or a class that extends one out of sight without declaring it;
   * undefined for no class of the project.
   */
  protected classMember(chain: readonly Ast.ClassLikeDeclaration[], name: string): Ast.Node | readonly Ast.Node[] | 'unknown' | undefined {
    const k = this.kind;
    if (!chain.length) return undefined;
    const isStatic = (member: Ast.Node) => !!(member as { modifiers?: readonly Ast.Node[] }).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword);
    for (const cls of chain) {
      // `this.render = ...` anywhere in the class: what it holds depends on when.
      let assigned = false;
      const visit = (node: Ast.Node): void => {
        if (assigned) return;
        if (this.isAssignment(node)) {
          const left = this.calleeMember(this.skipOuter(node.left));
          if (left?.receiver.kind === k.ThisKeyword && left.name === name) assigned = true;
        }
        node.forEachChild(visit);
      };
      cls.forEachChild(visit);
      if (assigned) return 'unknown';
      for (const member of cls.members) {
        if (member.kind === k.Constructor) {
          const property = (member as Ast.ConstructorDeclaration).parameters.find((parameter) =>
            (parameter as { modifiers?: readonly Ast.Node[] }).modifiers?.length && parameter.name.kind === k.Identifier && (parameter.name as Ast.Identifier).text === name);
          if (property) return 'unknown';
          continue;
        }
        if (isStatic(member) || this.nameOfProperty((member as Ast.MethodDeclaration).name) !== name) continue;
        if (member.kind === k.MethodDeclaration) {
          const fn = this.implementationOf(member as FnNode);
          return fn?.body ? fn : 'unknown';
        }
        if (member.kind === k.PropertyDeclaration) return (member as Ast.PropertyDeclaration).initializer ?? 'unknown';
        // `get render() { return renderDone; }`: what it returns, unless a setter of the name may keep anything.
        if (member.kind === k.GetAccessor && !cls.members.some((other) => other.kind === k.SetAccessor && !isStatic(other) &&
            this.nameOfProperty((other as Ast.SetAccessorDeclaration).name) === name)) {
          return this.returnedExpressions(member as Ast.GetAccessorDeclaration) ?? 'unknown';
        }
        return 'unknown';
      }
    }
    // Not declared by the classes of the project it extends: one out of sight may.
    const last = chain.at(-1)!;
    return last.heritageClauses?.some((clause) => clause.token === k.ExtendsKeyword) ? 'unknown' : undefined;
  }

  /** Whether a value may be a `Map` or `Set`, whose `size` its methods change. */
  private isCollection(node: Ast.Node): boolean {
    const symbol = this.checker.getNonNullableType(this.typeAt(node)).getSymbol();
    return !!symbol && ['Map', 'Set', 'WeakMap', 'WeakSet'].includes(symbol.name);
  }

  /**
   * The writes of a project function run at `at` (a call, or a getter or setter of
   * `access`), on the objects it is handed: what it writes under a parameter lands on
   * the argument, under `this` on `self` (nothing for a new object), anything else on
   * an object this module cannot name.
   */
  private summaryWrites(
    fn: FnNode,
    at: Ast.Node,
    self: Ast.Node | undefined,
    args: readonly Ast.Node[],
    site: Ast.Node | undefined,
    later: boolean,
    made: boolean,
    pending: Set<string>,
    add: (names: PropertyNames, receiver: Ast.Node | undefined, at: Ast.Node, site: Ast.Node | undefined, later: boolean, extra?: Partial<FieldSite>) => void,
    unknownArgs = false,
  ): void {
    const k = this.kind;
    const summary = this.host.fieldWritesFor(fn);
    for (const key of summary.pending ?? []) pending.add(key);
    if (!summary.writes.length) return;
    // An async function's writes after its first `await` happen when it resumes, unless the caller waits for it here.
    let awaited: Ast.Node = at;
    while (awaited.parent && this.isWrapper(awaited.parent)) awaited = awaited.parent;
    const waits = awaited.parent?.kind === k.AwaitExpression;
    const resumes = !(fn as Ast.FunctionExpression).asteriskToken && !!fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword);
    for (const write of summary.writes) {
      const afterwards = !!write.later && !waits;
      const extra: Partial<FieldSite> = { inner: write.text, ...(afterwards && resumes ? { resumes: at } : {}), ...(write.assumed ? { assumed: true as const } : {}) };
      const when = later || afterwards;
      const target = write.target;
      if (!target) add(write.names, undefined, at, site, when, extra);
      else if ('binding' in target) add(write.names, undefined, at, site, when, { ...extra, place: { root: target.binding, path: target.path } });
      else if ('self' in target) {
        if (made) continue; // `new C()`: `this` is the new object
        if (self) add(write.names, self, at, site, when, { ...extra, path: target.self });
      } else if (unknownArgs) {
        add(write.names, undefined, at, site, when, extra);
      } else {
        for (const { receiver, path } of this.argumentsFor(fn, args, target)) add(write.names, receiver, at, site, when, { ...extra, path });
      }
    }
  }

  /** The arguments a parameter write lands on, with the path below each (`*`: an element of a spread list). */
  private argumentsFor(
    fn: FnNode,
    passed: readonly Ast.Node[],
    target: { readonly param: number; readonly path: readonly string[]; readonly rest?: true },
  ): { receiver: Ast.Node | undefined; path: readonly string[] }[] {
    const k = this.kind;
    const args = passed.flatMap((arg) => {
      if (arg.kind !== k.SpreadElement) return [arg];
      const list = this.skipOuter((arg as Ast.SpreadElement).expression);
      const elements = list.kind === k.ArrayLiteralExpression ? (list as Ast.ArrayLiteralExpression).elements : undefined;
      return elements && !elements.some((element) => element.kind === k.SpreadElement || element.kind === k.OmittedExpression) ? [...elements] : [arg];
    });
    const spread = args.findIndex((arg) => arg.kind === k.SpreadElement);
    const out: { receiver: Ast.Node | undefined; path: readonly string[] }[] = [];
    const last = target.rest ? Math.max(args.length - 1, target.param) : target.param;
    for (let index = target.param; index <= last; index++) {
      // From a spread on, positions are not counted: any argument from there may be it.
      if (spread >= 0 && index >= spread) {
        for (const arg of args.slice(spread)) {
          out.push(arg.kind === k.SpreadElement ? { receiver: (arg as Ast.SpreadElement).expression, path: ['*', ...target.path] } : { receiver: arg, path: target.path });
        }
        break;
      }
      const arg = args[index];
      if (arg) out.push({ receiver: arg, path: target.path });
      else if (!target.rest) {
        // Not passed: the parameter's default, made for this call when it is a literal.
        const initializer = fn.parameters[index]?.initializer;
        const made = initializer && [k.ObjectLiteralExpression, k.ArrayLiteralExpression, k.NewExpression].includes(this.skipOuter(initializer).kind);
        if (initializer && !made) out.push({ receiver: undefined, path: target.path });
      }
    }
    return out;
  }

  /**
   * What a function of this module writes, as its callers see it (see `FieldWrites`):
   * each write of its own and of what it calls, on an object it did not make itself,
   * by the parameter or `this` it is under where it can tell.
   */
  fieldWrites(fn: FnNode): FieldWrites {
    const k = this.kind;
    const key = keyOf(fn);
    const known = this.fieldSummaries.get(key);
    if (known) return known;
    if ((fn as Ast.Node).kind === k.ClassDeclaration || (fn as Ast.Node).kind === k.ClassExpression) {
      return this.initializerWrites(fn as unknown as Ast.ClassLikeDeclaration);
    }
    const out = this.writeCycles.summarize(key, {
      scan: () => this.scanFieldWrites(fn),
      callsNow: () => this.callsNowIn(fn),
      unknownWrites: (kind) => this.unknownWrites(fn, kind),
    });
    if (!out.pending) this.fieldSummaries.set(key, out);
    return out;
  }

  /** Writes under every parameter and `this`, for a recursive call whose summary is unfinished. */
  private unknownWrites(fn: FnNode, kind: 'assumed' | 'closed'): FieldWrite[] {
    const assumed = kind === 'assumed';
    const text = `\`${this.functionName(fn) ?? 'a function'}(...)\` at ${this.host.position(fn)}`;
    const common = {
      names: ANY_NAMES,
      text,
      ...(assumed ? { assumed: true as const } : {}),
      ...(assumed && this.mayRunLater(fn) ? { later: true as const } : {}),
    };
    const writes: FieldWrite[] = fn.parameters.map((parameter, param) => ({
      ...common,
      target: { param, path: [], ...(parameter.dotDotDotToken ? { rest: true as const } : {}) },
    }));
    writes.push({ ...common, target: { self: [] } });
    return writes;
  }

  /** One pass over the body, using the current summaries of the functions it calls. */
  private scanFieldWrites(fn: FnNode) {
    const { sites, pending: used } = this.fieldSitesIn(fn);
    const pending = new Set(used);
    const merged = new Map<string, FieldWrite>();
    for (const site of sites) {
      // Assigning a binding changes no object (see `checkHoist` for the binding itself).
      if (site.binding) continue;
      const later = !!site.later || !same(this.functionOf(site.site), fn) || this.afterSuspension(fn, site.site) ||
        !!(fn as Ast.FunctionDeclaration).asteriskToken;
      const target = this.writeTarget(fn, site, later);
      if (target === 'new') continue;
      const text = site.inner ?? `\`${this.codeLine(site.at)}\` at ${this.host.position(site.at)}`;
      mergeWrite(merged, { names: site.names, ...(target ? { target } : {}), ...(later ? { later: true as const } : {}), text, ...(site.assumed ? { assumed: true as const } : {}) });
    }
    const runs = this.runsIn(fn, pending);
    return { writes: [...merged.values()], runs, pending };
  }

  /**
   * What the field initializers of a class write when `new` makes an instance: writes
   * under `this` are of the new object; any other lands on an object callers cannot name.
   */
  private initializerWrites(declaration: Ast.ClassLikeDeclaration): FieldWrites {
    const k = this.kind;
    const key = keyOf(declaration);
    const outer = this.functionOf(declaration);
    const pending = new Set<string>();
    const merged = new Map<string, FieldWrite>();
    for (const member of declaration.members) {
      const initializer = member.kind === k.PropertyDeclaration ? (member as Ast.PropertyDeclaration).initializer : undefined;
      if (!initializer || (member as Ast.PropertyDeclaration).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword)) continue;
      const found = this.fieldSitesIn(member);
      for (const used of found.pending) pending.add(used);
      for (const site of found.sites) {
        if (site.binding) continue;
        const home = this.functionOf(site.site);
        const later = !!site.later || !(home ? same(home, outer) : !outer);
        if (site.receiver) {
          const { root } = this.chainOf(site.receiver);
          const owner = root.kind === k.ThisKeyword ? this.functionOf(root) : undefined;
          const self = root.kind === k.ThisKeyword && (owner ? same(owner, outer) || owner.parent?.kind === k.PropertyDeclaration : !outer);
          if (self || this.differs(site.receiver, site.path ?? [], { roots: NO_ROOTS, at: site.site })) continue;
        }
        const id = String(later);
        const before = merged.get(id);
        if (before) merged.set(id, { ...before, names: unionNames(before.names, site.names) });
        else merged.set(id, { names: site.names, ...(later ? { later: true as const } : {}), text: site.inner ?? `\`${this.codeLine(site.at)}\` at ${this.host.position(site.at)}` });
      }
    }
    const out: FieldWrites = { writes: [...merged.values()], callsNow: [], ...(pending.size ? { pending } : {}) };
    if (!pending.size) this.fieldSummaries.set(key, out);
    return out;
  }

  /** Whether code of a function may run after it returns: it suspends, is a generator, or makes functions or classes. */
  private mayRunLater(fn: FnNode): boolean {
    const k = this.kind;
    if ((fn as Ast.FunctionDeclaration).asteriskToken || fn.modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword)) return true;
    let found = false;
    const visit = (node: Ast.Node) => {
      if (found) return;
      if (this.isFunctionBoundary(node) || node.kind === k.ClassDeclaration || node.kind === k.ClassExpression) found = true;
      else node.forEachChild(visit);
    };
    fn.body?.forEachChild(visit);
    return found;
  }

  /**
   * The object a write in `fn` lands on, as its callers can name it: under a parameter,
   * under `this`, `new` for one `fn` makes itself (see `differs`), or undefined.
   */
  private writeTarget(fn: FnNode, site: FieldSite, later: boolean): FieldWrite['target'] | 'new' {
    const k = this.kind;
    if (!site.receiver) return site.place && { binding: site.place.root, path: site.place.path };
    const path = site.path ?? [];
    const context: DiffersContext = later ? { roots: NO_ROOTS, at: site.site } : { roots: NO_ROOTS, at: site.site, boundary: fn, start: fn.pos };
    if (this.differs(site.receiver, path, context)) return 'new';
    const { root, steps } = this.chainOf(site.receiver);
    const full = [...steps, ...path];
    if (root.kind === k.ThisKeyword) {
      let owner = this.functionOf(root);
      while (owner && owner.kind === k.ArrowFunction && owner.parent?.kind !== k.PropertyDeclaration) owner = this.functionOf(owner);
      // An arrow's `this` is its maker's, unless it is a class field (then the instance).
      const receives = fn.kind !== k.ArrowFunction || fn.parent?.kind === k.PropertyDeclaration;
      return owner && same(owner, fn) && receives ? { self: full } : undefined;
    }
    if (root.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(root);
    if (declaration?.kind === k.Parameter && (declaration as Ast.ParameterDeclaration).dotDotDotToken && same(declaration.parent, fn)) {
      // A rest parameter: element `n` is argument `index + n`; the list itself is new.
      const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
      const head = full[0];
      if (head === undefined || (head !== '*' && !INDEX_NAME.test(head))) return 'new';
      return head === '*' ? { param: index, path: full.slice(1), rest: true } : { param: index + Number(head), path: full.slice(1) };
    }
    const param = this.paramPathOf(root);
    // A parameter path names an element `[*]`; a place, `*` (see `Place`).
    if (param && same(param.fn, fn)) return { param: param.index, path: [...param.path.map((step) => (step === ELEMENT ? '*' : step)), ...full] };
    // Under a parameter through another name, or a module-level object its callers name the same way.
    const place = this.placeOf(site.receiver, path);
    const held = place && this.rootDeclarations.get(place.root);
    if (!place || !held) return undefined;
    if (held.kind === k.Parameter) {
      const index = fn.parameters.findIndex((parameter) => same(parameter, held));
      if (index < 0) return undefined;
      if (!(held as Ast.ParameterDeclaration).dotDotDotToken) return { param: index, path: place.path };
      // A rest parameter: element `n` is argument `index + n`.
      const [head, ...rest] = place.path;
      if (head === '*') return { param: index, path: rest, rest: true };
      return head !== undefined && INDEX_NAME.test(head) ? { param: index + Number(head), path: rest } : undefined;
    }
    return this.scopeNode(held).kind === k.SourceFile ? { binding: place.root, path: place.path } : undefined;
  }

  /** The node a chain of member reads starts from, and the names read from it (`*` for a key that is not a literal). */
  protected chainOf(expression: Ast.Node): { root: Ast.Node; steps: string[] } {
    const k = this.kind;
    const steps: string[] = [];
    let node = this.skipOuter(expression);
    while (node.kind === k.PropertyAccessExpression || node.kind === k.ElementAccessExpression) {
      steps.unshift(node.kind === k.PropertyAccessExpression
        ? (node as Ast.PropertyAccessExpression).name.text
        : this.literalKey((node as Ast.ElementAccessExpression).argumentExpression) ?? '*');
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    return { root: node, steps };
  }

  /**
   * The parameters (and paths into them) a function may call before it returns: directly,
   * or by handing them to an array method or a project function that does (any of those
   * the call may run: `this.each(f)` where an override calls `f`).
   */
  private callsNowIn(fn: FnNode): { index: number; path: readonly string[] }[] {
    const k = this.kind;
    if (!fn.body || (fn as Ast.FunctionDeclaration).asteriskToken) return [];
    const out: { index: number; path: readonly string[] }[] = [];
    const slot = (expression: Ast.Node) => {
      const node = this.skipOuter(expression);
      if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return undefined;
      return this.ownParamPath(node, fn);
    };
    const visit = (node: Ast.Node) => {
      if (this.isFunctionBoundary(node)) return;
      if (node.kind === k.CallExpression && !this.afterSuspension(fn, node)) {
        const call = node as Ast.CallExpression;
        const own = slot(call.expression);
        if (own) out.push(own);
        call.arguments.forEach((arg, index) => {
          const passed = slot(arg);
          if (!passed) return;
          const member = this.calleeMember(call.expression);
          const now = (member && ARRAY_CALLBACKS.has(member.name ?? '') && this.isListValue(member.receiver)) || (() => {
            const callees = this.calleeBodies(call);
            return callees.some((callee) => this.host.fieldWritesFor(callee).callsNow.some((entry) => entry.index === index && !entry.path.length));
          })();
          if (now) out.push(passed);
        });
      }
      node.forEachChild(visit);
    };
    fn.body.forEachChild(visit);
    return out;
  }

  /**
   * The calls `fn` makes of functions it is handed (see `HandedRun`): a parameter it calls
   * (`done(box)`, `options.cb(box)`, `done.call(self, box)`), or one it hands to an array
   * method of a list (with an element) or to a project function that calls it (with what
   * that one calls it with, as `fn` passed it). Anywhere in `fn`: in a function it makes
   * or after it first suspends, later.
   */
  private runsIn(fn: FnNode, pending: Set<string>): HandedRun[] {
    const k = this.kind;
    if (!fn.body) return [];
    const out = new Map<string, HandedRun>();
    const push = (run: HandedRun) => {
      const id = JSON.stringify(run);
      if (!out.has(id)) out.set(id, run);
    };
    const own = (expression: Ast.Node) => {
      const node = this.skipOuter(expression);
      if (node.kind !== k.Identifier && node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return undefined;
      return this.ownParamPath(node, fn);
    };
    // What a value passed is, as callers of `fn` can name it.
    const handed = (arg: Ast.Node | undefined, path: readonly string[] = []): HandedArg | undefined => {
      if (!arg || arg.kind === k.SpreadElement) return undefined;
      const place = this.placeOf(arg, path);
      const held = place && this.rootDeclarations.get(place.root);
      if (!place || !held) return undefined;
      if (held.kind === k.Parameter) {
        const index = fn.parameters.findIndex((parameter) => same(parameter, held));
        return index >= 0 && !(held as Ast.ParameterDeclaration).dotDotDotToken ? { param: index, path: place.path } : undefined;
      }
      return this.scopeNode(held).kind === k.SourceFile ? { binding: place.root, path: place.path } : undefined;
    };
    // From a spread on, which argument is which is not counted.
    const passedAll = (args: readonly Ast.Node[]) => {
      const spread = args.findIndex((arg) => arg.kind === k.SpreadElement);
      return args.map((arg, index) => (spread >= 0 && index >= spread ? undefined : handed(arg)));
    };
    const laterAt = (node: Ast.Node) => !same(this.functionOf(node), fn) || this.afterSuspension(fn, node);
    const visit = (node: Ast.Node) => {
      if (node.kind === k.TaggedTemplateExpression) {
        // `done\`${box}\``: the strings, then each substitution.
        const tagged = node as Ast.TaggedTemplateExpression;
        const called = own(tagged.tag);
        const values = tagged.template.kind === k.TemplateExpression ? (tagged.template as Ast.TemplateExpression).templateSpans.map((span) => span.expression) : [];
        if (called) push({ ...called, args: [undefined, ...passedAll(values)], ...(laterAt(tagged) ? { later: true as const } : {}) });
      }
      if (node.kind === k.CallExpression || node.kind === k.NewExpression) {
        const call = node as Ast.CallExpression;
        const later = laterAt(call) ? { later: true as const } : {};
        const args = call.arguments ?? [];
        const invoked = this.invokedBy(call);
        const called = invoked ? own(invoked.fn) : node.kind === k.CallExpression ? own(call.expression) : undefined;
        if (called) push({ ...called, args: invoked ? (invoked.args ? passedAll(invoked.args) : []) : passedAll(args), ...later });
        const spread = args.findIndex((arg) => arg.kind === k.SpreadElement);
        args.forEach((arg, index) => {
          const passed = spread >= 0 && index >= spread ? undefined : own(arg);
          if (!passed) return;
          const member = this.calleeMember(call.expression);
          if (index === 0 && member && ARRAY_CALLBACKS.has(member.name ?? '') && this.isListValue(member.receiver)) {
            const element = handed(member.receiver, ['*']);
            const list = handed(member.receiver);
            const name = member.name!;
            const given = name.startsWith('reduce') ? [undefined, element, undefined, list]
              : name === 'sort' || name === 'toSorted' ? [element, element]
              : [element, undefined, list];
            push({ ...passed, args: given, ...later });
            return;
          }
          for (const callee of this.calleeBodies(call)) {
            const summary = this.host.fieldWritesFor(callee);
            for (const key of summary.pending ?? []) pending.add(key);
            for (const run of summary.runs ?? []) {
              if (run.index !== index) continue;
              const through = run.args.map((inner) => {
                if (!inner || 'binding' in inner) return inner;
                if (spread >= 0 && spread <= inner.param) return undefined;
                const outer = handed(args[inner.param], inner.path);
                return outer && inner.deep ? { ...outer, deep: true as const } : outer;
              });
              push({
                index: passed.index, path: [...passed.path, ...run.path], args: through,
                ...(run.later ? { later: true as const } : later), ...(run.deep ? { deep: true as const } : {}),
              });
            }
          }
        });
      }
      node.forEachChild(visit);
    };
    fn.body.forEachChild(visit);
    return [...out.values()];
  }

  /**
   * Whether the object at `path` below `node` (where the write is) is provably another
   * than any a read reaches: one made after the read value was taken (a literal, `new`,
   * a copy a built-in makes: the container only, and what is inside it only when it
   * was made new too), or one made earlier that no other code can reach (see
   * `contained`). A declaration the read starts from never is.
   */
  protected differs(node: Ast.Node, path: readonly string[], context: DiffersContext, depth = 0): boolean {
    const k = this.kind;
    if (depth > 12) return false;
    const value = this.skipOuter(node);
    switch (value.kind) {
      case k.ObjectLiteralExpression:
      case k.ArrayLiteralExpression:
        return !path.length || this.memberDiffers(value, path, context, depth);
      case k.ArrowFunction:
      case k.FunctionExpression:
      case k.ClassExpression:
      case k.RegularExpressionLiteral:
        return !path.length;
      case k.NewExpression:
        return !path.length && !this.constructorReturns(value as Ast.NewExpression);
      case k.ConditionalExpression: {
        const conditional = value as Ast.ConditionalExpression;
        return this.differs(conditional.whenTrue, path, context, depth + 1) && this.differs(conditional.whenFalse, path, context, depth + 1);
      }
      case k.CallExpression:
        return this.copyDiffers(value as Ast.CallExpression, path, context, depth);
      case k.PropertyAccessExpression: {
        const access = value as Ast.PropertyAccessExpression;
        return this.differs(access.expression, [access.name.text, ...path], context, depth + 1);
      }
      case k.ElementAccessExpression: {
        const access = value as Ast.ElementAccessExpression;
        return this.differs(access.expression, [this.literalKey(access.argumentExpression) ?? '*', ...path], context, depth + 1);
      }
      case k.Identifier:
        return this.bindingDiffers(value as Ast.Identifier, path, context, depth);
    }
    return false;
  }

  /** What is at `path` in a literal, made when the literal is. */
  private memberDiffers(literal: Ast.Node, path: readonly string[], context: DiffersContext, depth: number): boolean {
    const k = this.kind;
    const [head, ...rest] = path;
    if (literal.kind === k.ArrayLiteralExpression) {
      const elements = (literal as Ast.ArrayLiteralExpression).elements;
      const fresh = (element: Ast.Node | undefined) =>
        !!element && element.kind !== k.SpreadElement && element.kind !== k.OmittedExpression && this.differs(element, rest, context, depth + 1);
      if (head === '*') return elements.every(fresh);
      if (!INDEX_NAME.test(head!)) return false;
      const index = Number(head);
      return !elements.slice(0, index).some((element) => element.kind === k.SpreadElement) && fresh(elements[index]);
    }
    if (head === '*') return false;
    let value: Ast.Node | undefined;
    let method = false;
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      // A spread or a computed key after the property may replace it.
      const name = property.kind === k.SpreadAssignment ? undefined : this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) {
        value = undefined;
        continue;
      }
      if (name !== head) continue;
      method = property.kind === k.MethodDeclaration;
      value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
        : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
        : method ? property
        : undefined;
    }
    if (!value) return false;
    return method ? !rest.length : this.differs(value, rest, context, depth + 1);
  }

  /** Whether a project constructor `new` runs may return another object than the new one. */
  private constructorReturns(call: Ast.NewExpression): boolean {
    const k = this.kind;
    return this.calleeBodies(call).some((fn) => {
      let returns = false;
      const visit = (node: Ast.Node) => {
        if (returns || this.isFunctionBoundary(node)) return;
        if (node.kind === k.ReturnStatement && (node as Ast.ReturnStatement).expression) returns = true;
        else node.forEachChild(visit);
      };
      fn.body?.forEachChild(visit);
      return returns;
    });
  }

  /** What a call of a built-in that copies makes new (see `copyOf`). */
  private copyDiffers(call: Ast.CallExpression, path: readonly string[], context: DiffersContext, depth: number): boolean {
    const copy = copyOf(call, this.builtins);
    if (!copy) return false;
    if (copy.kind === 'deep') return true;
    if (copy.kind === 'assign') return !path.length && this.differs(call.arguments[0]!, [], context, depth + 1);
    if (!path.length) return true;
    if (copy.kind === 'entries') return path.length === 1;
    if (copy.kind === 'with') {
      return path[0] === copy.index && !!copy.value && this.differs(copy.value, path.slice(1), context, depth + 1);
    }
    if (copy.kind === 'map' && (path[0] === '*' || INDEX_NAME.test(path[0]!))) {
      const returned = copy.callback && this.returnedExpressions(copy.callback);
      return !!returned?.length && returned.every((expression) => this.differs(expression, path.slice(1), context, depth + 1));
    }
    return false;
  }

  /**
   * Whether a binding holds another object at `path` when the write runs: what it was
   * declared or last assigned with, made after the read value was taken or reached by
   * no other code, and for a path into it, reached by no other code and not replaced.
   */
  private bindingDiffers(identifier: Ast.Identifier, path: readonly string[], context: DiffersContext, depth: number): boolean {
    const k = this.kind;
    const declaration = this.declarationOf(identifier);
    if (!declaration || declaration.getSourceFile().fileName !== this.file || context.roots.has(keyOf(declaration))) return false;
    if (declaration.kind === k.BindingElement) {
      // `const { ...rest } = x`, `const [...rest] = x`: a new object or list of what x holds.
      const element = declaration as Ast.BindingElement;
      if (!element.dotDotDotToken || path.length || !element.name || !this.isConstName(element.name)) return false;
      return this.madeAfterStart(element, context) || this.contained(element, false);
    }
    if (declaration.kind !== k.VariableDeclaration) return false;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier) return false;
    const value = this.isConstName(variable.name)
      ? variable.initializer
      : this.assignedBefore(variable, context.at) ?? (this.writesOf(variable.name).length ? undefined : variable.initializer);
    if (!value) return false;
    const held = this.skipOuter(value);
    // Another name: whatever that one holds.
    if (held.kind === k.Identifier || held.kind === k.PropertyAccessExpression || held.kind === k.ElementAccessExpression) {
      return this.differs(held, path, context, depth + 1);
    }
    if (!this.differs(held, path, context, depth + 1)) return false;
    if (path.length) return this.contained(variable, true) && !this.memberWritten(variable, path);
    return this.madeAfterStart(held, context) || this.contained(variable, false);
  }

  /**
   * Whether an object made at `node` was made after the read value was taken: after
   * the start, in the function that starts the query; or in the run of a function that
   * also writes it and cannot pause in between.
   */
  private madeAfterStart(node: Ast.Node, context: DiffersContext): boolean {
    const k = this.kind;
    const home = this.functionOf(node);
    if (context.start !== undefined && (home ? same(home, context.boundary) : !context.boundary)) return node.pos >= context.start;
    if (!home || !same(home, this.functionOf(context.at))) return false;
    const pauses = !!(home as Ast.FunctionDeclaration).asteriskToken || !!(home as FnNode).modifiers?.some((modifier) => modifier.kind === k.AsyncKeyword);
    return !pauses && !(context.boundary && within(context.boundary, home));
  }

  /**
   * Whether the object a binding holds (`deep`: and everything in it) is reached only
   * through the binding: the binding is not exported, and each use of it reads or
   * writes a property, tests it, copies it or changes it with a built-in, without
   * handing it (or, for `deep`, anything in it) to other code.
   */
  private contained(declaration: Ast.VariableDeclaration | Ast.BindingElement, deep: boolean): boolean {
    const k = this.kind;
    const key = `${keyOf(declaration)}:${deep}`;
    const known = this.containedBindings.get(key);
    if (known !== undefined) return known;
    let result = false;
    const name = declaration.name;
    if (name && name.kind === k.Identifier && declaration.getSourceFile().fileName === this.file) {
      let statement: Ast.Node | undefined = declaration;
      while (statement && statement.kind !== k.VariableStatement && !this.isFunctionBoundary(statement)) statement = statement.parent;
      const exported = statement?.kind === k.VariableStatement &&
        !!(statement as Ast.VariableStatement).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword);
      const symbol = exported ? undefined : this.symbolAt(name);
      result = !!symbol && this.referencesTo(symbol).every((handle) => {
        const reference = handle.resolve();
        return !reference || same(reference, name) || this.keepsInside(reference, deep);
      });
    }
    this.containedBindings.set(key, result);
    return result;
  }

  /** Whether a use of a binding keeps its object (`deep`: and what it holds) from other code (see `contained`). */
  private keepsInside(reference: Ast.Node, deep: boolean): boolean {
    const k = this.kind;
    let node = reference;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (!parent) return false;
    // Assigned another value: the binding changes, not the object.
    if (this.isAssignment(parent) && same(parent.left, node)) return true;
    if ((parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) && same((parent as Ast.PropertyAccessExpression).expression, node)) {
      if (!deep) {
        const call = this.callOf(parent);
        return !call || this.builtinKeeps(call, parent, false);
      }
      let end: Ast.Node = parent;
      for (;;) {
        let up = end.parent;
        while (up && this.isWrapper(up)) {
          end = up;
          up = end.parent;
        }
        if (up && (up.kind === k.PropertyAccessExpression || up.kind === k.ElementAccessExpression) && same((up as Ast.PropertyAccessExpression).expression, end)) {
          end = up;
          continue;
        }
        break;
      }
      const outer = end.parent;
      if (outer && this.isAssignment(outer) && same(outer.left, end)) return true;
      if (outer && (outer.kind === k.DeleteExpression ||
          ((outer.kind === k.PrefixUnaryExpression || outer.kind === k.PostfixUnaryExpression) &&
            ((outer as Ast.PrefixUnaryExpression).operator === k.PlusPlusToken || (outer as Ast.PrefixUnaryExpression).operator === k.MinusMinusToken)))) return true;
      const call = this.callOf(end);
      if (call) return this.builtinKeeps(call, end, true);
      return !this.mayBeObject(this.typeAt(end)) || this.onlyTested(end);
    }
    if (parent.kind === k.SpreadElement || parent.kind === k.SpreadAssignment) return !deep;
    if (parent.kind === k.ForOfStatement && same((parent as Ast.ForOfStatement).expression, node)) return !deep;
    if (parent.kind === k.ForInStatement && same((parent as Ast.ForInStatement).expression, node)) return true;
    if ((parent.kind === k.CallExpression || parent.kind === k.NewExpression) && !same((parent as Ast.CallExpression).expression, node)) {
      const call = parent as Ast.CallExpression;
      const index = (call.arguments ?? []).findIndex((arg) => same(arg, node));
      const target = this.calleeTarget(call.expression);
      const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
      if (!target || index < 0 || (handle && !isExternalPath(handle.path))) return false;
      const owner = target.receiver?.kind === k.Identifier ? (target.receiver as Ast.Identifier).text : undefined;
      if (!owner) return target.text === 'structuredClone';
      if (owner === 'JSON') return target.text === 'stringify';
      if (owner !== 'Object' && owner !== 'Reflect') return false;
      if (index === 0 && (OBJECT_MUTATORS.has(target.text) || REFLECT_MUTATORS.has(target.text))) return this.resultUnused(call);
      if (owner === 'Object' && target.text === 'assign') return !deep;
      if (owner === 'Object' && (target.text === 'keys' || target.text === 'getOwnPropertyNames')) return true;
      if (owner === 'Object' && (target.text === 'values' || target.text === 'entries')) return !deep;
      return false;
    }
    return this.onlyTested(node);
  }

  /** Whether a method call of a built-in on a contained object keeps it (`deep`: and what it holds) inside (see `keepsInside`). */
  private builtinKeeps(call: Ast.CallExpression, access: Ast.Node, deep: boolean): boolean {
    const k = this.kind;
    const target = this.calleeTarget(access);
    const handle = target?.symbol && (target.symbol.valueDeclaration ?? target.symbol.declarations[0]);
    // A method of the project may keep `this` anywhere.
    if (!target || !handle || !isExternalPath(handle.path)) return false;
    const unused = this.resultUnused(call);
    if (!unused && RETURNS_RECEIVER.has(target.text)) return false;
    // What it returns may be something the object holds.
    if (deep && !unused && this.mayBeObject(this.typeAt(call))) return false;
    // Callbacks are handed what it holds, and an array method's the array itself (their last parameter).
    const most = target.text.startsWith('reduce') ? 3 : 2;
    return (call.arguments ?? []).every((arg) => {
      const value = this.skipOuter(arg);
      if (this.isFunctionLiteral(value)) return !deep && value.parameters.length <= most;
      return !this.facts.callSignaturesOf(this.typeAt(value)).length;
    });
  }

  /** Whether a call's value is thrown away (`list.sort();`, `void x.push(1)`). */
  private resultUnused(call: Ast.Node): boolean {
    let node = call;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    return !!parent && (parent.kind === this.kind.ExpressionStatement || parent.kind === this.kind.VoidExpression);
  }

  /** Whether a value is only tested (`!x`, `x === y`, `typeof x`, `if (x)`), not handed on. */
  private onlyTested(node: Ast.Node): boolean {
    const k = this.kind;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (!parent) return false;
    if (parent.kind === k.PrefixUnaryExpression && (parent as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) return true;
    if (parent.kind === k.TypeOfExpression) return true;
    if (parent.kind === k.BinaryExpression) {
      const binary = parent as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if ([k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken, k.InstanceOfKeyword].includes(operator)) return true;
      return operator === k.InKeyword && same(binary.right, node);
    }
    if (parent.kind === k.IfStatement || parent.kind === k.WhileStatement || parent.kind === k.DoStatement) return same((parent as Ast.IfStatement).expression, node);
    if (parent.kind === k.ConditionalExpression) return same((parent as Ast.ConditionalExpression).condition, node);
    return false;
  }

  /**
   * Whether code in a binding's scope writes a name on the way to `path` in its object
   * (`c.x = other` for `c.x.y`), so that what is there may not be what it was made with.
   */
  private memberWritten(declaration: Ast.VariableDeclaration, path: readonly string[]): boolean {
    const k = this.kind;
    const name = declaration.name as Ast.Identifier;
    for (const site of this.fieldSitesIn(this.scopeNode(declaration)).sites) {
      if (!site.receiver) continue;
      const { root, steps } = this.chainOf(site.receiver);
      if (root.kind !== k.Identifier || (root as Ast.Identifier).text !== name.text || !same(this.declarationOf(root), declaration)) continue;
      const full = [...steps, ...(site.path ?? [])];
      if (full.length >= path.length) continue;
      if (!full.every((step, index) => step === '*' || path[index] === '*' || step === path[index])) continue;
      const next = path[full.length]!;
      if (next === '*' || this.overlap(site.names, { names: new Set([next]) }) !== undefined) return true;
    }
    return false;
  }

  /**
   * Whether what an async function called (not awaited) at `call` writes after it first
   * suspends can only happen after `read`: both are in the same function, which cannot
   * suspend between the two (no `await` or `yield` after the call and before the read,
   * nor in a loop around the read), so the caller reaches the read before the called
   * function resumes.
   */
  protected resumesAfter(call: Ast.Node, read: Ast.Node): boolean {
    const k = this.kind;
    const home = this.functionOf(call);
    if (!home || !same(this.functionOf(read), home) || call.end > read.getStart(this.sourceFile)) return false;
    const loops = new Set<number>([k.ForStatement, k.ForInStatement, k.ForOfStatement, k.WhileStatement, k.DoStatement]);
    const around: Ast.Node[] = [];
    for (let node = read.parent; node && !same(node, home); node = node.parent) if (loops.has(node.kind)) around.push(node);
    let suspends = false;
    const visit = (node: Ast.Node): void => {
      if (suspends || (this.isFunctionBoundary(node) && !same(node, home))) return;
      const suspension = node.kind === k.AwaitExpression || node.kind === k.YieldExpression ||
        (node.kind === k.ForOfStatement && !!(node as Ast.ForOfStatement).awaitModifier);
      const start = node.getStart(this.sourceFile);
      if (suspension && ((start > call.end && start < read.getStart(this.sourceFile)) || around.some((loop) => within(node, loop)))) {
        suspends = true;
        return;
      }
      node.forEachChild(visit);
    };
    home.forEachChild(visit);
    return !suspends;
  }

  protected mayBeObject(type: Sync.Type): boolean {
    const { TypeFlags } = this.host.backend.sync;
    if (type.flags & TypeFlags.Union) return (type as Sync.UnionOrIntersectionType).getTypes().some((member) => this.mayBeObject(member));
    const objectLike = TypeFlags.Object | TypeFlags.Intersection | TypeFlags.TypeParameter | TypeFlags.Any |
      TypeFlags.Unknown | TypeFlags.NonPrimitive | TypeFlags.IndexedAccess | TypeFlags.Conditional | TypeFlags.Substitution;
    return !!(type.flags & objectLike);
  }

  /** The name callers know a slot by, which also names its fragment argument. */
  private slotLabel(param: ParamPath): string {
    if (param.path.length) return graphqlName(param.path.join('_'));
    const name = param.fn.parameters[param.index]?.name;
    return name && name.kind === this.kind.Identifier ? graphqlName((name as Ast.Identifier).text) : `arg${param.index}`;
  }

  /**
   * The defaults a slot reference gets on its way from the parameter, one per level of
   * its path: `function f({ a: { b = 1 } = {} })` gives `b` none, `{}` and 1. Followed
   * through `const` aliases (`const c = b`). Undefined when the way cannot be followed.
   */
  private slotDefaults(expression: Ast.Node, depth = 0): SlotDefault[] | undefined {
    if (depth > 16) return undefined;
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.PropertyAccessExpression) {
      const base = this.slotDefaults((node as Ast.PropertyAccessExpression).expression, depth + 1);
      return base && [...base, NO_DEFAULT];
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration) return undefined;
    if (declaration.kind === k.Parameter) return [this.defaultOf((declaration as Ast.ParameterDeclaration).initializer)];
    if (declaration.kind === k.BindingElement) return this.elementDefaults(declaration as Ast.BindingElement, depth + 1);
    if (declaration.kind === k.VariableDeclaration) {
      const initializer = (declaration as Ast.VariableDeclaration).initializer;
      return initializer && this.slotDefaults(initializer, depth + 1);
    }
    return undefined;
  }

  private elementDefaults(element: Ast.BindingElement, depth: number): SlotDefault[] | undefined {
    const k = this.kind;
    const pattern = element.parent;
    const owner = pattern.parent;
    if (pattern.kind !== k.ObjectBindingPattern || element.dotDotDotToken || depth > 16) return undefined;
    let base: SlotDefault[] | undefined;
    if (owner.kind === k.Parameter) base = [this.defaultOf((owner as Ast.ParameterDeclaration).initializer)];
    else if (owner.kind === k.BindingElement) base = this.elementDefaults(owner as Ast.BindingElement, depth + 1);
    else if (owner.kind === k.VariableDeclaration) {
      const initializer = (owner as Ast.VariableDeclaration).initializer;
      base = initializer && this.slotDefaults(initializer, depth + 1);
    }
    return base && [...base, this.defaultOf(element.initializer)];
  }

  private defaultOf(initializer: Ast.Node | undefined): SlotDefault {
    if (!initializer) return NO_DEFAULT;
    const literal = this.literalOf(initializer);
    if (!literal) return { kind: 'dynamic', text: this.text(initializer) };
    return literal.value === undefined ? NO_DEFAULT : { kind: 'literal', value: literal.value };
  }

  /** `slotDefaults`, or a default nobody can know where the way cannot be followed. */
  private defaultsOf(expression: Ast.Node, param: ParamPath): SlotDefaults {
    // A member of an arguments object (`todo.comments(options)` for `options.first`): one level deeper, without a default of its own.
    const written = this.slotDefaults(expression);
    const defaults = written && written.length === param.path.length ? [...written, NO_DEFAULT] : written;
    if (defaults && defaults.length === param.path.length + 1) return defaults;
    const unknown: SlotDefault = { kind: 'dynamic', text: this.text(expression) };
    return Array.from({ length: param.path.length + 1 }, () => unknown);
  }

  /**
   * The JavaScript value of an expression that is known at compile time: literals,
   * arrays and objects of literals, and anything the checker types as a single literal
   * (`const SHOW = true`). `{ value: undefined }` is a known `undefined`.
   */
  protected literalOf(expression: Ast.Node): { value: JsLiteral | undefined } | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    switch (node.kind) {
      case k.NullKeyword:
        return { value: null };
      case k.TrueKeyword:
        return { value: true };
      case k.FalseKeyword:
        return { value: false };
      case k.NumericLiteral:
        return { value: Number((node as Ast.NumericLiteral).text) };
      case k.StringLiteral:
      case k.NoSubstitutionTemplateLiteral:
        return { value: (node as Ast.StringLiteral).text };
      case k.PrefixUnaryExpression: {
        const unary = node as Ast.PrefixUnaryExpression;
        if (unary.operator === k.MinusToken && unary.operand.kind === k.NumericLiteral) {
          return { value: -Number((unary.operand as Ast.NumericLiteral).text) };
        }
        break;
      }
      case k.Identifier:
        if ((node as Ast.Identifier).text === 'undefined') return { value: undefined };
        break;
      case k.ArrayLiteralExpression: {
        const items: JsLiteral[] = [];
        for (const element of (node as Ast.ArrayLiteralExpression).elements) {
          if (element.kind === k.SpreadElement || element.kind === k.OmittedExpression) return undefined;
          const item = this.literalOf(element);
          if (!item) return undefined;
          items.push(item.value ?? null);
        }
        return { value: items };
      }
      case k.ObjectLiteralExpression: {
        const fields: Record<string, JsLiteral> = {};
        for (const property of (node as Ast.ObjectLiteralExpression).properties) {
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          let value: Ast.Node | undefined;
          if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
          else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
          if (name === undefined || !value) return undefined;
          const field = this.literalOf(value);
          if (!field) return undefined;
          if (field.value !== undefined) fields[name] = field.value;
        }
        return { value: fields };
      }
    }
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(node);
    if (type.flags & TypeFlags.NumberLiteral) return { value: (type as Sync.NumberLiteralType).value };
    if (type.flags & TypeFlags.StringLiteral) return { value: (type as Sync.StringLiteralType).value };
    if (type.flags & TypeFlags.BooleanLiteral) return { value: (type as Sync.BooleanLiteralType).value };
    if (type.flags & TypeFlags.Null) return { value: null };
    if (type.flags & TypeFlags.Undefined) return { value: undefined };
    return undefined;
  }

  private argumentName(fragment: FragmentIR, base: string): string {
    let name = base;
    for (let suffix = 2; fragment.arguments.some((arg) => arg.name === name); suffix++) name = `${base}_${suffix}`;
    return name;
  }

  /** A slot used inside field arguments: `todo.comments({ first: comments })`. */
  protected valueArgument(fragment: FragmentIR, param: ParamPath, expression: Ast.Node, type: GraphQLInputType): ArgValue | undefined {
    const label = this.slotLabel(param);
    const defaults = this.defaultsOf(expression, param);
    const fallback = defaults.at(-1)!;
    if (fallback.kind === 'dynamic') {
      this.report('error', codes.dynamicInFragment, expression,
        `"${label}" cannot be a fragment argument because its default value (${fallback.text}) is not a literal. ` +
        'Use a literal default, or compute the value in the parent and pass it in.', { recipe: 'literal-default' });
      return undefined;
    }
    let defaultValue: ArgValue | undefined;
    if (fallback.kind === 'literal') {
      defaultValue = literalToValue(fallback.value, type);
      if (!defaultValue) {
        this.report('error', codes.dynamicInFragment, expression,
          `The default value of "${label}" is not a valid ${String(type)}, so it cannot be a fragment argument. Give it a literal default of that type.`,
          { recipe: 'literal-default' });
        return undefined;
      }
    }
    const slot: ArgSlot = { index: param.index, path: param.path };
    const key = slotKey(slot);
    const printedType = String(type);
    // One argument per slot and GraphQL type, so every use type-checks in GraphQL too.
    const existing = fragment.arguments.find(
      (arg) => arg.use === 'value' && !arg.computed && arg.type === printedType && slotKey(arg.slot) === key,
    );
    if (existing) {
      if (defaultsKey(existing.defaults) !== defaultsKey(defaults)) {
        this.report('error', codes.dynamicInFragment, expression,
          `"${label}" is read with different default values in ${fragment.name}. Give it one literal default.`, { recipe: 'literal-default' });
        return undefined;
      }
      return { kind: 'variable', name: existing.name };
    }
    const name = this.argumentName(fragment, label);
    fragment.arguments.push({ name, slot, use: 'value', type: printedType, default: defaultValue, defaults });
    return { kind: 'variable', name };
  }

  /**
   * A field argument computed from the function's props with operators that run none of
   * the program's code (`size: n * 2`, `big ? 64 : 32`): a fragment argument whose value
   * each spread computes from what it passes for those props (see `link.ts`). Undefined
   * when the expression reads no prop; the first part that is something else otherwise.
   */
  protected computedArgument(
    fragment: FragmentIR, fn: FnNode, expression: Ast.Node, type: GraphQLInputType, path: readonly string[],
  ): ArgValue | { fail: Ast.Node; prop: string; ambient?: true } | undefined {
    const over = this.computedOver(fn, expression);
    if (!over || !('computed' in over)) return over;
    const { computed } = over;
    const printedType = String(type);
    const key = computedKey(computed);
    const existing = fragment.arguments.find((arg) => arg.computed && arg.type === printedType && computedKey(arg.computed) === key);
    if (existing) return { kind: 'variable', name: existing.name };
    const name = this.argumentName(fragment, graphqlName(path[path.length - 1]!));
    fragment.arguments.push({ name, slot: computed.leaves[0]!.slot, use: 'value', type: printedType, default: undefined, defaults: computed.leaves[0]!.defaults, computed });
    return { kind: 'variable', name };
  }

  /**
   * An expression as a computation over the props of `fn` (see `ComputedArgument`), or
   * the first part of it that cannot be one; undefined when it reads no prop.
   */
  private computedOver(fn: FnNode, expression: Ast.Node): { computed: ComputedArgument } | { fail: Ast.Node; prop: string; ambient?: true } | undefined {
    const leaves: { slot: ArgSlot; defaults: SlotDefaults; label: string; node: Ast.Node }[] = [];
    const template: (string | number)[] = [];
    let failed: { fail: Ast.Node; ambient?: true } | undefined;
    const fail = (node: Ast.Node, ambient?: true): false => {
      failed ??= ambient ? { fail: node, ambient } : { fail: node };
      return false;
    };
    const k = this.kind;
    // An operand that is itself an operation is written in parentheses; a name or literal is not.
    const compound = (node: Ast.Node) => {
      let inner = this.skipOuter(node);
      while (inner.kind === k.ParenthesizedExpression) inner = this.skipOuter((inner as Ast.ParenthesizedExpression).expression);
      return inner.kind === k.BinaryExpression || inner.kind === k.ConditionalExpression || inner.kind === k.PrefixUnaryExpression;
    };
    const operand = (node: Ast.Node, depth: number): boolean => {
      if (!compound(node)) return visit(node, depth);
      template.push('(');
      if (!visit(node, depth)) return false;
      template.push(')');
      return true;
    };
    const visit = (expression: Ast.Node, depth: number): boolean => {
      if (depth > 32) return fail(expression);
      const node = this.skipOuter(expression);
      if (node.kind === k.ParenthesizedExpression) return visit((node as Ast.ParenthesizedExpression).expression, depth + 1);
      const literal = this.isLiteralish(node) || node.kind === k.PrefixUnaryExpression || node.kind === k.BinaryExpression || node.kind === k.TemplateExpression
        ? undefined : this.fold(node, 0);
      if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
        const param = this.slotOf(node, fn);
        if (param) {
          const defaults = this.defaultsOf(node, param);
          // A prop holding an object converts with the program's code (`valueOf`, `toString`).
          const leafType = this.typeAt(node);
          if (defaults.some((each) => each.kind === 'dynamic') || this.mayBeObject(leafType)) return fail(node);
          const slot: ArgSlot = { index: param.index, path: param.path };
          let index = leaves.findIndex((leaf) => slotKey(leaf.slot) === slotKey(slot) && defaultsKey(leaf.defaults) === defaultsKey(defaults));
          if (index < 0) index = leaves.push({ slot, defaults, label: this.referenceText(node), node }) - 1;
          template.push(index);
          return true;
        }
        if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined' && !this.declarationOf(node)) {
          template.push('undefined');
          return true;
        }
        // The length of what a conversion gives (`label.trim().length`), a string or a list it made.
        if (node.kind === k.PropertyAccessExpression && (node as Ast.PropertyAccessExpression).name.text === 'length') {
          const access = node as Ast.PropertyAccessExpression;
          const made = this.skipOuter(access.expression);
          if (made.kind === k.CallExpression && this.pureCall(made) === 'quiet' && !this.mayBeNullish(made)) {
            template.push('(');
            if (!visit(made, depth + 1)) return false;
            template.push(`)${access.questionDotToken ? '?.' : '.'}length`);
            return true;
          }
        }
        if (literal !== undefined) {
          template.push(atomicText(JSON.stringify(literal)));
          return true;
        }
        const ambient = this.ambientOf(node);
        return fail(node, ambient && !('fail' in ambient) ? true : undefined);
      }
      switch (node.kind) {
        case k.NumericLiteral:
          template.push(atomicText(String(Number((node as Ast.NumericLiteral).text))));
          return true;
        case k.StringLiteral:
        case k.NoSubstitutionTemplateLiteral:
          template.push(JSON.stringify((node as Ast.StringLiteral).text));
          return true;
        case k.TrueKeyword:
          template.push('true');
          return true;
        case k.FalseKeyword:
          template.push('false');
          return true;
        case k.NullKeyword:
          template.push('null');
          return true;
        case k.PrefixUnaryExpression: {
          const unary = node as Ast.PrefixUnaryExpression;
          const operator = unary.operator === k.MinusToken ? '-' : unary.operator === k.PlusToken ? '+'
            : unary.operator === k.ExclamationToken ? '!' : unary.operator === k.TildeToken ? '~' : undefined;
          if (!operator) return fail(node);
          template.push(operator);
          return operand(unary.operand, depth + 1);
        }
        case k.BinaryExpression: {
          const binary = node as Ast.BinaryExpression;
          const operator = this.binaryOperators().get(binary.operatorToken.kind as number);
          if (!operator) return fail(node);
          if (!operand(binary.left, depth + 1)) return false;
          template.push(` ${operator} `);
          return operand(binary.right, depth + 1);
        }
        case k.ConditionalExpression: {
          const conditional = node as Ast.ConditionalExpression;
          if (!operand(conditional.condition, depth + 1)) return false;
          template.push(' ? ');
          if (!operand(conditional.whenTrue, depth + 1)) return false;
          template.push(' : ');
          return operand(conditional.whenFalse, depth + 1);
        }
        case k.CallExpression: {
          // One of the language's conversions that cannot throw on the primitives props are (`Number(size)`, `label.trim()`):
          // the parent computes it as it is. A global by `globalThis`, which a binding of the parent's module cannot shadow.
          const call = node as Ast.CallExpression;
          if (this.pureCall(call) !== 'quiet') return fail(node);
          const callee = this.skipOuter(call.expression);
          if (callee.kind === k.Identifier) template.push(`globalThis.${(callee as Ast.Identifier).text}(`);
          else {
            const access = callee as Ast.PropertyAccessExpression;
            const receiver = this.skipOuter(access.expression);
            const owner = receiver.kind === k.Identifier ? (receiver as Ast.Identifier).text : undefined;
            if ((owner === 'Math' || owner === 'Number') && this.isGlobalObject(receiver, owner)) template.push(`globalThis.${owner}.${access.name.text}(`);
            else {
              // A receiver that may be missing throws in the child's code too, where something narrowed it first.
              if (!access.questionDotToken && this.mayBeNullish(access.expression)) return fail(node);
              template.push('(');
              if (!visit(access.expression, depth + 1)) return false;
              template.push(`)${access.questionDotToken ? '?.' : '.'}${access.name.text}(`);
            }
          }
          for (const [index, argument] of call.arguments.entries()) {
            if (index) template.push(', ');
            if (!visit(argument, depth + 1)) return false;
          }
          template.push(')');
          return true;
        }
        case k.TemplateExpression: {
          // `${n}px` converts as "" + n does for the primitives leaves are.
          const written = node as Ast.TemplateExpression;
          template.push(`(${JSON.stringify(written.head.text)}`);
          for (const span of written.templateSpans) {
            template.push(' + ');
            if (!operand(span.expression, depth + 1)) return false;
            template.push(` + ${JSON.stringify(span.literal.text)}`);
          }
          template.push(')');
          return true;
        }
      }
      if (literal !== undefined) {
        template.push(atomicText(JSON.stringify(literal)));
        return true;
      }
      return fail(node);
    };
    const complete = visit(expression, 0);
    // A prop after the part that failed: named all the same.
    if (!complete && !leaves.length) {
      // (A method called on a prop, `size.toFixed(2)`: the prop is its receiver.)
      const callee = (reference: Ast.Node) => reference.parent?.kind === this.kind.CallExpression && same((reference.parent as Ast.CallExpression).expression, reference) &&
        reference.kind === this.kind.PropertyAccessExpression ? (reference as Ast.PropertyAccessExpression).expression : reference;
      const prop = this.referencesIn(expression).map(callee).find((reference) => this.slotOf(reference, fn));
      return prop && failed ? { ...failed, prop: this.referenceText(prop) } : undefined;
    }
    if (!leaves.length) return undefined;
    if (!complete) return failed && { ...failed, prop: leaves[0]!.label };
    // Adjacent texts joined, so the same computation is one key however it was visited.
    const joined: (string | number)[] = [];
    for (const part of template) {
      if (typeof part === 'string' && typeof joined.at(-1) === 'string') joined[joined.length - 1] += part;
      else joined.push(part);
    }
    return { computed: { template: joined, leaves: leaves.map(({ slot, defaults, label }) => ({ slot, defaults, label })) } };
  }

  /** The binary operators of a computed argument (see `computedArgument`), by token kind: none runs the program's code on primitives. */
  private binaryOperators(): ReadonlyMap<number, string> {
    if (this.computedOperators) return this.computedOperators;
    const k = this.kind;
    const pairs: [number, string][] = [
      [k.PlusToken, '+'], [k.MinusToken, '-'], [k.AsteriskToken, '*'], [k.SlashToken, '/'], [k.PercentToken, '%'], [k.AsteriskAsteriskToken, '**'],
      [k.LessThanToken, '<'], [k.GreaterThanToken, '>'], [k.LessThanEqualsToken, '<='], [k.GreaterThanEqualsToken, '>='],
      [k.EqualsEqualsToken, '=='], [k.ExclamationEqualsToken, '!='], [k.EqualsEqualsEqualsToken, '==='], [k.ExclamationEqualsEqualsToken, '!=='],
      [k.AmpersandAmpersandToken, '&&'], [k.BarBarToken, '||'], [k.QuestionQuestionToken, '??'],
      [k.AmpersandToken, '&'], [k.BarToken, '|'], [k.CaretToken, '^'], [k.LessThanLessThanToken, '<<'], [k.GreaterThanGreaterThanToken, '>>'],
      [k.GreaterThanGreaterThanGreaterThanToken, '>>>'],
    ];
    return (this.computedOperators = new Map(pairs));
  }

  /**
   * Like `conditionOf` for a fragment: the innermost guard on the path from the access
   * up to the fragment function that is one of the function's own parameter slots.
   * Guards on anything else (query data, local state) are dropped, which widens.
   */
  protected fragmentCondition(access: Ast.Node, fragment: FragmentIR): Condition {
    // What a hook's caller, a context's reader or a definition's reader reads: a fragment of
    // no function, where only a condition every query can compute for itself is a guard.
    const fn = this.fragmentFns.get(fragment);
    if (!fn && !this.consumers.has(fragment)) return null;
    const k = this.kind;
    let child = access;
    for (let node = access.parent; node && !(fn && same(node, fn)); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return null;
      let guard: string | undefined;
      if (node.kind === k.IfStatement) {
        const statement = node as Ast.IfStatement;
        if (same(child, statement.thenStatement)) guard = this.guardOf(fragment, fn, statement.expression, true);
        else if (same(child, statement.elseStatement)) guard = this.guardOf(fragment, fn, statement.expression, false);
      } else if (node.kind === k.ConditionalExpression) {
        const conditional = node as Ast.ConditionalExpression;
        if (same(child, conditional.whenTrue)) guard = this.guardOf(fragment, fn, conditional.condition, true);
        else if (same(child, conditional.whenFalse)) guard = this.guardOf(fragment, fn, conditional.condition, false);
      } else if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        if (same(child, binary.right)) {
          if (binary.operatorToken.kind === k.AmpersandAmpersandToken) guard = this.guardOf(fragment, fn, binary.left, true);
          else if (binary.operatorToken.kind === k.BarBarToken) guard = this.guardOf(fragment, fn, binary.left, false);
        }
      } else if (node.kind === k.Block) {
        // An exit before it: `if (!detailed) return null;` holds the rest of the block behind `detailed`.
        for (const statement of (node as Ast.Block).statements) {
          if (same(statement, child)) break;
          const exit = this.exitTest(statement);
          if (exit) guard = this.guardOf(fragment, fn, exit, false) ?? guard;
        }
      }
      if (guard) return new Set([guard]);
    }
    return null;
  }

  /** `if (test) return ...;` or `throw`, with no `else`: the test of an exit, after which the rest of the block runs only when it is false. */
  private exitTest(statement: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (statement.kind !== k.IfStatement || (statement as Ast.IfStatement).elseStatement) return undefined;
    let then: Ast.Node = (statement as Ast.IfStatement).thenStatement;
    if (then.kind === k.Block && (then as Ast.Block).statements.length === 1) then = (then as Ast.Block).statements[0]!;
    return then.kind === k.ReturnStatement || then.kind === k.ThrowStatement ? (statement as Ast.IfStatement).expression : undefined;
  }

  /** Registers the guard argument an expression stands for, if it is one. */
  private guardOf(fragment: FragmentIR, fn: FnNode | undefined, expression: Ast.Node, positive: boolean): string | undefined {
    const k = this.kind;
    let node = this.skipOuter(expression);
    while (node.kind === k.PrefixUnaryExpression && (node as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
      positive = !positive;
      node = this.skipOuter((node as Ast.PrefixUnaryExpression).operand);
    }
    if (node.kind === k.BinaryExpression) {
      // `a && b` being true means both are; `a || b` being false means both are.
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if ((positive && operator === k.AmpersandAmpersandToken) || (!positive && operator === k.BarBarToken)) {
        return this.guardOf(fragment, fn, binary.right, positive) ?? this.guardOf(fragment, fn, binary.left, positive);
      }
      return undefined;
    }
    const param = fn && this.slotOf(node, fn);
    if (!param) return this.ambientGuard(fragment, node, positive);
    const defaults = this.defaultsOf(node, param);
    if (defaults.at(-1)!.kind === 'dynamic') return undefined;
    const use: ArgUse = positive ? 'guard' : 'not';
    const slot: ArgSlot = { index: param.index, path: param.path };
    const key = `${use}:${slotKey(slot)}`;
    this.noteFragmentGuard(fragment, key, expression);
    let guards = this.guards.get(fragment);
    if (!guards) this.guards.set(fragment, (guards = new Map()));
    const existing = guards.get(key);
    if (!existing) guards.set(key, { slot, use, label: this.slotLabel(param), defaults });
    else if (existing.defaults && defaultsKey(existing.defaults) !== defaultsKey(defaults)) existing.defaults = undefined;
    return key;
  }

  /**
   * A guard on an ambient value (`currency.value === 'EUR' && ...`): an `@include` every
   * operation computes for itself. Undefined (which widens) for anything else, and for a
   * context read of a definition's data, which cannot read one.
   */
  private ambientGuard(fragment: FragmentIR, node: Ast.Node, positive: boolean): string | undefined {
    const read = this.ambientOf(node);
    if (!read || 'fail' in read) return undefined;
    // A live query's own signals (`current.loading.value`) are not values its operation can
    // be started with: they change with its answer. A read behind them is selected regardless.
    if (this.readsLive(node, 0)) return undefined;
    if (read.contexts.length && this.definitionConsumers.has(fragment)) return undefined;
    const key = `ambient:${positive}:${ambientKey({ ...read, type: 'Boolean!' })}`;
    this.noteFragmentGuard(fragment, key, node);
    let guards = this.guards.get(fragment);
    if (!guards) this.guards.set(fragment, (guards = new Map()));
    if (!guards.has(key)) {
      guards.set(key, { slot: { index: -1, path: [] }, use: positive ? 'guard' : 'not', label: '', defaults: [], ambient: { read, node, positive } });
    }
    return key;
  }

  private guardArgument(fragment: FragmentIR, guard: Guard, defaults: SlotDefaults): string {
    const key = slotKey(guard.slot);
    const existing = fragment.arguments.find((arg) => arg.use === guard.use && slotKey(arg.slot) === key);
    if (existing) return existing.name;
    const hasValue = fragment.arguments.some((arg) => arg.use === 'value' && slotKey(arg.slot) === key);
    const base = guard.use === 'not' ? `not_${guard.label}` : hasValue ? `has_${guard.label}` : guard.label;
    const name = this.argumentName(fragment, base);
    const leaf = defaults.at(-1)!;
    const value = leaf.kind === 'literal' && truthy(leaf.value);
    const fallback = constant(String(guard.use === 'guard' ? value : !value));
    fragment.arguments.push({ name, slot: guard.slot, use: guard.use, type: 'Boolean!', default: fallback, defaults });
    return name;
  }

  /** Turns guards into `@include` arguments once all reads of a fragment are known. */
  protected finalizeFragment(fragment: FragmentIR): void {
    const guards = this.guards.get(fragment);
    const argument = (cond: Condition): string | undefined => {
      const name = guardArgument(cond);
      if (name !== undefined) this.noteGuardVariable(fragment, name, this.fragmentGuardSites.get(fragment)?.get([...cond!][0]!) ?? []);
      return name;
    };
    const guardArgument = (cond: Condition): string | undefined => {
      // A field carries one guard argument; reads behind different guards widen.
      if (!cond || cond.size !== 1 || !guards) return undefined;
      const guard = guards.get([...cond][0]!);
      if (guard?.ambient) {
        const { read, node, positive } = guard.ambient;
        if (this.ambientWritten(node, fragment)) return undefined;
        const template = joinParts([positive ? '!!(' : '!(', ...read.template, ')']);
        const text = `${positive ? '!!' : '!'}(${this.text(node)})`;
        return this.ambientArgument(fragment, { ...read, template }, node, 'Boolean!', (positive ? '' : 'not_') + (this.nameOfValue(node) ?? 'shown'), text, true);
      }
      if (!guard || !guard.defaults) return undefined;
      return this.guardArgument(fragment, guard, guard.defaults);
    };
    const keyed = this.keyedFields(fragment.set, []);
    walkSelectionSets(fragment.set, (set) => {
      for (const field of set.fields.values()) field.include = keyed.get(set)?.has(field.key) ? undefined : argument(field.cond);
      for (const spread of set.spreads.values()) spread.include = argument(spread.cond);
    });
  }

  /**
   * Whether code at `site` runs while the root's function runs: not in a nested
   * function (other than an array callback) that may run later, when a guard evaluated
   * as the query starts can have a different outcome.
   */
  private isTimely(site: Ast.Node, root: RootIR): boolean {
    const boundary = root.kind === 'operation' ? this.operationMeta.get(root)?.boundary : this.fragmentFns.get(root);
    if (boundary && !within(site, boundary)) return false;
    // The functions of `startPages()` run once per page, with what the page was requested with.
    const pages = root.kind === 'operation' ? this.operationMeta.get(root)?.pages : undefined;
    for (let node = site.parent; node && !same(node, boundary) && !same(node, pages?.page) && !same(node, pages?.next); node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return false;
    }
    return true;
  }

  /**
   * `<Avatar size={32} {...rest} />` → `<Avatar {...rest} size={32} />`: a prop (or an
   * object's property) moved after the spread that may override it, so it is the one passed.
   */
  private moveAfterFix(name: string, at: Ast.Node, spread: Ast.Node, list: readonly Ast.Node[]): PassedFix | undefined {
    const k = this.kind;
    const next = list[list.findIndex((each) => same(each, at)) + 1];
    if (!next) return undefined;
    const jsx = at.kind === k.JsxAttribute;
    return {
      description: `Pass "${name}" after the spread`,
      edits: [
        { file: this.file, start: at.getStart(this.sourceFile), end: next.getStart(this.sourceFile), text: '' },
        { file: this.file, start: spread.end, end: spread.end, text: `${jsx ? ' ' : ', '}${this.text(at)}` },
      ],
    };
  }

  /**
   * What a value passed for a fragment argument is computed from that no query knows where it starts: an index a list's
   * method gives each item (`i` of `todos.map((t, i) => ...)`), or data of the query (`todo.text.length`).
   */
  private lateFrom(node: Ast.Node): { kind: 'data' | 'index'; text: string; method?: string } | undefined {
    const k = this.kind;
    let index: { kind: 'index'; text: string; method?: string } | undefined;
    const visit = (each: Ast.Node): void => {
      if (index || this.isFunctionLiteral(each)) return;
      if (each.kind === k.Identifier) {
        const declaration = this.declarationOf(each);
        const fn = declaration?.kind === k.Parameter ? declaration.parent : undefined;
        const call = fn && this.isFunctionLiteral(fn) ? fn.parent : undefined;
        const member = call?.kind === k.CallExpression && (call as Ast.CallExpression).arguments[0] === fn ? this.calleeMember((call as Ast.CallExpression).expression) : undefined;
        if (member?.name && ITEM_INDEX_METHODS.has(member.name) && (fn as Ast.ArrowFunction).parameters.indexOf(declaration as Ast.ParameterDeclaration) === 1) {
          index = { kind: 'index', text: (each as Ast.Identifier).text, method: member.name };
        }
        return;
      }
      each.forEachChild(visit);
    };
    visit(node);
    if (index) return index;
    const data = this.queryDataIn(node);
    if (!data) return undefined;
    // (The read as written here, or the name of this module that holds the data: `todo` of `const todo = startQuery().todo(...)`.)
    if (data.pos >= node.pos && data.end <= node.end) return { kind: 'data', text: this.text(data) };
    let holder: Ast.Node | undefined;
    const name = (each: Ast.Node): void => {
      if (holder || this.isFunctionLiteral(each)) return;
      if (each.kind === k.Identifier && this.queryDataIn(each)) holder = each;
      else each.forEachChild(name);
    };
    name(node);
    return { kind: 'data', text: this.text(holder ?? data) };
  }

  private unknownPassed(reason: 'cloned' | 'late' | 'local' | 'spread' | 'computed' | 'written' | 'throws' | 'definition', node: Ast.Node): Extract<PassedValue, { kind: 'unknown' }> {
    return { kind: 'unknown', reason, text: this.text(node), start: node.getStart(this.sourceFile), end: node.end };
  }

  /**
   * The guards on the way from a call up to the function that starts the query, for
   * values the call passes that are hoisted to where the query starts: the ones that
   * can be hoisted as well, as one condition, and whether any other might be about
   * the value (a guard on query data cannot be: the value is read before the data).
   */
  private hoistContext(site: Ast.Node, operation: OperationIR): { when: string | undefined; unsure: boolean; unmodeled: boolean; before?: Ast.Node[] } {
    const meta = this.operationMeta.get(operation)!;
    const k = this.kind;
    // One group per guard, innermost first; within a guard, the source's operand order,
    // since an earlier operand can be what makes a later one safe (`p.opts && p.opts.size > 0`).
    const groups: { node: Ast.Node; positive: boolean; nullish?: true }[][] = [];
    let unsure = false;
    let unmodeled = false;
    const before: Ast.Node[] = [];
    const atom = (expression: Ast.Node, positive: boolean, parts: { node: Ast.Node; positive: boolean; nullish?: true }[]): void => {
      let node = this.skipOuter(expression);
      while (node.kind === k.PrefixUnaryExpression && (node as Ast.PrefixUnaryExpression).operator === k.ExclamationToken) {
        positive = !positive;
        node = this.skipOuter((node as Ast.PrefixUnaryExpression).operand);
      }
      if (node.kind === k.BinaryExpression) {
        // `a && b` being true means both are; `a || b` being false means both are.
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        if ((positive && operator === k.AmpersandAmpersandToken) || (!positive && operator === k.BarBarToken)) {
          atom(binary.left, positive, parts);
          atom(binary.right, positive, parts);
          return;
        }
      }
      if (this.canHoist(node, operation, 'guard')) parts.push({ node, positive });
      else if (!this.isQueryData(node)) unsure = true;
    };
    const guard = (expression: Ast.Node, positive: boolean) => {
      const parts: { node: Ast.Node; positive: boolean }[] = [];
      atom(expression, positive, parts);
      groups.push(parts);
    };
    let child = site;
    let node = site.parent;
    // A guard whose branch holds the call that starts the query held when it started (see `guardsOnPath`).
    const held = this.heldAtStart(meta);
    for (; node && !same(node, meta.boundary) && !same(node, meta.pages?.page) && !same(node, meta.pages?.next); child = node, node = node.parent) {
      if (this.isFunctionBoundary(node) && !this.isArrayCallback(node)) return { when: undefined, unsure: true, unmodeled: true };
      if (held(child)) continue;
      if (node.kind === k.IfStatement) {
        const statement = node as Ast.IfStatement;
        if (same(child, statement.thenStatement)) guard(statement.expression, true);
        else if (same(child, statement.elseStatement)) guard(statement.expression, false);
      } else if (node.kind === k.ConditionalExpression) {
        const conditional = node as Ast.ConditionalExpression;
        if (same(child, conditional.whenTrue)) guard(conditional.condition, true);
        else if (same(child, conditional.whenFalse)) guard(conditional.condition, false);
      } else if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        if (same(child, binary.right)) {
          if (binary.operatorToken.kind === k.AmpersandAmpersandToken) guard(binary.left, true);
          else if (binary.operatorToken.kind === k.BarBarToken) guard(binary.left, false);
          else if (binary.operatorToken.kind === k.QuestionQuestionToken) {
            const left = this.skipOuter(binary.left);
            if (this.canHoist(left, operation, 'guard')) groups.push([{ node: left, positive: true, nullish: true }]);
            else unsure = true;
          }
        }
      } else if (node.kind === k.Block || node.kind === k.SourceFile) {
        // A way out after the query starts is not part of `when`.
        for (const statement of (node as Ast.Block).statements) {
          if (same(statement, child)) break;
          if (statement.end > meta.callStart && this.mayLeave(statement)) unmodeled = true;
          if (statement.end > meta.callStart) before.push(statement);
        }
      } else if (this.isConditionalStatement(node, child)) {
        unmodeled = true;
      }
    }
    if (meta.boundary && !node) unsure = true;
    // Outermost first; what an earlier operand proves present is not made optional later.
    const known = new Set<string>();
    const parts: string[] = [];
    for (const { node: guarded, positive, nullish } of groups.reverse().flat()) {
      const text = this.totalText(guarded, known);
      if (text === undefined) {
        unsure = true;
        continue;
      }
      parts.push(this.guardPart(guarded, text, positive, nullish));
      if (positive && !nullish) for (const ref of this.testedReferences(guarded)) known.add(ref);
    }
    return { when: parts.length ? parts.join(' && ') : undefined, unsure, unmodeled, before };
  }

  /**
   * Source text of a guard evaluated where the query starts, made unable to throw:
   * there it runs before the narrowing the source relies on (an early exit, a `switch`,
   * a type guard), so `p.on` becomes `p?.on`. Wherever the source evaluates the guard
   * without throwing both agree; where the source would not get that far, the read it
   * guards does not happen either. Undefined when it can throw some other way.
   */
  protected guardText(expression: Ast.Node): string | undefined {
    return this.totalText(expression);
  }

  /** Whether every name a guard reads holds schema data, which no hoisted value reads. */
  private isQueryData(expression: Ast.Node): boolean {
    const k = this.kind;
    let names = 0;
    let other = false;
    const visit = (node: Ast.Node) => {
      if (other) return;
      if (node.kind === k.Identifier) {
        const parent = node.parent;
        if (parent?.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, node)) return;
        names++;
        if (!this.resolve(node).targets.length) other = true;
        return;
      }
      if (this.isCallLike(node) || this.isFunctionBoundary(node)) other = true;
      else node.forEachChild(visit);
    };
    visit(expression);
    return names > 0 && !other;
  }

  /**
   * Source text of a value hoisted to where the query starts that does not throw
   * there, though the code passing it may only run behind a guard (`p && <C s={p.s} />`):
   * member accesses on a base that may be nullish by its declared type become
   * optional. Wherever the original does not throw, both evaluate the same. Undefined
   * when the expression can throw in another way (see `throwsOtherwise`), unless
   * `otherwise` says the caller keeps it from running where it would.
   */
  protected totalText(expression: Ast.Node, tested: ReadonlySet<string> = new Set(), otherwise = false): string | undefined {
    const k = this.kind;
    if (!otherwise && this.throwsOtherwise(expression)) return undefined;
    const edits: Edit[] = [];
    const known = new Set(tested);
    let throws = false;
    const visit = (node: Ast.Node) => {
      if (node.kind === k.BinaryExpression) {
        const binary = node as Ast.BinaryExpression;
        const operator = binary.operatorToken.kind;
        visit(binary.left);
        // `a && a.b`: the right operand only runs once the left one held.
        const added = operator === k.AmpersandAmpersandToken ? [...this.testedReferences(binary.left)].filter((ref) => !known.has(ref)) : [];
        for (const ref of added) known.add(ref);
        visit(binary.right);
        for (const ref of added) known.delete(ref);
        return;
      }
      node.forEachChild(visit);
      if (node.kind !== k.PropertyAccessExpression && node.kind !== k.ElementAccessExpression) return;
      const access = node as Ast.PropertyAccessExpression;
      const base = access.expression;
      const shortened = edits.some((edit) => edit.start >= base.pos && edit.end <= base.end);
      if (!shortened && (!this.mayBeNullish(base) || known.has(this.referenceText(base)))) return;
      const at = this.tokenAfter(base.end, node.kind === k.PropertyAccessExpression ? '.' : '[');
      if (at === undefined) {
        throws = true;
        return;
      }
      if (access.questionDotToken) return;
      edits.push(node.kind === k.PropertyAccessExpression ? { start: at, end: at, text: '?' } : { start: at, end: at, text: '?.' });
    };
    visit(expression);
    if (throws) return undefined;
    return this.textWithEdits(expression.getStart(this.sourceFile), expression.end, [...edits, ...this.pageParamEdits(expression)]);
  }

  /** References an expression being truthy proves present: `a` and `a.b` in `a && a.b`. */
  protected testedReferences(expression: Ast.Node): Set<string> {
    const k = this.kind;
    const out = new Set<string>();
    const visit = (node: Ast.Node) => {
      node = this.skipOuter(node);
      if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken) {
        visit((node as Ast.BinaryExpression).left);
        visit((node as Ast.BinaryExpression).right);
      } else if (node.kind === k.Identifier || node.kind === k.PropertyAccessExpression) {
        out.add(this.referenceText(node));
      }
    };
    visit(expression);
    return out;
  }

  /** Position of `char` after `from`, past whitespace and comments only. */
  private tokenAfter(from: number, char: string): number | undefined {
    const text = this.sourceFile.text;
    let at = from;
    while (at < text.length) {
      if (/\s/.test(text[at]!)) at++;
      else if (text.startsWith('//', at)) at = text.indexOf('\n', at) < 0 ? text.length : text.indexOf('\n', at);
      else if (text.startsWith('/*', at)) at = text.indexOf('*/', at) < 0 ? text.length : text.indexOf('*/', at) + 2;
      else if (text.startsWith('?.', at)) return at + 1;
      else return text[at] === char ? at : undefined;
    }
    return undefined;
  }

  /** "null", "undefined" or "null or undefined": what a type allows of them, or undefined for neither. */
  protected nullishPart(type: Sync.Type): string | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const isNull = members.some((member) => !!(member.flags & TypeFlags.Null));
    const isUndefined = members.some((member) => !!(member.flags & (TypeFlags.Undefined | TypeFlags.Void)));
    return isNull && isUndefined ? 'null or undefined' : isNull ? 'null' : isUndefined ? 'undefined' : undefined;
  }

  /** Whether an expression may be null or undefined by the types it is declared with. */
  protected mayBeNullish(expression: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const k = this.kind;
    // Each side as it is declared: `big ? paging : SMALL` is nullish where `paging` is.
    const node = this.skipOuter(expression);
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      return this.mayBeNullish(conditional.whenTrue) || this.mayBeNullish(conditional.whenFalse);
    }
    if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.QuestionQuestionToken) {
      return this.mayBeNullish((node as Ast.BinaryExpression).right);
    }
    // `big && { offset: 1 }`: the left when it is falsy.
    if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.AmpersandAmpersandToken) {
      return this.mayBeNullish((node as Ast.BinaryExpression).left) || this.mayBeNullish((node as Ast.BinaryExpression).right);
    }
    const type = this.declaredType(expression);
    if (!type) return true;
    const nullish = TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void | TypeFlags.Any | TypeFlags.Unknown;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    return members.some((member) => !!(member.flags & (nullish | TypeFlags.TypeParameter)));
  }

  /** The type an expression has before narrowing: guards do not hold where the query starts. */
  protected declaredType(expression: Ast.Node): Sync.Type | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier) {
      const symbol = this.symbolAt(node);
      return symbol && this.checker.getTypeOfSymbol(symbol);
    }
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      const base = this.declaredType(access.expression);
      return base && this.facts.propertyType(this.checker.getNonNullableType(base), access.name.text);
    }
    if (node.kind === k.ElementAccessExpression) return undefined;
    return this.typeAt(node);
  }

  /** Classifies what a caller passes for one slot, in the caller's own root. */
  private classifyPassed(
    expression: Ast.Node,
    root: RootIR,
    timely: boolean,
    context?: { when: string | undefined; unsure: boolean; unmodeled: boolean; before?: Ast.Node[] },
  ): PassedValue | undefined {
    const node = this.skipOuter(expression);
    const literal = this.literalOf(node);
    if (literal) return literal.value === undefined ? undefined : { kind: 'literal', value: literal.value };
    if (root.kind === 'operation') {
      // Before `canHoist`, which rules out reassigned bindings too but says less.
      if (this.reassignedBinding(node) || this.writtenAfter(node, this.operationMeta.get(root)!, 'argument')) return this.unknownPassed('written', node);
      if (!this.canHoist(node, root)) return { ...this.unknownPassed('late', node), from: this.lateFrom(node) };
      // A value that can throw other than on a missing object only runs where its guards hold.
      const otherwise = this.throwsOtherwise(node);
      const total = this.totalText(node, new Set(), true);
      if (total === undefined || (otherwise && (!context || context.unsure || context.unmodeled || this.throwingCallIn(context.before ?? [])))) {
        return this.unknownPassed('throws', node);
      }
      const expr = otherwise && context?.when ? `${context.when} ? ${/^[\w$.?]+$/.test(total) ? total : `(${total})`} : undefined` : total;
      const text = this.text(node);
      const plain = this.hoistText(node);
      const hint = /^[\w$.]+$/.test(text) ? text.split('.').pop() : undefined;
      let when = context?.when;
      // A value that may be missing where the query starts although no guard on the way
      // says so was narrowed by something else (an early exit): it is only used where
      // it is there.
      if (when === undefined && !context?.unsure && (expr !== plain || this.mayBeNullish(node))) {
        when = `${/^[\w$.?]+$/.test(expr) ? expr : `(${expr})`} != null`;
      }
      return { kind: 'hoist', expr, hint, timely, when, unsure: context?.unsure ?? false };
    }
    const fn = this.fragmentFns.get(root);
    const param = fn && this.slotOf(node, fn);
    if (!param) {
      // A value every query can compute for itself, as when the child reads it (but a context, which a definition cannot read):
      // in a reader of a live query, a signal's value, which the live query computes where it runs, as for a field it reads directly.
      const definition = this.definitionConsumers.has(root) ? this.consumers.get(root) : undefined;
      const ambient = this.ambientOf(node);
      if (ambient && !('fail' in ambient) && !(definition !== undefined && ambient.contexts.length)) {
        // A write before it here is reported at the write; the value still binds the argument.
        this.ambientWritten(node, root as FragmentIR);
        return { kind: 'ambient', value: this.ambientSource(root as FragmentIR, ambient, node, this.variableHint(node, [])) };
      }
      // Anything else read in a live query's reader: only what the live query can compute where it runs is known.
      const live = this.liveReaders.get(root as FragmentIR);
      if (live) return { ...this.unknownPassed('local', node), live } as PassedValue;
      // An object literal written here (`options={{ size: CFG.size }}`): each member, followed into the child's destructuring.
      const object = this.passedObject(node, root, timely, context);
      if (object) return object;
      // Read from what a definition returns: its query starts with the definition's argument and nothing else.
      if (definition !== undefined) return { ...this.unknownPassed('definition', node), definition };
      // Computed from this function's own props (`n={count + 1}`): computed again by whoever spreads it.
      const over = fn ? this.computedOver(fn, node) : undefined;
      if (over && 'computed' in over) return { kind: 'computed', computed: over.computed, timely };
      const part = this.unknownPart(node, fn);
      const startsIn = this.callConsumers.has(root as FragmentIR) ? this.consumers.get(root as FragmentIR) : undefined;
      return { ...this.unknownPassed('local', node), ...(part ? { part } : {}), ...(startsIn ? { startsIn } : {}) };
    }
    const slot: ArgSlot = { index: param.index, path: param.path };
    return { kind: 'slot', slot, label: this.slotLabel(param), defaults: this.defaultsOf(node, param), timely };
  }

  /**
   * An object literal passed in a fragment root, as its members (see `PassedValue`), when
   * each has a plain name and none is a spread, a method or an accessor.
   */
  private passedObject(
    node: Ast.Node,
    root: RootIR,
    timely: boolean,
    context: Parameters<ModuleAnalysis['classifyPassed']>[3],
  ): PassedValue | undefined {
    const k = this.kind;
    if (node.kind !== k.ObjectLiteralExpression) return undefined;
    const members: [string, PassedValue][] = [];
    for (const property of (node as Ast.ObjectLiteralExpression).properties) {
      if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return undefined;
      const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
      if (name === undefined) return undefined;
      const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : (property as Ast.ShorthandPropertyAssignment).name;
      const passed = this.classifyPassed(value, root, timely, context);
      const at = members.findIndex(([other]) => other === name);
      if (at >= 0) members.splice(at, 1);
      // `undefined`: as if the member were left out.
      if (passed) members.push([name, passed]);
    }
    return { kind: 'object', members, text: this.text(node), start: node.getStart(this.sourceFile), end: node.end };
  }

  /**
   * What a call passes for each parameter slot of the callee that is not schema data,
   * classified in the root the spread lands in. Linking matches these against the
   * arguments the callee's fragments turn out to have.
   */
  protected passedValues(node: CallLike, entry: Entry, root: RootIR): PassedValues {
    const cacheKey = `${keyOf(node)}@${root.kind}:${root.name}`;
    const cached = this.passedCache.get(cacheKey);
    if (cached) return cached;
    const k = this.kind;
    const values = new Map<string, PassedValue>();
    const literal = new Set<number>();
    const open = new Set<number>();
    let restFrom: number | undefined;
    const timely = this.isTimely(node, root);
    const context = root.kind === 'operation' ? this.hoistContext(node, root) : undefined;
    const isSchemaSlot = (index: number, name?: string) =>
      entry.slots.some((slot) =>
        slot.index === index && (name === undefined ? !slot.path.length : slot.path.length === 1 && slot.path[0] === name));

    // Properties of an object: JSX attributes or an object literal argument, in order,
    // the later winning as in JavaScript. A spread, or a computed key the compiler
    // cannot name, may override any property before it and supply any not listed.
    const properties = (index: number, list: readonly Ast.Node[], read: (property: Ast.Node) => PropertyEntry | undefined) => {
      literal.add(index);
      const entries = list.map(read);
      this.prefetchTypes(entries.flatMap((entry) => (entry?.kind === 'property' && entry.value ? [this.skipOuter(entry.value)] : [])));
      // Names listed so far, and where: a later override is reported at the property.
      const listed = new Map<string, Ast.Node>();
      entries.forEach((entry, position) => {
        if (!entry) return;
        const node = list[position]!;
        if (entry.kind === 'spread') {
          open.add(index);
          const reason = node.kind === k.SpreadAssignment || node.kind === k.JsxSpreadAttribute ? 'spread' : 'computed';
          for (const [name, at] of listed) {
            // Points at the property overridden; a computed key's message quotes the key.
            const unknown = this.unknownPassed(reason, at) as Extract<PassedValue, { kind: 'unknown' }>;
            values.set(passedValueKey(index, name), reason === 'computed' ? { ...unknown, text: this.text(node) } : { ...unknown, fix: this.moveAfterFix(name, at, node, list) });
          }
          return;
        }
        const names = entry.kind === 'property' ? [entry.name] : entry.names;
        for (const name of names) {
          if (isSchemaSlot(index, name)) continue;
          listed.set(name, node);
          const key = passedValueKey(index, name);
          if (entry.kind === 'computed') values.set(key, this.unknownPassed('computed', node));
          else if (!entry.value) values.set(key, { kind: 'literal', value: true });
          else {
            const value = this.classifyPassed(entry.value, root, timely, context);
            if (value) values.set(key, value);
            else values.delete(key);
          }
        }
      });
    };

    if (!this.isCallLike(node)) {
      properties(0, node.attributes.properties, (attribute) => {
        if (attribute.kind === k.JsxSpreadAttribute) return { kind: 'spread' };
        if (attribute.kind !== k.JsxAttribute) return undefined;
        const { name, initializer } = attribute as Ast.JsxAttribute;
        if (name.kind !== k.Identifier || (name as Ast.Identifier).text === 'key') return undefined;
        const text = (name as Ast.Identifier).text;
        if (initializer && initializer.kind === k.JsxExpression) {
          const expression = (initializer as Ast.JsxExpression).expression;
          return expression ? { kind: 'property', name: text, value: expression } : undefined;
        }
        // A bare attribute is `true`; `attr="text"` is a string literal.
        return { kind: 'property', name: text, value: initializer };
      });
      // Children are a prop too, but not one the compiler can see as a value.
      const element = node.parent as Ast.JsxElement;
      if (node.kind === k.JsxOpeningElement && element.children.length && !isSchemaSlot(0, 'children')) {
        values.set(passedValueKey(0, 'children'), this.unknownPassed('local', element));
      }
    } else {
      const args = node.arguments ?? [];
      this.prefetchTypes(args.map((arg) => this.skipOuter(arg)));
      for (let index = 0; index < args.length; index++) {
        const arg = args[index]!;
        if (arg.kind === k.SpreadElement) {
          restFrom = index;
          break;
        }
        if (isSchemaSlot(index)) continue;
        const value = this.classifyPassed(arg, root, timely, context);
        if (value) values.set(passedValueKey(index), value);
        const object = this.skipOuter(arg);
        if (object.kind !== k.ObjectLiteralExpression) continue;
        properties(index, (object as Ast.ObjectLiteralExpression).properties, (property) => {
          if (property.kind === k.SpreadAssignment) return { kind: 'spread' };
          const key = (property as Ast.PropertyAssignment).name;
          let name = this.nameOfProperty(key);
          if (name === undefined && key && key.kind === k.ComputedPropertyName) {
            const names = this.computedNames((key as Ast.ComputedPropertyName).expression);
            if (!names) return { kind: 'spread' };
            if (names.length !== 1) return { kind: 'computed', names };
            name = names[0]!;
          }
          if (name === undefined) return { kind: 'spread' };
          if (property.kind === k.PropertyAssignment) return { kind: 'property', name, value: (property as Ast.PropertyAssignment).initializer };
          if (property.kind === k.ShorthandPropertyAssignment) {
            return { kind: 'property', name, value: (property as Ast.ShorthandPropertyAssignment).name };
          }
          return { kind: 'property', name, value: property }; // a method or accessor: never a literal, so unknown
        });
      }
    }

    const clones = this.isCallLike(node) || this.staysAsWritten(node) ? undefined : this.host.clonedProps();
    for (const name of clones?.names ?? []) {
      if (!isSchemaSlot(0, name)) values.set(passedValueKey(0, name), { ...this.unknownPassed('cloned', node), text: this.cloneText(clones!.at.get(name)!) });
    }
    if (clones?.any) for (const [key, value] of values) if (value.kind !== 'unknown') values.set(key, { ...this.unknownPassed('cloned', node), text: this.cloneText(clones.any) });
    const passed: PassedValues = { values, literal, open, restFrom, ...(clones?.any ? { cloned: { text: this.cloneText(clones.any) } } : {}) };
    this.passedCache.set(cacheKey, passed);
    return passed;
  }

  private cloneText(call: Ast.Node): string {
    return `cloneElement() at ${this.host.position(call)}`;
  }

  /**
   * Whether an element is rendered with the props written on it: it is a child of a DOM element or a fragment, or what a
   * component returns, so only React holds it. Any other may reach a `cloneElement()`: passed to one, handed to a component
   * as a prop or a child (`<Tabs><Tab todo={todo} /></Tabs>`), kept in a variable, returned by a helper.
   */
  private staysAsWritten(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): boolean {
    const k = this.kind;
    let at: Ast.Node = node.kind === k.JsxOpeningElement ? node.parent : node;
    for (;;) {
      const parent: Ast.Node | undefined = at.parent;
      if (!parent) return false;
      switch (parent.kind) {
        case k.ParenthesizedExpression:
        case k.AsExpression:
        case k.SatisfiesExpression:
        case k.NonNullExpression:
        case k.ConditionalExpression:
        case k.JsxExpression:
        case k.ArrayLiteralExpression:
          at = parent;
          continue;
        case k.BinaryExpression: {
          const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
          if (operator !== k.AmpersandAmpersandToken && operator !== k.BarBarToken && operator !== k.QuestionQuestionToken) return false;
          at = parent;
          continue;
        }
        case k.JsxFragment:
          return true;
        case k.JsxElement:
          return /^[a-z]|-/.test(this.text((parent as Ast.JsxElement).openingElement.tagName));
        case k.ReturnStatement:
        case k.ArrowFunction: {
          let fn: Ast.Node | undefined = parent;
          while (fn && !this.isFunctionBoundary(fn)) fn = fn.parent;
          if (!fn) return false;
          if (this.isArrayCallback(fn)) {
            at = fn.parent;
            continue;
          }
          const name = (fn as Ast.FunctionDeclaration).name ?? (fn.parent.kind === k.VariableDeclaration ? (fn.parent as Ast.VariableDeclaration).name : undefined);
          return !!name && /^[A-Z]/.test(this.text(name));
        }
        default:
          return false;
      }
    }
  }

  /** Whether a computed key may be `name`: its type allows it (a literal, a union of them), or any name. */
  protected mayBeKey(key: Ast.Node, name: string): boolean {
    const literal = this.literalKey(key);
    if (literal !== undefined) return literal === name;
    return this.computedNames(key)?.includes(name) ?? true;
  }

  /**
   * The property names a computed key can evaluate to, from its type: one for a
   * literal (`['n']`), several for a union of literals; undefined when it can be any.
   */
  protected computedNames(expression: Ast.Node): string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(this.skipOuter(expression));
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const names: string[] = [];
    for (const member of members) {
      if (member.flags & TypeFlags.StringLiteral) names.push((member as Sync.StringLiteralType).value);
      else if (member.flags & TypeFlags.NumberLiteral) names.push(String((member as Sync.NumberLiteralType).value));
      else return undefined;
    }
    return names.length ? names : undefined;
  }
}
