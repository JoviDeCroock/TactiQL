/**
 * Getter functions an app hands a package with its data (`getOptionLabel`, `getItemKey`): a default that reads a
 * field, a result typed loosely.
 */
import type { CalleeTarget, FnNode, GetterReader, ParamPath } from '../analysis-types.ts';
import { ELEMENT } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes, type Diagnostic } from '../../diagnostics/diagnostics.ts';
import { type Effects, type Unresolved } from '../generic-effects.ts';
import { same } from '../../shared/node-keys.ts';
import { KeyedCallbacks } from './keyed-callbacks.ts';

/** For a field read from a particular instance, site is the call that made it. */
type GetterParameter = ParamPath & { site?: number };

export abstract class Getters extends KeyedCallbacks {
  // A signature's references need not include calls through an alias, .bind or .apply.
  // Keep the unresolved reads to check against the arguments the caller actually passed.
  private readonly getterUses: { body: number; index: number; path: readonly string[]; check: (owner: FnNode) => Diagnostic | undefined }[] = [];
  /** The arguments at a position, including those from spreads (in `BoundCallbacks`). */
  protected abstract argumentsAt(call: Ast.CallExpression | Ast.NewExpression, index: number): Ast.Node[];
  /** The parameters stored in a callee, also through a property assignment (in `ParameterPaths`). */
  protected abstract getterAliases(value: Ast.Node, target: CalleeTarget | undefined): ParamPath[];
  /** The functions the caller supplied at the path of a getter (in `ParameterPaths`). */
  abstract getterSources(reader: GetterReader, use: Pick<ParamPath, 'index' | 'path'>): FnNode[];

  /** A caller passing a getter can hide its query result behind unknown.
   * A test of its identity needs no fields, but reading through a cast does. */
  protected checkLooseGetter(call: Ast.CallExpression, type: Sync.Type): void {
    const { TypeFlags } = this.host.backend.sync;
    if (call.arguments.length) this.checkBuiltinGetters(call, type);
    if (type.flags & TypeFlags.Object && this.isExternalCall(call)) return;
    // A field with arguments (todo.comments(...)) is a call of a member
    // of a parameter too. Its result has its own schema type and readers.
    if (this.facts.carried(type).length && this.facts.direct(this.withoutNullish(this.listItem(type) ?? type)).length) return;
    this.checkGetter(call, type, this.invokedBy(call)?.fn ?? call.expression, false);
  }

  /** A built-in can call the getter and return its result in a list or a promise, or as the accumulator. */
  private checkBuiltinGetters(call: Ast.CallExpression, type: Sync.Type): void {
    const name = this.calleeMember(call.expression)?.name;
    if (name !== 'map' && name !== 'flatMap' && name !== 'reduce' && name !== 'reduceRight' &&
        name !== 'from' && name !== 'fromAsync' && name !== 'then' && name !== 'catch') return;
    const array = name === 'from' || name === 'fromAsync';
    const callbacks = this.argumentsAt(call, array ? 1 : 0);
    if (name === 'then') callbacks.push(...this.argumentsAt(call, 1));
    for (const arg of callbacks) {
      // A function written here has its own calls, checked in their own right.
      if (this.isFunctionLiteral(this.skipOuter(arg))) continue;
      if (this.builtinCalled(call)?.name !== (array ? `Array.${name}` : name)) return;
      this.checkGetter(call, type, arg, true);
    }
  }

  private checkGetter(call: Ast.CallExpression, type: Sync.Type, callee: Ast.Node, implicit: boolean): void {
    const value = this.boundOf(callee)?.fn ?? callee;
    this.getterDefaults(call, type, value);
    const direct = this.paramPathOf(value) ?? this.restGetter(value);
    if (direct) return this.checkGetterResult(call, type, direct);
    // A direct call has consumer fragments. A built-in calling the same
    // function has no call site of its own to link to those fragments.
    if (implicit) for (const owner of this.functionsCalled(value).fns) this.checkGetterResult(call, type, { owner });
    const target = this.calleeTarget(value);
    for (const param of this.getterAliases(value, target)) this.checkGetterResult(call, type, param);
    for (const param of this.storedGetters(target)) this.checkGetterResult(call, type, param);
  }

  /** A default can supply the getter at the binding itself or on any object above it. */
  private getterDefaults(call: Ast.CallExpression, type: Sync.Type, value: Ast.Node): void {
    const k = this.kind;
    const path: string[] = [];
    let node = this.skipOuter(value);
    const seen = new Set<Ast.Node>();
    while (!seen.has(node)) {
      seen.add(node);
      const member = this.calleeMember(node);
      if (member?.name !== undefined) {
        path.unshift(member.name);
        node = member.receiver;
        continue;
      }
      if (node.kind !== k.Identifier) return;
      const written = this.writtenValue(node);
      if (written === node) break;
      node = this.skipOuter(written);
    }
    const add = (arg: Ast.Node | undefined) => {
      if (!arg) return;
      const found = this.functionsAlong(arg, path);
      for (const owner of found.fns) this.checkGetterResult(call, type, { owner });
      for (const param of found.params) this.checkGetterResult(call, type, param);
    };
    let at = this.declarationOf(node);
    if (!at || at.getSourceFile().fileName !== this.file) return;
    while (at?.kind === k.BindingElement) {
      const element = at as Ast.BindingElement;
      add(element.initializer);
      const key = element.parent.kind === k.ObjectBindingPattern
        ? this.nameOfProperty(element.propertyName ?? element.name)
        : String((element.parent as Ast.ArrayBindingPattern).elements.findIndex((e) => same(e, element)));
      if (key === undefined) return;
      path.unshift(key);
      at = element.parent.parent;
    }
    if (path.length && at?.kind === k.Parameter) add((at as Ast.ParameterDeclaration).initializer);
  }

  /** A callback stored on an instance or the object a factory returns. */
  private storedGetters(target: CalleeTarget | undefined): GetterParameter[] {
    const k = this.kind;
    const symbol = target?.symbol;
    const handle = symbol?.valueDeclaration ?? symbol?.declarations[0];
    if (!target || !handle || isExternalPath(handle.path)) return [];
    const property = handle.resolve();
    let receiver = target.receiver;
    const seen = new Set<number>();
    while (receiver?.kind === k.Identifier && !seen.has(receiver.pos)) {
      seen.add(receiver.pos);
      receiver = this.skipOuter(this.writtenValue(receiver));
    }
    const site = receiver && this.isCallLike(receiver) && receiver.getSourceFile().fileName === this.file ? receiver.pos : undefined;
    const held = property?.kind === k.ShorthandPropertyAssignment ? (property as Ast.ShorthandPropertyAssignment).name :
      property?.kind === k.PropertyAssignment ? (property as Ast.PropertyAssignment).initializer : undefined;
    const declared = site !== undefined && held ? this.declarationOf(this.skipOuter(held)) : property;
    if (!declared?.parent) return [];
    if (declared.kind === k.Parameter && (declared.parent.kind === k.Constructor || site !== undefined)) {
      const fn = this.implementationOf(declared.parent);
      const index = fn?.parameters.findIndex((p) => p.pos === declared.pos);
      return fn && index !== undefined && index >= 0 ? [{ fn, index, path: [], site }] : [];
    }
    if (!target.receiver || declared.kind !== k.PropertyDeclaration) return [];
    const fn = this.implementationOf(declared.parent);
    if (!fn?.body) return [];
    const params: GetterParameter[] = [];
    const visit = (node: Ast.Node) => {
      if (node.kind === k.BinaryExpression) {
        const assignment = node as Ast.BinaryExpression;
        const key = this.calleeMember(assignment.left);
        if (assignment.operatorToken.kind === k.EqualsToken && key?.receiver.kind === k.ThisKeyword && key.name === target.text) {
          const param = this.ownParamPath(assignment.right, fn);
          if (param) params.push({ fn, ...param, site });
        }
      }
      if (!this.isFunctionBoundary(node)) node.forEachChild(visit);
    };
    visit(fn.body);
    return params;
  }

  /** A promise handed to .then() need not be read. An empty handler
   * or a comparison with null asks for no field of the resolved value. */
  private getterIgnored(use: Unresolved): boolean {
    const next = use.at.parent;
    if (use.kind !== 'shape' || next?.kind !== this.kind.CallExpression) return false;
    const then = next as Ast.CallExpression;
    if (then.expression !== use.at || this.calleeMember(use.at)?.name !== 'then' || this.builtinCalled(then)?.name !== 'then') return false;
    const handler = then.arguments[0];
    if (!handler) return false;
    const { fns, params, unknown } = this.functionsCalled(handler);
    return !unknown && !params.length && !!fns.length && fns.every((fn) => {
      if (!fn.parameters.length) return fn.kind === this.kind.ArrowFunction;
      const read = this.looseEffectsOf(fn, 0, [], false, 0);
      return !!read && !read.reads.length && !read.transfers.length && !read.unresolved.length;
    });
  }

  private checkGetterResult(call: Ast.CallExpression, type: Sync.Type, source: GetterParameter | { owner: FnNode }): void {
    const param = 'fn' in source ? source : undefined;
    const fn = 'fn' in source ? source.fn : source.owner;
    const { body } = fn;
    if (!body) return;
    const { TypeFlags } = this.host.backend.sync;
    const around = this.functionOf(call);
    const reader = around && this.isFnNode(around) ? around : fn;
    // A built-in wraps the callback result (for example any[]). The
    // argument check already reports an explicit () => any at the handoff.
    const annotation = param && !param.path.length && fn.parameters[param.index]?.type;
    if (annotation && annotation.kind === this.kind.FunctionType && (annotation as Ast.FunctionTypeNode).type?.kind === this.kind.AnyKeyword) return;
    if (param && type.flags & TypeFlags.Any) {
      // An explicitly untyped parameter or return is checked at the argument.
      const parameter = param.fn.parameters[param.index];
      if (!parameter || parameter.dotDotDotToken) return;
      let declared = this.typeAt(parameter);
      for (const key of param.path) declared = this.facts.propertyType(this.withoutNullish(declared), key) ?? declared;
      if (declared.flags & TypeFlags.Any ||
          this.facts.callSignaturesOf(declared).some((s) => this.checker.getReturnTypeOfSignature(s).flags & TypeFlags.Any)) return;
    }
    const effects = this.looseUseOf(reader, call);
    const used = (e: Effects) => e.reads.length || e.transfers.length || e.unresolved.length;
    if (!used(effects)) return;
    if (!effects.reads.length && !effects.transfers.length && effects.unresolved.every((use) => this.getterIgnored(use))) return;
    // An await is a new starting point. The caller can test the result
    // without reading it, or take it apart long after it made the promise.
    const awaited = !effects.reads.length && !effects.transfers.length &&
      effects.unresolved.every((use) => use.kind === 'shape' && use.at.parent?.kind === this.kind.AwaitExpression)
      ? effects.unresolved.map((use) => use.at.parent!) : undefined;
    if (awaited) {
      const item = this.listItem(this.checker.getAwaitedType(type) ?? type);
      if (item && !this.looselyTyped(item) && !this.holdsUnknown(item) &&
          awaited.every((node) => !this.looseUseOf(reader, node, [], true).reads.length)) return;
    }
    const loses = (owner: FnNode) => {
      if (owner.getSourceFile().fileName === this.file && this.diagnostics.some((d) =>
        d.code === codes.typedAny && d.start <= owner.getStart(this.sourceFile) && d.end >= owner.end)) return false;
      let read = false;
      this.visitQueryReturns(this.host.summaryFor(owner), [], (path) => {
        if (read) return;
        // A generic helper ties its result to the concrete type each caller
        // supplies. Only a getter that hides the result itself loses that link.
        const result = type.flags & TypeFlags.TypeParameter
          ? this.checker.getReturnTypeOfSignature(this.facts.declaredSignature(owner)) : type;
        const place = this.hiddenGetterPath(result, path, !!(type.flags & TypeFlags.Any));
        if (!place) return;
        read = !awaited && !place.path.length && !place.list ||
          (awaited ?? [call]).some((node) => used(this.looseUseOf(reader, node, place.path, place.list)));
      });
      return read;
    };
    // A read on the instance itself belongs to that call, even when another caller hands
    // the same constructor a getter whose result still holds query data.
    const file = fn.getSourceFile().fileName;
    const made = param?.site === undefined ? undefined : this.getterReaders.find((r) =>
      r.site === param.site && r.file === file && r.start === body.pos);
    const getters = 'owner' in source ? [source.owner] :
      made ? this.getterSources(made, source) : this.host.bindersOf(fn, source.index, source.path, true).fns;
    const lost = getters.find(loses);
    const start = call.getStart(this.sourceFile);
    if (this.diagnostics.some((d) => d.severity === 'error' && (
      d.start <= start && d.end >= call.end ||
      d.code === codes.typedAny && d.start >= start && d.end <= call.expression.end
    ))) return;
    const message = (owner: FnNode) =>
      `"${this.text(call.expression)}" returns query data from the function at ${this.host.position(owner)}. Its type hides the fields read here. ` +
      'Read the fields in the callback and return those, or pass the data itself as a typed parameter.';
    if (lost) this.report('error', codes.callbackReturn, call, message(lost), { recipe: 'return-from-parameters' });
    else if (param && !made && file === this.file) this.getterUses.push({
      body: body.pos, index: param.index, path: param.path,
      check: (owner) => loses(owner)
        ? this.diagnostic('error', codes.callbackReturn, start, call.end, message(owner), { recipe: 'return-from-parameters' })
        : undefined,
    });
  }

  getterProblems(reader: GetterReader, caller: Getters): Diagnostic[] {
    const problems: Diagnostic[] = [];
    for (const use of this.getterUses) {
      if (reader.start !== use.body) continue;
      for (const owner of caller.getterSources(reader, use)) {
        const problem = use.check(owner);
        if (problem) {
          problems.push(problem);
          break;
        }
      }
    }
    return problems;
  }

  /** A call of args[1] on a rest tuple receives the next positional argument. */
  private restGetter(value: Ast.Node): ParamPath | undefined {
    const node = this.skipOuter(value);
    if (node.kind !== this.kind.ElementAccessExpression) return;
    const access = node as Ast.ElementAccessExpression;
    const base = this.skipOuter(access.expression);
    if (base.kind !== this.kind.Identifier) return;
    const parameter = this.declarationOf(base);
    if (parameter?.kind !== this.kind.Parameter || !(parameter as Ast.ParameterDeclaration).dotDotDotToken) return;
    const fn = parameter.parent;
    if (!this.isFnNode(fn) || fn.getSourceFile().fileName !== this.file) return;
    const index = this.literalKey(access.argumentExpression);
    if (index && /^(0|[1-9]\d*)$/.test(index)) return { fn, index: fn.parameters.length - 1 + Number(index), path: [] };
    return undefined;
  }

  /** A query summary names members but does not include list indices. The
   * type at the call says where an index can appear and what it exposes. */
  private hiddenGetterPath(result: Sync.Type, path: readonly string[], cast: boolean): { path: string[]; list: boolean } | undefined {
    const { TypeFlags, IndexKind } = this.host.backend.sync;
    let type = this.withoutNullish(this.checker.getAwaitedType(result) ?? result);
    const keys: string[] = [];
    const throughList = () => {
      if (!this.facts.isList(type)) return false;
      type = this.withoutNullish(this.checker.getIndexTypeOfType(type, IndexKind.Number) ?? type);
      return true;
    };
    for (const name of path) {
      if (throughList()) keys.push(ELEMENT);
      keys.push(name);
      if (this.looselyTyped(type) || type.flags & TypeFlags.Any) continue;
      const member = this.facts.propertyType(type, name);
      if (!member) return undefined;
      type = this.withoutNullish(member);
    }
    const list = throughList();
    if (cast || this.looselyTyped(type) ||
        type.flags & TypeFlags.Object && !this.facts.direct(type).length && !this.typeHolds(type)) return { path: keys, list };
    return undefined;
  }
}
