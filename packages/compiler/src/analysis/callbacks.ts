/**
 * Layer 22 of the chain listed at the top of analyze.ts, the section "Callbacks: functions
 * handed to project code that calls them with schema data" of a module's analysis: functions
 * handed to project code that calls them with schema data: parameter paths, registries, the
 * functions a value may be, member implementations and writes. What it calls further up the
 * chain is declared as abstract members in the layers below, or here when no other layer calls
 * it.
 */
import { getNamedType, getNullableType, isCompositeType, isListType, type GraphQLField } from 'graphql';
import { basename } from 'node:path';
import type { ClonedProps, Entry, FixtureSite, Member, Passed, Slot } from './analysis-results.ts';
import { ANY_FIELD } from './analysis-types.ts';
import type { CalleeTarget, CallLike, FnNode, GetterReader, Input, ParamPath, PropertyValues, SinkContext, Target, Value } from './analysis-types.ts';
import { mergeFeedOrigins, readableWithout } from './analyze-functions.ts';
import { ANY_MEMBER, ASSERTION_PACKAGES, BUILTIN_WRITES, CALLS_DEEP, CLONE, CYCLE, DEFAULT_KEY_NAMES, ELEMENT, ELEMENT_PARAMETERS, EMPTY, FOLLOWING, MAX_CALLBACK_HOPS, PROTOTYPE, RENDER_HOOKS, REPORTED } from './analyze-tables.ts';
import type { Ast, Sync } from '../checker/backend.ts';
import { isExternalPath, isLanguageLibPath } from './builtins.ts';
import { childColumns } from './children-columns.ts';
import { START_PAGES } from '../schema/codegen.ts';
import { codes, type Diagnostic, type RecipeId } from '../diagnostics/diagnostics.ts';
import type { FeedOrigin } from '../ir.ts';
import { loadedBy, loaderArgument, loadsModule, replacedBy, type Loaded } from '../project/loader.ts';
import { keyOf, same } from '../shared/node-keys.ts';
import { ownPackageOf } from '../shared/own-packages.ts';
import { PackageForms } from './package-forms.ts';
import { framed, type Lazy } from '../checker/text-reads.ts';

/** A path as lodash reads it, its brackets as segments: `list[0].text` is `list.0.text`, `row['text']` is `row.text`. */
function pathText(text: string): string {
  return text.replace(/\[(\d+)\]/g, '.$1').replace(/\[(['"])(.*?)\1\]/g, '.$2').replace(/^\./, '');
}

/**
 * Whether what a copy of schema data writes as a field may be other data than that field of the data copied: not for a copy
 * of the field itself (`{ ...todo, author: { ...todo.author, name } }`), which holds what is read of it.
 */
function holdsOther(value: Value, copied: Target, name: string): boolean {
  if (value.why || value.param) return true;
  const own = [...copied.set.fields.values()].filter((field) => field.name === name).map((field) => field.set);
  return value.targets.some((target) => target.written || !own.includes(target.set));
}

export abstract class Callbacks extends PackageForms {
  /** What `libraryCopy` found of a call, once. */
  private readonly copies = new Map<string, readonly string[] | 'unrelated' | undefined>();
  /** Fixtures passed to fragment parameters (see `FixtureSite`). */
  readonly fixtures: FixtureSite[] = [];
  /**
   * Of `feeds`, the modules this one passes functions to that they call with schema data
   * (`<Row onSelect={pick} />`): their fragments spread what those functions read, whatever
   * this module's own fragments hold (see scope.ts).
   */
  readonly callbackFeeds = new Set<string>();
  /** Members this module writes, by name (see `membersNamed`). */
  private members: Map<string, Member[]> | undefined;
  private readonly computedWrites: Member[] = [];
  /** The names this module calls `cloneElement` by (`import { cloneElement as clone }`). */
  private readonly clones = new Set([CLONE]);
  private cloned: ClonedProps | undefined;
  /** What `memberImplementations` found for a callee. */
  private implementations = new Map<string, Passed | undefined>();
  /** Where `sayAlsoHolds` reported a copy. */
  private readonly saidAlsoHolds = new Set<number>();

  // What only this section calls in the rest of the analysis (the rest is declared in the layers below).
  /** Where code of this module writes into a `const` list or object, or into its items: an assignment, update or `delete` on a path from it (`cells.done = ...`), a method that adds to it, a built-in that changes its argument, or a second name for it that is assigned (followed through `const` names). Unlike `listWrite`, a use the compiler does not recognise as a read (handing it on in an object, returning it) is no write: for what a property of it holds (`propertyValues`), where what is handed on is checked where it lands. With `own`, not a member written right on one of its names or a built-in's write onto it (`r.render = f`, `Object.setPrototypeOf(r, P)`): what `writtenMembers` follows for the binding (in `FragmentSpreads`). */
  protected abstract mayBeOtherModule(receiver: Ast.Node, name: string): boolean;
  protected abstract assignedWrite(variable: Ast.VariableDeclaration, own?: boolean): Ast.Node | undefined;
  /** Why a list or object of functions is not followed: where it is changed, or handed on where the compiler does not follow it (see `unreadUse`) (in `FragmentSpreads`). */
  protected abstract changedAt(name: string, writer: Ast.Node, items: boolean): string;
  /** The entries of a `const` Map of the project written out (`new Map([['text', renderText], ...])`) that only reads use (`get`, `has`, `size`, what lists its entries, iterating it: `for…of`, a spread, `Array.from`), here or, exported, in every module that can name it: each pair as written, with its key when that is a literal. `unknown` (with why) for one changed, handed on or not written out; undefined for anything that is no such `const` (in `FragmentSpreads`). */
  protected abstract constMapEntries(receiver: Ast.Node): { pairs: { pair: Ast.Node; key: string | undefined; parts: readonly Ast.Node[] }[] } | PropertyValues | undefined;
  /** For `libraryKeys`: whether a function declaration of the project with a body, given by name at a prop or a member of an object argument (`rowComponent={TextRow}`), is followed where it is given (`spreadHandedByName`): the package's type hands each of its reads of the data (its fragment's slots) the data given beside it, or, with no read of the data, its first parameter takes what the package is given. Then what it reads is selected there, and nothing else is needed (in `FragmentSpreads`). */
  protected abstract followedByName(node: CallLike, value: Ast.Node, fn: FnNode): boolean;
  /** The list or object literal a `const` of another module of the project holds, whether or not code changes or hands it on (in `FragmentSpreads`). */
  protected abstract importedLiteral(declaration: Ast.Node): Ast.Node | undefined;
  /** Whether a declaration is of a function or member named `useAction` (in `FragmentSpreads`). */
  protected abstract isActionRun(declaration: Ast.Node | undefined): boolean;
  /** Whether a value may hand out items when iterated, other than a string: a Map, a Set, an iterator, a generator, anything with `[Symbol.iterator]` (in `FragmentSpreads`). */
  protected abstract isIterable(node: Ast.Node): boolean;
  /** A call of the runtime's `useAction`, imported from the generated module or from the runtime itself. It is recognised by its symbol: what `run` resolves to is what the function given returns, so reads of it select fields like reads of that value (in `FragmentSpreads`). */
  protected abstract isUseAction(call: Ast.CallExpression): boolean;
  /** The `<Later>` element a JSX element is rendered inside of while the same function renders (through callbacks of array methods, which run right away): what it spreads is a part (in `FragmentSpreads`). */
  protected abstract laterAround(node: Ast.Node): Ast.JsxElement | undefined;
  /** Whether a parameter typed `own`, handed `given`, types loose (`unknown`, `object`) a place where the data sits below the top: a member, a tuple's element, a list's item (`{ todo: unknown }`, `readonly [unknown, number]`, `unknown[]`) (in `FragmentSpreads`). */
  protected abstract looseAt(given: Sync.Type, own: Sync.Type, depth: number): boolean;
  /** What any property of an object may hold: each property its type has, as `propertyValues` finds it (in `FragmentSpreads`). */
  protected abstract objectValues(object: Ast.Node, depth: number): PropertyValues;
  /** The values an expression may pick out of a list or an object written out in the project: `columns[i]` (any element), `cellByKey[key]` (each property its key may name), `columns.find(...)`, `columns.at(-1)`, `config.columns`. Undefined when it picks nothing such (in `FragmentSpreads`). */
  protected abstract pickedValues(node: Ast.Node, depth: number): PropertyValues | undefined;
  /** For `followHanded`: what a parameter typed `own` reads of rows that hold the data in members, walked down the row's type and the parameter's together to where the data sits (`[{ todo }].map(fn)` with `fn(box: { todo: { text: string } })` reads text; `{ todo: Todo }` is its fragment there; `{ todo: unknown }` cast inside reads what the cast names) (in `FragmentSpreads`). */
  protected abstract selectHanded(node: CallLike, rows: readonly Target[], handed: Sync.Type, own: Sync.Type, fn: FnNode, entry: Entry | undefined, index: number, path: readonly string[], expression: Ast.Node, depth: number): void;
  /** The component a higher-order component of the project wraps, when the call is one that renders it with the same props: `withLogging(Item)` where `withLogging(Inner)` returns a function `(props) => ... <Inner {...props} /> ...` that uses `props` for nothing else. It then stands for the component itself, fragments included (in `FragmentSpreads`). */
  protected abstract transparentlyWrapped(call: Ast.CallExpression): Ast.Node | undefined;
  /** `Titled` held in `const Titled = withTitle(Item)`, where `Item` gets fragments: a higher-order component the compiler does not see through, for messages (in `FragmentSpreads`). */
  protected abstract wrapperOf(expression: Ast.Node): { call: string; wrapped: string } | undefined;
  /** Whether a call of the project may write into what it is passed at `index`: a function it runs writes through that parameter (`held.read = ...`), or it runs a value the compiler cannot follow to each function. Not a library's (in `FragmentSpreads`). */
  protected abstract writesThrough(call: Ast.CallExpression | Ast.NewExpression, index: number): boolean;

  // ---------------------------------------------------------------------------
  // Callbacks: functions handed to project code that calls them with schema data
  // ---------------------------------------------------------------------------

  /**
   * The parameter of the function around an expression that it is, as a path: a
   * parameter, `props.onSelect`, `onSelect` destructured from props, or a `const` holding
   * one (`const { onSelect } = props`, `useCallback(onSelect, [onSelect])`). Syntax only,
   * so it works in functions without fragments too.
   */
  protected paramPathOf(expression: Ast.Node, depth = 0): ParamPath | undefined {
    const k = this.kind;
    if (depth > 8) return undefined;
    const node = this.skipOuter(expression);
    if (node.kind === k.PropertyAccessExpression) {
      const access = node as Ast.PropertyAccessExpression;
      const base = this.paramPathOf(access.expression, depth + 1);
      return base && { ...base, path: [...base.path, access.name.text] };
    }
    if (node.kind === k.ElementAccessExpression) {
      // `options['onDone']`: a literal key is a name like any other; `columns[i]`, any element.
      const access = node as Ast.ElementAccessExpression;
      const key = this.literalKey(access.argumentExpression);
      const segment = key ?? (this.isListValue(access.expression) ? ELEMENT : undefined);
      const base = segment === undefined ? undefined : this.paramPathOf(access.expression, depth + 1);
      return base && { ...base, path: [...base.path, segment!] };
    }
    if (node.kind === k.CallExpression) {
      const call = node as Ast.CallExpression;
      const passed = call.arguments[0];
      return passed && this.hookName(this.skipOuter(call.expression)) === 'useCallback' ? this.paramPathOf(passed, depth + 1) : undefined;
    }
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    return this.paramPathAt(declaration, depth + 1);
  }

  /**
   * The parameter of `fn` (and the names below it) an expression reads: as `paramPathOf`,
   * and also for a constructor, whose parameters `paramPathOf` does not know
   * (`constructor(callback) { callback(); }`).
   */
  protected ownParamPath(expression: Ast.Node, fn: FnNode): { index: number; path: readonly string[] } | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    const param = node.kind === k.ElementAccessExpression ? this.elementParamPath(node as Ast.ElementAccessExpression) : this.paramPathOf(node);
    if (param) return same(param.fn, fn) ? { index: param.index, path: param.path } : undefined;
    if ((fn as Ast.Node).kind !== k.Constructor) return undefined;
    const path: string[] = [];
    let base = node;
    while (base.kind === k.PropertyAccessExpression || base.kind === k.ElementAccessExpression) {
      const name = base.kind === k.PropertyAccessExpression ? (base as Ast.PropertyAccessExpression).name.text : this.literalKey((base as Ast.ElementAccessExpression).argumentExpression);
      if (name === undefined) return undefined;
      path.unshift(name);
      base = this.skipOuter((base as Ast.PropertyAccessExpression).expression);
    }
    if (base.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(base);
    if (declaration?.kind !== k.Parameter || !same(declaration.parent, fn) || (declaration as Ast.ParameterDeclaration).dotDotDotToken) return undefined;
    if ((declaration as Ast.ParameterDeclaration).name.kind !== k.Identifier) return undefined;
    return { index: fn.parameters.indexOf(declaration as Ast.ParameterDeclaration), path };
  }

  /** `options['onDone']`: a literal key on a parameter path. */
  private elementParamPath(access: Ast.ElementAccessExpression): ParamPath | undefined {
    const key = this.literalKey(access.argumentExpression);
    const base = key === undefined ? undefined : this.paramPathOf(access.expression);
    return base && { ...base, path: [...base.path, key!] };
  }

  private paramPathAt(declaration: Ast.Node, depth: number): ParamPath | undefined {
    const k = this.kind;
    if (depth > 8) return undefined;
    if (declaration.kind === k.Parameter) {
      const fn = declaration.parent;
      if (!this.isFnNode(fn) || (declaration as Ast.ParameterDeclaration).dotDotDotToken) return undefined;
      const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
      if (index < 0) return undefined;
      // `columns.map((column) => ...)`: an element of the list, when the list is a parameter path.
      return this.elementOfParam(fn, index, depth) ?? { fn, index, path: [] };
    }
    if (declaration.kind === k.VariableDeclaration && declaration.parent?.kind === k.VariableDeclarationList &&
        declaration.parent.parent?.kind === k.ForOfStatement && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
      // `for (const column of columns)`
      const loop = declaration.parent.parent as Ast.ForOfStatement;
      if (!this.isListValue(loop.expression)) return undefined;
      const base = this.paramPathOf(loop.expression, depth + 1);
      return base && { ...base, path: [...base.path, ELEMENT] };
    }
    if (declaration.kind === k.VariableDeclaration) {
      const variable = declaration as Ast.VariableDeclaration;
      if (!variable.initializer || !this.isConstName(variable.name)) return undefined;
      return this.paramPathOf(variable.initializer, depth + 1);
    }
    if (declaration.kind !== k.BindingElement || declaration.parent.kind !== k.ObjectBindingPattern) return undefined;
    const element = declaration as Ast.BindingElement;
    // `...rest` is the same object, less some properties.
    const segment = element.dotDotDotToken ? undefined : this.nameOfProperty(element.propertyName ?? element.name);
    if (!element.dotDotDotToken && segment === undefined) return undefined;
    const base = this.paramPathAt(element.parent.parent, depth + 1);
    return base && (segment === undefined ? base : { ...base, path: [...base.path, segment] });
  }

  /** For a callback of an array method on a parameter path (`props.columns.map((column) => ...)`), the element its parameter gets. */
  private elementOfParam(fn: FnNode, index: number, depth: number): ParamPath | undefined {
    if (!this.isFunctionLiteral(fn)) return undefined;
    let holder: Ast.Node = fn;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const call = holder.parent;
    if (call?.kind !== this.kind.CallExpression || !same((call as Ast.CallExpression).arguments[0], holder)) return undefined;
    const member = this.calleeMember((call as Ast.CallExpression).expression);
    if (!member?.name || !Object.hasOwn(ELEMENT_PARAMETERS, member.name) || !ELEMENT_PARAMETERS[member.name]!.includes(index) ||
        !this.isListValue(member.receiver)) return undefined;
    const base = this.paramPathOf(member.receiver, depth + 1);
    return base && { ...base, path: [...base.path, ELEMENT] };
  }

  /**
   * The parameters of a function type that take schema data of fixed types
   * (`(todo: Todo) => void`, `(info: { item: Todo }) => ...`): what a function passed for
   * it reads of them can only be known from its own code. Parameters typed generically
   * (`(item: T) => ...`) or only structurally (`Pick<Todo, 'id'>`) are not among them.
   */
  /**
   * The components a const of an enclosing function or the module holds, by name, found among the statements (for a
   * message): `const Alias = Row` holds Row; `const Row = rows[density] ?? Compact` the components of `rows` written out and
   * Compact. Undefined when `name` is not such a const.
   */
  private heldComponents(name: string, from: Ast.Node): { text: string; names: string[] } | undefined {
    const k = this.kind;
    const constIn = (statements: readonly Ast.Statement[], wanted: string): Ast.Expression | undefined => {
      for (const statement of statements) {
        if (statement.kind !== k.VariableStatement) continue;
        const declarationList = (statement as Ast.VariableStatement).declarationList;
        if (!(declarationList.flags & this.host.backend.ast.NodeFlags.Const)) continue;
        for (const declaration of declarationList.declarations) {
          if (declaration.name.kind === k.Identifier && this.text(declaration.name) === wanted) return declaration.initializer;
        }
      }
      return undefined;
    };
    let initializer: Ast.Expression | undefined;
    for (let scope: Ast.Node | undefined = from.parent; scope && !initializer; scope = scope.parent) {
      if (scope.kind === k.Block || scope.kind === k.SourceFile) initializer = constIn((scope as Ast.Block).statements, name);
    }
    if (!initializer) return undefined;
    const value = this.skipOuter(initializer);
    if (value.kind === k.ArrowFunction || value.kind === k.FunctionExpression || value.kind === k.CallExpression) return undefined;
    const names = new Set<string>();
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.Identifier) {
        const text = this.text(node);
        if (/^[A-Z]/.test(text)) names.add(text);
        // An object of the module written out (`rows` of `rows[density]`): the components it holds.
        const object = constIn(this.sourceFile.statements, text);
        if (object && this.skipOuter(object).kind === k.ObjectLiteralExpression) {
          for (const property of (this.skipOuter(object) as Ast.ObjectLiteralExpression).properties) {
            const held = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
              : property.kind === k.ShorthandPropertyAssignment ? property.name : undefined;
            if (held?.kind === k.Identifier && /^[A-Z]/.test(this.text(held))) names.add(this.text(held));
          }
        }
        return;
      }
      // Not the key of a read by key, nor a property name.
      if (node.kind === k.ElementAccessExpression) return visit((node as Ast.ElementAccessExpression).expression);
      if (node.kind === k.PropertyAccessExpression) return visit((node as Ast.PropertyAccessExpression).expression);
      node.forEachChild(visit);
    };
    visit(value);
    return { text: this.shortText(initializer), names: [...names] };
  }

  /** `Pick<Todo, 'id' | 'text'>` of the data a function of this type is called with, for messages. */
  private pickOf(declared: Sync.Type): string {
    const callable = this.withoutNullish(this.constraintOf(declared));
    const index = this.fixedDataParameters(declared)[0];
    const signature = index === undefined ? undefined : this.facts.callSignaturesOf(callable)[0];
    const typename = signature ? this.facts.carried(this.facts.parameterType(signature, index!))[0] : undefined;
    return typename ? `Pick<${typename}, ${this.unseenFields().map((field) => `'${field}'`).join(' | ')}>` : 'a type with the fields it reads';
  }

  /**
   * A function picked by a key from a const of this module holding an object written out (`handlers[kind]!`), found by its
   * name among the module's statements (for a message), with whether the const has a type of its own (`Record<string, ...>`).
   */
  private pickedFromWritten(node: Ast.Node): { object: string; key: string; typed: boolean } | undefined {
    const k = this.kind;
    let inner = node;
    while (inner.kind === k.NonNullExpression || inner.kind === k.ParenthesizedExpression) inner = (inner as Ast.NonNullExpression).expression;
    if (inner.kind !== k.ElementAccessExpression) return undefined;
    const access = inner as Ast.ElementAccessExpression;
    const object = this.skipOuter(access.expression);
    if (object.kind !== k.Identifier) return undefined;
    const name = this.text(object);
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== k.VariableStatement) continue;
      const declarationList = (statement as Ast.VariableStatement).declarationList;
      if (!(declarationList.flags & this.host.backend.ast.NodeFlags.Const)) continue;
      for (const declaration of declarationList.declarations) {
        if (declaration.name.kind !== k.Identifier || this.text(declaration.name) !== name) continue;
        if (!declaration.initializer || this.skipOuter(declaration.initializer).kind !== k.ObjectLiteralExpression) return undefined;
        return { object: name, key: this.text(this.skipOuter(access.argumentExpression)), typed: !!declaration.type };
      }
    }
    return undefined;
  }

  protected fixedDataParameters(type: Sync.Type): readonly number[] {
    const { TypeFlags } = this.host.backend.sync;
    const callable = this.withoutNullish(this.constraintOf(type));
    if (!(callable.flags & (TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection)) || this.isLoose(callable)) return [];
    const out = new Set<number>();
    for (const signature of this.facts.callSignaturesOf(callable)) {
      signature.parameters.forEach((_, index) => {
        const expected = this.facts.parameterType(signature, index);
        if (this.isGenericData(expected) || this.isLoose(expected)) return;
        if (this.facts.carried(expected).length || this.recordSlots(expected).length) out.add(index);
      });
    }
    return [...out].sort((a, b) => a - b);
  }

  /**
   * A call of a function held in an item of a list that is no parameter, with schema data
   * of fixed types: `columns.map((column) => column.cell(todo))`, `for (const column of
   * columns) column.cell(todo)`, where `columns` is a `const` of this module or another
   * that holds a list written out. `list` is that list, `path` the way to the function
   * from it.
   */
  protected registryCall(node: CallLike): { list: Ast.Node; path: readonly string[]; fixed: readonly number[] } | undefined {
    const k = this.kind;
    if (node.kind !== k.CallExpression) return undefined;
    const callee = (node as Ast.CallExpression).expression;
    const names: string[] = [];
    let base = this.skipOuter(callee);
    while (base.kind === k.PropertyAccessExpression || base.kind === k.ElementAccessExpression) {
      const name = base.kind === k.PropertyAccessExpression
        ? (base as Ast.PropertyAccessExpression).name.text
        : this.literalKey((base as Ast.ElementAccessExpression).argumentExpression);
      if (name === undefined) return undefined;
      names.unshift(name);
      base = this.skipOuter((base as Ast.PropertyAccessExpression).expression);
    }
    if (!names.length || base.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(base);
    let list: Ast.Node | undefined;
    if (declaration?.kind === k.Parameter) {
      const fn = declaration.parent;
      if (!this.isFunctionLiteral(fn)) return undefined;
      const index = (fn as FnNode).parameters.findIndex((parameter) => same(parameter, declaration));
      let holder: Ast.Node = fn;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const call = holder.parent;
      if (call?.kind !== k.CallExpression || !same((call as Ast.CallExpression).arguments[0], holder)) return undefined;
      const member = this.calleeMember((call as Ast.CallExpression).expression);
      if (!member?.name || !Object.hasOwn(ELEMENT_PARAMETERS, member.name) || !ELEMENT_PARAMETERS[member.name]!.includes(index)) return undefined;
      list = member.receiver;
    } else if (declaration?.kind === k.VariableDeclaration && declaration.parent?.parent?.kind === k.ForOfStatement) {
      list = (declaration.parent.parent as Ast.ForOfStatement).expression;
    }
    if (!list || !this.isListValue(list) || this.paramPathOf(list)) return undefined;
    // Only a list the compiler can see the items of: a `const` of the project holding one written out.
    const held = this.skipOuter(list);
    const variable = held.kind === k.Identifier ? this.declarationOf(held) : undefined;
    if (variable?.kind !== k.VariableDeclaration) return undefined;
    const fixed = this.fixedDataParameters(this.typeAt(callee));
    return fixed.length ? { list, path: [ELEMENT, ...names], fixed } : undefined;
  }

  /** `registryCall`: the fragments of each function the list holds there are spread on what is passed, as `spreadBinders` does. */
  protected spreadRegistry(call: Ast.CallExpression, registry: { list: Ast.Node; path: readonly string[]; fixed: readonly number[] }): void {
    const found = this.functionsAlong(registry.list, registry.path);
    const fns = [...found.fns];
    let unknown = found.unknown;
    // `columns.map((c) => ({ ...c, id: c.title }))`: the functions of the list the callback is given.
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      fns.push(...binders.fns);
      unknown ??= binders.unknown;
    }
    if (unknown && !this.mayBeProjectFunction(call.expression)) unknown = undefined;
    if (unknown) {
      const list = this.text(registry.list);
      const held = this.skipOuter(registry.list);
      const declaration = held.kind === this.kind.Identifier ? this.declarationOf(held) : undefined;
      const writer = same(unknown, registry.list) && declaration?.kind === this.kind.VariableDeclaration
        ? this.host.listWriter(declaration as Ast.VariableDeclaration) : undefined;
      const why = writer
        ? this.changedAt(list, writer, true)
        : same(unknown, registry.list) ? `"${list}" is not a list written out that nothing adds to` : `"${this.text(unknown)}" in "${list}" may be any function`;
      this.report('error', codes.callbackUnbound, call.expression,
        `Cannot see which functions "${this.text(call.expression)}" may be: it is called with schema data, and what those functions read has to ` +
        `be added to the query, but ${why}. ` +
        (writer
          ? `Write every item where "${list}" is declared and have no module add to it or change its items (\`[...${list}, more]\` makes another list instead).`
          : `Make "${list}" a const of this project that holds a list written out (nothing adds to it), with functions written in it or declared in this project.`),
        { recipe: writer ? 'write-holder-out' : 'const-written-list' });
      return;
    }
    this.spreadFunctions(call, fns, registry.fixed);
  }

  /**
   * A call with schema data of fixed types of each function in `fns`, the functions its
   * callee may be: the fragments of each are spread on what is passed, as `spreadBinders`
   * does, and what the declared parameter types name structurally is selected.
   */
  private spreadFunctions(call: Ast.CallExpression, fns: readonly FnNode[], fixed: readonly number[]): void {
    this.spreadEach(call, fns, fixed);
    const signature = this.checker.getResolvedSignature(call);
    for (const index of fixed) {
      for (const arg of this.argumentsAt(call, index)) this.sink(arg, this.facts.parameterType(signature, index), undefined);
    }
  }

  /**
   * The functions an expression holds at a path below it (`[ELEMENT, 'cell']` of a list
   * of columns): those `callbacksIn` finds in each value `propertyValues` follows there,
   * an element for an index of a list (`const [first] = columns`), and the values of the
   * pairs `Object.entries(object)` makes (`[key, value]`).
   */
  protected functionsAlong(start: Ast.Node, path: readonly string[], followBound = false): Passed {
    const out: Passed = { fns: [], params: [] };
    const found = this.valuesAlong(start, path);
    for (const value of found.values) {
      let inner = this.callbacksIn(value);
      if (followBound && !inner.fns.length && !inner.params.length) {
        const bound = this.boundOf(value);
        // A getter can be bound or picked by destructuring. What it
        // returns still comes from the original function's body.
        inner = this.functionsCalled(bound?.fn ?? value);
      }
      out.fns.push(...inner.fns);
      out.params.push(...inner.params);
      out.unknown ??= inner.unknown;
    }
    out.params.push(...found.params);
    out.unknown ??= found.unknown;
    return out;
  }

  /** A callback stored on a local name before it is called. Follow writes to
   * the same holder, including through copies. Assignments may form cycles. */
  protected getterAliases(value: Ast.Node, target: CalleeTarget | undefined): ParamPath[] {
    const k = this.kind;
    const pending = new Set([value]);
    const params: ParamPath[] = [];
    for (const candidate of pending) {
      const member = candidate === value ? target : this.calleeTarget(candidate);
      if (member?.receiver) {
        this.addGetterWrites(member.receiver, member.text, pending);
        // A function literal or declaration has no initial properties. For a member
        // absent from its type, the assignments above are all it can have received here.
        if (!member.symbol && member.receiver.kind === k.Identifier) {
          const holder = this.declarationOf(this.calleeTarget(member.receiver)?.name ?? member.receiver);
          const initial = holder?.kind === k.VariableDeclaration && (holder as Ast.VariableDeclaration).initializer;
          if (holder?.kind === k.FunctionDeclaration || initial && this.isFunctionLiteral(this.skipOuter(initial))) continue;
        }
      }
      params.push(...this.functionsCalled(candidate, pending).params);
    }
    return params;
  }

  /** Assignments such as holder.load = load or Object.assign(holder, { load }).
   * A computed key can write the same property as a dot access. */
  private addGetterWrites(holder: Ast.Node, name: string | undefined, pending: Set<Ast.Node>): void {
    // A broad key can select any of the writes to this holder.
    const entries = this.membersNamed(name ?? '');
    const named = name === undefined ? [...this.members!.values()].flat() : entries;
    for (const entry of this.computedWrites.length ? [...named, ...this.computedWrites] : named) {
      if (!entry.value || !entry.local || !this.sameGetterHolder(holder, entry.holder)) continue;
      if (entry.builtin && !entry.builtin()) continue;
      if (name !== undefined && entry.member.kind === this.kind.ElementAccessExpression) {
        const key = (entry.member as Ast.ElementAccessExpression).argumentExpression;
        if (this.literalKey(key) === undefined && this.computedNames(key)?.includes(name) === false) continue;
      }
      pending.add(entry.value);
    }
  }

  /** Match the whole path back to a binding. A property declaration can be shared by two instances. */
  private sameGetterHolder(read: Ast.Node, written: Ast.Node): boolean {
    let seen: Set<Ast.Node> | undefined;
    for (;;) {
      if (read.kind === this.kind.ThisKeyword && written.kind === this.kind.ThisKeyword) return this.thisOwner(read) === this.thisOwner(written);
      const left = this.calleeTarget(read);
      const right = this.calleeTarget(written);
      if (!left || !right) return false;
      if (!left.receiver || !right.receiver) return !left.receiver && !right.receiver && !!left.symbol && left.symbol.id === right.symbol?.id;
      if (left.text !== right.text || seen?.has(read)) return false;
      (seen ??= new Set()).add(read);
      read = left.receiver;
      written = right.receiver;
    }
  }

  /** The getters this module passes, including a callback forwarded by another reader. */
  getterSources(reader: GetterReader, use: Pick<ParamPath, 'index' | 'path'>): FnNode[] {
    const owners: FnNode[] = [];
    for (const input of reader.inputs) {
      if (input.index !== use.index || input.name !== undefined && use.path[0] !== input.name) continue;
      const found = this.functionsAlong(input.expression, input.name === undefined ? use.path : use.path.slice(1), true);
      owners.push(...found.fns);
      for (const param of found.params) owners.push(...this.host.bindersOf(param.fn, param.index, param.path, true).fns);
    }
    return owners;
  }

  /** The values `functionsAlong` finds the functions of. */
  protected valuesAlong(start: Ast.Node, path: readonly string[], from = 0): PropertyValues {
    const k = this.kind;
    const out: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    const walk = (expression: Ast.Node, rest: readonly string[], depth: number): void => {
      if (!rest.length) {
        out.values.push(expression);
        return;
      }
      const node = this.skipOuter(expression);
      if (depth > 8) {
        out.unknown ??= node;
        return;
      }
      const [segment, ...after] = rest as [string, ...string[]];
      if (segment === ELEMENT && node.kind === k.CallExpression) {
        const call = node as Ast.CallExpression;
        const member = this.calleeMember(call.expression);
        if (member?.name === 'entries' && call.arguments.length === 1 && this.isGlobalObject(member.receiver, 'Object')) {
          // A pair: its key is a string; its value, or any of the two, a value of the object.
          const [index, ...below] = after;
          if (index === undefined || index === '0') return;
          const values = this.objectValues(call.arguments[0]!, depth + 1);
          for (const value of values.values) walk(value, below, depth + 1);
          for (const param of values.params) out.params.push({ ...param, path: [...param.path, ...below] });
          out.unknown ??= values.unknown;
          return;
        }
        if (member?.name === 'entries' && !call.arguments.length && this.isListValue(member.receiver)) {
          // `list.entries()`: `[index, item]`.
          const [index, ...below] = after;
          if (index === undefined || index === '0') return;
          const values = this.propertyValues(member.receiver, ELEMENT, depth + 1);
          for (const value of values.values) walk(value, below, depth + 1);
          for (const param of values.params) out.params.push({ ...param, path: [...param.path, ...below] });
          out.unknown ??= values.unknown;
          return;
        }
      }
      const name = segment !== ELEMENT && /^\d+$/.test(segment) && this.isListValue(node) ? ELEMENT : segment;
      const found = this.propertyValues(node, name, depth);
      // (The classes of `new C0()`, `new C1()`, ... in a list, in one round trip: see `classesOf`.)
      if (after.length && found.values.length > 1) {
        this.prefetchSymbols(found.values.map((value) => this.skipOuter(value)).filter((value) => value.kind === k.NewExpression)
          .map((value) => this.skipOuter((value as Ast.NewExpression).expression)));
      }
      for (const value of found.values) walk(value, after, depth + 1);
      for (const param of found.params) out.params.push({ ...param, path: [...param.path, ...after] });
      out.unknown ??= found.unknown;
    };
    walk(start, path, from);
    return out;
  }

  /**
   * Where a name bound by a pattern or a loop takes its value from: `cell` in
   * `({ cell }) => ...` (a parameter path, which `paramPathOf` gives for an object
   * pattern and this also for an array pattern, `([key, cell]) => ...`), in `for (const
   * { cell } of columns)` or `const [first] = columns` (an expression and the path below
   * it). Undefined for any other declaration.
   */
  protected bindingSource(declaration: Ast.Node | undefined): { param: ParamPath } | { expression: Ast.Node; path: readonly string[] } | undefined {
    const k = this.kind;
    const path: string[] = [];
    let at = declaration;
    while (at?.kind === k.BindingElement) {
      const element = at as Ast.BindingElement;
      const pattern = element.parent;
      if (pattern.kind === k.ObjectBindingPattern) {
        if (element.dotDotDotToken) return undefined;
        const name = this.nameOfProperty(element.propertyName ?? element.name);
        if (name === undefined) return undefined;
        path.unshift(name);
      } else {
        if (element.dotDotDotToken) return undefined;
        path.unshift(String((pattern as Ast.ArrayBindingPattern).elements.findIndex((other) => same(other, element))));
      }
      at = pattern.parent;
    }
    if (!at || !path.length && at.kind !== k.VariableDeclaration) return undefined;
    if (at.kind === k.Parameter) {
      const fn = at.parent;
      if (!this.isFnNode(fn) || (at as Ast.ParameterDeclaration).dotDotDotToken) return undefined;
      const index = fn.parameters.findIndex((parameter) => same(parameter, at));
      const base = this.elementOfParam(fn, index, 0) ?? { fn, index, path: [] };
      return { param: { ...base, path: [...base.path, ...path] } };
    }
    if (at.kind !== k.VariableDeclaration) return undefined;
    const variable = at as Ast.VariableDeclaration;
    if (variable.parent?.parent?.kind === k.ForOfStatement) return { expression: (variable.parent.parent as Ast.ForOfStatement).expression, path: [ELEMENT, ...path] };
    if (!path.length || !variable.initializer || !this.isConstName(variable.name)) return undefined;
    return { expression: variable.initializer, path };
  }

  /** The functions a callee may be: as `callbacksIn` finds them, and through `bindingSource` for a name bound by a pattern or a loop. */
  protected functionsCalled(callee: Ast.Node, writes?: Set<Ast.Node>): Passed {
    const node = this.skipOuter(callee);
    // The `run` of one of several actions (`const run = useEither(flag)`, a hook returning `flag ? remove : archive`).
    const actions = node.kind === this.kind.Identifier || node.kind === this.kind.PropertyAccessExpression ? this.actionsOf(node) : undefined;
    if (actions && actions.length > 1) return { fns: actions, params: [] };
    // A function read from a context (`const remove = useContext(Remove)`, `const { remove } = useContext(Actions)`, `actions.remove`): what its providers put there.
    const provided = this.providedFunctions(node);
    if (provided) return provided;
    if (node.kind === this.kind.Identifier && !this.paramPathOf(node) && !this.boundValues(this.declarationOf(node), 0)) {
      const source = this.bindingSource(this.declarationOf(node));
      if (source && 'param' in source) return { fns: [], params: [source.param] };
      if (source && writes) {
        const held = this.valuesAlong(source.expression, source.path);
        for (const item of held.values) writes.add(item);
        if (held.unknown) this.addGetterWrites(held.unknown, source.path.at(-1), writes);
        return { fns: [], params: held.params };
      }
      if (source) return this.functionsAlong(source.expression, source.path);
    }
    return this.callbacksIn(node, writes ? { fns: [], params: [], writes } : undefined);
  }

  /**
   * The functions a callee read from a context may be: what every provider of the context
   * puts in its value there (see `contextFunctions`). Undefined when the callee is not read
   * from a context the compiler finds by its name.
   */
  private providedFunctions(callee: Ast.Node): Passed | undefined {
    const k = this.kind;
    let source: { expression: Ast.Node; path: readonly string[] } | undefined;
    if (callee.kind === k.Identifier) {
      const declaration = this.declarationOf(callee);
      if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).name.kind === k.Identifier &&
          (declaration as Ast.VariableDeclaration).initializer && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
        source = { expression: (declaration as Ast.VariableDeclaration).initializer!, path: [] };
      } else {
        const bound = this.bindingSource(declaration);
        if (bound && 'expression' in bound) source = bound;
      }
    } else if (callee.kind === k.PropertyAccessExpression) {
      const receiver = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
      const name = (callee as Ast.PropertyAccessExpression).name.text;
      // `useContext(Actions).remove(todo)`
      if (receiver.kind === k.CallExpression) source = { expression: receiver, path: [name] };
      const declaration = receiver.kind === k.Identifier ? this.declarationOf(receiver) : undefined;
      if (declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
        source = { expression: (declaration as Ast.VariableDeclaration).initializer!, path: [name] };
      }
    }
    const read = source && this.skipOuter(source.expression);
    if (!read || read.kind !== k.CallExpression || source!.path.some((segment) => segment === ELEMENT)) return undefined;
    const context = this.contextReadAt(read);
    const declaration = context && this.declarationOf(context.named);
    if (!declaration || declaration.kind !== k.VariableDeclaration || !this.contextBinding(context.named)) return undefined;
    const found = this.host.contextFunctionsOf(declaration as Ast.VariableDeclaration, source!.path);
    return found.fns.length || found.params.length ? found : undefined;
  }

  /** Whether a function value may be one of the project's: its type has a signature declared in the project, or says nothing. */
  protected mayBeProjectFunction(expression: Ast.Node): boolean {
    const type = this.withoutNullish(this.typeAt(expression));
    if (this.isLoose(type)) return true;
    return this.facts.callSignaturesOf(type).some((signature) => !signature.declaration || !isExternalPath(signature.declaration.path));
  }

  /**
   * For `bindersOf`: what is passed for a parameter of a function literal that nothing
   * names, so that only the call it is handed to calls it. A list's iteration callback
   * gets the list's elements (`columns.map((column) => column.cell(todo))`,
   * `Object.values(cells).forEach((cell) => ...)`, `Array.from(list, fn)`), and the list
   * itself as its third parameter. A literal held in a `const` that nothing calls gets
   * nothing. Any other call (a library function: `new Promise((resolve) => ...)`; a
   * function or component of the project, which calls it with what the compiler does not
   * follow back here) gives it something unknown: whether that is an error is for the
   * call of what it gives (`spreadBinders`), by the type of its callee.
   */
  literalBinders(fn: FnNode, index: number, path: readonly string[]): Passed {
    const k = this.kind;
    let holder: Ast.Node = fn;
    while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
    const call = holder.parent;
    if (call?.kind === k.CallExpression) {
      // An immediately called function has no declaration to find references to.
      if (same((call as Ast.CallExpression).expression, holder)) return this.callbacksPassed(call as Ast.CallExpression, index, path, true);
      const at = (call as Ast.CallExpression).arguments.findIndex((arg) => same(arg, holder));
      const member = this.calleeMember((call as Ast.CallExpression).expression);
      // `fns.forEach((fn, key, map) => ...)` of a `const` Map written out: its values, its keys, itself.
      if (at === 0 && member?.name === 'forEach' && this.constMapEntries(member.receiver)) {
        if (index > 2) return { fns: [], params: [] };
        return this.functionsAlong(member.receiver, index === 2 ? path : [ELEMENT, index === 0 ? '1' : '0', ...path]);
      }
      if (at === 0 && member?.name && Object.hasOwn(ELEMENT_PARAMETERS, member.name) && this.isListValue(member.receiver)) {
        const element = ELEMENT_PARAMETERS[member.name]!;
        if (element.includes(index)) return this.functionsAlong(member.receiver, [ELEMENT, ...path]);
        // `(item, i, list) => ...`
        if (index === element[element.length - 1]! + 2) return this.functionsAlong(member.receiver, path);
        if (index === element[element.length - 1]! + 1) return { fns: [], params: [] };
      }
      if (at === 1 && index === 0 && member?.name === 'from' && this.isGlobalObject(member.receiver, 'Array')) {
        return this.functionsAlong((call as Ast.CallExpression).arguments[0]!, [ELEMENT, ...path]);
      }
    }
    let named: Ast.Node | undefined = call;
    while (named && (this.isWrapper(named) || named.kind === k.CallExpression)) named = named.parent;
    if (named?.kind === k.VariableDeclaration) return { fns: [], params: [] };
    return { fns: [], params: [], unknown: fn };
  }

  /**
   * For what a call returns (`resolveCall`): every function a callee that does not name its function may be (see
   * `typeOnlyCallee`), with `unknown` where the compiler cannot follow it to each one. Undefined for a callee that
   * names its function.
   */
  protected valueCallees(call: Ast.CallExpression): { fns: readonly FnNode[]; unknown?: Ast.Node } | undefined {
    const flagged = this.typeOnlyCallee(call);
    if (flagged) {
      // (Where following finds no function at all, `R['useBracket']` of a namespace, an `any`: as the checker names it, below,
      // where a call handed schema data is refused (`spreadCallees`) and data of a hook's own query is followed by its callers.)
      const found = this.functionsCalled(flagged);
      if (!found.fns.length) return undefined;
      return { fns: found.fns, unknown: found.unknown ?? (found.params.length ? flagged : undefined) };
    }
    // A callee that names its function, by a name that may hold others too: an alias (`const read = shows.show`, of a
    // method a prototype write replaces), a member of an object literal (`(flag ? a : b).read`). What following the
    // value finds, where it finds more than that function; otherwise the call is of that function.
    const k = this.kind;
    const callee = this.skipOuter(call.expression);
    const declared = this.calleeFunction(call);
    // A value whose type is declared apart from its functions (`const pick = flag ? a : b` of `a: Pick`): the checker names
    // a function type, no function. Use every body the value can name, even a single one.
    // (Not a method of the generated schema module, `q.todos()`: what the runtime has.)
    const typed = this.signatureOf(call).declaration;
    if (!declared && typed && !isExternalPath(typed.path) && typed.path !== this.host.generatedPath) {
      const found = this.functionsCalled(callee);
      return !found.unknown && !found.params.length && found.fns.length ? { fns: found.fns } : undefined;
    }
    if (!declared || isExternalPath(declared.getSourceFile().fileName)) return undefined;
    if (callee.kind === k.Identifier) {
      const declaration = this.declarationOf(callee);
      if (!declaration || this.isFnNode(declaration) || declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause) return undefined;
    } else if (callee.kind === k.PropertyAccessExpression || callee.kind === k.ElementAccessExpression) {
      let holder: Ast.Node = declared;
      while (holder.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const inObject = holder.parent?.kind === k.ObjectLiteralExpression || holder.parent?.parent?.kind === k.ObjectLiteralExpression;
      if (!inObject) return undefined;
    } else return undefined;
    const found = this.functionsCalled(callee);
    if (found.unknown || found.params.length || !found.fns.length) return undefined;
    // A written function type (`const get: () => Todo = () => todo`)
    // names no body. Even a single known function supplies the result here.
    if (found.fns.length === 1 && same(found.fns[0], declared) && typed?.kind !== k.FunctionType &&
      typed?.kind !== k.MethodSignature && typed?.kind !== k.CallSignature) return undefined;
    return { fns: found.fns };
  }

  /**
   * The callee of a call the checker resolves to a function of the project the callee does not name: a value
   * (`fns.values().next().value`, `list[i]`, `make()()`, `(a ? f : g)`, a loop's binding) whose type was made from
   * that function, among others perhaps. Undefined where the callee names the function (`render(todo)`, an alias
   * `const`, an import, an overload) or is a member call (`base.render(todo)`, see `memberImplementations`).
   */
  protected typeOnlyCallee(call: Ast.CallExpression): Ast.Node | undefined {
    const k = this.kind;
    const declared = this.calleeFunction(call);
    if (!declared || isExternalPath(declared.getSourceFile().fileName)) return undefined;
    const callee = this.skipOuter(call.expression);
    if (callee.kind === k.SuperKeyword || callee.kind === k.ThisKeyword) return undefined;
    const named = this.functionFromExpression(callee);
    if (named && same(named, declared)) return undefined;
    // A member call of a method or a property declared in a class or an object (see `memberImplementations`); not a function
    // declared on its own that the member's type was made from (`iterator.next().value`).
    const member = callee.kind === k.PropertyAccessExpression ||
      // (`row[renderRow](todo)` of a method named by a symbol too.)
      (callee.kind === k.ElementAccessExpression && !this.isListValue((callee as Ast.ElementAccessExpression).expression));
    if (member) {
      let holder: Ast.Node | undefined = declared;
      while (holder?.parent && this.isWrapper(holder.parent)) holder = holder.parent;
      const parent = holder?.parent;
      const name = declared.kind === k.MethodDeclaration ? this.nameOfProperty((declared as Ast.MethodDeclaration).name)
        : parent?.kind === k.PropertyAssignment || parent?.kind === k.PropertyDeclaration ? this.nameOfProperty((parent as Ast.PropertyAssignment).name)
        : parent && this.isAssignment(parent) ? this.calleeMember(parent.left)?.name : undefined;
      // The member the call reads is the one declared (`shows.show` of `show() {}`), not another whose type was made from it
      // (`[...[shows.show]][Symbol.iterator]().next().value`); a key the compiler cannot name (a symbol) is taken as it.
      const key = callee.kind === k.ElementAccessExpression ? this.skipOuter((callee as Ast.ElementAccessExpression).argumentExpression) : undefined;
      const read = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text : this.nameOfProperty(key);
      // A key that may name several members (`box[flag ? 'a' : 'b']`): no member of one name.
      const { TypeFlags } = this.host.backend.sync;
      if (key && read === undefined && !(this.typeAt(key).flags & (TypeFlags.ESSymbolLike))) return callee;
      if ((declared.kind === k.MethodDeclaration || !parent ||
          parent.kind === k.PropertyAssignment || parent.kind === k.PropertyDeclaration || parent.kind === k.ClassDeclaration ||
          parent.kind === k.ClassExpression || parent.kind === k.ObjectLiteralExpression || this.isAssignment(parent)) &&
          (read === undefined || name === undefined || read === name)) return undefined;
    }
    // A function declared with that name in scope (`declare function`, a global a script implements, an overload).
    if (callee.kind === k.Identifier) {
      const declaration = this.declarationOf(callee);
      if (declaration && (this.isFnNode(declaration) || declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause)) return undefined;
    }
    return callee;
  }

  /**
   * A function of the project run through `.call()`, `.apply()` or `Reflect.apply()` with a list written out, or `.bind()`
   * (`f.bind(self, a)()`, `const g = f.bind(self); g(todo)`): what each function `f` may be reads of what it is passed
   * is spread on it, as for a direct call, a parameter getting the argument the built-in hands it. Schema data handed as
   * `this` is TACTIQL1055: what a function reads of `this` is not followed. Undefined for any other call, or where `f` is not
   * followed (`spreadCallees` and `bindsData` say so); otherwise the call's arguments it took.
   */
  protected spreadInvoked(call: Ast.CallExpression): { fixed: readonly number[] } | undefined {
    const k = this.kind;
    const bound = this.boundOf(call.expression);
    const invoked = bound ? undefined : this.invokedBy(call);
    if (!bound && !invoked) return undefined;
    const fnNode = bound?.fn ?? invoked!.fn;
    const self = bound ? bound.self : invoked!.self;
    let expanded: (Ast.Node | { spread: Ast.Node })[] | undefined;
    if (bound) expanded = [...this.expandArguments(bound.args), ...this.expandArguments(call.arguments)];
    else if (invoked!.args) expanded = this.expandArguments(invoked!.args);
    else {
      // `.apply(self, [a, b])`: a list written out (or a `const` of one); another list's items cannot be told.
      const member = this.calleeMember(call.expression);
      const list = member?.name === 'apply' && this.isGlobalObject(member.receiver, 'Reflect') ? call.arguments[2] : call.arguments[1];
      if (!list) expanded = [];
      else {
        const items = this.listItems(list);
        expanded = items && !items.some((item) => 'spread' in item) ? items : undefined;
      }
    }
    if (!expanded) return undefined;
    const fns = this.followedFunctions(fnNode);
    if (!fns) return undefined;
    const fixed = call.arguments.map((_, index) => index);
    if (self && (this.carriedAt(self).length || this.mayHoldSchema(self))) {
      const fn = this.text(fnNode);
      this.report('error', codes.callbackUnbound, self,
        `"${this.text(self)}" is schema data handed to "${fn}" as \`this\`, and the compiler does not follow what a function reads of \`this\`, ` +
        `so it cannot be added to the query. Pass it as an argument: give "${fn}" a parameter for it and call \`${fn}(${this.text(self)})\`.`,
        { recipe: 'call-directly' });
      return { fixed };
    }
    // (A function's own `this: T` comes first in its parameters, and gets no argument.)
    const argsFor = (fn: FnNode, index: number) => this.pickArgument(expanded!, this.hasOwnThis(fn) ? index - 1 : index);
    const most = Math.max(expanded.length, ...fns.map((fn) => fn.parameters.length)) + 1;
    this.spreadEach(call, fns, [...Array(most).keys()], argsFor);
    return { fixed };
  }

  /**
   * Whether a `const` holds an array literal that is all it holds: in this module, one no code writes into
   * (`assignedWrite`: a push is a write, handing it on is not); of another module, one no module changes, asked of the
   * host (`importedRegistry`).
   */
  private unchangedList(variable: Ast.VariableDeclaration): boolean {
    if (!variable.initializer || !this.isConstName(variable.name) || this.skipOuter(variable.initializer).kind !== this.kind.ArrayLiteralExpression) return false;
    return variable.getSourceFile().fileName === this.file ? !this.assignedWrite(variable) : !!this.importedRegistry(variable);
  }

  /** `.apply()`'s list as `expandArguments` reads arguments: the items of one written out (or a `const` of one), else undefined. */
  private listItems(list: Ast.Node): (Ast.Node | { spread: Ast.Node })[] | undefined {
    const k = this.kind;
    let node = this.skipOuter(list);
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      const variable = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration) : undefined;
      if (variable && this.unchangedList(variable)) node = this.skipOuter(variable.initializer!);
    }
    if (node.kind !== k.ArrayLiteralExpression) return undefined;
    const elements = (node as Ast.ArrayLiteralExpression).elements;
    return elements.some((element) => element.kind === k.OmittedExpression) ? undefined : this.expandArguments(elements);
  }

  /** Whether a function declares its own `this: T`, which comes first in its parameters and gets no argument. */
  protected hasOwnThis(fn: FnNode): boolean {
    const first = fn.parameters[0];
    return first?.name.kind === this.kind.Identifier && (first.name as Ast.Identifier).text === 'this';
  }

  /** The functions of the project a value is, each with its code, when the compiler follows it to all of them. */
  protected followedFunctions(value: Ast.Node): FnNode[] | undefined {
    const found = this.functionsCalled(value);
    if (found.unknown || found.params.length || !found.fns.length) return undefined;
    const fns: FnNode[] = [];
    for (const fn of found.fns) {
      const body = this.implementationOf(fn) ?? fn;
      if (!body.body) return undefined;
      if (!fns.some((other) => same(other, body))) fns.push(body);
    }
    return fns;
  }

  /** Calls which need a comparator check, including a partially applied memo. */
  protected memoInputs(memo: Ast.CallExpression): { component: Ast.Node; compare: Ast.Node | undefined; indirect: 'bind' | 'call' | undefined } | undefined {
    if (memo.arguments.length < 2) return undefined;
    let component: Ast.Node = memo.arguments[0]!;
    let compare = this.memoComparator(memo);
    let indirect: 'bind' | 'call' | undefined;
    if (!compare) {
      const method = this.calleeMember(memo.expression)?.name;
      if (method !== 'call' && method !== 'bind') return undefined;
      const invoked = method === 'call' ? this.invokedBy(memo) : this.boundOf(memo);
      if (!invoked?.args?.[0] || !this.facts.callSignaturesOf(this.typeAt(invoked.fn)).some((s) => this.isMemoSignature(s))) return undefined;
      component = invoked.args[0];
      compare = invoked.args[1];
      // A bound component is absent from the later call. A callable receiver can be
      // mistaken for the component by the walk of a library wrapper's arguments.
      if (method === 'bind' || (invoked.self && !this.absentMemoArgument(invoked.self))) indirect = method;
    }
    if (!indirect && (!compare || this.absentMemoArgument(compare) || this.isObjectIs(compare))) return undefined;
    return { component, compare, indirect };
  }

  /** A failed comparison by the position of its memo call, for a screen that imports this wrapper. */
  readonly memoProblems = new Map<number, Diagnostic>();

  /**
   * React calls the comparator with the component's props on updates. Its reads have no spread in the component.
   * Check at memo itself: a function imported, aliased or picked at run time need not know it is a comparator.
   * A local read already diagnosed by `comparatorWhy` has the more precise location.
   */
  protected checkMemoComparators(calls: readonly CallLike[]): void {
    const k = this.kind;
    for (const call of calls) {
      if (call.kind !== k.CallExpression) continue;
      const memo = call as Ast.CallExpression;
      const inputs = this.memoInputs(memo);
      if (!inputs) continue;
      const { component, compare, indirect } = inputs;
      const data = new Map<string, Sync.Type[]>();
      const spread = new Set<string>();
      // Use the component's props even if the comparator accepts a wider type, or has no body we can see.
      for (const signature of this.facts.callSignaturesOf(this.typeAt(indirect === 'bind' ? component : call))) {
        if (!signature.parameters.length) continue;
        for (const props of this.unionMembers([this.facts.parameterType(signature, 0)])) {
          // <Row {...todo} /> with Row(props: Todo). Reading props.done is
          // itself a field read, even when it is compared only by identity.
          for (const type of this.facts.direct(props)) spread.add(type);
          // A whole object guarantees no field. A Pick or Omit already asks for its scalar fields at the
          // place the data is passed (spreadPassThrough), but its object fields still need a fragment.
          for (const slot of this.recordSlots(props)) data.set(slot.name, []);
          for (const name of new Set(this.projectedSlots(props).map((slot) => slot.path[0]!))) {
            const type = this.facts.propertyType(props, name);
            const prior = data.get(name);
            if (!prior || prior.length) data.set(name, type ? [...(prior ?? []), this.withoutNullish(type)] : []);
          }
        }
      }
      if (!data.size && !spread.size) continue;
      if (indirect) {
        this.memoProblems.set(memo.pos, this.report('error', codes.callbackUnbound, memo.expression,
          `Cannot follow the component and its comparator through memo.${indirect}(). Call memo directly: ` +
          `\`memo(${this.shortText(component)}, compare)\`.`, { recipe: 'call-directly' }));
        continue;
      }
      if (!compare) continue;
      const fns = this.followedFunctions(compare);
      let blocked: Ast.Node | undefined;
      if (fns) {
        for (const fn of fns) {
          const local = fn.getSourceFile() === this.sourceFile && this.diagnostics.find((d) =>
            d.recipe === 'compare-a-prop' && d.start >= fn.pos && d.end <= fn.end);
          if (local) {
            this.memoProblems.set(memo.pos, local);
            continue;
          }
          blocked = this.comparatorUse(fn, data, [...spread]);
          if (blocked) break;
        }
        if (!blocked) continue;
      }
      const where = blocked?.getSourceFile();
      const reason = blocked ? 'Cannot follow this use of query data' : 'Cannot see every function this comparison may run';
      this.memoProblems.set(memo.pos, this.report('error', codes.untraceable, compare, `${reason}. ${this.comparatorMessage(component, this.shortText(compare))}.`, {
        recipe: 'compare-a-prop',
        related: blocked && where ? [this.host.locate(where.fileName, blocked.getStart(where), blocked.end, 'The comparator uses the data here.')] : undefined,
      }));
    }
  }

  /** Do not treat a parameter named undefined as the absence of a comparator. */
  private absentMemoArgument(node: Ast.Node, depth = 0): boolean {
    const value = this.skipOuter(node);
    if (value.kind === this.kind.NullKeyword || value.kind === this.kind.VoidExpression || this.isGlobalObject(value, 'undefined')) return true;
    if (value.kind !== this.kind.Identifier || depth >= 4) return false;
    const declaration = this.declarationOf(value);
    if (declaration?.kind !== this.kind.VariableDeclaration) return false;
    const variable = declaration as Ast.VariableDeclaration;
    return !!variable.initializer && this.isConstName(variable.name) && this.absentMemoArgument(variable.initializer, depth + 1);
  }

  private isObjectIs(node: Ast.Node): boolean {
    const method = this.calleeMember(node);
    return method?.name === 'is' && this.isGlobalObject(method.receiver, 'Object');
  }

  /** First use that may read inside a data prop. Equality can inspect the object itself, and other props are ordinary values. */
  private comparatorUse(fn: FnNode, data: ReadonlyMap<string, Sync.Type[]>, spread: readonly string[]): Ast.Node | undefined {
    const k = this.kind;
    const readsField = (name: string | undefined) => spread.some((type) => name === undefined || !!this.schema.field(type, name));
    const props = new Set<string>();
    const values = new Map<string, string>();
    for (const parameter of fn.parameters) {
      const name = parameter.name;
      if (parameter.dotDotDotToken) return parameter;
      if (name.kind === k.Identifier) props.add((name as Ast.Identifier).text);
      else if (name.kind === k.ObjectBindingPattern) {
        for (const element of (name as Ast.ObjectBindingPattern).elements) {
          const key = this.nameOfProperty(element.propertyName ?? element.name);
          if (!key || element.dotDotDotToken || readsField(key)) return element;
          if (!data.has(key)) continue;
          if (element.name?.kind !== k.Identifier) return element;
          values.set((element.name as Ast.Identifier).text, key);
        }
      } else return name;
    }
    let blocked: Ast.Node | undefined;
    const visit = (node: Ast.Node): void => {
      if (blocked) return;
      if (node.kind === k.Identifier && !this.isDeclarationName(node)) {
        const name = (node as Ast.Identifier).text;
        if (name === 'arguments' && fn.kind !== k.ArrowFunction) blocked = node;
        if (props.has(name) || values.has(name)) {
          let value = this.outermost(node);
          let prop = values.get(name);
          const member = value.parent && this.calleeMember(value.parent);
          if (props.has(name) && member && same(member.receiver, node)) {
            prop = member.name;
            if (readsField(prop)) {
              blocked = value.parent;
              return;
            }
            if (prop !== undefined && !data.has(prop)) return;
            value = this.outermost(value.parent!);
          }
          const parent = value.parent;
          const projected = prop === undefined ? undefined : data.get(prop);
          if (projected?.length && parent) {
            const field = this.calleeMember(parent);
            if (field?.name && same(field.receiver, this.skipOuter(value)) && projected.every((type) => {
              const found = this.facts.propertyType(type, field.name!);
              return found && this.primitiveType(found);
            })) return;
          }
          if (parent?.kind === k.BinaryExpression &&
              [k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken].includes((parent as Ast.BinaryExpression).operatorToken.kind)) return;
          if (parent?.kind === k.CallExpression) {
            const call = parent as Ast.CallExpression;
            if (this.isObjectIs(call.expression) && !same(value, call.expression)) return;
          }
          blocked = value;
        }
      }
      node.forEachChild(visit);
    };
    for (const parameter of fn.parameters) visit(parameter);
    if (fn.body) visit(fn.body);
    return blocked;
  }

  /**
   * A call with schema data of fixed types whose callee is no parameter, nor a function
   * the call names alone: `cellByKey[key](todo)`, `columns[i]!.cell(todo)`, `(compact ?
   * short : long)(todo)`, `cell(todo)` with `cell` bound by a pattern or a loop over a
   * list or object written out. What each function it may be reads is added
   * (`spreadFunctions`); one the compiler cannot find is an error, rather than the one
   * the checker names (the first of a list of function literals). Undefined for a call
   * the caller handles as a call of one function.
   */
  protected spreadCallees(node: CallLike): { fixed: readonly number[]; tagged?: true } | undefined {
    if (node.kind === this.kind.JsxSelfClosingElement || node.kind === this.kind.JsxOpeningElement) {
      return this.spreadTagged(node as Ast.JsxSelfClosingElement | Ast.JsxOpeningElement);
    }
    if (node.kind !== this.kind.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    // `cell.call(undefined, todo)`, `cell.apply(undefined, [todo])`: a call the compiler does not follow as one of `cell`.
    const member = this.calleeMember(call.expression);
    if ((member?.name === 'call' || member?.name === 'apply') && this.fixedDataParameters(this.typeAt(member.receiver)).length) {
      const declaration = this.symbolAt(member.nameNode)?.declarations[0];
      if (declaration && isExternalPath(declaration.path)) {
        const fn = this.text(member.receiver);
        // (`spreadInvoked` follows a function of the project run so, with a list written out.)
        const unseen = member.name === 'apply' && !!this.followedFunctions(member.receiver) ? ' with a list whose items it cannot see' : '';
        this.report('error', codes.callbackUnbound, call.expression,
          `"${fn}" is called with schema data through .${member.name}()${unseen}, which the compiler does not follow as a call of "${fn}", so what it reads ` +
          `cannot be added to the query. Call it directly: \`${fn}(${member.name === 'call' ? '...' : '...args'})\`.`, { recipe: 'call-directly' });
        return { fixed: call.arguments.map((_, index) => index) };
      }
    }
    const fixed = this.fixedDataParameters(this.typeAt(call.expression));
    if (!fixed.length) return undefined;
    // The `run` of a `useAction()` kept where the action code does not follow it back (`useMemo(() => run)`): its own error (see `unseen`).
    const run = this.signatureOf(call).declaration;
    if (run?.kind === this.kind.FunctionType && this.isActionRun(run.resolve()) && !this.actionsOf(this.skipOuter(call.expression))?.length) return undefined;
    // `base.render(todo)` of a parameter: the method of every class of the project its receiver may be.
    // Otherwise what the receiver is followed to holds, and where that cannot be told
    // (`const r: Renderer = make()`), what every implementation of its type does.
    let found = this.dispatchesByType(call.expression) ? this.memberImplementations(call.expression)! : this.functionsCalled(call.expression);
    // (Not past a write the receiver was followed to: what it puts there need not be an implementation of the type, `{ get: () => f }`.)
    const patched = !!found.unknown && (found.unknown.kind === this.kind.Constructor ||
      !!this.memberWrite(this.skipOuter(found.unknown)) || this.hiddenByAny(found.unknown));
    if (!patched && (found.unknown || (!found.fns.length && !found.params.length))) {
      // (Where both stop, the place following the receiver stopped at names what to change.)
      // (A value written onto the member, `r.render = external`, is no implementation of the type: it stays unknown.)
      const typed = this.memberImplementations(call.expression);
      if (typed) found = found.unknown && (typed.unknown || this.writtenOnto(found.unknown)) ? { ...typed, unknown: found.unknown } : typed;
    }
    const fns = [...found.fns];
    let unknown = found.unknown;
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      fns.push(...binders.fns);
      unknown ??= binders.unknown;
    }
    if (unknown && !this.mayBeProjectFunction(call.expression)) unknown = undefined;
    // The function the checker resolves the call to is the one that runs only where the callee names it (`renderDone(todo)`,
    // an overload, a global a script implements, a method): of any other value (`fns.values().next().value`, an item, what
    // a call returns) it is only the first of the functions the value's type was made from. Following the value found
    // none there, nor anything it cannot see: the value is what the compiler cannot see.
    const typeOnly = !fns.length && !found.params.length ? this.typeOnlyCallee(call) : undefined;
    if (!unknown && typeOnly) unknown = typeOnly;
    if (!unknown) {
      if (!fns.length && !found.params.length) return undefined;
      if (fns.length === 1 && !found.params.length) {
        const declared = this.calleeFunction(node);
        if (declared && same(declared, fns[0]!)) return undefined;
      }
      this.spreadFunctions(call, fns, fixed);
      return { fixed };
    }
    // A function value the checker names none for: see `sink`.
    const declared = !fns.length && !found.params.length ? this.calleeFunction(node) : undefined;
    if (!fns.length && !found.params.length && !typeOnly &&
        !(declared && (this.isFunctionLiteral(declared) || declared.parent?.kind === this.kind.ObjectLiteralExpression)) && !this.changedHolder(unknown) &&
        !this.keptLost.has(keyOf(unknown)) && !this.hiddenByAny(unknown)) return undefined;
    this.reportUnresolved(call, unknown);
    return { fixed };
  }

  /**
   * The `const` object or list of the project a callee is read from (`cells` of `cells[key]`)
   * when some module changes what it holds (`cells.done = ...`, `Object.assign`, `import()`),
   * with where it does.
   */
  private changedHolder(unknown: Ast.Node): { writer: Ast.Node; holder: Ast.Node } | undefined {
    const k = this.kind;
    let holder: Ast.Node | undefined = this.skipOuter(unknown);
    for (let depth = 0; holder && depth < 8; depth++) {
      const name = holder.kind === k.Identifier ? holder : holder.kind === k.PropertyAccessExpression ? (holder as Ast.PropertyAccessExpression).name : undefined;
      const declared = name && this.declarationOf(name);
      const writer = declared?.kind === k.VariableDeclaration && (declared as Ast.VariableDeclaration).name.kind === k.Identifier &&
        this.isConstName((declared as Ast.VariableDeclaration).name) ? this.host.listWriter(declared as Ast.VariableDeclaration) : undefined;
      if (writer) return { writer, holder };
      holder = holder.kind === k.PropertyAccessExpression || holder.kind === k.ElementAccessExpression || holder.kind === k.NonNullExpression
        ? this.skipOuter((holder as Ast.PropertyAccessExpression).expression) : undefined;
    }
    return undefined;
  }

  /**
   * A JSX element is a call of what its tag may be (`functionsRun`): `<Widget todo={todo} />`
   * with `const Widget = widgets[kind]`, a conditional, a `let`, a pick: what each component it
   * may render reads is spread on what the element passes it, or the tag the compiler cannot
   * follow is TACTIQL1055. Undefined for a tag that names one component (or an element).
   */
  private spreadTagged(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement): { fixed: readonly number[]; tagged: true } | undefined {
    const k = this.kind;
    const tag = this.skipOuter(node.tagName);
    let provider: Sync.Type | undefined;
    // `<div>`, `<Item>` of a function declaration, `<Ctx.Provider>`, `<Ctx value={...}>`: what the checker names is what renders.
    if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return undefined;
    // (A context's provider, also through a namespace import: no function of the project to choose from.)
    if (tag.kind === k.PropertyAccessExpression && ['Provider', 'Consumer'].includes((tag as Ast.PropertyAccessExpression).name.text)) return undefined;
    if (tag.kind === k.Identifier) {
      const declaration = this.declarationOf(tag);
      // A parameter too (`list.map((Read) => <Read todo={todo} />)`): any component its callers pass, not the one its type names.
      if (!declaration || (declaration.kind !== k.VariableDeclaration && declaration.kind !== k.BindingElement && declaration.kind !== k.Parameter)) return undefined;
      if (declaration.kind === k.BindingElement && declaration.getSourceFile().fileName === this.file) {
        const binding = declaration as Ast.BindingElement;
        const variable = binding.parent?.parent;
        const source = variable?.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).initializer;
        if (source && binding.name && !binding.initializer && this.nameOfProperty(binding.propertyName ?? binding.name) === 'Provider' &&
          this.isConstName(binding.name) && this.facts.isContext(this.typeAt(source))) provider = this.facts.providerValue(this.typeAt(tag));
      }
      // A `const` declared without a value (`declare const Bar: <T>(props: BarProps<T>) => JSX.Element`, as recharts 3 declares
      // its components): only a declaration can be one, so it is the one component its type names, as a declared function is.
      // (Typed any or unknown it may still be any component.)
      if (declaration.kind === k.VariableDeclaration && !(declaration as Ast.VariableDeclaration).initializer &&
        this.isConstName((declaration as Ast.VariableDeclaration).name) && this.facts.callSignaturesOf(this.typeAt(tag)).length > 0) return undefined;
    } else if (tag.kind !== k.PropertyAccessExpression) return undefined;
    else {
      // A member of a package's type typed as a component: the one component its type names, declared without code, as a
      // package's declared function is. (Typed any it may be any.) Of an object a package made of the data (`<table.FlexRender
      // cell={cell} />` of TanStack Table 9's `useTable`), it renders what that object was given: the cell, header or row it
      // hands back is the object's, whose columns are followed where it is made (`libraryKeys`), so nothing is said of it here.
      const member = this.symbolAt(tag);
      if (member && this.outOfSight(member.declarations) && !(this.typeAt(tag).flags & this.host.backend.sync.TypeFlags.Any) &&
        this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(tag))).length > 0) {
        // (The object's type is given the data's type: `ReactTable<TFeatures, Todo>`.)
        const owner = this.withoutNullish(this.typeAt(this.skipOuter((tag as Ast.PropertyAccessExpression).expression)));
        const given = [...owner.getAliasTypeArguments(), ...this.facts.typeArguments(owner)];
        return given.some((each) => this.facts.carried(each).length > 0) ? { fixed: [0], tagged: true } : undefined;
      }
    }
    if (this.facts.propertySymbol(this.withoutNullish(this.typeAt(tag)), 'Provider')) return undefined;
    if (!this.carriedAt(node).length && !node.attributes.properties.some((attribute) => {
      const expression = attribute.kind === k.JsxSpreadAttribute ? (attribute as Ast.JsxSpreadAttribute).expression
        : (attribute as Ast.JsxAttribute).initializer?.kind === k.JsxExpression ? ((attribute as Ast.JsxAttribute).initializer as Ast.JsxExpression).expression : undefined;
      if (!expression) return false;
      if (this.carriedAt(expression).length) return true;
      if (provider && attribute.kind === k.JsxAttribute && this.nameOfProperty((attribute as Ast.JsxAttribute).name) === 'value' &&
        this.plainSettings(expression, provider)) return false;
      return this.mayHoldSchema(expression) && !this.plainPropLiteral(expression);
    })) return undefined;
    const found = this.functionsRun(tag);
    const fns = [...found.fns];
    let unknown = found.unknown;
    for (const param of found.params) {
      const binders = this.host.bindersOf(param.fn, param.index, param.path);
      fns.push(...binders.fns);
      // A value typed any passed for it (`<Show Read={passAny(A)} />`): any component, not the one the parameter's type names.
      unknown ??= binders.unknown ?? binders.untyped;
    }
    // A component written for `memo()` or a wrapper the compiler sees through, or one of the project's: as before.
    if (!unknown && fns.length <= 1) {
      const declared = this.calleeFunction(node);
      if (!fns.length || (declared && same(declared, fns[0]!))) return undefined;
    }
    // A higher-order component of the project that does not render what it wraps with the same props: its own error (see `unseen`).
    // (Unless the wrapper's code is in sight and the checker names a component of the project it does not make, which would be
    // taken for the one that renders: `passOnLast<typeof TextWidget>(TextWidget, DoneWidget)` of a function that may return another
    // argument. `memo(Card)`, `forwardRef(...)`, a wrapper declared without code: what renders is what it is given, as before.)
    if (unknown && this.wrapperOf(node.tagName)) {
      const wrapper = this.skipOuter((this.declarationOf(tag) as Ast.VariableDeclaration).initializer!) as Ast.CallExpression;
      const bodies = this.isExternalCall(wrapper) ? [] : this.calleeBodies(wrapper);
      const declared = bodies.length ? this.calleeFunction(node) : undefined;
      const made = declared && bodies.some((fn) =>
        fn.getSourceFile().fileName === declared.getSourceFile().fileName && fn.pos <= declared.pos && declared.end <= fn.end);
      if (!declared || made || this.transparentlyWrapped(wrapper)) return undefined;
    }
    if (unknown) {
      const text = this.text(node.tagName);
      this.unknownTags.set(node.getStart(this.sourceFile), text);
      const local = unknown.getSourceFile().fileName === this.file;
      const made = this.skipOuter(unknown);
      if (made.kind === k.CallExpression && this.unreadLoader(made as Ast.CallExpression)) {
        // `lazy(() => import(path))`: a loader the compiler cannot read (one it reads is followed, see `lazyComponent`).
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see which component "<${text}>" renders: it is given schema data, and what the component reads has to be added to the ` +
          `query, but "${local ? this.codeLine(unknown) : this.foreignText(unknown)}" loads it with a loader the compiler cannot read: ` +
          `${this.unreadLoaderWhy(made as Ast.CallExpression)}. The compiler reads a loader written in the call or in a \`const\`, ` +
          "`() => import('./Details')` (its default export), `.then((module) => module.Details)` or `({ default: module.Details })`, " +
          'and selects what the component reads in this query, as for a static import; the code still loads later. Write the loader ' +
          'that way with the path written out and nothing spread after its `default` or `loader`, or pass the component an id and start its own query there (`startQuery().todo({ id })`).',
          { recipe: 'write-loader-in-place' });
        return { fixed: [0], tagged: true };
      }
      const maker = made.kind === k.CallExpression ? this.skipOuter((made as Ast.CallExpression).expression) : undefined;
      if (maker && this.typeAt(maker).flags & this.host.backend.sync.TypeFlags.Any) {
        // What a function typed any returns (`passAny(flag ? A : B)`): any component.
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see which component "<${text}>" renders: it is given schema data, and what the component reads has to be added to the ` +
          `query, but it is what "${this.shortText(maker)}" returns in "${local ? this.codeLine(unknown) : this.foreignText(unknown)}", and "${this.shortText(maker)}" ` +
          `is typed any here (${this.whyAny(maker)}): it may return any component. Give "${this.shortText(maker)}" a type, or render each component by its name ` +
          "where it is picked (`flag ? <TextWidget todo={todo} /> : <DoneWidget todo={todo} />`).", { recipe: 'render-typed-component' });
        return { fixed: [0], tagged: true };
      }
      if (made.kind === k.CallExpression && this.isExternalCall(made as Ast.CallExpression)) {
        // A library function made it from a function that does not take the props.
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see which component "<${text}>" renders: it is given schema data, and what the component reads has to be added to the ` +
          `query, but "${local ? this.codeLine(unknown) : this.foreignText(unknown)}" is made by a library function from a function that does not take ` +
          'the props (a loader, say), which the compiler does not follow to the component. Import the component and render it by its name, ' +
          'or pass it the data from a component it renders by name.', { recipe: 'render-each-by-name' });
        return { fixed: [0], tagged: true };
      }
      const what = `"${local ? this.codeLine(unknown) : this.foreignText(unknown)}"`;
      // (Picked from a list or object written out whose const is typed, `const steps: ComponentType<P>[] = [Owner, Summary]`:
      // the type lets it hold any component, so what is written in it is not taken for what it holds. Without the type it is.)
      const typedHolder = this.typedComponentHolder(node.tagName);
      if (typedHolder) {
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see which components "<${text}>" may render: it is given schema data, and what each component reads has to be added to the ` +
            `query, but "${typedHolder.name}" is typed ${typedHolder.type}, which lets it hold any component of that type, so the compiler does not ` +
            `take the components written in it for the ones it holds. Drop the type, const ${typedHolder.name} = ${typedHolder.value}, and each of them is rendered.`,
          { recipe: 'drop-the-holder-type' });
        return { fixed: [0], tagged: true };
      }
      // (A provider a function of the project made with the context inside it: the context made at the module's top level.)
      const factory = this.contextFactoryWhy(node.tagName);
      if (factory) {
        this.report('error', codes.callbackUnbound, node.tagName,
          `Cannot see what reads the data given to "<${text}>": ${factory}.`, { recipe: 'context-at-module-level' });
        return { fixed: [0], tagged: true };
      }
      this.report('error', codes.callbackUnbound, node.tagName,
        `Cannot see which components "<${text}>" may render: it is given schema data, and what each component reads has to be added to the ` +
        `query, but ${made.kind === k.CallExpression ? `${what} is a component that call returns, which the compiler does not follow to every component it may return` : `${what} may be any component`}. Render each one by its name where it is ` +
        `picked (\`kind === 'done' ? <DoneWidget todo={todo} /> : <TextWidget todo={todo} />\`), or pick it from an object or list of the project written out ` +
        `(\`const Widget = widgets[kind]\`).`, { recipe: 'render-each-by-name' });
      return { fixed: [0], tagged: true };
    }
    this.spreadEach(node, fns, [0]);
    return { fixed: [0], tagged: true };
  }

  /**
   * The file of another module of the project whose default export is an object written in the export
   * (`export default { summary: ... }`), where `name` is a member of what `receiver` is; undefined otherwise.
   */
  private defaultExportedObject(receiver: Ast.Node, name: string): string | undefined {
    const k = this.kind;
    const symbol = this.facts.propertySymbol(this.withoutNullish(this.typeAt(receiver)), name);
    const handle = symbol?.declarations?.[0];
    if (!handle || isExternalPath(handle.path) || handle.path === this.file) return undefined;
    const declared = handle.resolve();
    let object = declared?.parent;
    if (declared?.kind !== k.PropertyAssignment || object?.kind !== k.ObjectLiteralExpression) return undefined;
    while (object.parent && this.isWrapper(object.parent)) object = object.parent;
    return object.parent?.kind === k.ExportAssignment && !(object.parent as Ast.ExportAssignment).isExportEquals
      ? basename(declared.getSourceFile().fileName) : undefined;
  }

  /**
   * The const a component is picked from by a key (`steps[i]`, `widgets.done`, also through a const, `const Step =
   * steps[i]!`) where it is a list or object written out in this module and typed with an annotation: its name, the
   * type written, and the value. Undefined for anything else.
   */
  private typedComponentHolder(tag: Ast.Node): { name: string; type: string; value: string } | undefined {
    const k = this.kind;
    let picked = this.skipOuter(tag);
    // Each of the list in turn: `STEPS.map((Step) => <Step todo={todo} />)`.
    let each: Ast.Node | undefined;
    if (picked.kind === k.Identifier) {
      const declaration = this.declarationOf(picked);
      const fn = declaration?.kind === k.Parameter ? declaration.parent : undefined;
      const call = fn && this.isFnNode(fn) && same((fn as Ast.FunctionLikeDeclaration).parameters[0], declaration) && fn.parent?.kind === k.CallExpression &&
        same((fn.parent as Ast.CallExpression).arguments[0], fn) ? fn.parent as Ast.CallExpression : undefined;
      const member = call ? this.calleeMember(call.expression) : undefined;
      if (member && ['map', 'flatMap', 'forEach', 'filter', 'find'].includes(member.name ?? '')) each = this.skipOuter(member.receiver);
      else if (declaration?.kind !== k.VariableDeclaration || !(declaration as Ast.VariableDeclaration).initializer) return undefined;
      else picked = this.skipOuter((declaration as Ast.VariableDeclaration).initializer!);
    }
    if (!each && picked.kind !== k.ElementAccessExpression && picked.kind !== k.PropertyAccessExpression) return undefined;
    const receiver = each ?? this.skipOuter((picked as Ast.PropertyAccessExpression).expression);
    if (receiver.kind !== k.Identifier) return undefined;
    const holder = this.declarationOf(receiver);
    if (holder?.kind !== k.VariableDeclaration || holder.getSourceFile() !== this.sourceFile || !this.isConstName((holder as Ast.VariableDeclaration).name)) return undefined;
    const { type, initializer } = holder as Ast.VariableDeclaration;
    const value = initializer && this.skipOuter(initializer);
    if (!type || (value?.kind !== k.ArrayLiteralExpression && value?.kind !== k.ObjectLiteralExpression)) return undefined;
    return { name: this.text(receiver), type: this.text(type), value: this.shortText(value) };
  }

  /** A context's destructured Provider can pass scalar settings and setters.
   * A structural view of a query object or a getter is not such a setting. */
  private plainSettings(expression: Ast.Node, expected: Sync.Type): boolean {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind !== k.ObjectLiteralExpression) return false;
    const { TypeFlags } = this.host.backend.sync;
    const setter = (type: Sync.Type) => {
      const calls = this.facts.callSignaturesOf(type);
      return calls.length > 0 && !this.checker.getPropertiesOfType(type).length && !this.checker.getIndexInfosOfType(type).length &&
        calls.every((s) => this.checker.getReturnTypeOfSignature(s).flags & TypeFlags.Void);
    };
    const target = this.withoutNullish(expected);
    return (node as Ast.ObjectLiteralExpression).properties.every((property) => {
      if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return false;
      const item = property as Ast.PropertyAssignment | Ast.ShorthandPropertyAssignment;
      const name = this.nameOfProperty(item.name);
      const field = name && this.facts.propertyType(target, name);
      if (!field) return false;
      const value = this.skipOuter(property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : item.name);
      const given = this.typeAt(value);
      if (this.primitiveType(field)) {
        if (this.primitiveType(given)) return true;
        if (!(given.flags & TypeFlags.Any)) return false;
        const found = this.resolve(value);
        return !found.targets.length && !found.why;
      }
      return setter(field) && setter(given);
    });
  }

  /** A tree of literals can pass plain UI options to an unknown component without passing query objects. */
  protected plainPropLiteral(expression: Ast.Node, depth = 0): boolean {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (depth > 8) return false;
    if (node.kind === k.ObjectLiteralExpression) {
      return (node as Ast.ObjectLiteralExpression).properties.every((property) => {
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
        return !!value && this.plainPropLiteral(value, depth + 1);
      });
    }
    if (!depth) return false;
    // A label such as <Message {...messages.title} /> is itself a value.
    // An unknown component can inspect its props, so check those too.
    if (node.kind === k.JsxSelfClosingElement) return (node as Ast.JsxSelfClosingElement).attributes.properties.every((attribute) => {
      if (attribute.kind !== k.JsxSpreadAttribute) {
        const init = (attribute as Ast.JsxAttribute).initializer;
        if (!init || init.kind === k.StringLiteral) return true;
        const value = init.kind === k.JsxExpression && (init as Ast.JsxExpression).expression;
        return !!value && this.plainPropLiteral(value, depth + 1);
      }
      const spread = this.skipOuter((attribute as Ast.JsxSpreadAttribute).expression);
      if (spread.kind === k.ObjectLiteralExpression) return this.plainPropLiteral(spread, depth + 1);
      if (spread.kind !== k.Identifier && spread.kind !== k.PropertyAccessExpression) return false;
      const type = this.typeAt(spread);
      if (!(type.flags & this.host.backend.sync.TypeFlags.Object) || this.checker.getIndexInfosOfType(type).length ||
        this.carriedAt(spread).length || this.mayHoldSchema(spread)) return false;
      const found = this.resolve(spread);
      if (found.targets.length || found.why) return false;
      const properties = this.checker.getPropertiesOfType(type);
      return properties.length > 0 && this.facts.typesOfSymbols(properties).every((field) => this.primitiveType(field));
    });
    if (node.kind === k.ArrayLiteralExpression) return (node as Ast.ArrayLiteralExpression).elements.every(
      (element) => element.kind !== k.SpreadElement && this.plainPropLiteral(element, depth + 1));
    if (node.kind === k.ArrowFunction) {
      // A placeholder callback such as setLocale: () => undefined cannot hand out the data.
      const fn = node as Ast.ArrowFunction;
      if (fn.parameters.length) return false;
      if (fn.body.kind === k.Block) return (fn.body as Ast.Block).statements.length === 0;
      const body = this.skipOuter(fn.body);
      return this.primitiveOnly(body) || this.isGlobalObject(body, 'undefined');
    }
    if (this.primitiveOnly(node) || this.primitiveType(this.typeAt(node))) return true;
    if (node.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(node);
    if (!declaration || declaration.getSourceFile().fileName !== this.file || declaration.kind !== k.VariableDeclaration) return false;
    const variable = declaration as Ast.VariableDeclaration;
    // A local constant used only here cannot have had data added to it elsewhere.
    if (!variable.initializer || variable.name.kind !== k.Identifier ||
        !this.isConstName(variable.name) || this.isModuleLevel(variable)) return false;
    const init = this.skipOuter(variable.initializer);
    const literal = init.kind === k.CallExpression && this.libraryHook(init as Ast.CallExpression) === 'useMemo'
      ? this.skipOuter(this.memoized(init)) : init;
    if (literal.kind !== k.ArrayLiteralExpression && literal.kind !== k.ObjectLiteralExpression) return false;
    const symbol = this.symbolAt(variable.name);
    const uses = symbol && this.referencesTo(symbol).map((ref) => ref.resolve()).filter((use) => !same(use, variable.name));
    return uses?.length === 1 && same(uses[0], node) && this.plainPropLiteral(literal, depth + 1);
  }

  /** The expression a JSX element passes a prop in: its last attribute of that name, else the last spread (`{...props}`). */
  private jsxAttributeAt(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement, name: string | undefined): Ast.Node | undefined {
    const k = this.kind;
    if (name === undefined) return undefined;
    let at: Ast.Node | undefined;
    let spread: Ast.Node | undefined;
    for (const attribute of node.attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) {
        spread = (attribute as Ast.JsxSpreadAttribute).expression;
        continue;
      }
      const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
      if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
      if (initializer?.kind === k.JsxExpression && (initializer as Ast.JsxExpression).expression) at = (initializer as Ast.JsxExpression).expression;
    }
    return at ?? spread;
  }

  /** What a JSX element passes for a path of its props (`['todo']`, `['todo', 'author']`): the last attribute of that name, or what a spread before it holds there. */
  private jsxPassedAt(node: Ast.JsxSelfClosingElement | Ast.JsxOpeningElement, path: readonly string[]): Value {
    const k = this.kind;
    const [name, ...rest] = path;
    if (name === undefined) return EMPTY;
    let value: Value | undefined;
    let at: Ast.Node | undefined;
    for (const attribute of node.attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) {
        const spread = (attribute as Ast.JsxSpreadAttribute).expression;
        const held = this.memberOf(this.resolve(spread), name, spread, undefined);
        if (held.targets.length) {
          value = value ? this.mergeLost([value, held]) : held;
          at = spread;
        } else if (held.param && !value?.targets.length) {
          // The caller's own props spread on (`<Read {...props} />`): a path of its parameter, whose slots are its fragments.
          value = held;
          at = spread;
        }
        continue;
      }
      const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
      if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
      const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
      if (!expression) continue;
      value = this.resolve(expression);
      at = expression;
    }
    if (!value || !at) return EMPTY;
    for (const segment of rest) {
      if (value.why && !value.targets.length) break;
      value = this.memberOf(value, segment, at, undefined);
    }
    return value;
  }

  /**
   * What each function a call may run reads of what it is passed at `fixed`: its fragments,
   * spread on what the call passes there, and for a parameter of a structural type or a
   * type parameter (`(row: { done: boolean }) => row.done`, `cell(row: Row)` with `Row
   * extends { done: boolean }`), the fields its own type names, as a direct call of it
   * selects them. A JSX element passes its props as argument 0.
   */
  private spreadEach(site: CallLike, fns: readonly FnNode[], fixed: readonly number[], argsFor?: (fn: FnNode, index: number) => Ast.Node[]): void {
    const k = this.kind;
    const call = this.isCallLike(site) ? site as Ast.CallExpression : undefined;
    // What the call passes a function's parameter `index`: its argument there, or as a `.call()`, `.apply()` or `.bind()` passes it.
    const argumentsFor = (fn: FnNode, index: number) => (argsFor ? argsFor(fn, index) : this.argumentsAt(call!, index));
    // (The parameters' types of every function, in one round trip.)
    if (call) this.prefetchTypes(fns.flatMap((fn) => fixed.map((index) => fn.parameters[Math.min(index, fn.parameters.length - 1)]).filter((parameter): parameter is Ast.ParameterDeclaration => !!parameter)));
    const seen = new Set<string>();
    for (const fn of fns) {
      const key = `${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) {
        if (!fixed.includes(slot.index)) continue;
        const value = call ? this.passedIn(argumentsFor(fn, slot.index), slot.path) : this.jsxPassedAt(site as Ast.JsxSelfClosingElement, slot.path);
        // The caller's own parameter, passed on below a member its type holds the data in (`<Read todo={todo} />` of `{ todo }:
        // { todo: Pick<Todo, 'text' | 'author'> }`, see `projectedSlots`): its slot there is the caller's fragment.
        const targets = value.targets.length || !value.param ? value.targets : this.slotTarget(value.param);
        if (!targets.length) continue;
        // Inside `<Later>`: a part of its own for each component the tag may be (`<Read todo={todo} />` of `[Comments, Done].map((Read) => ...)`).
        const passed = !call && this.schema.canDefer && this.laterAround(site) ? this.jsxAttributeAt(site as Ast.JsxSelfClosingElement, slot.path[0]) : undefined;
        if (passed) this.addSpread(targets, slot, entry!, passed, site, true, this.functionName(fn) ?? entry!.name);
        else this.addSpread(targets, slot, entry!, site, site, true);
      }
      if (!call) {
        // A prop of a structural type (`{ todo: { done: boolean } }`) selects what its type names, for each component.
        for (const input of this.callInputs(site).inputs) {
          if (fn.body) this.checkErasedArgument(site, fn, input.expression, input.index, input.name);
          if (input.spread) {
            this.spreadEachSpread(site, fn, entry, input);
            continue;
          }
          const carried = this.carriedAt(input.expression).length > 0;
          const declared = this.expectedAt({ node: site, fn, entry }, input.index, input.name, input.expression);
          if (!declared) continue;
          // A prop typed with some of a schema type's fields that has no slot of the component's (it reads the prop where the
          // compiler does not follow it, see `projectionHeld`): what it reads of a whole schema object it holds is said where
          // the data is passed, as when the component is called by its own name (`sinkInput`). Also where what is passed is the
          // caller's own prop of such a type (`<Step todo={props.todo} />`), which carries no schema type of its own.
          const slotted = entry?.slots.some((slot) => slot.index === input.index && slot.path[0] === input.name);
          const projected = !slotted && this.projectionHoldsWhole(declared);
          // One with slots that nothing the compiler can trace is passed for (`<Step todo={todo} />` of `this.props` in a class
          // component): said as for a prop that is the schema type itself (see `untracedProjection`).
          if (slotted && !carried && this.untracedProjection(input.expression)) {
            this.untraceable(input.expression, undefined);
            continue;
          }
          if (!carried && !projected) continue;
          const unseen = projected ? this.unseen({ node: site, fn, entry }, { index: input.index, name: input.name }) : undefined;
          this.sink(input.expression, this.constraintOf(declared), unseen);
        }
        continue;
      }
      for (const index of fixed) {
        const parameter = fn.parameters[Math.min(index, fn.parameters.length - 1)];
        if (!parameter || (index >= fn.parameters.length && !parameter.dotDotDotToken)) continue;
        let declared = this.constraintOf(this.typeAt(parameter));
        if (parameter.dotDotDotToken) declared = this.facts.isList(declared) ? this.listItemTypes(declared)[0] ?? declared : declared;
        if (fn.body) for (const arg of argumentsFor(fn, index)) {
          if (arg.kind !== k.SpreadElement) this.checkErasedArgument(call, fn, arg, index);
        }
        // A parameter typed `any` of one of them (`flag ? show : showAny`): TACTIQL1160, as where it is called by name (see `sinkInput`).
        if (declared.flags & this.host.backend.sync.TypeFlags.Any && fn.body) {
          for (const arg of argumentsFor(fn, index)) {
            if (arg.kind !== k.SpreadElement && this.carriedAt(arg).length) this.anyParameter({ node: call, fn, entry }, index, arg);
          }
          continue;
        }
        // A parameter of a schema type gets a fragment (above); one typed by what it reads selects that.
        if (this.facts.direct(this.withoutNullish(declared)).length || this.isLoose(declared)) continue;
        for (const arg of argumentsFor(fn, index)) {
          if (arg.kind === k.SpreadElement || !this.carriedAt(arg).length) continue;
          this.sink(arg, declared, undefined);
        }
      }
    }
  }

  /**
   * A spread on an element whose tag is one of several components or a name the compiler resolves through a value
   * (`<Step {...props} />` of `const Step = StepWrapped`): each member it passes, as `spreadPassThrough` does for a tag
   * called by its own name. The slots' fragments are spread above (`spreadEach`); here, a member with a slot that nothing
   * traceable is passed for (`{...this.props}` in a class component), and a member typed with some of a schema type's
   * fields the component has no slot for (it reads it out of sight, see `projectionHeld`), are said where they are passed.
   */
  private spreadEachSpread(site: CallLike, fn: FnNode, entry: Entry | undefined, input: Input): void {
    const context: SinkContext = { node: site, fn, entry };
    const expected = this.expectedAt(context, input.index, undefined, input.expression);
    const wanted = expected && !this.isLoose(expected) ? this.withoutNullish(this.constraintOf(expected)) : undefined;
    if (!wanted) return;
    const given = this.withoutNullish(this.typeAt(input.expression));
    let value: Value | undefined;
    for (const property of this.checker.getPropertiesOfType(given)) {
      const name = property.name;
      const want = this.facts.propertyType(wanted, name);
      if (!want) continue;
      const type = this.facts.propertyType(given, name);
      const carried = type ? this.facts.carried(type) : [];
      const slotted = !!entry?.slots.some((slot) => slot.index === input.index && slot.path[0] === name);
      const projected = !slotted && this.projectionHoldsWhole(want);
      if (!projected && !(slotted && (carried.length || this.projectionHoldsWhole(want)))) continue;
      value ??= this.resolve(input.expression);
      let member: Value;
      if (value.param && !value.members?.has(name)) {
        const path: ParamPath = { ...value.param, path: [...value.param.path, name] };
        member = carried.length ? { targets: this.slotTarget(path) } : { targets: EMPTY.targets, param: path };
      } else {
        member = this.memberOf(value, name, input.expression, undefined);
      }
      if (slotted) {
        if (member.targets.length || member.param || member.members || member.lazy || member.why === REPORTED || this.madeHere(input.expression)) continue;
        this.report('error', codes.slotNotTraceable, input.expression,
          `Cannot see what "${this.text(input.expression)}" passes as "${name}" here, so the fields read from it cannot be added to the query` +
          `${member.why ? ` (${member.why})` : ''}. Pass "${name}" explicitly after the spread.`, { recipe: 'pass-explicitly' });
        continue;
      }
      this.sinkValue(member, want, input.expression, this.unseen(context, { index: input.index, name }));
    }
  }

  /**
   * For `reportUnresolved`: a name of a `const` of this module that holds an object or list written out and is declared with
   * a type (`Record<string, (todo: Todo) => string>`), with that type, the name of its first member and whether it is a list.
   */
  private typedHolder(node: Ast.Node): { name: string; type: string; key: string; list: boolean } | undefined {
    const k = this.kind;
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (!variable.type || !variable.initializer || !this.isConstName(variable.name)) return undefined;
    const value = this.skipOuter(variable.initializer);
    if (value.kind !== k.ObjectLiteralExpression && value.kind !== k.ArrayLiteralExpression) return undefined;
    const first = value.kind === k.ObjectLiteralExpression ? (value as Ast.ObjectLiteralExpression).properties[0] : undefined;
    const named = first && first.kind !== k.SpreadAssignment ? (first as Ast.PropertyAssignment).name : undefined;
    const key = named?.kind === k.Identifier ? this.text(named) : 'key';
    return { name: this.text(variable.name), type: this.text(variable.type), key, list: value.kind === k.ArrayLiteralExpression };
  }

  /** TACTIQL1055 for a call with schema data of a callee that may be a function the compiler does not find. */
  protected reportUnresolved(call: Ast.CallExpression | Ast.TaggedTemplateExpression, unknown: Ast.Node): void {
    const calleeNode = call.kind === this.kind.TaggedTemplateExpression ? (call as Ast.TaggedTemplateExpression).tag : (call as Ast.CallExpression).expression;
    const callee = this.text(calleeNode);
    const local = unknown.getSourceFile().fileName === this.file;
    const what = `"${local ? this.codeLine(unknown) : this.foreignText(unknown)}"${local ? '' : ` (${this.host.position(unknown)})`}`;
    const returned = this.skipOuter(unknown);
    if (returned.kind === this.kind.Constructor) {
      this.report('error', codes.callbackUnbound, calleeNode,
        `The constructor at ${what} can return a different object, so the compiler cannot see which method "${callee}" runs or add its reads to the query. ` +
        'Initialize the instance in the constructor and let it return normally, or call the function that reads the data by name.',
        { recipe: 'declare-method-in-class' });
      return;
    }
    if (this.hiddenByAny(unknown) || (same(this.calleeMember(calleeNode)?.receiver, unknown) && this.isLoose(this.withoutNullish(this.typeAt(unknown))))) {
      this.report('error', codes.callbackUnbound, calleeNode,
        `The type of ${what} does not say which method "${callee}" runs. A cast can hide a different implementation and its reads. ` +
        'Create an instance of the class that declares the method, or call the function that reads the data by name.',
        { recipe: 'declare-method-in-class' });
      return;
    }
    // A member written onto a value, or a prototype set on one, with what the compiler does not follow (see `writtenMembers`).
    const written = this.memberWrite(returned);
    // `C.prototype.render = f` in a function given `C: any`: the class it writes onto cannot be told.
    const onto = written && returned.kind !== this.kind.CallExpression ? this.calleeMember(returned)?.receiver
      : written ? (returned as Ast.CallExpression).arguments[0] : undefined;
    const prototypeOf = onto && this.calleeMember(this.skipOuter(onto))?.name === 'prototype' ? this.calleeMember(this.skipOuter(onto))!.receiver : undefined;
    if (written && prototypeOf && this.isLoose(this.withoutNullish(this.typeAt(prototypeOf)))) {
      const name = prototypeOf.getSourceFile().fileName === this.file ? this.text(prototypeOf) : this.foreignText(prototypeOf);
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${what} writes "${written}" onto the prototype of "${name}", whose type says nothing (\`any\`), so it may be this class's. ` +
        `Give "${name}" the type of the classes it is given (\`${name}: typeof View\`), or declare the method in a class and make an instance of it ` +
        '(`class Done extends View { override render(todo: Todo) { ... } }`).', { recipe: 'declare-method-in-class' });
      return;
    }
    if (written) {
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${what} ${written === PROTOTYPE ? 'sets the prototype of a value it may be called on to one' : `writes "${written}" onto a value it may be called on with a value`} ` +
        'the compiler does not follow. Declare the method in a class and make an instance of it (`class Done extends Base { override render(todo: Todo) { ... } }`, ' +
        '`new Done().render(todo)`), or call the function by its name (`renderDone(todo)`).', { recipe: 'declare-method-in-class' });
      return;
    }
    // `r.render = external`: a value written onto the member called, which the compiler cannot tell the function of.
    const assignment = this.writtenOnto(unknown);
    if (assignment) {
      const at = local ? `\`${this.codeLine(assignment)}\` at line ${this.lineOf(assignment)}` : `\`${this.foreignText(assignment)}\` (${this.host.position(assignment)})`;
      const value = returned.kind === this.kind.CallExpression || returned.kind === this.kind.NewExpression
        ? `what ${what} returns, which the compiler does not follow to every function it may return`
        : `${what}, which may be any function`;
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${at} puts there ${value}, and this call may run it. Declare the method in a class and make an instance of it ` +
        '(`class Done extends Base { override render(todo: Todo) { ... } }`, `new Done().render(todo)`), or write a function there the compiler ' +
        'sees, one written out or named (`r.render = renderDone`).', { recipe: 'declare-method-in-class' });
      return;
    }
    // What a Map, a ref or state keeps, lost where it is changed or handed on (see `lostKept`).
    const kept = this.keptLost.get(keyOf(unknown));
    if (kept) {
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${kept}. Keep a key there instead, and pick the function from an object written out: ` +
        '`const renders = { text: renderText, done: renderDone }`, `renders[kind](todo)`.', { recipe: 'keep-a-key' });
      return;
    }
    const { writer, holder } = this.changedHolder(unknown) ?? {};
    if (writer && holder) {
      // (A list another module returns: `return shared` there.)
      const name = holder.getSourceFile().fileName === this.file ? this.text(holder) : this.foreignText(holder);
      // (Declared under a type of its own, `Record<string, (t: Todo) => string>`, and picked from by any key: written out
      // under that type, its functions are still not taken from there (see `typedHolder`), so the fix says all of it at once.)
      const declaration = holder.kind === this.kind.VariableDeclaration ? holder : holder.parent?.kind === this.kind.VariableDeclaration ? holder.parent
        : holder.kind === this.kind.Identifier ? this.declarationOf(holder) : undefined;
      const declared = declaration?.kind === this.kind.VariableDeclaration ? declaration as Ast.VariableDeclaration : undefined;
      const picked = this.skipOuter(calleeNode);
      const key = picked.kind === this.kind.ElementAccessExpression ? this.skipOuter((picked as Ast.ElementAccessExpression).argumentExpression) : undefined;
      const anyKey = key && key.kind !== this.kind.StringLiteral && key.kind !== this.kind.NumericLiteral ? this.text(key) : undefined;
      const typename = call.kind === this.kind.CallExpression ? (call as Ast.CallExpression).arguments.map((argument) => this.carriedAt(argument)[0]).find((each) => !!each) : undefined;
      const parameter = typename ? `${typename.charAt(0).toLowerCase()}${typename.slice(1)}: ${typename}` : 'value: ...';
      const typed = declared?.type && declared.getSourceFile().fileName === this.file && this.isConstName(declared.name)
        ? `, without its type (${this.text(declared.type)}) and with each function's parameter typed instead ` +
          `(\`const ${name} = { key: (${parameter}) => ... }\`)` + (anyKey ? `, pick ${name}[${anyKey} as keyof typeof ${name}],` : ',')
        : '';
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but ${this.changedAt(name, writer, false)}. Write every function where "${name}" is declared${typed} and have no module change it ` +
        `(\`{ ...${name}, key: other }\` makes another object instead).`, { recipe: 'write-holder-out' });
      return;
    }
    // A factory that calls itself (`deep(n - 1)` in `deep`): followed so many calls deep, then this.
    // A const of this module written out under a type of its own that lets it hold any function (`const columns:
    // Record<string, (todo: Todo) => string> = { ... }`): what is written there is not all it may hold, so its functions are
    // not taken from there. Iterating it as the advice below says is what the code does already: the type is the cause.
    const typed = local ? this.typedHolder(returned) : undefined;
    if (typed) {
      const passed = call.kind === this.kind.CallExpression ? (call as Ast.CallExpression).arguments : [];
      const args = passed.length ? passed.map((argument) => this.text(argument)).join(', ') : '...';
      const typename = passed.map((argument) => this.carriedAt(argument)[0]).find((each) => !!each);
      const parameter = typename ? `${typename.charAt(0).toLowerCase()}${typename.slice(1)}: ${typename}` : 'value: ...';
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but "${typed.name}" is declared with a type of its own (${typed.type}), which lets it hold any function, so the compiler does ` +
        `not take its functions from what is written there. Declare "${typed.name}" without that type, with each function's parameter typed ` +
        `instead (\`const ${typed.name} = ${typed.list ? `[(${parameter}) => ...]` : `{ ${typed.key}: (${parameter}) => ... }`}\`), or call each function by ` +
        `a key written out (\`${typed.name}[${typed.list ? '0' : `'${typed.key}'`}](${args})\`).`,
        { recipe: 'call-function-list' });
      return;
    }
    // A member of an object another module exports as default, written in the export (`export default { summary: (t) => ... }`):
    // the compiler takes the functions of an object of another module from the const it is declared in.
    const member = this.calleeMember(calleeNode);
    const exported = member?.receiver && member.name ? this.defaultExportedObject(member.receiver, member.name) : undefined;
    if (exported) {
      const name = this.text(member!.receiver);
      this.report('error', codes.callbackUnbound, calleeNode,
        `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
        `query, but "${name}" is the object ${exported} exports as default, written in the export, and the compiler takes the functions of ` +
        `another module's object from the const it is declared in. Declare it in a const there and export that: \`const ${name} = { ... }; export default ${name};\`.`,
        { recipe: 'const-before-export' });
      return;
    }
    const own = returned.kind === this.kind.CallExpression && !this.isExternalCall(returned as Ast.CallExpression)
      ? this.calleeBodies(returned as Ast.CallExpression).find((fn) => fn.getSourceFile() === returned.getSourceFile() && fn.pos <= returned.pos && returned.end <= fn.end)
      : undefined;
    const iterated = !this.isFunctionLiteral(unknown) && !this.isListValue(returned) && this.isIterable(returned) &&
      !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(returned))).length;
    const why = this.isFunctionLiteral(unknown)
      ? `the function ${what} gets it from the call it is handed to, which the compiler does not follow back to what is passed`
      : iterated
        ? `what ${what} hands out when iterated is out of sight (the compiler follows the items of a list or a \`const\` Map written out that only reads use)`
      : own
        ? `${what} is a call of "${this.functionName(own) ?? 'the function'}" in itself, and the compiler follows what a call returns only ${CALLS_DEEP} calls deep`
      : returned.kind === this.kind.CallExpression || returned.kind === this.kind.NewExpression
        ? `${what} is a function that call returns, which the compiler does not follow to every function it may return`
        : `${what} may be any function`;
    this.report('error', codes.callbackUnbound, calleeNode,
      `Cannot see which functions "${callee}" may be: it is called with schema data, and what those functions read has to be added to the ` +
      `query, but ${why}. Call each function by its name, or where the list or object of the project that holds them is iterated: ` +
      '`columns.map((column) => column.cell(todo))`, `Object.values(cells).map((cell) => cell(todo))`, `cells[key](todo)`.', { recipe: 'call-function-list' });
  }

  /**
   * The functions a call of a member of a class, interface or object type of the project
   * may run (`base.render(todo)`, `this.draw(todo)`): the one the checker resolves, and
   * the member of that name of every class, object literal or assignment of the project
   * whose holder is of the receiver's type (an override in a subclass, a class or object
   * implementing an interface). Something it cannot tell (a getter, a parameter property,
   * a function out of sight), or an interface's or abstract member nothing implements, is
   * `unknown`. Undefined for any other callee.
   */
  protected memberImplementations(callee: Ast.Node): Passed | undefined {
    const k = this.kind;
    const member = this.calleeMember(callee);
    if (member?.name === undefined || member.receiver.kind === k.SuperKeyword) return undefined;
    const declarations: (Ast.Node | undefined)[] = (this.symbolAt(member.nameNode)?.declarations ?? []).map((handle) => !isExternalPath(handle.path) ? handle.resolve() : undefined);
    const typed = declarations.filter((declaration): declaration is Ast.Node => {
      const parent = declaration?.parent;
      return !!parent && (parent.kind === k.ClassDeclaration || parent.kind === k.ClassExpression || parent.kind === k.InterfaceDeclaration || parent.kind === k.TypeLiteral);
    });
    if (!typed.length) return undefined;
    const receiver = this.constraintOf(this.withoutNullish(this.typeAt(member.receiver)));
    // A cast can give a loose object the type of a class without giving it
    // the class's methods. What the checker names then need not be what runs.
    if (this.isLoose(receiver)) {
      const methods = typed.filter((declaration): declaration is FnNode => this.isFnNode(declaration) && !!declaration.body);
      return methods.length ? { fns: methods, params: [], unknown: member.receiver } : undefined;
    }
    const key = `${keyOf(callee)}`;
    // A call that gets every implementation of the project depends on modules it does not reach through imports, which may add
    // or drop one (see `Compiler.dependencyOf`).
    const dispatched = (passed: Passed | undefined) => {
      if (passed) this.typeDispatched = true;
      return passed;
    };
    if (this.implementations.has(key)) return dispatched(this.implementations.get(key));
    // Once per member and receiver type in the project: every call of `render` on a `Cell` shares the answer.
    const inTest = this.host.testOnlyForDispatch(this.file);
    // A copy may escape and stand in for an instance. A write to the copy
    // cannot change the named class itself, even when the copy is typed any.
    const dynamic = this.host.membersNamed(ANY_MEMBER);
    const distinct = dynamic.some((write) => write.created?.()) && this.classReceiver(member.receiver);
    const byType = `${member.name}:${receiver.id}:${typed.map((declaration) => keyOf(declaration)).join(',')}:${inTest}:${distinct}`;
    const name = member.name;
    const known = this.host.implementationsByType.get(byType, name, () => {
      const out: Passed = { fns: [], params: [] };
      const add = (fn: FnNode) => {
        if (!out.fns.some((other) => same(other, fn))) out.fns.push(fn);
      };
      for (const declaration of typed) {
        const fn = this.isFnNode(declaration) ? this.implementationOf(declaration) : undefined;
        if (fn?.body) add(fn);
        else if (declaration.kind === k.PropertyDeclaration || declaration.kind === k.GetAccessor) {
          // `render = (todo: Todo) => ...`: what the field holds.
          const found = this.host.memberFunctions({ member: declaration, holder: declaration.parent!, value: (declaration as Ast.PropertyDeclaration).initializer });
          for (const other of found.fns) add(other);
          out.params.push(...found.params);
          out.unknown ??= found.unknown;
        }
      }
      // The holders' types and whether each is the receiver's, in two round trips for all of them.
      // A class or object only test files make never reaches code other modules run (outside tests: a test's own call sees them).
      // (Also what a built-in writes under a name the compiler cannot tell: `Object.defineProperty(r, key, ...)`; not
      // a write onto an object that never leaves its binding, which only a call on that binding sees: see `writtenMembers`.)
      const candidates = [...this.host.membersNamed(name), ...dynamic].filter((candidate) => !(distinct && candidate.created?.()) &&
        !typed.some((declaration) => same(declaration, candidate.member)) &&
        (inTest || !this.host.testOnlyForDispatch(candidate.holder.getSourceFile().fileName)) && !candidate.local?.());
      this.prefetchTypes(candidates.filter((candidate) => !candidate.isStatic && candidate.holder.kind !== k.ClassExpression).map((candidate) => candidate.holder));
      const holders = candidates.map((candidate) => this.holderType(candidate));
      const checked = holders.map((holder, index) => ({ holder, index })).filter((entry): entry is { holder: Sync.Type; index: number } => !!entry.holder);
      const assignable = this.host.batch(checked.map(({ holder }) => this.checker.isTypeAssignableTo.gen(holder, receiver)));
      const admitted = new Set(checked.filter((_, at) => assignable[at]).map(({ index }) => index));
      for (const [index, candidate] of candidates.entries()) {
        if (!admitted.has(index)) continue;
        const found = this.host.memberFunctions(candidate);
        for (const fn of found.fns) add(fn);
        out.params.push(...found.params);
        out.unknown ??= found.unknown;
      }
      // A prototype set on a value of the receiver's type, in any module (`Object.setPrototypeOf(shared, Done.prototype)` of an
      // instance another module exports, `r.__proto__ = proto` in a function given one): what it holds under the name runs too.
      // (A value whose type says nothing, `any`, is any value: not taken for one of this type.)
      const prototypes = this.host.membersNamed(PROTOTYPE).filter((candidate) =>
        (candidate.member.kind !== k.CallExpression || candidate.builtin?.() !== false) &&
        (inTest || !this.host.testOnlyForDispatch(candidate.holder.getSourceFile().fileName)) && !candidate.local?.());
      if (prototypes.length) {
        const set = prototypes.map((candidate) => this.withoutNullish(this.typeAt(this.skipOuter(candidate.holder))));
        const onType = this.host.batch(set.map((holder) => this.checker.isTypeAssignableTo.gen(holder, receiver)));
        for (const [index, candidate] of prototypes.entries()) {
          if (!onType[index] || this.isLoose(set[index]!)) continue;
          const held = this.prototypeHolds(candidate, name, 0);
          for (const value of held.values) {
            const found = this.callbacksIn(value);
            for (const fn of found.fns) add(fn);
            out.params.push(...found.params);
            out.unknown ??= found.unknown;
          }
          out.unknown ??= held.unknown;
        }
      }
      // Nothing of the project implements it: what runs is out of sight. (An interface of props
      // nothing implements in an object or class is followed where elements pass them.)
      if (!out.fns.length && !out.params.length) {
        if (!typed.some((declaration) => declaration.parent?.kind === k.ClassDeclaration || declaration.parent?.kind === k.ClassExpression)) return undefined;
        out.unknown ??= typed[0];
      }
      return out;
    });
    this.implementations.set(key, known);
    return dispatched(known);
  }

  /**
   * Whether the place following a receiver stopped at is an object whose type was given up there: a parameter typed `any` or
   * `object` (`function track(x: any) { log(x); return x; }`) or an object `Object.create` makes of
   * another's prototype. What a call outside the project gives as `any` (`JSON.parse(text) as View`) is taken for what it is said to be.
   */
  private hiddenByAny(place: Ast.Node): boolean {
    const node = this.skipOuter(place);
    // (Not a type parameter: `function track<T>(x: T): T` keeps the type of what it is given.)
    const type = this.typeAt(node);
    if (!this.isLoose(type) || type.flags & this.host.backend.sync.TypeFlags.TypeParameter) return false;
    // (`Object.create(Base.prototype)` says which class it is.)
    const made = this.objectCall(node, 'create') ?? this.objectCreateOf(node, node.getSourceFile().fileName);
    if (made) return made.arguments.length !== 1 || this.calleeMember(made.arguments[0]!)?.name !== 'prototype';
    return node.kind === this.kind.Identifier && this.declarationOf(node)?.kind === this.kind.Parameter;
  }

  /** Object.create returns a new object, never the named class itself. */
  private classReceiver(receiver: Ast.Node): boolean {
    const k = this.kind;
    if (receiver.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(receiver);
    return declaration?.kind === k.ClassDeclaration && !isExternalPath(declaration.getSourceFile().fileName) &&
      !(declaration as Ast.ClassDeclaration).modifiers?.some((m) => m.kind === k.Decorator || m.kind === k.DeclareKeyword);
  }

  /**
   * Whether a call of a member is one of every implementation of the receiver's type
   * (`memberImplementations`) rather than of what callers pass for a parameter: a method or
   * field of a class, called on a parameter (`base.render(todo)`), which an exported
   * function may be given by a caller out of sight.
   */
  protected dispatchesByType(callee: Ast.Node): boolean {
    const k = this.kind;
    return this.classMethodCall(callee) && !!this.paramPathOf(callee) && !!this.memberImplementations(callee);
  }

  /** Whether a callee is a member declared by a class of the project (`base.render`, `this.draw`). */
  protected classMethodCall(callee: Ast.Node): boolean {
    const k = this.kind;
    const member = this.calleeMember(callee);
    if (member?.name === undefined || member.receiver.kind === k.SuperKeyword) return false;
    return (this.symbolAt(member.nameNode)?.declarations ?? []).some((handle) => {
      if (isExternalPath(handle.path)) return false;
      const parent = handle.resolve()?.parent;
      return !!parent && (parent.kind === k.ClassDeclaration || parent.kind === k.ClassExpression);
    });
  }

  /** The type of what holds a member of the index: a class's instances (its constructor, for a static member), an object literal, the object an assignment writes to. */
  private holderType(candidate: Member): Sync.Type | undefined {
    const k = this.kind;
    const holder = candidate.holder;
    if (holder.kind === k.ClassDeclaration || holder.kind === k.ClassExpression) {
      const name = (holder as Ast.ClassDeclaration).name;
      // A static member: the class itself (`typeof Fmt`), the type of its name as a value.
      if (candidate.isStatic) {
        const symbol = name && this.symbolAt(name);
        return symbol ? this.checker.getTypeOfSymbol(symbol) : undefined;
      }
      // A class expression (`const Done = class extends Base {}`, a mixin's `return class extends base {}`)
      // types as its constructor: its instances are what that makes.
      if (holder.kind === k.ClassExpression) {
        const [made] = this.checker.getSignaturesOfType(this.typeAt(holder), this.host.backend.sync.SignatureKind.Construct);
        return made ? this.checker.getReturnTypeOfSignature(made) : undefined;
      }
      return this.typeAt(holder);
    }
    return this.withoutNullish(this.typeAt(holder));
  }

  /**
   * Every member this module writes under a name, for the project's index (`Host.membersNamed`):
   * methods, fields, accessors and parameter properties of classes; properties and methods of
   * object literals; assignments to a property (`registry.cell = fn`, `registry['cell'] = fn`).
   */
  membersNamed(name: string): readonly Member[] {
    if (!this.members) {
      const k = this.kind;
      const entries: [string | Ast.Node, Member][] = [];
      const computed: Ast.Node[] = [];
      const add = (key: string | Ast.Node | undefined, entry: Member) => {
        if (key === undefined) return;
        if (typeof key !== 'string' && key.kind === k.ComputedPropertyName) {
          const expression = this.skipOuter((key as Ast.ComputedPropertyName).expression);
          if (expression.kind === k.Identifier || expression.kind === k.PropertyAccessExpression) computed.push(expression);
        }
        entries.push([key, entry]);
      };
      const clone = this.sourceFile.text.includes(CLONE);
      const isStatic = (node: Ast.Node) => !!(node as { modifiers?: readonly Ast.Node[] }).modifiers?.some((modifier) => modifier.kind === k.StaticKeyword);
      const visit = (node: Ast.Node): void => {
        const parent = node.parent;
        if ((node.kind === k.MethodDeclaration || node.kind === k.PropertyDeclaration || node.kind === k.GetAccessor || node.kind === k.SetAccessor ||
            node.kind === k.PropertyAssignment || node.kind === k.ShorthandPropertyAssignment) && parent &&
            (parent.kind === k.ClassDeclaration || parent.kind === k.ClassExpression || parent.kind === k.ObjectLiteralExpression)) {
          const named = (node as Ast.MethodDeclaration).name;
          const value = node.kind === k.PropertyDeclaration ? (node as Ast.PropertyDeclaration).initializer
            : node.kind === k.PropertyAssignment ? (node as Ast.PropertyAssignment).initializer
            : node.kind === k.ShorthandPropertyAssignment ? (node as Ast.ShorthandPropertyAssignment).name : undefined;
          add(named, { member: node, holder: parent, value, isStatic: isStatic(node) });
        } else if (node.kind === k.Parameter && parent?.kind === k.Constructor && (node as { modifiers?: readonly Ast.Node[] }).modifiers?.length &&
            (node as Ast.ParameterDeclaration).name.kind === k.Identifier) {
          // `constructor(private cell: Cell)`: a field set to whatever is passed.
          add(((node as Ast.ParameterDeclaration).name as Ast.Identifier).text, { member: node, holder: parent.parent });
        } else if (this.isAssignment(node)) {
          const left = this.skipOuter(node.left);
          const access = this.calleeMember(left);
          if (access) {
            const entry = { member: left, holder: access.receiver, value: node.right, local: this.stays(access.receiver) };
            if (access.name === undefined) this.computedWrites.push(entry);
            else add(access.name, entry);
          }
        } else if (clone && node.kind === k.Identifier && this.clones.has((node as Ast.Identifier).text)) {
          this.indexClone(node as Ast.Identifier, add);
        } else if (node.kind === k.CallExpression) {
          for (const write of this.builtinMemberWrites(node as Ast.CallExpression, false)) {
            const global = this.globalWrite(node as Ast.CallExpression);
            const stays = this.stays(write.entry.holder);
            const entry = { ...write.entry, builtin: global, local: framed(() => !global() || stays()) };
            if (write.name === ANY_MEMBER) {
              entry.created = this.createdObject(entry.holder);
              const clones = this.clonesInto(node as Ast.CallExpression);
              entry.local = framed(() => !global() || stays() || clones());
            }
            add(write.name, entry);
          }
        }
        node.forEachChild(visit);
      };
      this.sourceFile.forEachChild(visit);
      // A lookup can reach a module before prepare runs. Ask about its computed
      // keys together, then index them in source order alongside the plain names.
      if (computed.length > 1) this.prefetchTypes(computed);
      const all = new Map<string, Member[]>();
      for (const [key, entry] of entries) {
        const named = typeof key === 'string' ? key : this.nameOfProperty(key);
        if (named === undefined) continue;
        const list = all.get(named) ?? [];
        list.push(entry);
        all.set(named, list);
      }
      this.members = all;
    }
    return this.members.get(name) ?? [];
  }

  /** Indexes a use of `cloneElement` under its name: a call, with the props it sets, or a use as a value, which may set any. */
  private indexClone(name: Ast.Identifier, add: (key: string, entry: Member) => void): void {
    const k = this.kind;
    const parent = name.parent;
    if (parent.kind === k.ImportSpecifier) {
      this.clones.add((parent as Ast.ImportSpecifier).name.text);
      return;
    }
    // (`typeof cloneElement`, or a function of the project by that name: what is called by the name is indexed where it is called.)
    if (parent.kind === k.TypeQuery || parent.kind === k.FunctionDeclaration) return;
    let callee: Ast.Node = parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, name) ? parent : name;
    while (callee.parent.kind === k.ParenthesizedExpression) callee = callee.parent;
    const call = callee.parent;
    if (call.kind !== k.CallExpression || !same((call as Ast.CallExpression).expression, callee)) return add(CLONE, { member: name, holder: name });
    add(CLONE, { member: call, holder: call });
  }

  /**
   * The props this module's calls of `cloneElement(element, props, ...children)` may set on the element: an element's own
   * attributes do not say what its component gets when one of these reaches it (see `Places.clonesOf`).
   */
  clonedProps(): ClonedProps {
    if (this.cloned) return this.cloned;
    const k = this.kind;
    const names = new Set<string>();
    const at = new Map<string, Ast.Node>();
    let any: Ast.Node | undefined;
    for (const { member } of this.membersNamed(CLONE)) {
      // (A member the module writes under that name is no call: what calls it is not known to clone.)
      if (member.kind !== k.CallExpression) {
        if (member.kind === k.Identifier) any ??= member;
        continue;
      }
      const [element, props, ...children] = (member as Ast.CallExpression).arguments;
      const add = (name: string) => {
        names.add(name);
        if (!at.has(name)) at.set(name, member);
      };
      const typed = (node: Ast.Node) => {
        const type = this.typeAt(node);
        const { TypeFlags } = this.host.backend.sync;
        for (const each of type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type]) {
          if (each.flags & (TypeFlags.Undefined | TypeFlags.Null | TypeFlags.BooleanLiteral)) continue;
          if (this.isLoose(each) || each.flags & TypeFlags.TypeParameter || this.checker.getIndexInfosOfType(each).length) any ??= member;
          else for (const property of this.checker.getPropertiesOfType(each)) add(property.name);
        }
      };
      if (children.length) add('children');
      if (element?.kind === k.SpreadElement || props?.kind === k.SpreadElement) any ??= member;
      if (!props || props.kind === k.SpreadElement) continue;
      const literal = this.skipOuter(props);
      if (literal.kind !== k.ObjectLiteralExpression) {
        typed(literal);
        continue;
      }
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        if (property.kind === k.SpreadAssignment) {
          typed((property as Ast.SpreadAssignment).expression);
          continue;
        }
        const key = (property as Ast.PropertyAssignment).name;
        const name = this.nameOfProperty(key);
        const several = name === undefined && key.kind === k.ComputedPropertyName ? this.computedNames((key as Ast.ComputedPropertyName).expression) : name === undefined ? undefined : [name];
        if (several) several.forEach(add);
        else any ??= member;
      }
    }
    return (this.cloned = { names, any, at });
  }

  /**
   * The members a call of a built-in writes onto its first argument, for `membersNamed`:
   * `Object.defineProperty(r, 'render', { value })` and `Reflect.defineProperty`,
   * `Object.defineProperties(r, { render: { value } })`, `Object.assign(r, { render })`, and
   * under `PROTOTYPE` the prototype `Object.setPrototypeOf(r, P)` and `Reflect.setPrototypeOf`
   * give it. A value the compiler cannot tell (a getter, a descriptor or source not written
   * out) is an entry without one; a name it cannot tell is under `ANY_MEMBER`.
   */
  protected builtinMemberWrites(call: Ast.CallExpression, settled = true): { name: string; entry: Member }[] {
    const k = this.kind;
    // (By the callee as written first: this is asked of every call of every module the index reads.)
    const callee = this.skipOuter(call.expression);
    const written = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
      : callee.kind === k.ElementAccessExpression ? this.literalKey((callee as Ast.ElementAccessExpression).argumentExpression) : undefined;
    if (written === undefined || !BUILTIN_WRITES.has(written)) return [];
    // (Unsettled, for the index: `Object` and `Reflect` as written, whether they are the globals asked of an entry when it is used, see `builtin`.)
    const receiver = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
    const spelled = receiver.kind === k.Identifier ? (receiver as Ast.Identifier).text : undefined;
    if (spelled !== 'Object' && spelled !== 'Reflect') return [];
    const member = { name: written };
    const object = spelled === 'Object';
    if (settled && !this.isGlobalObject(receiver, spelled)) return [];
    const [target, ...rest] = call.arguments;
    if (!target || target.kind === k.SpreadElement) return [];
    const out: { name: string; entry: Member }[] = [];
    const unknown = (name: string) => out.push({ name, entry: { member: call, holder: target } });
    // `{ value: f }`: f; `{ get() {...} }` or a descriptor not written out: unknown.
    const described = (name: string, descriptor: Ast.Node | undefined) => {
      const literal = descriptor && this.skipOuter(descriptor);
      if (literal?.kind !== k.ObjectLiteralExpression) return unknown(name);
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        const key = property.kind === k.SpreadAssignment ? undefined : this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (key === 'get' || key === 'set' || key === undefined) return unknown(name);
        if (key !== 'value') continue;
        const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : property;
        out.push({ name, entry: { member: call, holder: target, value } });
      }
    };
    // `{ render, done: f, ...more }`: each property it gives, and any name for a spread or a source not written out.
    const given = (source: Ast.Node, each: (name: string, value: Ast.Node) => void) => {
      let literal = this.skipOuter(source);
      // `Object.assign(View.prototype, replacement)` of a `const` of this module written out that nothing writes into.
      if (literal.kind === k.Identifier) {
        const variable = this.declarationOf(literal);
        const initializer = variable?.kind === k.VariableDeclaration && variable.getSourceFile().fileName === this.file &&
          this.isConstName((variable as Ast.VariableDeclaration).name) ? (variable as Ast.VariableDeclaration).initializer : undefined;
        if (initializer && this.skipOuter(initializer).kind === k.ObjectLiteralExpression && !this.assignedWrite(variable as Ast.VariableDeclaration)) {
          literal = this.skipOuter(initializer);
        }
      }
      if (literal.kind !== k.ObjectLiteralExpression) return unknown(ANY_MEMBER);
      for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
        const name = property.kind === k.SpreadAssignment ? undefined : this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (name === undefined) {
          unknown(ANY_MEMBER);
          continue;
        }
        each(name, property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : property);
      }
    };
    if (member.name === 'defineProperty') {
      const name = rest[0] && this.literalKey(rest[0]);
      described(name ?? ANY_MEMBER, rest[1]);
    } else if (member.name === 'defineProperties' && object) {
      if (rest[0]) given(rest[0], (name, descriptor) => described(name, descriptor));
    } else if (member.name === 'assign' && object) {
      for (const source of rest) {
        if (source.kind === k.SpreadElement) unknown(ANY_MEMBER);
        else given(source, (name, value) => out.push({ name, entry: { member: call, holder: target, value } }));
      }
    } else if (member.name === 'setPrototypeOf' && rest[0]) {
      out.push({ name: PROTOTYPE, entry: { member: call, holder: target, value: rest[0] } });
    }
    return out;
  }

  /**
   * Whether a holder is a binding of an object made there (`const r = new Base()`, a literal)
   * that never leaves it: each use reads or writes a member of it (`r.render(todo)`,
   * `r.render = f`) or is what a built-in writes onto (`Object.defineProperty(r, ...)`).
   */
  /** Whether a call the index took for a built-in's write is one (`Object` is the global), answered once. */
  private globalWrite(call: Ast.CallExpression): Lazy<boolean> {
    let answer: boolean | undefined;
    return framed(() => (answer ??= this.builtinMemberWrites(call).length > 0));
  }

  private createdObject(holder: Ast.Node): Lazy<boolean> {
    let answer: boolean | undefined;
    return framed(() => (answer ??= this.objectCreateOf(holder) !== undefined));
  }

  /** The `Object.create(...)` a `const` of this module (of `file`) that `holder` names is made by. */
  private objectCreateOf(holder: Ast.Node, file = this.file): Ast.CallExpression | undefined {
    const k = this.kind;
    const node = this.skipOuter(holder);
    const declared = node.kind === k.Identifier && this.declarationOf(node);
    if (!declared || declared.kind !== k.VariableDeclaration || declared.getSourceFile().fileName !== file) return undefined;
    const { name, initializer } = declared as Ast.VariableDeclaration;
    return initializer && name.kind === k.Identifier && this.isConstName(name) ? this.objectCall(initializer, 'create') : undefined;
  }

  /** `Object.<name>(...)`, a call of the global's. */
  private objectCall(node: Ast.Node | undefined, name: string): Ast.CallExpression | undefined {
    const call = node && this.skipOuter(node);
    const member = call?.kind === this.kind.CallExpression && this.calleeMember((call as Ast.CallExpression).expression);
    return member && member.name === name && this.isGlobalObject(member.receiver, 'Object') ? call as Ast.CallExpression : undefined;
  }

  /**
   * Whether a call gives a copy of an object that object's own members, `const copy = Object.create(Object.getPrototypeOf(error));
   * Object.defineProperties(copy, Object.getOwnPropertyDescriptors(error))` (or `Object.assign(copy, error)`): a member of the
   * copy is the one the object holds under that name, so the call puts no function anywhere that was not there.
   */
  private clonesInto(call: Ast.CallExpression): Lazy<boolean> {
    const check = () => {
      const [target, source, more] = call.arguments;
      if (!target || !source || more) return false;
      const named = (node: Ast.Node | undefined) => {
        const name = node && this.skipOuter(node);
        const declaration = name?.kind === this.kind.Identifier ? this.declarationOf(name) as Ast.VariableDeclaration | undefined : undefined;
        return declaration && declaration.name?.kind === this.kind.Identifier &&
          !this.assignedWrite(declaration) && !this.writesOf(declaration.name).length ? declaration : undefined;
      };
      const from = named(this.objectCall(call, 'defineProperties') ? this.objectCall(source, 'getOwnPropertyDescriptors')?.arguments[0]
        : this.objectCall(call, 'assign') && source);
      if (!from) return false;
      const made = this.objectCreateOf(target);
      return made?.arguments.length === 1 && same(named(this.objectCall(made.arguments[0], 'getPrototypeOf')?.arguments[0]), from);
    };
    let answer: boolean | undefined;
    return framed(() => (answer ??= check()));
  }

  private stays(holder: Ast.Node): Lazy<boolean> {
    let answer: boolean | undefined;
    return framed(() => (answer ??= this.staysLocal(holder)));
  }

  private staysLocal(holder: Ast.Node): boolean {
    const k = this.kind;
    const node = this.skipOuter(holder);
    if (node.kind !== k.Identifier) return false;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return false;
    const variable = declaration as Ast.VariableDeclaration;
    const made = variable.initializer && this.skipOuter(variable.initializer);
    if (!made || (made.kind !== k.NewExpression && made.kind !== k.ObjectLiteralExpression) || variable.name.kind !== k.Identifier) return false;
    if (this.exportedAs(variable) !== undefined) return false;
    const name = (variable.name as Ast.Identifier).text;
    let stays = true;
    const visit = (at: Ast.Node): void => {
      if (!stays) return;
      if (at.kind === k.Identifier && (at as Ast.Identifier).text === name && !same(at, variable.name) && same(this.declarationOf(at), variable)) {
        let use: Ast.Node = at;
        while (use.parent && this.isWrapper(use.parent)) use = use.parent;
        const parent = use.parent;
        const member = parent && (parent.kind === k.PropertyAccessExpression || parent.kind === k.ElementAccessExpression) && same((parent as Ast.PropertyAccessExpression).expression, use);
        const written = parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).arguments[0], use) &&
          this.builtinMemberWrites(parent as Ast.CallExpression).length > 0;
        if (!member && !written) stays = false;
        return;
      }
      at.forEachChild(visit);
    };
    (variable.parent?.parent?.parent ?? this.sourceFile).forEachChild(visit);
    return stays;
  }

  /**
   * The member name a node writes onto a value, as `membersNamed` indexes it: the target of an
   * assignment (`r.render = f`), or a built-in's write (`Object.defineProperty(r, 'render', ...)`,
   * `PROTOTYPE` for `Object.setPrototypeOf`, `ANY_MEMBER` for a name it cannot tell, see `builtinMemberWrites`).
   */
  private memberWrite(node: Ast.Node): string | undefined {
    const k = this.kind;
    if (node.kind === k.CallExpression) {
      const writes = this.builtinMemberWrites(node as Ast.CallExpression);
      return writes.some((write) => write.name === ANY_MEMBER) ? 'a member' : writes[0]?.name;
    }
    const parent = node.parent;
    if (!parent || !this.isAssignment(parent) || !same(this.skipOuter(parent.left), node)) return undefined;
    return this.calleeMember(node)?.name ?? 'a member';
  }

  /** The member write `value` is the value of (`r.render = value`), for errors about what it puts there. */
  private writtenOnto(value: Ast.Node): Ast.BinaryExpression | undefined {
    let node: Ast.Node = value;
    while (node.parent && this.isWrapper(node.parent)) node = node.parent;
    const parent = node.parent;
    if (!parent || !this.isAssignment(parent) || !same(parent.right, node)) return undefined;
    const left = this.skipOuter(parent.left);
    return left.kind === this.kind.PropertyAccessExpression || left.kind === this.kind.ElementAccessExpression ? parent as Ast.BinaryExpression : undefined;
  }

  /**
   * What the project writes onto an instance of a class it makes (`new Base()`) under a member
   * name, after it is made: onto the prototype of its class or one it extends
   * (`Card.prototype.render = f`, in any module), onto the binding that holds it, when that is
   * `binding` (`r.render = f`, `Object.defineProperty(r, 'render', { value: f })`,
   * `Object.assign(r, { render })`, see `builtinMemberWrites`), and onto a value the compiler does not
   * follow to where it is made (a parameter, `this.r`) whose type it may be, matched as
   * `memberImplementations` matches implementations. A prototype set on it gives what that
   * holds (`Object.setPrototypeOf(r, Derived.prototype)`, `r.__proto__ = proto`). `unknown`: a
   * write whose value the compiler cannot tell.
   */
  protected writtenMembers(instance: Ast.NewExpression, name: string, depth: number, binding?: Ast.Node, own = false): PropertyValues {
    const k = this.kind;
    const none: PropertyValues = { values: [], params: [], unknown: undefined, definite: false };
    // Any module may write one, also one this module does not reach through imports (see `Compiler.dependencyOf`).
    this.typeDispatched = true;
    // (The checker is asked nothing where the project writes no such member: most calls on an instance.)
    const isWrite = (entry: Member) => entry.member.kind === k.PropertyAccessExpression || entry.member.kind === k.ElementAccessExpression ||
      (entry.member.kind === k.CallExpression && entry.builtin?.() !== false);
    const entries = [...this.host.membersNamed(name), ...this.host.membersNamed(PROTOTYPE), ...this.host.membersNamed(ANY_MEMBER)].filter(isWrite);
    if (!entries.length) return none;
    const type = this.withoutNullish(this.typeAt(instance));
    if (this.isLoose(type)) return none;
    const chain = this.classesOf(this.skipOuter(instance.expression));
    // Where each applies: the prototype of a class, a binding, or any value of a type.
    const scoped = entries.map((entry): { entry: Member; classes?: readonly Ast.ClassLikeDeclaration[]; declared?: Ast.Node; onPrototype?: boolean } => {
      const holder = this.skipOuter(entry.holder);
      const access = this.calleeMember(holder);
      // `View.prototype`: that class's. (`C.prototype` of a parameter or a loop's binding, `for (const C of [View, Other])`:
      // the prototype of any class of its type, below.)
      if (access?.name === 'prototype') {
        const classes = this.classesOf(this.skipOuter(access.receiver));
        if (classes.length) return { entry, classes, onPrototype: true };
        return { entry, onPrototype: true };
      }
      // A binding that holds an object made there (`const r = new Base()`): its writes are its own. An alias (`const s = r`)
      // or anything else may be any value of its type.
      const declared = holder.kind === k.Identifier ? this.declarationOf(holder) : undefined;
      const made = declared?.kind === k.VariableDeclaration && (declared as Ast.VariableDeclaration).initializer &&
        this.skipOuter((declared as Ast.VariableDeclaration).initializer!);
      if (made && (made.kind === k.NewExpression || made.kind === k.ObjectLiteralExpression)) return { entry, declared };
      return { entry };
    });
    const typed = scoped.filter((scope) => !scope.classes && !scope.declared);
    const key = `${name}:${type.id}`;
    const byType = this.host.writesByType.get(key, () => {
      const holders = typed.map(({ entry }) => this.withoutNullish(this.typeAt(this.skipOuter(entry.holder))));
      const assignable = this.host.batch(holders.map((holder) => this.checker.isTypeAssignableTo.gen(holder, type)));
      // (A value whose type says nothing, `any`, is any value: not taken for one of this type; but a prototype of one,
      // `(C as any).prototype.render = f`, may be this class's: what it writes is unknown, see below.)
      return {
        values: typed.filter((_, index) => assignable[index] && !this.isLoose(holders[index]!)).map(({ entry }) => entry.member),
        loose: typed.filter((scope, index) => scope.onPrototype && this.isLoose(holders[index]!)).map(({ entry }) => entry.member),
      };
    });
    const out: PropertyValues = { ...none };
    for (const { entry, classes, declared, onPrototype } of scoped) {
      const loose = byType.loose?.some((member) => same(member, entry.member));
      const applies = classes ? classes.length > 0 && chain.some((cls) => same(cls, classes[0]!))
        : declared ? !!binding && same(declared, binding)
        : loose || byType.values.some((member) => same(member, entry.member));
      if (!applies) continue;
      const named = entry.member.kind === k.CallExpression ? undefined : this.calleeMember(entry.member)?.name;
      const prototype = named === PROTOTYPE || (entry.member.kind === k.CallExpression && this.calleeMember((entry.member as Ast.CallExpression).expression)?.name === 'setPrototypeOf');
      // An instance's own field is what it holds, whatever is written onto a prototype, its own or one it is given.
      if (own && (onPrototype || prototype)) continue;
      if (loose) {
        out.unknown ??= entry.member;
        continue;
      }
      if (!prototype) {
        if (entry.value) out.values.push(entry.value);
        else out.unknown ??= entry.member;
        continue;
      }
      const held = this.prototypeHolds(entry, name, depth);
      out.values.push(...held.values);
      if (held.unknown) out.unknown ??= held.unknown;
    }
    return out;
  }

  /**
   * What a prototype set on a value (`Object.setPrototypeOf(r, P)`, `Reflect.setPrototypeOf`, `r.__proto__ = P`)
   * holds under a member name: of `Derived.prototype`, what an instance of Derived holds there; of an object written
   * out, what it holds; of `null`, nothing. `unknown` (the write) for anything else.
   */
  private prototypeHolds(entry: Member, name: string, depth: number): { values: Ast.Node[]; unknown?: Ast.Node } {
    const k = this.kind;
    const proto = entry.value && this.skipOuter(entry.value);
    if (!proto || proto.kind === k.NullKeyword) return { values: [] };
    const access = this.calleeMember(proto);
    const held = access?.name === 'prototype' ? this.classMember(this.classesOf(this.skipOuter(access.receiver)), name) : undefined;
    if (held === 'unknown') return { values: [], unknown: entry.member };
    if (held) return { values: Array.isArray(held) ? [...held] : [held as Ast.Node] };
    const found = this.propertyValues(proto, name, depth + 1);
    return { values: [...found.values], unknown: found.unknown || found.params.length || !found.values.length ? entry.member : undefined };
  }

  /** The functions a member of the index holds: a method; what a field, property or assignment holds (`callbacksIn`); an accessor or parameter property is something unknown. */
  memberFunctions(entry: Member): Passed {
    const k = this.kind;
    const node = entry.member;
    // A built-in's write whose value is not written out (`{ get() {...} }`): unknown.
    if (node.kind === k.CallExpression && !entry.value) return { fns: [], params: [], unknown: node };
    if (node.kind === k.MethodDeclaration) {
      const fn = this.implementationOf(node as FnNode);
      // An abstract method, or an overload signature without an implementation, runs nothing of its own.
      return { fns: fn?.body ? [fn] : [], params: [] };
    }
    // A getter: what it returns. (One returning what a setter keeps, `this.#render`, returns a field: unknown.)
    if (node.kind === k.GetAccessor) {
      const returned = this.returnedExpressions(node as Ast.GetAccessorDeclaration);
      if (!returned) return { fns: [], params: [], unknown: node };
      const found: Passed & { unknown?: Ast.Node } = { fns: [], params: [] };
      for (const value of returned) this.callbacksIn(value, found);
      return { fns: [...found.fns], params: [...found.params], unknown: found.unknown };
    }
    if (node.kind === k.Parameter) return { fns: [], params: [], unknown: node };
    if (node.kind === k.SetAccessor || !entry.value) return { fns: [], params: [] };
    // A value that is no function (`count = 0`, a string): nothing to run.
    if (!this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(entry.value))).length) return { fns: [], params: [] };
    const found = this.callbacksIn(entry.value);
    return { fns: [...found.fns], params: [...found.params], unknown: found.unknown };
  }

  /** Records a module this one passes functions to that it calls with schema data (see `callbackFeeds`). */
  private feedCallbacks(target: FnNode): void {
    const file = target.getSourceFile().fileName;
    this.feeds.add(file);
    this.callbackFeeds.add(file);
  }

  /**
   * For `functionMemberNames`: whether an `Object.assign` whose sources are not written out may copy a function onto its
   * target, by the sources' types (a property or an index typed as a function, or a type that does not say). Schema data
   * gives none of the project's: a field with arguments is read by a call of the runtime's. Any other write under a name
   * the compiler cannot tell may.
   */
  private assignGivesFunction(entry: Member): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const call = entry.member;
    if (entry.value || call.kind !== k.CallExpression) return true;
    const callee = this.skipOuter((call as Ast.CallExpression).expression);
    if (callee.kind !== k.PropertyAccessExpression || (callee as Ast.PropertyAccessExpression).name.text !== 'assign') return true;
    const mayBeFunction = (type: Sync.Type, depth: number): boolean => {
      const member = this.withoutNullish(type);
      if (depth > 4 || this.isLoose(member)) return true;
      if (member.flags & TypeFlags.Union) return (member as Sync.UnionOrIntersectionType).getTypes().some((each) => mayBeFunction(each, depth + 1));
      return this.facts.callSignaturesOf(member).length > 0 || member.getSymbol()?.name === 'Function';
    };
    const gives = (type: Sync.Type, depth: number): boolean => {
      const source = this.withoutNullish(type);
      if (depth > 4 || this.isLoose(source)) return true;
      if (source.flags & (TypeFlags.Union | TypeFlags.Intersection)) {
        return (source as Sync.UnionOrIntersectionType).getTypes().some((each) => gives(each, depth + 1));
      }
      if (!(source.flags & TypeFlags.Object)) return false;
      const declarations = source.getSymbol()?.declarations ?? [];
      if (declarations.length && declarations.every((handle) => handle.path === this.host.generatedPath)) return false;
      if (this.checker.getIndexInfosOfType(source).some((info) => mayBeFunction(info.valueType, 0))) return true;
      return this.facts.typesOfSymbols(this.checker.getPropertiesOfType(source)).some((property) => mayBeFunction(property, 0));
    };
    return (call as Ast.CallExpression).arguments.slice(1).some((source) => source.kind === k.SpreadElement || gives(this.typeAt(source), 0));
  }

  /**
   * The names of the members this module writes (see `membersNamed`) that may hold a
   * function: a call of a member of that name elsewhere may run it (`memberImplementations`),
   * in a module that need not import this one. For questions about one part of the project
   * (see scope.ts).
   */
  functionMemberNames(): string[] {
    this.membersNamed('');
    const entries = [...this.members!.values()].flat();
    this.prefetchTypes(entries.flatMap((entry) => (entry.value ? [entry.value] : [])));
    const names = new Set<string>();
    const holds = (entry: Member) => {
      const found = this.memberFunctions(entry);
      return found.fns.length > 0 || found.params.length > 0 || !!found.unknown;
    };
    for (const [name, list] of this.members!) {
      if (name !== ANY_MEMBER && name !== PROTOTYPE) {
        if (list.some(holds)) names.add(name);
        continue;
      }
      // A member written under a name the compiler cannot tell, or a prototype set: a call runs it when its
      // receiver's type admits the object's (`memberImplementations`), so the call names a member of that type
      // (or of the prototype's). An object of a type that names none, or `any`: the name itself, which no text holds.
      for (const entry of list) {
        // An object that never leaves its binding: no call elsewhere receives it. `Object.assign(target, todo)`: what
        // it copies are the sources' own properties, none of which is a function when their types say so.
        if (entry.local?.() || (name === ANY_MEMBER && (!holds(entry) || !this.assignGivesFunction(entry)))) continue;
        // The object's type, the prototype's, and the object as the built-in returns it (`Object.assign({}, props)`:
        // `{} & typeof props`; `Object.setPrototypeOf` returns `any`, which says nothing).
        const types = [this.holderType(entry), ...(name === PROTOTYPE && entry.value ? [this.withoutNullish(this.typeAt(entry.value))] : [])];
        const returned = name === ANY_MEMBER && entry.member.kind === this.kind.CallExpression ? this.withoutNullish(this.typeAt(entry.member)) : undefined;
        const propertyNames = (type: Sync.Type | undefined) => (type && !this.isLoose(type) ? this.checker.getPropertiesOfType(type).map((property) => property.name) : []);
        const named = [...types, returned].flatMap(propertyNames);
        if (!named.length || types.some((type) => type && this.isLoose(type))) names.add(name);
        for (const each of named) names.add(each);
      }
    }
    return [...names];
  }

  /**
   * The contexts this module provides (`<Ctx value={...}>`, `<Ctx.Provider value={...}>`) whose
   * value may hold a function that takes schema data: a reader that calls it runs what this
   * module puts there (`contextFunctionsOf`), wherever the reader is. For questions about one
   * part of the project (see scope.ts).
   */
  providedFunctionContexts(): Ast.VariableDeclaration[] {
    const k = this.kind;
    const { ObjectFlags, TypeFlags } = this.host.backend.sync;
    const out: Ast.VariableDeclaration[] = [];
    // Whether a value of a type may be or hold a function called with schema data, a few levels down.
    const holds = (type: Sync.Type, depth: number): boolean => {
      const value = this.withoutNullish(type);
      if (this.isLoose(value)) return true;
      if (value.flags & TypeFlags.Union) return (value as Sync.UnionOrIntersectionType).getTypes().some((member) => holds(member, depth));
      if (this.facts.callSignaturesOf(value).length) return this.fixedDataParameters(value).length > 0;
      if (!(value.flags & TypeFlags.Object) || this.facts.carried(value).length) return false;
      if (depth > 3) return true;
      return this.checker.getPropertiesOfType(value).some((property) => {
        const held = this.facts.propertyType(value, property.name);
        return !!held && holds(held, depth + 1);
      });
    };
    for (const node of this.prepare().calls) {
      const named = this.providerNamed(node);
      const declaration = named && this.declarationOf(named);
      if (declaration?.kind !== k.VariableDeclaration || out.some((other) => same(other, declaration))) continue;
      const variable = declaration as Ast.VariableDeclaration;
      if (!this.isContextCreation(variable.initializer)) continue;
      const type = this.typeAt(variable.name);
      const reference = type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference;
      const [value] = reference ? this.facts.typeArguments(type) : [];
      if (!value || holds(value, 0)) out.push(variable);
    }
    return out;
  }

  /** A call of a callback parameter with schema data of fixed types: `onSelect(todo)`, `props.renderItem(item)`. */
  protected callbackSlot(node: CallLike): { param: ParamPath; fixed: readonly number[] } | undefined {
    const k = this.kind;
    if (node.kind !== k.CallExpression) return undefined;
    const callee = (node as Ast.CallExpression).expression;
    const inner = this.skipOuter(callee);
    if (inner.kind === k.PropertyAccessExpression) {
      // A method of schema data or of a list (`todo.comments(...)`, `props.todos.map(...)`) is no callback.
      const receiver = this.typeAt((inner as Ast.PropertyAccessExpression).expression);
      if (this.facts.direct(receiver).length || this.isListValue((inner as Ast.PropertyAccessExpression).expression)) return undefined;
    }
    const param = this.paramPathOf(callee);
    if (!param?.fn.body) return undefined;
    const fixed = this.fixedDataParameters(this.typeAt(callee));
    return fixed.length ? { param, fixed } : undefined;
  }

  /** What a call passes for a parameter of the function it calls: argument `index`, then `path` into it. */
  private passedAt(call: Ast.CallExpression, index: number, path: readonly string[]): Value {
    return this.passedIn(this.argumentsAt(call, index), path);
  }

  /** What the arguments `args` pass at `path` into them. */
  private passedIn(args: readonly Ast.Node[], path: readonly string[]): Value {
    const values = args.map((arg) => {
      let value = this.resolve(arg);
      for (const segment of path) {
        if (value.why && !value.targets.length) break;
        value = this.memberOf(value, segment, arg, undefined);
      }
      return value;
    });
    return values.length ? this.mergeLost(values) : EMPTY;
  }

  /**
   * What a call may pass as its parameter `index`: the argument there, the element of a
   * spread array written out (`cb(...[a, b])`, `const args = [a] as const; cb(...args)`),
   * and from a spread of anything else on, any element of it or any argument after it.
   */
  protected argumentsAt(call: Ast.CallExpression | Ast.NewExpression, index: number): Ast.Node[] {
    return this.pickArgument(this.expandArguments(call.arguments ?? []), index);
  }

  /** Arguments as `argumentsAt` reads them: each one, the elements of a spread list written out, `{ spread }` for any other. */
  private expandArguments(args: readonly Ast.Node[]): (Ast.Node | { spread: Ast.Node })[] {
    const k = this.kind;
    const expanded: (Ast.Node | { spread: Ast.Node })[] = [];
    for (const arg of args) {
      if (arg.kind !== k.SpreadElement) {
        expanded.push(arg);
        continue;
      }
      let list = this.skipOuter((arg as Ast.SpreadElement).expression);
      if (list.kind === k.Identifier) {
        const declaration = this.declarationOf(list);
        const variable = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration) : undefined;
        if (variable && this.unchangedList(variable)) list = this.skipOuter(variable.initializer!);
      }
      const elements = list.kind === k.ArrayLiteralExpression ? (list as Ast.ArrayLiteralExpression).elements : undefined;
      if (elements && !elements.some((element) => element.kind === k.SpreadElement || element.kind === k.OmittedExpression)) expanded.push(...elements);
      else expanded.push({ spread: (arg as Ast.SpreadElement).expression });
    }
    return expanded;
  }

  /** What `expanded` arguments may pass as parameter `index` (see `argumentsAt`). */
  private pickArgument(expanded: readonly (Ast.Node | { spread: Ast.Node })[], index: number): Ast.Node[] {
    if (index < 0) return [];
    const unknown = expanded.findIndex((arg) => 'spread' in arg);
    if (unknown < 0 || index < unknown) {
      const arg = expanded[index];
      return arg && !('spread' in arg) ? [arg] : [];
    }
    return expanded.slice(unknown).map((arg) => ('spread' in arg ? arg.spread : arg));
  }

  /**
   * `onSelect(todo)`, where `onSelect` is a parameter: the fragments of every function
   * the project binds to it (`<Row onSelect={(t) => ...} />`, found through `bindersOf`)
   * are spread on what is passed, merged into it when the document is linked. What the
   * declared parameter types name structurally is selected here too.
   */
  protected spreadBinders(call: Ast.CallExpression, param: ParamPath, fixed: readonly number[]): void {
    const binders = this.host.bindersOf(param.fn, param.index, param.path);
    if (binders.overflow) {
      this.report('error', codes.callbackUnbound, call.expression,
        `"${this.text(call.expression)}" is passed on through more than ${MAX_CALLBACK_HOPS} components or functions before it gets here, which the ` +
        'compiler does not follow, so what the functions passed for it read cannot be added to the query. Pass the callback on fewer times.', { recipe: 'pass-fewer-times' });
    } else if (binders.unknown && this.mayBeProjectFunction(call.expression)) {
      this.reportUnresolved(call, binders.unknown);
      return;
    }
    this.spreadEach(call, binders.fns, fixed);
    const signature = this.checker.getResolvedSignature(call);
    for (const index of fixed) {
      for (const arg of this.argumentsAt(call, index)) this.sink(arg, this.facts.parameterType(signature, index), undefined);
    }
  }

  /**
   * What calling a callback parameter returns (`const picked = props.pick(todos)`): what
   * each function bound to it returns of its parameters, replayed on what this call
   * passes. Data a bound function gets from elsewhere cannot be added to, so it is an
   * error. With no function bound in the project, the result can only be checked by the
   * development guard: it reads from what this call passes, as a library function's would.
   */
  protected callbackResult(call: Ast.CallExpression, param: ParamPath): Value {
    const typenames = this.carriedAt(call);
    if (!typenames.length && !this.typeHolds(this.typeAt(call))) return EMPTY;
    const values: Value[] = [];
    for (const fn of this.host.bindersOf(param.fn, param.index, param.path).fns) {
      for (const returned of this.host.summaryFor(fn)) {
        if (returned.kind === 'opaque' || returned.kind === 'query') {
          if (returned.kind === 'opaque' && returned.why === REPORTED) return { targets: EMPTY.targets, why: REPORTED };
          const at = this.host.position(fn);
          // (A reason that says the same again is left out.)
          const why = returned.kind === 'opaque' && !returned.why.includes('does not get through its parameters') ? ` (${returned.why})` : '';
          this.report('error', codes.callbackReturn, call,
            `"${this.text(call.expression)}" returns what the function passed for it returns, and the one at ${at} returns data it does not ` +
            `get through its parameters${why}, so the fields read from the result here cannot ` +
            `be added to its query. Return data from what "${this.text(call.expression)}" is called with, or read the fields in that function.`,
            { recipe: 'return-from-parameters' });
          return { targets: EMPTY.targets, why: REPORTED };
        }
        values.push(this.fromReturned(returned, call, fn, []));
      }
    }
    if (values.length) return this.mergeLost(values);
    const passed = this.returnSources(call.arguments);
    if (typeof passed === 'string') return { targets: EMPTY.targets, why: passed };
    const targets = this.compatible(this.union(passed).targets, typenames);
    return targets.length ? { targets } : EMPTY;
  }

  /**
   * A callback parameter handed on (`todos.forEach(visit)`, `items.map(renderItem)`,
   * `<List items={todos} renderItem={renderItem} />` with a generic `List`): the callee
   * can only call it with what it is given here, so the fragments of the functions bound
   * to it are spread on that. A project function that calls it with data of fixed types
   * finds the functions bound to it itself, through this call (see `callbacksPassed`).
   */
  protected passCallbacks(node: CallLike, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
    const k = this.kind;
    let target: FnNode | undefined | null = null;
    for (const input of inputs) {
      if (input.spread) continue;
      const expression = this.skipOuter(input.expression);
      if (expression.kind !== k.Identifier && expression.kind !== k.PropertyAccessExpression && expression.kind !== k.CallExpression) continue;
      const param = this.paramPathOf(expression);
      if (!param?.fn.body) continue;
      const fixed = this.fixedDataParameters(this.typeAt(input.expression));
      if (!fixed.length) continue;
      if (target === null) target = this.calleeFunction(node);
      const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, input.name, input.expression);
      if (target && declared && this.fixedDataParameters(declared).length) {
        this.feedCallbacks(target);
        continue;
      }
      // `useCallback(onSelect, [onSelect])` is the callback itself (see `paramPathOf`).
      if (this.isCallLike(node) && this.hookName(this.skipOuter(node.expression)) === 'useCallback') continue;
      if (!declared || this.isLoose(this.withoutNullish(this.constraintOf(declared)))) continue;
      const binders = this.host.bindersOf(param.fn, param.index, param.path).fns;
      if (!binders.length) continue;
      const callee = this.calleeText(node);
      const label = this.text(input.expression);
      const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression)));
      const sources = [receiver, ...others.map((other) => other.expression)].filter((other): other is Ast.Node => !!other && this.carriedAt(other).length > 0);
      if (!sources.length) {
        this.report('error', codes.callbackData, input.expression,
          `"${callee}" may call "${label}" with data from anywhere: nothing passed to it alongside carries the data, and its code is out of sight ` +
          `or does not say which data it passes. Call "${label}" here with the data, or pass it to a function of this project that does.`, { recipe: 'call-where-data' });
        continue;
      }
      const value = this.union(sources);
      if (!value.targets.length) {
        this.untraceable(input.expression, value.why);
        continue;
      }
      for (const fn of binders) {
        const entry = this.host.entryFor(fn);
        for (const slot of entry?.slots ?? []) this.addSpread(value.targets, slot, entry!, input.expression, undefined, true);
      }
    }
  }

  /**
   * Functions handed to a project function that calls them with schema data of fixed
   * types (`onSelect={(todo) => ...}`): that function's side spreads what they read
   * where it calls them (see `spreadBinders`), finding them through `callbacksPassed`.
   * What it cannot find there is an error here, or its reads would not be fetched.
   */
  protected bindCallbacks(node: CallLike, inputs: readonly Input[]): void {
    const { TypeFlags } = this.host.backend.sync;
    const k = this.kind;
    let target: FnNode | undefined | null = null;
    // Function literals handed to calls are not among the inputs (see `spreadsFor`).
    const literals: Input[] = this.isCallLike(node)
      ? (node.arguments ?? []).flatMap((arg, index) => (this.isFunctionLiteral(this.skipOuter(arg)) ? [{ index, name: undefined, expression: arg, spread: false }] : []))
      : [];
    const callable = (expression: Ast.Node) => {
      const type = this.typeAt(expression);
      return !!(type.flags & (TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection)) && !this.carriedAt(expression).length &&
        this.facts.callSignaturesOf(type).length > 0;
    };
    // Objects that may hold functions: their properties are checked whole. An argument, or
    // a JSX attribute (`<Row formatter={formatter} />`).
    const holding = (expression: Ast.Node) => {
      if (this.isFunctionLiteral(this.skipOuter(expression))) return false;
      const type = this.withoutNullish(this.typeAt(expression));
      // An `any` may hold any function where the callee expects one.
      if (type.flags & (TypeFlags.Any | TypeFlags.Unknown)) return true;
      // (`Object.assign({ n: 1 }, { render })` is an intersection of the objects it merges.)
      return !!(type.flags & (TypeFlags.Object | TypeFlags.Intersection)) && !this.carriedAt(expression).length && !this.facts.callSignaturesOf(type).length;
    };
    const holders: { expression: Ast.Node; index: number; name: string | undefined }[] = this.isCallLike(node)
      ? (node.arguments ?? []).flatMap((arg, index) => (arg.kind !== k.SpreadElement && holding(arg) ? [{ expression: arg, index, name: undefined }] : []))
      : inputs.flatMap((input) => (!input.spread && input.name !== undefined && holding(input.expression) ? [{ expression: input.expression, index: input.index, name: input.name }] : []));
    if (holders.length) {
      target = this.calleeFunction(node);
      if (target) this.bindHeldCallbacks(node, target, holders);
    }
    // Lists handed to a function of this project: callbacks in their items.
    const lists = inputs.filter((input) => !input.spread && !this.primitiveOnly(input.expression) && !this.isFunctionLiteral(this.skipOuter(input.expression)));
    if (lists.length) {
      if (target === null) target = this.calleeFunction(node);
      if (target) for (const input of lists) if (this.facts.isList(this.withoutNullish(this.typeAt(input.expression)))) this.bindListedCallbacks(node, target, input);
    }
    for (const input of [...inputs, ...literals]) {
      const expression = this.skipOuter(input.expression);
      // A spread in an argument is part of the object `bindHeldCallbacks` checks.
      if (input.spread && this.isCallLike(node)) continue;
      // A property a later one overrides is never called.
      if (input.name !== undefined && this.isCallLike(node) && this.overridden(input.expression)) continue;
      if (input.spread) {
        if (expression.kind === k.ObjectLiteralExpression) continue; // its properties are followed one by one
        const param = this.paramPathOf(expression);
        if (target === null) target = this.calleeFunction(node);
        if (!target) return;
        if (param) {
          this.feedCallbacks(target);
          continue;
        }
        // A spread the compiler cannot follow must not hand over a callback of fixed data.
        const given = this.withoutNullish(this.typeAt(input.expression));
        if (!(given.flags & TypeFlags.Object)) continue;
        // Properties written after the spread override what it passes.
        const later = new Set(inputs.slice(inputs.indexOf(input) + 1).filter((other) => other.index === input.index).map((other) => other.name));
        for (const property of this.checker.getPropertiesOfType(given)) {
          if (later.has(property.name)) continue;
          const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, property.name, input.expression);
          if (!declared || !this.fixedDataParameters(declared).length) continue;
          this.report('error', codes.callbackUnbound, input.expression,
            `Cannot see which function "${this.text(input.expression)}" passes as "${property.name}": "${this.calleeText(node)}" calls it with ` +
            `schema data, and what that function reads has to be added to the query. Pass "${property.name}" explicitly after the spread: a ` +
              'function written here or declared in this project. When it calls one whose code is out of sight, that one takes only what it ' +
              `needs: an id, or a type with the fields it reads (${this.pickOf(declared)}).`, { recipe: 'pass-callback-explicitly' });
        }
        continue;
      }
      if (this.isFunctionLiteral(expression) ? false : !callable(input.expression)) continue;
      if (target === null) target = this.calleeFunction(node);
      if (!target) return;
      const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, input.name, input.expression);
      if (!declared || !this.fixedDataParameters(declared).length) continue;
      const passed = this.callbacksIn(input.expression);
      if (passed.fns.length || passed.params.length) this.feedCallbacks(target);
      const callee = this.calleeText(node);
      const label = input.name === undefined ? `argument ${input.index + 1}` : `"${input.name}"`;
      // Each part it cannot see into, at that part (`flag ? made() : madeOther()`: both): an error on one branch says
      // nothing of the other.
      for (const unknown of passed.unknowns ?? (passed.unknown ? [passed.unknown] : [])) {
        const local = unknown.getSourceFile().fileName === this.file;
        const what = local ? `"${this.codeLine(unknown)}"` : `"${this.foreignText(unknown)}" (${this.host.position(unknown)})`;
        // Picked from an object of this module written out (`handlers[kind]!`): by a key typed as its names, each function it may
        // be is followed (`cells[key](todo)`), once the object's own type no longer lets it hold others (Record<string, ...>).
        const picked = local ? this.pickedFromWritten(unknown) : undefined;
        const instead = picked
          ? `Pick it by a key typed as the names of "${picked.object}" (${picked.key} as keyof typeof ${picked.object})` +
            `${picked.typed ? `, and declare "${picked.object}" without its type, which lets it hold any key (each function's parameter typed instead)` : ''}: the compiler then adds what each ` +
            `function it may be reads (${label.replaceAll('"', '')}={${picked.object}[${picked.key} as keyof typeof ${picked.object}]}).`
          : 'Pass a function written here or declared in this project, or a prop of this component; a function written here that calls ' +
            `one out of sight hands it only what it needs (an id), or that function takes only the fields it reads (${this.pickOf(declared)}).`;
        this.report('error', codes.callbackUnbound, local ? unknown : input.expression,
          `Cannot see which function ${what} is: "${callee}" calls what is passed as ${label} with schema data, and what ` +
          `that function reads has to be added to the query. ${instead}`, { recipe: 'pass-function-written' });
      }
      if (!passed.fns.length) continue;
      const found = this.host.bindersOf(target, input.index, input.name === undefined ? [] : [input.name]);
      for (const fn of passed.fns) {
        if (found.fns.some((other) => same(other, fn) && other.getSourceFile().fileName === fn.getSourceFile().fileName)) continue;
        // A tag held by a const of the function or module (`const Row = rows[density] ?? Compact`): the component or components it holds,
        // by their names.
        const held = found.overflow ? undefined : this.heldComponents(callee, node);
        if (held && held.names.length > 1) {
          const [first, second] = held.names;
          this.report('error', codes.callbackUnbound, input.expression,
            `"${callee}" calls what is passed as ${label} with schema data, but "${callee}" is picked when the program runs ` +
              `("${held.text}"), and the compiler cannot connect this call to the code of each component it may be, so what this function ` +
              `reads would not be fetched. Render each component by its name where it is picked (\`... ? <${first} ... /> : <${second} ... />\`).`,
            { recipe: 'render-each-by-name' });
          break;
        }
        const named = held?.names.length === 1 ? held.names[0]! : callee;
        this.report('error', codes.callbackUnbound, input.expression,
          found.overflow
            ? `"${callee}" passes what it gets as ${label} on through more than ${MAX_CALLBACK_HOPS} components or functions, which the compiler ` +
              'does not follow, so what this function reads cannot be added to the query. Pass the callback on fewer times.'
            : `"${callee}" calls what is passed as ${label} with schema data, but the compiler cannot connect this call of "${callee}" to its code ` +
              `(it is called through a variable or a wrapper written in this project), so what this function reads would not be fetched. ` +
              `Call or render "${named}" by its name.`, { recipe: found.overflow ? 'pass-fewer-times' : 'render-component-name' });
        break;
      }
    }
  }

  /**
   * Objects handed to a project function that calls functions held in them with schema
   * data (`pick({ onSelect })`, `pick(handlers)`): each such property is found as
   * `callbacksPassed` finds it (see `propertyValues`), and what the compiler cannot see
   * into is an error, or what the function there reads would not be fetched.
   */
  private bindHeldCallbacks(call: CallLike, target: FnNode, holders: readonly { expression: Ast.Node; index: number; name: string | undefined }[]): void {
    const { TypeFlags } = this.host.backend.sync;
    const callee = this.calleeText(call);
    const check = (arg: Ast.Node, type: Sync.Type | undefined, depth: number): void => {
      // (A list's items are `bindListedCallbacks`'s; its methods are no callbacks it holds: `todos={[]}`.)
      if (!type || !(type.flags & TypeFlags.Object) || this.facts.callSignaturesOf(type).length || this.carriedAt(arg).length || this.facts.isList(type)) return;
      const properties = this.checker.getPropertiesOfType(type);
      this.facts.prefetchCallbacks(type, properties);
      for (const property of properties) {
        const declared = this.facts.propertyType(type, property.name);
        const held = declared && this.withoutNullish(declared);
        if (!held) continue;
        this.noteGetterReader(call, target, held);
        if (!this.fixedDataParameters(held).length) {
          // An object of functions held in it (`menu({ todo, actions: removal })`, `deep({ more: { actions } })`): checked the same way.
          if (depth < 4 && held.flags & TypeFlags.Object && !this.facts.callSignaturesOf(held).length && !this.facts.isList(held) && !this.facts.carried(held).length) {
            for (const value of this.propertyValues(arg, property.name).values) check(value, held, depth + 1);
          }
          continue;
        }
        const found = this.propertyValues(arg, property.name);
        if (found.values.length || found.params.length) this.feedCallbacks(target);
        const unknown = found.unknown ?? found.values.map((value) => this.callbacksIn(value).unknown).find((node) => !!node);
        if (!unknown) continue;
        // (What this very call writes into it, `setDone(box)`: followed, or refused, where the object is read.)
        if (this.isCallLike(call) && this.writesThrough(call, (call.arguments ?? []).findIndex((other) => same(other, arg)))) continue;
        this.report('error', codes.callbackUnbound, unknown,
          `Cannot see which function "${this.text(unknown)}" puts in "${property.name}": "${callee}" calls it with schema data, and what ` +
          `that function reads has to be added to the query. Pass "${property.name}" in an object literal written here, as a function ` +
          'written here or declared in this project, or a prop of this component.', { recipe: 'pass-function-written' });
      }
    };
    for (const { expression: arg, index, name } of holders) {
      const declared = this.expectedAt({ node: call, fn: target, entry: undefined }, index, name, arg);
      check(arg, declared && this.withoutNullish(this.constraintOf(declared)), 0);
    }
  }

  /**
   * A list handed to a project function that calls functions held in its items with
   * schema data (`columns={[{ cell: (row) => row.total }]}`): each is found as
   * `callbacksPassed` finds it (see `elementValues`), and a list or item the compiler
   * cannot see into is an error, or what the functions there read would not be fetched.
   */
  private bindListedCallbacks(node: CallLike, target: FnNode, input: Input): void {
    const declared = this.expectedAt({ node, fn: target, entry: undefined }, input.index, input.name, input.expression);
    if (!declared) return;
    let paths = this.heldCallbackPaths(declared, 0);
    if (!paths.length) {
      // A generic function (`table<Row>(rows: Row[], columns: Column<Row>[])`): the type at this call, `Column<Todo>[]`.
      const signature = this.signatureOf(node);
      if (this.checker.isUnknownSignature(signature) || !signature.typeParameters?.length && !this.facts.declaredSignature(target).typeParameters?.length) return;
      const parameter = this.facts.parameterType(signature, input.index);
      const instantiated = input.name === undefined ? parameter : this.facts.propertyType(this.withoutNullish(parameter), input.name);
      if (!instantiated) return;
      paths = this.heldCallbackPaths(instantiated, 0);
      if (!paths.length) return;
    }
    this.feedCallbacks(target);
    for (const path of paths) {
      let values: Ast.Node[] = [input.expression];
      let unknown: Ast.Node | undefined;
      for (const segment of path) {
        const next: Ast.Node[] = [];
        for (const value of values) {
          const found = this.propertyValues(value, segment);
          next.push(...found.values);
          unknown ??= found.unknown;
        }
        values = next;
      }
      unknown ??= values.map((value) => this.callbacksIn(value).unknown).find((found) => !!found);
      if (!unknown) {
        this.spreadForeignCallbacks(node, input, values.flatMap((value) => this.callbacksIn(value).fns));
        continue;
      }
      const name = path.filter((segment) => segment !== ELEMENT).join('.');
      const list = this.text(unknown);
      // Its type is all that is known: the function may call what the items hold, or only add to the list.
      const may = `Cannot see which functions "${list}" holds: "${this.calleeText(node)}" may call the "${name}" of its items with schema data, ` +
        'and what those functions read has to be added to the query';
      // A const list that some module adds to (it may be the function it is handed to): where.
      const held = this.skipOuter(unknown);
      const declaration = held.kind === this.kind.Identifier ? this.declarationOf(held) : undefined;
      const writer = declaration?.kind === this.kind.VariableDeclaration ? this.host.listWriter(declaration as Ast.VariableDeclaration) : undefined;
      if (writer) {
        this.report('error', codes.callbackUnbound, unknown,
          `${may}, but ${this.changedAt(list, writer, true)}. Write every item where "${list}" is declared and have no module add to it or change ` +
          `its items (\`[...${list}, more]\` makes another list instead).`, { recipe: 'write-holder-out' });
        return;
      }
      this.report('error', codes.callbackUnbound, unknown,
        `${may}. Pass a list written here (or a const holding one that nothing adds to), with functions written in it or declared in this project.`,
        { recipe: 'const-written-list' });
      return;
    }
  }

  /**
   * Functions of another module held in a list handed to a project function
   * (`table(todos, todoColumns)` with `todoColumns` a registry of another module that no
   * module writes to): what each reads is spread on the data handed alongside, as for a
   * callback passed whole (see `passCallbacks`). A function written in this module reads
   * its parameter where it is written.
   */
  private spreadForeignCallbacks(node: CallLike, input: Input, fns: readonly FnNode[]): void {
    const foreign = fns.filter((fn) => fn.getSourceFile().fileName !== this.file);
    if (!foreign.length) return;
    const { inputs, receiver } = this.callInputs(node);
    const others = inputs.filter((other) => other !== input && !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression)));
    const sources = [receiver, ...others.map((other) => other.expression)].filter((other): other is Ast.Node => !!other && this.carriedAt(other).length > 0);
    if (!sources.length) {
      this.report('error', codes.callbackData, input.expression,
        `"${this.calleeText(node)}" may call the functions of "${this.text(input.expression)}" with data from anywhere: nothing passed to it ` +
        'alongside carries the data. Call those functions here with the data, or pass the data with them.', { recipe: 'call-where-data' });
      return;
    }
    const value = this.union(sources);
    if (!value.targets.length) {
      this.untraceable(input.expression, value.why);
      return;
    }
    for (const fn of foreign) {
      const entry = this.host.entryFor(fn);
      for (const slot of entry?.slots ?? []) this.addSpread(value.targets, slot, entry!, input.expression, undefined, true);
    }
  }

  /** The paths in a type, through lists and objects, to functions that take schema data of fixed types. */
  private heldCallbackPaths(type: Sync.Type, depth: number): string[][] {
    // The props type of every element of a component is asked about, often the same one.
    const key = `${type.id}:${depth}`;
    let paths = this.heldPaths.get(key);
    if (!paths) this.heldPaths.set(key, (paths = this.heldCallbackPathsUncached(type, depth)));
    return paths;
  }

  /** `heldCallbackPaths`, by type id and depth. */
  private heldPaths = new Map<string, string[][]>();

  private heldCallbackPathsUncached(type: Sync.Type, depth: number): string[][] {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    const base = this.withoutNullish(this.constraintOf(type));
    if (depth > 3 || !(base.flags & TypeFlags.Object)) return [];
    if (this.facts.isList(base)) {
      const item = this.checker.getIndexTypeOfType(base, IndexKind.Number);
      return item ? this.heldCallbackPaths(item, depth + 1).map((path) => [ELEMENT, ...path]) : [];
    }
    if (depth === 0) return [];
    if (this.facts.callSignaturesOf(base).length) return this.fixedDataParameters(base).length ? [[]] : [];
    const properties = this.facts.mayHold(this.checker.getPropertiesOfType(base));
    return properties.flatMap((property) => {
      const held = this.facts.propertyType(base, property.name);
      return held ? this.heldCallbackPaths(held, depth + 1).map((path) => [property.name, ...path]) : [];
    });
  }

  /** A property of an object literal that a later property or spread of the same literal replaces. */
  private overridden(value: Ast.Node): boolean {
    const k = this.kind;
    const property = value.parent;
    const literal = property?.parent;
    if (!property || !literal || literal.kind !== k.ObjectLiteralExpression) return false;
    if (property.kind !== k.PropertyAssignment && property.kind !== k.ShorthandPropertyAssignment) return false;
    const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
    if (name === undefined) return false;
    const found = this.propertyValues(literal, name);
    return !found.values.some((other) => same(other, value));
  }

  /**
   * Which functions a callee may run: the one decision every call, callback, JSX tag and
   * summary of what a function runs goes through. A function is "the one that runs" only
   * when the value it is taken from is followed to where it is made; otherwise the
   * candidates are every function of the project the value's type admits
   * (`memberImplementations`), or `unknown` names where following stopped.
   */
  protected functionsRun(callee: Ast.Node): Passed & { unknown?: Ast.Node } {
    return this.functionsCalled(callee);
  }

  /** For `callbacksIn`: a part the compiler cannot see into, the first as `unknown` and each one in `unknowns`. */
  private unseenPart(out: Passed & { unknown?: Ast.Node }, node: Ast.Node): void {
    out.unknown ??= node;
    if (!(out.unknowns ??= []).includes(node)) out.unknowns.push(node);
  }

  /**
   * The functions an expression handed over as a callback may be, the parameters of the
   * function around it that it passes on, the first part the compiler cannot tell (`unknown`), and each such part
   * (`unknowns`: `flag ? made() : madeOther()` has two).
   */
  protected callbacksIn(expression: Ast.Node, out: Passed & { unknown?: Ast.Node; writes?: Set<Ast.Node> } = { fns: [], params: [] }, depth = 0): Passed & { unknown?: Ast.Node } {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (this.isFunctionLiteral(node) || (this.isFnNode(node) && node.body)) {
      out.fns.push(node);
      return out;
    }
    if (depth < 8 && node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      this.callbacksIn(conditional.whenTrue, out, depth + 1);
      return this.callbacksIn(conditional.whenFalse, out, depth + 1);
    }
    if (depth < 8 && node.kind === k.BinaryExpression) {
      const binary = node as Ast.BinaryExpression;
      const operator = binary.operatorToken.kind;
      if (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken) {
        if (operator !== k.AmpersandAmpersandToken) this.callbacksIn(binary.left, out, depth + 1);
        return this.callbacksIn(binary.right, out, depth + 1);
      }
    }
    const param = this.paramPathOf(node);
    if (param) {
      out.params.push(param);
      return out;
    }
    // `handlers.onSelect`, `handlers['onSelect']`: what the object written out here holds there.
    // `cellByKey[key]`, `columns[i]`, `columns.find(...)`: each one it may pick.
    const member = depth < 8 ? this.calleeMember(node) : undefined;
    // `fns[0]`: an item of a list, any of them.
    const index = member?.name !== undefined && /^\d+$/.test(member.name) && member.receiver && this.facts.isList(this.withoutNullish(this.typeAt(member.receiver)));
    const found = member?.name !== undefined ? this.propertyValues(member.receiver, index ? ELEMENT : member.name, depth + 1) : depth < 8 ? this.pickedValues(node, depth + 1) : undefined;
    if (out.writes && member) {
      // A member copied into another object or through a spread can
      // still hold a parameter assigned on the original object.
      const names = member.name === undefined ? this.computedNames(member.nameNode) : [member.name];
      for (const name of names ?? [undefined]) {
        if (depth || member.name === undefined) this.addGetterWrites(member.receiver, name, out.writes);
        if (found?.unknown && !same(found.unknown, member.receiver)) this.addGetterWrites(found.unknown, name, out.writes);
      }
    }
    if (found) {
      // (What a Map or a ref keeps that is lost says why: see `lostKept`.)
      if (found.values.length || found.params.length || (found.unknown && this.keptLost.has(keyOf(found.unknown)))) {
        for (const value of found.values) this.callbacksIn(value, out, depth + 1);
        out.params.push(...found.params);
        if (found.unknown) this.unseenPart(out, found.unknown);
        return out;
      }
    }
    // A member of a class, interface or object type whose receiver is not followed to where it is
    // made (a factory's result, a field, a `let`, a hook's value): not the one declaration the checker
    // names, but every implementation of the project the receiver's type admits.
    if (member?.name !== undefined) {
      const implemented = this.memberImplementations(node);
      if (implemented) {
        // (Not of an object that came as `any` from a function of the project: a cast after it may name a class it is no instance of.)
        if (found?.unknown && this.hiddenByAny(found.unknown)) {
          this.unseenPart(out, found.unknown);
          return out;
        }
        out.fns.push(...implemented.fns);
        out.params.push(...implemented.params);
        if (implemented.unknown) this.unseenPart(out, implemented.unknown);
        return out;
      }
    }
    if (depth < 8 && node.kind === k.Identifier) {
      // `const [render] = useState(() => renderText)`, `const { [kind]: Widget } = widgets`: what it may hold.
      const declaration = this.declarationOf(node);
      const bound = declaration && declaration.getSourceFile().fileName === this.file ? this.boundValues(declaration, depth) : undefined;
      if (bound) {
        for (const value of bound.values) this.callbacksIn(value, out, depth + 1);
        out.params.push(...bound.params);
        if (bound.unknown) this.unseenPart(out, bound.unknown);
        return out;
      }
    }
    if (depth < 8 && node.kind === k.Identifier) {
      // `let W = TextWidget; if (done) W = DoneWidget`: what it is declared with, and every value assigned to it.
      const variable = this.declarationOf(node);
      if (variable?.kind === k.VariableDeclaration && !this.isConstName((variable as Ast.VariableDeclaration).name) &&
          (variable as Ast.VariableDeclaration).name.kind === k.Identifier && this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(node))).length) {
        const assigned = this.reassigned(variable);
        if (assigned === 'unknown' || assigned === undefined) {
          this.unseenPart(out, node);
          return out;
        }
        const initializer = (variable as Ast.VariableDeclaration).initializer;
        for (const value of initializer ? [initializer, ...assigned] : assigned) this.callbacksIn(value, out, depth + 1);
        return out;
      }
    }
    if (depth < 8 && node.kind === k.Identifier) {
      // `const onSelect = compact ? selectId : selectAll`: whichever it holds. (`const fa = A`: what `A` is, a `memo()` or
      // `forwardRef()` of a function as well as the function. `const none: typeof A | null = null`: no function.)
      const declaration = this.declarationOf(node);
      const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (initializer && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
        const inner = this.skipOuter(initializer);
        if (inner.kind === k.ConditionalExpression || inner.kind === k.BinaryExpression || inner.kind === k.ElementAccessExpression ||
            inner.kind === k.PropertyAccessExpression || inner.kind === k.CallExpression || inner.kind === k.Identifier ||
            inner.kind === k.NullKeyword) {
          return this.callbacksIn(inner, out, depth + 1);
        }
      }
    }
    // What a call returns: 8 calls deep, and on through calls of functions not already being followed (`hop1()` returning
    // `hop2()` ... returning a function: as many as the source writes, each once), each with the steps of its own. A call
    // of one already followed (`deep(n - 1)` in `deep`) stops at 8.
    // `lazy(() => import('./Details'))`, `dynamic(...)`: the component its loader loads, as a static import gives it.
    const lazy = node.kind === k.CallExpression ? this.lazyComponent(node as Ast.CallExpression) : undefined;
    if (lazy && lazy !== 'unread') {
      out.fns.push(lazy.fn);
      return out;
    }
    const hop = node.kind !== k.CallExpression || this.transparentlyWrapped(node as Ast.CallExpression) ? undefined
      : depth < CALLS_DEEP ? depth : this.newOnChain(node as Ast.CallExpression) ? 0 : undefined;
    if (hop !== undefined) {
      const returned = this.returnedFunctions(node as Ast.CallExpression, hop);
      if (returned) {
        out.fns.push(...returned.fns);
        out.params.push(...returned.params);
        if (returned.unknown) this.unseenPart(out, returned.unknown);
        return out;
      }
    }
    // Only a concrete function or a value out of sight can remain here. When
    // looking for a stored parameter neither needs a type from the checker.
    if (out.writes) return out;
    if (member?.name !== undefined && this.mayBeOtherModule(member.receiver, member.name)) {
      this.unseenPart(out, node);
      return out;
    }
    const fn = this.functionFromExpression(node);
    if (fn) {
      out.fns.push(fn);
      return out;
    }
    // `null`, `undefined`, a flag: no function. (`const cell = pick(kind)`: the call it comes from.)
    if (this.facts.callSignaturesOf(this.typeAt(node)).length) this.unseenPart(out, this.madeBy(node) ?? node);
    return out;
  }

  /**
   * The component a library call made from a loader renders (`lazy(() => import('./Details'))`, `memo` of one,
   * `dynamic(...)` of `next/dynamic`): the export of the module the loader loads (`loadedBy`), the loader written in
   * the call or held in a `const` (of this module or one it imports). The code comes later; the data does not: what
   * the component reads is selected where it is rendered, as for a static import. `unread` for a loader the compiler
   * cannot read (a specifier not written out, a loader handed in, a module outside the project); undefined for a call
   * handed no loader.
   */
  lazyComponent(call: Ast.CallExpression): { fn: FnNode; loaded: Loaded } | 'unread' | undefined {
    // Asked of every call a value may come from, several times each: the syntax first, the checker only for a loader.
    if (this.lazyComponents.has(call)) return this.lazyComponents.get(call);
    const found = this.readLazyComponent(call);
    this.lazyComponents.set(call, found);
    return found;
  }

  private readonly lazyComponents = new Map<Ast.CallExpression, { fn: FnNode; loaded: Loaded } | 'unread' | undefined>();

  private readLazyComponent(call: Ast.CallExpression): { fn: FnNode; loaded: Loaded } | 'unread' | undefined {
    const k = this.kind;
    const first = loaderArgument(k, call);
    if (!first) return undefined;
    // A function written in the call that loads no module (`useMemo(() => ...)`, `map((todo) => ...)`): no loader.
    if (this.isFunctionLiteral(this.skipOuter(first)) && !loadsModule(k, this.skipOuter(first))) return undefined;
    const loader = this.constLoader(first);
    if (!loader) return undefined;
    const loaded = loadedBy(k, loader);
    // A loader handed in (a prop, a parameter) is told by its type where the error needs it: see `unreadLoader`.
    // (Options whose `loader` a spread after it may replace, `dynamic({ loader: a, ...options })`, read as none: see `loaderArgument`.)
    if (!loaded) return (this.isFunctionLiteral(loader) || loader.kind === k.ObjectLiteralExpression) && loadsModule(k, loader) && this.isExternalCall(call) ? 'unread' : undefined;
    if (!this.isExternalCall(call)) return undefined;
    const target = this.symbolAt(loaded.specifier)?.declarations[0]?.resolve()?.getSourceFile().fileName;
    if (!target || isExternalPath(target)) return 'unread';
    for (const declaration of this.host.exportsNamed(target, loaded.name)) {
      const fn = this.functionFromDeclaration(declaration);
      if (fn) return { fn, loaded };
    }
    return 'unread';
  }

  /** The loader a `lazy()` / `dynamic()` argument is: itself, or what the `const` it names holds (of this module or one it imports). */
  private constLoader(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let loader = this.skipOuter(node);
    for (let depth = 0; depth < 8 && loader.kind === k.Identifier; depth++) {
      const declaration = this.declarationOf(loader);
      const initializer = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (!initializer) break;
      loader = this.skipOuter(initializer);
    }
    return loader;
  }

  /** Whether a library call is made from a loader the compiler cannot read (`lazyComponent`'s `unread`, or a loader handed in by its type). */
  private unreadLoader(call: Ast.CallExpression): boolean {
    const lazy = this.lazyComponent(call);
    if (lazy) return lazy === 'unread';
    const first = loaderArgument(this.kind, call);
    const loader = first && this.constLoader(first);
    return !!loader && !this.isFunctionLiteral(loader) && this.isExternalCall(call) && this.isLoader(loader);
  }

  /**
   * The `lazy()` / `dynamic()` call a JSX tag renders the function of `entry` through (`const Details = lazy(() => import('./Details'))`,
   * `memo(lazy(...))`), as written, for `tactiql why`; undefined when it renders it some other way.
   */
  protected lazyThrough(tag: Ast.Node, entry: Entry): string | undefined {
    const k = this.kind;
    const visit = (expression: Ast.Node, depth: number): Ast.CallExpression | undefined => {
      if (depth > 6) return undefined;
      const node = this.skipOuter(expression);
      if (node.kind === k.Identifier) {
        const declaration = this.declarationOf(node);
        const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
        return initializer ? visit(initializer, depth + 1) : undefined;
      }
      if (node.kind !== k.CallExpression || !this.isExternalCall(node as Ast.CallExpression)) return undefined;
      const lazy = this.lazyComponent(node as Ast.CallExpression);
      if (lazy && lazy !== 'unread') {
        const loaded = this.host.entryFor(lazy.fn);
        return loaded?.file === entry.file && loaded.name === entry.name ? node as Ast.CallExpression : undefined;
      }
      for (const argument of (node as Ast.CallExpression).arguments) {
        const found = visit(argument, depth + 1);
        if (found) return found;
      }
      return undefined;
    };
    const call = visit(tag, 0);
    return call && (call.getSourceFile().fileName === this.file ? this.text(call) : this.foreignText(call)).replace(/\s+/g, ' ');
  }

  /** Why the loader of a `lazy()` / `dynamic()` call is not read (see `lazyComponent`), for its error. */
  private unreadLoaderWhy(call: Ast.CallExpression): string {
    const k = this.kind;
    let loader = loaderArgument(k, call);
    for (let depth = 0; loader && depth < 8 && loader.kind === k.Identifier; depth++) {
      const declaration = this.declarationOf(loader);
      const initializer = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (!initializer) return `"${this.text(loader)}" is handed in, not written where the component is made`;
      loader = this.skipOuter(initializer);
    }
    // `dynamic({ loader: a, ...options })`: what is spread after it may replace it.
    const options = loader && this.skipOuter(loader);
    const replacing = options?.kind === k.ObjectLiteralExpression ? replacedBy(k, options as Ast.ObjectLiteralExpression, 'loader') : undefined;
    if (replacing) return `"${this.text(replacing)}" is written after its \`loader\` and may replace it`;
    if (!loader || !this.isFunctionLiteral(loader)) return `"${loader ? this.text(loader) : 'its loader'}" is not a function written out`;
    // `.then((m) => ({ default: m.Details, ...m.override }))`: what is spread after `default` may replace it.
    let overridden: Ast.Node | undefined;
    const objects = (node: Ast.Node): void => {
      if (overridden) return;
      if (node.kind === k.ObjectLiteralExpression) overridden = replacedBy(k, node as Ast.ObjectLiteralExpression, 'default');
      node.forEachChild(objects);
    };
    objects(loader);
    if (overridden) return `"${this.text(overridden)}" is written after \`default\` and may replace the component`;
    let load: Ast.CallExpression | undefined;
    const visit = (node: Ast.Node): void => {
      if (load) return;
      if (node.kind === k.CallExpression && (node as Ast.CallExpression).expression.kind === k.ImportKeyword) load = node as Ast.CallExpression;
      else node.forEachChild(visit);
    };
    visit(loader);
    const specifier = load?.arguments[0] && this.skipOuter(load.arguments[0]);
    if (!specifier) return `"${this.text(loader)}" loads no module with \`import()\``;
    if (specifier.kind !== k.StringLiteral && specifier.kind !== k.NoSubstitutionTemplateLiteral) return `the path it loads, "${this.text(specifier)}", is not written out`;
    const target = this.symbolAt(specifier)?.declarations[0]?.resolve()?.getSourceFile().fileName;
    if (!target || isExternalPath(target)) return `it loads "${(specifier as Ast.StringLiteral).text}", which is not a module of the project`;
    return `"${this.text(loader)}" takes the component some other way`;
  }

  /** Whether a library call's argument is a loader: a function that loads a module (`import()`), or a value of a type taking nothing and returning a promise. */
  private isLoader(node: Ast.Node): boolean {
    const k = this.kind;
    const value = this.skipOuter(node);
    if (this.isFunctionLiteral(value) && loadsModule(k, value)) return true;
    return this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).some((signature) => signature.parameters.length === 0 &&
      !!this.facts.propertySymbol(this.withoutNullish(this.checker.getReturnTypeOfSignature(signature)), 'then'));
  }

  /** The functions of the project being followed into for what they return (see `returnedFunctions`), outermost first. */
  private returnChain: FnNode[] = [];
  /** What each call returns (see `returnedFunctions`), or `FOLLOWING` while it is being found. */
  private returnedByCall = new Map<string, (Passed & { unknown?: Ast.Node }) | undefined | typeof FOLLOWING>();

  /**
   * Whether `callbacksIn` follows what a call returns past `CALLS_DEEP`: a call of functions of the project none of which
   * is already being followed (`returnChain`), so the chain is as long as the source writes it and has no cycle. (A
   * thousand functions deep is taken for generated code: not followed, and the call is named as one that is not.)
   */
  private newOnChain(call: Ast.CallExpression): boolean {
    if (this.returnChain.length >= 1024 || this.isExternalCall(call)) return false;
    const bodies = this.calleeBodies(call);
    return bodies.length > 0 && bodies.every((body) => !this.returnChain.some((other) => same(other, body)));
  }

  /** What one function a call runs returns, for `returnedFunctions`. */
  private returnedOf(call: Ast.CallExpression, body: FnNode, out: Passed & { unknown?: Ast.Node }, depth: number): void {
    const returned = this.returnedExpressions(body);
    if (!returned) {
      out.unknown ??= call;
      return;
    }
    for (const value of this.returnedLeaves(returned)) {
      const inner = this.skipOuter(value);
      if (this.isFunctionLiteral(inner)) {
        // `return (todo) => todo.text`: a function with fragments of its own, named after the function returning it (see `returnedName`).
        if (this.returnedName(inner as FnNode)) out.fns.push(inner as FnNode);
        else out.unknown ??= call;
        continue;
      }
      // `return x` of a parameter (`identity(DoneWidget)`, also of a function of another module): what this call passes for it.
      const passed = this.passedFor(call, body, inner);
      if (passed !== undefined) {
        if (passed === 'unknown') out.unknown ??= call;
        else for (const each of passed) this.callbacksIn(each, out, depth + 1);
        continue;
      }
      const before = out.fns.length + out.params.length;
      this.callbacksIn(value, out, depth + 1);
      // A value whose type says nothing of calls (a type parameter, `any`) the compiler follows to no function: not none.
      const { TypeFlags } = this.host.backend.sync;
      if (!out.unknown && out.fns.length + out.params.length === before &&
          this.typeAt(inner).flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) out.unknown = call;
    }
  }

  /**
   * The functions a call may return, for `callbacksIn`: of a function of the project, what
   * it returns where that is a function named in the project (`return done ? DoneWidget :
   * TextWidget`; a function written in the return has no name of its own, so it is
   * `unknown`); of a library function handed a function, that function when the call's
   * value may be it (`memo(Item)`, `useCallback(f)`), or what it returns when the library
   * calls it for the value (`useMemo(() => widgets[kind], [kind])`). Undefined for a call
   * of a library function that is handed none.
   */
  private returnedFunctions(call: Ast.CallExpression, depth: number): (Passed & { unknown?: Ast.Node }) | undefined {
    // Each call once (`returnedByCall`): a ring of functions that return each other's results (`p0()` returning `p1()`
    // or `p2()`, ...) was followed once per path through it, and grew with 2 to the number of them. A call reached
    // again while what it returns is being found returns what it returns itself: what it may be cannot be told, as a
    // recursion found when followed to `CALLS_DEEP` (the error says so at the call).
    const key = keyOf(call);
    if (this.returnedByCall.has(key)) {
      const known = this.returnedByCall.get(key);
      return known === FOLLOWING ? { fns: [], params: [], unknown: call } : known;
    }
    this.returnedByCall.set(key, FOLLOWING);
    let found: (Passed & { unknown?: Ast.Node }) | undefined;
    try {
      found = this.returnedFunctionsOnce(call, depth);
    } finally {
      this.returnedByCall.set(key, found);
    }
    return found;
  }
  private returnedFunctionsOnce(call: Ast.CallExpression, depth: number): (Passed & { unknown?: Ast.Node }) | undefined {
    const k = this.kind;
    const out: Passed & { unknown?: Ast.Node } = { fns: [], params: [] };
    if (!this.isExternalCall(call)) {
      const bodies = this.calleeBodies(call);
      if (!bodies.length) return undefined;
      for (const body of bodies) {
        this.returnChain.push(body);
        try {
          this.returnedOf(call, body, out, depth);
        } finally {
          this.returnChain.pop();
        }
      }
      return out;
    }
    for (const arg of call.arguments) {
      const value = this.skipOuter(arg);
      if (!this.isFunctionLiteral(value) && !this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).length) continue;
      if (!this.makesFunction(value)) return this.passesThrough(value, call) ? this.callbacksIn(value, out, depth + 1) : { ...out, unknown: call };
      if (!this.isFunctionLiteral(value)) return { ...out, unknown: call };
      const returned = this.returnedExpressions(value as FnNode);
      if (!returned) return { ...out, unknown: call };
      for (const inner of returned) this.callbacksIn(inner, out, depth + 1);
      return out;
    }
    return undefined;
  }

  /** The values returned expressions may be: both branches of a conditional, both sides of `??` and `||`, the right of `&&`. */
  protected returnedLeaves(returned: readonly Ast.Node[]): Ast.Node[] {
    const k = this.kind;
    const out: Ast.Node[] = [];
    const walk = (value: Ast.Node, depth: number): void => {
      const node = this.skipOuter(value);
      if (depth < 8 && node.kind === k.ConditionalExpression) {
        walk((node as Ast.ConditionalExpression).whenTrue, depth + 1);
        walk((node as Ast.ConditionalExpression).whenFalse, depth + 1);
        return;
      }
      const operator = node.kind === k.BinaryExpression ? (node as Ast.BinaryExpression).operatorToken.kind : undefined;
      if (depth < 8 && (operator === k.QuestionQuestionToken || operator === k.BarBarToken || operator === k.AmpersandAmpersandToken)) {
        if (operator !== k.AmpersandAmpersandToken) walk((node as Ast.BinaryExpression).left, depth + 1);
        walk((node as Ast.BinaryExpression).right, depth + 1);
        return;
      }
      out.push(value);
    };
    for (const value of returned) walk(value, 0);
    return out;
  }

  /**
   * For `returnedFunctions`: what `call` passes for the parameter of `fn` that `returned` names
   * (`x` of `return x`), and the parameter's default when it may pass undefined there (none, or
   * `flag ? undefined : read`): empty for neither. `unknown` for a parameter it may not hold as
   * passed: a rest or a pattern, a spread argument, or one `fn` assigns. Undefined when
   * `returned` names no parameter of `fn`.
   */
  private passedFor(call: Ast.CallExpression, fn: FnNode, returned: Ast.Node): readonly Ast.Node[] | 'unknown' | undefined {
    const k = this.kind;
    if (returned.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(returned);
    if (declaration?.kind !== k.Parameter || !same(declaration.parent, fn)) return undefined;
    const parameter = declaration as Ast.ParameterDeclaration;
    const index = fn.parameters.findIndex((other) => same(other, parameter));
    if (parameter.dotDotDotToken || parameter.name.kind !== k.Identifier) return 'unknown';
    const name = (parameter.name as Ast.Identifier).text;
    let assigned = false;
    const visit = (node: Ast.Node): void => {
      if (assigned) return;
      const target = this.isAssignment(node) ? node.left
        : node.kind === k.PrefixUnaryExpression || node.kind === k.PostfixUnaryExpression ? (node as Ast.PrefixUnaryExpression).operand : undefined;
      if (target && this.skipOuter(target).kind === k.Identifier && (this.skipOuter(target) as Ast.Identifier).text === name) assigned = true;
      else node.forEachChild(visit);
    };
    if (fn.body) visit(fn.body);
    if (assigned) return 'unknown';
    const args = call.arguments.slice(0, index + 1);
    if (args.some((arg) => arg.kind === k.SpreadElement)) return 'unknown';
    const arg = call.arguments[index];
    const initializer = parameter.initializer;
    if (!arg) return initializer ? [initializer] : [];
    return initializer && this.mayBeUndefined(arg) ? [arg, initializer] : [arg];
  }

  /** Whether a value may be undefined (its type says so, or says nothing): an argument that leaves a parameter its default. */
  private mayBeUndefined(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(node);
    const flags = TypeFlags.Undefined | TypeFlags.Void | TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter;
    if (type.flags & flags) return true;
    return !!(type.flags & TypeFlags.Union) && (type as Sync.UnionOrIntersectionType).getTypes().some((member) => !!(member.flags & flags));
  }

  /**
   * Whether what a library call returns may be the function it is handed, called as that is
   * (`memo(Item)`, `forwardRef((props, ref) => ...)`, `useCallback(f)`): it takes what the
   * function takes first. Not `lazy(() => import('./Item'))`, whose loader takes no props.
   */
  protected passesThrough(fn: Ast.Node, call: Ast.CallExpression): boolean {
    const made = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(call)));
    const given = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(fn)));
    if (!made.length || !given.length) return false;
    return made.some((result) => given.some((signature) => {
      const takes = result.parameters.length > 0;
      if (takes !== signature.parameters.length > 0) return false;
      if (!takes) return true;
      return this.checker.isTypeAssignableTo(this.facts.parameterType(result, 0), this.facts.parameterType(signature, 0));
    }));
  }

  /** Whether a function returns a function (`() => widgets[kind]` for `useMemo`): what a library makes of it is what it returns, not the function itself. */
  protected makesFunction(fn: Ast.Node): boolean {
    return this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(fn))).some((signature) =>
      this.facts.callSignaturesOf(this.withoutNullish(this.checker.getReturnTypeOfSignature(signature))).length > 0);
  }

  /** The call or `new` a `const` is initialized with, for a message that names where its value comes from. */
  private madeBy(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    if (node.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || !this.isConstName((declaration as Ast.VariableDeclaration).name)) return undefined;
    const initializer = (declaration as Ast.VariableDeclaration).initializer;
    const inner = initializer && this.skipOuter(initializer);
    return inner && (inner.kind === k.CallExpression || inner.kind === k.NewExpression) ? inner : undefined;
  }

  /**
   * Where the feed an expression holds comes from: the `startPages()` calls it is what was
   * returned by (through variables and hooks, as its reads are followed), or the parameter
   * of the function it is in that it is handed in as (`{ feed }: { feed: Feed }`, `props.feed`),
   * which the compiler follows through the function's callers once the project is linked.
   */
  feedOriginOf(node: Ast.Node): FeedOrigin {
    const expression = this.skipOuter(node);
    const calls = this.feedCalls(expression, 0);
    if (calls?.length) return { pages: calls.map((call) => ({ file: call.getSourceFile().fileName, start: call.getStart(call.getSourceFile()) })), params: [] };
    const value = this.resolve(expression);
    if (value !== CYCLE && value.feed) return { pages: [{ file: value.feed.file, start: value.feed.start }], params: [] };
    const param = this.parameterPathOf(expression);
    if (param) return { pages: [], params: [param] };
    const contexts = this.contextPathsOf(expression, [], 0);
    return contexts ? { pages: [], params: [], contexts } : { pages: [], params: [], lost: this.text(this.heldIn(expression)) };
  }

  /**
   * The contexts a value is read from and the member path into each one's value:
   * `useContext(FeedContext)!` (`[]`), `useContext(ListContext).feed` or `const { feed } =
   * useContext(ListContext)` (`['feed']`), through `const`s and a hook of the project that
   * returns such a read (`useFeedContext()`). Undefined when any way the value may come
   * leads elsewhere.
   */
  private contextPathsOf(expression: Ast.Node, after: readonly string[], depth: number):
      { declaration: Ast.VariableDeclaration; path: readonly string[] }[] | undefined {
    const k = this.kind;
    if (depth > 8) return undefined;
    const names: string[] = [];
    let node = this.skipOuter(expression);
    while (node.kind === k.PropertyAccessExpression) {
      names.unshift((node as Ast.PropertyAccessExpression).name.text);
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    const path = [...names, ...after];
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind === k.VariableDeclaration) {
        const variable = declaration as Ast.VariableDeclaration;
        return variable.name.kind === k.Identifier && variable.initializer && this.isConstName(variable.name)
          ? this.contextPathsOf(variable.initializer, path, depth + 1) : undefined;
      }
      // `const { feed } = useContext(ListContext)!`
      if (declaration?.kind !== k.BindingElement) return undefined;
      const element = declaration as Ast.BindingElement;
      const pattern = element.parent;
      const name = this.nameOfProperty((element.propertyName ?? element.name) as Ast.PropertyName);
      if (pattern.kind !== k.ObjectBindingPattern || element.dotDotDotToken || name === undefined || pattern.parent.kind !== k.VariableDeclaration) return undefined;
      const variable = pattern.parent as Ast.VariableDeclaration;
      if (!variable.initializer || !(variable.parent.flags & this.host.backend.ast.NodeFlags.Const)) return undefined;
      return this.contextPathsOf(variable.initializer, [name, ...path], depth + 1);
    }
    if (node.kind !== k.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    const read = this.contextReadAt(call);
    if (read) {
      const declaration = this.declarationOf(read.named);
      return declaration?.kind === k.VariableDeclaration && this.contextBinding(read.named)
        ? [{ declaration: declaration as Ast.VariableDeclaration, path }] : undefined;
    }
    // A hook of the project returning what it reads of a context: each value it returns.
    const fn = this.calleeFunction(call);
    if (!fn?.body || isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const returned = this.returnsOf(fn);
    if (!returned.length) return undefined;
    const out: { declaration: Ast.VariableDeclaration; path: readonly string[] }[] = [];
    for (const value of returned) {
      const found = this.contextPathsOf(value, path, depth + 1);
      if (!found) return undefined;
      out.push(...found);
    }
    return out;
  }

  /** What a `const` an expression names was given (`useContext(FeedContext)` for `feed`), through other consts. */
  private heldIn(expression: Ast.Node): Ast.Node {
    let node = this.skipOuter(expression);
    for (let depth = 0; depth < 8 && node.kind === this.kind.Identifier; depth++) {
      const declaration = this.declarationOf(node);
      const variable = declaration?.kind === this.kind.VariableDeclaration ? declaration as Ast.VariableDeclaration : undefined;
      if (!variable?.initializer || variable.name.kind !== this.kind.Identifier || !this.isConstName(variable.name)) break;
      node = this.skipOuter(variable.initializer);
    }
    return node;
  }

  /**
   * The `startPages()` calls an expression is what was returned by: the call, a `const`
   * holding it, a choice between them, or the call of a hook that returns one (in any module).
   */
  private feedCalls(expression: Ast.Node, depth: number): Ast.CallExpression[] | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (depth > 8) return undefined;
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      if (declaration?.kind !== k.VariableDeclaration) return undefined;
      const variable = declaration as Ast.VariableDeclaration;
      return variable.initializer && this.isConstName(variable.name) ? this.feedCalls(variable.initializer, depth + 1) : undefined;
    }
    if (node.kind === k.ConditionalExpression) {
      const conditional = node as Ast.ConditionalExpression;
      const [a, b] = [this.feedCalls(conditional.whenTrue, depth + 1), this.feedCalls(conditional.whenFalse, depth + 1)];
      return a && b ? [...a, ...b] : undefined;
    }
    if (node.kind !== k.CallExpression) return undefined;
    const call = node as Ast.CallExpression;
    if (this.schema.queryType && this.generatedEntry(call) === START_PAGES) {
      // `startPages(todoFeed, arg)`: the feed's pages are those of the definition's operation, at its `definePages()`.
      const use = this.definitionUse(call);
      const defined = use?.feed && use.fn?.parent;
      return [defined && defined.kind === k.CallExpression ? defined as Ast.CallExpression : call];
    }
    // `api.live(todoFeed, arg)`: a live feed, whose pages are those of the definition's operation too.
    const live = this.definitionUse(call);
    if (live?.kind === 'live' && live.feed) {
      const defined = live.fn?.parent;
      return defined && defined.kind === k.CallExpression ? [defined as Ast.CallExpression] : undefined;
    }
    const fn = this.calleeFunction(call);
    const returned = fn?.body ? this.returnsOf(fn) : [];
    if (!returned.length) return undefined;
    const out: Ast.CallExpression[] = [];
    for (const expression of returned) {
      const found = this.feedCalls(expression, depth + 1);
      if (!found) return undefined;
      out.push(...found);
    }
    return out;
  }

  /** See `PackageForms.memberSlotsOf`. */
  protected memberSlotsOf(expression: Ast.Node): readonly string[] {
    const found = this.parameterPathOf(expression);
    if (!found || found.fn.getSourceFile().fileName !== this.file) return [];
    const { fn, index, path } = found;
    const slots = this.host.entryFor(fn)?.slots.filter((slot) => slot.index === index && slot.path.length > path.length &&
      path.every((segment, at) => slot.path[at] === segment)) ?? [];
    return [...new Set(slots.map((slot) => slot.path[path.length]!))];
  }

  /** `feed`, `props.feed` or `{ feed }` of a function's parameter: the function, the parameter and the property path into it. */
  private parameterPathOf(expression: Ast.Node): { fn: FnNode; index: number; path: readonly string[] } | undefined {
    const k = this.kind;
    const names: string[] = [];
    let node = this.skipOuter(expression);
    while (node.kind === k.PropertyAccessExpression) {
      names.unshift((node as Ast.PropertyAccessExpression).name.text);
      node = this.skipOuter((node as Ast.PropertyAccessExpression).expression);
    }
    if (node.kind !== k.Identifier) return undefined;
    let declaration: Ast.Node | undefined = this.declarationOf(node);
    // A `const { feed } = props` in the function: what `props` is.
    while (declaration?.kind === k.BindingElement || declaration?.kind === k.VariableDeclaration) {
      if (declaration.kind === k.VariableDeclaration) {
        const variable = declaration as Ast.VariableDeclaration;
        if (variable.name.kind !== k.Identifier || !variable.initializer || !this.isConstName(variable.name)) return undefined;
        const inner = this.parameterPathOf(variable.initializer);
        return inner && { ...inner, path: [...inner.path, ...names] };
      }
      const element = declaration as Ast.BindingElement;
      if (element.parent.kind !== k.ObjectBindingPattern || element.dotDotDotToken) return undefined;
      const name = this.nameOfProperty((element.propertyName ?? element.name) as Ast.PropertyName);
      if (name === undefined) return undefined;
      names.unshift(name);
      const pattern = element.parent.parent;
      if (pattern.kind === k.VariableDeclaration) {
        const variable = pattern as Ast.VariableDeclaration;
        if (!variable.initializer || !(variable.parent.flags & this.host.backend.ast.NodeFlags.Const)) return undefined;
        const inner = this.parameterPathOf(variable.initializer);
        return inner && { ...inner, path: [...inner.path, ...names] };
      }
      declaration = pattern;
    }
    if (declaration?.kind !== k.Parameter) return undefined;
    const fn = declaration.parent;
    if (!this.isFnNode(fn)) return undefined;
    const index = fn.parameters.findIndex((parameter) => same(parameter, declaration));
    return index < 0 || (declaration as Ast.ParameterDeclaration).dotDotDotToken ? undefined : { fn, index, path: names };
  }

  /**
   * Where the feed a call or JSX element of this module passes for a parameter of the
   * function it calls comes from (argument `index`, then `path` into it): for
   * `Compiler.feedsOf`, which follows a feed handed down as a prop to its `startPages()`.
   */
  feedsPassed(node: CallLike, index: number, path: readonly string[]): FeedOrigin {
    const k = this.kind;
    const origins: FeedOrigin[] = [];
    const descend = (expression: Ast.Node, rest: readonly string[]): void => void origins.push(this.feedAlong(expression, rest, 0));
    if (this.isCallLike(node)) {
      const arg = node.arguments?.[index];
      if (arg && arg.kind !== k.SpreadElement) descend(arg, path);
      else origins.push({ pages: [], params: [], lost: arg ? this.text(arg) : this.text(node) });
    } else {
      const [name, ...rest] = path;
      if (index === 0 && name !== undefined) {
        // The last attribute that gives the prop wins, as in JSX.
        for (const attribute of [...node.attributes.properties].reverse()) {
          if (attribute.kind === k.JsxSpreadAttribute) {
            descend((attribute as Ast.JsxSpreadAttribute).expression, path);
            break;
          }
          const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
          if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
          const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
          if (expression) descend(expression, rest);
          break;
        }
      }
    }
    return mergeFeedOrigins(origins);
  }

  /**
   * Where the feed at `path` in a value comes from: the value's own origin (see
   * `feedOriginOf`), a member of an object literal written here or held in a `const`
   * (`{ feed, filter }`, the last that gives it winning, as in JS), or of a parameter or a
   * context the value is read from.
   */
  private feedAlong(expression: Ast.Node, path: readonly string[], depth: number): FeedOrigin {
    const k = this.kind;
    const inner = this.skipOuter(expression);
    if (!path.length) return this.feedOriginOf(inner);
    if (depth < 8 && inner.kind === k.Identifier) {
      const declaration = this.declarationOf(inner);
      const variable = declaration?.kind === k.VariableDeclaration ? declaration as Ast.VariableDeclaration : undefined;
      if (variable?.initializer && variable.name.kind === k.Identifier && this.isConstName(variable.name) &&
          this.skipOuter(variable.initializer).kind === k.ObjectLiteralExpression) return this.feedAlong(variable.initializer, path, depth + 1);
    }
    if (inner.kind === k.ObjectLiteralExpression) {
      for (const property of [...(inner as Ast.ObjectLiteralExpression).properties].reverse()) {
        if (property.kind === k.SpreadAssignment) return this.feedAlong((property as Ast.SpreadAssignment).expression, path, depth + 1);
        const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
        if (name !== path[0]) continue;
        if (property.kind === k.PropertyAssignment) return this.feedAlong((property as Ast.PropertyAssignment).initializer, path.slice(1), depth + 1);
        if (property.kind === k.ShorthandPropertyAssignment) return this.feedAlong((property as Ast.ShorthandPropertyAssignment).name, path.slice(1), depth + 1);
        break;
      }
      return { pages: [], params: [], lost: this.text(expression) };
    }
    const param = this.parameterPathOf(inner);
    if (param) return { pages: [], params: [{ ...param, path: [...param.path, ...path] }] };
    const contexts = this.contextPathsOf(inner, path, 0);
    return contexts ? { pages: [], params: [], contexts } : { pages: [], params: [], lost: this.text(this.heldIn(expression)) };
  }

  /**
   * Where the feed this module's providers of a context put in its value at `path` comes
   * from (`<FeedContext.Provider value={feed}>`, `value={{ feed, filter }}`, also made with
   * `useMemo(() => ({ feed }), deps)`): for `Compiler.feedsOf`, which follows a feed read
   * from a context to the `startPages()` of each provider.
   */
  contextFeeds(declaration: Ast.VariableDeclaration, path: readonly string[]): FeedOrigin {
    const k = this.kind;
    const origins: FeedOrigin[] = [];
    for (const node of this.prepare().calls) {
      const named = this.providerNamed(node);
      if (!named || !same(this.declarationOf(named), declaration)) continue;
      const value = this.jsxAttributes(node as Ast.JsxOpeningElement | Ast.JsxSelfClosingElement).get('value');
      if (!value) {
        origins.push({ pages: [], params: [], lost: this.text(node) });
        continue;
      }
      // `useMemo(() => ({ feed }), deps)`: what the function returns.
      const unwrap = (expression: Ast.Node, depth: number): Ast.Node[] => {
        const inner = this.skipOuter(expression);
        if (depth < 4 && inner.kind === k.Identifier) {
          const held = this.declarationOf(inner);
          const initializer = held?.kind === k.VariableDeclaration && this.isConstName((held as Ast.VariableDeclaration).name)
            ? (held as Ast.VariableDeclaration).initializer : undefined;
          if (initializer && this.skipOuter(initializer).kind === k.CallExpression && this.hookName((this.skipOuter(initializer) as Ast.CallExpression).expression) === 'useMemo') {
            return unwrap(initializer, depth + 1);
          }
        }
        if (inner.kind === k.CallExpression && this.hookName((inner as Ast.CallExpression).expression) === 'useMemo') {
          const made = (inner as Ast.CallExpression).arguments[0] && this.skipOuter((inner as Ast.CallExpression).arguments[0]!);
          if (made && this.isFunctionLiteral(made)) return this.returnsOf(made).flatMap((returned) => unwrap(returned, depth + 1));
        }
        return [expression];
      };
      for (const expression of unwrap(value, 0)) origins.push(this.feedAlong(expression, path, 0));
    }
    return mergeFeedOrigins(origins);
  }

  /**
   * What a call or JSX element of this module passes for a callback parameter of the
   * function it calls (argument `index`, then `path` into it): for `bindersOf`, which
   * collects the functions bound to a callback across the project.
   */
  callbacksPassed(node: CallLike, index: number, path: readonly string[], forResult: boolean): Passed {
    const k = this.kind;
    const out: Passed = { fns: [], params: [] };
    const descend = (expression: Ast.Node, rest: readonly string[]): void => {
      const found = this.functionsAlong(expression, rest, forResult);
      out.fns.push(...found.fns);
      out.params.push(...found.params);
      // (Something passed that may be any function is reported where it is passed: see `bindCallbacks`. A value typed
      // any is kept apart, `untyped`: a component it may be is not reported there, see `spreadTagged`.)
      if (found.unknown && this.typedAnyValue(found.unknown)) out.untyped ??= found.unknown;
    };
    if (this.isCallLike(node)) {
      if (forResult) {
        for (const arg of this.argumentsAt(node, index)) descend(arg, path);
      } else {
        const arg = node.arguments?.[index];
        if (arg && arg.kind !== k.SpreadElement) descend(arg, path);
      }
      return out;
    }
    const [name, ...rest] = path;
    if (index !== 0 || name === undefined) return out;
    for (const attribute of node.attributes.properties) {
      if (attribute.kind === k.JsxSpreadAttribute) {
        descend((attribute as Ast.JsxSpreadAttribute).expression, path);
        continue;
      }
      const { name: attributeName, initializer } = attribute as Ast.JsxAttribute;
      if (attributeName.kind !== k.Identifier || (attributeName as Ast.Identifier).text !== name) continue;
      const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
      if (expression) descend(expression, rest);
    }
    if (name === 'children') for (const child of this.jsxChildren(node)) descend(child, rest);
    return out;
  }

  /** For `callbacksPassed`: a value typed any, or what a callee typed any returns. */
  private typedAnyValue(node: Ast.Node): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const value = this.skipOuter(node);
    const callee = value.kind === this.kind.CallExpression ? this.skipOuter((value as Ast.CallExpression).expression) : undefined;
    return !!(this.typeAt(callee ?? value).flags & TypeFlags.Any);
  }

  /** Spreads a slot's fragment on the data an expression passes for it. */
  protected spreadOn(expression: Ast.Node, slot: Slot, entry: Entry, call: CallLike | undefined): void {
    if (!this.carriedAt(expression).length) return; // null, undefined, ...
    let value = this.resolve(expression);
    if (value.targets.length && this.copyAlsoHolds(expression, value, entry, call)) return;
    // A feed (what `startPages()` returned, or a hook returned of it) handed to a prop typed as one: what the
    // component reads of its pages is read from each page (`insert: { into: feed }` reads nothing).
    if (!value.targets.length && value.lazy?.has('pages')) {
      const pages = value.lazy.get('pages')!();
      if (pages.targets.length) value = pages;
    }
    if (!value.targets.length) {
      // Made here, not fetched (a fixture, column definitions, a fixture in a signal): nothing to select.
      if ((!value.why || this.signalHeld(expression)) && this.madeHere(expression)) {
        const start = expression.getStart(this.sourceFile);
        if (!this.fixtures.some((site) => site.start === start && site.fragment === slot.fragment)) {
          this.fixtures.push({ start, end: expression.end, fragment: slot.fragment, file: entry.file, on: slot.on, callee: entry.name, mock: this.isMockValue(expression) });
        }
        return;
      }
      this.untraceable(expression, value.why);
      return;
    }
    this.addSpread(value.targets, slot, entry, expression, call);
  }

  /**
   * For `spreadOn`: a copy that also holds other schema data under a field of the data copied (`{ ...todo, author: other }`,
   * or two different data spread): what is read of that field is not read of the data copied, where the fragment is
   * spread. TACTIQL1007 at the copy, as `dataCopyFor` says of one written in a call; true when said.
   */
  private copyAlsoHolds(expression: Ast.Node, value: Value, entry: Entry, call: CallLike | undefined): boolean {
    const typenames = this.copyOf(this.typeAt(expression));
    const held = new Map<string, string>();
    for (const [name, nodes] of typenames.length ? value.members ?? [] : []) {
      if (!typenames.some((typename) => !!this.schema.field(typename, name))) continue;
      const other = nodes.find((node) => {
        const written = this.resolve(node);
        return (this.carriedAt(node).length > 0 || written.targets.length > 0) && !(written.targets.length && value.targets.every((target) => !holdsOther(written, target, name)));
      });
      if (other) held.set(name, `${name}: ${this.shortText(other)}`);
    }
    for (const other of held.values()) return this.sayAlsoHolds(expression, other, typenames.length ? typenames : [...new Set(value.targets.map((target) => target.set.type))], entry, call);
    // (One taken out of a list, a Map or a pattern the copy was put into: see `addSpread`.)
    return false;
  }

  /**
   * As `copyAlsoHolds`, of the data itself wherever a fragment is spread on it (a callback handed over by name, a member
   * a spread of props holds, what a tagged template is given): a field written anew (`Target.written`) with other data.
   */
  protected writtenElsewhere(targets: readonly Target[], site: Ast.Node, entry: { name: string }, call: CallLike | undefined): boolean {
    for (const target of targets) {
      for (const [name, gets] of target.written ?? []) {
        // (A name the code added is none a function that takes the data itself reads.)
        if (name !== ANY_FIELD && !this.schema.possibleTypes(target.set.type).some((typename) => !!this.schema.field(typename, name))) continue;
        if (gets.some((get) => holdsOther(get(), target, name))) return this.sayAlsoHolds(site, name === ANY_FIELD ? 'a field' : name, [target.set.type], entry, call);
      }
    }
    return false;
  }

  private sayAlsoHolds(expression: Ast.Node, other: string, copied: readonly string[], entry: { name: string }, call: CallLike | undefined): true {
    const callee = call ? (this.isCallLike(call) ? this.text(call.expression) : `<${this.text(call.tagName)}>`) : `"${entry.name}"`;
    const start = expression.getStart(this.sourceFile);
    // (Each slot and each component a tag may be spreads a fragment of its own at one place.)
    if (this.saidAlsoHolds.has(start)) return true;
    this.saidAlsoHolds.add(start);
    this.report('error', codes.slotNotTraceable, expression,
      `"${this.shortText(expression)}" is a copy of ${copied.join(' | ')} data that also holds "${other}", other schema data: ` +
        `what ${callee} reads of the copy is selected on the data copied, so a field it reads of "${other.replace(/:.*$/, '')}" would be missing. ` +
        `Pass the data itself, and what you write over it as a ${call && !this.isCallLike(call) ? 'prop' : 'parameter'} of its own.`,
      { recipe: 'pass-data-itself' });
    return true;
  }

  /** Whether an expression that is not schema data may be an object holding some. */
  protected mayHoldSchema(expression: Ast.Node): boolean {
    const node = this.skipOuter(expression);
    if (node.kind === this.kind.ObjectLiteralExpression) return true;
    // Any other expression may evaluate to such an object: a variable, a property, what a
    // helper returns (`box(todo)`, `await box(todo)`), either branch of a conditional.
    if (this.isFunctionLiteral(node) || this.primitiveOnly(node)) return false;
    return this.typeHolds(this.typeAt(node));
  }

  /**
   * An object handed over as a whole whose properties the callee reads: spread
   * syntax (`<Item {...props} />`, `f({ ...view })`), or `f(view)` where `f` takes
   * the object apart. Each property the callee has a slot for gets its fragment
   * spread on what is passed for it; others go through `sink`. `under`: the prop the object is passed as, for slots one
   * member down (`<Row todo={todo} />` of `{ todo }: { todo: Pick<Todo, 'text' | 'author'> }`, see `projectedSlots`).
   */
  protected spreadPassThrough(input: Input, overridden: ReadonlySet<string | undefined>, context: SinkContext, under?: string): void {
    const { node, entry } = context;
    // Resolved only for a property that is passed on: one written after the spread is not read from it.
    let resolved: Value | undefined;
    const valueOf = () => resolved ??= this.resolve(input.expression);
    let handedBack: boolean | undefined;
    const given = this.withoutNullish(this.typeAt(input.expression));
    const expected = this.expectedAt(context, input.index, under, input.expression);
    // Spread into an object written in a call to a library whose type lets it read anything (`isEqual({ ...todo }, {})`):
    // every field the data has is handed, as the data itself would be (`libraryReadsAnything`).
    if (!context.fn && expected && this.libraryReadsAnything(input, context, expected)) return;
    // At a place of the library's own type parameter (i18next's `t<T extends TOptions>(key, options: T)`): what the call's
    // other positions name of the data, or that nothing does, as for the data itself.
    if (!context.fn && input.spread && input.name === undefined && this.isCallLike(node) && this.facts.direct(given).length &&
      this.libraryKeys({ ...input, spread: false }, context, true)) return;
    const wanted = expected && !this.isLoose(expected) ? this.withoutNullish(this.constraintOf(expected)) : undefined;
    // The object as written: in place, or a const of this module holding it (`const props = { rows: todos }`).
    let written: Ast.Node | undefined;
    const writtenAs = () => {
      if (written) return written;
      written = this.skipOuter(input.expression);
      const declaration = written.kind === this.kind.Identifier ? this.declarationOf(written) : undefined;
      if (declaration?.kind === this.kind.VariableDeclaration && declaration.getSourceFile().fileName === this.file && this.isConstName((declaration as Ast.VariableDeclaration).name) &&
          (declaration as Ast.VariableDeclaration).initializer) written = (declaration as Ast.VariableDeclaration).initializer!;
      return written;
    };
    // Only the properties its type has are passed; the type checker sees to the rest. For a library's, the lists of the data
    // first: one that cannot be seen is said once, by the name of its rows (`rowData`), not of its options (`gridOptions`).
    const properties = this.checker.getPropertiesOfType(given).filter(({ name }) => !overridden.has(name));
    const fromPackage = !context.fn && properties.length > 0 && this.packageCode(node);
    this.facts.prefetchPropertyTypes(properties, fromPackage ? given : undefined, wanted);
    const rows = (property: Sync.Symbol) => {
      const type = this.facts.propertyType(given, property.name);
      const list = type && this.withoutNullish(type);
      return !!list && this.facts.isList(list) && this.listItemTypes(list).some((item) => this.facts.direct(this.withoutNullish(item)).length > 0);
    };
    const ordered = fromPackage ? [...properties.filter(rows), ...properties.filter((property) => !rows(property))] : properties;
    for (const property of ordered) {
      const name = property.name;
      // Spread into a place of a function of the project the checker types any (`<Row {...{ todo }} />` of `Row(props: any)`,
      // a member `todo: any`): TACTIQL1160, as for the prop written out (see `anyParameter`).
      const placed = expected && (expected.flags & this.host.backend.sync.TypeFlags.Any ? expected : wanted && this.facts.propertyType(wanted, name));
      if (placed && placed.flags & this.host.backend.sync.TypeFlags.Any) {
        const type = this.facts.propertyType(given, name);
        const held = this.objectProperties(writtenAs())?.get(name);
        if (type && this.facts.carried(type).length && this.anyParameter(context, input.index, held ?? input.expression, { prop: name, carried: true })) continue;
      }
      const slot = entry?.slots.find((candidate) => candidate.index === input.index &&
        (under === undefined ? candidate.path.length === 1 : candidate.path.length === 2 && candidate.path[0] === under) && candidate.path.at(-1) === name);
      const want = !slot && wanted ? this.facts.propertyType(wanted, name) : undefined;
      // Nothing asked of a property neither a slot nor the parameter takes, unless a package's code is handed it.
      if (!slot && !want && !fromPackage) continue;
      const type = this.facts.propertyType(given, name);
      const carried = type ? this.facts.carried(type) : [];
      // Schema data handed to code out of sight (a library's component or function), whatever type the checker gives the
      // spread's place (a class component's props have none here): see below.
      const library = fromPackage && !slot && carried.length > 0;
      if (!slot && !want && !library) continue;
      let member: Value;
      const value = valueOf();
      // A field with arguments the prop's type of some fields includes (`note` of `todo: Omit<Todo, 'id'>`): the type asks for
      // it, and a plain read cannot fetch it. Said once, naming the field and the type, with both ways out.
      if (under !== undefined && !slot && want && this.argumentsInProjection(value, name, input, wanted!, under, context)) continue;
      if (value.param && !value.members?.has(name)) {
        // The caller's own props, passed on: their slots are the caller's fragments.
        const path: ParamPath = { ...value.param, path: [...value.param.path, name] };
        member = carried.length ? { targets: this.slotTarget(path) } : { targets: EMPTY.targets, param: path };
      } else {
        member = this.memberOf(value, name, input.expression, undefined);
      }
      // Handed to code out of sight (a library's component or function, `<DataGrid {...props} />`): the rows a library reads
      // by what the same call names, as when written as a property of their own (see `libraryKeys`).
      if (library && member.targets.length && type) {
        // Named as written where the spread's object is (`todos` of `{ rows: todos }`), else by its way (`props.rows`).
        const at = this.objectProperties(writtenAs())?.get(name);
        const text = at ? this.shortText(at) : `${this.shortText(input.expression)}.${name}`;
        if (this.libraryKeys({ index: input.index, name, expression: input.expression, spread: false, held: { targets: member.targets, type, text } }, context)) continue;
      }
      if (carried.length && !member.targets.length) {
        if (member.why === REPORTED) continue;
        // A fixture made in the code (`<Card {...{ todo: mock<Todo>({ ... }) }} />`, `{...props}` of a `const` holding one): it selects nothing.
        const held = this.objectProperties(writtenAs())?.get(name);
        if (held && !member.why && this.madeHere(held)) continue;
        // Columns the code makes, handed to a library beside its rows (`columnDefs: defs`): they hold no data, and what
        // they name or read of the rows is the rows' (see `libraryKeys`).
        if (library && held && this.madeColumns(held, 0)) continue;
        // What a package handed the function back to an element of the same package (react-select's `components.Option`
        // given the `props` its `<Select>` passed an `Option` component): the package already holds the data.
        if (!slot && (handedBack ??= this.handedBackToPackage(input.expression, node))) continue;
        this.report('error', codes.slotNotTraceable, input.expression,
          `Cannot see what "${this.text(input.expression)}" passes as "${name}" here, so the fields read from it cannot be added to the query` +
          `${member.why ? ` (${member.why})` : ''}. Pass "${name}" explicitly${input.spread ? ' after the spread' : ''}.`, { recipe: 'pass-explicitly' });
        continue;
      }
      if (slot) {
        if (member.targets.length) this.addSpread(member.targets, slot, entry!, input.expression, node);
        continue;
      }
      if (!want) continue;
      // A prop the callee takes with some of a schema type's fields (`<Read {...props} />` of `{ todo }: { todo: Pick<Todo,
      // 'text' | 'author'> }`, see `projectedSlots`): what it reads of each member that is a whole schema object, spread on
      // what is passed there (of the caller's own props, the caller's fragment there). Its other fields are what the type
      // states, selected as for any prop typed so; nothing of it is out of sight.
      const deeper = under === undefined ? (entry?.slots ?? []).filter((other) => other.index === input.index && other.path.length === 2 && other.path[0] === name) : [];
      for (const slotBelow of deeper) {
        const inner = slotBelow.path[1]!;
        const held = member.param && !member.targets.length
          ? { targets: this.slotTarget({ ...member.param, path: [...member.param.path, inner] }) }
          : this.memberOf(member, inner, input.expression, undefined);
        if (held.targets.length) {
          this.addSpread(held.targets, slotBelow, entry!, input.expression, node);
          continue;
        }
        // Nothing the compiler can trace is passed there (`<Show {...this.props} />` in a class component): said as for a
        // prop that is the schema type itself, above.
        if (member.targets.length || member.param || member.members || member.lazy || member.why === REPORTED) continue;
        this.report('error', codes.slotNotTraceable, input.expression,
          `Cannot see what "${this.text(input.expression)}" passes as "${name}" here, so the fields read from its "${inner}" cannot be added to ` +
          `the query${member.why ? ` (${member.why})` : ''}. Pass "${name}" explicitly${input.spread ? ' after the spread' : ''}.`, { recipe: 'pass-explicitly' });
        break;
      }
      this.sinkValue(member, want, input.expression, deeper.length ? undefined : this.unseen(context, { index: input.index, name }));
    }
  }

  /**
   * `<ShowRest todo={rest} />` of `{ todo }: { todo: Omit<Todo, 'id'> }`, where the type includes `note`, a field with
   * arguments: the type states what is selected, and a plain read of `note` has no value to select. TACTIQL1016 naming the
   * field and the type, with a Pick of what is read or the field left out as the fix.
   */
  private argumentsInProjection(value: Value, name: string, input: Input, wanted: Sync.Type, under: string, context: SinkContext): boolean {
    const typenames = [...new Set(value.targets.flatMap((target) => this.schema.possibleTypes(target.set.type)))];
    const definition = typenames.map((typename) => this.schema.field(typename, name)).find(Boolean);
    if (!definition?.args.length || readableWithout(definition)) return false;
    const callee = context.fn && this.functionName(context.fn);
    this.report('error', codes.structuralArguments, input.expression,
      this.argumentsInTypeMessage(input.expression, wanted, name, typenames.length === 1 ? typenames[0]! : value.targets[0]!.set.type,
        { as: under, reader: callee ? `the fields "${callee}" reads` : undefined }), { recipe: 'pick-what-is-read' });
    return true;
  }

  /**
   * TACTIQL1016 where the type the data is passed as is some of a schema type's fields (`Omit<Todo, 'id'>`) and includes one
   * that takes arguments: names the field and the type, and both ways out, a Pick of what is read or the field left out.
   */
  protected argumentsInTypeMessage(site: Ast.Node, type: Sync.Type, name: string, typename: string, place: { as?: string; reader?: string }): string {
    const written = this.checker.typeToString(type).replaceAll('"', "'");
    const omitted = /^Omit<(\w+), (.+)>$/.exec(written);
    const holder = place.as === undefined ? 'it' : `"${place.as}"`;
    return `"${this.text(site)}" is passed ${place.as === undefined ? `where ${written} is expected,` : `as "${place.as}", typed ${written},`} which ` +
      `includes "${name}": ${name} takes arguments, so the query cannot fetch it as a plain field. Type ${holder} by ` +
      `${place.reader ?? 'the fields read of it'}, Pick<${typename}, ...>, or leave ${name} out ` +
      `${omitted ? `as well: Omit<${omitted[1]}, ${omitted[2]} | '${name}'>` : `of ${written}`}.`;
  }


  /**
   * Whether a spread's object is the parameter of the function it is written in, typed by the package whose element or
   * function it is spread into: props that package hands the function (react-select's `OptionProps`, given to an `Option`
   * component in place or in another module), handed back to it (`<components.Option {...props}>`). Its type is the
   * only evidence of who calls the function where that is another module.
   */
  private handedBackToPackage(expression: Ast.Node, node: CallLike): boolean {
    const k = this.kind;
    const spread = this.skipOuter(expression);
    if (spread.kind !== k.Identifier) return false;
    const parameter = this.declarationOf(spread);
    if (parameter?.kind !== k.Parameter || !this.isFnNode(parameter.parent)) return false;
    // Called by the package, not by the project: a function literal written where the package is handed it (a prop of its
    // element, a member of an object there, an argument of its call), or a function of this module no code calls or renders
    // (`onlyHandedOn`), whose props are then not the project's (`<AgWhole rowData={todos} />` renders one typed by AG Grid's).
    const fn = parameter.parent as FnNode;
    let site: Ast.Node = fn;
    while (site.parent && (this.isWrapper(site.parent) || site.parent.kind === k.ConditionalExpression)) site = site.parent;
    if (this.isFunctionLiteral(fn) && site.parent?.kind !== k.VariableDeclaration) {
      let at: Ast.Node | undefined = site.parent;
      for (let depth = 0; at?.kind === k.PropertyAssignment && depth < 4; depth++) at = at.parent?.parent;
      const owner = at?.kind === k.JsxExpression && at.parent?.kind === k.JsxAttribute ? at.parent.parent.parent
        : at?.kind === k.CallExpression ? at : undefined;
      if (!owner || !this.packageCode(owner as CallLike)) return false;
    } else if (!this.onlyHandedOn(fn, site)) return false;
    const type = this.withoutNullish(this.typeAt(parameter));
    const symbol = type.getAliasSymbol() ?? type.getSymbol();
    const typed = symbol?.declarations[0]?.resolve();
    const element = this.isCallLike(node) ? this.signatureOf(node).declaration?.resolve()
      : this.tagComponent(node).fn ?? this.declarationOf((node as Ast.JsxOpeningLikeElement).tagName);
    const own = typed && this.packageOf(typed);
    return !!own && !!element && own === this.packageOf(element);
  }

  /**
   * For `handedBackToPackage`: whether a function of this module (a declaration, or a `const` of a literal, `site`) is not
   * exported and no code of the module calls or renders it by its name, so that only what it is handed to calls it. One
   * another module may import is not known here.
   */
  private onlyHandedOn(fn: FnNode, site: Ast.Node): boolean {
    const k = this.kind;
    if (fn.getSourceFile().fileName !== this.file) return false;
    const holder = fn.kind === k.FunctionDeclaration ? fn : site.parent?.kind === k.VariableDeclaration ? site.parent.parent?.parent : undefined;
    const named = fn.kind === k.FunctionDeclaration ? (fn as Ast.FunctionDeclaration).name : (site.parent as Ast.VariableDeclaration | undefined)?.name;
    if (!holder || named?.kind !== k.Identifier) return false;
    if ((holder as Ast.FunctionDeclaration).modifiers?.some((modifier) => modifier.kind === k.ExportKeyword)) return false;
    const name = (named as Ast.Identifier).text;
    let used = false;
    const visit = (node: Ast.Node): void => {
      if (used) return;
      if (node.kind === k.Identifier && (node as Ast.Identifier).text === name && !same(node, named)) {
        const parent = node.parent;
        // A call, a render, or a way out of the module (`export { name }`, `export default name`).
        if ((parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).expression, node)) ||
          ((parent?.kind === k.JsxOpeningElement || parent?.kind === k.JsxSelfClosingElement) && same((parent as Ast.JsxOpeningElement).tagName, node)) ||
          parent?.kind === k.ExportSpecifier || parent?.kind === k.ExportAssignment) used = true;
      }
      node.forEachChild(visit);
    };
    visit(this.sourceFile);
    return !used;
  }

  /** The package a declaration is in: its directory under node_modules (`@types/x` is `x`'s), or the module a `declare module 'x'` names. */
  private packageOf(declared: Ast.Node): string | undefined {
    const path = declared.getSourceFile().fileName.replace(/\\/g, '/');
    const own = ownPackageOf(path);
    if (own) return own;
    const found = /.*\/node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(path)?.[1];
    if (found) return found.startsWith('@types/') ? found.slice(7).replace(/^(.+)__/, '@$1/') : found;
    return this.ambientModuleOf(declared);
  }

  /** Whether a declaration is of a test's assertion package (`ASSERTION_PACKAGES`), by its package or `declare module`. */
  protected assertionPackage(declared: Ast.Node): boolean {
    return [this.packageOf(declared), this.ambientModuleOf(declared)].some((name) => !!name && ASSERTION_PACKAGES.has(name));
  }

  /** The `declare module 'name'` a declaration is in (`assert` of @types/node, a stub of a package). */
  private ambientModuleOf(declared: Ast.Node): string | undefined {
    for (let at: Ast.Node | undefined = declared.parent; at; at = at.parent) {
      if (at.kind === this.kind.ModuleDeclaration && (at as Ast.ModuleDeclaration).name.kind === this.kind.StringLiteral) {
        return ((at as Ast.ModuleDeclaration).name as Ast.StringLiteral).text;
      }
    }
    return undefined;
  }

  /**
   * An object literal written as an argument that copies schema data (`{ ...todo }`,
   * `{ ...todo, text: 'x' }`), where the callee takes the whole parameter: the data it
   * copies, which the callee's fragment is spread on, as when the data itself is passed.
   * Not when it spreads more than one object, or a property it writes holds schema data,
   * which the fragment spread on the copied data would not select.
   */
  protected dataCopyFor(
    node: CallLike, input: Input, slot: Slot | undefined, fn: FnNode | undefined,
  ): { literal: Ast.Node; targets: readonly Target[]; slot: Slot } | typeof REPORTED | undefined {
    const k = this.kind;
    if (!slot || !this.carriedAt(input.expression).length) return undefined;
    // A call's object written in place (`done({ ...todo, text: 'x' })`), or an element's props (`<Show {...todo} extra={1} />`
    // for `Show(props: Todo & { extra?: number })`): the props are a copy of the data spread into them.
    const jsx = !this.isCallLike(node);
    const argument = jsx ? undefined : node.arguments?.[input.index];
    const literal = jsx ? node.attributes : argument && this.skipOuter(argument);
    if (!literal || (!jsx && literal.kind !== k.ObjectLiteralExpression)) return undefined;
    const properties: readonly Ast.Node[] = jsx ? [...node.attributes.properties, ...this.jsxChildren(node)] : (literal as Ast.ObjectLiteralExpression).properties;
    // Another member that holds, or may hold, schema data: a spread, or a property written over the copy.
    const other = properties.find((property) => {
      if (same(property, input.expression.parent)) return false;
      let value: Ast.Node | undefined;
      if (property.kind === k.SpreadAssignment || property.kind === k.JsxSpreadAttribute) value = (property as Ast.SpreadAssignment).expression;
      else if (property.kind === k.PropertyAssignment) value = (property as Ast.PropertyAssignment).initializer;
      else if (property.kind === k.ShorthandPropertyAssignment) value = (property as Ast.ShorthandPropertyAssignment).name;
      else if (property.kind === k.JsxAttribute) {
        const { name, initializer } = property as Ast.JsxAttribute;
        if (name.kind === k.Identifier && (name as Ast.Identifier).text === 'key') return false;
        if (!initializer || initializer.kind === k.StringLiteral) return false;
        value = initializer.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : initializer;
        if (!value) return false;
      } else if (jsx) {
        // A child: text says nothing; an expression or element may hold data.
        if (property.kind === k.JsxText) return false;
        value = property.kind === k.JsxExpression ? (property as Ast.JsxExpression).expression : property;
        if (!value) return false;
      }
      return !value || this.carriedAt(value).length > 0 || this.mayHoldSchema(value);
    });
    const targets = this.resolve(input.expression).targets;
    if (!other) return targets.length ? { literal, targets, slot } : undefined;
    const callee = jsx ? `<${this.text(node.tagName)}>` : this.text(node.expression);
    const parameter = fn?.parameters[input.index];
    const name = jsx ? 'its props' : parameter?.name.kind === k.Identifier ? `"${this.text(parameter.name)}"` : 'its parameter';
    const what = other.kind === k.SpreadAssignment || other.kind === k.JsxSpreadAttribute ? `also ${jsx ? 'spread' : 'spreads'} "${this.text((other as Ast.SpreadAssignment).expression)}"`
      : `also ${jsx ? 'hold' : 'holds'} "${this.text(other).split('\n')[0]}"`;
    const spread = this.skipOuter(input.expression);
    const prop = spread.kind === k.Identifier ? this.text(spread) : 'data';
    const fix = jsx ? `Pass the data as a prop of its own, ${callee.slice(0, -1)} ${prop}={${this.text(input.expression)}} />, typed with the data's type`
      : `Pass the data itself, ${callee}(${this.text(input.expression)}), and give "${callee}" what you would write over it as a parameter of its own`;
    this.report('error', codes.slotNotTraceable, jsx ? input.expression.parent : literal,
      `"${callee}" takes ${name} whole, so what it reads of ${jsx ? 'them' : 'a copy'} is selected on the data ${jsx ? 'spread into them' : 'copied'}, "${this.text(input.expression)}", ` +
      `and ${jsx ? 'they' : 'the copy'} ${what}, which may hold other schema data that would not be selected. ${fix}.`, { recipe: 'pass-data-itself' });
    return REPORTED;
  }

  /** The type a callee declares for what an input is passed as, before type arguments are inferred. */
  protected expectedAt(context: SinkContext, index: number, name: string | undefined, expression: Ast.Node): Sync.Type | undefined {
    const { node, fn } = context;
    const k = this.kind;
    let declaration: Ast.Node | undefined = fn;
    if (!declaration) {
      const tag = this.isCallLike(node) ? undefined : node.tagName;
      // Intrinsic elements (`<div>`) only have attributes the type checker knows.
      if (tag && tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return this.checker.getContextualType(expression as Ast.Expression);
      const signature = this.signatureOf(node);
      if (this.checker.isUnknownSignature(signature)) return undefined;
      declaration = signature.declaration?.resolve();
      if (!declaration) return undefined;
      // A function type of the project inside a generic type (`cell: (row: Row) => ...` of
      // `Column<Row>`): its parameter is the type argument the value was declared with
      // (`Column<Todo>`), and whatever function is stored there reads it.
      const declared = this.facts.declaredSignature(declaration);
      const own = this.facts.parameterType(declared, index);
      if (!isExternalPath(declaration.getSourceFile().fileName) && !declared.typeParameters?.length &&
          own.flags & this.host.backend.sync.TypeFlags.TypeParameter && !this.isFnNode(declaration)) {
        const instantiated = this.facts.parameterType(signature, index);
        if (!(instantiated.flags & this.host.backend.sync.TypeFlags.TypeParameter)) {
          return name === undefined ? instantiated : this.facts.propertyType(this.withoutNullish(instantiated), name);
        }
      }
      // A function value whose type a library declares in a generic type it handed out
      // (`run` of `useAction<A, R>`: `(...args: A) => ...`, a `debounce` result): it is
      // called with the arguments its type was instantiated with, and the function behind
      // it reads them, not the library. Loose only when its own signature is generic.
      if (isExternalPath(declaration.getSourceFile().fileName) && declaration.kind === k.FunctionType && !declared.typeParameters?.length && this.isLoose(own)) {
        const instantiated = this.facts.parameterType(signature, index);
        if (!this.isLoose(instantiated)) {
          return name === undefined ? instantiated : this.facts.propertyType(this.withoutNullish(instantiated), name);
        }
      }
    }
    let type: Sync.Type | undefined = this.facts.parameterType(this.facts.declaredSignature(declaration), index);
    if (name !== undefined) {
      const generic = this.withoutNullish(type).isTypeParameter();
      type = this.withoutNullish(this.constraintOf(type));
      // A property of an object handed to a place typed `any` (`Response.json({ todos })`) is as loose,
      // and so is one of an object handed to a type parameter (`structuredClone({ todo })`).
      const { TypeFlags } = this.host.backend.sync;
      if (type.flags & (TypeFlags.Any | TypeFlags.Unknown | TypeFlags.TypeParameter)) return type;
      // (And one of an object handed to a library's `object`, lodash's `template('<%= todo.text %>')({ todo })`.)
      if (!context.fn && !generic && type.flags & TypeFlags.NonPrimitive) return type;
      type = this.facts.propertyType(type, name) ?? this.genericIndexType(type);
    }
    return type;
  }

  /**
   * The type parameter an index signature holds, before inference: what a property of
   * an object handed to `Object.entries<T>(o: { [key: string]: T })` lands in. The
   * checker's contextual type would be the inferred type argument (the schema type), as
   * if the callee read it.
   */
  private genericIndexType(type: Sync.Type): Sync.Type | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    for (const member of members) {
      if (!(member.flags & TypeFlags.Object)) continue;
      for (const info of this.checker.getIndexInfosOfType(member)) if (info.valueType.flags & TypeFlags.TypeParameter) return info.valueType;
    }
    return undefined;
  }

  /** `expectedAt` for a path into the argument: property names, and `ELEMENT` for the items of a list. */
  protected expectedAtPath(context: SinkContext, index: number, path: readonly string[], expression: Ast.Node): Sync.Type | undefined {
    const first = path[0] === ELEMENT ? undefined : path[0];
    let type = this.expectedAt(context, index, first, expression);
    for (const segment of path.slice(first === undefined ? 0 : 1)) {
      if (!type) return undefined;
      type = this.withoutNullish(this.constraintOf(type));
      if (segment !== ELEMENT) type = this.facts.propertyType(type, segment);
      else type = this.facts.isList(type) ? this.checker.getIndexTypeOfType(type, this.host.backend.sync.IndexKind.Number) : undefined;
    }
    return type;
  }

  /** `X | null | undefined` as `X` when one type remains; unlike `getNonNullableType`, never `T & {}`. */
  protected withoutNullish(type: Sync.Type): Sync.Type {
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & TypeFlags.Union)) return type;
    const rest = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
    return rest.length === 1 ? rest[0]! : type;
  }

  protected constraintOf(type: Sync.Type): Sync.Type {
    return this.facts.constraintOf(type);
  }

  /**
   * Why a prop typed with some of a schema type's fields gets no slots one member down (see `projectionHeld`): the use of it
   * the compiler does not follow, by where it is. Ends with what to do, so it is the whole message.
   */
  private projectionBlocked(context: SinkContext, index: number, name: string | undefined): string | undefined {
    const { fn, node } = context;
    const k = this.kind;
    if (!fn?.body || name === undefined) return undefined;
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken || !this.projectedSlots(this.typeAt(parameter)).some((slot) => slot.path[0] === name)) return undefined;
    const block = this.projectionBlock(fn, parameter, name);
    if (!block) return undefined;
    const callee = this.text(this.isCallLike(node) ? node.expression : node.tagName);
    const at = this.host.position(block);
    const outer = this.outermost(block);
    const call = outer.parent?.kind === k.CallExpression && (outer.parent as Ast.CallExpression).arguments.some((argument) => same(argument, outer))
      ? outer.parent as Ast.CallExpression : undefined;
    const by = call ? this.shortText((call as Ast.CallExpression).expression) : undefined;
    // Inside what a call is given (`useReactTable({ data: [row] })`): handed to that call, in that part of its argument.
    let part: Ast.Node = outer;
    while (part.parent && [k.ArrayLiteralExpression, k.ObjectLiteralExpression, k.PropertyAssignment, k.ShorthandPropertyAssignment, k.SpreadElement,
      k.SpreadAssignment, k.ParenthesizedExpression].includes(part.parent.kind)) part = part.parent;
    const holder = !call && part !== outer && part.parent?.kind === k.CallExpression &&
      (part.parent as Ast.CallExpression).arguments.some((argument) => same(argument, part)) ? part.parent as Ast.CallExpression : undefined;
    const within = holder ? (outer.parent?.parent?.kind === k.PropertyAssignment ? outer.parent.parent : outer.parent!) : undefined;
    const use = block.kind === k.Parameter ? `takes "${name}" in a parameter it does not name (${at})`
      : call && !same(call.arguments[0], outer) && !same(this.declarationOf(block), parameter) && !this.within(block, fn)
        ? `is handed to ${by}() after its first argument (${at}), which calls it with "${name}" out of the compiler's sight`
        : call ? `hands "${name}" to ${by}() (${at}), which the compiler does not follow`
          : holder ? `hands "${name}" to ${this.shortText(holder.expression)}() in "${this.shortText(within!)}" (${at}), which the compiler does not follow`
            : `uses "${name}" in "${this.shortText(outer.parent ?? outer)}" (${at}), which the compiler does not follow`;
    return `"${callee}" ${use}, so what is read there of the schema objects "${name}" holds cannot be added to the query. Hand the fields ` +
      `it reads to "${callee}" as props of their own, or read them in "${callee}" itself, where the compiler follows each read.`;
  }

  /** Why the reads at a call cannot be seen, for errors. */
  private unseen(context: SinkContext, prop?: { index: number; name: string | undefined }): string {
    const { node, fn } = context;
    const k = this.kind;
    const blocked = prop ? this.projectionBlocked(context, prop.index, prop.name) : undefined;
    if (blocked) return blocked;
    const local = this.isCallLike(node) ? undefined : this.localContextWhy(node.tagName);
    if (local) return local;
    const callee = this.text(this.isCallLike(node) ? node.expression : node.tagName);
    if (!this.isCallLike(node)) this.unknownTags.set(node.getStart(this.sourceFile), callee);
    const hoc = this.wrapperOf(this.isCallLike(node) ? node.expression : node.tagName);
    // Called, not rendered (`const flip = produce((d: Todo[]) => ...)`, `flip(todos)`): a function a library made from a
    // function, which is no component and cannot be rendered.
    if (hoc && node.kind === k.CallExpression) {
      const maker = hoc.call.replace(/[<(][^]*$/, '');
      return `"${callee}" is what ${hoc.call} returns, a function "${maker}" made from "${hoc.wrapped}", and the compiler does not follow ` +
        `the data from a call of it into "${hoc.wrapped}". Hand "${maker}" the data and the function in one call where it takes both ` +
        `(immer's produce(data, recipe)), or call a function of this project with the data by its name.`;
    }
    if (hoc) {
      return `"${callee}" is what the higher-order component ${hoc.call} returns, and the compiler cannot see through it to "${hoc.wrapped}" ` +
        `(it does not render "${hoc.wrapped}" with the same props, or its code is out of sight). Render "${hoc.wrapped}" where the data is ` +
        `passed to it, inside what the wrapper adds, or have the wrapper render it with the props it is given (<Inner {...props} />).`;
    }
    // `isSession(value) && value.viewer`: a type guard tells which type the value is, and nothing of what is read after it.
    if (fn?.type?.kind === k.TypePredicate) {
      return `"${callee}" is a type guard, and the compiler does not follow data into one: narrow the value with typeof instead ` +
        `(typeof value === 'object', typeof value !== 'string'), which the compiler follows to what is read after it.`;
    }
    if (fn && this.functionName(fn)) {
      const parameter = prop && fn.parameters[prop.index] && !fn.parameters[prop.index]!.dotDotDotToken ? fn.parameters[prop.index] : undefined;
      const member = parameter && prop!.name !== undefined ? this.unionPropWhy(this.typeAt(parameter), prop!.name) : undefined;
      if (member) return `"${callee}" does not get a fragment for it: ${member}.`;
      // `first(g: Record<string, Todo>)`: the values of a record get no fragment.
      const values = parameter ? this.recordValues(this.typeAt(parameter)) : undefined;
      if (values) {
        return `"${callee}" does not get a fragment for it: it takes the data as the values of a record (${this.checker.typeToString(this.typeAt(parameter!))}), ` +
          `and the compiler makes a fragment for a parameter that is a schema type or a list of one, not for the values of a record. Take a list ` +
          `(${this.shortText(parameter!.name)}: readonly ${values.join(' | ')}[]) and pass Object.values(...) here.`;
      }
      return `"${callee}" does not get a fragment for it: it takes the data inside a type of the project's own, and only a parameter typed ` +
        'by a schema type or by some of its fields (Pick<>, Omit<>), or a prop typed so, gets one';
    }
    if (fn) return `"${callee}" does not get a fragment for it (only named functions do)`;
    const declaration = this.signatureOf(node).declaration;
    if (!declaration) return `the compiler cannot tell which function "${callee}" is`;
    if (declaration.kind === k.FunctionType && this.isActionRun(declaration.resolve())) {
      const given = this.isCallLike(node) ? this.actionGiven(node.expression) : undefined;
      if (given) return given;
      return `"${callee}" runs a useAction() function, and the compiler cannot follow "${callee}" back to the useAction() call ` +
        '(it follows run destructured where useAction() is called, the tuple indexed or destructured later, a hook returning them, also one of several, and the value of a provider of a context). ' +
        `Destructure run where useAction is called (const [run] = useAction(fn)) and call it, or hand it on, from there; or pass the id instead of the object.`;
    }
    if (isExternalPath(declaration.path) || declaration.kind === k.FunctionDeclaration || declaration.kind === k.MethodDeclaration) {
      return this.builtPackage(callee, declaration) ?? `"${callee}" is declared without a body the compiler can see`;
    }
    if (declaration.kind === k.FunctionType || declaration.kind === k.CallSignature || declaration.kind === k.MethodSignature) {
      // `ref.current(todo)` of `useRef(onSelect)`: a callback kept from an earlier render.
      const held = this.isCallLike(node) ? this.refHolding(node.expression) : undefined;
      if (held) {
        return `"${callee}" holds "${held}" as it was in an earlier render, so the compiler cannot see which function runs. ` +
          `Call "${held}" where it is passed in instead (${held}(...)), which the compiler follows to every function passed for it.`;
      }
      // `cells[column]?.(todo)` of a `const cells: Record<string, (todo: Todo) => string> = { ... }`: the functions are written
      // here, and the object's type hides which they are.
      const picked = this.isCallLike(node) ? this.pickedFromWritten(node.expression) : undefined;
      if (picked) {
        return `"${callee}" is picked from "${picked.object}" by a key that ${picked.typed ? `"${picked.object}" is typed to have whatever it is` : 'does not say which of its functions runs'}. ` +
          `${picked.typed ? `Declare "${picked.object}" without its type, with each function's parameter typed instead, and pick` : 'Pick'} ` +
          `${picked.object}[${picked.key} as keyof typeof ${picked.object}]: the compiler then adds what each function it may be reads.`;
      }
      return `"${callee}" is a value of a function type, so the compiler cannot see which function runs`;
    }
    // `new TodoView(todo).title`: a class of the project that keeps what its constructor is given in a field.
    if (node.kind === k.NewExpression && (declaration.kind === k.Constructor || declaration.kind === k.ClassDeclaration || declaration.kind === k.ClassExpression)) {
      return `"${callee}" keeps what its constructor is given, and the compiler does not follow data into the fields of an instance ` +
        `to where they are read. Hand the data to the method that reads it (\`title(todo: Todo) { return todo.text; }\`, ` +
        `\`new ${callee}().title(todo)\`), or to a function`;
    }
    return `the compiler cannot see the code of "${callee}"`;
  }

  /**
   * A component or function of a package built to `dist/`: its declaration is in a `.d.ts` and its parameters
   * name a schema type, which a library's cannot (lodash's take a `T`), so it is the project's own package,
   * consumed built. Its code is not in the program; what to do instead, for TACTIQL1007.
   */
  private builtPackage(callee: string, declaration: NonNullable<Sync.Signature['declaration']>): string | undefined {
    if (!/\.d\.[cm]?ts$/.test(declaration.path)) return undefined;
    const node = declaration.resolve() as Ast.SignatureDeclaration | undefined;
    const source = node?.getSourceFile();
    const typed = source ? (node!.parameters ?? []).map((parameter) => (parameter.type ? source.text.slice(parameter.type.getStart(source), parameter.type.end) : '')).join(' ') : '';
    const named = [...typed.matchAll(/\b[A-Z][A-Za-z0-9_]*/g)].map(([name]) => name).find((name) => this.schema.isComposite(name));
    if (!named) return undefined;
    const from = this.importedFrom(callee.split('.')[0]!);
    // The checker's path is case-folded on a case-insensitive volume; the source file keeps the name.
    return `"${callee}" comes from ${from ? `the package ${from}` : 'a package'} as built code (${basename(source!.fileName)}): its code is not in ` +
      'the program, only its types, so the compiler cannot see what it reads. Consume the package as source: point its package.json ' +
      '"exports" (or a tsconfig "paths" entry) at its src/, which Vite and Next.js then compile with the app ("Monorepos" in the setup guide). ' +
      `Or have it declare what it reads: type the parameter with only those fields, like ${this.pickHint(named)} with each field it reads ` +
      'in place of <field>, and a Pick for each object it reads further.';
  }

  /** The module an identifier of this module is imported from, as the import names it. */
  protected importedFrom(name: string): string | undefined {
    const k = this.kind;
    for (const statement of this.sourceFile.statements) {
      if (statement.kind !== k.ImportDeclaration) continue;
      const declaration = statement as Ast.ImportDeclaration;
      const clause = declaration.importClause;
      const bindings = clause?.namedBindings;
      const names = [
        clause?.name?.text,
        ...(bindings?.kind === k.NamedImports ? (bindings as Ast.NamedImports).elements.map((element) => element.name.text) : []),
        ...(bindings?.kind === k.NamespaceImport ? [(bindings as Ast.NamespaceImport).name.text] : []),
      ];
      if (names.includes(name) && declaration.moduleSpecifier.kind === k.StringLiteral) return (declaration.moduleSpecifier as Ast.StringLiteral).text;
    }
    return undefined;
  }

  /**
   * Why the function `useAction()` is given cannot be followed, when `callee` is the `run` destructured
   * where it is called: a binding that changes the call (`actions.run.bind(actions, 'urgent')`,
   * `actions.run.bind(other)`), or a value the compiler cannot tell the function of; with a function
   * written out that makes the same call, its parameters those of `run`.
   */
  private actionGiven(callee: Ast.Node): string | undefined {
    const k = this.kind;
    const name = this.skipOuter(callee);
    const declaration = name.kind === k.Identifier ? this.declarationOf(name) : undefined;
    const pattern = declaration?.kind === k.BindingElement ? declaration.parent : undefined;
    if (pattern?.kind !== k.ArrayBindingPattern || (pattern as Ast.ArrayBindingPattern).elements[0] !== declaration) return undefined;
    const variable = pattern.parent;
    const call = variable?.kind === k.VariableDeclaration && (variable as Ast.VariableDeclaration).initializer ? this.skipOuter((variable as Ast.VariableDeclaration).initializer!) : undefined;
    if (call?.kind !== k.CallExpression || !this.isUseAction(call as Ast.CallExpression)) return undefined;
    const argument = (call as Ast.CallExpression).arguments[0];
    if (!argument) return undefined;
    const action = this.skipOuter(argument);
    const bound = action.kind === k.CallExpression ? this.calleeMember((action as Ast.CallExpression).expression) : undefined;
    // What `run` takes, written out: `(todo: Todo)`, of the function a binding is made of (less what it binds) or of the value's type.
    const boundFn = bound?.name === 'bind' ? this.functionFromExpression(bound.receiver) ?? this.functionFromDeclaration(this.declarationOf(this.calleeMember(bound.receiver)?.nameNode ?? bound.receiver)) : undefined;
    const kept = boundFn?.parameters.slice(Math.max(0, (action as Ast.CallExpression).arguments.length - 1));
    const [signature] = kept ? [] : this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(argument)));
    const names = kept
      ? (kept.every((parameter) => parameter.name.kind === k.Identifier && !parameter.dotDotDotToken) ? kept.map((parameter) => this.text(parameter.name)) : [''])
      : signature?.getParameters().map((parameter) => parameter.name) ?? [''];
    const takes = names.every((parameter) => /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/u.test(parameter))
      ? names.map((parameter, index) => `${parameter}: ${this.checker.typeToString(kept ? this.typeAt(kept[index]!) : this.facts.parameterType(signature!, index))}`).join(', ')
      : undefined;
    if (bound?.name === 'bind') {
      const [self, ...rest] = (action as Ast.CallExpression).arguments;
      const method = this.calleeMember(bound.receiver);
      // The call the binding makes: the method on the object it is bound to (when that object has the same
      // method), or the function, with the bound arguments first.
      const sameMethod = method && self && method.name !== undefined && this.text(this.skipOuter(self)) !== this.text(method.receiver) &&
        same(this.facts.propertySymbol(this.typeAt(self), method.name)?.valueDeclaration?.resolve(), this.declarationOf(method.nameNode));
      const target = !method ? this.text(bound.receiver)
        : !self || this.text(this.skipOuter(self)) === this.text(method.receiver) ? this.text(bound.receiver)
        : sameMethod ? `${this.text(self)}.${method.name}`
        : undefined;
      const changes = rest.length ? `binds arguments too (${rest.map((arg) => this.text(arg)).join(', ')}), so what a call of "${this.text(callee)}" passes lands on later parameters`
        : `runs "${this.text(bound.receiver)}" with \`this\` being "${this.text(self!)}", another object than the one it is taken from`;
      const rewrite = target && takes !== undefined
        ? `useAction((${takes}) => ${target}(${[...rest.map((arg) => this.text(arg)), ...names].join(', ')}))`
        : `useAction((${takes ?? '...'}) => ...), the call written out.`;
      return `"${this.text(callee)}" runs what useAction() is given, ${this.text(argument)}, and the compiler does not follow that binding: it ${changes}. ` +
        `It follows a function, a function written out, and a method bound to the object it is taken from (${method ? `${this.text(method.receiver)}.${method.name}.bind(${this.text(method.receiver)})` : `${this.text(bound.receiver)}.bind(null)`}). ` +
        `Give useAction() a function written out that makes the call: ${rewrite}${rewrite.endsWith('.') ? '' : '.'}`;
    }
    if (this.isFunctionLiteral(action) || this.actionsOf(call, [0])?.length) return undefined;
    return `"${this.text(callee)}" runs what useAction() is given, ${this.text(argument)}, and the compiler cannot tell which function that is ` +
      `(it follows a function, a function written out, and a method bound to the object it is taken from). ` +
      `Give useAction() a function written out that calls the one it runs: useAction((${takes ?? '...'}) => ...).`;
  }

  /** `onSelect` of `ref.current` where `const ref = useRef(onSelect)`. */
  private refHolding(callee: Ast.Node): string | undefined {
    const k = this.kind;
    const access = this.skipOuter(callee);
    if (access.kind !== k.PropertyAccessExpression || (access as Ast.PropertyAccessExpression).name.text !== 'current') return undefined;
    const receiver = this.skipOuter((access as Ast.PropertyAccessExpression).expression);
    const declaration = receiver.kind === k.Identifier ? this.declarationOf(receiver as Ast.Identifier) : undefined;
    const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
    const call = initializer && this.skipOuter(initializer);
    if (call?.kind !== k.CallExpression || !/(^|\.)useRef$/.test(this.text((call as Ast.CallExpression).expression))) return undefined;
    const [held] = (call as Ast.CallExpression).arguments;
    return held && this.skipOuter(held).kind === k.Identifier ? this.text(held) : undefined;
  }

  /** The recipe of TACTIQL1007 for a reason `unseen` gives. */
  /**
   * `<Ctx.Provider value={row}>` of a context made with createContext() inside a function (Preact types its Provider as a
   * component): no component to rewrite or type, the context to make at the top level of a module.
   */
  private localContextWhy(tag: Ast.Node): string | undefined {
    const k = this.kind;
    if (tag.kind !== k.PropertyAccessExpression || (tag as Ast.PropertyAccessExpression).name.text !== 'Provider') return undefined;
    const object = this.skipOuter((tag as Ast.PropertyAccessExpression).expression);
    const declaration = object.kind === k.Identifier ? this.declarationOf(object) : undefined;
    const made = declaration?.kind === k.VariableDeclaration && (declaration as Ast.VariableDeclaration).initializer
      ? this.skipOuter((declaration as Ast.VariableDeclaration).initializer!) : undefined;
    if (made?.kind !== k.CallExpression || !/(^|\.)createContext$/.test(this.text(this.skipOuter((made as Ast.CallExpression).expression)))) return undefined;
    let fn: Ast.Node | undefined = declaration!.parent;
    while (fn && fn.kind !== k.SourceFile && !this.isFnNode(fn)) fn = fn.parent;
    if (!fn || fn.kind === k.SourceFile) return undefined;
    const maker = this.functionName(fn as FnNode);
    const typed = (made as Ast.CallExpression).typeArguments?.[0];
    const named = (maker ?? '').replace(/^(make|create|use)/, '').replace(/(Provider|Context|Ctx)$/, '') || 'Data';
    const context = `${named.charAt(0).toUpperCase()}${named.slice(1)}Context`;
    return `"${this.text(tag)}" provides a context made with createContext() inside ${maker ? `"${maker}"` : 'a function'} ` +
      `(\`${this.shortText(made)}\`), and the compiler follows the data a context is given only where createContext() is called at the top ` +
      `level of a module and read with useContext() of it. Make the context there, \`const ${context} = createContext${typed ? `<${this.text(typed)}>` : ''}(null)\`, ` +
      `provide it with <${context}.Provider value={...}>, and read it with useContext(${context}).`;
  }

  protected unseenRecipe(reason: string): RecipeId<'TACTIQL1007'> {
    if (/provides a context made with createContext\(\) inside/.test(reason)) return 'context-at-module-level';
    if (/as it was in an earlier render/.test(reason)) return 'call-where-passed';
    if (/higher-order component/.test(reason)) return 'render-wrapped';
    if (/made from "[^"]*", and the compiler does not follow the data from a call of it/.test(reason)) return 'data-in-one-call';
    if (/is a type guard/.test(reason)) return 'narrow-with-typeof';
    if (/runs what useAction\(\) is given/.test(reason)) return 'write-out-action';
    if (/runs a useAction\(\) function/.test(reason)) return 'destructure-run';
    if (/as built code/.test(reason)) return 'consume-as-source';
    if (/where the compiler follows each read\.$/.test(reason)) return 'read-in-component';
    if (/in a member of the union|in one member of the union and /.test(reason)) return 'type-each-member';
    if (/not for the values of a record/.test(reason)) return 'take-a-list';
    if (/is picked from "[^"]*" by a key that /.test(reason)) return 'pick-by-own-key';
    return 'type-with-fields';
  }

  /**
   * The type of a callee that says nothing of the function that runs: `Function` (also `unknown` narrowed to it by
   * `typeof value === 'function'`), or every call signature `(...args: any[]) => any`. Undefined for any other: one
   * typed any is TACTIQL1160's (see `anyCallee`).
   */
  private blindCallee(callee: Ast.Node): string | undefined {
    const k = this.kind;
    const type = this.withoutNullish(this.typeAt(callee));
    if (type.flags & (this.host.backend.sync.TypeFlags.Any | this.host.backend.sync.TypeFlags.Unknown)) return undefined;
    const signatures = this.facts.callSignaturesOf(type);
    if (!signatures.length) return type.getSymbol()?.name === 'Function' ? 'Function' : undefined;
    const blind = signatures.every((signature) => {
      const declaration = signature.declaration?.resolve() as Ast.SignatureDeclaration | undefined;
      const [only, ...others] = declaration?.parameters ?? [];
      const anyList = only?.type && ((only.type.kind === k.ArrayType && (only.type as Ast.ArrayTypeNode).elementType.kind === k.AnyKeyword) ||
        (only.type.kind === k.TypeReference && this.text((only.type as Ast.TypeReferenceNode).typeName) === 'Array' &&
          (only.type as Ast.TypeReferenceNode).typeArguments?.length === 1 && (only.type as Ast.TypeReferenceNode).typeArguments![0]!.kind === k.AnyKeyword));
      return !!declaration && !others.length && !!only?.dotDotDotToken && !!anyList && declaration.type?.kind === k.AnyKeyword;
    });
    return blind ? '(...args: any[]) => any' : undefined;
  }

  /**
   * TACTIQL1007 for schema data handed to a callee whose type says nothing of the function that runs (see `blindCallee`):
   * what it reads cannot be added to the query, whatever else the program reads of the data. Whether it was reported.
   */
  protected reportBlind(callee: Ast.Node, expression: Ast.Node, carried: readonly string[]): boolean {
    const type = this.blindCallee(callee);
    if (!type) return false;
    const name = this.shortText(callee);
    this.report('error', codes.slotNotTraceable, expression,
      `Cannot see what reads the ${carried.join(' | ')} data passed as "${this.text(expression)}": "${name}" is typed ${type}, which says nothing of ` +
      'the function that runs or what it reads, so the fields it reads cannot be added to the query (what the program reads elsewhere of the data ' +
      `is all that is fetched). Give "${name}" the type of the function it holds, with the fields it reads: ` +
      `\`(${(carried[0] ?? 'data').replace(/^./, (c) => c.toLowerCase())}: ${this.pickHint(carried[0])}) => string\`, with each field it reads in place of <field>.`,
      { recipe: 'type-the-callee' });
    return true;
  }

  /** Follow parentheses and non-null assertions, stopping at casts (`todo as any` is TACTIQL1160's). */
  private copySource(node: Ast.Node): Ast.Node {
    const k = this.kind;
    while (node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression) node = (node as Ast.ParenthesizedExpression).expression;
    return node;
  }

  /**
   * The schema data an expression hands on without being it: a copy (`{ ...todo }`, `[...todos]`, what a rest pattern of
   * it holds, `const { id, ...rest } = todo`) or an object or list literal holding it (`{ item: todo }`, `[todo]`). For
   * a callee the compiler cannot see into, as the data itself is (see `reportBlind`, `checkIndirectCalls`).
   */
  private copiedData(expression: Ast.Node, depth = 0): string[] {
    const k = this.kind;
    const node = this.copySource(expression);
    const carried = depth ? this.carriedAt(node) : [];
    if (carried.length || depth > 4) return [...carried];
    const each = (nodes: readonly Ast.Node[]) => {
      // The next level asks for every child's type, even at the depth limit.
      if (nodes.length > 1) this.prefetchTypes(nodes.map((child) => this.copySource(child)));
      return [...new Set(nodes.flatMap((child) => this.copiedData(child, depth + 1)))];
    };
    switch (node.kind) {
      case k.ObjectLiteralExpression:
        return each((node as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
          property.kind === k.SpreadAssignment ? [(property as Ast.SpreadAssignment).expression]
            : property.kind === k.PropertyAssignment ? [(property as Ast.PropertyAssignment).initializer]
              : property.kind === k.ShorthandPropertyAssignment ? [(property as Ast.ShorthandPropertyAssignment).name as Ast.Node] : []));
      case k.ArrayLiteralExpression:
        return each((node as Ast.ArrayLiteralExpression).elements.map((element) =>
          element.kind === k.SpreadElement ? (element as Ast.SpreadElement).expression : element));
      case k.Identifier: {
        // `rest` of `const { id, ...rest } = todo`: the rest of the object.
        const declaration = this.declarationOf(node);
        if (declaration?.kind !== k.BindingElement || !(declaration as Ast.BindingElement).dotDotDotToken) return [];
        const pattern = declaration.parent;
        if (pattern?.kind !== k.ObjectBindingPattern) return [];
        const owner = pattern.parent;
        const source = owner?.kind === k.VariableDeclaration ? (owner as Ast.VariableDeclaration).initializer : owner?.kind === k.Parameter ? (owner as Ast.ParameterDeclaration).name : undefined;
        if (!source) return [];
        return source.kind === k.ObjectBindingPattern ? [...this.facts.carried(this.typeAt(source))] : this.copiedData(source, depth + 1);
      }
    }
    return [];
  }

  /**
   * For `checkWholeReads`: a library's result typed as some fields of a schema type (`pick(todo, ['done'])`, typed
   * `Pick<Todo, 'done'>`; `omit(todo, ['text'])`, `Omit<Todo, 'text'>`), read whole. Its type lists what it holds: when each
   * is a field with no arguments and no selection of its own, those are read (selected here) and nothing is said
   * (`[]`); otherwise its schema types, read whole (TACTIQL1351), as `PartialObject<T>` is, which `pick` and `omit` of data
   * that may be null both return. Undefined for any other value.
   */
  /**
   * For TACTIQL1351's help: a call that gives a part of a schema type (`pick(todo, ['done'])`) whose first argument may be
   * null, where an overload of the same function takes that argument only when it is not (lodash's
   * `pick<T, U extends keyof T>(object: T, ...)`): checked first, the call gives the fields it names. The argument's
   * text when it narrows (a name, or a property of one), else undefined.
   */
  private pickedOfNullable(value: Ast.Node): string | undefined {
    const k = this.kind;
    if (value.kind !== k.CallExpression) return undefined;
    const call = value as Ast.CallExpression;
    const first = call.arguments[0] && this.skipOuter(call.arguments[0]);
    if (!first || !this.partOfSchemaType(this.withoutNullish(this.typeAt(call))).length) return undefined;
    let root: Ast.Node = first;
    while (root.kind === k.PropertyAccessExpression) root = (root as Ast.PropertyAccessExpression).expression;
    if (root.kind !== k.Identifier && root.kind !== k.ThisKeyword) return undefined;
    const { TypeFlags } = this.host.backend.sync;
    const argument = this.typeAt(first);
    const members = argument.flags & TypeFlags.Union ? (argument as Sync.UnionOrIntersectionType).getTypes() : [argument];
    if (!members.some((member) => member.flags & (TypeFlags.Null | TypeFlags.Undefined))) return undefined;
    const strict = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(call.expression))).some((signature) =>
      signature.typeParameters?.length && signature.parameters.length > 0 && !!(this.facts.parameterType(signature, 0).flags & TypeFlags.TypeParameter));
    return strict ? this.text(first) : undefined;
  }

  private wholePart(value: Ast.Node): string[] | undefined {
    if (value.kind !== this.kind.CallExpression) return undefined;
    const type = this.withoutNullish(this.typeAt(value));
    let typenames = this.partOfSchemaType(type);
    // A copy the library computes (`merge(todo, extra)`, remeda's `pick(todo, ['text'])`): the data's fields it has, beside
    // what the other arguments add (`extra`'s).
    const copy = typenames.length ? undefined : this.libraryCopy(value as Ast.CallExpression);
    if (Array.isArray(copy)) typenames = [...copy];
    if (!typenames.length) return undefined;
    const names = this.checker.getPropertiesOfType(type).map((property) => property.name).filter((name) => name !== '__typename' &&
      (!copy || typenames.every((typename) => !!this.schema.field(typename, name))));
    const leaves = names.every((name) => typenames.every((typename) => {
      const field = this.schema.field(typename, name);
      return !!field && !field.args.length && !isCompositeType(getNamedType(field.type));
    }));
    if (!leaves) return [...typenames];
    const targets = this.resolve(value).targets;
    for (const name of names) this.selectPath(targets, typenames, [name], value, this.calleeText(value as Ast.CallExpression));
    return [];
  }

  /**
   * Schema data handed whole to a library function that reads every field the object has (QA13 #10): `JSON.stringify`,
   * `Response.json`, `Object.keys`, `values`, `entries`, `getOwnPropertyNames`, `Reflect.ownKeys`, a `for...in`,
   * `Object.assign` into an object that is not a literal made there. Not `structuredClone` or `Object.assign({}, todo)`:
   * copies the compiler follows to where they are read (`copyOf`). A selection cannot answer "every field" (fields with arguments, objects that refer back): it gets what other
   * code reads, and TACTIQL1351 says to name the fields. Whatever else the module reads of the data. (`console.log` prints
   * what the query fetched: TACTIQL1096's, a warning when nothing is read.) The globals as the module sees them (`isGlobalObject`).
   */
  protected checkWholeReads(calls: readonly CallLike[]): void {
    const k = this.kind;
    // What is read whole: the data itself or anything holding it (`JSON.stringify({ todo })`). What is listed: the object's
    // own keys, so the data itself or a copy of it (`{ ...todo }`, a rest pattern's), not a literal that holds it, whose keys
    // are its own and whose values are followed (`Object.values({ item: todo })[0].text`).
    const data = (node: Ast.Node | undefined, lists: boolean): string[] => {
      if (!node) return [];
      const value = this.skipOuter(node.kind === k.SpreadElement ? (node as Ast.SpreadElement).expression : node);
      // A list's own keys are its indices (`Object.values(todos)`, `for (const i in todos)`), and a dictionary's are its own
      // (`Object.keys(groupBy(todos, 'done'))`, typed with an index signature): its values, whose reads are followed.
      if (lists) {
        const type = this.withoutNullish(this.typeAt(value));
        const members = type.flags & this.host.backend.sync.TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
        if (members.every((member) => this.facts.isList(member) ||
          (this.checker.getIndexInfosOfType(member).length > 0 && !this.checker.getPropertiesOfType(member).length))) return [];
      }
      const carried = this.carriedAt(value);
      // Typed with the fields it has (`todo: { id: string; text: string }`): those were selected where it was so typed.
      if (carried.length) return this.facts.carried(this.typeAt(value)).length ? [...carried] : [];
      const part = this.wholePart(value);
      if (part) return part;
      if (!lists) return this.copiedData(value);
      if (value.kind === k.ObjectLiteralExpression) {
        return [...new Set((value as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
          property.kind === k.SpreadAssignment ? data((property as Ast.SpreadAssignment).expression, true) : []))];
      }
      return value.kind === k.Identifier ? this.copiedData(value) : [];
    };
    const report = (expression: Ast.Node, typenames: readonly string[], reader: string, lists: boolean, before = '') => {
      const name = this.shortText(expression);
      // Which fields are meant the compiler cannot see: the fix writes `unseenFields` in their place, not fields of the type.
      const named = this.unseenFields();
      // The fields named on the data itself: in a literal that holds or copies it (`{ todo: one }`, `{ ...todo }`), there.
      const fieldsOf = (value: Ast.Node) => {
        const text = this.shortText(value);
        const operand = this.isPlainOperand(value) ? text : `(${text})`;
        if (lists) return named.map((field) => `${operand}.${field}`).join(', ');
        // A list of them: each item made a plain object of the fields.
        const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
        return this.facts.isList(this.withoutNullish(this.typeAt(value)))
          ? `${operand}.map((${item}) => ({ ${named.map((field) => `${field}: ${item}.${field}`).join(', ')} }))`
          : `{ ${named.map((field) => `${field}: ${operand}.${field}`).join(', ')} }`;
      };
      let fix = fieldsOf(expression);
      const literal = this.skipOuter(expression);
      if (literal.kind === k.ObjectLiteralExpression) {
        for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.SpreadAssignment && this.carriedAt((property as Ast.SpreadAssignment).expression).length) {
            fix = fieldsOf((property as Ast.SpreadAssignment).expression);
            break;
          }
          const value = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name as Ast.Node : undefined;
          if (value && !lists && this.carriedAt(value).length) {
            fix = `{ ${this.shortText((property as Ast.PropertyAssignment).name)}: ${fieldsOf(value)} }`;
            break;
          }
        }
      }
      const holds = literal.kind === k.ObjectLiteralExpression || literal.kind === k.ArrayLiteralExpression;
      // The data itself handed to a call (`JSON.stringify(row.author, ['name'])`, `_.omitBy(todo, f)` read by
      // `get(..., 'author.name')`): the call as written, the data replaced by a plain object of the paths the code names
      // around it (see `namedPaths`), else of two fields, null where the data may be null. Reading the fields by name
      // instead would change what the call gives (a key's value for the key).
      let outer: Ast.Node = expression;
      while (outer.parent && this.isWrapper(outer.parent)) outer = outer.parent;
      const reading = outer.parent?.kind === k.CallExpression && (outer.parent as Ast.CallExpression).arguments.some((argument) => same(argument, outer))
        ? outer.parent as Ast.CallExpression : undefined;
      const readingText = reading ? this.sourceFile.text.slice(reading.getStart(this.sourceFile), reading.end) : '';
      let remade: string | undefined;
      if (reading && !holds && !before && readingText.length <= 160 && !readingText.includes('\n')) {
        // (`JSON.stringify(todo, ['id', 'author', 'email'])` keeps the keys its list names at every depth: those paths.)
        const replacer = this.replacerPaths(reading, expression, typenames);
        const paths = replacer ?? this.namedPaths(reading, expression, typenames);
        const text = this.shortText(expression);
        const operand = this.isPlainOperand(literal) ? text : `(${text})`;
        const type = this.typeAt(expression);
        const nullable = !lists && this.isPlainOperand(literal) && (type.flags & this.host.backend.sync.TypeFlags.Union) !== 0 &&
          (type as Sync.UnionOrIntersectionType).getTypes().some((member) => !!(member.flags & (this.host.backend.sync.TypeFlags.Null | this.host.backend.sync.TypeFlags.Undefined)));
        // A list of them (`JSON.stringify(todos)`): each item made a plain object of the fields.
        const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
        const listed = !lists && this.facts.isList(this.withoutNullish(type));
        const of = listed ? item : operand;
        const fields = `{ ${(paths.length ? this.plainFields(typenames, of, paths) : named.map((field) => `${field}: ${of}.${field}`)).join(', ')} }`;
        const object = listed ? `${operand}${nullable ? '?' : ''}.map((${item}) => (${fields}))` : fields;
        const at = expression.getStart(this.sourceFile) - reading.getStart(this.sourceFile);
        remade = `${readingText.slice(0, at)}${nullable && !listed ? `${operand} && ${object}` : object}${readingText.slice(at + expression.end - expression.getStart(this.sourceFile))}`;
      }
      const checked = lists ? undefined : this.pickedOfNullable(literal);
      if (checked) {
        this.report('error', codes.wholeRead, expression,
          `"${name}" is ${typenames.join(' | ')} data handed whole to ${reader}, which reads every field the object has: "${checked}" may be ` +
            `null, and ${this.calleeText(literal as Ast.CallExpression)}() of data that may be null is typed with every field of it. Check it ` +
            `first, and what it gives has only the fields it names: ${checked} && ${reader.replace(/\(\)$/, '')}(${before}${this.shortText(literal)}).`,
          { recipe: 'check-before-picking' });
        return;
      }
      this.report('error', codes.wholeRead, expression,
        `"${name}" ${holds ? 'holds' : 'is'} ${typenames.join(' | ')} data handed whole to ${reader}, which ${lists ? 'lists' : 'reads'} every field the object has. The query ` +
          'selects the fields code reads by name, and "every field" is no selection (fields with arguments, objects that refer back), so it would get ' +
          `only what other code happens to read. Name the fields: ${remade ?? (lists ? `read them by name (${fix})` : `${reader.replace(/\(\)$/, '')}(${before}${fix})`)}.` +
          this.unseenNote(remade ?? fix, 'the code reads'),
        { recipe: lists ? 'read-fields-by-name' : 'name-the-fields' });
    };
    // The arguments' types and their symbols in two round trips to the checker, not one per argument (`libraryCopy` asks
    // whether each call is handed a schema object).
    const handedValues = calls.flatMap((node) => node.kind === k.CallExpression
      ? (node as Ast.CallExpression).arguments.filter((argument) => argument.kind !== k.SpreadElement && !this.isFunctionLiteral(this.skipOuter(argument)))
      : []);
    this.prefetchTypes(handedValues);
    this.facts.prefetchInputs(handedValues.flatMap((argument) => this.unionMembers([this.typeAt(argument)])));
    for (const node of calls) {
      if (node.kind !== k.CallExpression) continue;
      const call = node as Ast.CallExpression;
      if (this.libraryCopy(call) === 'unrelated') this.unrelatedCopy(call);
      const callee = this.skipOuter(call.expression);
      let reader: string | undefined;
      let lists = false;
      let handed: readonly Ast.Node[] = call.arguments.slice(0, 1);
      // (`structuredClone()` is not one: a copy, followed where it is read.)
      if (callee.kind === k.PropertyAccessExpression) {
        const owner = (callee as Ast.PropertyAccessExpression).expression;
        const member = (callee as Ast.PropertyAccessExpression).name.text;
        if (this.isGlobalObject(owner, 'JSON') && member === 'stringify') reader = 'JSON.stringify()';
        else if (this.isGlobalObject(owner, 'Response') && member === 'json') reader = 'Response.json()';
        else if (this.isGlobalObject(owner, 'Reflect') && member === 'ownKeys') [reader, lists] = ['Reflect.ownKeys()', true];
        else if (this.isGlobalObject(owner, 'Object') && ['keys', 'values', 'entries', 'getOwnPropertyNames', 'getOwnPropertyDescriptors'].includes(member)) {
          [reader, lists] = [`Object.${member}()`, true];
        } else if (this.isGlobalObject(owner, 'Object') && member === 'assign') {
          // Into an object made there (`Object.assign({}, todo)`): a copy, followed where it is read.
          const target = call.arguments[0] && this.skipOuter(call.arguments[0]);
          const declaration = target?.kind === k.Identifier ? this.declarationOf(target) : undefined;
          const fresh = target?.kind === k.ObjectLiteralExpression || (declaration?.kind === k.VariableDeclaration &&
            !!(declaration as Ast.VariableDeclaration).initializer && this.skipOuter((declaration as Ast.VariableDeclaration).initializer!).kind === k.ObjectLiteralExpression);
          if (!fresh) [reader, handed] = ['Object.assign()', call.arguments.slice(1)];
        }
      }
      // A library function whose declaration derives its result from every key of what it is handed (`keys<T>(x: T):
      // Array<keyof T>`, `values`, `toPairs`, `mapValues<T, K extends keyof T, V>(object: T, ...): Record<K, V>`).
      if (!reader && this.isExternalCall(call)) {
        const at = call.arguments.findIndex((_, index) => this.enumeratesArgument(call, index));
        if (at >= 0) [reader, lists, handed] = [`${this.calleeText(call)}()`, true, [call.arguments[at]!]];
      }
      if (!reader) continue;
      // (Said already of the call or a value around it: `JSON.parse(JSON.stringify(todo)) as Todo` is TACTIQL1001.)
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start <= call.getStart(this.sourceFile) && diagnostic.end >= call.end)) continue;
      for (const argument of handed) {
        // (Said already to be typed any where the call infers it, TACTIQL1160: what it lists then is no schema data to it.)
        const start = argument.getStart(this.sourceFile);
        if (this.diagnostics.some((diagnostic) => diagnostic.code === codes.typedAny && diagnostic.start <= start && diagnostic.end >= argument.end)) continue;
        const typenames = data(argument, lists || reader === 'Object.assign()');
        const before = reader === 'Object.assign()' ? `${this.shortText(call.arguments[0]!)}, ` : '';
        if (typenames.length) report(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument, typenames, reader, lists, before);
      }
    }
    // `for (const key in todo)`: every key the object has.
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.ForInStatement) {
        const object = (node as Ast.ForInStatement).expression;
        const typenames = data(object, true);
        if (typenames.length) report(object, typenames, 'for...in', true);
      }
      node.forEachChild(visit);
    };
    this.sourceFile.forEachChild(visit);
  }

  /**
   * For `checkWholeReads`: whether a library call's declaration derives its result from every key of the argument at
   * `index`, by its shape (`keys`, `values`, `toPairs`, `entries`, `mapValues`): the argument fills a type parameter `T`
   * that no other parameter names, and only functions are handed beside it (a key, a path or a list of keys binds which
   * are read: `pick(todo, ['text'])`, `get(todo, 'a.b')`); a function handed beside it is called with each key or value
   * (`forOwn`, `findKey`), or the declared result is built from `T` (`Array<keyof T>`,
   * `ValueOfUnion<T>[]`, a type mapped over `keyof T`) but is not `T` or a list of it; and the result the call gets holds
   * none of the argument's own types (`clone(todo)`, `merge(todo, extra)`, `groupBy`'s record of rows are copies,
   * followed where they are read; a function returned is called later).
   */
  protected enumeratesArgument(call: Ast.CallExpression, index: number): boolean {
    const argument = call.arguments[index];
    if (!argument || argument.kind === this.kind.SpreadElement) return false;
    // (A function another call returns, `prop('text')(todo)`: what it reads is in the call that made it.)
    if (this.skipOuter(call.expression).kind === this.kind.CallExpression) return false;
    const signature = this.signatureOf(call);
    if (this.checker.isUnknownSignature(signature)) return false;
    const declaration = signature.declaration;
    if (!declaration || !isExternalPath(declaration.path)) return false;
    const resolved = declaration.resolve();
    if (!resolved) return false;
    const declared = this.facts.declaredSignature(resolved);
    const parameters = declared.typeParameters ?? [];
    if (!parameters.length || index >= declared.parameters.length) return false;
    const filled = parameters.filter((parameter) => this.typeMentions(this.facts.parameterType(declared, index), parameter, 0));
    if (!filled.length) return false;
    // `keyof T`, `T[keyof T]`: one key of the argument, or the value at one.
    const keyed = (type: Sync.Type) => this.unionMembers([type]).some((member) => filled.some((parameter) =>
      (member.isIndexType() && this.typeMentions(member.getTarget(), parameter, 0)) ||
      (member.isIndexedAccessType() && this.typeMentions(member.getObjectType(), parameter, 0) && member.getIndexType().isIndexType())));
    let iterated = false;
    for (let other = 0; other < declared.parameters.length; other++) {
      if (other === index) continue;
      const type = this.withoutNullish(this.facts.parameterType(declared, other));
      const callable = this.facts.callSignaturesOf(type);
      if (callable.length) {
        // A function called with each key or value (`forOwn(todo, iteratee)`, `findKey(todo, predicate)`).
        iterated ||= !!call.arguments[other] && callable.some((each) =>
          each.parameters.some((_, at) => keyed(this.withoutNullish(this.facts.parameterType(each, at)))));
        continue;
      }
      // A value handed beside it may name what is read, typed by `T` or not (`get(todo, 'author.name')`).
      if (call.arguments[other]) return false;
      // (Through a type parameter's constraint too: `prop<K extends keyof U, U>(key: K, obj: U)`.)
      if (filled.some((parameter) => this.typeMentions(type, parameter, 0))) return false;
    }
    // (A function made of it, `fn.bind(todo)`: what it reads is in the function's body.)
    if (this.facts.callSignaturesOf(this.withoutNullish(this.checker.getReturnTypeOfSignature(signature))).length) return false;
    if (iterated) return true;
    const result = this.checker.getReturnTypeOfSignature(declared);
    if (this.facts.callSignaturesOf(this.withoutNullish(result)).length) return false;
    if (!filled.some((parameter) => this.typeMentions(result, parameter, 0))) return false;
    // Built from `T` itself, not its keys (`T`, `T[]`, `T | undefined`): the data, followed where it is read.
    if (this.unionMembers([this.withoutNullish(result)]).some((member) => filled.includes(member.id) ||
      this.listItemTypes(member).some((item) => filled.includes(item.id)))) return false;
    // The rows themselves, or a copy of them (`groupBy`'s record, `merge(todo, extra)`): followed where they are read. Data
    // the argument holds in its fields is not a copy of it (`values(todo)` lists its author with its text).
    const own = this.facts.carried(this.withoutNullish(this.checker.getTypeAtLocation(argument)));
    const got = this.withoutNullish(this.checker.getReturnTypeOfSignature(signature));
    return ![...this.heldTypenames(got), ...this.facts.carried(got)].some((name) => own.includes(name));
  }

  /**
   * A library's copy of schema data whose type the library computes from the data's (`merge(todo, { done: true })`,
   * ramda's `mergeRight`, remeda's `set(todo, 'done', true)`, typed `Merge<T, S>`, `O.Assign<L, [R]>`, a mapped type):
   * the declared result is built from a type parameter that an argument of one schema type fills, and the result the
   * call gets is an object whose properties are fields of that type, at least one, or properties of what the call is
   * handed beside it. Its fields are the argument's, read where they are read (`libraryResult`), and listing or
   * serializing it reads every one (`wholePart`). `'unrelated'` where the result is built from the data but the
   * checker reduces it to `any` or to an index signature, so nothing ties what is read of it to the data's fields
   * (TACTIQL1352 at the call, see `checkWholeReads`). Undefined for any other call. The data itself or a list of it
   * (`clone`, `sortBy`), `Pick<T, K>` and `Omit<T, K>` are `heldTypenames`'.
   */
  protected libraryCopy(call: Ast.CallExpression): readonly string[] | 'unrelated' | undefined {
    if (this.copies.has(keyOf(call))) return this.copies.get(keyOf(call));
    const found = this.libraryCopyUncached(call);
    this.copies.set(keyOf(call), found);
    return found;
  }

  /**
   * The paths `JSON.stringify(data, ['id', 'author', 'email'])` keeps of data of `typenames`: each key its list names, at
   * every depth (`id`, `author.id`, `author.email`), so a fix that writes them out gives the same text. Not into a list of
   * objects, nor a field that takes arguments. Undefined where `reading` is no such call with `data` first.
   */
  private replacerPaths(reading: Ast.CallExpression, data: Ast.Node, typenames: readonly string[]): string[] | undefined {
    const k = this.kind;
    const [first, second] = reading.arguments;
    if (!first || !second || this.shortText(reading.expression) !== 'JSON.stringify' ||
      data.getStart(this.sourceFile) < first.getStart(this.sourceFile) || data.end > first.end) return undefined;
    const list = this.skipOuter(second);
    if (list.kind !== k.ArrayLiteralExpression) return undefined;
    const keys = (list as Ast.ArrayLiteralExpression).elements.map((element) => this.literalKey(element));
    if (keys.some((key) => key === undefined)) return undefined;
    const out: string[] = [];
    const walk = (types: readonly string[], prefix: string, depth: number): void => {
      for (const key of keys as string[]) {
        const field = types.map((typename) => this.schema.field(typename, key)).find((each) => !!each);
        if (!field || field.args.length) continue;
        const named = getNamedType(field.type);
        if (!isCompositeType(named)) out.push(`${prefix}${key}`);
        else if (depth < 4 && !isListType(getNullableType(field.type))) walk([named.name], `${prefix}${key}.`, depth + 1);
      }
    };
    walk(typenames, '', 0);
    return out;
  }

  /**
   * TACTIQL1352 for a library call whose result is built from schema data's type but typed so nothing ties it to the
   * data's fields (see `libraryCopy`): what is read of the result is not followed. Not where an error is already said
   * of the call.
   */
  private unrelatedCopy(call: Ast.CallExpression): void {
    const argument = call.arguments.find((each) => each.kind !== this.kind.SpreadElement && this.facts.direct(this.withoutNullish(this.typeAt(each))).length);
    if (!argument) return;
    // (Nor where one is said of the call: `get(todo, key)` with a key known only when it runs, TACTIQL1013.)
    const start = call.getStart(this.sourceFile);
    if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start < call.end && diagnostic.end > start)) return;
    const typenames = this.facts.direct(this.withoutNullish(this.typeAt(argument)));
    const text = this.shortText(argument);
    const operand = this.isPlainOperand(this.skipOuter(argument)) ? text : `(${text})`;
    // (The paths read of the copy where the code names them, `get(omitBy(todo, f), 'author.name')`: see `namedPaths`.)
    const named = this.namedPaths(call, argument, typenames);
    const fields = named.length ? named : this.unseenFields();
    const fix = `{ ${this.plainFields(typenames, operand, fields).join(', ')} }`;
    const callee = this.calleeText(call);
    this.report('error', codes.libraryAny, argument,
      `"${text}" is ${typenames.join(' | ')} data handed to "${callee}", whose result is built from it but typed ` +
        `${this.checker.typeToString(this.withoutNullish(this.checker.getReturnTypeOfSignature(this.signatureOf(call))))}, which ties no field ` +
        'of it to the data: the compiler cannot see which fields are read of the result, and a field read would be missing at run time. ' +
        `Hand it the fields that are read of the copy as a plain object: ${fix}.${this.unseenNote(fix, 'the code reads')}`,
      { recipe: 'copy-the-fields' });
  }

  private libraryCopyUncached(call: Ast.CallExpression): readonly string[] | 'unrelated' | undefined {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    // (Asked of the arguments first: most calls are handed no schema object.)
    // (A function written in place is no schema object.)
    const data = call.arguments.map((argument) => argument.kind === k.SpreadElement || this.isFunctionLiteral(this.skipOuter(argument)) ? []
      : this.facts.direct(this.withoutNullish(this.typeAt(argument))));
    if (!data.some((typenames) => typenames.length) || !this.isExternalCall(call)) return undefined;
    const signature = this.signatureOf(call);
    if (this.checker.isUnknownSignature(signature)) return undefined;
    const declaration = signature.declaration;
    if (!declaration || !isExternalPath(declaration.path)) return undefined;
    const resolved = declaration.resolve();
    if (!resolved) return undefined;
    const declared = this.facts.declaredSignature(resolved);
    const parameters = declared.typeParameters ?? [];
    if (!parameters.length) return undefined;
    const result = this.checker.getReturnTypeOfSignature(declared);
    if (this.facts.callSignaturesOf(this.withoutNullish(result)).length) return undefined;
    const got = this.withoutNullish(this.checker.getReturnTypeOfSignature(signature));
    if (this.facts.isList(got) || this.facts.callSignaturesOf(got).length || this.facts.direct(got).length) return undefined;
    for (let index = 0; index < call.arguments.length && index < declared.parameters.length; index++) {
      const typenames = data[index]!;
      if (!typenames.length) continue;
      const filled = parameters.filter((parameter) => this.typeMentions(this.facts.parameterType(declared, index), parameter, 0));
      if (!filled.some((parameter) => this.typeMentions(result, parameter, 0))) continue;
      if (got.flags & TypeFlags.Any) return 'unrelated';
      if (!(got.flags & (TypeFlags.Object | TypeFlags.Intersection))) continue;
      const properties = this.checker.getPropertiesOfType(got);
      if (!properties.length) return this.checker.getIndexInfosOfType(got).length ? 'unrelated' : undefined;
      if (properties.length > 64) continue;
      // (And what the call that made a curried one was handed: `merge({ seen: true })(todo)`.)
      const maker = this.skipOuter(call.expression);
      const beside = maker.kind === k.CallExpression ? (maker as Ast.CallExpression).arguments : [];
      const others = [...call.arguments.filter((other, at) => at !== index), ...beside]
        .filter((other) => other.kind !== k.SpreadElement).map((other) => this.typeAt(other));
      const field = (name: string) => typenames.every((typename) => !!this.schema.field(typename, name));
      const names = properties.map((property) => property.name).filter((name) => name !== '__typename');
      if (!names.some(field)) continue;
      if (names.every((name) => field(name) || others.some((other) => !!this.checker.getPropertyOfType(this.withoutNullish(other), name)))) return typenames;
    }
    return undefined;
  }

  /**
   * Schema data handed through `f.call(self, todo)`, `f.apply(self, [todo])` or `Reflect.apply(f, self, [todo])` to an
   * `f` the compiler cannot see into (QA13 #9): typed `Function` or `(...args: any[]) => any` is TACTIQL1007 (`reportBlind`),
   * typed any TACTIQL1160, as the direct call is. (A function of the project is followed, or TACTIQL1055: see `spreadCallees`.)
   */
  protected checkIndirectCalls(calls: readonly CallLike[]): void {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    // (One already said of the data inside the literal, or of the literal: `{ item: todo }` is reported at `todo`.)
    const reported = (expression: Ast.Node) => this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' &&
      diagnostic.start < expression.end && diagnostic.end > expression.getStart(this.sourceFile));
    for (const node of calls) {
      if (node.kind !== k.CallExpression) continue;
      const call = node as Ast.CallExpression;
      const member = this.calleeMember(call.expression);
      const indirect = member?.name === 'call' || member?.name === 'apply';
      // A copy or a literal holding the data, handed to a callee typed `Function` (`consumer({ ...todo })`): a literal
      // argument is taken apart into what it holds before `sinkInput` sees it.
      const literals: Ast.Node[] = [];
      for (const argument of call.arguments) {
        const value = this.skipOuter(argument.kind === k.SpreadElement ? (argument as Ast.SpreadElement).expression : argument);
        if (value.kind === k.ObjectLiteralExpression || value.kind === k.ArrayLiteralExpression) literals.push(value);
      }
      if (!indirect && !literals.length) continue;
      if (call.arguments.length && this.blindCallee(this.skipOuter(call.expression))) {
        for (const value of literals) {
          const found = this.copiedData(value);
          if (found.length && !reported(value)) this.reportBlind(this.skipOuter(call.expression), value, found);
        }
        continue;
      }
      if (!indirect) continue;
      const invoked = this.invokedBy(call);
      if (!invoked) continue;
      const reflect = member.receiver.kind === k.Identifier && (member.receiver as Ast.Identifier).text === 'Reflect';
      const handed = invoked.args ?? (reflect ? call.arguments.slice(2, 3) : call.arguments.slice(1, 2));
      const data = handed.flatMap((expression) => {
        const value = expression.kind === k.SpreadElement ? (expression as Ast.SpreadElement).expression : expression;
        const carried = this.carriedAt(value);
        const found = carried.length ? [...carried] : this.copiedData(value);
        return found.length ? [{ expression: value, found }] : [];
      });
      if (!data.length) continue;
      const fn = this.skipOuter(invoked.fn);
      if (this.blindCallee(fn)) {
        for (const { expression, found } of data) this.reportBlind(fn, expression, found);
        continue;
      }
      if (!(this.typeAt(fn).flags & TypeFlags.Any)) continue;
      const name = this.shortText(fn);
      const how = reflect ? 'Reflect.apply()' : `.${member.name}()`;
      this.report('error', codes.typedAny, call,
        `"${name}" is typed any here (${this.whyAny(fn)}) and is handed schema data through ${how}, "${this.shortText(data[0]!.expression)}": ` +
          'typed any, what it reads cannot be followed back to the query, so those fields are not fetched. ' +
          `Give "${name}" a type that says what it reads (fix the import, declare the module's types, or annotate it), or read the fields before the call and hand those.`,
        { recipe: 'type-callee' });
    }
  }

  /** Something passed where the callee has no fragment slot: the place it lands decides what to select. */
  protected sinkInput(input: Input, context: SinkContext): void {
    // `setSelected(todo)` of a state the compiler follows: what is read through the state is selected where it is read.
    if (context.node.kind === this.kind.CallExpression && (this.followedSetter((context.node as Ast.CallExpression).expression) ||
        this.followedDispatch((context.node as Ast.CallExpression).expression))) return;
    if (!input.spread && this.memberHandedOut(input, context)) return;
    // Landing in a rest parameter of the project's: what the function reads of its items is one
    // TACTIQL1001 there, saying how to pass the list (see `restParameterWhy`).
    // (Also where the checker names no function, a function a value of the project is, `const memoPick = memo(pick)`.)
    const called = context.fn ?? (context.node.kind === this.kind.CallExpression && input.name === undefined && this.carriedAt(input.expression).length
      ? this.onlyFunctionCalled(context.node as Ast.CallExpression) : undefined);
    const rest = called?.parameters.findIndex((parameter) => !!parameter.dotDotDotToken) ?? -1;
    if (rest >= 0 && input.index >= rest && !isExternalPath(called!.getSourceFile().fileName) && (context.fn || this.genericRest(called!.parameters[rest]!))) {
      // Typed by a type parameter (`...items: T[]`, `...args: A`), the body says nothing of the data: its items followed
      // as a list where the type is a list of the function's own (see `followGeneric`), else said here.
      if (context.node.kind === this.kind.CallExpression && called!.body && input.name === undefined && !input.nested && this.carriedAt(input.expression).length &&
          this.genericRest(called!.parameters[rest]!)) {
        if (this.followGeneric(input, context.node as Ast.CallExpression, called!)) {
          this.indexedInputs.add(keyOf(input.expression));
          return;
        }
        const parameter = called!.parameters[rest]!;
        // Handed on whole, `fn(...args)` of a function the factory around it is given (`memo(pick)`, `debounce(log)`): what
        // each function bound there reads, a generic one followed with this call's arguments, a typed one as for any call.
        // (A generic one not followed to the end, or reached past other parameters, is said below.)
        const bound = this.forwardedTo(parameter, called!);
        if (bound) {
          let followed = true;
          for (const fn of bound) {
            if (!fn.body || !this.genericFlow(fn, input.index - rest, true)) continue;
            if (rest !== 0 || !this.followGeneric(input, context.node as Ast.CallExpression, fn)) followed = false;
          }
          if (followed) return;
        }
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${this.text((context.node as Ast.CallExpression).expression)}" takes "${this.text(input.expression)}" in its rest parameter "${this.shortText(parameter.name)}", ` +
            `typed by a type parameter, and the compiler does not follow what it does with the arguments there, so what is read of the data there is not ` +
            `fetched. Read the fields before the call, or pass the data to a parameter of its own.`,
          { recipe: 'type-with-fields' });
      }
      return;
    }
    // A property the callee's type only has through an index signature (`Record<string, X>`)
    // has no declared type of its own; the checker's contextual type is the signature's.
    const expected = this.expectedAt(context, input.index, input.name, input.expression) ??
      (input.name !== undefined ? this.checker.getContextualType(input.expression as Ast.Expression) : undefined);
    const carried = this.carriedAt(input.expression);
    // A callee typed `Function` or `(...args: any[]) => any`: whatever else is read of the data, not what it reads. A copy
    // of the data (`{ ...todo }`, a rest pattern's) or an object holding it is the data handed to it (QA13 #9).
    const handed = carried.length ? carried : !context.fn && this.isCallLike(context.node) ? this.copiedData(input.expression) : [];
    if (handed.length && !context.fn && this.isCallLike(context.node) && this.reportBlind(context.node.expression, input.expression, handed)) return;
    if (!expected) {
      if (carried.length && this.isCallLike(context.node) && !this.checker.isUnknownSignature(this.signatureOf(context.node))) {
        // A reason that says what to do (a higher-order component, a type guard) is the whole message.
        if (this.unseen(context).endsWith('.')) {
          this.report('error', codes.slotNotTraceable, input.expression,
            `Cannot see what reads the ${carried.join(' | ')} data passed as "${this.text(input.expression)}": ${this.unseen(context)}`,
            { recipe: this.unseenRecipe(this.unseen(context)) });
        } else {
          // No parameter takes it (a type error first): whatever reads it reads all of it, as an argument too many does.
          this.serializedIn(input.expression, 0);
        }
      }
      return;
    }
    // At a type the call names itself (`formatAll<{ details: { summary: string } }>(formats, todo)`): what it names.
    const instantiated = carried.length && !input.nested?.length && !input.spread ? this.instantiatedAt(context.node, input.index, input.name) : undefined;
    if (instantiated) this.sink(input.expression, instantiated, undefined);
    if (carried.length && context.fn?.body && context.node.kind === this.kind.CallExpression && input.name === undefined &&
        (expected.flags & this.host.backend.sync.TypeFlags.TypeParameter || !this.isLoose(expected) && this.isErased(expected)) &&
        this.facts.direct(this.typeAt(input.expression)).length &&
        this.selectIndexedParameter(input, context.node as Ast.CallExpression, context.fn)) {
      this.indexedInputs.add(keyOf(input.expression));
      return;
    }
    // Handed to a function of the project at a position of its type parameters (`pluck(todos, 'done')` of `pluck<T, K extends
    // keyof T>(items: readonly T[], key: K)`): what its body reads of each item, by the keys this call gives (see `followGeneric`).
    // A callee that may be one of several generic functions of the project (`const fn = flag ? pick : other; fn(todos,
    // 'text')`, where the checker names one of them): each followed, and the data needs nothing else here only when every
    // one is accounted for.
    const several = carried.length && context.node.kind === this.kind.CallExpression && input.name === undefined && !input.nested &&
      (!context.fn || (!!context.fn.typeParameters?.length && !this.namesItsFunction(context.node as Ast.CallExpression, context.fn)))
      ? this.genericCallees(context.node as Ast.CallExpression, input.index) : undefined;
    // (Also data whose schema objects the caller gets as fragments of its members, `todo` of `{ todo }: { todo: Pick<Todo,
    // 'author'> }`, or a class component's props so typed, which the compiler does not trace: what the body hands on out of
    // sight is said there, see `followGeneric`.)
    if (!several && (carried.length || (context.fn?.typeParameters?.length && (this.memberSlotsOf(input.expression).length || this.untracedProjection(input.expression)))) &&
        context.fn?.body &&
        context.node.kind === this.kind.CallExpression && input.name === undefined && !input.nested &&
        this.followGeneric(input, context.node as Ast.CallExpression, context.fn)) {
      this.indexedInputs.add(keyOf(input.expression));
      return;
    }
    if (several) {
      const fns = several;
      {
        let all = true;
        for (const fn of fns) all = this.followGeneric(input, context.node as Ast.CallExpression, fn) && all;
        if (all) {
          this.indexedInputs.add(keyOf(input.expression));
          return;
        }
      }
    }
    // A record of the data given to a function of the project typed by its own type parameter (`namesBy({ first: todo })` of
    // `byId: Record<string, T>`): each value written in the record, walked from where the body reads values (`byId[id]`,
    // `Object.values(byId)`); a record made elsewhere is not followed, and that is said.
    // A record of the data given to a function of the project typed by its own type parameter (`namesBy({ first: todo })` of
    // `byId: Record<string, T>`): each value written in the record (an input of its own, by its name), walked from where the
    // body reads values (`byId[id]`, `Object.values(byId)`); a record made elsewhere is not followed, and that is said.
    if (carried.length && context.fn?.body && context.node.kind === this.kind.CallExpression && !input.nested?.length && !input.spread) {
      const flow = this.valuesFlow(context.fn, input.index);
      if (flow) {
        if (input.name !== undefined) this.followGeneric(input, context.node as Ast.CallExpression, context.fn, context.node, flow);
        else {
          this.report('error', codes.slotNotTraceable, input.expression,
            `"${this.text((context.node as Ast.CallExpression).expression)}" takes "${this.text(input.expression)}" as a record typed by its type parameter, ` +
              'and the compiler follows the data into it only where the record is written out in the call, so what it reads there is not fetched. ' +
              'Write the record out in the call, or read the fields before the call.',
            { recipe: 'type-with-fields' });
        }
        this.indexedInputs.add(keyOf(input.expression));
        return;
      }
    }
    // A prop of a component of the project typed by its own type parameter (`<List<T> items={todos} />` of `{ items: readonly
    // T[] }`), or a member of an object a function of the project takes so (`show({ row: todo })` of `{ row: T }`): what its
    // body reads of it, walked as data given at `x: T` is (see `followGeneric`).
    if (carried.length && context.fn?.body && (!this.isCallLike(context.node) || context.node.kind === this.kind.CallExpression) &&
        input.name !== undefined && !input.nested?.length && !input.spread) {
      const flow = this.heldFlow(context.fn, input.name, this.isCallLike(context.node) ? input.index : 0);
      if (flow && this.followGeneric(input, context.node, context.fn, context.node, flow)) {
        this.indexedInputs.add(keyOf(input.expression));
        return;
      }
    }
    // Handed to a library at a position of a type parameter (`sortBy<T>(collection: List<T>, ...)`): what it reads of the
    // data is what the call's other positions of that parameter name (see `libraryKeys`).
    // Handed to a form a package makes of it (react-hook-form's `useForm`, `reset`): see `formInput`.
    if (!context.fn && this.formInput(input, context)) return;
    if (!context.fn) this.filledKeys(input, context);
    // Data typed with some of a schema type's fields that the compiler cannot trace (`this.props.todo` of a class component
    // typed `Pick<Todo, 'author'>`), handed to a library: what it reads of a whole schema object the data holds cannot be
    // selected, as for the schema type itself (see `sinkValue`).
    const untraced = !context.fn && !carried.length ? this.untracedProjectionIn(input.expression, 0) : undefined;
    if (untraced) {
      this.untraceable(untraced, undefined);
      return;
    }
    if (!context.fn && this.libraryKeys(input, context)) return;
    // Handed to a library where its type lets it read anything (`data: any[]`, `value: unknown`): see `libraryReadsAnything`.
    if (!context.fn && this.libraryReadsAnything(input, context, expected)) return;
    if (expected.flags & this.host.backend.sync.TypeFlags.Any && !input.nested?.length && this.anyParameter(context, input.index, input.expression, { prop: input.name })) return;
    // Handed to a function or component of the project at a place typed loosely (`unknown`, `object`, `{}`): followed into
    // its body, which decides (see `followLoose`).
    if ((carried.length || this.looseData(input.expression).length) && this.followLoose(input, context)) return;
    // (Data that only its loose type hid until here, `todos as unknown`: said above where it goes, or nowhere, as before.)
    if (!carried.length && !this.mayHoldSchema(input.expression)) return;
    // Handed to a function or component of the project at a type built of its own type parameter that no walk above takes
    // (`showPair([todo, 1])` of `pair: readonly [T, number]`, a Map or Set of T), where T's constraint names no field: what
    // the body reads of the data there goes by where the data came from, which the compiler does not follow, so it is said,
    // not decided by the declared type (see `fieldlessParameterIn`).
    // (Not where any stands below the place, TACTIQL1160 below.)
    if (carried.length && context.fn?.body && !input.spread &&
        !(this.holdsInMembers(this.withoutNullish(this.typeAt(input.expression))) && this.anyStands(expected, this.withoutNullish(this.typeAt(input.expression))))) {
      const path = [...(input.name !== undefined ? [input.name] : []), ...(input.nested ?? [])];
      const at = path.length ? this.expectedAtPath(context, input.index, path, input.expression) : expected;
      const parameter = at && this.fieldlessParameterIn(context.fn, at, input.index, input.name);
      if (parameter) {
        const callee = this.isCallLike(context.node) ? this.text(context.node.expression) : `<${this.shortText(context.node.tagName)}>`;
        this.report('error', codes.slotNotTraceable, input.expression,
          `"${callee}" takes "${this.text(input.expression)}" at a type built of its type parameter "${parameter}", which names no field, and the ` +
            'compiler follows the data into its body only where it takes it as that type itself, a list, record or promise of it, or a member of ' +
            'an object typed so, so what it reads there is not fetched. Pass the data as one of those, or read the fields before the call.',
          { recipe: 'type-with-fields' });
        this.indexedInputs.add(keyOf(input.expression));
        return;
      }
    }
    // Data a member, a tuple's element or a list's item holds where the parameter types it any or unknown (`key(pair)`
    // with `pair: readonly [any, number]` is TACTIQL1160; `(pair[0] as { text: string })` with unknown selects text), as
    // handed by name (`selectHanded`).
    const given = this.withoutNullish(this.typeAt(input.expression));
    if (context.fn?.body && input.name === undefined && this.isCallLike(context.node) && !this.isLoose(expected) && !this.facts.direct(given).length) {
      if (this.holdsInMembers(given) && this.anyStands(expected, given) && this.anyParameter(context, input.index, input.expression)) return;
      if (this.looseAt(given, expected, 0)) {
        const targets = this.rowTargets(this.resolve(input.expression));
        this.selectHanded(context.node, targets, given, expected, context.fn, this.host.entryFor(context.fn), input.index, [], input.expression, 0);
        return;
      }
    }
    // A parameter typed so that it says nothing (`value: object`) of a function of the project that only compares it
    // (`value === last`, `Object.is(value, last)`): nothing is read of it.
    if (carried.length && input.name === undefined && context.fn?.body && this.isLoose(expected) && this.isCallLike(context.node) &&
        this.unreplaced(context.node.expression, context.fn) && this.comparedOnly(context.fn, input.index)) return;
    // A parameter typed unknown that the function casts to what it reads (`(todo as { text: string }).text`): that is selected.
    const casts = carried.length && input.name === undefined && context.fn && this.isLoose(expected) ? this.castTypesOfParameter(context.fn, input.index) : [];
    for (const cast of casts) this.sink(input.expression, cast, undefined);
    if (casts.length) return;
    // A prop of a component of this module that spreads its props whole into a package's element (`<DataGrid {...props} />`):
    // there what it hands on is said (`spreadPassThrough`), so one cause is said once. Not into a component the code is given
    // (`<Inner {...props} />` of a higher-order component), where nothing says it.
    if (input.name !== undefined && context.fn && !this.isCallLike(context.node) && this.spreadsParameter(context.fn, input.index)) return;
    this.sink(input.expression, expected, this.unseen(context, { index: input.index, name: input.name }));
  }

  /**
   * Whether a call runs the body the checker names and no other: a function declaration or a `const` function, called by
   * its own name. A method or a member may be given another body at run time (`Fmt.prototype.format = ...`, `fmt.format = ...`).
   */
  private unreplaced(callee: Ast.Node, fn: FnNode): boolean {
    const k = this.kind;
    if (this.skipOuter(callee).kind !== k.Identifier) return false;
    if (fn.kind === k.FunctionDeclaration) return true;
    const declared = this.skipOuterUp(fn.parent);
    return declared.kind === k.VariableDeclaration && this.isConstName((declared as Ast.VariableDeclaration).name);
  }

  /** Whether a function only compares a parameter (`value === last`, `Object.is(value, last)`), named and never changed. */
  private comparedOnly(fn: FnNode, index: number): boolean {
    const k = this.kind;
    const parameter = fn.parameters[index];
    if (!parameter || parameter.name.kind !== k.Identifier || parameter.dotDotDotToken) return false;
    return this.usesOfName(parameter.name as Ast.Identifier).every((use) => {
      let node: Ast.Node = use;
      while (node.parent?.kind === k.ParenthesizedExpression) node = node.parent;
      const parent = node.parent;
      if (parent?.kind === k.BinaryExpression) {
        const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
        return [k.EqualsEqualsEqualsToken, k.ExclamationEqualsEqualsToken, k.EqualsEqualsToken, k.ExclamationEqualsToken].includes(operator);
      }
      return parent?.kind === k.CallExpression && this.text((parent as Ast.CallExpression).expression) === 'Object.is' &&
        (parent as Ast.CallExpression).arguments.some((argument) => same(argument, node));
    });
  }

  /**
   * A parameter whose schema data its function gets as fragments of its members (`row: Pick<Todo, 'text' | 'author'>`,
   * `props: { todo: Todo }`, a prop so typed taken out of the props, see `memberSlotsOf`), handed whole to a package's code
   * (`get(row, 'author.name')`, `pick`, a table's rows): what that code reads below a member is in no member's fragment,
   * and was missing at run time with nothing said. Said here, TACTIQL1007; read by member (`row.author.name`) it is
   * followed (see `memberHandOut`).
   */
  private memberHandedOut(input: Input, context: SinkContext): boolean {
    const { node } = context;
    const found = context.fn ? undefined : this.memberHandOut(input, node);
    if (!found) return false;
    this.reportMemberHandedOut(found.at, found.members, this.isCallLike(node) ? `${this.shortText(node.expression)}()` : `<${this.shortText(node.tagName)}>`);
    return true;
  }

  /**
   * Whether a function of this module spreads a parameter whole (`{...props}`), by its name, as the attributes of a
   * package's element (`tagComponent`), where `spreadPassThrough` says what it cannot see of it.
   */
  private spreadsParameter(fn: FnNode, index: number): boolean {
    const k = this.kind;
    const name = fn.parameters[index]?.name;
    if (!fn.body || name?.kind !== k.Identifier || fn.getSourceFile().fileName !== this.file) return false;
    const text = (name as Ast.Identifier).text;
    let found = false;
    const visit = (node: Ast.Node): void => {
      if (found) return;
      if (node.kind === k.JsxSpreadAttribute &&
        this.skipOuter((node as Ast.JsxSpreadAttribute).expression).kind === k.Identifier &&
        (this.skipOuter((node as Ast.JsxSpreadAttribute).expression) as Ast.Identifier).text === text &&
        this.packageCode(node.parent.parent as CallLike)) {
        found = true;
        return;
      }
      node.forEachChild(visit);
    };
    visit(fn.body);
    return found;
  }

  /**
   * Schema data handed to code outside the project at a position whose declared type is built from a type parameter
   * `T` of the signature the call resolves to (`sortBy<T>(collection: List<T>, ...iteratees)`, `useReactTable<TData>({
   * data: TData[], columns })`): the library's own types say it does not know the fields, so it reaches them only through
   * what the same call hands it in terms of `T`. A function there is called with the data (followed as any callback);
   * a string at a key position of `T` names a field (a dotted one a path), selected on the data: `T` or a type parameter
   * tied to it through a type alias (`TPath` of `GetFieldType<TObject, TPath>`), `keyof T`, an alias applied to `T`
   * (`ListIteratee<T>`, `DeepKeys<TData>`), a list of those; an object literal whose type maps over `T` names its keys.
   * A string there whose value is not known until the program runs is TACTIQL1013. True when the input is at such a
   * position (then nothing else selects on it here); false when it is not, for `sink`.
   */
  /**
   * Data at a position of a call out of sight typed by its own type parameters, each constrained to an object type that
   * names fields (`<T extends { done: boolean }>(rows: readonly T[])`, `<T extends { text: string; author?: { todos?: T[] } }>`):
   * selected as the position typed by the constraints themselves is (see `selectExpected`, which reads a type parameter
   * as its constraint, inside the constraint too). A type parameter constrained to nothing that names a field (`object`,
   * `{}`, `unknown`, an index signature alone, a union) leaves the position as it was.
   */
  private constraintFields(at: readonly Sync.Type[], own: readonly number[], targets: readonly Target[], site: Ast.Node, context: SinkContext): void {
    const { TypeFlags, ObjectFlags } = this.host.backend.sync;
    const found = new Map<number, Sync.Type>();
    const visit = (type: Sync.Type, depth: number): void => {
      if (depth > 6) return;
      if (type.isTypeParameter()) {
        if (own.includes(type.id)) found.set(type.id, type);
        return;
      }
      if (type.flags & TypeFlags.UnionOrIntersection) {
        for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) visit(member, depth + 1);
      } else if (type.flags & TypeFlags.Object && (type as Sync.ObjectType).objectFlags & ObjectFlags.Reference) {
        for (const argument of this.facts.typeArguments(type)) visit(argument, depth + 1);
      }
    };
    for (const type of at) visit(type, 0);
    if (!found.size) return;
    // (Named in an intersection or a union too: `Base & { text: string }`, `{ done: boolean } | { text: string }`. A union
    // one of whose members names nothing, or is a list, `Record<string, X> | readonly X[]`, is not: see AP-b's rule. A member
    // no row can be, `undefined`, a string, a function with no fields, is passed over: `{ done: boolean } | undefined`.)
    const noRow = (type: Sync.Type) => !!(type.flags & (TypeFlags.Undefined | TypeFlags.Null | TypeFlags.Void | TypeFlags.StringLike |
      TypeFlags.NumberLike | TypeFlags.BooleanLike | TypeFlags.BigIntLike | TypeFlags.ESSymbolLike)) || (!!(type.flags & TypeFlags.Object) &&
      !this.checker.getPropertiesOfType(type).length && this.checker.getSignaturesOfType(type, this.host.backend.sync.SignatureKind.Call).length > 0);
    const names = (type: Sync.Type, depth: number): boolean => {
      if (type.flags & TypeFlags.Object) {
        return !(depth && (this.facts.isArray(type) || this.checker.isTupleType(type))) && this.checker.getPropertiesOfType(type).length > 0;
      }
      if (depth >= 4) return false;
      if (type.flags & TypeFlags.Union) {
        const members = (type as Sync.UnionOrIntersectionType).getTypes().filter((member) => !noRow(member));
        return members.length > 0 && members.every((member) => names(member, depth + 1));
      }
      return !!(type.flags & TypeFlags.Intersection) && (type as Sync.UnionOrIntersectionType).getTypes().some((member) => names(member, depth + 1));
    };
    for (const parameter of found.values()) {
      const constraint = this.checker.getBaseConstraintOfType(parameter);
      if (!constraint || constraint.id === parameter.id || !names(constraint, 0)) return;
    }
    const unseen = this.unseen(context);
    for (const type of at) this.selectExpected(targets, type, site, unseen, 0);
  }

  /**
   * Rows put into a package's object the compiler follows (`fuse.add(todo)`, `fuse.setCollection(todos)` on
   * `const fuse = new Fuse(rows, { keys: ['text'] })`): the package reads of them what it reads of the rows it was made of,
   * by the keys the call that made it names. That call's keys (`libraryKeys`), selected on what is put in.
   */
  private filledKeys(input: Input, context: SinkContext): void {
    const k = this.kind;
    if (input.name !== undefined || input.nested?.length || input.held || context.node.kind !== k.CallExpression) return;
    const callee = this.skipOuter((context.node as Ast.CallExpression).expression);
    if (callee.kind !== k.PropertyAccessExpression) return;
    const arg = (context.node as Ast.CallExpression).arguments[input.index];
    if (!arg) return;
    // (Recorded where what holds the object is resolved.)
    let root: Ast.Node = this.skipOuter((callee as Ast.PropertyAccessExpression).expression);
    while (root.kind === k.PropertyAccessExpression) root = this.skipOuter((root as Ast.PropertyAccessExpression).expression);
    if (root.kind === k.Identifier) this.resolve(root);
    const madeBy = this.packageFills.get(keyOf(arg));
    if (!madeBy) return;
    const made = this.makingCall(madeBy);
    if (made.kind !== k.CallExpression && made.kind !== k.NewExpression) return;
    const given = arg.kind === k.SpreadElement ? (arg as Ast.SpreadElement).expression : arg;
    const value = this.resolve(given);
    if (value === CYCLE || !value.targets.length) return;
    // The rows it was made of: the argument typed by what it holds (`docs` of `new Fuse(docs, options)`).
    const held = this.facts.typeArguments(this.withoutNullish(this.typeAt(made)));
    const args = (made as Ast.CallExpression).arguments ?? [];
    const index = args.findIndex((each) => {
      const expected = this.checker.getContextualType(each as Ast.Expression);
      return !!expected && this.takesIn(expected, held, true, 0) === 'direct';
    });
    // (Made of none, `new MiniSearch<Todo>({ fields: ['text'] })`: its options, typed by what it holds, are walked whole.)
    if (index < 0 && !args.length) return;
    this.libraryKeys({ index: Math.max(index, 0), name: undefined, expression: index < 0 ? made : args[index]!, spread: false,
      held: { targets: value.targets, type: this.typeAt(given), text: this.shortText(given) } }, { node: made as CallLike, fn: undefined, entry: undefined });
  }

  /**
   * Whether an object a library gives back holds the data it was handed and gives it back (lodash's `_(todo)`, whose
   * `value()` returns the todo): a method that takes no arguments and returns data of the same schema types, or a list of it.
   */
  private givesDataBack(type: Sync.Type, typenames: readonly string[]): boolean {
    const dataOf = (returned: Sync.Type): readonly string[] => {
      let item = this.withoutNullish(returned);
      if (this.facts.isList(item)) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
      return this.facts.direct(item);
    };
    return this.checker.getPropertiesOfType(type).some((property) =>
      this.facts.callSignaturesOf(this.withoutNullish(this.checker.getTypeOfSymbol(property))).some((signature) => {
        if (signature.parameters.length) return false;
        const data = dataOf(this.checker.getReturnTypeOfSignature(signature));
        return data.length > 0 && data.length === typenames.length && data.every((typename) => typenames.includes(typename));
      }));
  }

  /**
   * A method called on a library's wrapper kept in a const (`const wrapped = _.chain(todos)`) or in a member of an object a
   * const holds (`const state = { items: _.chain(todos) }`) that names fields by a literal: a string, a list of them or an
   * object written in the call, at a parameter typed by a type parameter or as a property name (lodash's `map('text')`).
   */
  private keptWrapperKeys(wrapper: Ast.Node): Ast.CallExpression | undefined {
    const k = this.kind;
    let held: Ast.Node = wrapper;
    while (held.parent && this.isWrapper(held.parent)) held = held.parent;
    const holder = held.parent;
    // The expressions that reach the wrapper: the const's name, or `state.items` of the const that holds the object.
    const reaching: Ast.Node[] = [];
    if (holder?.kind === k.VariableDeclaration && same((holder as Ast.VariableDeclaration).initializer, held) && (holder as Ast.VariableDeclaration).name.kind === k.Identifier &&
      this.isConstName((holder as Ast.VariableDeclaration).name)) {
      reaching.push(...this.usesOf((holder as Ast.VariableDeclaration).name as Ast.Identifier));
    } else if (holder?.kind === k.PropertyAssignment && same((holder as Ast.PropertyAssignment).initializer, held)) {
      const member = this.nameOfProperty((holder as Ast.PropertyAssignment).name);
      let object: Ast.Node = holder.parent!;
      while (object.parent && this.isWrapper(object.parent)) object = object.parent;
      const declaration = object.parent;
      if (member !== undefined && declaration?.kind === k.VariableDeclaration && same((declaration as Ast.VariableDeclaration).initializer, object) &&
        (declaration as Ast.VariableDeclaration).name.kind === k.Identifier && this.isConstName((declaration as Ast.VariableDeclaration).name)) {
        for (const use of this.usesOf((declaration as Ast.VariableDeclaration).name as Ast.Identifier)) {
          const access = use.parent;
          if (access?.kind === k.PropertyAccessExpression && same((access as Ast.PropertyAccessExpression).expression, use) && (access as Ast.PropertyAccessExpression).name.text === member) reaching.push(access);
        }
      }
    }
    const { TypeFlags } = this.host.backend.sync;
    const keyPlace = (type: Sync.Type): boolean => this.unionMembers([type]).some((member) => {
      const item = this.facts.isList(member) ? this.listItemTypes(member)[0] ?? member : member;
      return this.unionMembers([item]).some((each) => each.isTypeParameter()) ||
        (this.unionMembers([item]).some((each) => !!(each.flags & TypeFlags.String)) && this.unionMembers([item]).some((each) => !!(each.flags & TypeFlags.Number)) &&
          this.unionMembers([item]).some((each) => !!(each.flags & TypeFlags.ESSymbol)));
    });
    for (const at of reaching) {
      let access = at.parent;
      while (access && (access.kind === k.ParenthesizedExpression || access.kind === k.NonNullExpression)) access = access.parent;
      const method = access?.parent;
      if (access?.kind !== k.PropertyAccessExpression || method?.kind !== k.CallExpression || !same((method as Ast.CallExpression).expression, access)) continue;
      // Each overload of the method: a plain string where another takes a key there (`map(iteratee: string)` beside
      // `map<K extends keyof T>(key: K)`) names one too; a method with none (`search(query: string)`) names no field.
      const overloads = this.facts.callSignaturesOf(this.withoutNullish(this.typeAt((method as Ast.CallExpression).expression)));
      const named = (method as Ast.CallExpression).arguments.some((argument, index) => {
        const value = this.skipOuter(argument);
        const literal = this.literalKey(value) !== undefined || value.kind === k.ObjectLiteralExpression || (value.kind === k.ArrayLiteralExpression &&
          (value as Ast.ArrayLiteralExpression).elements.length > 0 && (value as Ast.ArrayLiteralExpression).elements.every((element) => this.literalKey(element) !== undefined));
        return literal && overloads.some((overload) => {
          const declaration = overload.declaration?.resolve();
          const declared = declaration ? this.facts.declaredSignature(declaration) : overload;
          return index < declared.parameters.length && keyPlace(this.facts.parameterType(declared, index));
        });
      });
      if (named) return method as Ast.CallExpression;
    }
    return undefined;
  }

  protected libraryKeysOf(input: Input, context: SinkContext): boolean {
    return this.libraryKeys(input, context);
  }

  /** (`inside`: the data is spread into the object the call is given, `t('title', { ...todo, count })`, whose other members name nothing.) */
  private libraryKeys(input: Input, context: SinkContext, inside = false): boolean {
    const k = this.kind;
    const node = context.node;
    if (input.nested?.length || input.spread) return false;
    // What this call has said (a renderer of another module, TACTIQL1055): then the fallback below does not say it again.
    const saidBefore = this.diagnostics.length;
    const signature = this.signatureOf(node);
    if (this.checker.isUnknownSignature(signature) || !signature.declaration) return false;
    const declaration = signature.declaration.resolve();
    if (!declaration) return false;
    let declared = this.facts.declaredSignature(declaration);
    let parameters = declared.typeParameters ?? [];
    // lodash/fp's curried forms (`fp.sortBy<Todo>('text')(todos)`): the data goes to the function an out-of-sight call
    // returned, typed by an alias or interface over that call's type parameter (`LodashSortBy1x1<T>`). The call that made
    // it names the keys: in the call, or a const of this module it is held in. One made where the data is not (another
    // module, a parameter, a composition of such calls) is refused by name (`curriedRefused`).
    // ramda's and remeda's (`prop('text')(todo)`, `pluck('text')(todos)`): the function is the declared result of the
    // function that made it (`prop<T, Key extends KeysOfUnion<T>>(key: Key): (data: T) => ...`), generic in that one's
    // type parameters or in its own (`<U extends { [P in K]?: unknown }>(obj: U) => U[K]`); followed so where the call
    // that made it names keys itself, and refused where its keys are in functions other calls made (`sortBy(prop('text'))`).
    let curried: Ast.CallExpression | undefined;
    let byAlias = false;
    if (node.kind === k.CallExpression) {
      const source = this.curriedSource((node as Ast.CallExpression).expression, 0);
      const owner = declaration.parent;
      const alias = !!owner && (owner.kind === k.TypeAliasDeclaration || owner.kind === k.InterfaceDeclaration);
      const made = !!owner && (owner.kind === k.FunctionDeclaration || owner.kind === k.MethodSignature || owner.kind === k.MethodDeclaration) &&
        same((owner as Ast.SignatureDeclaration).type, declaration);
      const ownerParameters = alias || made ? (owner as Ast.InterfaceDeclaration).typeParameters ?? [] : [];
      const composed = source?.call ? this.composedKeys(source.call).length > 0 : false;
      const named = !!source?.call && source.call.arguments.some((argument) => {
        const value = this.skipOuter(argument);
        return this.literalKey(value) !== undefined || (value.kind === k.ArrayLiteralExpression &&
          (value as Ast.ArrayLiteralExpression).elements.length > 0 && (value as Ast.ArrayLiteralExpression).elements.every((element) => this.literalKey(element) !== undefined));
      });
      if (!parameters.length || (made && (named || composed))) {
        // (A step a library made, with no key of its own written: what it reads is in what it was made with.)
        if (source?.call && !composed && !named && this.madeStep(source.call)) return this.curriedRefused(input, node as Ast.CallExpression, source);
        if (source?.call && ownerParameters.length && !composed && (alias || named)) {
          parameters = [...parameters, ...ownerParameters.map((parameter) => this.checker.getTypeAtLocation(parameter).id)];
          curried = source.call;
          byAlias = alias;
        } else if ((source?.call && (!made || composed)) || (source?.from && ownerParameters.length)) {
          return this.curriedRefused(input, node as Ast.CallExpression, source);
        }
      }
    }
    // A class component generic in its props (`class Grid<TData> extends Component<GridProps<TData>>`): the element
    // resolves to the base class's constructor, whose type parameters are the base's (`Component<P, S, SS>`); the
    // class's own construct signature takes the props' (`new <TData>(props: GridProps<TData>)`), and its props are
    // walked as a generic function component's are.
    if (!this.isCallLike(node)) {
      const tag = this.withoutNullish(this.typeAt((node as Ast.JsxOpeningLikeElement).tagName));
      const generic = this.checker.getSignaturesOfType(tag, this.host.backend.sync.SignatureKind.Construct).find((each) => (each.typeParameters ?? []).length > 0);
      if (generic) {
        declared = generic;
        parameters = generic.typeParameters ?? [];
      }
    }
    if (!parameters.length) return this.unroutedHolder(node, input);
    const call = this.isCallLike(node);
    const position = (index: number, name: string | undefined): Sync.Type[] => {
      const type = this.facts.parameterType(declared, index);
      return name === undefined ? [type] : this.genericMember([type], name);
    };
    const at = position(input.index, call ? input.name : input.name ?? undefined);
    let own = parameters.filter((parameter) => at.some((type) => this.typeMentions(type, parameter, 0)));
    // Data in a member of an object written in the call (`get({ row: todo }, 'row.details.summary')`): the library takes the
    // object whole at its type parameter and reaches the data by the member's name, which the paths it is given start with.
    let holder: string[] = [];
    if (!own.length && call && input.name !== undefined && node.kind === k.CallExpression && this.pathsThrough(node as Ast.CallExpression, input.name)) {
      const whole = position(input.index, undefined);
      own = parameters.filter((parameter) => whole.some((type) => this.typeMentions(type, parameter, 0)));
      if (own.length) holder = [input.name];
    }
    // A member of an object the parameter types by an index signature, `Dictionary<T>` of lodash's `map`, where no path
    // starts with its name: what the signature holds, `T`, which the library iterates (`map({ row: todo }, 'author.name')`).
    if (!own.length && call && input.name !== undefined) {
      const values = this.unionMembers(position(input.index, undefined)).flatMap((each) => each.flags & this.host.backend.sync.TypeFlags.Object
        ? this.checker.getIndexInfosOfType(each).map((info) => info.valueType) : []);
      own = parameters.filter((parameter) => values.some((type) => this.typeMentions(type, parameter, 0)));
    }
    if (!own.length) return this.unroutedHolder(node, input);
    let targets = input.held?.targets ?? this.resolve(input.expression).targets;
    let rowsInside: Ast.Node | undefined;
    const given = input.held?.type ?? this.typeAt(input.expression);
    let item = this.withoutNullish(given);
    for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
    // (An object of the data by keys, `keyBy(todos, 'id')`, given where the library iterates its values, `Dictionary<T>`.)
    const iteratesValues = !this.facts.direct(item).length && at.length > 0 && at.every((type) => this.unionMembers([type]).some((member) =>
      member.flags & this.host.backend.sync.TypeFlags.Object && this.checker.getIndexInfosOfType(member).some((info) => own.some((parameter) => this.typeMentions(info.valueType, parameter, 0)))));
    if (iteratesValues) {
      const values = item.flags & this.host.backend.sync.TypeFlags.Object ? this.checker.getIndexInfosOfType(item).map((info) => this.withoutNullish(info.valueType)) : [];
      if (values.length && this.facts.direct(values[0]!).length) item = values[0]!;
    }
    let typenames = this.facts.direct(item);
    // Where the data sits inside objects the code made around it (`[{ row: todo }]`, `todos.map((todo) => ({ row: todo }))`):
    // the members on the way, which a path the library is given starts with (see `toData` below).
    let inner: readonly (readonly string[])[] = [[]];
    // The rows inside objects the code made around them (react-select's groups, `options={[{ label: 'Todos', options: todos }]}`,
    // typed `readonly (Option | GroupBase<Option>)[]`): the library reaches them there, and reads them as it reads rows given whole.
    // (And rows a call made of them, `todos.map((todo) => ({ row: todo }))`: what its members hold is found the same way.)
    // (Or any value whose members the compiler knows, a member of a const that holds the rows, `state.data.list`.)
    if (!input.held && !targets.length && !typenames.length && (this.madeAround(this.writtenValue(input.expression), 0) ||
      this.skipOuter(this.writtenValue(input.expression)).kind === k.CallExpression || this.knownMembers(input.expression))) {
      const made = this.resolve(input.expression);
      const inside = made.members || made.lazy ? this.heldWithin(made, this.heldTypenames(given), input.expression, 0) : [];
      if (inside.length) {
        targets = inside;
        typenames = [...new Set(inside.flatMap((target) => this.schema.possibleTypes(target.set.type)))];
        // (And the ways its type gives, past what the value does not say member by member: a spread, what a function returns.)
        inner = this.uniqueRoutes([...this.heldRoutes(made, typenames, input.expression), ...this.typeRoutes(given, typenames)]);
        // Named by the list of rows written in them (`todos`), whose items a fix maps.
        const visit = (at: Ast.Node): Ast.Node | undefined => {
          const named = at.parent?.kind === k.PropertyAssignment && same((at.parent as Ast.PropertyAssignment).name, at);
          if (!named && !same(at, input.expression) && [k.Identifier, k.PropertyAccessExpression, k.ElementAccessExpression, k.CallExpression].includes(at.kind) && this.facts.isList(this.withoutNullish(this.typeAt(at))) &&
            this.carriedAt(at).some((typename) => typenames.includes(typename))) return at;
          return at.forEachChild(visit);
        };
        rowsInside = visit(input.expression);
      }
    }
    // A box a call made of the data (`Object.groupBy(todos, (todo) => todo.id)`, typed `Partial<Record<string, Todo[]>>`): the
    // data it holds under any key, reached by a path past that key (`'a.0.text'`).
    let boxed = false;
    if (!input.held && targets.length && !typenames.length) {
      const held = this.heldTypenames(given);
      const inBox = this.compatible(targets, held);
      const ways = inBox.length ? this.typeRoutes(given, held) : [];
      if (ways.length) {
        targets = [...inBox];
        typenames = held.filter((typename) => inBox.some((target) => this.schema.possibleTypes(target.set.type).includes(typename)));
        inner = this.uniqueRoutes(ways);
        boxed = true;
      }
    }
    // The rows as the messages name them: a spread's member by its way (`props.rows`).
    const rowsText = input.held?.text ?? this.shortText(rowsInside ?? input.expression);
    // Before `.map(...)` in a fix: in parentheses unless a member can follow it as written (`(todos as Todo[]).map`).
    const rowsOperand = input.held || this.isPlainOperand(rowsInside ?? input.expression) ? rowsText : `(${rowsText})`;
    // A path the call names, as a path of the data: past the members of what holds it (`row.details.summary` of `{ row: todo }`
    // is `details.summary`), its indexes left out (`0.details.summary` of `[todo]`, `comments.0.body`), since no field of
    // a schema is named by digits. Undefined for a path that does not reach the data (another member of the holder).
    // (Rows inside objects the code made for a package that reaches them itself, react-select's groups, chart.js's datasets:
    // a key beside them names a field of the rows, so a path from the data itself is one too.)
    // (Where the library iterates the values of what it is given, `map({ ui, data: { list } }, 'list.0.text')`: a path starts
    // past the first member on each way, at a value.)
    const routes = holder.length ? inner.map((route) => [...holder, ...route])
      : this.uniqueRoutes([[], ...inner.filter((route) => route.length > 0), ...(iteratesValues ? inner.filter((route) => route.length > 1).map((route) => route.slice(1)) : [])]);
    const routed = routes.some((route) => route.length > 0);
    const index = (segment: string) => /^\d+$/.test(segment);
    const fielded = (data: string) => typenames.some((typename) => !!this.schema.field(typename, data.split('.')[0]!));
    const toData = (text: string): string | undefined => {
      const segments = text.split('.');
      let first: string | undefined;
      for (const route of routes) {
        let reached = 0;
        let off = false;
        const rest: string[] = [];
        for (const segment of segments) {
          if (reached < route.length) {
            // (`*`: a key of an index signature, any name; see `typeRoutes`.)
            if (segment === route[reached] || route[reached] === '*') reached++;
            else if (!index(segment)) {
              off = true;
              break;
            }
          } else if (!index(segment)) rest.push(segment);
        }
        if (off || reached < route.length || !rest.length) continue;
        if (fielded(rest.join('.'))) return rest.join('.');
        first ??= rest.join('.');
      }
      return first;
    };
    // Whether a path ends where the data is, past a holder's members (`row` of `{ row: todo }`), no field after.
    const reachesData = (text: string): boolean => {
      const segments = text.split('.').filter((segment) => !index(segment));
      return routes.some((route) => route.length > 0 && segments.length === route.length &&
        route.every((step, at) => step === '*' || step === segments[at]));
    };
    const startsField = (text: string) => {
      const data = toData(text);
      return data !== undefined && fielded(data);
    };
    // (A path through a member of a holder, `row` of `{ row: todo }`, that ends before the data or leaves it.)
    const throughHolder = (text: string) => routes.some((route) => route.length > 0 && (route[0] === '*' || text.split('.').find((segment) => !index(segment)) === route[0]));
    // Columns the code makes (literals, a column helper's calls, `useMemo` of them) handed beside the data: they hold no
    // data, and what they name or read of it is the data's, found by the walk of the data's input in the same call.
    if (!input.held && !targets.length && this.madeColumns(input.expression, 0) && this.callHasData(node, input)) return true;
    if (!typenames.length) return this.unroutedHolder(node, input);
    // Schema data the compiler cannot trace (a parameter of a function nothing gives a query's data, `helper.accessor((row) =>
    // get(row, 'author.name'))`): walked all the same, and where the call names fields of it, said where it is lost
    // (below). Was: left to the place it is handed to, which a type parameter makes loose, so nothing was said (QA20a).
    let untracedRows = false;
    let untracedWhy: string | undefined;
    if (!targets.length) {
      const value = this.resolve(input.expression);
      if (input.held || value.feed || (!value.why && this.madeHere(input.expression))) return false;
      untracedRows = true;
      untracedWhy = value.why;
    }
    // A curried function's own parameter may also take an object (`List<T> | object` of lodash/fp): only a list is its `T`'s.
    if (curried && byAlias && !this.facts.isList(this.withoutNullish(given))) return false;
    // The fields the constraint of the data's type parameter names (`doneOnly<T extends { done: boolean }>(rows: T[])`):
    // what the same position typed by the constraint itself selects, `T` inside its own constraint read as it again.
    if (call && !input.name) this.constraintFields(at, own, targets, input.expression, context);
    // The type parameters a string names a field of the data through: `T`'s own, and those a type alias takes with one
    // of them (`GetFieldType<TObject, TPath>` in what `_.get` returns ties `TPath` to `TObject`).
    const tied = new Set<number>(own);
    const aliased: Sync.Type[][] = [];
    const collect = (type: Sync.Type | undefined, depth: number): void => {
      if (!type || depth > 4) return;
      const args = type.getAliasTypeArguments();
      if (args.length) aliased.push([...args]);
      for (const arg of args) collect(arg, depth + 1);
      if (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection) {
        for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) collect(member, depth + 1);
      }
      // `string extends TPath ? any : GetFieldType<TObject, TPath>` (what `_.get` returns): both branches.
      if (type.isConditionalType()) for (const branch of [type.getTrueType(), type.getFalseType()]) collect(branch, depth + 1);
    };
    collect(this.checker.getReturnTypeOfSignature(declared), 0);
    for (let index = 0; index < declared.parameters.length; index++) collect(this.facts.parameterType(declared, index), 0);
    // And those constrained to an item of one (`U extends C[keyof C]` of ramda's `pluck<K extends keyof U, U, C>(prop: K,
    // collection: C)`), or to one itself: a key of `U` is a key of the data's items.
    const declaredParameters = new Map<number, Sync.TypeParameter>();
    const gather = (type: Sync.Type | undefined, depth: number): void => {
      if (!type || depth > 6) return;
      if (type.isTypeParameter()) {
        if (declaredParameters.has(type.id)) return;
        if (parameters.includes(type.id)) declaredParameters.set(type.id, type);
        gather(type.getConstraint(), depth + 1);
      } else if (type.isIndexType()) gather(type.getTarget(), depth + 1);
      else if (type.isIndexedAccessType()) {
        gather(type.getObjectType(), depth + 1);
        gather(type.getIndexType(), depth + 1);
      } else if (type.flags & this.host.backend.sync.TypeFlags.UnionOrIntersection) {
        for (const member of (type as Sync.UnionOrIntersectionType).getTypes()) gather(member, depth + 1);
      }
    };
    for (let index = 0; index < declared.parameters.length; index++) gather(this.facts.parameterType(declared, index), 0);
    for (let round = 0; round < 3; round++) {
      for (const args of aliased) {
        if (!args.some((arg) => tied.has(arg.id))) continue;
        for (const arg of args) if (parameters.includes(arg.id)) tied.add(arg.id);
      }
      for (const [id, parameter] of declaredParameters) {
        const constraint = parameter.getConstraint();
        if (!constraint || tied.has(id)) continue;
        if (tied.has(constraint.id) || (constraint.isIndexedAccessType() && tied.has(constraint.getObjectType().id))) tied.add(id);
      }
    }
    // Each field path a key names, with the argument of the call that names it: the read is recorded there, so `why` and
    // `print --fields` give the key as the reason (the data itself may start where its own root read does).
    const names = new Map<string, Ast.Node>();
    let namingArgument: Ast.Node | undefined;
    const addName = (name: string) => { if (!names.has(name)) names.set(name, namingArgument ?? input.expression); };
    /** The string written in the code that names a path, where one does: a name that is no field is said there. */
    const writtenAt = new Map<string, Ast.Node>();
    /** Paths written as one string at a position known to take a key, not a value (see `walk`): a name in it that is no field and is near one is TACTIQL1019. */
    const certainKeys = new Set<string>();
    /** Strings at a name position known to take a key whose first name is no field: TACTIQL1019 where a field is near. */
    const unfielded = new Map<string, Ast.Node>();
    // The names written in a map of names to keys beside the rows (see `recordKeys`), and where the first one is.
    const recordNamed: string[] = [];
    let recordAt: Ast.Node | undefined;
    let insideRecords = false;
    /** Strings at key positions not known here: the value, and the members of it they are (`accessorKey` of `columns`). */
    const unknown: { value: Ast.Node; where: readonly string[] }[] = [];
    // Functions the library calls with the data, in a value the walk cannot open (see `typed`): what they read is not seen.
    const opaque: { value: Ast.Node; where: readonly string[] }[] = [];
    // What `typed` walked in this call: a library's types share their members' types (antd's ColumnType<T> holds ReactNode,
    // CSSProperties and itself in `children`), and walking each again on every path asked the checker millions of times.
    const typedSeen = new Set<string>();
    // A string at a member typed `string` (MUI's `field`, react-data-grid's `key`) that names a field of the data: selected
    // where it is written, at worst fetched and not read (`headerName: 'title'`). The members that named one, and values
    // there that are no literal (TACTIQL1013 where the same member names a field elsewhere, below).
    const plainNamed = new Set<string>();
    const plainOther: { name: string; value: Ast.Node; types: readonly Sync.Type[]; containers: readonly Sync.Type[] }[] = [];
    // A list of such strings (minisearch's `fields: string[]` of `Options<T>`): each string as one at that member, the member
    // naming fields where one of its strings names one. The member a list is walked for (`plainList`), and what is said at
    // the end: a string of such a member not known here or naming no field, and a list the walk does not see.
    let plainList: string | undefined;
    // (`single`: a member typed plain `string` in a value the walk cannot open, said after the functions it may hold.)
    // (`declared`: the member's declared type, named in the message only when one is said.)
    const listOther: { name: string; declared: Sync.Type | undefined; value: Ast.Node; why: 'unknown' | 'no-field'; whole: boolean; single?: boolean; seen?: boolean;
      containers?: readonly Sync.Type[] }[] = [];
    // The `id` of a state of the library's own type, no part of it in terms of the rows (TanStack Table's `state: { sorting }`,
    // `{ id: string; desc: boolean }[]`): it names one of the columns, whose own reads are followed where they are given.
    const columnIds: typeof listOther = [];
    // A function the walk followed (a column's `render` written in place): what it reads is selected where it is read.
    let followedFunction = false;
    // Whether the call has a place that names a field of the data (a key of `T`, a member typed as a field name): only then
    // is writing the field there a fix (see the end).
    let keyPlace = false;
    // What an element is given beside the data that may name its fields (props typed by `T`, its children), and whether each
    // is written empty (`columns={[]}`): see the end.
    const beside: { value: Ast.Node; empty: boolean }[] = [];
    // (By the size of `tied` too: a curried form adds the parameters of the call that made it, below.)
    const mentions = new Map<string, boolean>();
    const mentionsTied = (type: Sync.Type): boolean => {
      const key = `${type.id}:${tied.size}`;
      let found = mentions.get(key);
      if (found === undefined) {
        const mentioned = (each: Sync.Type) => [...tied].some((parameter) => this.typeMentions(each, parameter, 0));
        // (Also a function typed in place, `on?: (record: T) => void`, which `typeMentions` does not open.)
        found = mentioned(type) || this.unionMembers([type]).some((member) => !!(member.flags & this.host.backend.sync.TypeFlags.Object) && this.facts.callSignaturesOf(member).some((signature) =>
          signature.parameters.some((_, index) => mentioned(this.facts.parameterType(signature, index))) || mentioned(this.checker.getReturnTypeOfSignature(signature))));
        mentions.set(key, found);
      }
      return found;
    };
    const visited = new Set<string>();
    // A position that names a property of the data by the declaration's shape: typed as a property name
    // (`string | number | symbol`, lodash's `PropertyName`, a list of them, `...props: Many<PropertyPath>[]` of `pick` on data
    // that may be null), a type parameter constrained to one (`path: K` with `K extends PropertyName` of `has`), or a plain
    // `string` where another overload of the same function takes a key or an iteratee of the data there (`iteratee?: string`
    // of `map`). Not any string: `setItem<T>(key: string, value: T)` names no field. Handed to the call itself, or an
    // element of a list handed there.
    const { TypeFlags } = this.host.backend.sync;
    const propertyName = (types: readonly Sync.Type[], depth = 0): boolean => {
      if (depth > 4) return false;
      const members = this.unionMembers(types);
      if (members.some((member) => member.flags & TypeFlags.String) && members.some((member) => member.flags & TypeFlags.Number) &&
        members.some((member) => member.flags & TypeFlags.ESSymbol)) return true;
      return members.some((member) => member.isTypeParameter() && !!member.getConstraint() && propertyName([member.getConstraint()!], depth + 1));
    };
    let currentCall: CallLike = node;
    const siblingKeys = (index: number): boolean => {
      const callee = this.isCallLike(currentCall) ? this.withoutNullish(this.typeAt((currentCall as Ast.CallExpression).expression)) : undefined;
      return (callee ? this.facts.callSignaturesOf(callee) : []).some((sibling) => {
        const own = new Set<number>(sibling.typeParameters ?? []);
        return own.size > 0 && index < sibling.parameters.length && this.keyPosition(this.facts.parameterType(sibling, index), own, 0);
      });
    };
    // `iteratee?: ((value: T) => number) | string` of `sumBy`: a string beside a function the data is handed to.
    const besideIteratee = (types: readonly Sync.Type[]): boolean => {
      const members = this.unionMembers(types);
      return members.some((member) => member.flags & TypeFlags.String) && members.some((member) => this.facts.callSignaturesOf(member).some((signature) =>
        signature.parameters.some((_, at) => [...tied].some((parameter) => this.typeMentions(this.facts.parameterType(signature, at), parameter, 0)))));
    };
    const namePosition = (types: readonly Sync.Type[], index?: number): boolean => propertyName(types) || besideIteratee(types) ||
      (index !== undefined && this.unionMembers(types).some((member) => member.flags & TypeFlags.String) && siblingKeys(index));
    const namedElements = new Set<string>();
    let argumentIndex: number | undefined;
    /** The name in this module of another module's list the walk is in (`columnDefs={importedColumns}`). */
    let entered: Ast.Node | undefined;
    // A library's type made of the interfaces of its features (`Row_Core<TFeatures, TData> & Row_RowSorting<...>`, TanStack
    // Table 9): what each holds.
    const heldIn = (type: Sync.Type): readonly string[] => type.flags & this.host.backend.sync.TypeFlags.Intersection
      ? [...new Set((type as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => this.heldTypenames(member)))]
      : this.heldTypenames(type);
    /** Whether the library may call `fn`, given where it declares `declaredTypes`, with the items: by `fn`'s parameters, or the library's. */
    const takesItems = (fn: FnNode, declaredTypes: readonly Sync.Type[]): boolean =>
      fn.parameters.some((parameter) => heldIn(this.withoutNullish(this.typeAt(parameter.name))).some((typename) => typenames.includes(typename))) ||
      declaredTypes.some((declaredType) => this.facts.callSignaturesOf(this.withoutNullish(declaredType)).some((signature) =>
        signature.parameters.some((_, index) => [...tied].some((parameter) => this.typeMentions(this.facts.parameterType(signature, index), parameter, 0)))));
    /** As `takesItems`, or given where the library types it any. */
    const callsRows = (fn: FnNode, declaredTypes: readonly Sync.Type[]): boolean => fn.parameters.length > 0 && (takesItems(fn, declaredTypes) ||
      (declaredTypes.length > 0 && declaredTypes.every((each) => this.withoutNullish(each).flags & (TypeFlags.Any | TypeFlags.Unknown))));
    // What React renders where the library also takes a function (`footer?: ReactNode | ((options: Options<TValue>) =>
    // ReactNode)` of PrimeReact's DataTable): each other member of the union is one the functions return.
    const renderedSlot = (types: readonly Sync.Type[]): boolean => {
      const members = this.unionMembers(types).filter((member) => !(member.flags & (TypeFlags.Null | TypeFlags.Undefined | TypeFlags.Void)));
      const functions = members.filter((member) => this.facts.callSignaturesOf(member).length > 0);
      if (!functions.length || functions.length === members.length || !members.some((member) => member.flags & TypeFlags.StringLike)) return false;
      const returned = new Set(functions.flatMap((member) => this.facts.callSignaturesOf(member)
        .flatMap((signature) => this.unionMembers([this.checker.getReturnTypeOfSignature(signature)]).map((each) => each.id))));
      return members.every((member) => functions.includes(member) || returned.has(member.id));
    };
    /**
     * A map of names to keys written beside the rows, typed by the package as strings under any name (chart.js's dataset
     * `parsing: { xAxisKey: 'text', yAxisKey: 'done' }`, `{ [key: string]: string }`): the package reads each item by its
     * values. It is a place for keys only where each value written out names a field or is near one: a record of other
     * strings (class names, labels) is not, and its values select nothing and say nothing. Where it is, each value is a key
     * there, as any other: a field path selected, a near miss TACTIQL1019, one known only when the program runs TACTIQL1013.
     */
    const recordKeys = (initializer: Ast.Node, declaredType: readonly Sync.Type[], path: readonly string[], depth: number): boolean => {
      const record = this.skipOuter(initializer);
      if (record.kind !== k.ObjectLiteralExpression || !declaredType.length || !this.keyRecord(declaredType)) return false;
      const values = (record as Ast.ObjectLiteralExpression).properties.flatMap((property) =>
        property.kind === k.PropertyAssignment ? [this.skipOuter((property as Ast.PropertyAssignment).initializer)] : []);
      const texts = values.flatMap((value) => value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral ? [(value as Ast.StringLiteral).text] : []);
      const fieldOrNear = (text: string) => typenames.some((typename) => !!this.schema.field(typename, text.split('.')[0]!)) ||
        !!this.misspeltNear(typenames, [text.split('.')[0]!], 0, item);
      if (!texts.length || !texts.every(fieldOrNear)) return false;
      recordNamed.push(...texts.map((text) => text.split('.')[0]!));
      recordAt ??= record;
      keyPlace = true;
      for (const value of values) walk(value, [], true, false, path, depth + 1);
      return true;
    };
    const walk = (expression: Ast.Node, type: readonly Sync.Type[], keyed: boolean, mapped: boolean, path: readonly string[], depth: number): void => {
      const value = this.skipOuter(expression);
      // Deeper than the walk takes values apart (a helper's columns in a group's columns in a helper's): what its type says
      // it holds at each key position, as for any value not written out here, never nothing.
      if (depth > 8) {
        // (A function written there is followed as at any depth: what it reads walks no further.)
        if (this.isFunctionLiteral(value)) {
          if (!this.handlerType(type)) followedFunction = true;
          untied(value as FnNode, type);
        } else typed(this.typeAt(value), type, keyed, path, value, [], 0);
        return;
      }
      const named = !path.length && (depth === 0 ? namePosition(type, argumentIndex) : namedElements.has(keyOf(value)) && namePosition(type));
      if (same(value, this.skipOuter(input.expression))) {
        // Rows inside objects the code made around them (`data={{ datasets: [{ data: todos, parsing: {...} }] }}`): the
        // maps of names to keys in the object that holds them, beside them.
        const holder = rowsInside?.parent;
        if (holder && !insideRecords && (holder.kind === k.PropertyAssignment || holder.kind === k.ShorthandPropertyAssignment) &&
          holder.parent?.kind === k.ObjectLiteralExpression) {
          insideRecords = true;
          for (const property of (holder.parent as Ast.ObjectLiteralExpression).properties) {
            if (property === holder || property.kind !== k.PropertyAssignment) continue;
            const initializer = (property as Ast.PropertyAssignment).initializer;
            const contextual = this.checker.getContextualType(initializer as Ast.Expression);
            if (contextual) recordKeys(initializer, [contextual], [], depth);
          }
        }
        return;
      }
      // A map of names to keys given beside the rows as a prop or an argument of its own.
      if (depth === 0 && recordKeys(value, type, path, depth)) return;
      // A string or an element written there, in place or in a const, is what it shows: no key, no function it calls. (A
      // value that may hold a function is walked as any other.) But where the library also takes a function of the item
      // there, in what a call is given beside the data (match-sorter's `{ key: 'author.email' }`, typed `string |
      // ((item: T) => string)` as a label beside a function is), a string that is a path of the data is read as that path,
      // at worst fetched and not read, never dropped. (Not every string: `id: 'author'` of a column names the column.)
      if (depth > 0 && call && (value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral) && renderedSlot(type) && besideIteratee(type)) {
        const text = [...path, pathText((value as Ast.StringLiteral).text)].join('.');
        if (startsField(text)) addName(text);
        return;
      }
      // (And one known only when the program runs, where the library also takes a function of the item there: TACTIQL1013,
      // as at a name position; a union of string literals names each that is a path of the data.)
      if (depth > 0 && call && [k.TemplateExpression, k.Identifier, k.BinaryExpression, k.PropertyAccessExpression, k.ElementAccessExpression,
        k.CallExpression].includes(value.kind) && renderedSlot(type) && besideIteratee(type)) {
        const members = this.unionMembers([this.typeAt(value)]);
        if (members.length && members.every((member) => member.flags & TypeFlags.StringLike)) {
          if (members.every((member) => member.isStringLiteralType())) {
            for (const member of members) if (startsField([...path, (member as Sync.StringLiteralType).value].join('.'))) addName([...path, (member as Sync.StringLiteralType).value].join('.'));
          } else unknown.push({ value, where: [] });
          return;
        }
      }
      if ((value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral || value.kind === k.TemplateExpression ||
        value.kind === k.JsxElement || value.kind === k.JsxSelfClosingElement || value.kind === k.JsxFragment) && renderedSlot(type)) return;
      if (this.isFunctionLiteral(value)) {
        // Handed to the call itself, it is a callback, which `callbackAt` gives what is passed beside it (followed there).
        // What it reads is how the library reads the data only where it returns a value (a label, a cell); a handler
        // (`onSubmit: (values) => void`) is given the data, which the library reads as well (see `handlerType`).
        if (!this.handlerType(type)) followedFunction = true;
        if (depth > 0) untied(value as FnNode, type);
        return;
      }
      const key = keyed || type.some((each) => this.keyPosition(each, tied, 0));
      if (key) keyPlace = true;
      if (value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral) {
        // (lodash's brackets, `list[0].text`, are the path's segments: `list.0.text`.)
        const text = pathText((value as Ast.StringLiteral).text);
        // Known to be a key, not a value that may be data (the value of lodash's `[key, value]` pair): the string itself
        // at the position, not an item of a list there. One that names no field is said where a field is near (TACTIQL1019).
        const sure = (key || named) && !this.inList(value);
        // (Any string, from which the library computes the data's own type (`<K extends string>(key: K, values: Vars<K>)`, a
        // message's key): one that is no field, nor near one, is no key of the data.)
        if (type.length && this.unionMembers(type).every((member) => member.isTypeParameter() && own.includes(member.id) && !!((member.getConstraint()?.flags ?? 0) & TypeFlags.String)) &&
          !startsField(text) && !this.misspeltNear(typenames, text.split('.'), 0, item)) return;
        if (key) {
          addName([...path, text].join('.'));
          if (!writtenAt.has([...path, text].join('.'))) writtenAt.set([...path, text].join('.'), value);
          if (sure) certainKeys.add([...path, text].join('.'));
        }
        // At a name position (lodash's `map(todos, 'author.name')` resolves to `iteratee?: string`, a dotted path being no
        // `keyof T`): a field path of the data, read by name, where it starts with a field. At worst fetched and not read.
        else if (named && startsField(text)) {
          addName(text);
          if (sure) {
            certainKeys.add(text);
            if (!writtenAt.has(text)) writtenAt.set(text, value);
          }
        } else if (sure && !unfielded.has(text)) unfielded.set(text, value);
        return;
      }
      if (value.kind === k.ArrayLiteralExpression && plainList !== undefined) {
        const name = plainList;
        plainList = undefined;
        const declared = listOther.find((each) => each.name === name)?.declared;
        const other: Ast.Node[] = [];
        let found = false;
        for (const each of (value as Ast.ArrayLiteralExpression).elements) {
          // (`[...more]`: what it holds is not seen here.)
          if (each.kind === k.SpreadElement) {
            listOther.push({ name, declared, value: each, why: 'unknown', whole: true });
            continue;
          }
          const inner = this.skipOuter(each);
          const text = inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral ? (inner as Ast.StringLiteral).text : undefined;
          if (text !== undefined && typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!))) {
            found = true;
            const named = [...path, text].join('.');
            if (!names.has(named)) names.set(named, inner);
          } else other.push(inner);
        }
        if (found) plainNamed.add(name);
        for (const inner of other) {
          const literal = inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral;
          listOther.push({ name, declared, value: inner, why: literal ? 'no-field' : 'unknown', whole: false });
        }
        return;
      }
      if (value.kind === k.ArrayLiteralExpression) {
        const elements = (value as Ast.ArrayLiteralExpression).elements;
        const element = this.genericElement(type);
        // A list at a name position (`pick(todo, ['done'])`, typed `Many<PropertyPath>`): its elements are names too.
        const namedList = named || (!path.length && depth === 0 && namePosition(element));
        for (const each of elements) {
          const inner = this.skipOuter(each.kind === k.SpreadElement ? (each as Ast.SpreadElement).expression : each);
          if (namedList) namedElements.add(keyOf(inner));
          walk(inner, namedList && !element.length ? type : element, key, false, path, depth + 1);
        }
        // A list of strings at a key or name position may be a path (`_.get(todo, ['author', 'name'])`): that too.
        const texts = elements.map((each) => this.literalKey(each));
        if ((key || namedList) && texts.length > 1 && texts.every((text) => text !== undefined) &&
          (key || startsField(texts.join('.')))) addName([...path, ...texts].join('.'));
        return;
      }
      if (value.kind === k.ObjectLiteralExpression) {
        for (const property of (value as Ast.ObjectLiteralExpression).properties) {
          if (property.kind === k.SpreadAssignment) {
            walk((property as Ast.SpreadAssignment).expression, type, keyed, mapped, path, depth + 1);
            continue;
          }
          const name = this.nameOfProperty((property as Ast.PropertyAssignment).name);
          const initializer = property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
            : property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name : undefined;
          if (name === undefined || !initializer) continue;
          const declaredType = mapped ? [] : this.genericMember(type, name);
          // (Beside the rows in the object that holds them, `plot({ data: todos, parsing: {...} })`: see `recordKeys`.)
          if ((value as Ast.ObjectLiteralExpression).properties.some((other) => other.kind === k.PropertyAssignment &&
            same(this.skipOuter((other as Ast.PropertyAssignment).initializer), this.skipOuter(input.expression))) &&
            recordKeys(initializer, declaredType, path, depth)) continue;
          // A key of an object whose type maps over `T` (lodash's `PartialShallow<T>`, `{ done: true }`): a field, and
          // the keys of an object written as its value are fields under it.
          if (mapped || (!declaredType.length && type.some((each) => this.keyPosition(each, tied, 0)))) {
            addName([...path, name].join('.'));
            if (this.skipOuter(initializer).kind === k.ObjectLiteralExpression) walk(initializer, [], false, true, [...path, name], depth + 1);
            // A function there (`filterFn: (row) => row.original.done` where the definition's type is made of mapped feature
            // types, TanStack Table 9) is called with the rows all the same: followed as any other.
            else if (this.isFunctionLiteral(this.skipOuter(initializer))) walk(initializer, [], false, false, path, depth + 1);
            continue;
          }
          // (A member that is a list of them alone, `fields: string[]`, is the walk's below, see `plainList`; this one takes a
          // name, or a name or a path of them as a list, a Fuse key's `name: string | string[]`.)
          const keyMember = declaredType.length > 0 && declaredType.every((each) => this.plainKeyType(each) || this.keyOrKeyList(each)) &&
            !declaredType.some((each) => this.keyPosition(each, tied, 0));
          if (keyMember) keyPlace = true;
          if (keyMember && !declaredType.every((each) => this.plainKeyList(each))) {
            const inner = this.skipOuter(initializer);
            const text = inner.kind === k.StringLiteral || inner.kind === k.NoSubstitutionTemplateLiteral ? (inner as Ast.StringLiteral).text : undefined;
            // A list of strings where the member takes one (papaparse's `fields: ['text']`, a Fuse key's `name: ['author',
            // 'name']`): each that names a field, and the path they make where each step is one. At worst fetched and not read.
            const texts = text === undefined && inner.kind === k.ArrayLiteralExpression && declaredType.some((each) => this.keyOrKeyList(each))
              ? (inner as Ast.ArrayLiteralExpression).elements.map((element) => this.literalKey(element)) : undefined;
            if (text !== undefined && startsField(text)) {
              plainNamed.add(name);
              const named = [...path, text].join('.');
              if (!names.has(named)) names.set(named, inner);
            } else if (texts?.length && texts.every((each) => each !== undefined)) {
              (inner as Ast.ArrayLiteralExpression).elements.forEach((element, index) => {
                const each = texts[index]!;
                if (!typenames.some((typename) => this.schema.field(typename, each.split('.')[0]!))) return;
                plainNamed.add(name);
                const named = [...path, each].join('.');
                if (!names.has(named)) names.set(named, element);
              });
              // (A path through what the code made around the data, `['row', 'author', 'name']` of `{ row: todo }`: from
              // the data on, see `toData`.)
              const data = texts.length > 1 ? toData(texts.join('.')) : undefined;
              if (data !== undefined && this.fieldPath(typenames, data.split('.'))) {
                const named = [...path, ...texts].join('.');
                if (!names.has(named)) names.set(named, inner);
              }
            } else if (text === undefined && !this.isFunctionLiteral(inner)) {
              // Any other value, by the rules of a package element's props (`childColumns`): the fields a union of string
              // literals names, nothing for one that cannot carry a field name, and a string known only when the program
              // runs is `unaccounted` (said at the end).
              const prop = this.childProp(call ? undefined : node as Ast.JsxOpeningLikeElement, '', type, new Set(), name, initializer);
              const sorted = childColumns([{ component: '', props: [prop] }], (path) => typenames.some((typename) => !!this.schema.field(typename, path.split('.')[0]!)));
              for (const { path: field } of sorted.keys) {
                plainNamed.add(name);
                const named = [...path, field].join('.');
                if (!names.has(named)) names.set(named, inner);
              }
              if (sorted.unaccounted.length || sorted.opaque.length) plainOther.push({ name, value: inner, types: declaredType, containers: type });
            }
          }
          if (declaredType.length && declaredType.every((each) => this.plainKeyList(each)) && !declaredType.some((each) => this.keyPosition(each, tied, 0))) {
            const outer = plainList;
            plainList = name;
            listOther.push({ name, declared: declaredType[0], value: initializer, why: 'unknown', whole: true });
            walk(initializer, declaredType, false, false, path, depth + 1);
            // (Seen: the list as written, here or in a const. Not: a parameter, a call's result.)
            if (plainList === undefined) listOther.splice(listOther.findIndex((each) => each.whole && same(each.value, initializer)), 1);
            plainList = outer;
            continue;
          }
          walk(initializer, declaredType, false, false, path, depth + 1);
        }
        return;
      }
      // Either of two values (`columns: wide ? fullColumns : compactColumns`): each walked, as when it is given alone.
      if (value.kind === k.ConditionalExpression) {
        for (const branch of [(value as Ast.ConditionalExpression).whenTrue, (value as Ast.ConditionalExpression).whenFalse]) {
          if (named) namedElements.add(keyOf(this.skipOuter(branch)));
          walk(branch, type, keyed, mapped, path, depth + 1);
        }
        return;
      }
      if (value.kind === k.Identifier) {
        // A const, of this module or another (`import { columns } from './columns'`, see `importedRegistry`): its value as
        // written, where no module changes what it holds (the host's `listWriter`); else what its type says, below.
        const declaration = this.declarationOf(value);
        const variable = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
          ? declaration as Ast.VariableDeclaration : undefined;
        const initializer = !variable ? undefined
          : variable.getSourceFile().fileName === this.file ? (this.host.listWriter(variable) ? undefined : variable.initializer)
          : this.importedRegistry(variable);
        // A function of the project named there (`cell: renderText`, `cellRenderer: DoneCell`), declared or held in a const,
        // whose parameters reach the items through the library's types (`renderText(info: CellContext<Todo>)`), or given
        // where the library types it any. One that takes an item itself is a function handed with the data, which the
        // analysis follows (or refuses) where it is handed.
        const given = declaration?.kind === k.FunctionDeclaration ? declaration as FnNode
          : variable?.initializer && this.isFunctionLiteral(this.skipOuter(variable.initializer)) ? this.skipOuter(variable.initializer) as FnNode : undefined;
        const takesItem = !!given?.body && !isExternalPath(given.getSourceFile().fileName) &&
          given.parameters.some((parameter) => this.facts.direct(this.withoutNullish(this.typeAt(parameter.name))).length > 0);
        // (One that takes an item itself is followed where it is handed, `spreadsByReference`: a function beside the data. So is
        // one given at a prop or member whose every read of the data the package's type hands it, `spreadHandedByName`.)
        if ((takesItem || (depth === 0 && given?.kind === k.FunctionDeclaration && this.followedByName(node, value, given))) && !this.handlerType(type)) {
          followedFunction = true;
        }
        if (depth > 0 && given?.body && !takesItem && !isExternalPath(given.getSourceFile().fileName)) {
          // Of this module: followed as one written in place, and said where it is given.
          if (given.getSourceFile().fileName === this.file) {
            untied(given, type, value);
            return;
          }
          // Of another module: what it reads of the rows is not followed into its module (where nothing calls it with
          // them), so TACTIQL1055 at the name, when the library may call it with them.
          if (callsRows(given, type)) {
            const once = `untied:${keyOf(node)}:${keyOf(value)}`;
            if (!this.reportedKeys.has(once)) {
              this.reportedKeys.add(once);
              const callee = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
              const property = value.parent?.kind === k.PropertyAssignment || value.parent?.kind === k.ShorthandPropertyAssignment
                ? this.nameOfProperty((value.parent as Ast.PropertyAssignment).name) : undefined;
              const text = this.shortText(value);
              this.report('error', codes.callbackUnbound, value,
                `"${text}" is a function of another module, given${property === undefined ? '' : ` as "${property}"`} to "${callee}", ` +
                  `which calls it with the rows of "${rowsText}": what it reads of them is not followed into its ` +
                  `module, so it would not be fetched. Write it in this module${property === undefined ? '' : ` (${property}: (...) => ...)`}, ` +
                  'where what it reads is followed, or hand the library plain rows of the fields it needs.',
                { recipe: 'pass-function-written' });
            }
            return;
          }
        }
        if (initializer && !visited.has(keyOf(initializer))) {
          visited.add(keyOf(initializer));
          // Another module's list: what its functions cannot have followed is said at the name that hands it, here.
          const outer = entered;
          if (initializer.getSourceFile().fileName !== this.file) entered ??= value;
          walk(initializer, type, keyed, mapped, path, depth + 1);
          entered = outer;
          return;
        }
      }
      const memo = value.kind === k.CallExpression ? this.memoValue(value as Ast.CallExpression) : undefined;
      if (memo) {
        walk(memo, type, keyed, mapped, path, depth + 1);
        return;
      }
      if (value.kind === k.CallExpression && this.libraryColumn(value as Ast.CallExpression, (argument) => walk(argument, [], true, false, path, depth + 1),
        (argument, declared, ties) => {
          // The helper's own data type (`TData` of `ColumnHelper<TFeatures, TData>`), where it is the rows' type: a key of it
          // in what the argument holds (`helper.columns([{ accessorKey: 'author.name' }])`) is a key of the rows. Walked by
          // its declared type only where that names it: a definition typed without it (`{ id: string }`) names no key.
          const rows = ties.filter((tie) => this.facts.direct(this.withoutNullish(tie.type)).some((typename) => typenames.includes(typename)));
          for (const tie of rows) tied.add(tie.id);
          walk(argument, rows.length ? declared : [], false, false, path, depth + 1);
        })) return;
      // A string at a name position known only when the program runs (`map(todos, column)`, `column: string`): TACTIQL1013,
      // as at a key position; a union of string literals names each that is a field.
      if (named && !key) {
        const members = this.unionMembers([this.typeAt(value)]);
        if (members.some((member) => member.flags & this.host.backend.sync.TypeFlags.StringLike)) {
          if (members.every((member) => member.isStringLiteralType())) {
            for (const member of members) {
              const text = (member as Sync.StringLiteralType).value;
              if (startsField(text)) addName(text);
            }
          } else unknown.push({ value, where: [] });
          return;
        }
      }
      // Any other value (a call's result, a parameter, a prop): what its type says it holds at each key position.
      typed(this.typeAt(value), type, key, path, value, [], 0);
    };
    /**
     * A function the same call hands the data's items to, directly or inside the library's own types (`accessorFn: (row:
     * TData) => ...`, a column's `cell: (info) => info.row.original.text`, a comparator's `(a, b) => a.original.done`): what
     * it reads of an item is the data's, a path of fields each. A parameter is followed by its type, through the library's
     * members, methods and lists (`info.row.original`, `info.cell.getContext().row`, `info.rows[0].original`), into the
     * consts the function keeps it in and the functions written inside it. Where an item, or a value that holds one, goes
     * anywhere else (handed on, kept whole, read by a computed key, a method of a list of objects), it is not followed
     * from here: TACTIQL1001, with plain rows. Every read of an item either selects a field or is said.
     */
    const untied = (fn: FnNode, declaredTypes: readonly Sync.Type[], written: Ast.Node = fn): void => {
      // A function beside the data, by name too (`cellRenderer: TextCell`): followed or said here, so not the fallback's.
      // (Not a handler: see `handlerType`.)
      if (!this.handlerType(declaredTypes)) followedFunction = true;
      const typeOf = (at: Ast.Node) => this.withoutNullish(this.typeAt(at));
      const isItem = (at: Ast.Node) => this.facts.direct(typeOf(at)).some((typename) => typenames.includes(typename));
      const holdsData = (at: Ast.Node) => heldIn(typeOf(at)).length > 0;
      const takesData = takesItems(fn, declaredTypes);
      // A callback the analysis follows already (given what is passed beside the list that holds it), or says it cannot.
      // Once for each call it is handed to: a const of columns two tables share is read for the rows of each.
      const once = `untied:${keyOf(node)}:${keyOf(fn)}`;
      // Given where the library types it `any` (AG Grid's `cellRenderer`), with parameters whose own types do not carry the
      // items (`(p: any) => p.data.done`): the library may call it with the rows, and nothing says what it reads of them.
      // A function of another module's list (`importedRegistry`) is followed for what it selects; what it reads that is not
      // followed is said once, TACTIQL1055 at the name that hands the list here (a report at the function's own nodes would
      // be placed in this module's text), unless an error stands there already (`registryHandedOut`'s).
      const foreign = written.getSourceFile().fileName !== this.file;
      const sayForeign = (why: string) => {
        const at = entered;
        const key = `foreign:${keyOf(node)}:${at ? keyOf(at) : ''}`;
        if (!at || this.reportedKeys.has(key)) return;
        this.reportedKeys.add(key);
        const start = at.getStart(this.sourceFile);
        if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === at.end)) return;
        const property = fn.parent?.kind === k.PropertyAssignment ? this.nameOfProperty((fn.parent as Ast.PropertyAssignment).name) : undefined;
        const holder = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
        this.report('error', codes.callbackUnbound, at,
          `"${this.shortText(at)}" is a list of another module handed to "${holder}" with the rows of "${rowsText}", and ` +
            `its function "${this.shortText(fn)}"${property === undefined ? '' : ` (${property})`} ${why}, so what it reads of them would ` +
            'not be fetched. Write the list in this module, where what its functions read is followed, or hand the library plain rows of the fields it needs.',
          { recipe: 'const-written-list' });
      };
      if (!takesData && foreign && fn.parameters.length && declaredTypes.length &&
        declaredTypes.every((each) => this.withoutNullish(each).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
        sayForeign('is typed any by the library, and its parameters do not say it gets the rows');
        return;
      }
      if (!takesData && !foreign && fn.parameters.length && declaredTypes.length && !this.reportedKeys.has(once) &&
        declaredTypes.every((each) => this.withoutNullish(each).flags & (TypeFlags.Any | TypeFlags.Unknown))) {
        this.reportedKeys.add(once);
        const holder = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
        // Said where it is given (`cellRenderer: PlainCell`), naming the member it is given as.
        const property = written.parent?.kind === k.PropertyAssignment || written.parent?.kind === k.ShorthandPropertyAssignment
          ? this.nameOfProperty((written.parent as Ast.PropertyAssignment).name) : undefined;
        const where = property === undefined ? `where "${holder}" types it any` : `as "${property}", which "${holder}" types any`;
        this.report('error', codes.libraryAny, written,
          `"${this.shortText(written)}" is given ${where}, beside the rows "${rowsText}": the ` +
            'library may call it with them, and its parameters do not say so, so what it reads of them would not be fetched. Type ' +
            `its parameter with the library's type that names ${typenames.join(' or ')}, or hand the library plain rows of the fields it needs.`,
          { recipe: 'map-to-fields' });
        return;
      }
      if (!takesData || this.reportedKeys.has(once)) return;
      this.reportedKeys.add(once);
      const callee = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
      const names = (name: Ast.Node, into: Ast.Identifier[]): Ast.Identifier[] => {
        if (name.kind === k.Identifier) into.push(name as Ast.Identifier);
        else if (name.kind === k.ObjectBindingPattern || name.kind === k.ArrayBindingPattern) {
          for (const element of (name as Ast.ObjectBindingPattern).elements) {
            const bound = element.kind === k.BindingElement ? (element as Ast.BindingElement).name : undefined;
            if (bound) names(bound, into);
          }
        }
        return into;
      };
      const unfollowed = (at: Ast.Node, item: boolean) => {
        if (foreign) return sayForeign('hands a row on where the compiler does not follow it');
        if (this.reportedKeys.has(keyOf(at))) return;
        this.reportedKeys.add(keyOf(at));
        // Said already where it goes (TACTIQL1007 for a function declared without a body): one diagnostic for the one cause.
        const start = at.getStart(this.sourceFile);
        if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === at.end)) return;
        const what = item ? `is an item of "${rowsText}"` : `holds data of the items of "${rowsText}"`;
        this.report('error', codes.untraceable, at,
          `"${this.text(at)}" ${what} that "${callee}" calls "${this.shortText(fn)}" with, handed on ` +
            'here where the compiler does not follow it, so what is read of it would not be fetched. Read its fields in the function ' +
            `(for example ${item ? this.text(at) : 'row'}.${this.keyExample(typenames).slice(1, -1)}), or give the library plain rows made from the query's data ` +
            '(the guide\'s "Tables" section).',
          { recipe: 'plain-rows' });
      };
      const outerOf = (at: Ast.Node) => {
        let outer = at.parent;
        while (outer && (outer.kind === k.NonNullExpression || outer.kind === k.ParenthesizedExpression)) outer = outer.parent;
        return outer;
      };
      const follow = (name: Ast.Identifier, depth: number): void => {
        if (!holdsData(name)) return;
        for (const use of this.usesOf(name)) {
          let at: Ast.Node = use;
          // The fields read from an item on, once the chain reaches one (`info.row.original` is one, `.text` its field).
          let read: string[] | undefined = isItem(use) ? [] : undefined;
          let escaped = !read && this.facts.direct(typeOf(use)).length > 0;
          while (!escaped) {
            const outer = outerOf(at);
            if (!outer) break;
            const receiver = (outer.kind === k.PropertyAccessExpression || outer.kind === k.ElementAccessExpression || outer.kind === k.CallExpression) &&
              same(this.skipOuter((outer as Ast.PropertyAccessExpression).expression), this.skipOuter(at));
            if (!receiver) break;
            if (read) {
              if (outer.kind !== k.PropertyAccessExpression) break;
              const field = (outer as Ast.PropertyAccessExpression).name.text;
              // A member of a value of the data that is no field of it (`.map` of a list of objects): what it reads of them is not followed.
              const owners = this.facts.direct(typeOf(at));
              if (holdsData(at) && !owners.some((typename) => this.schema.field(typename, field)) && !(field === 'length' && this.facts.isList(typeOf(at)))) break;
              read.push(field);
            }
            at = outer;
            if (!read && isItem(at)) read = [];
            else if (!read && this.facts.direct(typeOf(at)).length) escaped = true;
          }
          if (read?.length) this.selectPath(targets, typenames, read, use, callee);
          if (!holdsData(at)) continue;
          // Kept in a const of the function (`const { row } = info`, `const todo = info.row.original`): its names, the same way.
          const outer = outerOf(at);
          if (!escaped && depth < 4 && outer?.kind === k.VariableDeclaration && same(this.skipOuter((outer as Ast.VariableDeclaration).initializer!), this.skipOuter(at)) &&
            this.isConstName((outer as Ast.VariableDeclaration).name)) {
            for (const each of names((outer as Ast.VariableDeclaration).name, [])) follow(each, depth + 1);
            continue;
          }
          // Spread back into an element of the package that typed it (`<components.Option {...props}>`): see `handedBackToPackage`.
          if (outer?.kind === k.JsxSpreadAttribute && this.handedBackToPackage(at, outer.parent.parent as Ast.JsxOpeningLikeElement)) continue;
          unfollowed(at, !!read && !read.length);
        }
      };
      // The function's parameters, and those of the functions written in it (`info.rows.map((row) => row.original.done)`).
      const visit = (each: Ast.Node): void => {
        if (this.isFunctionLiteral(each) || each.kind === k.FunctionDeclaration) {
          for (const parameter of (each as FnNode).parameters) for (const name of names(parameter.name, [])) follow(name, 0);
        }
        each.forEachChild(visit);
      };
      // A callback the analysis follows already (given what is passed beside the list that holds it): what it reads is
      // selected there, but items it gives back to the library are rows again (`getSubRows: (row) => row.children`), which
      // the columns read as they read the data's.
      if (this.callbackOf(fn)) {
        for (const returned of this.returnsOf(fn)) {
          if (heldIn(typeOf(returned)).some((typename) => typenames.includes(typename))) unfollowed(returned, isItem(returned));
        }
        return;
      }
      visit(fn);
    };
    /**
     * A value the walk cannot open, by its type against the declared one: at a key position, a type of field names
     * (`'text' | 'done'`) names each, and a string (`(string & {}) | keyof Todo`, `string`) is not known here; inside an
     * object or a list, the same at each member the declared type has.
     */
    const typed = (valueType: Sync.Type, declaredTypes: readonly Sync.Type[], keyed: boolean, path: readonly string[], value: Ast.Node,
      where: readonly string[], depth: number): void => {
      if (depth > 6) return;
      const seen = `${valueType.id}:${declaredTypes.map((each) => each.id).join(',')}:${keyed ? 1 : 0}:${path.join('.')}:${keyOf(value)}`;
      if (typedSeen.has(seen)) return;
      typedSeen.add(seen);
      const { TypeFlags } = this.host.backend.sync;
      const members = this.unionMembers([valueType]);
      // A string at a key position; an object or a list there (`ColumnDef<TData>`, an alias applied to `T`) is looked into.
      // Inside an object, only a member typed as a key of `T` (TanStack's `accessorKey: (string & {}) | keyof TData`), not
      // one typed by an alias of it (`aggregationFn: AggregationFnOption<TData>`, whose strings name built-in functions).
      if (members.some((member) => member.flags & TypeFlags.StringLike) && (keyed || declaredTypes.some((each) => this.keyPosition(each, tied, 0, where.length > 0)))) {
        if (members.every((member) => member.isStringLiteralType())) {
          for (const member of members) addName([...path, (member as Sync.StringLiteralType).value].join('.'));
        } else {
          unknown.push({ value, where });
        }
        return;
      }
      // A string inside an object whose type lists paths of the rows' fields among other strings (AG Grid's `field:
      // ColDefField<TData>`, `'text' | 'author.name' | `tags.${number}``): one of them, not known here.
      if (where.length && members.some((member) => member.flags & TypeFlags.StringLike) && !members.every((member) => member.isStringLiteralType()) &&
        members.some((member) => member.isStringLiteralType() && typenames.some((typename) => this.schema.field(typename, (member as Sync.StringLiteralType).value.split('.')[0]!)))) {
        unknown.push({ value, where });
        return;
      }
      for (const member of members) {
        if (this.facts.isList(member)) {
          for (const item of this.listItemTypes(member)) typed(item, this.genericElement(declaredTypes), false, path, value, where, depth + 1);
        } else if (member.flags & (TypeFlags.Object | TypeFlags.Intersection) && !this.facts.callSignaturesOf(member).length && !this.facts.direct(member).length) {
          // An object at a position whose type maps over `T` (`filter(todos, shape)`, `shape: { done: boolean }` where lodash
          // takes `PartialShallow<T>`): its keys are fields, as those of an object written there are.
          const keys = !where.length && !declaredTypes.some((each) => this.facts.callSignaturesOf(this.withoutNullish(each)).length && !(each.flags & TypeFlags.Union)) &&
            declaredTypes.some((each) => this.keyPosition(each, tied, 0));
          const properties = this.checker.getPropertiesOfType(member);
          // What each member is, here and where declared, asked for all of them at once: a library's column type has dozens.
          for (const each of [member, ...this.unionMembers(declaredTypes)]) {
            if (each.flags & (TypeFlags.Object | TypeFlags.Intersection)) this.facts.prefetchCallbacks(each, properties);
          }
          for (const property of properties) {
            if (keys && typenames.some((typename) => this.schema.field(typename, property.name))) {
              addName([...path, property.name].join('.'));
              continue;
            }
            // (A member whose declared type does not mention the data's type parameter, `style: CSSProperties`, can name no key
            // of it and is called with none of it: not walked.)
            const declaredAll = this.genericMember(declaredTypes, property.name);
            // A list of plain strings (`fields: string[]`, see `plainList`): the strings its type holds, where each is one
            // (`as const`), else not known here.
            if (declaredAll.length && declaredAll.every((each) => this.plainKeyList(each)) && !declaredAll.some((each) => this.keyPosition(each, tied, 0))) {
              const held = this.withoutNullish(this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property));
              const items = this.facts.isList(held) ? this.unionMembers(this.listItemTypes(held)) : [];
              if (items.length && items.every((item) => item.isStringLiteralType())) {
                const texts = items.map((item) => (item as Sync.StringLiteralType).value);
                const fields = texts.filter((text) => typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!)));
                if (fields.length) plainNamed.add(property.name);
                for (const text of fields) addName([...path, text].join('.'));
                if (fields.length < texts.length) listOther.push({ name: property.name, declared: declaredAll[0], value, why: 'no-field', whole: false });
              } else listOther.push({ name: property.name, declared: declaredAll[0], value, why: 'unknown', whole: true });
              continue;
            }
            // A plain string (`field: string`, see `plainNamed`): the fields a type of them names (`'text' | 'done'`), each
            // selected; any other string is not known here (`options` a parameter, a prop, what a call returns).
            if (declaredAll.length && declaredAll.every((each) => this.plainKeyType(each)) && !declaredAll.some((each) => this.keyPosition(each, tied, 0))) {
              const held = this.unionMembers([this.withoutNullish(this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property))])
                .filter((each) => each.flags & TypeFlags.StringLike);
              if (held.every((each) => each.isStringLiteralType())) {
                for (const each of held) {
                  const text = (each as Sync.StringLiteralType).value;
                  if (!typenames.some((typename) => this.schema.field(typename, text.split('.')[0]!))) continue;
                  plainNamed.add(property.name);
                  addName([...path, text].join('.'));
                }
              } else {
                const other = { name: property.name, declared: declaredAll[0], value, why: 'unknown', whole: true, single: true, containers: declaredTypes } as const;
                (property.name === 'id' && !declaredTypes.some(mentionsTied) ? columnIds : listOther).push(other);
              }
              continue;
            }
            const declaredMember = declaredAll.filter((each) => mentionsTied(each));
            if (!declaredMember.length) {
              // A member the library types `any` or `unknown` (AG Grid's `cellRenderer?: any`) holding what may be a function: the
              // library may call it with the data, and the walk cannot see the one the value holds (said at the value, below).
              if (declaredAll.some((each) => each.flags & (TypeFlags.Any | TypeFlags.Unknown))) {
                const held = this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property);
                if (this.unionMembers([held]).some((each) => each.flags & TypeFlags.Any || this.facts.callSignaturesOf(each).length > 0)) {
                  opaque.push({ value, where: [...where, property.name] });
                }
              }
              continue;
            }
            const memberType = this.facts.propertyType(member, property.name) ?? this.checker.getTypeOfSymbol(property);
            // A function there that the library calls with the data (antd's `render: (value, record: RecordType) => ReactNode`):
            // the walk cannot see the one the value holds, so what it reads is not followed (said at the value, below).
            if (this.facts.callSignaturesOf(this.withoutNullish(memberType)).length) {
              opaque.push({ value, where: [...where, property.name] });
              continue;
            }
            typed(memberType, declaredMember, false, path, value, [...where, property.name], depth + 1);
          }
        }
      }
    };
    if (call) {
      const args = (node as Ast.CallExpression).arguments ?? [];
      // A list spread where it can be read hands its items at their places (see `callInputs`).
      let shift = 0;
      args.forEach((argument, at) => {
        const spread = argument.kind === k.SpreadElement;
        const items = spread ? this.spreadItems((argument as Ast.SpreadElement).expression) : undefined;
        if (items) {
          items.forEach((item, offset) => {
            argumentIndex = at + shift + offset;
            namingArgument = item;
            walk(item, [this.facts.parameterType(declared, at + shift + offset)], false, false, [], 0);
          });
          shift += items.length - 1;
          return;
        }
        if (spread) shift = 0;
        const index = at + shift;
        if (inside && index === input.index) return;
        argumentIndex = index;
        namingArgument = argument;
        walk(spread ? (argument as Ast.SpreadElement).expression : argument, spread ? [] : [this.facts.parameterType(declared, index)], false, false, [], 0);
      });
      argumentIndex = undefined;
      // The call that made a curried function: its arguments in terms of its own type parameters, which the alias the
      // function is typed by passes on (`<T>(iteratees: Many<ValueIteratee<T>>): LodashSortBy1x1<T>`).
      if (curried) {
        const made = this.signatureOf(curried).declaration?.resolve();
        if (made) {
          const madeDeclared = this.facts.declaredSignature(made);
          for (const parameter of madeDeclared.typeParameters ?? []) tied.add(parameter);
          currentCall = curried;
          curried.arguments.forEach((argument, index) => {
            const spread = argument.kind === k.SpreadElement;
            argumentIndex = index;
            namingArgument = argument;
            walk(spread ? (argument as Ast.SpreadElement).expression : argument, spread ? [] : [this.facts.parameterType(madeDeclared, index)], false, false, [], 0);
          });
          argumentIndex = undefined;
          currentCall = node;
        }
      }
      // `_(todos).sortBy('text').value()`, `chain(todos).orderBy(['done'])`: a wrapper of the data whose methods are declared on
      // an interface over it (lodash's `Collection<T>`): what each method of the chain names of the interface's `T` is the
      // data's too. Up to a method that gives anything but such a wrapper (`.value()`). (Not the language's own collections:
      // `new Map(pairs).get('t1')` takes a key of the map, which names no field.)
      const wrapper = (at: Ast.Node): boolean => {
        const type = this.withoutNullish(this.typeAt(at));
        const symbol = type.getSymbol();
        return !!(type.flags & TypeFlags.Object) && !this.facts.isList(type) && !this.facts.direct(type).length &&
          !this.facts.callSignaturesOf(type).length && !!symbol?.declarations.length &&
          symbol.declarations.every((handle) => isExternalPath(handle.path) && !isLanguageLibPath(handle.path)) && this.heldTypenames(type).length > 0;
      };
      // Where the walk stops following a wrapper it was on (QA20a): the wrapper, and why. A method it does not follow reads
      // what it names of data no document selects for it, so the data is said below, never left out.
      let outer: Ast.Node = node;
      let stopped: { at: Ast.Node; why: string; method?: Ast.CallExpression } | undefined;
      const methodName = (method: Ast.CallExpression) => this.text(((method.expression as Ast.PropertyAccessExpression).name));
      for (let steps = 0; wrapper(outer); steps++) {
        if (steps >= 32) {
          stopped = { at: outer, why: 'it is called on through more methods than the compiler follows' };
          break;
        }
        let access = outer.parent;
        while (access && (access.kind === k.ParenthesizedExpression || access.kind === k.NonNullExpression)) access = access.parent;
        const method = access?.parent;
        if (access?.kind !== k.PropertyAccessExpression || !same(this.skipOuter((access as Ast.PropertyAccessExpression).expression), this.skipOuter(outer)) ||
          method?.kind !== k.CallExpression || !same((method as Ast.CallExpression).expression, access)) {
          // Kept in a const, or in a member of an object a const holds: said where a method called on it there names fields by
          // a literal (`wrapped.map('text')`), which nothing walks. Its other methods are followed where what they give back
          // is read, as a package's object's are (`box.first()`); one handed on or returned is said where it goes.
          const keyed = this.keptWrapperKeys(outer);
          if (keyed) stopped = { at: outer, why: `it is kept where the compiler does not follow what its methods name ("${this.shortText(keyed)}")` };
          break;
        }
        const methodSignature = this.signatureOf(method as Ast.CallExpression);
        const handle = this.checker.isUnknownSignature(methodSignature) ? undefined : methodSignature.declaration;
        const methodDeclaration = handle && isExternalPath(handle.path) ? handle.resolve() : undefined;
        const owner = methodDeclaration?.parent;
        if (!methodDeclaration || !owner || (owner.kind !== k.InterfaceDeclaration && owner.kind !== k.ClassDeclaration)) {
          stopped = { at: outer, why: `the compiler does not follow its "${methodName(method as Ast.CallExpression)}"`, method: method as Ast.CallExpression };
          break;
        }
        // A method of a wrapper of other data than what it was handed (the author's, after `.get('author')`): what it names is
        // that data's, not the rows' the walk selects on.
        const holds = this.heldTypenames(this.withoutNullish(this.typeAt(outer)));
        if ((method as Ast.CallExpression).arguments.length && (holds.length !== typenames.length || holds.some((typename) => !typenames.includes(typename)))) {
          const before = outer.kind === k.CallExpression && this.skipOuter((outer as Ast.CallExpression).expression).kind === k.PropertyAccessExpression ? methodName(outer as Ast.CallExpression) : undefined;
          stopped = { at: outer, why: `"${methodName(method as Ast.CallExpression)}" is called on what ${before ? `"${before}"` : 'an earlier method'} gave back, which the compiler does not follow`, method: method as Ast.CallExpression };
          break;
        }
        const methodDeclared = this.facts.declaredSignature(methodDeclaration);
        // A key or path written at a type parameter of the method's own, constrained to a string and not tied to the data
        // (`get<TPath extends string>(path: TPath)`): what it names is not followed.
        const own = new Set(methodDeclared.typeParameters ?? []);
        const untiedKey = (method as Ast.CallExpression).arguments.find((argument, index) => {
          const value = this.skipOuter(argument);
          const literal = this.literalKey(value) !== undefined || (value.kind === k.ArrayLiteralExpression &&
            (value as Ast.ArrayLiteralExpression).elements.length > 0 && (value as Ast.ArrayLiteralExpression).elements.every((element) => this.literalKey(element) !== undefined));
          return literal && this.unionMembers([this.facts.parameterType(methodDeclared, index)]).some((member) => member.isTypeParameter() && own.has(member.id) &&
            !tied.has(member.id) && !!member.getConstraint() && !!(member.getConstraint()!.flags & TypeFlags.StringLike));
        });
        if (untiedKey) {
          stopped = { at: outer, why: `the compiler does not follow what "${this.shortText(method)}" names`, method: method as Ast.CallExpression };
          break;
        }
        for (const parameter of (owner as Ast.InterfaceDeclaration).typeParameters ?? []) tied.add(this.checker.getTypeAtLocation(parameter).id);
        currentCall = method as Ast.CallExpression;
        ((method as Ast.CallExpression).arguments ?? []).forEach((argument, index) => {
          const spread = argument.kind === k.SpreadElement;
          argumentIndex = index;
          namingArgument = argument;
          walk(spread ? (argument as Ast.SpreadElement).expression : argument, spread ? [] : [this.facts.parameterType(methodDeclared, index)], false, false, [], 0);
        });
        argumentIndex = undefined;
        outer = method;
      }
      currentCall = node;
      // Said where the wrapper is one of the data it was handed, that gives it back (a method with no parameters that returns
      // it, lodash's `value()`): not a table's or a store's object, whose data the analysis follows where it is read.
      if (stopped && !input.held && input.name === undefined && this.givesDataBack(this.withoutNullish(this.typeAt(node)), typenames)) {
        const calleeText = this.shortText((node as Ast.CallExpression).expression);
        const rows = this.shortText(input.expression);
        const first = stopped.method && same(this.skipOuter((stopped.method.expression as Ast.PropertyAccessExpression).expression), this.skipOuter(node));
        // The function as the module reaches it: on the object the wrapping function is (`_.get` of `_.chain`, `_`), or by itself.
        const wrapping = this.skipOuter((node as Ast.CallExpression).expression);
        const holder = wrapping.kind === k.PropertyAccessExpression ? (wrapping as Ast.PropertyAccessExpression).expression : wrapping;
        const named = stopped.method ? methodName(stopped.method) : '';
        const reached = named && this.checker.getPropertyOfType(this.withoutNullish(this.typeAt(holder)), named) ? `${this.shortText(holder)}.${named}` : named;
        const instead = first
          ? `Call "${reached}" on "${rows}" itself, which the compiler follows: ${reached}(${[rows, ...stopped.method!.arguments.map((argument) => this.shortText(argument))].join(', ')})`
          : `Call each function on "${rows}" itself, which the compiler follows, rather than as a method of what "${calleeText}" gives back`;
        this.report('error', codes.libraryAny, input.expression,
          `Cannot tell which fields "${calleeText}" reads on "${rows}": it gives back an object that holds them ("${this.shortText(node)}"), and ${stopped.why}, ` +
            'so a field read through it would be missing at run time. ' +
            `${instead}, or hand "${calleeText}" a plain object of the fields read through it.`,
          { recipe: 'call-on-the-data' });
      }
    } else {
      // Each prop as the element ends up with it, a later attribute or spread winning. A spread's members are walked where
      // its object is written (`spreadObject`); one the compiler cannot read is read by its type against the props' type, so
      // what it may hold is said (`typed`), never left out.
      const props = new Map<string, Ast.Node>();
      const unread: Ast.Node[] = [];
      for (const attribute of (node as Ast.JsxOpeningLikeElement).attributes.properties) {
        if (attribute.kind === k.JsxSpreadAttribute) {
          const expression = (attribute as Ast.JsxSpreadAttribute).expression;
          const held = this.spreadObject(expression);
          if (held) {
            for (const [name, value] of held) props.set(name, value);
            continue;
          }
          unread.push(expression);
          for (const property of this.checker.getPropertiesOfType(this.withoutNullish(this.typeAt(expression)))) props.delete(property.name);
          continue;
        }
        if (attribute.kind !== k.JsxAttribute) continue;
        const name = this.nameOfProperty((attribute as Ast.JsxAttribute).name);
        const value = (attribute as Ast.JsxAttribute).initializer;
        const initializer = value?.kind === k.JsxExpression ? (value as Ast.JsxExpression).expression : value;
        if (name !== undefined && initializer) props.set(name, initializer);
      }
      // Rows a later prop or spread takes the place of (`rowData={other} {...{ rowData: todos }}`): the element never gets them.
      const winner = input.name !== undefined && !input.held ? props.get(input.name) : undefined;
      if (winner && !(winner.pos <= input.expression.pos && input.expression.end <= winner.end) &&
        !unread.some((expression) => expression.pos <= input.expression.pos && input.expression.end <= expression.end)) return true;
      for (const [name, initializer] of props) {
        namingArgument = initializer;
        walk(initializer, position(0, name), false, false, [], 0);
        const inner = this.skipOuter(initializer);
        // (A list or object written there too: react-data-grid types `columns` by `NoInfer<R>`.)
        if (name !== input.name && (position(0, name).some((each) => mentionsTied(each)) ||
          inner.kind === k.ArrayLiteralExpression || inner.kind === k.ObjectLiteralExpression)) {
          const empty = (inner.kind === k.ArrayLiteralExpression && !(inner as Ast.ArrayLiteralExpression).elements.length) ||
            (inner.kind === k.ObjectLiteralExpression && !(inner as Ast.ObjectLiteralExpression).properties.length);
          beside.push({ value: initializer, empty });
        }
      }
      namingArgument = undefined;
      for (const expression of unread) {
        if (same(this.skipOuter(expression), this.skipOuter(input.expression))) continue;
        beside.push({ value: expression, empty: false });
        typed(this.typeAt(expression), [this.facts.parameterType(declared, 0)], false, [], expression, [], 0);
      }
      if (node.kind === k.JsxOpeningElement) {
        const child = (node.parent as Ast.JsxElement).children.find((each) => each.kind !== k.JsxText || (each as Ast.JsxText).text.trim() !== '');
        if (child) beside.push({ value: child, empty: false });
      }
      // Children that read the data by keys of their own (`<BarChart data={todos}><Bar dataKey="done" /></BarChart>`,
      // `<DataTable value={todos}><Column field="text" />...`): see `childColumns`. When everything handed to the element
      // and its children is accounted for, the fields named are selected and a key known only when the program runs is
      // TACTIQL1013; otherwise the prop that keeps it is named in the element's TACTIQL1352.
      if (!opaque.length && !unknown.length) {
        const instances = this.childInstances(node as Ast.JsxOpeningLikeElement, this.facts.parameterType(declared, 0),
          (name) => name === input.name || position(0, name).some((each) => mentionsTied(each)));
        // (Inside a holder the code made, `row.details.summary` of `{ row: todo }`: the path past its members, see `toData`.)
        const columns = childColumns(instances, (name) => routed || name.split('.').some(index) ? startsField(name)
          : typenames.some((typename) => !!this.schema.field(typename, name.split('.')[0]!)));
        // (A key of the child's type parameter that names no field: TACTIQL1019 or TACTIQL1013 at it, or the rows' own.)
        for (const { path, prop } of columns.unfielded) {
          this.unfieldedKey(typenames, path.split('.'), 0, prop.value, this.shortText((node as Ast.JsxOpeningLikeElement).tagName), input.expression, item);
        }
        // (A child with a prop that takes a field name, `<Column field>`, `<Bar dataKey>`: a place to write one, see the end.
        // Not a `children` prop alone: chart.js's and react-window's come from the DOM's attributes and name nothing.)
        if (instances.some((instance) => !instance.parent && instance.props.some((prop) => prop.typedKey || prop.plainString))) keyPlace = true;
        // (A function among them the analysis follows as called with a row: what it reads is selected where it reads it.)
        if (instances.some((instance) => instance.props.some((prop) => prop.followed))) followedFunction = true;
        const tag = this.shortText((node as Ast.JsxOpeningLikeElement).tagName);
        const blocking = columns.blocking;
        if (!blocking && (columns.keys.length || columns.computed.length) && instances.some((instance) => !instance.parent)) {
          for (const prop of columns.computed) {
            if (this.reportedKeys.has(keyOf(prop.value))) continue;
            this.reportedKeys.add(keyOf(prop.value));
            this.report('error', codes.computedKey, prop.value,
              `Cannot tell which field "${tag}" and its children read on "${rowsText}": ${prop.text} names one by a value ` +
                'not known until the program runs, and only the fields the code names are fetched. Write the field name out ' +
                `(for example ${prop.name}="${this.keyExample(typenames).slice(1, -1)}") where the compiler can see it.`,
              { recipe: 'type-key' });
          }
          for (const { path, prop } of columns.keys) {
            if (!names.has(path)) names.set(path, prop.value);
            if (!writtenAt.has(path)) writtenAt.set(path, prop.value);
            if (prop.typedKey && prop.literal !== undefined) certainKeys.add(path);
          }
        } else if (blocking && instances.some((instance) => !instance.parent)) {
          const keys = columns.keys.map(({ path }) => path);
          const fields = keys.length ? [...new Set(keys.map((key) => key.split('.')[0]!))] : this.unseenFields();
          const text = rowsText;
          const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
          const why = blocking.opaque === 'function' ? 'is a function it calls with a row, and what that reads of it the compiler does not see'
            : blocking.opaque === 'spread' ? 'hands it props the compiler cannot read'
            : blocking.opaque === 'component' ? 'is a component of this project the library may hand rows to, and what it reads of them the compiler does not see'
            : columns.unaccounted.includes(blocking) ? 'may name a field by a value known only when the program runs'
            : `names no field of ${typenames.join(' or ')}`;
          // A function whose row parameter the app left untyped, so the library's `any` types it (PrimeReact's `body`).
          const fn = blocking.opaque === 'function' ? this.skipOuter(blocking.value) : undefined;
          const untyped = fn && this.isFunctionLiteral(fn) ? (fn as Ast.ArrowFunction).parameters.find((parameter) =>
            !parameter.type && parameter.name.kind === this.kind.Identifier && !!(this.typeAt(parameter).flags & this.host.backend.sync.TypeFlags.Any)) : undefined;
          const loose = untyped ? ` Its parameter "${this.shortText(untyped.name)}" has no type, so the library types it any and nothing ties it to these rows.` : '';
          // Written as a prop (`body={(row) => row.author}`) and reading a field of the rows by name: typed as a row, it is
          // followed (see `annotatedRowsOf`). (`(v) => v.toFixed(1)` is given no row.)
          const readsField = (node: Ast.Node): boolean => (node.kind === k.PropertyAccessExpression &&
            this.skipOuter((node as Ast.PropertyAccessExpression).expression).kind === k.Identifier &&
            (this.skipOuter((node as Ast.PropertyAccessExpression).expression) as Ast.Identifier).text === this.text(untyped!.name) &&
            typenames.some((typename) => !!this.schema.field(typename, (node as Ast.PropertyAccessExpression).name.text))) || !!node.forEachChild(readsField);
          const typed = untyped && fn!.parent?.kind === k.JsxExpression && fn!.parent.parent?.kind === k.JsxAttribute && readsField((fn as Ast.ArrowFunction).body)
            ? this.typedParameter(fn as Ast.ArrowFunction, untyped, typenames.join(' | ')) : undefined;
          const change = typed ? `Type it as a row, ${typed}, and what it reads is selected; or hand it` : 'Change that, or hand it';
          this.report('error', codes.libraryAny, input.expression,
            `"${text}" is ${typenames.join(' | ')} data handed to "${tag}" as <${tag} ${input.name ?? 'data'}>, which with its children reads it by keys ` +
              `of their own, and ${blocking.text} ${why}, so the compiler cannot see every field they read.${loose} Only the fields the code names are ` +
              `fetched, and a field they read would be missing at run time. ${change} plain rows of the fields they read: ` +
              `${rowsOperand}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} })).${this.unseenNote(fields.join(), 'they read')}`,
            { recipe: typed ? 'type-the-row' : 'rows-for-the-children' });
          return true;
        }
      }
    }
    const callee = this.shortText(call ? (node as Ast.CallExpression).expression : (node as Ast.JsxOpeningLikeElement).tagName);
    if (!names.size && !followedFunction) listOther.push(...columnIds);
    // A member that names a field by a string in one place and holds a value known only when it runs in another
    // (`[{ field: 'title' }, { field: name }]`): which field the other names is not seen.
    // Otherwise the library may read the rows by it as well as it may show it (`headerName: t('title')`): TACTIQL1352, with
    // the member that takes a label where the object's type has one.
    for (const { name, value, types, containers } of plainOther) {
      if (plainNamed.has(name)) unknown.push({ value, where: [] });
      else listOther.push({ name, declared: types[0], value, why: 'unknown', whole: true, single: true, seen: true, containers });
    }
    // A list of strings that name fields (see `plainList`): one of its strings not known here or naming no field, or the list
    // itself not seen, as the strings name what the library reads of the rows.
    const sayKeys = ({ name, declared, value, why, whole, single, containers }: (typeof listOther)[number]): void => {
      if ((!whole && !plainNamed.has(name)) || this.reportedKeys.has(keyOf(value))) return;
      this.reportedKeys.add(keyOf(value));
      const typed = declared ? this.checker.typeToString(this.withoutNullish(declared)) : 'string[]';
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      const of = typenames.join(' or ');
      const rendered = single && containers ? this.renderedMembers(containers, name, call ? undefined : node) : [];
      this.report('error', codes.libraryAny, value,
        `Cannot tell which fields "${callee}" reads on "${rowsText}": it reads them by the ${single ? 'name' : 'names'} in "${name}", typed ${typed}, which nothing ties to ` +
          `${typenames.join(' | ')}, and "${this.shortText(value)}" ${why === 'no-field' ? `names no field of ${of}` : 'is not known until the program runs'}. Only the ` +
          `fields the code names are fetched, so a field it reads would be missing at run time. ` +
          (rendered.length
            ? `If "${name}" holds a label, give it at ${rendered.map((each) => `"${each}"`).join(' or ')} instead, which ${rendered.length > 1 ? 'take' : 'takes'} what React renders and names no field. ` +
              'Otherwise hand it plain rows that name the fields: '
            : `Write ${single ? `"${name}"` : `each name in "${name}"`} as a field of ${of} (for example ${this.keyExample(typenames)}), or hand it plain rows that name the fields: `) +
          `${rowsOperand}.map((${item}) => ({ ${this.unseenFields().map((field) => `${field}: ${item}.${field}`).join(', ')} })).${this.unseenNote(this.unseenFields().join())}`,
        { recipe: rendered.length ? 'label-where-rendered' : 'plain-rows-that-name-the-fields' });
    };
    // (A value not seen here that also holds a function the library calls or a string at a key position (AG Grid's `columnDefs`
    // kept in state, typed `ColDef<TData>[]`): said below with those, whose fix, the value written where the compiler sees it,
    // covers its lists of strings too; the strings at a key position (`field`) are named first.)
    const heldElsewhere = (value: Ast.Node): boolean => [...opaque, ...unknown].some((other) => keyOf(other.value) === keyOf(value));
    const listsIn = (value: Ast.Node): string[] => listOther.filter((each) => !each.single && keyOf(each.value) === keyOf(value)).map((each) => each.name);
    for (const each of listOther) if (!each.single && !heldElsewhere(each.value)) sayKeys(each);
    // Functions first: a value that also holds strings not known here is said once, with both (see `keys`).
    for (const { value } of opaque) {
      if (this.reportedKeys.has(keyOf(value))) continue;
      // Another module's list handed to the call (`renderTable(todos, columns)`): `registryHandedOut` says it, with the fix for it.
      if (call && value.kind === k.Identifier && (() => { const declaration = this.declarationOf(value); return !!declaration && !!this.importedLiteral(declaration); })()) continue;
      this.reportedKeys.add(keyOf(value));
      // Said there already (`spreadPassThrough`'s TACTIQL1007 for a member of a spread it cannot see): one cause, one diagnostic.
      const start = value.getStart(this.sourceFile);
      if (this.diagnostics.some((diagnostic) => diagnostic.severity === 'error' && diagnostic.start === start && diagnostic.end === value.end)) continue;
      const members = [...new Set(opaque.filter((each) => keyOf(each.value) === keyOf(value)).map((each) => each.where.join('.')))];
      // Strings it holds that are not known here (`field`, `dataIndex` typed by the row type), said in the same diagnostic:
      // its fix, the value written where the compiler sees it, covers them too.
      const keys = [...new Set([...unknown.filter((each) => keyOf(each.value) === keyOf(value)).map((each) => each.where.join('.') || this.shortText(value)),
        ...listOther.filter((each) => each.single && keyOf(each.value) === keyOf(value)).map((each) => each.name)])];
      const text = rowsText;
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      this.report('error', codes.libraryAny, value,
        `Cannot tell which fields "${callee}" reads on "${text}": "${this.shortText(value)}" may hold functions it calls with the data ` +
          `(${members.slice(0, 3).join(', ')}${members.length > 3 ? ', ...' : ''}), and the compiler cannot see the ones it holds${keys.length ? `, nor which fields the strings it holds name (${keys.slice(0, 3).join(', ')}${keys.length > 3 ? ', ...' : ''})` : ''}, ` +
          'so what they read is not fetched and would be missing at run time. Write the value in the call, or in a const of this module that nothing ' +
          `changes, where the compiler follows each function${keys.length ? ' and sees each string' : ''}; or hand plain rows of the fields they read: ${rowsOperand}.map((${item}) => ({ ${this.unseenFields().map((field) => `${field}: ${item}.${field}`).join(', ')} })).${this.unseenNote(this.unseenFields().join(), 'they read')}`,
        { recipe: 'functions-in-sight' });
    }
    // (Not one that also holds functions: said with them above, or by `registryHandedOut`, one cause, one diagnostic.)
    for (const each of listOther) if (each.single && !each.seen && !opaque.some((other) => keyOf(other.value) === keyOf(each.value))) sayKeys(each);
    // (A box of the data under keys where nothing named reaches the data, a path known only at run time among them: no plain
    // rows fit it, and no key can be typed; said with the path read in place, as for any holder, see `unroutedHolder`.)
    if (boxed && !names.size && this.diagnostics.length === saidBefore) return this.unroutedHolder(node, input);
    // (Through the members of what holds the data, `row` of `{ row: todo }`: the path from there, `'row.name'`.)
    const through = routes.find((route) => route.length > 0 && !route.includes('*'));
    const example = through ? `'${[...through, this.keyExample(typenames).slice(1, -1)].join('.')}'` : this.keyExample(typenames);
    for (const { value, where } of unknown) {
      if (this.reportedKeys.has(keyOf(value))) continue;
      this.reportedKeys.add(keyOf(value));
      const held = [...new Set([...unknown.filter((each) => keyOf(each.value) === keyOf(value) && each.where.length).map((each) => each.where.join('.')), ...listsIn(value)])];
      // (A list of this module written out in a const, `const keys = ['author.name', 'text']`: its strings are known, but a
      // list held in a const may change, and keys are taken where they are written in the call.)
      const written = this.skipOuter(value).kind === k.Identifier ? this.skipOuter(this.writtenValue(value)) : undefined;
      const strings = written?.kind === k.ArrayLiteralExpression && (written as Ast.ArrayLiteralExpression).elements.length > 0 &&
        (written as Ast.ArrayLiteralExpression).elements.every((element) => this.skipOuter(element).kind === k.StringLiteral)
        ? (written as Ast.ArrayLiteralExpression).elements.map((element) => this.text(this.skipOuter(element))) : undefined;
      if (strings) {
        this.report('error', codes.computedKey, value,
          `Cannot tell which fields "${callee}" reads on "${rowsText}": "${this.shortText(value)}" is a list of this module whose strings ` +
            `name them, and the compiler takes keys where they are written in the call, not from a list held in a const, which may change. ` +
            `Write the list in the call: [${strings.join(', ')}].`,
          { recipe: 'keys-in-the-call' });
        continue;
      }
      const named = held.length > 1 ? `"${this.shortText(value)}" holds field names as strings (${held.slice(0, 3).join(', ')}${held.length > 3 ? ', ...' : ''})`
        : where.length ? `"${this.shortText(value)}" holds one (${where.join('.')}) as a string` : `"${this.shortText(value)}" names one by a string`;
      this.report('error', codes.computedKey, value,
        `Cannot tell which field "${callee}" reads on "${rowsText}": ${named} ` +
          'not known until the program runs, and only the fields the code names are fetched. Pass the field name written out ' +
          `(for example ${example}) where the compiler can see it, or a value typed as the field names it may be.`,
        { recipe: 'type-key' });
    }
    // An element out of sight (a package's, or one declared without a body) given the data whole, where nothing beside
    // it names a field the compiler can see (no string naming one, no function it follows) and nothing above said so
    // (`<Grid rows={rows} columns={[{ field: name }]} />`, a grid given rows alone, which may show every field), nor in this
    // call (a renderer of another module, TACTIQL1055): which fields it reads is not seen. Quiet only where what is beside the data is written empty (`columns={[]}`).
    // Keys a call leaves out of what it returns (lodash's `omit(todo, ['comments'])`, see `leftOutArguments`): the fields
    // they name are not read, so neither selected nor said.
    // The paths named, as paths of the data (see `toData`): one past a holder's member, or with an index in it, read where it lands.
    if (routed || [...names.keys(), ...unfielded.keys()].some((name) => name.split('.').some(index))) {
      const named = [...names];
      const written = [...writtenAt];
      const certain = [...certainKeys];
      names.clear();
      writtenAt.clear();
      certainKeys.clear();
      for (const [name, at] of named) {
        const data = toData(name);
        if (data !== undefined && !names.has(data)) names.set(data, at);
      }
      for (const [name, at] of written) {
        const data = toData(name);
        if (data !== undefined && !writtenAt.has(data)) writtenAt.set(data, at);
      }
      for (const name of certain) {
        const data = toData(name);
        if (data !== undefined) certainKeys.add(data);
      }
      for (const [name, at] of [...unfielded]) {
        const data = toData(name);
        if (data !== undefined && startsField(name)) {
          unfielded.delete(name);
          if (!names.has(data)) names.set(data, at);
          certainKeys.add(data);
          if (!writtenAt.has(data)) writtenAt.set(data, at);
        } else if (throughHolder(name)) unfielded.delete(name);
      }
      // (A path that ends where the data is in an object written in the call, `get({ row: todo }, 'row')`, `pick({ row: todo },
      // 'row')`, where the call gives back what holds the data: the library reads no field of it there, and what is read of
      // what it gives back is followed, or said, where it is read.)
      const givenBack = holder.length && !names.size && this.diagnostics.length === saidBefore && call &&
        named.some(([name]) => reachesData(name)) &&
        this.heldTypenames(this.withoutNullish(this.typeAt(node))).some((typename) => typenames.includes(typename));
      if (givenBack) return true;
      // (An object written in the call whose data no path reaches: left to the place it is handed to, as before.)
      if (holder.length && !names.size && this.diagnostics.length === saidBefore) return false;
    }
    const leftOut = call && node.kind === k.CallExpression ? this.leftOutArguments(node as Ast.CallExpression, declaration) : [];
    const outside = (at: Ast.Node) => !leftOut.some((argument) => argument.pos <= at.pos && at.end <= argument.end);
    // (Untraced rows: what the call names of them would not be fetched. Said where they are lost, as a read of them is; with
    // nothing named, left to the place they are handed to, as before, unless the walk said something.)
    if (untracedRows) {
      if ([...names.values()].some(outside)) {
        // (Paths whose first name is a field of the data: a list of keys is also walked one key at a time, `name` of
        // `['author', 'name']`.)
        // (Nor a step of a longer path the same argument names, `author` of `['author', 'name']`.)
        this.untracedNames.set(input.expression.getStart(this.sourceFile), [...names].filter(([name, at]) => outside(at) &&
          typenames.some((typename) => !!this.schema.field(typename, name.split('.')[0]!)) &&
          ![...names].some(([other, where]) => same(where, at) && other.startsWith(`${name}.`))).map(([name]) => name));
        this.untraceable(input.expression, untracedWhy);
        return true;
      }
      return this.diagnostics.length > saidBefore;
    }
    // Strings at a place of a type parameter that takes any string (i18next's `t('title', todo)`, whose key type mentions the
    // options') of a call that gives back no data, none of them a field or near one: they name nothing of the data.
    if (call && node.kind === k.CallExpression && (names.size || unfielded.size) &&
      this.writtenKey(node as Ast.CallExpression, input.expression, item, typenames, names, unfielded, callee)) return true;
    const noKeys = call && !names.size && unfielded.size > 0 && !this.typeHolds(this.typeAt(node)) && [...unfielded].every(([name, at]) => {
      const place = ((node as Ast.CallExpression).arguments ?? []).findIndex((argument) => argument.pos <= at.pos && at.end <= argument.end);
      return place >= 0 && this.unionMembers([this.facts.parameterType(declared, place)]).some((member) => member.isTypeParameter()) &&
        !this.misspeltNear(typenames, name.split('.'), 0, item);
    });
    if (noKeys) unfielded.clear();
    for (const [name, at] of unfielded) if (outside(at)) this.unfieldedKey(typenames, name.split('.'), 0, at, callee, input.expression, item);
    // A package that reads its items by the keys a map beside them names reads by a default name the keys it leaves out (or
    // all of them, with no map: chart.js's `x`, `y` and `r`). Where the item type has a field by such a name that the map
    // does not name, the package may read it there, out of sight: said at the map. With no field by those names, nothing of
    // the schema's is read by default, and the names written are the whole story. (Without a map nothing changes: the data
    // given whole is said below.)
    const defaulted = recordAt ? DEFAULT_KEY_NAMES.filter((name) => !recordNamed.includes(name) &&
      typenames.some((typename) => !!this.schema.field(typename, name))) : [];
    if (recordAt && defaulted.length && !this.reportedKeys.has(keyOf(recordAt))) {
      this.reportedKeys.add(keyOf(recordAt));
      const fields = this.unseenFields();
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      this.report('error', codes.libraryAny, recordAt,
        `Cannot tell whether "${callee}" reads ${defaulted.map((name) => `"${name}"`).join(' and ')} on "${rowsText}": the keys written beside it ` +
          `leave ${defaulted.length > 1 ? 'those fields' : 'that field'} of ${typenames.join(' | ')} out, and a package may read a key left out by its default ` +
          `name, where the compiler cannot see it. Name ${defaulted.length > 1 ? 'them' : 'it'} there too, or hand it plain rows of the fields it shows: ` +
          `${rowsOperand}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} })).${this.unseenNote(fields.join())}`,
        { recipe: 'plain-rows-for-the-library' });
    }
    const whole = !call && !names.size && !followedFunction && !unknown.length && !opaque.length && this.diagnostics.length === saidBefore &&
      (!beside.length || beside.some((each) => !each.empty));
    if (whole) {
      // (At the data where only handlers are beside it: what they read is not the question.)
      const at = plainOther[0]?.value ?? beside.find((each) => !each.empty && !this.isFunctionLiteral(this.skipOuter(each.value)))?.value ?? input.expression;
      if (!this.reportedKeys.has(keyOf(at))) {
        this.reportedKeys.add(keyOf(at));
        const text = rowsText;
        const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
        const tag = this.shortText((node as Ast.JsxOpeningLikeElement).tagName);
        const fields = this.unseenFields();
        this.report('error', codes.libraryAny, at,
          `Cannot tell which fields "${tag}" reads on "${text}": it is given ${typenames.join(' | ')} data whole, and nothing beside it names a field ` +
            'where the compiler can see it (a field name written out, a function it follows), so only the fields the code names are fetched, ' +
            `and a field it shows would be missing at run time. ${keyPlace ? `Name the fields written out (for example ${this.keyExample(typenames)}), or hand it` : 'Hand it'} ` +
            (this.facts.isList(this.withoutNullish(rowsInside ? this.typeAt(rowsInside) : given))
              ? `plain rows of the fields it shows: ${rowsOperand}.map((${item}) => ({ ${fields.map((field) => `${field}: ${item}.${field}`).join(', ')} })).`
              : `a plain object of the fields it shows: { ${fields.map((field) => `${field}: ${text}.${field}`).join(', ')} }.`) +
            this.unseenNote(fields.join(), 'it shows or reads'),
          { recipe: 'plain-rows-for-the-library' });
      }
    }
    // Strings written in place that the library may read the rows by (`headerName: t('title')`, see `plainOther`), where
    // the element is not said whole above, and nothing that also holds functions said them.
    if (!whole) for (const each of listOther) if (each.seen && !opaque.some((other) => keyOf(other.value) === keyOf(each.value))) sayKeys(each);
    // The call's result asked for a value of the data by a string nothing ties to it (`formik.getFieldProps('text')` of
    // `useFormik({ initialValues: todo })`, see `keyedByString`): which field it gives back is not seen.
    if (call && node.kind === k.CallExpression && !this.reportedKeys.has(keyOf(input.expression))) {
      const asked = this.keyedByString(node as Ast.CallExpression);
      if (asked.length) {
        this.reportedKeys.add(keyOf(input.expression));
        const list = this.facts.isList(this.withoutNullish(given));
        const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
        const named = asked.flatMap((each) => each.keys).filter((key): key is string => key !== undefined)
          .map((key) => key.split('.')[0]!).filter((field) => typenames.some((typename) => !!this.schema.field(typename, field)));
        const fields = named.length ? [...new Set(named)] : this.unseenFields();
        const operand = list ? item : this.isPlainOperand(this.skipOuter(input.expression)) ? rowsText : `(${rowsText})`;
        const object = (list ? undefined : this.handedObject(input.expression, typenames, fields)) ?? `{ ${fields.map((field) => `${field}: ${operand}.${field}`).join(', ')} }`;
        // (The member and its arguments where what it is called on is not a name: `useFormik(...).getFieldProps('text')`.)
        const textOf = (member: Ast.CallExpression): string => {
          const callee = this.skipOuter(member.expression);
          if (callee.kind !== k.PropertyAccessExpression || this.skipOuter((callee as Ast.PropertyAccessExpression).expression).kind === k.Identifier) return this.shortText(member);
          return this.shortText(member).length > 60 || this.shortText(member).endsWith('...')
            ? `${(callee as Ast.PropertyAccessExpression).name.text}(${member.arguments.map((argument) => this.shortText(argument)).join(', ')})` : this.shortText(member);
        };
        const calls = asked.slice(0, 3).map((each) => `"${textOf(each.at)}"`).join(', ') + (asked.length > 3 ? ', ...' : '');
        this.report('error', codes.libraryAny, input.expression,
          `Cannot tell which fields "${callee}" reads on "${rowsText}": ${calls} ${asked.length > 1 ? 'ask' : 'asks'} its result for a value by a name ` +
            `typed string, which nothing ties to ${typenames.join(' | ')}, and ${asked.length > 1 ? 'get' : 'gets'} back the value of that name, so the ` +
            'compiler cannot see which field is read. Only the fields the code names are fetched, so a field it reads would be missing at run time. ' +
            `Hand it the fields it needs as ${list ? `plain rows: ${rowsOperand}.map((${item}) => (${object}))` : `a plain object: ${object}`}.${this.unseenNote(object)}`,
          {
            recipe: list ? 'map-to-fields' : 'hand-the-fields',
            related: asked.map((each) => this.host.locate(this.file, each.at.getStart(this.sourceFile), each.at.end, `asked by a name here: "${textOf(each.at)}"`)),
          });
      }
    }
    // A call or `new` of code out of sight given the data whole at a place of its own type parameter, with nothing in the
    // call that names a field or reads one, and a result that does not give the data back (`Papa.unparse(todos)`,
    // `utils.json_to_sheet(todos)`, `useForm({ values: todo })`): the library consumed the data where it may read any field.
    // (Not a call with a string at a name position that names no field: it names something, said above or the rows' own.)
    if (call && !curried && !names.size && !unfielded.size && !followedFunction && !unknown.length && !opaque.length && this.diagnostics.length === saidBefore &&
      (noKeys || this.consumedWhole(node as Ast.CallExpression, declared, own, tied, input, typenames))) {
      const list = this.facts.isList(this.withoutNullish(given));
      const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
      // (The paths the code names around the call, `fp.map('author.name')(todos)`, kept where they are: see `namedPaths`.)
      const named = this.namedPaths(node, input.expression, typenames);
      const fields = named.length ? named : this.unseenFields();
      const fix = list
        ? `${rowsOperand}.map((${item}) => ({ ${this.plainFields(typenames, item, fields).join(', ')} }))`
        : this.handedObject(input.expression, typenames, fields) ??
          `{ ${this.plainFields(typenames, this.isPlainOperand(this.skipOuter(input.expression)) ? rowsText : `(${rowsText})`, fields).join(', ')} }`;
      this.report('error', codes.libraryAny, input.expression,
        `Cannot tell which fields "${callee}" reads on "${rowsText}": it is given ${typenames.join(' | ')} data whole where its type takes any item, ` +
          'nothing in the call names a field or reads one where the compiler can see it, and what it returns does not give the data back, ' +
          'so only the fields the code names are fetched, and a field it reads would be missing at run time. ' +
          `Hand it the fields it needs as ${list ? 'plain rows' : 'a plain object'}: ${fix}.${this.unseenNote(fix)}`,
        { recipe: list ? 'map-to-fields' : 'hand-the-fields' });
      return true;
    }
    for (const [name, at] of names) {
      if (!outside(at)) continue;
      this.selectPath(targets, typenames, name.split('.'), input.expression, callee, at, writtenAt.get(name), certainKeys.has(name) ? item : undefined);
    }
    return true;
  }

  /**
   * For `libraryKeys`: the keys a call names that it writes, not reads: a name of what the call gives back (`owner` of
   * remeda's `addProp(todo, 'owner', viewer)`), or of another value it is given. Taken out of both: that the data has no
   * field of that name is no mistake. Where the data itself is what the call gives back there (`viewer`, also of ramda's
   * `assoc('author', viewer, todo)`), what is read of the result is read of two pieces of data, which no type ties to where
   * they came from: TACTIQL1352, with the object to write in place of the call. True when it said so.
   */
  private writtenKey(node: Ast.CallExpression, data: Ast.Node, item: Sync.Type, typenames: readonly string[], names: Map<string, Ast.Node>,
    unfielded: Map<string, Ast.Node>, callee: string): boolean {
    const { TypeFlags } = this.host.backend.sync;
    const within = (type: Sync.Type, path: readonly string[]): Sync.Type | undefined => {
      let at: Sync.Type | undefined = type;
      for (const name of path) {
        const holder: Sync.Type | undefined = at && this.withoutNullish(at);
        if (!holder || !(holder.flags & (TypeFlags.Object | TypeFlags.UnionOrIntersection)) || this.facts.isList(holder)) return undefined;
        at = this.facts.propertyType(holder, name);
      }
      return at;
    };
    const ofData = (type: Sync.Type | undefined) => !!type && this.facts.direct(this.withoutNullish(type)).some((typename) => typenames.includes(typename));
    const result = this.typeAt(node);
    const others = node.arguments.filter((argument) => argument.kind !== this.kind.SpreadElement && !(argument.pos <= data.pos && data.end <= argument.end));
    for (const name of [...names.keys(), ...unfielded.keys()]) {
      const path = name.split('.');
      const given = within(result, path);
      if (ofData(given) && !ofData(within(item, path))) {
        const base = others.find((argument) => this.facts.direct(this.withoutNullish(this.typeAt(argument))).length > 0);
        const written = path.length === 1 && /^[A-Za-z_$][\w$]*$/.test(name) ? `${name}: ${this.shortText(data)}` : undefined;
        const fix = base && written ? `, { ...${this.isPlainOperand(this.skipOuter(base)) ? this.shortText(base) : `(${this.shortText(base)})`}, ${written} }` : '';
        this.report('error', codes.libraryAny, data,
          `"${callee}" puts "${this.shortText(data)}" under "${name}" of what it gives back, and the compiler cannot tell which data a field read of that ` +
            `comes from, so it would be missing at run time. Write the object in place of the call${fix}: what is read of it is then followed.`,
          { recipe: 'write-the-object' });
        return true;
      }
      const fielded = typenames.some((typename) => !!this.schema.field(typename, path[0]!));
      if (!fielded && (within(result, path.slice(0, 1)) ?? others.map((argument) => within(this.typeAt(argument), path.slice(0, 1))).find((type) => !!type))) {
        unfielded.delete(name);
        names.delete(name);
      }
    }
    return false;
  }

  /**
   * For `libraryKeys`: data inside a value the code made (`Object.fromEntries(todos.map((t) => [t.id, { t }]))`, `[...map.values()]`,
   * a list a call made that a package types loosely) handed to a package call that is also given a path written out, at a
   * position where an overload of the call takes a key of what it is given (`map(rows, 't.text')`): where the compiler does
   * not follow the path through what holds the data, the field it reaches is not fetched, so it is said (TACTIQL1352), with
   * the path read in a function written in its place, or read here where the call takes no function there (`get`).
   */
  private unroutedHolder(node: CallLike, input: Input): boolean {
    const k = this.kind;
    if (node.kind !== k.CallExpression || input.name !== undefined || input.held || input.nested?.length) return false;
    const written = this.skipOuter(this.writtenValue(input.expression));
    // (A value written as a call or a list; or a `let` or a member of a value that holds the data, not a parameter's, which
    // its caller hands the data and is told of there.)
    const variable = written.kind === k.CallExpression || written.kind === k.ArrayLiteralExpression ? undefined : this.madeVariable(written);
    if (written.kind !== k.CallExpression && written.kind !== k.ArrayLiteralExpression && !variable) return false;
    // (Not what a call given the data made of it, `omitBy(todo, fn)`, but a box of it under keys, `Object.groupBy(todos, fn)`.)
    if (this.copiedFromData(written, this.withoutNullish(this.typeAt(input.expression)))) return false;
    const call = node as Ast.CallExpression;
    const callee = this.withoutNullish(this.typeAt(call.expression));
    const overloads = this.facts.callSignaturesOf(callee);
    const keyed = (index: number) => overloads.some((signature) => {
      const own = new Set<number>(signature.typeParameters ?? []);
      return own.size > 0 && index < signature.parameters.length && this.keyPosition(this.facts.parameterType(signature, index), own, 0);
    });
    const pathOf = (argument: Ast.Node): string | undefined => {
      const value = this.skipOuter(argument);
      if (value.kind === k.ArrayLiteralExpression) {
        const texts = (value as Ast.ArrayLiteralExpression).elements.map((each) => this.literalKey(each));
        return texts.length && texts.every((text) => text !== undefined) ? texts.join('.') : undefined;
      }
      return value.kind === k.StringLiteral || value.kind === k.NoSubstitutionTemplateLiteral ? (value as Ast.StringLiteral).text : undefined;
    };
    // (Or a path the program makes, a template or a string known when it runs, `prefix + '.text'`: said as written.)
    const madePath = (argument: Ast.Node): boolean => {
      const value = this.skipOuter(argument);
      if (value.kind === k.TemplateExpression) return true;
      return [k.Identifier, k.BinaryExpression, k.PropertyAccessExpression, k.ElementAccessExpression, k.CallExpression].includes(value.kind) &&
        this.unionMembers([this.withoutNullish(this.typeAt(value))]).every((member) => !!(member.flags & this.host.backend.sync.TypeFlags.StringLike));
    };
    const index = call.arguments.findIndex((argument, at) => at !== input.index && (pathOf(argument) !== undefined || madePath(argument)) && keyed(at));
    if (index < 0) return false;
    let item = this.withoutNullish(this.typeAt(input.expression));
    for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
    if (this.facts.direct(item).length) return false;
    const typenames = this.heldTypenames(this.withoutNullish(this.typeAt(input.expression)));
    if (!typenames.length) return false;
    const argument = call.arguments[index]!;
    if (this.reportedKeys.has(keyOf(argument))) return true;
    this.reportedKeys.add(keyOf(argument));
    const pathWritten = pathOf(argument);
    const access = pathWritten === undefined ? '.<path>' : pathText(pathWritten).split('.').map((segment) =>
      /^\d+$/.test(segment) ? `[${segment}]` : /^[A-Za-z_$][\w$]*$/.test(segment) ? `.${segment}` : `[${JSON.stringify(segment)}]`).join('');
    // (A function where an overload of the call takes one there, `map(rows, (item) => ...)`; else the path read here.)
    const takesFunction = overloads.some((signature) => index < signature.parameters.length &&
      this.unionMembers([this.withoutNullish(this.facts.parameterType(signature, index))]).some((member) => this.facts.callSignaturesOf(member).length > 0));
    const text = this.shortText(input.expression);
    const operand = this.skipOuter(input.expression);
    // A `let` the code sets again (`let state = { ... }; if (more) state = { ... }`): neither the path nor a read written in
    // its place is followed through what it holds; through a const set once, a conditional for the other value, both are.
    const writes = variable && !this.isConstName(variable.name) ? this.writesOf(variable.name) : [];
    if (variable && writes.length) {
      const name = this.text(variable.name);
      const later = writes.find((write) => write.kind === 'value');
      const initial = this.text(variable.initializer!).replace(/\s+/g, ' ');
      const set = later?.kind === 'value' ? this.text(later.node).replace(/\s+/g, ' ') : '<the value it is set to>';
      this.report('error', codes.libraryAny, argument,
        `Cannot tell which fields "${this.calleeText(node)}" reads on "${text}": it holds ${typenames.join(' or ')} data inside objects or lists the code made, ` +
          `in "${name}", a let the code sets again, and the compiler does not follow a path through what a let holds, so the field it reaches is ` +
          `not fetched and would be missing at run time. Set it once, in a const: const ${name} = <condition> ? ${set} : ${initial}. ` +
          `Write the condition it is set again under in place of <condition>${later ? '' : ', and the value it is set to'}.`,
        { recipe: 'const-set-once' });
      return true;
    }
    const fix = takesFunction ? `(item) => item${access}` : `${this.isPlainOperand(operand) || operand.kind === k.ArrayLiteralExpression ? text : `(${text})`}${access}`;
    this.report('error', codes.libraryAny, argument,
      `Cannot tell which fields "${this.calleeText(node)}" reads on "${text}": it holds ${typenames.join(' or ')} data inside objects or lists the code made, ` +
        `and the compiler does not follow the path ${pathWritten === undefined ? `"${this.shortText(argument)}"` : `'${pathWritten}'`} through them to it, so the field it reaches is not fetched and would be ` +
        `missing at run time. ${takesFunction ? `Read the path in a function written in place of the string: ${fix}` : `Read the path here, in place of the call: ${fix}`}` +
        `${pathWritten === undefined ? '. Write the path it names, a field at its end, in place of <path>' : ''}.`,
      { recipe: 'read-the-path-here' });
    return true;
  }

  /**
   * Whether a value is what a call given schema data made of it (`madeOfData`, `omitBy(todo, fn)`), which is read from the
   * data there: not a box of that data under keys (`Object.groupBy(todos, fn)`, see `keyedBox`), nor what a render hook
   * returns of the function it is given beside the data (`useMemo(() => ({ list: todos }), [todos])`).
   */
  protected copiedFromData(written: Ast.Node, type: Sync.Type): boolean {
    if (!this.madeOfData(written) || this.keyedBox(written, type)) return false;
    return !RENDER_HOOKS.has(this.hookName((written as Ast.CallExpression).expression) ?? '');
  }

  /**
   * Whether what a call given schema data made of it is a box of that data under keys (`Object.groupBy(todos, fn)`, typed
   * `Partial<Record<string, Todo[]>>`): an object, not a list, the data or a part of it, that holds the objects the call
   * was given (not their fields' values, `omitBy(todo, fn)`) at an index signature.
   */
  protected keyedBox(made: Ast.Node, type: Sync.Type): boolean {
    if (made.kind !== this.kind.CallExpression || !(type.flags & this.host.backend.sync.TypeFlags.Object) || this.facts.isList(type) ||
      this.facts.direct(type).length || this.partOfSchemaType(type).length) return false;
    const given = (made as Ast.CallExpression).arguments.flatMap((argument) => {
      let item = this.withoutNullish(this.typeAt(argument));
      for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
      return this.facts.direct(item);
    });
    return this.checker.getIndexInfosOfType(type).some((info) => {
      let item = this.withoutNullish(info.valueType);
      for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
      return this.facts.direct(item).some((typename) => given.includes(typename));
    });
  }

  /**
   * Whether a value is what a call given schema data itself made of it (`omitBy(todo, fn)`, `keyBy(todos, 'id')`): what is
   * read of it is followed from the data there, not as a holder the code made around the data.
   */
  protected madeOfData(written: Ast.Node): boolean {
    return written.kind === this.kind.CallExpression && (written as Ast.CallExpression).arguments.some((argument) => {
      let item = this.withoutNullish(this.typeAt(argument));
      for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
      if (this.facts.direct(item).length > 0) return true;
      // (Or data typed with some of its fields, a prop `Pick<Todo, 'author'>`: a value the code did not make here.)
      const value = this.skipOuter(this.writtenValue(argument));
      return value.kind !== this.kind.CallExpression && value.kind !== this.kind.ArrayLiteralExpression && value.kind !== this.kind.ObjectLiteralExpression &&
        value.kind !== this.kind.NewExpression && this.heldTypenames(item).length > 0;
    });
  }

  /**
   * For `libraryKeys`: whether a call may name a path that starts at the member `name` of an object handed to it: one
   * written out (`get({ row: todo }, 'row.text')`, `['row', 'text']`, `'0.row.text'`, `'row[0]'`), a template whose head
   * reaches it (`row.details.${key}`), or a string the compiler cannot read (`key + '.text'`, a parameter typed string),
   * which may name any. Then the paths are read through the object: each selects a field, leaves the data, or is said.
   */
  private pathsThrough(call: Ast.CallExpression, name: string): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const starts = (text: string) => pathText(text).split('.').find((segment) => !/^\d+$/.test(segment)) === name;
    const visit = (value: Ast.Node, depth: number): boolean => {
      const node = this.skipOuter(value);
      const text = this.literalKey(node);
      if (text !== undefined) return starts(text);
      if (node.kind === k.TemplateExpression) {
        const head = (node as Ast.TemplateExpression).head.text;
        const reached = pathText(head).split('.');
        return reached.length < 2 || starts(head);
      }
      if (depth > 2) return false;
      if (node.kind === k.ArrayLiteralExpression) return (node as Ast.ArrayLiteralExpression).elements.some((each) => visit(each, depth + 1));
      if (node.kind === k.ObjectLiteralExpression) {
        return (node as Ast.ObjectLiteralExpression).properties.some((property) =>
          property.kind === k.PropertyAssignment && visit((property as Ast.PropertyAssignment).initializer, depth + 1));
      }
      if (depth > 0 || (node.kind !== k.Identifier && node.kind !== k.BinaryExpression && node.kind !== k.PropertyAccessExpression &&
        node.kind !== k.ElementAccessExpression && node.kind !== k.CallExpression)) return false;
      // (A string known only when the program runs, or one of literals its type names.)
      const type = this.withoutNullish(this.typeAt(node));
      const members = this.unionMembers([type]);
      if (members.every((member) => member.isStringLiteralType())) return members.some((member) => starts((member as Sync.StringLiteralType).value));
      return !!(type.flags & TypeFlags.String);
    };
    return call.arguments.some((argument) => visit(argument, 0));
  }

  /**
   * For `libraryKeys`: the ways from a value the code made to the data of `typenames` it holds, a few members down, as
   * `heldWithin` finds the data (`[['row']]` for `{ row: todo }` and for `todos.map((todo) => ({ row: todo }))`).
   */
  /**
   * For `libraryKeys`: the ways through the type of a value the code made around the data to the data of `typenames`, a
   * few members down: a property by its name (`{ data: { list: Todo[] } }` is `[['data', 'list']]`), an index signature by
   * any name, `*` (`Partial<Record<string, Todo[]>>`, what `Object.groupBy` returns, is `[['*']]`), and a list's or a tuple's
   * items by nothing, as `toData` leaves digits out. Not through a function or a method: a path does not call one.
   */
  private typeRoutes(type: Sync.Type, typenames: readonly string[], depth = 0, path: readonly string[] = []): string[][] {
    const { TypeFlags, SymbolFlags } = this.host.backend.sync;
    const plain = this.withoutNullish(type);
    if (this.facts.direct(plain).some((typename) => typenames.includes(typename))) return [[...path]];
    if (depth > 4 || !this.heldTypenames(plain).some((typename) => typenames.includes(typename))) return [];
    if (plain.flags & TypeFlags.Union) return (plain as Sync.UnionOrIntersectionType).getTypes().flatMap((member) => this.typeRoutes(member, typenames, depth, path));
    if (!(plain.flags & TypeFlags.Object) || this.facts.direct(plain).length || this.facts.callSignaturesOf(plain).length) return [];
    if (this.facts.isList(plain)) return this.listItemTypes(plain).flatMap((item) => this.typeRoutes(item, typenames, depth + 1, path));
    const properties = this.facts.mayHold(this.checker.getPropertiesOfType(plain).filter((property) => !(property.flags & SymbolFlags.Method)));
    const types = this.facts.typesOfSymbols(properties);
    return [
      ...properties.flatMap((property, index) => this.typeRoutes(types[index]!, typenames, depth + 1, [...path, property.name])),
      ...this.checker.getIndexInfosOfType(plain).flatMap((info) => this.typeRoutes(info.valueType, typenames, depth + 1, [...path, '*'])),
    ];
  }

  /** For `libraryKeys`: whether a name or a member of one is a value whose members the compiler knows (`state.data.list`). */
  private knownMembers(expression: Ast.Node): boolean {
    const k = this.kind;
    const value = this.skipOuter(expression);
    if (value.kind !== k.PropertyAccessExpression && value.kind !== k.ElementAccessExpression && value.kind !== k.Identifier) return false;
    const made = this.resolve(expression);
    return !made.param && !!(made.members || made.lazy);
  }

  /**
   * For `unroutedHolder`: the variable a name, or a member of one, is, where the code made what it is declared with (`let
   * state = { data: { list: todos } }`, `state.data.list`): not a parameter, nor what is taken out of one (`const { todo } =
   * props`), whose caller hands the data and is told of it there.
   */
  private madeVariable(expression: Ast.Node): Ast.VariableDeclaration | undefined {
    const k = this.kind;
    let at = this.skipOuter(expression);
    while (at.kind === k.PropertyAccessExpression || at.kind === k.ElementAccessExpression) at = this.skipOuter((at as Ast.PropertyAccessExpression).expression);
    if (at.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(at);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile().fileName !== this.file) return undefined;
    const variable = declaration as Ast.VariableDeclaration;
    if (variable.name.kind !== k.Identifier || !variable.initializer) return undefined;
    const value = this.skipOuter(variable.initializer);
    return [k.ObjectLiteralExpression, k.ArrayLiteralExpression, k.CallExpression, k.NewExpression].includes(value.kind) ? variable : undefined;
  }

  /** Each way once (see `typeRoutes`, `heldRoutes`). */
  private uniqueRoutes(routes: readonly (readonly string[])[]): string[][] {
    const seen = new Map<string, string[]>();
    for (const route of routes) if (!seen.has(route.join('.'))) seen.set(route.join('.'), [...route]);
    return [...seen.values()];
  }

  private heldRoutes(value: Value, typenames: readonly string[], at: Ast.Node, depth = 0, path: readonly string[] = []): string[][] {
    const found: string[][] = this.compatible(value.targets, typenames).length ? [[...path]] : [];
    if (depth > 3) return found;
    for (const name of new Set([...(value.members?.keys() ?? []), ...(value.lazy?.keys() ?? [])])) {
      found.push(...this.heldRoutes(this.memberOf(value, name, at, undefined), typenames, at, depth + 1, [...path, name]));
    }
    return found;
  }

  /**
   * The arguments of a call of a library function that name keys its result leaves out: those at a parameter typed by a
   * type parameter that the declared result takes only as the keys `Omit` or `Exclude` remove (lodash's
   * `omit<T, K extends PropertyName[]>(object: T, ...paths: K): Pick<T, Exclude<keyof T, K[number]>>`, or `Omit<T, K>`). The
   * function copies what it is given without them, so it reads none of the fields they name. Read from the declaration's
   * syntax, the overload the checker resolved.
   */
  private leftOutArguments(call: Ast.CallExpression, declaration: Ast.Node): Ast.Node[] {
    const k = this.kind;
    const signature = declaration as Ast.SignatureDeclaration;
    const result = signature.type;
    if (!result || !signature.typeParameters?.length || !signature.parameters) return [];
    const typeNames = new Set(signature.typeParameters.map((parameter) => parameter.name.text));
    // The type parameters a type node names.
    const named = (node: Ast.Node, into: Set<string>): Set<string> => {
      if (node.kind === k.TypeReference) {
        const name = (node as Ast.TypeReferenceNode).typeName;
        if (name.kind === k.Identifier && typeNames.has((name as Ast.Identifier).text)) into.add((name as Ast.Identifier).text);
      }
      node.forEachChild((child) => { named(child, into); });
      return into;
    };
    // Where each type parameter is taken in the result: as the keys `Omit`/`Exclude` remove, or anywhere else.
    const removed = new Set<string>();
    const kept = new Set<string>();
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.TypeReference) {
        const reference = node as Ast.TypeReferenceNode;
        const name = reference.typeName.kind === k.Identifier ? (reference.typeName as Ast.Identifier).text : '';
        const args = reference.typeArguments ?? [];
        if ((name === 'Omit' || name === 'Exclude') && args.length === 2) {
          visit(args[0]!);
          named(args[1]!, removed);
          return;
        }
        if (typeNames.has(name)) kept.add(name);
      }
      node.forEachChild((child) => { visit(child); });
    };
    visit(result);
    const leftOut = new Set([...removed].filter((name) => !kept.has(name)));
    if (!leftOut.size) return [];
    const out: Ast.Node[] = [];
    signature.parameters.forEach((parameter, index) => {
      if (!parameter.type || ![...named(parameter.type, new Set())].some((name) => leftOut.has(name))) return;
      out.push(...(parameter.dotDotDotToken ? call.arguments.slice(index) : call.arguments.slice(index, index + 1)));
    });
    return out;
  }

  /**
   * Where the result of a call of code out of sight asks for a value by a string typed `string`, which nothing ties to what
   * the call was given, and gives back what it finds there (formik's `useFormik(...)`, whose `getFieldProps('text')` and
   * `getFieldMeta('text')` hand back the value at that name): a member of the result called with a string at a parameter
   * typed `string`, that returns an object with a property typed any or by its own type parameter (`FieldInputProps<any>`'s
   * `value`, `FieldMetaProps<Value>`'s): the value it found. A
   * member that takes a name and gives back no value of it (`setFieldValue('done', true)`, `getFieldHelpers`) is not one.
   * The result as the call gives it (`useFormik(...).getFieldProps('text')`), held in a const (`formik.getFieldProps`) or
   * destructured (`const { getFieldProps } = useFormik(...)`), its uses found in this module. Each member call, with the
   * strings it is given (undefined where one is not written out).
   */
  private keyedByString(call: Ast.CallExpression): { at: Ast.CallExpression; keys: (string | undefined)[] }[] {
    const k = this.kind;
    const TypeFlags = this.host.backend.sync.TypeFlags;
    const out: { at: Ast.CallExpression; keys: (string | undefined)[] }[] = [];
    const asks = (member: Ast.CallExpression, type: Sync.Type): void => {
      const keys: (string | undefined)[] = [];
      for (const signature of this.facts.callSignaturesOf(this.withoutNullish(type))) {
        const own = signature.typeParameters ?? [];
        const returned = this.withoutNullish(this.checker.getReturnTypeOfSignature(signature));
        const gives = this.checker.getPropertiesOfType(returned).some((property) =>
          this.unionMembers([this.checker.getTypeOfSymbol(property)]).some((each) => !!(each.flags & TypeFlags.Any) || own.includes(each.id)));
        if (!gives) continue;
        member.arguments.forEach((argument, index) => {
          if (argument.kind === k.SpreadElement) return;
          if (!this.unionMembers([this.facts.parameterType(signature, index)]).some((each) => !!(each.flags & TypeFlags.String))) return;
          if (!(this.typeAt(argument).flags & TypeFlags.StringLike)) return;
          keys.push(this.literalKey(this.skipOuter(argument)));
        });
      }
      if (keys.length) out.push({ at: member, keys });
    };
    const calledOn = (access: Ast.Node | undefined, object: Ast.Node): void => {
      if (access?.kind !== k.PropertyAccessExpression || !same((access as Ast.PropertyAccessExpression).expression, object)) return;
      const member = access.parent;
      if (member?.kind === k.CallExpression && same((member as Ast.CallExpression).expression, access)) asks(member as Ast.CallExpression, this.typeAt(access));
    };
    const usesOf = (binding: Ast.Node, use: (reference: Ast.Node) => void): void => {
      const symbol = this.checker.getSymbolAtLocation(binding);
      if (!symbol) return;
      for (const handle of this.referencesTo(symbol)) {
        const reference = handle.resolve();
        if (reference && !same(reference, binding)) use(reference);
      }
    };
    let outer: Ast.Node = call;
    while (outer.parent && (outer.parent.kind === k.ParenthesizedExpression || outer.parent.kind === k.NonNullExpression)) outer = outer.parent;
    const parent = outer.parent;
    calledOn(parent, outer);
    if (parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).initializer && same((parent as Ast.VariableDeclaration).initializer!, outer)) {
      const name = (parent as Ast.VariableDeclaration).name;
      if (name.kind === k.Identifier) usesOf(name, (reference) => calledOn(reference.parent, reference));
      else if (name.kind === k.ObjectBindingPattern) {
        for (const element of (name as Ast.ObjectBindingPattern).elements) {
          const binding = element.name;
          if (binding?.kind !== k.Identifier) continue;
          usesOf(binding, (reference) => {
            const member = reference.parent;
            if (member?.kind === k.CallExpression && same((member as Ast.CallExpression).expression, reference)) asks(member as Ast.CallExpression, this.typeAt(reference));
          });
        }
      }
    }
    return out;
  }
}
