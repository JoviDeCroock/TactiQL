/**
 * The syntax of the types a function of the project writes for its parameters, read without the checker: where a
 * function handed to it is called with one of its own type parameters (see `genericPlace` in fragment-owners.ts).
 */
import { ELEMENT } from './analyze-tables.ts';
import type { FnNode } from './analysis-types.ts';
import type { Ast } from '../checker/backend.ts';

/**
 * For `genericPlace`, by the syntax alone: whether the type a function of the project writes for a parameter has, at
 * `path` into it, a function whose parameter `index` names one of its type parameters or its class's (`handler: (value:
 * E[K]) => void`, `formats: { [key: string]: (value: V) => string }`). Undefined where a name of a type stands on the way
 * (an alias, an interface), which the checker answers.
 */
export function writtenGeneric(kind: typeof Ast.SyntaxKind, nameOfProperty: (name: Ast.Node | undefined) => string | undefined, callee: FnNode,
  type: Ast.TypeNode, path: readonly string[], index: number): boolean | undefined {
  const k = kind;
  const own = new Set<string>();
  for (let scope: Ast.Node | undefined = callee; scope; scope = scope.parent) {
    for (const declared of (scope as { typeParameters?: Ast.NodeArray<Ast.TypeParameterDeclaration> }).typeParameters ?? []) own.add(declared.name.text);
    if (scope.kind === k.ClassDeclaration || scope.kind === k.ClassExpression || scope.kind === k.SourceFile) break;
  }
  const mentions = (node: Ast.Node): boolean => (node.kind === k.TypeReference && (node as Ast.TypeReferenceNode).typeName.kind === k.Identifier &&
    own.has(((node as Ast.TypeReferenceNode).typeName as Ast.Identifier).text)) || !!node.forEachChild((child) => mentions(child) || undefined);
  // One type, past parentheses, `readonly` and `undefined` or `null` beside it; undefined for a union of more.
  const one = (node: Ast.TypeNode | undefined): Ast.TypeNode | undefined => {
    if (!node) return undefined;
    if (node.kind === k.ParenthesizedType) return one((node as Ast.ParenthesizedTypeNode).type);
    if (node.kind !== k.UnionType) return node;
    const members = (node as Ast.UnionTypeNode).types.filter((member) => member.kind !== k.UndefinedKeyword &&
      !(member.kind === k.LiteralType && (member as Ast.LiteralTypeNode).literal.kind === k.NullKeyword));
    return members.length === 1 ? one(members[0]) : undefined;
  };
  let at: Ast.Node | undefined = one(type);
  for (const segment of path) {
    if (!at) return undefined;
    if (at.kind === k.TypeOperator) at = one((at as Ast.TypeOperatorNode).type);
    if (!at) return undefined;
    if (segment === ELEMENT) {
      if (at.kind !== k.ArrayType) return undefined;
      at = one((at as Ast.ArrayTypeNode).elementType);
      continue;
    }
    if (at.kind !== k.TypeLiteral) return undefined;
    const members = (at as Ast.TypeLiteralNode).members;
    const member = members.find((each) => nameOfProperty((each as { name?: Ast.Node }).name) === segment) ??
      members.find((each) => each.kind === k.IndexSignature);
    if (!member) return false;
    at = member.kind === k.MethodSignature ? member : one((member as Ast.PropertySignatureDeclaration | Ast.IndexSignatureDeclaration).type);
  }
  if (!at) return undefined;
  if (at.kind !== k.FunctionType && at.kind !== k.MethodSignature) return at.kind === k.TypeReference || at.kind === k.TypeQuery ? undefined : false;
  const parameter = (at as Ast.FunctionTypeNode).parameters[index];
  return !!parameter?.type && !parameter.dotDotDotToken && mentions(parameter.type);
}
