/**
 * Calls that return the function taking the data (`sortBy(prop('text'))(todos)`), composed ones included.
 */
import type { Input, Write } from '../analysis-types.ts';
import type { Ast } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { same } from '../../shared/node-keys.ts';
import { UnnamedFields } from './unnamed-fields.ts';

export abstract class CurriedCalls extends UnnamedFields {
  /** The module an identifier of this module is imported from, as the import names it (in `UnseenCode`). */
  protected abstract importedFrom(name: string): string | undefined;

  /**
   * What a function called with schema data was made by, when it was made by a call of code out of sight (lodash/fp's
   * `fp.sortBy<Todo>('text')`): that call, written in place or held in a const of this module; or the name it is
   * reached by when it was made where this module cannot see the call (imported, a parameter, a `let`). Undefined for
   * anything else (a project function, a library function itself, a parameter: what is handed in is followed as before).
   */
  protected curriedSource(callee: Ast.Node, depth: number): { call?: Ast.CallExpression; name?: Ast.Node; from?: string } | undefined {
    const k = this.kind;
    const value = this.skipOuter(callee);
    if (depth > 4) return undefined;
    if (value.kind === k.CallExpression) return this.isExternalCall(value as Ast.CallExpression) ? { call: value as Ast.CallExpression } : undefined;
    if (value.kind !== k.Identifier) return undefined;
    const declaration = this.declarationOf(value);
    if (!declaration || isExternalPath(declaration.getSourceFile().fileName)) return undefined;
    if (declaration.getSourceFile().fileName !== this.file) {
      const specifier = this.importedFrom((value as Ast.Identifier).text);
      return { name: value, from: specifier ? `"${specifier}"` : 'another module' };
    }
    const variable = declaration.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
      ? declaration as Ast.VariableDeclaration : undefined;
    return variable?.initializer ? this.curriedSource(variable.initializer, depth + 1) : undefined;
  }

  /**
   * The keys the steps of a composition name (`fp.flow(fp.sortBy('text'), fp.map('id'))`): string literals, or lists of
   * them, handed to the out-of-sight calls given to a call of code out of sight. Each with the step that names it.
   */
  protected composedKeys(call: Ast.CallExpression): { step: Ast.CallExpression; key: string }[] {
    const k = this.kind;
    const out: { step: Ast.CallExpression; key: string }[] = [];
    for (const argument of call.arguments) {
      const step = this.skipOuter(argument);
      if (step.kind !== k.CallExpression || !this.isExternalCall(step as Ast.CallExpression)) continue;
      for (const given of (step as Ast.CallExpression).arguments) {
        const value = this.skipOuter(given);
        const text = (node: Ast.Node) => {
          const literal = this.skipOuter(node);
          return literal.kind === k.StringLiteral || literal.kind === k.NoSubstitutionTemplateLiteral ? (literal as Ast.StringLiteral).text : undefined;
        };
        const texts = value.kind === k.ArrayLiteralExpression ? (value as Ast.ArrayLiteralExpression).elements.map(text) : [text(value)];
        for (const key of texts) if (key !== undefined) out.push({ step: step as Ast.CallExpression, key });
      }
    }
    return out;
  }

  /**
   * Whether a call of code out of sight composes functions (`fp.flow(fp.filter(...), fp.map(...))`, `_.flowRight(f, g)`):
   * named as lodash, ramda and fp-ts name it, or given two functions or more and nothing else.
   */
  protected composes(call: Ast.CallExpression): boolean {
    const callee = this.skipOuter(call.expression);
    const name = callee.kind === this.kind.PropertyAccessExpression ? (callee as Ast.PropertyAccessExpression).name.text
      : callee.kind === this.kind.Identifier ? (callee as Ast.Identifier).text : undefined;
    if (name !== undefined && ['flow', 'flowRight', 'pipe', 'compose'].includes(name)) return true;
    return call.arguments.length >= 2 &&
      call.arguments.every((argument) => this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(argument))).length > 0);
  }

  /**
   * A function a library made that a curried call of code out of sight is given, written in it or held in a const of this
   * module (`fp.filter(fp.matches({ done: true }))`, `fp.map(byText)` of `const byText = fp.property('text')`). Not a value
   * that is no function (jotai's `useSetAtom(todoAtom)` of `const todoAtom = atom(...)`).
   */
  protected madeStep(call: Ast.CallExpression): Ast.Node | undefined {
    return call.arguments.find((argument) => {
      const value = this.skipOuter(this.writtenValue(argument));
      return value.kind === this.kind.CallExpression && this.isExternalCall(value as Ast.CallExpression) &&
        this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).length > 0;
    });
  }

  /**
   * Schema data handed to a function made by a call of code out of sight where this module cannot tie the keys that call
   * was given to the data (`curriedSource`): made in another module or handed in, or composed (`fp.flow(...)`). TACTIQL1013,
   * naming the function and the keys it can see, with the forms that hand the keys and the data to one call. True when
   * it reported; false when the input is not schema data, or a composition names no key (then the data is what the
   * declared types say: a callback, or TACTIQL1352).
   */
  protected curriedRefused(input: Input, node: Ast.CallExpression, source: { call?: Ast.CallExpression; name?: Ast.Node; from?: string }): boolean {
    const targets = this.resolve(input.expression).targets;
    let item = this.withoutNullish(this.typeAt(input.expression));
    for (let depth = 0; depth < 3 && this.facts.isList(item); depth++) item = this.withoutNullish(this.listItemTypes(item)[0] ?? item);
    const typenames = this.facts.direct(item);
    if (!targets.length || !typenames.length || input.nested?.length || input.spread) return false;
    const data = this.shortText(input.expression);
    const callee = this.shortText(node.expression);
    if (source.call) {
      const keys = this.composedKeys(source.call);
      // A step a library made from a pattern or a path (`fp.filter(fp.matches({ done: true }))`, or a const of one): what it
      // reads is in what it was made with, so the function is written here, and handed the data in the same call.
      // (Not a step of a composition, `fp.flow(fp.filter(...), fp.map(...))`: the function is not handed the data in the
      // same call there. What the composed function is typed to take says what it is handed: plain rows for `any`.)
      // (A step that is an iteratee made of one key, `fp.map(fp.property('text'))`: the key goes to the call that takes the
      // step, beside the data, `fp.map('text', todos)`.)
      const composition = this.composes(source.call);
      const keyed = keys.length > 0 && (composition || (keys.length === 1 && keys[0]!.step.arguments.length === 1));
      const made = keyed || composition ? undefined : this.madeStep(source.call);
      if (made) {
        const head = this.shortText(source.call.expression).replace(/<[^<>]*>$/, '');
        const fix = `${head}((item: ${typenames[0]}) => item.${this.unseenFields()[0]}, ${data})`;
        this.report('error', codes.callbackUnbound, input.expression,
          `Cannot see which fields "${callee}" reads on "${data}": it calls "${this.shortText(made)}", a function a library made from the ` +
            'arguments it was given, with the data, and what it reads is in those, which the compiler does not follow. Write the ' +
            `function here, reading the fields it needs by name, and hand it the data in the same call: ${fix}.${this.unseenNote(fix)}`,
          { recipe: 'write-the-function' });
        return true;
      }
      if (!keyed) return false;
      const first = keys[0]!;
      const step = this.shortText((composition ? first.step : source.call).expression).replace(/<[^<>]*>$/, '');
      const member = step.split('.').at(-1)!;
      this.report('error', codes.computedKey, input.expression,
        `Cannot tell which fields "${callee}" reads on "${data}": the keys its steps name (${keys.map((each) => `'${each.key}'`).join(', ')}) meet ` +
          'the data only when the composed function runs, where the compiler cannot tie them to it, and only the fields the code names are fetched. ' +
          `Hand ${composition ? 'each step' : `"${step}"`} the key and the data in one call, ${step}('${first.key}', ${data}), or use lodash's own form, ${member}(${data}, '${first.key}').`,
        { recipe: 'key-beside-the-data' });
      return true;
    }
    const name = this.shortText(source.name!);
    this.report('error', codes.computedKey, input.expression,
      `Cannot tell which fields "${name}" reads on "${data}": it is a function made in ${source.from} by a call of code out of sight, with the ` +
        'keys that call was given there, and the compiler ties keys to the data only where the call that takes them and the data meet in one ' +
        `module. Make the function in this module, beside the data, or call it with the data in ${source.from}.`,
      { recipe: 'curry-beside-the-data' });
    return true;
  }
}
