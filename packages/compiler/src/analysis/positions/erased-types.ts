/**
 * Arguments whose type does not say the data is in them, getters among them, and what is reported there.
 */
import type { Lost } from '../analysis-results.ts';
import type { CallLike, FnNode, GetterReader, SinkContext } from '../analysis-types.ts';
import { CALLED, ELEMENT } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { UntypedCalls, type Origin, type Origins } from './untyped-calls.ts';

/** Project origins only when a later unknown needs them. A list's
 * items have the same member paths in a function's return summary. */
function originsAt(values: Origins | undefined, key: string, project: (value: Ast.Node) => readonly Origin[]): Origins | undefined {
  return values && (() => values().flatMap((value): readonly Origin[] => {
    if (!('fromQuery' in value)) return project(value);
    if (key === ELEMENT) return [value];
    return value.fromQuery[0] === key ? [{ fromQuery: value.fromQuery.slice(1) }] : [];
  }));
}

export abstract class ErasedTypes extends UntypedCalls {
  /** Calls handing a function a possible getter of query data, with the body it may read the data in. */
  readonly getterReaders: GetterReader[] = [];
  /** For `followHanded`: a row that is no schema object or list but holds one in its members (an object, a tuple) (in `HandedFunctions`). */
  protected abstract holdsInMembers(type: Sync.Type): boolean;
  /** The items a spread argument hands on, in order, where the compiler can read them: a list written in place (`f(...[todos, 'text'])`, spreads of such lists inside), or a `const` of this module holding one that no code writes (`const args = [todos, 'text'] as const`). Undefined for anything else (in `ReturnedItems`). */
  protected abstract spreadItems(expression: Ast.Node, depth?: number): Ast.Node[] | undefined;
  /** Query data in a value the checker types loosely (in `LoosePlaces`). */
  protected abstract looseData(expression: Ast.Node): readonly string[];
  /** A place whose type names none of the fields it holds (in `LoosePlaces`). */
  protected abstract looselyTyped(type: Sync.Type, depth?: number): boolean;
  /** `read` and `field` record the read it loses for `tactiql why` (in `UntracedReasons`). */
  protected abstract untraceable(node: Ast.Node, why?: string, read?: Ast.Node, field?: string, lost?: Lost): void;

  /**
   * Where the declared type of a context or parameter replaces query data with
   * any. Compare corresponding members: a scalar under any loses no fields, and
   * a typed sibling does not account for a second, untyped copy of the data.
   */
  protected erasedDataPath(
    provided: Sync.Type,
    declared: Sync.Type,
    values: Origins | undefined,
    overwritten?: ReadonlySet<string>,
    seen = new Set<string>(),
    outer: readonly number[] = [],
    typeOnly = false,
  ): string | undefined {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    if (provided.id === declared.id) return undefined;
    // The checker has forgotten an unknown's origin. Look back through the
    // values at this member before ruling out an object passed as unknown.
    if (provided.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive) && declared.flags & TypeFlags.Any) {
      // An unknown whose origin matters rules out a type-only answer. Two
      // factories with the same type can return different values here.
      if (typeOnly && values) return '';
      for (const value of values?.() ?? []) {
        if ('fromQuery' in value) return '';
        if (this.carriedAt(value).length || this.looseData(value).length) return '';
        // The unknown can hide the whole container (including a function).
        // Recover the type before its cast or annotation and compare again.
        const inner = this.skipOuter(value);
        const variable = inner.kind === this.kind.Identifier ? this.declarationOf(inner) : undefined;
        if (variable && variable.getSourceFile().fileName !== this.file &&
          this.getterOrigins(value).some((item) => 'fromQuery' in item)) return CALLED;
        const initial = variable?.getSourceFile().fileName === this.file && variable.kind === this.kind.VariableDeclaration
          ? (variable as Ast.VariableDeclaration).initializer : undefined;
        const source = initial ?? inner;
        const key = 'value:' + keyOf(source);
        if (seen.has(key)) continue;
        seen.add(key);
        const lost = this.erasedDataPath(this.typeAt(source), declared, () => [source], undefined, seen, outer);
        if (lost !== undefined) return lost;
      }
      return undefined;
    }
    const target = this.withoutNullish(this.constraintOf(declared));
    const erased = !!(target.flags & TypeFlags.Any);
    if (!erased && !(target.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return undefined;
    // At a function type without any properties, only the return value can
    // expose a field. Follow non-scalar results below the recursion guard.
    const callable = !erased && !(target.flags & TypeFlags.Union) && this.facts.callSignaturesOf(target).length > 0;
    if (callable && !this.checker.getPropertiesOfType(target).length && !this.checker.getIndexInfosOfType(target).length) {
      if (this.scalarResults(target)) return undefined;
      const returns = this.facts.callSignaturesOf(target).map((s) => this.checker.getReturnTypeOfSignature(s));
      if (this.facts.callSignaturesOf(provided).every((s) => {
        const from = this.checker.getReturnTypeOfSignature(s);
        return returns.every((to) => from.id === to.id);
      })) return undefined;
    }
    const source = this.constraintOf(this.withoutNullish(provided));
    if (source.id === target.id || !(source.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return undefined;
    const key = `${source.id}:${target.id}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    let enclosing = outer;
    const below = (from: Sync.Type, to: Sync.Type, step: string, origins?: Origins): string | undefined => {
      const lost = this.erasedDataPath(from, to, origins, step ? undefined : overwritten, seen, enclosing, typeOnly);
      return lost === undefined ? undefined : step + lost;
    };
    if (source.flags & TypeFlags.Union || target.flags & TypeFlags.Union) {
      for (const from of this.unionMembers([source])) for (const to of this.unionMembers([target])) {
        const lost = below(from, to, '', values);
        if (lost !== undefined) return lost;
      }
      return undefined;
    }
    // A tuple's number index is the union of every position. In [Todo, any] it
    // would put a Todo in the untyped slot even when that slot holds a string.
    if (!erased && this.checker.isTupleType(source) && this.checker.isTupleType(target)) {
      const items = this.facts.typeArguments(source);
      const slots = this.facts.typeArguments(target);
      if (items.length === slots.length) {
        for (const [i, item] of items.entries()) {
          const origins = originsAt(values, String(i), (value) => this.spreadItems(value)?.slice(i, i + 1) ?? []);
          const lost = below(item, slots[i]!, `[${i}]`, origins);
          if (lost !== undefined) return lost;
        }
        return undefined;
      }
    }
    // An api no value in sight is behind, that a package's class only names in its types (a router typed with its
    // context, `RootRoute<..., { api: Api }>`): what its fields return is no data the class holds.
    if (this.facts.isApi(source) && !typeOnly && !values?.().length) return undefined;
    if (this.facts.carried(source).length && (erased || this.anyStands(target, source))) return '';
    if (!erased && this.facts.direct(target).length) return undefined;
    if (this.facts.isList(source)) {
      if (typeOnly && this.checker.isTupleType(source)) return '';
      const item = this.checker.getIndexTypeOfType(source, IndexKind.Number);
      const as = erased ? target : this.checker.getIndexTypeOfType(target, IndexKind.Number);
      const origins = originsAt(values, ELEMENT, (value) => this.propertyValues(value, ELEMENT).values);
      return item && as ? below(item, as, '[]', origins) : undefined;
    }
    // Promise<T> and Map<K, V> carry their arguments. Following every method of
    // the library instead walks the DOM and an infinite chain of then() results.
    // A recursive generic in the project can also grow a new type at every turn
    // (Tree<T> has a next: Tree<T[]>). On re-entry check its arguments.
    const alias = source.getAliasSymbol();
    const symbol = alias ?? source.getSymbol();
    const parameters = alias ? source.getAliasTypeArguments() : this.facts.typeArguments(source);
    const library = symbol && this.libraryType(symbol);
    if (symbol && (library || (parameters.length && outer.includes(symbol.id)))) {
      const into = target.getAliasSymbol() ? target.getAliasTypeArguments() : this.facts.typeArguments(target);
      for (const [i, parameter] of parameters.entries()) {
        const as = erased ? target : into[i];
        // A promise carries the same query origin through await.
        const lost = as && below(parameter, as, '', source.getSymbol()?.name === 'Promise' ? values : undefined);
        if (lost !== undefined) return lost;
      }
      // A function returned by bind with leading arguments has a signature
      // from the standard library. Its result still belongs to the project.
      if (!library || outer.includes(symbol.id) || !(erased || callable)) return undefined;
    }
    if (symbol && (parameters.length || library)) enclosing = [...outer, symbol.id];
    // A callback hands the data back to its caller.
    if (erased || callable) for (const signature of this.facts.callSignaturesOf(source)) {
      const result = this.checker.getReturnTypeOfSignature(signature);
      const returns = erased ? [target] : this.facts.callSignaturesOf(target).map((s) => this.checker.getReturnTypeOfSignature(s));
      for (const to of returns) {
        const origins = originsAt(values, CALLED, (value) => this.getterOrigins(value));
        const lost = below(result, to, CALLED, origins);
        if (lost !== undefined) return lost;
      }
    }
    if (library) return undefined;
    const [properties, indexes] = this.facts.recordMembers(source);
    for (const index of indexes) {
      const into = erased ? [target] : this.checker.getIndexInfosOfType(target).map((info) => info.valueType);
      for (const to of into) {
        const lost = below(index.valueType, to, '[key]');
        if (lost !== undefined) return lost;
      }
    }
    let members = properties;
    // Narrowing a large object such as globalThis to one property cannot
    // expose any of the other members through the new type.
    if (!erased && members.length > 16 && !this.checker.getIndexInfosOfType(target).length) {
      const visible = new Set(this.checker.getPropertiesOfType(target).map((member) => member.name));
      members = members.filter((member) => visible.has(member.name));
    }
    if (!members.length) return undefined;
    const fields = this.facts.typesOfSymbols(members);
    for (const [i, member] of members.entries()) {
      if (overwritten?.has(member.name)) continue;
      const field = fields[i]!;
      if (field.flags & TypeFlags.Any || this.primitiveType(field)) continue;
      const to = erased ? target : this.facts.propertyType(target, member.name) ?? this.checker.getIndexTypeOfType(target, IndexKind.String);
      if (!to) continue;
      const origins = originsAt(values, member.name, (value) => this.propertyValues(value, member.name).values);
      const lost = below(field, to, '.' + member.name, origins);
      if (lost !== undefined) return lost;
    }
    return undefined;
  }

  /** A query returned by a getter, including one it calls in another module.
   * Keep local returns too: a value from the enclosing scope need not be
   * part of the getter's own operation. */
  private getterOrigins(value: Ast.Node): Origin[] {
    const out: Origin[] = [];
    const found = this.functionsCalled(this.boundOf(value)?.fn ?? value);
    // A function forwarding a parameter to an untyped reader can hide
    // the same query data as a caller passing the getter itself.
    const getters = [...found.fns];
    for (const param of found.params) getters.push(...this.host.bindersOf(param.fn, param.index, param.path, true).fns);
    for (const fn of getters) {
      if (!fn.body) continue;
      const file = fn.getSourceFile().fileName;
      if (isExternalPath(file)) continue;
      if (file === this.file) out.push(...this.returnsOf(fn));
      this.visitQueryReturns(this.host.summaryFor(fn), [], (fromQuery) => out.push({ fromQuery }));
    }
    return out;
  }

  /** A later named property replaces that member of an earlier spread. */
  private overwrittenKeys(expression: Ast.Node): Set<string> | undefined {
    const k = this.kind;
    const spread = expression.parent;
    if (!spread || (spread.kind !== k.JsxSpreadAttribute && spread.kind !== k.SpreadAssignment)) return;
    const after = new Set<string>();
    for (const item of (spread.parent as Ast.JsxAttributes | Ast.ObjectLiteralExpression).properties) {
      if (item.pos < spread.end || item.kind === k.JsxSpreadAttribute || item.kind === k.SpreadAssignment) continue;
      const name = this.nameOfProperty((item as Ast.PropertyAssignment).name);
      if (name !== undefined) after.add(name);
    }
    return after;
  }

  /** A primitive or an unconstrained T exposes no untyped fields to the function body. */
  private scalarResults(type: Sync.Type): boolean {
    return this.facts.callSignaturesOf(type).every((s) => {
      const result = this.constraintOf(this.checker.getReturnTypeOfSignature(s));
      return result.isTypeParameter() || this.primitiveType(result);
    });
  }

  /** A callback can return data to the callee without taking any data itself.
   * There is then no parameter fragment to link the caller to a failed read. */
  protected noteGetterReader(node: CallLike, fn: FnNode, declared: Sync.Type, input?: GetterReader['inputs'][number]): void {
    if (!fn.body) return;
    const file = fn.getSourceFile().fileName;
    const last = this.getterReaders.at(-1);
    if (last && last.site === node.pos && last.start === fn.body.pos && last.file === file) {
      if (input) last.inputs.push(input);
      return;
    }
    const type = this.withoutNullish(this.constraintOf(declared));
    const { TypeFlags } = this.host.backend.sync;
    if (!(type.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union))) return;
    // The body already checks the actual reads. A non-scalar result is enough
    // to visit it, without expanding the result types of every client method.
    if (!this.facts.callSignaturesOf(type).some((s) => !this.primitiveType(this.checker.getReturnTypeOfSignature(s)))) return;
    this.getterReaders.push({ file, site: node.pos, start: fn.body.pos, end: fn.body.end, inputs: input ? [input] : [] });
  }

  /** A direct schema argument is handled by its fragment. A scalar has no fields to lose. */
  protected mayEraseInput(parameter: Ast.ParameterDeclaration, expression: Ast.Node): boolean {
    return this.isFunctionLiteral(expression) ||
      (!!parameter.dotDotDotToken || !this.carriedAt(expression).length) && !this.primitiveType(this.typeAt(expression));
  }

  /**
   * A callback's result or a member of an object can carry query data even
   * when the input itself has no fragment slot. Check it against the type
   * the function's body sees, also for an indirect call or an element.
   */
  protected checkErasedArgument(node: CallLike, fn: FnNode, expression: Ast.Node, index: number, prop?: string, item?: Sync.Type): void {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    const last = fn.parameters.length - 1;
    const parameter = fn.parameters[Math.min(index, last)];
    if (!parameter || index > last && !parameter.dotDotDotToken) return;
    if (!item && !this.mayEraseInput(parameter, expression)) return;
    let own = this.withoutNullish(this.constraintOf(this.typeAt(parameter)));
    if (parameter.dotDotDotToken) {
      // The first slots of a rest tuple can have different types. Looking at
      // their union would also put the typed arguments into an untyped slot.
      const slot = this.checker.isTupleType(own) ? this.facts.propertyType(own, String(index - last)) : undefined;
      own = slot ?? this.checker.getIndexTypeOfType(own, IndexKind.Number) ?? own;
    }
    const target = prop === undefined || own.flags & TypeFlags.Any ? own : this.facts.propertyType(own, prop);
    if (target && target.flags & (TypeFlags.Unknown | TypeFlags.NonPrimitive)) this.noteGetterReader(node, fn, item ?? this.typeAt(expression), { expression, index, name: prop });
    if (!target || !(target.flags & (TypeFlags.Any | TypeFlags.Object | TypeFlags.Union | TypeFlags.Intersection))) return;
    // Many callbacks return a scalar or the parameter's own T. Rule those out
    // once at the parameter before asking for the type of each arrow.
    if (this.isFunctionLiteral(expression) && target.flags & TypeFlags.Object && this.scalarResults(target)) return;
    const given = item ?? this.typeAt(expression);
    if (!(given.flags & (TypeFlags.Object | TypeFlags.Intersection | TypeFlags.Union | TypeFlags.Unknown | TypeFlags.NonPrimitive))) return;
    this.noteGetterReader(node, fn, target, { expression, index, name: prop });
    // A spread in JSX, createElement, .call or .apply can pass an entire
    // props object here instead of one input per property.
    if (prop === undefined && (!this.isCallLike(node) || node.arguments?.[index] !== expression) &&
        target.flags & TypeFlags.Object && !this.facts.callSignaturesOf(target).length && !this.facts.isList(target)) {
      const members = this.checker.getPropertiesOfType(target);
      this.facts.prefetchCallbacks(target, members);
      for (const member of members) {
        const type = this.facts.propertyType(target, member.name);
        if (type) this.noteGetterReader(node, fn, type, { expression, index, name: prop });
      }
    }
    const lost = this.erasedDataPath(given, target, () => [expression], this.overwrittenKeys(expression));
    if (lost === undefined) return;
    if (this.diagnostics.some((d) => d.severity === 'error' && (
      d.start >= expression.pos && d.end <= expression.end ||
      parameter.getSourceFile().fileName === this.file && d.start >= parameter.pos && d.end <= parameter.end
    ))) return;
    const callee = this.isCallLike(node) ? this.functionName(fn) ?? this.shortText(node.expression) : '<' + this.shortText(node.tagName) + '>';
    const where = prop ?? (parameter.name.kind === this.kind.Identifier ? this.foreignText(parameter.name) : 'props');
    const returned = lost.includes('()');
    let action = returned ? 'Read the needed fields in the callback and return those, or pass the data as a typed prop.' :
      'Use the generated type for the data, or pass only the fields needed.';
    // A rest parameter's items typed with the generated type are not followed either (TACTIQL1001): the list as one parameter is.
    const call = this.isCallLike(node) && node.kind === this.kind.CallExpression ? node as Ast.CallExpression : undefined;
    if (!returned && prop === undefined && parameter.dotDotDotToken && parameter.name.kind === this.kind.Identifier && call && fn.getSourceFile() === this.sourceFile) {
      const items = call.arguments.slice(last);
      if (items.length && !items.some((item) => item.kind === this.kind.SpreadElement)) {
        const types = [...new Set(items.map((item) => this.checker.typeToString(this.typeAt(item))))];
        const list = `readonly ${types.length > 1 ? `(${types.join(' | ')})` : types[0]}[]`;
        const name = this.text(parameter.name);
        const head = call.arguments.slice(0, last).map((argument) => this.text(argument));
        action = `Take the list as one parameter typed with the generated type, (${name}: ${list}) in place of (${this.text(parameter)}), and pass a list where ` +
          `it is called: ${this.text(call.expression)}(${[...head, `[${items.map((item) => this.text(item)).join(', ')}]`].join(', ')}) in place of ${this.text(call)}` +
          `${this.importNote(types.join(' | '), this.file)}.`;
      }
    }
    this.report('error', codes.typedAny, expression,
      `"${callee}" receives query data at "${where}${lost}" typed any. Reads there cannot be followed back to the query. ${action}`,
      { recipe: returned ? 'return-read-fields' : 'type-parameter' });
  }

  /**
   * Schema data handed to a function or component of the project, with a body, at a place the checker types any
   * (TACTIQL1160): a parameter written `any`, one with no type (implicit any), one whose type does not resolve (the error
   * type), or the member of its type a prop or property lands in (`props: { todo: any }`). A JSX element is a call of
   * its component: an attribute, a child or a property of a spread lands in its props (`prop`). Reported at the annotation
   * in this module (the parameter's name where it has none), else at what is passed with the annotation as related.
   * `carried`: the caller knows the expression holds schema data (a property of a spread, whose object is handed).
   */
  protected anyParameter(context: SinkContext, index: number, expression: Ast.Node, options: { prop?: string; carried?: boolean } = {}): boolean {
    const k = this.kind;
    const { TypeFlags } = this.host.backend.sync;
    const tagged = (context.node as Ast.Node).kind === k.TaggedTemplateExpression ? context.node as unknown as Ast.TaggedTemplateExpression : undefined;
    if (tagged && !context.fn) return false;
    let declaration = context.fn;
    if (!declaration) {
      const signature = this.signatureOf(context.node);
      if (this.checker.isUnknownSignature(signature) || !signature.declaration || isExternalPath(signature.declaration.path)) return false;
      if (signature.declaration.path === this.host.generatedPath) return false;
      declaration = signature.declaration.resolve() as FnNode | undefined;
    }
    if (!declaration || !declaration.body || !declaration.parameters) return false;
    const parameter = declaration.parameters[index];
    if (!parameter || parameter.dotDotDotToken) return false;
    const { prop } = options;
    const own = this.typeAt(parameter);
    const whole = !!(own.flags & TypeFlags.Any);
    // (The member of the parameter's type a prop lands in: `todo` of `props: { todo: any }`.)
    const memberType = !whole && prop !== undefined ? this.facts.propertyType(this.withoutNullish(own), prop) : undefined;
    const member = !!memberType && !!(memberType.flags & TypeFlags.Any);
    // (Or any below where an object or tuple handed holds the data: `pair: readonly [any, number]` given `[todo, at]`.)
    const held = this.withoutNullish(this.typeAt(expression));
    const below = !whole && !member && prop === undefined && !!parameter.type && this.holdsInMembers(held) && this.anyStands(own, held);
    if (!whole && !member && !below) return false;
    if (!below && !options.carried && !this.carriedAt(expression).length) return false;
    const type = this.checker.typeToString(this.typeAt(expression));
    const callee = tagged ? this.shortText(tagged.tag) : this.isCallLike(context.node) ? this.shortText(context.node.expression)
      : `<${this.shortText(context.node.tagName)}>`;
    // The parameter may be another module's: its own text.
    const name = this.foreignText(parameter.name);
    const note = this.importNote(type, parameter.getSourceFile().fileName);
    const written = parameter.type;
    const among = prop === undefined ? `as ${type}${note}` : `with "${prop}: ${type}" among its properties${note}`;
    let annotation: Ast.Node = written ?? parameter.name;
    let typed = 'which is typed any';
    let fix = `Type "${name}" ${among}.`;
    let recipe: 'type-parameter' | 'annotate-parameter' | 'fix-type' = 'type-parameter';
    // The related location's label, when the annotation is in another module: what it is, then what to type it as.
    let label = `"${name}" typed any`;
    if (below) {
      this.anyHandedAt.add(keyOf(expression));
      typed = `which is typed ${this.checker.typeToString(own)}, where any stands for it or for data inside it`;
      label = `"${name}" typed ${this.foreignText(written!)}`;
    } else if (member) {
      // Where the member is declared with its type (`todo: any` of a type literal or an interface), else the parameter's.
      const declared = this.checker.getPropertyOfType(this.withoutNullish(own), prop!)?.declarations[0]?.resolve();
      if (declared?.kind === k.PropertySignature && (declared as Ast.PropertySignatureDeclaration).type) annotation = (declared as Ast.PropertySignatureDeclaration).type!;
      typed = `whose "${prop}" is typed any`;
      fix = `Type "${prop}" there as ${type}${note}.`;
      label = `"${prop}" typed any`;
    } else if (!written) {
      typed = 'which has no type (implicit any)';
      fix = `Give "${name}" the type of what it is handed: ${prop === undefined ? `${type}${note}` : `a type with "${prop}: ${type}" among its properties${note}`}.`;
      recipe = 'annotate-parameter';
      label = `"${name}" with no type`;
    } else if (written.kind !== k.AnyKeyword) {
      // A type that does not resolve: an import its module does not export, a name declared nowhere.
      const text = this.foreignText(written);
      typed = `which the checker types any (${text}: ${this.whyAnyType(written)})`;
      fix = `Fix "${text}" (the import or the name), or type "${name}" ${among}.`;
      recipe = 'fix-type';
      label = `"${name}" typed ${text}, which the checker types any`;
    }
    const message = `"${this.shortText(expression)}" is ${below ? 'or holds ' : ''}schema data (${type}) passed ${prop === undefined ? '' : `as "${prop}" `}to "${name}" of ${callee}, ` +
      `${typed}, so the fields ${callee} reads from it cannot be followed back to the query and are not fetched. ${fix}`;
    const source = annotation.getSourceFile();
    if (source.fileName === this.file) {
      this.report('error', codes.typedAny, annotation, message, { recipe });
    } else {
      // Reported where the data is passed, with the annotation to change as the related location.
      this.report('error', codes.typedAny, expression, message, {
        recipe,
        related: [this.host.locate(source.fileName, annotation.getStart(source), annotation.end, `${label}, which to type ${member || prop === undefined ? `as ${type}` : `with "${prop}: ${type}" among its properties`}`)],
      });
    }
    return true;
  }

  /** For `anyParameter`: why the checker types an annotation that is not `any` itself any (a message only). */
  private whyAnyType(node: Ast.Node): string {
    const k = this.kind;
    if (node.kind !== k.TypeReference) return `"${this.foreignText(node)}" is any`;
    let root = (node as Ast.TypeReferenceNode).typeName as Ast.Node;
    while (root.kind === k.QualifiedName) root = (root as Ast.QualifiedName).left;
    const text = this.foreignText((node as Ast.TypeReferenceNode).typeName);
    const declaration = this.symbolAt(root)?.declarations[0]?.resolve();
    if (!declaration) return `"${text}" names no type`;
    if (declaration.kind === k.ImportSpecifier || declaration.kind === k.ImportClause || declaration.kind === k.NamespaceImport) return this.whyAny(root);
    if (declaration.kind === k.TypeAliasDeclaration) return `"${text}" is declared as ${this.foreignText((declaration as Ast.TypeAliasDeclaration).type)}`;
    return `"${text}" is typed any`;
  }

  /** Casts that hide an object from a later read, even when it passes through an alias first. */
  protected checkErasures(casts: readonly Ast.Node[]): void {
    const { TypeFlags } = this.host.backend.sync;
    for (const cast of casts) {
      const target = this.typeAt(cast);
      const operand = (cast as Ast.AsExpression).expression;
      // Reading a stored unknown as any hides the field even when we can trace
      // the value back to a query. Calls are followed at their result in ensureConsumers.
      const erased = (target.flags & TypeFlags.Any) && this.looselyTyped(this.typeAt(operand)) &&
        this.skipOuter(operand).kind !== this.kind.CallExpression;
      if ((erased || this.primitiveType(target)) && !this.primitiveType(this.typeAt(operand)) && this.resolve(operand).targets.length) {
        this.report('error', codes.untraceable, cast,
          `A cast hides schema data in "${this.shortText(operand)}" by typing it as ${this.checker.typeToString(target)}. ` +
          'The value is still an object, so reads of its fields cannot be followed. Pass it with its generated type or read the field you need first.',
          { recipe: 'drop-the-cast' });
        continue;
      }
      const why = this.erasure(cast);
      if (why && !this.carriedAt(cast).length) this.untraceable(cast, why);
    }
  }
}
