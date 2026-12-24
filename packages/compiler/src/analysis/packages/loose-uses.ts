/**
 * What the body of a function does with a parameter typed loosely, and the diagnostic when it cannot be followed.
 */
import type { Entry } from '../analysis-results.ts';
import type { CallLike, FnNode, Input, SinkContext, Target, Value } from '../analysis-types.ts';
import { HOOKS_THAT_DO_NOT_THROW, QUIET_ANY_CALLEES } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { checkBody, type Effects, type GenericFn, type LooseRelations } from '../generic-effects.ts';
import { holderStarts } from '../loose-flows.ts';
import { same } from '../../shared/node-keys.ts';
import { GenericCalls } from './generic-calls.ts';

export abstract class LooseUses extends GenericCalls {
  /** A function of the project handed where a library call calls it with schema data (`todos.map(byText)`, `todos.toSorted(compare)`, `Array.from(todos, label)`) is followed as if called there with that data, `todos.map((todo) => byText(todo))`: a parameter of a schema type gets a fragment (its slot, spread by the caller), one typed by what it reads (`{ text: string }`, `Pick<Todo, 'text'>`, `<T extends { text: string }>`) selects that, one typed unknown what it is cast to inside (else it is data handed whole: TACTIQL1096 when nothing reads it), and one typed any, or with any below it (`readonly any[]` handed a list), is TACTIQL1160. `only` keeps the parameters a callee of the project calls with the data alongside (in `HandedFunctions`). */
  protected abstract followHanded(node: CallLike, input: Input, fn: FnNode, entry: Entry | undefined, targets: readonly Target[], expression: Ast.Node, only?: (index: number) => boolean): void;
  /** For `followHanded`: the objects handed as rows, the data's own or, for rows that hold it in members (`todos.map((todo) => ({ todo }))`), the objects those members hold (in `HandedFunctions`). */
  protected abstract rowTargets(value: Value): readonly Target[];

  protected looseUseOf(fn: FnNode, node: Ast.Node, path: readonly string[] = [], items = false): Effects {
    const found = holderStarts(fn as GenericFn, node, path, items ? 'list' : 'item',
      { kind: this.kind, uses: (name) => this.usesOf(name), isConst: (name) => this.isConstName(name) });
    const effects = checkBody(fn as GenericFn, this.bodyRelations(fn, 0,
      (item) => this.looselyTyped(this.typeAt(item)), () => {}, this.looseRelations(0)),
      { index: -1, items, starts: found.starts });
    return found.unfollowed
      ? { ...effects, unresolved: [...effects.unresolved, { at: found.unfollowed, why: 'it takes apart the object holding the data', kind: 'unfollowed' }] }
      : effects;
  }

  /** Follow a loosely typed value from the expression that supplies it,
   * just as a loosely typed parameter is followed from its uses. */
  protected checkLooseUse(node: Ast.Node, given: Ast.Node, type: Sync.Type, own = false): void {
    const targets = this.resolve(given).targets;
    if (!targets.length && !own) return;
    const typeText = this.checker.typeToString(type);
    const lead = `"${this.shortText(node)}" holds query data typed ${typeText}`;
    const lost = () => this.report('error', codes.slotNotTraceable, node,
      `${lead}. The compiler cannot follow its fields where the value goes. Use the generated type, or read the fields before returning the value.`,
      { recipe: 'type-with-fields' });
    let fn = node.parent;
    while (fn && !this.isFnNode(fn)) fn = fn.parent;
    if (!fn || !targets.length) {
      lost();
      return;
    }
    const effects = this.looseUseOf(fn, node);
    const typenames = [...new Set(targets.map((target) => target.set.type))];
    const followed = this.sayLoose(effects, { expression: node, typenames, targets, lead,
      name: this.functionName(fn) ?? 'this function', typeText, list: false, fn });
    // A named function that returns this data directly has its own consumers.
    const returns = effects.transfers.some((value) => !this.carriedAt(value).length);
    const linked = returns && this.functionName(fn) && this.summaryOf(fn).some((item) => item.kind === 'query' || item.kind === 'slot');
    if ((!followed && effects.reads.length) || (returns && !linked) ||
      effects.unresolved.some((use) => use.kind === 'escape')) lost();
  }

  /** What the walk of data typed loosely asks about the code it is handed to (see `LooseRelations`). */
  protected looseRelations(depth: number): LooseRelations {
    const k = this.kind;
    return {
      handed: (call) => {
        const signature = this.signatureOf(call);
        const declaration = this.checker.isUnknownSignature(signature) ? undefined : signature.declaration;
        const node = declaration?.resolve();
        // A type guard or assertion (`isIssue(value: unknown): value is Issue`) tells what the value is.
        if ((node as { type?: Ast.Node } | undefined)?.type?.kind === k.TypePredicate) return 'quiet';
        const callee = this.skipOuter(call.expression);
        const owner = callee.kind === k.PropertyAccessExpression ? this.skipOuter((callee as Ast.PropertyAccessExpression).expression) : undefined;
        const member = callee.kind === k.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
          : callee.kind === k.Identifier ? (callee as Ast.Identifier).text : undefined;
        const ownerName = owner?.kind === k.Identifier ? (owner as Ast.Identifier).text : undefined;
        const qualified = ownerName ? `${ownerName}.${member}` : member;
        const library = !!declaration && /[\\/]lib\.[\w.]+\.d\.ts$/.test(declaration.path);
        if (library && qualified !== undefined && (QUIET_ANY_CALLEES.has(qualified) || ownerName === 'console')) return 'quiet';
        // React's and Preact's hooks keep their dependencies to compare them.
        if (call.kind === k.CallExpression && (this.libraryHook(call as Ast.CallExpression) || (member !== undefined && !owner && HOOKS_THAT_DO_NOT_THROW.has(member)))) return 'quiet';
        return this.packageCode(call) ? `"${this.shortText(callee)}"` : undefined;
      },
      element: (opening, name, role) => {
        const tag = opening.tagName;
        // An element of the page (`<p title={x}>`): what it is given is turned into a string, no field read.
        if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return 'quiet';
        const component = this.tagComponent(opening);
        if (component.packaged) return { outside: `<${this.shortText(tag)}>` };
        const fn = component.fn;
        if (!fn?.body || name === undefined || role === 'box' || isExternalPath(fn.getSourceFile().fileName)) return undefined;
        const props = fn.parameters[0];
        if (!props) return 'quiet';
        const own = this.facts.propertyType(this.withoutNullish(this.typeAt(props)), name);
        if (!own) return 'quiet';
        const list = role === 'list';
        const item = list ? this.listItem(this.withoutNullish(own)) : undefined;
        if (this.looselyTyped(own) || (item && this.looselyTyped(item))) {
          const effects = this.looseEffectsOf(fn, 0, [name], list && !this.looselyTyped(own), depth + 1);
          return effects ? { effects } : undefined;
        }
        // Typed any there (read untyped), or by a type parameter: not followed. Typed otherwise, it takes the data only
        // through a cast, said where the cast is.
        const { TypeFlags } = this.host.backend.sync;
        return this.withoutNullish(own).flags & (TypeFlags.Any | TypeFlags.TypeParameter) ? undefined : 'quiet';
      },
    };
  }

  /**
   * Schema data handed to a function or component of the project at a place typed loosely (see loose-flows.ts): what its
   * body reads of the data there is selected, and where the body hands it on decides what is said at the hand-off, as for
   * the same data handed there in typed code: whole to the language's readers of every field, TACTIQL1351; to a package's
   * function or element, which may read any field, TACTIQL1352; a use the walk does not follow, TACTIQL1007. True when it
   * selected or said something; false leaves the data to what follows (TACTIQL1096 where nothing reads it).
   */
  protected followLoose(input: Input, context: SinkContext): boolean {
    const fn = context.fn;
    if (!fn?.body || isExternalPath(fn.getSourceFile().fileName) || input.spread || input.nested?.length || this.narrows(fn)) return false;
    const call = this.isCallLike(context.node);
    const index = call ? input.index : 0;
    const parameter = fn.parameters[index];
    if (!parameter || parameter.dotDotDotToken) return false;
    let own: Sync.Type | undefined = this.typeAt(parameter);
    const prefix = input.name !== undefined ? [input.name] : [];
    if (input.name !== undefined) own = this.facts.propertyType(this.withoutNullish(own), input.name);
    if (!own) return false;
    // (Data typed loosely where it is handed, `todo as unknown`: the place takes it whole.)
    const typed = this.carriedAt(input.expression);
    const typenames = typed.length ? typed : this.looseData(input.expression);
    if (!typenames.length) return false;
    const whole = this.withoutNullish(own);
    let places = typed.length ? this.loosePlaces(this.typeAt(input.expression), own, prefix, 0)
      : this.looselyTyped(whole) || (this.facts.isList(whole) && !!this.listItem(whole) && this.looselyTyped(this.listItem(whole)!))
        ? [{ path: prefix, items: this.facts.isList(this.withoutNullish(this.typeAt(input.expression))) && !this.looselyTyped(whole) }] : [];
    // Typed by plain values, and let out of that type in the body (`(t as any).text`): walked as well, what it reads selected
    // and what it cannot follow said; the type's own fields are still selected after (see `plainLetOut`).
    const structural = places !== 'deep' && !places.length && typed.length > 0 && this.plainLetOut(fn, parameter, input.name, whole);
    if (structural) places = [{ path: prefix, items: false }];
    if (places !== 'deep' && !places.length) return false;
    const data = this.shortText(input.expression);
    const callee = call ? `"${this.shortText((context.node as Ast.CallExpression).expression)}"` : `<${this.shortText((context.node as Ast.JsxOpeningLikeElement).tagName)}>`;
    const tag = call ? undefined : this.shortText((context.node as Ast.JsxOpeningLikeElement).tagName);
    const place = input.name !== undefined ? (call ? `"${input.name}" of its argument` : `<${tag} ${input.name}>`)
      : parameter.name.kind === this.kind.Identifier ? `its parameter "${this.shortText(parameter.name)}"` : `its argument ${index + 1}`;
    const typeText = this.checker.typeToString(own);
    const where = (at: Ast.Node) => at.getSourceFile().fileName === this.file ? `line ${this.lineOf(at)}` : this.host.position(at);
    const handed = this.withoutNullish(this.typeAt(input.expression));
    const list = this.facts.isList(handed) && !this.checker.isTupleType(handed);
    const item = typenames[0]!.charAt(0).toLowerCase() + typenames[0]!.slice(1);
    if (places === 'deep') {
      this.report('error', codes.slotNotTraceable, input.expression,
        `"${data}" holds ${typenames.join(' | ')} data handed to ${callee} as ${place}, typed ${typeText}, below a list's items where the compiler does ` +
          `not follow what ${callee} does with it, so what is read of it there is not fetched. Type that place with the data's type (${typenames.join(' | ')}), ` +
          'or hand it the fields it needs as plain objects.',
        { recipe: 'type-with-fields' });
      return true;
    }
    const targets = this.resolve(input.expression).targets;
    if (!targets.length) return false;
    let said = false;
    for (const { path, items } of places) {
      const effects = this.looseEffectsOf(fn, index, path, items, 0);
      if (!effects) continue;
      // (The data itself at the place, or held below it, `[todo, 1]` at `readonly [unknown, number]`: no fix written for that.)
      const itself = path.length === prefix.length;
      const shown = this.fieldsToHand(typenames);
      const inner = this.skipOuter(input.expression);
      const base = this.shortText(inner);
      const fix = !itself ? undefined : list ? `${this.isPlainOperand(inner) ? base : `(${base})`}.map((${item}) => ({ ${shown.map((field) => `${field}: ${item}.${field}`).join(', ')} }))`
        : `{ ${shown.map((field) => `${field}: ${this.isPlainOperand(inner) ? base : `(${base})`}.${field}`).join(', ')} }`;
      said = this.sayLoose(effects, { expression: input.expression, typenames, targets,
        lead: `"${data}" ${itself ? 'is' : 'holds'} ${typenames.join(' | ')} data handed to ${callee} as ${place}, typed ${typeText}`,
        name: callee, typeText, list: list && itself, fn, ...(fix ? { fix } : {}), ...(call && context.node.kind === this.kind.CallExpression ? { call: context.node as Ast.CallExpression, input } : {}) }) || said;
    }
    return said && !structural;
  }

  /**
   * A function written as an argument of a call of code out of sight (`todos.map((row: unknown) => track(row))`), or of a
   * generic helper of the project that calls it with the data handed alongside, whose parameter the code types loosely: what the call hands it is followed into its body (`followHanded`, `followLoose`).
   */
  protected looseLiterals(node: Ast.CallExpression | Ast.NewExpression, inputs: readonly Input[], receiver: Ast.Node | undefined): void {
    const literals = (node.arguments ?? []).flatMap((argument, index) => {
      const literal = this.skipOuter(argument);
      return this.isFunctionLiteral(literal) && (literal as FnNode).parameters.some((parameter) => !!parameter.type) ? [{ literal: literal as FnNode, index, argument }] : [];
    });
    if (!literals.length) return;
    // (Or of a generic helper of the project that calls it with the data handed alongside, see `helperCalls`.)
    const external = this.isExternalCallLike(node);
    const others = inputs.filter((other) => !other.spread && !this.isFunctionLiteral(this.skipOuter(other.expression))).map((other) => other.expression);
    for (const { literal, index, argument } of literals) {
      if (!external && !this.helperCalls(node, { index, name: undefined })) continue;
      const loose = (at: number) => !!literal.parameters[at]?.type && this.looselyTyped(this.typeAt(literal.parameters[at]!));
      if (!literal.parameters.some((_, at) => loose(at))) continue;
      const input: Input = { index, name: undefined, expression: argument, spread: false };
      this.followHanded(node, input, literal, undefined, this.rowTargets(this.union([receiver, ...others])), argument, loose);
    }
  }

  /**
   * What `followLoose` and `followHanded` say of the effects of a walk of data typed loosely (see loose-flows.ts), at the
   * data handed: its reads selected, its uses out of sight said as the same data handed there in typed code would be.
   * `call` and `input`: the call of the project function that takes it, whose arguments bind its keys and escapes. True
   * when it selected or said something.
   */
  protected sayLoose(effects: Effects, at: { expression: Ast.Node; typenames: readonly string[]; targets: readonly Target[]; lead: string; name: string;
    typeText: string; list: boolean; fn: FnNode; fix?: string; call?: Ast.CallExpression; input?: Input }): boolean {
    const { expression, typenames, targets, lead, name, typeText, list, fn, call, input } = at;
    const where = (node: Ast.Node) => node.getSourceFile().fileName === this.file ? `line ${this.lineOf(node)}` : this.host.position(node);
    const typed = `${typenames.join(' | ')}${list ? '[]' : ''}`;
    const instead = at.fix ? `hand it the fields it needs as a plain object: ${at.fix}${this.unseenAside(at.fix)}` : 'hand it plain objects of the fields it needs';
    let said = false;
    let selected = false;
    // What the body reads of the data (narrowed by `in`, cast): selected, as a read of a parameter typed so would be.
    for (const read of effects.reads) {
      const names: string[] = [];
      for (const step of read.path) {
        if ('names' in step && step.names.length === 1) names.push(step.names[0]!);
        else if ('parameter' in step && call) {
          const bound = this.boundKey(step, call, fn);
          if (bound?.length !== 1) break;
          names.push(bound[0]!);
        } else break;
      }
      if (names.length !== read.path.length) {
        this.report('error', codes.computedKey, expression,
          `Cannot tell which field is read: ${lead}, and ${name} reads it by a key the compiler cannot tell ("${this.shortText(read.at)}", ${where(read.at)}). ` +
            `Read it by a literal field name, or ${instead}.`,
          { recipe: 'type-key' });
        said = true;
        continue;
      }
      // (Paths below the data, through a list's index: the item's fields.)
      const fields = names.filter((each, at) => !(list && at === 0 && /^\d+$/.test(each)));
      let types: readonly string[] = typenames;
      let ok = fields.length > 0;
      for (const [at, field] of fields.entries()) {
        const found = types.map((type) => this.schema.field(type, field));
        if (found.some((each) => !each || each.args.length > 0)) {
          ok = false;
          break;
        }
        const composite = this.schema.compositeFieldType(found[0]!);
        if (!composite) break;
        if (at === fields.length - 1) {
          this.report('error', codes.slotNotTraceable, expression,
            `${lead}, and ${name} reads "${fields.join('.')}" of it ("${this.shortText(read.at)}", ${where(read.at)}), an object whose own reads the compiler ` +
              `does not follow there, so they are not fetched. Type that place with the data's type (${typed}), or ${instead}.`,
            { recipe: 'type-with-fields' });
          said = true;
          ok = false;
          break;
        }
        types = this.schema.possibleTypes(composite);
      }
      if (!ok) continue;
      // (Of a prop, at its attribute: `<Row todo={q.todo({ id })!} />` starts the read of the query where the value starts.)
      const holder = this.skipOuterUp(expression.parent);
      const attribute = holder.kind === this.kind.JsxExpression && holder.parent?.kind === this.kind.JsxAttribute ? holder.parent : undefined;
      this.selectPath(targets, typenames, fields, expression, name, call ?? attribute ?? expression);
      selected = true;
    }
    const whole = effects.unresolved.find((each) => each.kind === 'whole');
    if (whole) {
      this.report('error', codes.wholeRead, expression,
        `${lead}, and ${name} hands it whole to ${whole.reader} ("${this.shortText(whole.at)}", ${where(whole.at)}), ` +
          `which ${whole.lists ? 'lists' : 'reads'} every field the object has. The query selects the fields code reads by name, and "every field" is no ` +
          `selection, so it would get only what other code happens to read. Name the fields in ${name}, or ${instead}.`,
        { recipe: whole.lists ? 'read-fields-by-name' : 'name-the-fields' });
      said = true;
    }
    // (Also a function of the project with no body to look into, given it at a place typed to take anything: `loose`.)
    const outside = effects.unresolved.find((each) => each.kind === 'outside' || each.kind === 'loose');
    if (outside) {
      const reader = outside.kind === 'loose' ? `"${outside.reader}" as ${outside.place}, typed ${outside.typed}` : outside.reader;
      this.report('error', codes.libraryAny, expression,
        `${lead}, and ${name} hands it to ${reader} ("${this.shortText(outside.at)}", ${where(outside.at)}), which lets it read any field, and the ` +
          'compiler cannot see which it reads: only the fields the code names are fetched, so a field it reads would be missing at run time. ' +
          `Type that place with the data's type (${typed}), or ${instead}.`,
        { recipe: list ? 'map-to-fields' : 'hand-the-fields' });
      said = true;
    }
    const key = effects.unresolved.find((each) => each.kind === 'key');
    if (key) {
      this.report('error', codes.computedKey, expression,
        `Cannot tell which field is read: ${lead}, and ${name} ${key.why.replace(/^it /, '')} ("${this.shortText(key.at)}", ${where(key.at)}). ` +
          `Read it by a literal field name, or ${instead}.`,
        { recipe: 'type-key' });
      said = true;
    }
    if (call && input) {
      for (const escape of effects.unresolved.filter((each) => each.kind === 'escape')) {
        this.reportEscape(escape, input, call, fn);
        said = true;
      }
    }
    // A use the walk does not follow (a function it does not see into, a store): what is read there is not known.
    const other = whole || outside || key ? undefined
      : effects.unresolved.find((each) => each.kind === 'unfollowed' || each.kind === 'shape' || each.kind === 'beside' || (each.kind === 'escape' && !call));
    if (other) {
      this.report('error', codes.slotNotTraceable, expression,
        `${lead}, and ${name} ${other.why.replace(/^it /, '')} ("${this.shortText(other.at)}", ${where(other.at)}), where the compiler does not follow it, ` +
          `so what is read of it there is not fetched. Type that place with the data's type (${typed}), or ${instead}.`,
        { recipe: 'type-with-fields' });
      said = true;
    }
    return said || selected;
  }
}
