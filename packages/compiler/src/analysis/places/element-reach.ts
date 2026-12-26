/**
 * Where an element goes once it is written: to the DOM and React alone, or to code that may clone it with other props.
 */
import type { ElementReach } from '../analysis-results.ts';
import type { Ast } from '../../checker/backend.ts';
import { packageAt, RENDERERS } from '../../project/package-clones.ts';
import { same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { exportedAs, isContextCreation } from '../ambient-values.ts';
import { isConstName } from '../bindings/assignments.ts';
import { componentOf, usesOf } from '../argument-sites.ts';
import { isFunctionBoundary, skipOuter } from '../syntax-helpers.ts';
import { isArrayCallback } from '../hoisting/page-parameters.ts';
import { calleeTarget } from '../returns/settled-bindings.ts';
import { declarationOf } from '../checker-access.ts';
import { nameOfProperty } from '../module-syntax.ts';

/** How many components and consts an element is followed through. */
const MAX_REACH = 6;
const NOWHERE: ElementReach = { files: [], unseen: false };
const UNSEEN: ElementReach = { files: [], unseen: true };

const joined = (reaches: readonly ElementReach[]): ElementReach => ({
  files: [...new Set(reaches.flatMap((each) => each.files))].sort(),
  unseen: reaches.some((each) => each.unseen),
});

/**
 * Where the element at `start` goes (see `PassedValues.leaves`): the packages' components it is given to, by the files
 * that declare them, as a child or a prop, also through components of the project that render it; `unseen` when it may go
 * anywhere (a call it is an argument of, a tag chosen as the code runs). Asked only once a condition reads a prop the
 * element does not have, by the linker.
 */
export function elementReach(mod: ModuleAnalysis, start: number): ElementReach {
  const element = mod.leaving.get(start);
  return element ? reachOf(mod, element, 0) : UNSEEN;
}

function reachOf(mod: ModuleAnalysis, node: Ast.Node, depth: number): ElementReach {
  if (depth > MAX_REACH) return UNSEEN;
  const k = mod.kind;
  // Inside an object or a function a prop holds (`columns={[{ cell: <Tab /> }]}`): a component of the project may take it out.
  let inside = false;
  let at = node;
  for (;;) {
    const parent: Ast.Node | undefined = at.parent;
    if (!parent) return UNSEEN;
    switch (parent.kind) {
      case k.ParenthesizedExpression:
      case k.AsExpression:
      case k.SatisfiesExpression:
      case k.NonNullExpression:
      case k.ConditionalExpression:
      case k.JsxExpression:
      case k.ArrayLiteralExpression:
        break;
      case k.BinaryExpression: {
        const operator = (parent as Ast.BinaryExpression).operatorToken.kind;
        if (operator !== k.AmpersandAmpersandToken && operator !== k.BarBarToken && operator !== k.QuestionQuestionToken) return UNSEEN;
        break;
      }
      case k.PropertyAssignment:
      case k.ObjectLiteralExpression:
        inside = true;
        break;
      case k.JsxFragment:
        return NOWHERE;
      case k.JsxElement:
        return givenTo(mod, (parent as Ast.JsxElement).openingElement, 'children', inside, depth);
      case k.JsxAttribute: {
        const name = (parent as Ast.JsxAttribute).name;
        return givenTo(mod, parent.parent.parent as Ast.JsxOpeningElement, name.kind === k.Identifier ? (name as Ast.Identifier).text : undefined, inside, depth);
      }
      case k.VariableDeclaration: {
        const { name, initializer } = parent as Ast.VariableDeclaration;
        // (Exported, it may be given to anything in another module.)
        if (inside || !same(initializer, at) || name.kind !== k.Identifier || !isConstName(mod, name) || exportedAs(mod, parent as Ast.VariableDeclaration)) return UNSEEN;
        return joined(usesOf(mod, name as Ast.Identifier).map((use) => reachOf(mod, use, depth + 1)));
      }
      case k.ReturnStatement:
      case k.ArrowFunction: {
        let fn: Ast.Node | undefined = parent;
        while (fn && !isFunctionBoundary(mod, fn)) fn = fn.parent;
        if (!fn) return UNSEEN;
        if (isArrayCallback(mod, fn)) {
          at = fn.parent;
          continue;
        }
        if (rendered(mod, fn)) return NOWHERE;
        if (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression) return UNSEEN;
        inside = true;
        at = fn;
        continue;
      }
      default:
        return UNSEEN;
    }
    at = parent;
  }
}

/** Whether a function is a component by its name, a wrapper's argument included (`const Row = memo(() => ...)`): only React holds what it returns. */
function rendered(mod: ModuleAnalysis, fn: Ast.Node): boolean {
  const k = mod.kind;
  const own = (fn as Ast.FunctionDeclaration).name;
  if (own) return own.kind === k.Identifier && (/^[A-Z]/.test((own as Ast.Identifier).text) || (fn.kind === k.MethodDeclaration && (own as Ast.Identifier).text === 'render'));
  let at = fn.parent;
  while (at.kind === k.CallExpression || at.kind === k.ParenthesizedExpression) at = at.parent;
  if (at.kind === k.ExportAssignment) return true;
  const name = at.kind === k.VariableDeclaration ? (at as Ast.VariableDeclaration).name : undefined;
  return name?.kind === k.Identifier && /^[A-Z]/.test((name as Ast.Identifier).text);
}

/**
 * A context of the project (`const Theme = createContext('light')`), whose element `<Theme value>` provides it: made by
 * React's or Preact's `createContext`, not by a function of that name of the project or another package.
 */
function makesContext(mod: ModuleAnalysis, declaration: Ast.Node): boolean {
  const k = mod.kind;
  const made = declaration.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
  if (!isContextCreation(mod, made)) return false;
  const symbol = calleeTarget(mod, (skipOuter(mod, made!) as Ast.CallExpression).expression, 'literal')?.symbol;
  return !!symbol?.declarations.length && symbol.declarations.every(({ path }) => RENDERERS.has(packageAt(path)?.name ?? ''));
}

/** Where what `opening` is given as `prop` goes. */
function givenTo(mod: ModuleAnalysis, opening: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement, prop: string | undefined, inside: boolean, depth: number): ElementReach {
  const k = mod.kind;
  const tag = skipOuter(mod, opening.tagName);
  if (tag.kind === k.Identifier && /^[a-z]/.test((tag as Ast.Identifier).text)) return NOWHERE;
  if (tag.kind === k.JsxNamespacedName) return NOWHERE;
  const declaration = tag.kind === k.Identifier || tag.kind === k.PropertyAccessExpression ? declarationOf(mod, tag) : undefined;
  if (declaration && makesContext(mod, declaration)) return NOWHERE;
  const declared = declaration?.getSourceFile().fileName;
  const from = declared === undefined ? undefined : packageAt(declared);
  if (from) return RENDERERS.has(from.name) ? NOWHERE : { files: [declared!], unseen: false };
  const fn = componentOf(mod, opening);
  if (!fn?.body || prop === undefined || inside) return UNSEEN;
  const parameter = fn.parameters[0];
  if (!parameter) return NOWHERE;
  const uses: Ast.Node[] = [];
  if (parameter.name.kind === k.Identifier) {
    for (const use of usesOf(mod, parameter.name as Ast.Identifier)) {
      const parent = use.parent;
      if (parent?.kind !== k.PropertyAccessExpression || !same((parent as Ast.PropertyAccessExpression).expression, use)) return UNSEEN;
      if ((parent as Ast.PropertyAccessExpression).name.text === prop) uses.push(parent);
    }
  } else if (parameter.name.kind === k.ObjectBindingPattern) {
    for (const element of (parameter.name as Ast.ObjectBindingPattern).elements) {
      const key = element.propertyName ? nameOfProperty(mod, element.propertyName) : (element.name as Ast.Identifier).text;
      // The rest of the props holds it, unless it is taken out by name before.
      if (element.dotDotDotToken && !uses.length) return UNSEEN;
      if (key !== prop || element.dotDotDotToken) continue;
      if (element.name?.kind !== k.Identifier) return UNSEEN;
      uses.push(...usesOf(mod, element.name as Ast.Identifier));
      if (!uses.length) return NOWHERE;
    }
  } else return UNSEEN;
  return joined(uses.map((use) => reachOf(mod, use, depth + 1)));
}

