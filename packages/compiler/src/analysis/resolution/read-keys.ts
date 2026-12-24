/**
 * Keys a computed read may have (`todo[key]`): a union of literal types, narrowed or cast, or a key too wide to
 * follow.
 */
import { getNamedType, getNullableType, isListType } from 'graphql';
import { type Value } from '../analysis-types.ts';
import { dedupeTargets } from '../analyze-functions.ts';
import { EMPTY, WIDE_KEY } from '../analyze-tables.ts';
import type { Ast, Sync } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { keyOf } from '../../shared/node-keys.ts';
import { LostReads } from './lost-reads.ts';

export abstract class ReadKeys extends LostReads {
  /**
   * Whether what this module compiles to depends on modules it need not reach through imports: a call runs what every
   * implementation of the project a type admits does (see `memberImplementations`), or a computed key is what the calls of
   * its function pass (see `keysPassed`).
   */
  typeDispatched = false;

  /** Where `reportWideKey` said a key names too many fields: the key, the type it suggests, the line (a value taken by it is said by `checkSerialized`). */
  protected narrowedKeys = new Map<string, { key: string; narrow: string; line: number }>();

  /** Keys `keysOfType` took from the calls of a function (`keysPassed`), not from the key's type. */
  private typeDispatchedBy = new WeakSet<Ast.Node>();

  /**
   * The field names a computed key can stand for: a literal, or an expression typed as
   * a string literal or a union of them (each is selected). Any other key on schema
   * data is an error, since the compiler cannot tell which field is read.
   */
  protected keysOf(expression: Ast.Node, at: Ast.Node, report = true): string[] | undefined {
    const literal = this.literalKey(expression);
    if (literal !== undefined) return [literal];
    // Cast to one name (`row[key as 'text']`): what the key is without the cast, which any name may be.
    const real = this.castToOneName(expression);
    const keys = this.keysOfType(real ?? expression, at, report, real && this.checker.typeToString(this.typeAt(expression)));
    // A key whose type names many fields, or one that brings a selection or a list: see `reportWideKey`.
    if (report && keys && !this.typeDispatchedBy.has(expression)) this.reportWideKey(expression, at, keys);
    return keys;
  }

  /**
   * A key that is some name, cast to a single one: `column.key as 'text'`, or a `const` holding that. Whoever knows it is
   * `'text'` writes `.text`: the cast is there to have the read typed as text (`a[key as 'text'].localeCompare(...)`), and the
   * key may be any other. Returns what is cast. A cast to several names (`value as 'text' | 'done'` of a `<select>`) says
   * which the key can be, and is believed.
   */
  private castToOneName(expression: Ast.Node, depth = 0): Ast.Node | undefined {
    const k = this.kind;
    let node = expression;
    while (node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression || node.kind === k.SatisfiesExpression) node = (node as Ast.ParenthesizedExpression).expression;
    if (node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) {
      const cast = this.skipOuter(node);
      return this.typeAt(node).isStringLiteralType() && !this.typeAt(cast).isStringLiteralType() ? cast : undefined;
    }
    if (node.kind !== k.Identifier || depth > 2) return undefined;
    const declaration = this.declarationOf(node);
    if (declaration?.kind !== k.VariableDeclaration || declaration.getSourceFile() !== this.sourceFile || (declaration as Ast.VariableDeclaration).type ||
        !this.isConstName((declaration as Ast.VariableDeclaration).name)) return undefined;
    const { initializer } = declaration as Ast.VariableDeclaration;
    return initializer && this.castToOneName(initializer, depth + 1);
  }

  /**
   * A key typed so that it can name an object or list field, or more than `WIDE_KEY` fields (`k: keyof Todo`):
   * each is selected, lists whole, for every read. A warning, not a refusal: what is followed does not change.
   */
  private reportWideKey(expression: Ast.Node, at: Ast.Node, keys: readonly string[]): void {
    const k = this.kind;
    const receiver = at.kind === k.ElementAccessExpression ? (at as Ast.ElementAccessExpression).expression : at.parent;
    if (!receiver) return;
    const typenames = this.facts.direct(this.typeAt(receiver));
    if (!typenames.length) return;
    const fields = [...new Set(keys)].filter((key) => key !== '__typename' && typenames.some((typename) => this.schema.field(typename, key)));
    const heavy = fields.filter((key) => typenames.some((typename) => {
      const field = this.schema.field(typename, key);
      if (!field) return false;
      const type = getNullableType(field.type);
      return isListType(type) || this.schema.isComposite(getNamedType(type).name);
    }));
    // One field it can name costs what reading it by name does (`todo[k]` with `k: 'author'` is `todo.author`).
    if (fields.length <= 1 || (!heavy.length && fields.length <= WIDE_KEY)) return;
    // (The example names leave out fields that take arguments, which no key can read: TACTIQL1002.)
    const plain = fields.filter((key) => typenames.every((typename) => !this.schema.field(typename, key)?.args.length));
    const light = plain.filter((key) => !heavy.includes(key));
    // (And deprecated ones, where others are: an example typed so would be reported again, TACTIQL1372.)
    const examples = this.schema.keyExamples(typenames, light);
    const narrow = (examples.length ? examples.slice(0, 3) : light.length ? light.slice(0, 3) : (plain.length ? plain : fields).slice(0, 1)).map((key) => `'${key}'`).join(' | ');
    this.narrowedKeys.set(keyOf(at), { key: this.text(expression), narrow, line: this.lineOf(at) });
    this.report('warning', codes.wideKey, at,
      `"${this.text(at)}" can read ${fields.length} fields of ${typenames.join(' or ')} by "${this.text(expression)}" (${fields.join(', ')}), so each is selected wherever this is read` +
      (heavy.length ? `, ${heavy.map((name) => `"${name}"`).join(', ')} with ${heavy.length === 1 ? 'its' : 'their'} key fields and what is read from ${heavy.length === 1 ? 'it' : 'them'}, a list for every item` : '') +
      `. Type the key as the names of the fields it reads (for example ${narrow}), or read each field by name.`,
      { recipe: 'narrow-key' });
  }

  /** (`cast`: the one name the code casts the key to, see `castToOneName`.) */
  private keysOfType(expression: Ast.Node, at: Ast.Node, report: boolean, cast?: string): string[] | undefined {
    const { TypeFlags } = this.host.backend.sync;
    const type = this.typeAt(expression);
    const members = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
    const keys: string[] = [];
    // Literal types: a string or number literal, each member of a union of them.
    const literals = (type: Sync.Type): string[] | undefined => {
      const each = type.flags & TypeFlags.Union ? (type as Sync.UnionOrIntersectionType).getTypes() : [type];
      const out: string[] = [];
      for (const one of each) {
        if (one.flags & TypeFlags.StringLiteral) out.push((one as Sync.StringLiteralType).value);
        else if (one.flags & TypeFlags.NumberLiteral) out.push(String((one as Sync.NumberLiteralType).value));
        else return undefined;
      }
      return out;
    };
    let passed: string[] | null | undefined;
    for (const member of members) {
      const literal = member.flags & TypeFlags.TypeParameter ? undefined : literals(member);
      if (literal) {
        keys.push(...literal);
        continue;
      }
      // A parameter of a function of the project (`by(key)` returning `(todo) => todo[key]`, also generic): what its calls pass.
      passed ??= this.keysPassed(expression) ?? null;
      if (passed) {
        this.typeDispatched = true;
        this.typeDispatchedBy.add(expression);
        return passed;
      }
      // `<K extends 'text' | 'id'>(key: K)` passed what the compiler cannot tell: what its constraint allows.
      const constraint = member.flags & TypeFlags.TypeParameter ? this.constraintOf(member) : undefined;
      const allowed = constraint && constraint !== member ? literals(constraint) : undefined;
      if (allowed) keys.push(...allowed);
      else {
        if (report) this.report('error', codes.computedKey, at,
          `Cannot tell which field "${this.text(at)}" reads: the key "${this.text(expression)}" is not a string literal or a union of them${cast ? `, and the cast to ${cast} does not make it that name` : ''}. ` +
          `Read the field by name (x.${'name'}), or type the key as the field names it can be ('id' | 'name').`,
          { recipe: this.skipOuter(expression).kind === this.kind.Identifier && this.declarationOf(this.skipOuter(expression) as Ast.Identifier)?.kind === this.kind.Parameter
            ? 'type-key' : 'read-by-name' });
        return undefined;
      }
    }
    return keys;
  }

  /**
   * The keys the calls of a function pass for its parameter `expression` names: undefined
   * unless every reference to the function is a call passing a key the compiler can tell
   * (see `Compiler.keysPassed`), and the function never assigns the parameter.
   */
  protected keysPassed(expression: Ast.Node): string[] | undefined {
    const k = this.kind;
    const node = this.skipOuter(expression);
    if (node.kind !== k.Identifier) return undefined;
    const parameter = this.declarationOf(node);
    if (parameter?.kind !== k.Parameter || (parameter as Ast.ParameterDeclaration).dotDotDotToken || (parameter as Ast.ParameterDeclaration).name.kind !== k.Identifier) return undefined;
    const fn = parameter.parent;
    if (!fn || !this.isFnNode(fn) || !fn.body || isExternalPath(fn.getSourceFile().fileName)) return undefined;
    const name = ((parameter as Ast.ParameterDeclaration).name as Ast.Identifier).text;
    let assigned = false;
    const visit = (child: Ast.Node): void => {
      if (assigned) return;
      const target = this.isAssignment(child) ? child.left
        : child.kind === k.PrefixUnaryExpression || child.kind === k.PostfixUnaryExpression ? (child as Ast.PrefixUnaryExpression).operand : undefined;
      const inner = target && this.skipOuter(target);
      if (inner?.kind === k.Identifier && (inner as Ast.Identifier).text === name) assigned = true;
      else child.forEachChild(visit);
    };
    visit(fn.body);
    if (assigned) return undefined;
    return this.host.keysPassed(fn, fn.parameters.indexOf(parameter as Ast.ParameterDeclaration));
  }

  /** The keys a call passes at `index` (its default, `fallback`, where it passes none), for `Compiler.keysPassed`; undefined for one the compiler cannot tell. */
  keysAt(call: Ast.CallExpression, index: number, fallback: Ast.Node | undefined): string[] | undefined {
    const args = call.arguments.slice(0, index + 1);
    if (args.some((arg) => arg.kind === this.kind.SpreadElement)) return undefined;
    const arg = call.arguments[index];
    if (!arg) return fallback ? this.keysOf(fallback, fallback, false) : undefined;
    return this.keysOf(arg, arg, false);
  }

  protected unionValues(values: readonly Value[]): Value {
    if (values.length === 1) return values[0]!;
    const targets = values.flatMap((value) => value.targets);
    return targets.length ? { targets: dedupeTargets(targets) } : EMPTY;
  }
}
