/**
 * Schema data handed to a function or component of the project at a place typed loosely: `unknown`, `object`, `{}`,
 * `Record<string, unknown>`, also with `null` or `undefined` beside it, the item of a list, or a member below the
 * parameter (`props: { data: readonly unknown[] }`, recharts' `ComponentProps<typeof BarChart>`, whose rows are
 * `unknown`). The type says nothing of the fields, so the body decides: it is walked as a generic helper's is
 * (`checkBody`, generic-effects.ts), from the uses that hold the data, with `LooseRelations` saying what the code it is
 * handed to does with it. What it reads (`'title' in x`, then `x.title`; a cast) is selected at the hand-off; handed whole
 * to the language's readers of every field it is TACTIQL1351, to a package's function or element TACTIQL1352, as the same
 * data handed there in typed code is; a use the walk does not follow is said at the hand-off.
 *
 * This module finds where the walk starts when the data sits below a member of the parameter: the reads of that member
 * (`props.data`), the names a pattern binds it to (`({ data }) =>`, `const { data } = props`), and the uses of the
 * object holding it that hand that object on whole (`{...props}`, `rest` of `({ title, ...rest })`), which the walk
 * follows as a container of the data. Nothing here asks the checker (see SOUNDNESS.md).
 */
import { ELEMENT } from './analyze-tables.ts';
import type { Ast } from '../checker/backend.ts';
import type { GenericFn } from './generic-effects.ts';

export interface HolderRelations {
  readonly kind: typeof Ast.SyntaxKind;
  /** The references to a binding, in its own file. */
  uses(name: Ast.Identifier): readonly Ast.Node[];
  /** Whether a name is declared `const` (or `using`). */
  isConst(name: Ast.Node): boolean;
}

export type StartRole = 'item' | 'list' | 'box';

export interface HolderStarts {
  readonly starts: { node: Ast.Node; role: StartRole }[];
  /** A use of the object holding the data that the walk cannot start from (a `let` it is assigned to, a default): said. */
  readonly unfollowed?: Ast.Node;
}

/** How deep the walk goes through consts and patterns of the object that holds the data. */
const DEPTH = 6;

/**
 * Where data at member path `path` of a parameter or a getter call is used in `fn`: a read of
 * that member down to the data is a start of role `role`; the object holding it handed on whole is a start of role `box`.
 */
export function holderStarts(fn: GenericFn, index: number | Ast.Node, path: readonly string[], role: 'item' | 'list', relations: HolderRelations): HolderStarts {
  const k = relations.kind;
  const starts: { node: Ast.Node; role: StartRole }[] = [];
  let unfollowed: Ast.Node | undefined;
  const isWrapper = (node: Ast.Node) => node.kind === k.ParenthesizedExpression || node.kind === k.NonNullExpression ||
    node.kind === k.AsExpression || node.kind === k.SatisfiesExpression || node.kind === k.TypeAssertionExpression;
  const memberName = (node: Ast.Node | undefined): string | undefined => {
    if (!node) return undefined;
    if (node.kind === k.Identifier || node.kind === k.StringLiteral || node.kind === k.NoSubstitutionTemplateLiteral || node.kind === k.NumericLiteral) {
      return (node as Ast.Identifier).text;
    }
    return undefined;
  };
  /** A node that holds the object at `rest` above the data (`rest` empty: the data itself). */
  const holder = (node: Ast.Node, rest: readonly string[], depth: number): void => {
    if (!rest.length) {
      starts.push({ node, role });
      return;
    }
    if (depth > DEPTH) {
      unfollowed ??= node;
      return;
    }
    let use = node;
    while (use.parent && isWrapper(use.parent)) use = use.parent;
    const parent = use.parent;
    if (parent?.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).expression === use) {
      // `props.data` reads down to the data; `props.width`, `props.onSelect(...)` another member.
      if (rest[0] === ELEMENT) starts.push({ node: use, role: 'list' });
      else if ((parent as Ast.PropertyAccessExpression).name.text === rest[0]) holder(parent, rest.slice(1), depth);
      return;
    }
    if (parent?.kind === k.ElementAccessExpression && (parent as Ast.ElementAccessExpression).expression === use) {
      const name = memberName((parent as Ast.ElementAccessExpression).argumentExpression);
      // (A member by a key the compiler cannot tell may be the data's: the object, followed whole.)
      if (rest[0] === ELEMENT) holder(parent, rest.slice(1), depth);
      else if (name === undefined) starts.push({ node: use, role: 'box' });
      else if (name === rest[0]) holder(parent, rest.slice(1), depth);
      return;
    }
    if (parent?.kind === k.VariableDeclaration && (parent as Ast.VariableDeclaration).initializer === use) {
      const declaration = parent as Ast.VariableDeclaration;
      if (!relations.isConst(declaration.name)) {
        unfollowed ??= use;
        return;
      }
      bind(declaration.name, rest, depth + 1);
      return;
    }
    // Handed on whole (a spread, an argument, returned, kept in an object): a container of the data, followed as one.
    starts.push({ node: use, role: 'box' });
  };
  /** A name or a pattern bound to the object at `rest` above the data. */
  const bind = (name: Ast.BindingName, rest: readonly string[], depth: number): void => {
    if (name.kind === k.Identifier) {
      for (const use of relations.uses(name as Ast.Identifier)) {
        if (use === name) continue;
        holder(use, rest, depth);
      }
      return;
    }
    // (The data itself taken apart by a pattern of the parameter, `({ data: { title } })`, or a list pattern: not followed.)
    if (name.kind !== k.ObjectBindingPattern || !rest.length) {
      unfollowed ??= name;
      return;
    }
    for (const element of (name as Ast.ObjectBindingPattern).elements) {
      const binding = element as Ast.BindingElement;
      if (!binding.name) continue;
      // `...rest` holds every member the pattern does not name: the data's too, unless named.
      if (binding.dotDotDotToken) {
        const named = (name as Ast.ObjectBindingPattern).elements.some((other) => other !== element &&
          memberName((other as Ast.BindingElement).propertyName ?? (other as Ast.BindingElement).name) === rest[0]);
        if (!named) bind(binding.name!, rest, depth + 1);
        continue;
      }
      const property = binding.propertyName ?? binding.name;
      const member = memberName(property);
      if (member === undefined) {
        // (`{ [key]: value }`: a member the compiler cannot tell, which may be the data.)
        unfollowed ??= binding;
        continue;
      }
      if (member !== rest[0]) continue;
      bind(binding.name!, rest.slice(1), depth + 1);
    }
  };
  if (typeof index !== 'number') {
    holder(index, path, 0);
    return { starts, ...(unfollowed ? { unfollowed } : {}) };
  }
  const parameter = fn.parameters[index];
  if (!parameter || !fn.body) return { starts, unfollowed: parameter ?? fn };
  if (!path.length && parameter.name.kind === k.Identifier) {
    for (const use of relations.uses(parameter.name as Ast.Identifier)) if (use !== parameter.name) starts.push({ node: use, role });
    return { starts, ...(unfollowed ? { unfollowed } : {}) };
  }
  bind(parameter.name, path, 0);
  return { starts, ...(unfollowed ? { unfollowed } : {}) };
}

/**
 * Whether the body of `fn` lets the value a binding named `name` holds out of the type it is declared with, by the syntax
 * alone: a cast of it (`(t as any).text`, `<Todo>t`), an `in` test of it (`'text' in t`), a read of it by a key that is
 * no literal (`t[key]`), or a binding of it declared any (`const held: any = t`). A parameter typed by plain values that
 * does so is walked as one typed `unknown` is (see `followLoose`): its type no longer says what is read.
 */
export function letsOut(fn: GenericFn, name: string, kind: typeof Ast.SyntaxKind): boolean {
  const k = kind;
  const named = (node: Ast.Node | undefined): boolean => {
    let at = node;
    while (at && (at.kind === k.ParenthesizedExpression || at.kind === k.NonNullExpression)) at = (at as Ast.ParenthesizedExpression).expression;
    return at?.kind === k.Identifier && (at as Ast.Identifier).text === name;
  };
  let found = false;
  const visit = (node: Ast.Node): void => {
    if (found) return;
    if ((node.kind === k.AsExpression || node.kind === k.TypeAssertionExpression) && named((node as Ast.AsExpression).expression)) found = true;
    else if (node.kind === k.BinaryExpression && (node as Ast.BinaryExpression).operatorToken.kind === k.InKeyword && named((node as Ast.BinaryExpression).right)) found = true;
    else if (node.kind === k.ElementAccessExpression && named((node as Ast.ElementAccessExpression).expression)) {
      const key = (node as Ast.ElementAccessExpression).argumentExpression;
      found = key.kind !== k.StringLiteral && key.kind !== k.NoSubstitutionTemplateLiteral && key.kind !== k.NumericLiteral;
    } else if (node.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).type?.kind === k.AnyKeyword && named((node as Ast.VariableDeclaration).initializer)) found = true;
    else node.forEachChild(visit);
  };
  if (fn.body) visit(fn.body);
  return found;
}
