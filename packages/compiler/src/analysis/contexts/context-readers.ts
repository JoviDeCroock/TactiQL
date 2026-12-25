/**
 * What the readers of a context read (`useContext`, a hook, a consumer element), selected on the value its provider is
 * given.
 */
import type { DataContext, Returned } from '../analysis-results.ts';
import type { CallLike, FnNode, Target, Value } from '../analysis-types.ts';
import { consumerName, memo } from '../analyze-functions.ts';
import { EMPTY, NOTHING_PASSED, REPORTED } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { createSelectionSet, type FragmentIR, type ProviderSite } from '../../ir.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { ContextShapes } from './context-shapes.ts';

export abstract class ContextReaders extends ContextShapes {
  /** The member path of the context's value each reader fragment reads at, joined. */
  private contextReaderPaths = new Map<FragmentIR, string>();
  /** Functions of this module with no fragments of their own that are the child of `<Ctx.Consumer>` elements, by key. */
  private consumerFunctions: Map<string, Ast.Node[]> | undefined;
  protected abstract saysNothing(type: Sync.Type): boolean;
  protected abstract looseContainer(type: Sync.Type): boolean;
  protected abstract withoutNull(type: Sync.Type): Sync.Type;
  /** Reading a property of a value that is not typed as schema data: a member of an object literal, a field of schema data typed structurally (`{ text: string }`, a rest element, a copy), or a deeper part of a plain props parameter (in `MemberTypes`). */
  protected abstract memberOf(base: Value, name: string, access: Ast.Node, receiver: Ast.Node | undefined): Value;
  /** Whether data read from targets a copy wrote a field of anew is other data than theirs, reported at `site` (in `PassedThrough`). */
  protected abstract writtenElsewhere(targets: readonly Target[], site: Ast.Node, entry: { name: string }, call: CallLike | undefined): boolean;

  /**
   * The fragment a read of a context reads its schema data at a member path through,
   * merged into the selection of every provider of the context, the way what a hook's
   * caller reads is merged into the hook's query.
   */
  protected contextFragment(node: Ast.Node, context: DataContext, path: readonly string[], on: string): FragmentIR | undefined {
    const base = this.contextBases().get(keyOf(node));
    if (!base) return undefined;
    const name = consumerName(base, path);
    let fragment = this.fragments.get(name);
    if (fragment && this.contextReaders.get(fragment) !== context.name) {
      this.report('error', codes.duplicateName, node,
        `The fragment for what this reads from ${context.name} is named "${name}", like another fragment of this module. Rename the function.`, { recipe: 'rename' });
      return undefined;
    }
    if (!fragment) {
      fragment = {
        kind: 'fragment',
        name,
        on,
        file: this.file,
        set: createSelectionSet(on),
        arguments: [],
        start: node.getStart(this.sourceFile),
        end: node.end,
        consumer: context.name,
      };
      this.fragments.set(name, fragment);
      this.consumers.set(fragment, context.name);
      this.contextReaders.set(fragment, context.name);
      this.readerStarts.set(fragment, { node, context: true });
      this.contextReaderPaths.set(fragment, path.join('.'));
      // Editing what this reads changes the queries of the providers.
      for (const file of this.host.contextProvidersOf(context.declaration)) if (file !== this.file) this.feeds.add(file);
    }
    return fragment;
  }

  /** Every read of a data context needs its reader fragments, read from or not: its providers spread them. */
  protected ensureContextReaders(calls: readonly CallLike[]): void {
    for (const node of calls) {
      const read = this.contextReadAt(node);
      if (!read?.context) continue;
      this.visitQueryReturns(read.context.shape, [], (path, on) => this.contextFragment(node, read.context!, path, on));
    }
  }

  private checkContextValue(element: CallLike): void {
    const k = this.kind;
    if (this.isCallLike(element)) {
      if (element.kind !== k.CallExpression || element.arguments.length < 2) return;
      const name = this.typeAt(element.expression).getSymbol()?.name;
      if (name !== 'createElement' && name !== 'h' && name !== 'jsx' && name !== 'jsxs' && name !== 'jsxDEV') return;
      const tag = element.arguments[0]!;
      if (tag.kind === k.StringLiteral || !this.isExternalCall(element)) return;
      const expected = this.facts.providerValue(this.typeAt(tag));
      if (expected) this.checkProviderValue(tag, expected, element.arguments[1]!, true);
      else {
        const fn = this.functionFromExpression(tag);
        if (fn?.body) this.checkErasedArgument(element, fn, element.arguments[1]!, 0);
      }
      return;
    }
    const tag = element.tagName;
    if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return;
    const properties = element.attributes.properties;
    const value = properties.findLastIndex((p) => p.kind === k.JsxAttribute && this.nameOfProperty((p as Ast.JsxAttribute).name) === 'value');
    if (value === -1 && !properties.some((p) => p.kind === k.JsxSpreadAttribute)) return;
    const named = tag.kind === k.PropertyAccessExpression && (tag as Ast.PropertyAccessExpression).name.text === 'Provider'
      ? (tag as Ast.PropertyAccessExpression).expression : tag;
    // An alias or a namespace import still has the context's type.
    const expected = this.facts.providerValue(this.typeAt(named)) ?? (named !== tag ? this.facts.providerValue(this.typeAt(tag)) : undefined);
    if (!expected) return;
    // A later value attribute overrides any value an earlier spread provided.
    for (let i = Math.max(0, value); i < properties.length; i++) {
      const attribute = properties[i]!;
      const spread = attribute.kind === k.JsxSpreadAttribute;
      if (!spread && i !== value) continue;
      const syntax = spread ? (attribute as Ast.JsxSpreadAttribute).expression : (attribute as Ast.JsxAttribute).initializer;
      if (!syntax) continue;
      const expression = syntax.kind === k.JsxExpression ? (syntax as Ast.JsxExpression).expression : syntax;
      if (expression) this.checkProviderValue(named, expected, expression, spread);
    }
  }

  private checkProviderValue(named: Ast.Node, expected: Sync.Type, expression: Ast.Node, props: boolean): void {
    const source = this.typeAt(this.memoized(expression));
    const given = props ? this.facts.propertyType(source, 'value') : source;
    if (!given) return;
    let lost = this.erasedDataPath(given, expected, () => props ? this.propertyValues(expression, 'value').values : [expression]);
    // `createContext<unknown>(null)`, `createContext<object | null>(null)`: its readers, in any module, cast the value and read
    // what they like, as of `any`. (A Map or Set of them too.)
    const values = props ? this.propertyValues(expression, 'value').values : [expression];
    const loose = lost === undefined && (this.saysNothing(expected) || this.looseContainer(this.withoutNull(expected))) &&
      values.some((value) => this.carriedAt(value).length || this.mayHoldSchema(value));
    if (loose) lost = '';
    if (lost === undefined) return;
    if (this.diagnostics.some((d) => d.severity === 'error' && d.start >= expression.pos && d.end <= expression.end)) return;
    const action = lost.includes('()') ? 'Provide the query data itself and read it from a typed context' :
      `Keep the query type in createContext, for example \`createContext<${this.checker.typeToString(this.withoutNullish(given))} | null>(null)\``;
    const as = loose ? this.checker.typeToString(this.withoutNull(expected)) : 'any';
    this.report('error', codes.typedAny, expression,
      `The context ${this.text(named)} types value${lost} as ${as}. Its readers can read fields the query does not fetch. ${action}, or pass the data as a typed prop.`,
      { recipe: 'type-context-value' });
  }

  /**
   * Spreads the reader fragments of a context, across the project, where each provider's
   * value comes from: query data, an object literal or `useMemo(() => ({ ... }), deps)`
   * holding it, a prop that is a fragment.
   */
  protected spreadContextReaders(calls: readonly CallLike[]): void {
    const k = this.kind;
    for (const node of calls) {
      this.checkContextValue(node);
      const named = this.providerNamed(node);
      const context = named && this.dataContext(named);
      if (!context) continue;
      const element = node as Ast.JsxOpeningElement;
      const properties = element.attributes.properties;
      const spread = properties.find((property) => property.kind === k.JsxSpreadAttribute);
      if (spread) {
        this.untracedProvider(spread, context, 'its props are spread, so the compiler cannot tell what its value is');
        continue;
      }
      const attribute = properties.find((property) =>
        property.kind === k.JsxAttribute && (property as Ast.JsxAttribute).name.kind === k.Identifier &&
        ((property as Ast.JsxAttribute).name as Ast.Identifier).text === 'value') as Ast.JsxAttribute | undefined;
      const initializer = attribute?.initializer;
      const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : initializer;
      // No value: the readers read `undefined`.
      if (!expression) continue;
      const source = this.memoized(expression);
      // A hook read of the context in the function that renders the provider sees the providers above it, never this one.
      const above = this.hookReadsAround(element, context);
      const readers = this.host.contextReadersOf(context.declaration).filter((reader) => reader.file !== this.file || !above.has(reader.base));
      const start = element.getStart(this.sourceFile);
      let inside: { provider: ProviderSite; fns: FnNode[] }[] | undefined;
      const walk = (items: readonly Returned[], value: Value, syntax: Ast.Node | undefined, path: readonly string[]) => {
        // `null`, `[]`, a string or a number (of a context typed `{ ... } | string`): nothing for the readers to read.
        if (syntax && (this.isNullish(syntax) || this.isEmptyArray(syntax) || this.primitiveOnly(this.skipOuter(syntax)))) return;
        for (const item of items) {
          if (item.kind === 'query') {
            if (!value.targets.length) {
              this.untracedProvider(syntax ?? source, context, value.why);
              continue;
            }
            // (`<C value={{ ...todo, author: other.author }}>`: what the readers read of the author is the other's.)
            if (this.writtenElsewhere(value.targets, syntax ?? source, { name: this.text(named) }, undefined)) continue;
            for (const target of value.targets) {
              // What a reader read of this context, provided again at the same place (`<C value={{ ...c, extra }}>`):
              // the same data on the way down, which every provider above already selects all readers' fields on.
              if (target.set === target.root.set && target.root.kind === 'fragment' && this.contextReaders.get(target.root) === context.name &&
                  this.contextReaderPaths.get(target.root) === path.join('.')) continue;
              // On the way from the query's start to the readers: the providers and writes around this one,
              // and a provider inside it around the reader's own element.
              const around = readers.length ? this.renderedAround(element, target.root) : undefined;
              for (const reader of readers) {
                const name = consumerName(reader.base, path);
                const key = `${reader.file}#${name}`;
                if (!target.set.spreads.has(key)) {
                  const providers = [...(around?.providers ?? []), ...(inside ??= this.providersInside(element)).filter((each) => each.fns.some((fn) =>
                    fn.getSourceFile().fileName === reader.file && reader.start !== undefined && fn.pos <= reader.start && reader.start < fn.end)).map((each) => each.provider)];
                  target.set.spreads.set(key, {
                    name, file: reader.file, cond: null, passed: NOTHING_PASSED, start, end: element.end,
                    ...(providers.length ? { providers } : {}), ...(around?.writes.length ? { writes: around.writes } : {}),
                  });
                }
              }
            }
          } else if (item.kind === 'object') {
            for (const [member, nested] of item.members) {
              // A member an object literal leaves out (an optional one): the readers read `undefined`.
              if (syntax && this.omits(syntax, member)) continue;
              const literal = syntax && this.literalMember(syntax, member);
              walk(nested, literal ? this.resolve(literal) : this.memberOf(value, member, syntax ?? source, undefined), literal, [...path, member]);
            }
          }
        }
      };
      walk(context.shape, this.resolve(source), source, []);
    }
  }

  /**
   * The providers inside a provider's element (`<Data value={x}><Size value={2}><Reader />
   * </Size></Data>`), each with the components rendered under it: a reader of `Data`
   * rendered there reads `Size` from it, not from where the query starts. Followed down
   * what renders: components written inside, what they render themselves (in any module),
   * and the providers a component puts around its `children` or an element handed to it
   * as a prop (`<FrenchLocale><Reader /></FrenchLocale>`), a few components deep.
   */
  private providersInside(element: Ast.Node): { provider: ProviderSite; fns: FnNode[] }[] {
    const k = this.kind;
    type Entry = { provider: ProviderSite; fns: FnNode[] };
    const out: Entry[] = [];
    const seen = new Set<string>();
    let budget = 64;
    const enter = (provider: ProviderSite): Entry => {
      const known = out.find((each) => each.provider.start === provider.start && each.provider.file === provider.file);
      if (known) return known;
      const entry = { provider, fns: [] };
      out.push(entry);
      return entry;
    };
    const visit = (node: Ast.Node, open: readonly Entry[], depth: number): void => {
      if (node.kind === k.FunctionDeclaration || node.kind === k.ClassDeclaration) return;
      if (node.kind !== k.JsxElement && node.kind !== k.JsxSelfClosingElement) {
        node.forEachChild((child) => visit(child, open, depth));
        return;
      }
      const opening = node.kind === k.JsxElement ? (node as Ast.JsxElement).openingElement : node as Ast.JsxSelfClosingElement;
      const children = node.kind === k.JsxElement ? (node as Ast.JsxElement).children : [];
      const provider = this.providedBy(opening);
      if (provider) {
        for (const attribute of opening.attributes.properties) visit(attribute, open, depth);
        const inner = node.kind === k.JsxElement ? [...open, enter(provider)] : open;
        for (const child of children) visit(child, inner, depth);
        return;
      }
      const fn = this.componentOf(opening);
      if (!fn) {
        opening.forEachChild((child) => visit(child, open, depth));
        for (const child of children) visit(child, open, depth);
        return;
      }
      for (const each of open) if (!each.fns.some((other) => same(other, fn))) each.fns.push(fn);
      const deeper = depth < 4 && budget > 0;
      // What it renders itself, under the same providers and any of its own.
      const key = `${keyOf(fn)}@${open.map((each) => `${each.provider.file ?? ''}:${each.provider.start}`).join(',')}`;
      if (deeper && fn.body && !seen.has(key)) {
        seen.add(key);
        budget--;
        visit(fn.body, open, depth + 1);
      }
      // What it is handed to render: inside the providers it puts around that prop.
      const around = (prop: string) => (deeper ? this.providersOfParameter(fn, 0, prop, depth + 1, []).map(enter) : []);
      for (const attribute of opening.attributes.properties) {
        const name = attribute.kind === k.JsxAttribute && (attribute as Ast.JsxAttribute).name.kind === k.Identifier
          ? ((attribute as Ast.JsxAttribute).name as Ast.Identifier).text : undefined;
        visit(attribute, name === undefined || name === 'key' || name === 'ref' ? open : [...open, ...around(name)], depth);
      }
      if (children.length) {
        const inner = [...open, ...around('children')];
        for (const child of children) visit(child, inner, depth);
      }
    };
    const parent = element.parent;
    if (parent?.kind === k.JsxElement) for (const child of (parent as Ast.JsxElement).children) visit(child, [], 0);
    return out.filter((each) => each.fns.length);
  }

  /** Base names of the reader fragments of `useContext(Ctx)`/`use(Ctx)` calls in the function a provider element is in. */
  private hookReadsAround(element: Ast.Node, context: DataContext): Set<string> {
    const owner = (node: Ast.Node): Ast.Node | undefined => {
      for (let parent = node.parent; parent; parent = parent.parent) if (this.isFnNode(parent)) return parent;
      return undefined;
    };
    const fn = owner(element);
    const bases = new Set<string>();
    if (!fn) return bases;
    for (const node of this.prepare().calls) {
      if (node.kind !== this.kind.CallExpression || owner(node) !== fn || this.contextReadAt(node)?.context !== context) continue;
      const base = this.contextBases().get(keyOf(node));
      if (base) bases.add(base);
    }
    return bases;
  }

  /**
   * The `<Ctx.Consumer>` elements a function is the child of: written in place (also as
   * a branch of `?:`, `&&`, `||`, `??`, or as the `children` attribute), or, for a
   * function with no fragments of its own, named by the child (see `consumerChild`).
   */
  protected consumerElementsOf(fn: FnNode): readonly Ast.Node[] {
    const k = this.kind;
    let node: Ast.Node = fn;
    for (;;) {
      const parent: Ast.Node = node.parent;
      if (parent.kind === k.ParenthesizedExpression || parent.kind === k.AsExpression || parent.kind === k.SatisfiesExpression || parent.kind === k.NonNullExpression) {
        node = parent;
      } else if (parent.kind === k.ConditionalExpression && (parent as Ast.ConditionalExpression).condition !== node) {
        node = parent;
      } else if (parent.kind === k.BinaryExpression && this.isChoice(parent as Ast.BinaryExpression) && ((parent as Ast.BinaryExpression).right === node ||
        (parent as Ast.BinaryExpression).operatorToken.kind !== k.AmpersandAmpersandToken)) {
        node = parent;
      } else break;
    }
    const opening = node.parent.kind === k.JsxExpression ? this.consumerOfChild(node.parent as Ast.JsxExpression) : undefined;
    if (opening) return [opening];
    return this.consumerFunctionMap().get(keyOf(fn)) ?? [];
  }

  /** `&&`, `||` or `??`: an operator whose value may be its right operand. */
  private isChoice(binary: Ast.BinaryExpression): boolean {
    const k = this.kind;
    const operator = binary.operatorToken.kind;
    return operator === k.AmpersandAmpersandToken || operator === k.BarBarToken || operator === k.QuestionQuestionToken;
  }

  /** The `<Ctx.Consumer>` opening element a JSX expression is the child (or `children` attribute) of. */
  private consumerOfChild(expression: Ast.JsxExpression): Ast.Node | undefined {
    const k = this.kind;
    const parent = expression.parent;
    let opening: Ast.Node | undefined;
    if (parent.kind === k.JsxElement) opening = (parent as Ast.JsxElement).openingElement;
    else if (parent.kind === k.JsxAttribute && this.attributeName(parent as Ast.JsxAttribute) === 'children') opening = parent.parent.parent;
    return opening && this.isConsumerElement(opening) ? opening : undefined;
  }

  private attributeName(attribute: Ast.JsxAttribute): string | undefined {
    return attribute.name.kind === this.kind.Identifier ? (attribute.name as Ast.Identifier).text : undefined;
  }

  /** `<Ctx.Consumer>`, by syntax (see `contextNamed`). */
  protected isConsumerElement(node: Ast.Node): boolean {
    const k = this.kind;
    return (node.kind === k.JsxOpeningElement || node.kind === k.JsxSelfClosingElement) && !!this.contextNamed(node);
  }

  /** What a `<Ctx.Consumer>` element is given as its function: its expression children and its `children` attribute. */
  private consumerChildren(opening: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement): Ast.Node[] {
    const k = this.kind;
    const out = this.jsxChildren(opening);
    for (const attribute of opening.attributes.properties) {
      if (attribute.kind !== k.JsxAttribute || this.attributeName(attribute as Ast.JsxAttribute) !== 'children') continue;
      const initializer = (attribute as Ast.JsxAttribute).initializer;
      const expression = initializer?.kind === k.JsxExpression ? (initializer as Ast.JsxExpression).expression : undefined;
      if (expression) out.push(expression);
    }
    return out;
  }

  /**
   * The functions the child of a `<Ctx.Consumer>` may be: a function declaration, a
   * `const` holding a function (also through `useCallback` and `useMemo`), an imported
   * one, through both branches of `?:`, `&&`, `||` and `??`. Function literals written
   * in place are read where they are (see `consumerElementsOf`). `unknown`: a part that
   * cannot be followed to the code of a function (a prop, what a call returns, an element
   * of an object picked at runtime).
   */
  private consumerChild(expression: Ast.Node, depth = 0): { fns: FnNode[]; unknown: Ast.Node | undefined } {
    const k = this.kind;
    const none = { fns: [] as FnNode[], unknown: undefined as Ast.Node | undefined };
    // `useMemo(() => (v) => ..., deps)`, also held in a `const`: the function it returns.
    const held = this.memoized(expression);
    const node = this.skipOuter(held);
    if (depth > 8) return { fns: [], unknown: node };
    if (this.isFunctionLiteral(node)) return held === expression ? none : { fns: [node], unknown: undefined };
    if (this.isNullish(node) || node.kind === k.FalseKeyword) return none;
    const both = (parts: readonly Ast.Node[]) => {
      const results = parts.map((part) => this.consumerChild(part, depth + 1));
      return { fns: results.flatMap((result) => result.fns), unknown: results.find((result) => result.unknown)?.unknown };
    };
    if (node.kind === k.ConditionalExpression) return both([(node as Ast.ConditionalExpression).whenTrue, (node as Ast.ConditionalExpression).whenFalse]);
    if (node.kind === k.BinaryExpression && this.isChoice(node as Ast.BinaryExpression)) {
      const binary = node as Ast.BinaryExpression;
      return binary.operatorToken.kind === k.AmpersandAmpersandToken ? both([binary.right]) : both([binary.left, binary.right]);
    }
    if (node.kind === k.Identifier && (node as Ast.Identifier).text === 'undefined') return none;
    const fn = node.kind === k.Identifier || node.kind === k.PropertyAccessExpression || node.kind === k.CallExpression ? this.functionFromExpression(node) : undefined;
    if (!fn) return { fns: [], unknown: node };
    return { fns: [fn], unknown: undefined };
  }

  /** Functions of this module with no fragments of their own that a `<Ctx.Consumer>` of it names as its child. */
  private consumerFunctionMap(): ReadonlyMap<string, Ast.Node[]> {
    if (this.consumerFunctions) return this.consumerFunctions;
    const map = new Map<string, Ast.Node[]>();
    this.consumerFunctions = map;
    for (const node of this.prepare().calls) {
      if (!this.isConsumerElement(node) || !this.contextReadAt(node)?.context) continue;
      for (const child of this.consumerChildren(node as Ast.JsxOpeningElement)) {
        for (const fn of this.consumerChild(child).fns) {
          if (fn.getSourceFile().fileName !== this.file || this.entryOf(fn)) continue;
          const key = keyOf(fn);
          map.set(key, [...(map.get(key) ?? []), node]);
        }
      }
    }
    return map;
  }

  /**
   * A `<Ctx.Consumer>` whose child names a function with fragments of its own: they are
   * spread on what the context holds, so its readers' fields reach every provider. A
   * child that cannot be followed to a function is TACTIQL1139: what it reads would be in
   * no query.
   */
  protected spreadConsumerChild(opening: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement, context: DataContext): void {
    const value = memo(() => this.contextRead(opening) ?? EMPTY);
    const consumer = this.text(opening.tagName);
    for (const child of this.consumerChildren(opening)) {
      const { fns, unknown } = this.consumerChild(child);
      if (unknown) {
        this.report('error', codes.contextData, unknown,
          `The child of <${consumer}> is "${this.text(unknown)}", which the compiler cannot follow to the code of a function, so what it ` +
          `reads from ${context.name} would be in no query. Write the function in place (<${consumer}>{(value) => ...}</${consumer}>), ` +
          `name one declared in the project, or read the context with useContext(${context.name}) in a component.`, { recipe: 'write-consumer-function' });
        continue;
      }
      for (const fn of fns) {
        const entry = this.host.entryFor(fn);
        if (!entry) continue; // Read where it is (see `consumerElementsOf`), or given no schema data.
        for (const slot of entry.slots) {
          if (slot.index !== 0) continue;
          let member = value();
          for (const name of slot.path) member = this.memberOf(member, name, child, undefined);
          if (member.targets.length) this.addSpread(member.targets, slot, entry, child, undefined);
        }
      }
    }
  }

  /** TACTIQL1139 at a provider whose value the compiler cannot follow. */
  private untracedProvider(node: Ast.Node, context: DataContext, why: string | undefined): void {
    if (why === REPORTED) return;
    this.report('error', codes.contextData, node,
      `This provider of ${context.name} gives its readers schema data the compiler cannot follow${why ? `: ${why}` : ''}. What every reader ` +
      `of ${context.name} reads is added to the query its provider's value comes from, so provide query data (value={query.viewer}), ` +
      'an object literal or useMemo(() => ({ ... }), deps) holding it, or a prop that is a fragment.', { recipe: 'provide-query-data' });
  }

  /**
   * `useMemo(() => value, deps)`: the value it computes (the provider re-provides it when
   * it changes), also through a `const` that holds it.
   */
  protected memoized(expression: Ast.Node): Ast.Node {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind === k.Identifier) {
      const declaration = this.declarationOf(node);
      const variable = declaration?.kind === k.VariableDeclaration ? declaration as Ast.VariableDeclaration : undefined;
      if (variable?.initializer && variable.name.kind === k.Identifier && this.isConstName(variable.name) && variable.getSourceFile().fileName === this.file) {
        const held = this.memoized(variable.initializer);
        if (held !== variable.initializer) return held;
      }
      return expression;
    }
    if (node.kind !== k.CallExpression || this.hookName((node as Ast.CallExpression).expression) !== 'useMemo') return expression;
    const fn = (node as Ast.CallExpression).arguments[0];
    if (!fn || !this.isFunctionLiteral(this.skipOuter(fn))) return expression;
    const body = (this.skipOuter(fn) as FnNode).body;
    if (!body) return expression;
    if (body.kind !== k.Block) return body;
    const statements = (body as Ast.Block).statements;
    const last = statements.length === 1 && statements[0]!.kind === k.ReturnStatement ? (statements[0] as Ast.ReturnStatement).expression : undefined;
    return last ?? expression;
  }

  protected isNullish(node: Ast.Node): boolean {
    const k = this.kind;
    const value = this.skipOuter(node);
    return value.kind === k.NullKeyword || (value.kind === k.Identifier && (value as Ast.Identifier).text === 'undefined') ||
      value.kind === k.VoidExpression;
  }

  /** Whether an object literal, without spreads, has no member of a name. */
  private omits(node: Ast.Node, name: string): boolean {
    const k = this.kind;
    const literal = this.skipOuter(node);
    if (literal.kind !== k.ObjectLiteralExpression) return false;
    return (literal as Ast.ObjectLiteralExpression).properties.every((property) =>
      property.kind !== k.SpreadAssignment && property.name !== undefined && this.nameOfProperty(property.name) !== undefined &&
      this.nameOfProperty(property.name) !== name);
  }

  /** An array literal with no elements, or `Array<Todo>()`, `new Array<Todo>()`. */
  protected isEmptyArray(node: Ast.Node): boolean {
    const k = this.kind;
    const made = this.skipOuter(node);
    if (made.kind === k.ArrayLiteralExpression) return !(made as Ast.ArrayLiteralExpression).elements.length;
    return (made.kind === k.CallExpression || made.kind === k.NewExpression) && !(made as Ast.CallExpression).arguments?.length &&
      this.isGlobalObject(this.skipOuter((made as Ast.CallExpression).expression), 'Array');
  }

  /** What a property of an object literal is written as, when it is written once and no spread can replace it. */
  protected literalMember(node: Ast.Node, name: string): Ast.Node | undefined {
    const k = this.kind;
    const literal = this.skipOuter(node);
    if (literal.kind !== k.ObjectLiteralExpression) return undefined;
    let found: Ast.Node | undefined;
    for (const property of (literal as Ast.ObjectLiteralExpression).properties) {
      if (property.kind === k.SpreadAssignment) found = undefined;
      else if (this.nameOfProperty((property as Ast.PropertyAssignment).name) === name) {
        found = property.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name
          : property.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer
          : undefined;
      }
    }
    return found;
  }
}
