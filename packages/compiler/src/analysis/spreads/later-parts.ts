/**
 * `<Later>`: the parts of a response that may come after the rest, where one is allowed, and the reads around it.
 */
import type { LaterSite } from '../analysis-results.ts';
import type { CallLike, FnNode } from '../analysis-types.ts';
import { laterRefusal } from '../analyze-messages.ts';
import type { Ast } from '../../checker/backend.ts';
import { LATER } from '../../schema/codegen.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { type RootIR } from '../../ir.ts';
import { graphqlName } from '../../project/module-names.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { calleeMember, diagnosticAt, isFnNode, isFunctionBoundary, qualifiedName, reportAt, skipOuter, textOf } from '../syntax-helpers.ts';
import { declarationOf, nameNodeOf, symbolAt } from '../checker-access.ts';
import { isArrayCallback } from '../hoisting/page-parameters.ts';
import { functionName, nameOfProperty } from '../module-syntax.ts';
import { nodeAt } from '../owners/owner-guards.ts';

/** Whether a JSX tag is a parameter (`(Read) => <Read />`, `({ Read }) => <Read />`), named after the component it is rather than itself. */
export function parameterTag(mod: ModuleAnalysis, element: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement): boolean {
  const k = mod.kind;
  const tag = skipOuter(mod, element.tagName);
  if (tag.kind !== k.Identifier) return false;
  let declaration: Ast.Node | undefined = declarationOf(mod, tag);
  while (declaration && (declaration.kind === k.BindingElement || declaration.kind === k.ObjectBindingPattern || declaration.kind === k.ArrayBindingPattern)) declaration = declaration.parent;
  return declaration?.kind === k.Parameter;
}

/** Whether a JSX opening tag names the generated module's `Later` (also through an alias or a re-export). */
function isLaterTag(mod: ModuleAnalysis, element: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement): boolean {
  const name = nameNodeOf(mod, element.tagName);
  if (!name) return false;
  let symbol = symbolAt(mod, name);
  if (!symbol) return false;
  if (symbol.flags & mod.host.backend.sync.SymbolFlags.Alias) symbol = mod.facts.aliased(symbol);
  return symbol.name === LATER && symbol.declarations.some((declaration) => declaration.path === mod.host.generatedPath);
}

/**
 * The `<Later>` element a JSX element is rendered inside of while the same function renders
 * (through callbacks of array methods, which run right away): what it spreads is a part.
 */
export function laterAround(mod: ModuleAnalysis, node: Ast.Node): Ast.JsxElement | undefined {
  const k = mod.kind;
  for (let child: Ast.Node = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (isFunctionBoundary(mod, parent)) {
      if (!isArrayCallback(mod, parent)) return undefined;
      continue;
    }
    // Its own tag and attributes are not inside it: `<Later>` is not inside itself, and what
    // `pending` or `fallback` renders shows while the part is on its way, so it comes with the first.
    if (parent.kind === k.JsxElement && !same((parent as Ast.JsxElement).openingElement, child) && isLaterTag(mod, (parent as Ast.JsxElement).openingElement)) {
      mod.laterElements.set((parent as Ast.JsxElement).openingElement.getStart(mod.sourceFile), parent as Ast.JsxElement);
      return parent as Ast.JsxElement;
    }
  }
  return undefined;
}

/**
 * TACTIQL1346: a part in a mutation's or a subscription's result, said at the element. Its result
 * comes whole (a mutation's is awaited once, each event of a subscription is one), so nothing could
 * show a part of it earlier. The spread is fetched with the rest.
 */
export function laterRefused(mod: ModuleAnalysis, root: RootIR, element: Ast.Node): boolean {
  if (root.kind !== 'operation' || root.operation === 'query') return false;
  const name = textOf(mod, (element as Ast.JsxOpeningElement).tagName);
  reportAt(mod, 'error', codes.laterNotBuilt, element, laterRefusal(root.operation, name), { recipe: 'outside-later' });
  return true;
}

/**
 * The checks of `<Later>` once every spread is known: the schema has `@defer` (TACTIQL1347); no read
 * of schema data runs inside it in the parent's render (TACTIQL1344); it defers something (TACTIQL1345);
 * what each site is given can be handed to it (TACTIQL1346).
 */
export function checkLater(mod: ModuleAnalysis, calls: readonly CallLike[]): void {
  const k = mod.kind;
  const elements = calls.filter((call): call is Ast.JsxOpeningElement => call.kind === k.JsxOpeningElement && isLaterTag(mod, call));
  const selfClosing = calls.filter((call): call is Ast.JsxSelfClosingElement => call.kind === k.JsxSelfClosingElement && isLaterTag(mod, call));
  for (const element of selfClosing) {
    reportAt(mod, 'warning', codes.laterDefersNothing, element,
      `<${LATER} /> has no children: it defers nothing. Put the component that reads the slow fields inside it: <${LATER} pending={...}><Comments todo={todo} /></${LATER}>.`, { recipe: 'component-inside' });
  }
  if (!elements.length) return;
  if (!mod.schema.canDefer) {
    for (const element of elements) {
      reportAt(mod, 'error', codes.laterNoDefer, element.tagName,
        `The schema does not declare @defer, so a response cannot come in parts and <${LATER}> cannot defer what is inside it. ` +
        "If the server answers @defer although its SDL leaves the directive out, say so in the config: later: 'defer'. " +
        `If it does not, use ${'QueryBoundary'} and give the slow part a query of its own.`, { recipe: 'config-later' });
    }
    return;
  }
  for (const element of elements) {
    const later = element.parent as Ast.JsxElement;
    const start = later.getStart(mod.sourceFile);
    const sites = mod.laterSites.filter((site) => site.later.start === start);
    for (const site of sites) {
      if (!('reason' in site.of)) continue;
      mod.diagnostics.push(diagnosticAt(mod, 'error', codes.laterNotBuilt, site.element.start, site.element.end,
        `What <${mod.sourceFile.text.slice(site.element.start + 1).match(/^[\w$.]+/)?.[0] ?? 'it'}> is given inside <${LATER}> cannot be handed to <${LATER}> yet: ${site.of.reason}. ` +
        `Compute it before <${LATER}> (const first = ...; then <${LATER}>...<Comments todo={first} /></${LATER}>), or put <${LATER}> inside the component that computes it.`,
        { recipe: 'outside-later' }));
    }
    const reads = laterReads(mod, later, sites);
    for (const read of reads) {
      const text = textOf(mod, read);
      reportAt(mod, 'error', codes.laterRead, read,
        `"${text}" is read inside <${LATER}> while ${laterOwner(mod, later)} renders, before the part arrives: it is fetched with the first part, ` +
        `and <${LATER}> does not wait for it. Read it in a component rendered inside <${LATER}> and give that component the object ` +
        `(<CommentCount todo={todo} /> reading ${text.replace(/^[\w$]+/, 'todo')}), or read it outside <${LATER}>.`, { recipe: 'component-inside' });
    }
    if (!sites.length && !reads.length && !mod.laterWays.some((way) => way.later === start)) {
      // A tag given data whose component the compiler could not tell (TACTIQL1007, TACTIQL1055 at it): said so, not "no component".
      const unknown = [...mod.unknownTags].find(([at]) => at >= element.end && at < later.closingElement.pos)?.[1];
      if (unknown) {
        reportAt(mod, 'warning', codes.laterDefersNothing, element.tagName,
          `<${LATER}> defers nothing: the compiler could not tell which component <${unknown}> inside it is (the error at <${unknown}> says why), ` +
          `so nothing inside it is a part, and it renders with the rest of the response. Render each component by its name inside <${LATER}> ` +
          `(<${LATER} pending={...}><Comments todo={todo} /></${LATER}>), or pick it from a list or object of the project written out (const readers = [Comments, Done]).`,
          { recipe: 'component-inside' });
        continue;
      }
      reportAt(mod, 'warning', codes.laterDefersNothing, element.tagName,
        `<${LATER}> defers nothing: no component inside it is given data of a query, so it renders what is inside it with the rest of the response, a QueryBoundary. ` +
        `Put the component that reads the slow fields inside it (<${LATER} pending={...}><Comments todo={todo} /></${LATER}>), or use QueryBoundary.`, { recipe: 'component-inside' });
    }
  }
}

/** The function a `<Later>` element is in, for messages. */
function laterOwner(mod: ModuleAnalysis, later: Ast.Node): string {
  const fn = laterFunction(mod, later);
  return (fn && functionName(mod, fn)) ?? 'the component';
}

/**
 * Reads of schema data inside a `<Later>` element that run while its function renders (in it, or
 * in callbacks of array methods), that are not on the way to what a site is given (`todo={todo.author}`,
 * the list a `.map` inside it renders rows of), nor of key fields (`key={todo.id}`), which come first.
 */
function laterReads(mod: ModuleAnalysis, later: Ast.JsxElement, sites: readonly LaterSite[]): Ast.Node[] {
  const out: Ast.Node[] = [];
  // The way to what each site is given: the value itself, and the list an array method inside
  // `<Later>` renders the site for (`todos.filter((todo) => todo.done)` in `.map((todo) => <Row todo={todo} />)`).
  const ways: { start: number; end: number }[] = [...sites.map((site) => site.value), ...mod.laterWays];
  for (const site of sites) {
    let node: Ast.Node | undefined = nodeAt(mod, site.element.start, site.element.end);
    for (; node && node.pos >= later.pos && node.end <= later.end; node = node.parent) {
      if (!isFunctionBoundary(mod, node) || !isArrayCallback(mod, node)) continue;
      const receiver = calleeMember(mod, (node.parent as Ast.CallExpression).expression)?.receiver;
      if (receiver) ways.push({ start: receiver.getStart(mod.sourceFile), end: receiver.end });
    }
  }
  const onTheWay = (node: Ast.Node) => {
    const start = node.getStart(mod.sourceFile);
    return ways.some((way) => way.start <= start && node.end <= way.end);
  };
  const visit = (node: Ast.Node): void => {
    if (isFunctionBoundary(mod, node) && !isArrayCallback(mod, node)) return;
    const entry = mod.provenance.get(keyOf(node));
    if (entry?.field && entry.lands.some((land) => !land.structural)) {
      const keys = entry.lands.flatMap((land) => mod.host.identityOf(land.set.type));
      if (entry.field !== '__typename' && !keys.includes(entry.field) && !onTheWay(node)) {
        out.push(node);
        return;
      }
    }
    node.forEachChild(visit);
  };
  // (Not its attributes: `pending` and `fallback` render instead of the children, with the first part.)
  for (const child of later.children) visit(child);
  return out;
}

/** The function a `<Later>` element is written in, for its label: not a callback of an array method. */
function laterFunction(mod: ModuleAnalysis, later: Ast.Node): FnNode | undefined {
  for (let parent = later.parent; parent; parent = parent.parent) {
    if (isFunctionBoundary(mod, parent) && !isArrayCallback(mod, parent)) return isFnNode(mod, parent) ? parent : undefined;
  }
  return undefined;
}

/**
 * Records a fragment spread inside `<Later>` and returns its label: `<Function>_<Component>`, then
 * `_2`, `_3` for further sites of the same pair in one function, in source order. A second fragment
 * the same element spreads (a component with two data props) takes the next number.
 */
export function laterSite(mod: ModuleAnalysis, later: Ast.JsxElement, element: Ast.JsxOpeningElement | Ast.JsxSelfClosingElement, site: Ast.Node, fragment: string, file: string, resolved?: string): string {
  const k = mod.kind;
  const start = element.getStart(mod.sourceFile);
  const id = `${start}#${file}#${fragment}`;
  const known = mod.laterLabels.get(id);
  if (known) return known;
  const fn = laterFunction(mod, later);
  // The function, after its module as a fragment's name has it (`Row` in Row.tsx, `list_Row` in
  // list.tsx): a document's parts are told apart by their labels, and module names are as unique as
  // fragment names are (TACTIQL2001). The compiled `$parts` of this module holds the label, so it cannot
  // depend on which other modules an operation spreads beside it.
  const owner = qualifiedName(mod, (fn && functionName(mod, fn)) ?? undefined);
  const component = (tag: Ast.Node) => graphqlName(textOf(mod, tag).split('.').at(-1)!);
  // (A tag bound by a value, `<Read>`: the component it is this time, so each one it may be has a label of its own.)
  const name = resolved !== undefined ? graphqlName(resolved) : component(element.tagName);
  // Every element of that component inside a `<Later>` of the function, in source order.
  const elements: number[] = [];
  const visit = (node: Ast.Node, inside: boolean): void => {
    if (isFunctionBoundary(mod, node) && !same(node, fn) && !isArrayCallback(mod, node)) return;
    if (node.kind === k.JsxElement && isLaterTag(mod, (node as Ast.JsxElement).openingElement)) inside = true;
    if ((node.kind === k.JsxSelfClosingElement || node.kind === k.JsxOpeningElement) && inside &&
        component((node as Ast.JsxOpeningElement).tagName) === name && !isLaterTag(mod, node as Ast.JsxOpeningElement)) {
      elements.push(node.getStart(mod.sourceFile));
    }
    node.forEachChild((child) => visit(child, inside));
  };
  visit(fn ?? mod.sourceFile, false);
  const base = `${owner}_${name}`;
  const index = elements.indexOf(start);
  let label = index > 0 ? `${base}_${index + 1}` : base;
  const taken = new Set(mod.laterSites.map((other) => other.label));
  for (let n = Math.max(index, 0) + elements.length + 1; taken.has(label); n++) label = `${base}_${n}`;
  mod.laterLabels.set(id, label);
  const opening = later.openingElement;
  mod.laterSites.push({
    later: { start: later.getStart(mod.sourceFile), end: later.end, attributes: opening.attributes.end },
    label, fragment, file,
    element: { start, end: element.end },
    value: { start: site.getStart(mod.sourceFile), end: site.end },
    of: laterOf(mod, site, later),
  });
  return label;
}

/**
 * What the compiled `<Later>` is handed for a site (see `LaterSite.of`): the value passed when
 * everything it names is in scope at `<Later>`; for an item of a list mapped inside it
 * (`{todos.map((todo) => <Row todo={todo} />)}`), the list and `*`.
 */
function laterOf(mod: ModuleAnalysis, site: Ast.Node, later: Ast.JsxElement): LaterSite['of'] {
  const k = mod.kind;
  const node = skipOuter(mod, site);
  const inScope = (expression: Ast.Node): boolean => {
    let ok = true;
    const visit = (child: Ast.Node): void => {
      if (!ok) return;
      if (child.kind === k.Identifier) {
        const parent = child.parent;
        // (A property's name is no binding.)
        if (parent && parent.kind === k.PropertyAccessExpression && same((parent as Ast.PropertyAccessExpression).name, child)) return;
        if (parent && parent.kind === k.PropertyAssignment && same((parent as Ast.PropertyAssignment).name, child)) return;
        const declaration = declarationOf(mod, child);
        // (Declared in the expression itself, a callback's parameter: evaluated again with it.)
        const own = declaration && declaration.pos >= expression.pos && declaration.end <= expression.end;
        if (declaration && !own && declaration.getSourceFile().fileName === mod.file && declaration.pos >= later.pos && declaration.end <= later.end) ok = false;
        return;
      }
      child.forEachChild(visit);
    };
    visit(expression);
    return ok;
  };
  if (inScope(node)) return { start: node.getStart(mod.sourceFile), end: node.end, path: [] };
  // An item of a list an array method inside `<Later>` is given: the list, every item.
  const path: string[] = [];
  let at: Ast.Node = node;
  while (at.kind === k.PropertyAccessExpression) {
    path.unshift(nameOfProperty(mod, (at as Ast.PropertyAccessExpression).name) ?? '?');
    at = skipOuter(mod, (at as Ast.PropertyAccessExpression).expression);
  }
  const declaration = at.kind === k.Identifier ? declarationOf(mod, at) : undefined;
  const fn = declaration?.kind === k.Parameter ? declaration.parent : undefined;
  if (fn && isArrayCallback(mod, fn) && same((fn as Ast.ArrowFunction).parameters[0], declaration)) {
    const member = calleeMember(mod, (fn.parent as Ast.CallExpression).expression);
    const receiver = member?.receiver;
    if (receiver) {
      const outer = laterOf(mod, receiver, later);
      if (!('reason' in outer)) return { ...outer, path: [...outer.path, '*', ...path] };
    }
  }
  return { reason: `"${textOf(mod, site)}" is computed inside <${LATER}>` };
}

