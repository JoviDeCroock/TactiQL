/** Objects a module writes and hands straight to what may be out of the compiler's sight. */
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import type { Ast } from '../../checker/backend.ts';
import { isExternalPath } from '../builtins.ts';
import { declarationOf, typeAt } from '../checker-access.ts';
import { skipOuter } from '../syntax-helpers.ts';
import { mayHoldSchema } from './passed-through.ts';

/**
 * Whether the module writes an object that may hold data in what a component the compiler may not know is given
 * (`<Provider value={{ todo }}>`) or in what it throws. Two rules ask that of the object as it is written, whatever its type
 * is: the component has to be one the compiler can name (`spreadTagged`), and what a `throw` hands to its `catch` is lost
 * (`checkThrown`). So a module can have one of the two to say with no type of the schema in it, and nothing of the schema
 * known to reach it.
 */
export function handsLooseObject(mod: ModuleAnalysis): boolean {
  const k = mod.kind;
  const object = (value: Ast.Node | undefined): Ast.Node[] => (value && skipOuter(mod, value).kind === k.ObjectLiteralExpression ? [value] : []);
  const inBraces = (node: Ast.Node | undefined): Ast.Node[] => (node?.kind === k.JsxExpression ? object((node as Ast.JsxExpression).expression) : []);
  const given = (attributes: Ast.JsxAttributes): Ast.Node[] => attributes.properties.flatMap((attribute) =>
    attribute.kind === k.JsxSpreadAttribute ? object((attribute as Ast.JsxSpreadAttribute).expression) : inBraces((attribute as Ast.JsxAttribute).initializer));
  const loose = (node: Ast.Node): boolean => {
    let tag: Ast.Node | undefined;
    let objects: Ast.Node[] = [];
    if (node.kind === k.ThrowStatement) objects = object((node as Ast.ThrowStatement).expression);
    else if (node.kind === k.JsxSelfClosingElement) {
      tag = (node as Ast.JsxSelfClosingElement).tagName;
      objects = given((node as Ast.JsxSelfClosingElement).attributes);
    } else if (node.kind === k.JsxElement) {
      const { openingElement, children } = node as Ast.JsxElement;
      tag = openingElement.tagName;
      objects = [...given(openingElement.attributes), ...children.flatMap(inBraces)];
    }
    return objects.length > 0 && !(tag && isNamed(mod, tag)) && objects.some((each) => mayHoldSchema(mod, each));
  };
  const hands = (node: Ast.Node): boolean => loose(node) || !!node.forEachChild((child) => hands(child) || undefined);
  return hands(mod.sourceFile);
}

/** Whether what a tag renders is known by its name: an element, a function or class, or what a package declares as one component. */
function isNamed(mod: ModuleAnalysis, tag: Ast.Node): boolean {
  const k = mod.kind;
  if (tag.kind !== k.Identifier) return false;
  if (/^[a-z]/.test((tag as Ast.Identifier).text)) return true;
  const declared = declarationOf(mod, tag);
  if (!declared || declared.kind === k.FunctionDeclaration || declared.kind === k.ClassDeclaration) return true;
  if (!isExternalPath(declared.getSourceFile().fileName)) return false;
  const type = typeAt(mod, tag);
  return !mod.facts.isContext(type) && mod.facts.callSignaturesOf(type).length > 0;
}
