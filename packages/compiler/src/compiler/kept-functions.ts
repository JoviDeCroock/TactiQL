/**
 * The functions put where a function that is called comes from, through the whole project: from the callee back to the table,
 * class, context, store or prop that holds it (see function-origins.ts), and to each place that puts one there.
 */
import '../analysis/analysis-frames.ts';
import { isWrapperOf, makesElement } from '../analysis/syntax-helpers.ts';
import type { CallLike, FnNode } from '../analysis/analysis-types.ts';
import type { Holder, Made, Origins } from '../analysis/callbacks/function-origins.ts';
import type { Ast } from '../checker/backend.ts';
import { keyOf } from '../shared/node-keys.ts';
import { CallSites } from './call-sites.ts';

export interface KeptFunctionsFound {
  readonly fns: readonly { readonly fn: FnNode; readonly weak: boolean }[];
  /** See `Origins.made`. */
  readonly made: readonly Made[];
  /** Whether a key that was looked for is cast there. */
  readonly cast: boolean;
  /** The names of such keys, where they are written there. */
  readonly names: readonly string[];
  /** Whether one may come from where the compiler does not look. */
  readonly open: boolean;
  /** The files of what was searched for: a module that names it anew may put another there. */
  readonly searched: ReadonlySet<string>;
  /** The modules asked what they put there. */
  readonly asked: ReadonlySet<string>;
}

/** How many holders one search goes through: more, and what is left counts as `open`. */
const MOST = 400;

const idOf = ({ declaration, path, weak, only, keys }: Holder) => `${keyOf(declaration)}:${path.join('.')}:${weak ? 'weak' : ''}:${only ?? ''}:${keys}`;

const madeId = ({ value, path }: Made) => `${keyOf(value)}:${path.join('.')}`;

export abstract class KeptFunctions extends CallSites {
  /** Whether only tests import a file (in `Dependents`). */
  abstract testOnlyForDispatch(file: string): boolean;

  /** `inTest`: whether what only tests put there counts. */
  functionsKept(origins: Origins, inTest = false): KeptFunctionsFound {
    if (!origins.holders.length) return { ...origins, searched: new Set(), asked: new Set() };
    // (May be asked for on the way to its own answer: `shows[key](key)`.)
    const { value: found } = this.keptFunctions.get(`${inTest}:${origins.holders.map(idOf).join('|')}`, () => this.searchKept(origins, inTest));
    const direct = origins.fns.filter(({ fn }) => !found.fns.some((each) => keyOf(each.fn) === keyOf(fn)));
    const made = origins.made.filter((one) => !found.made.some((each) => madeId(each) === madeId(one)));
    return { ...found, fns: [...direct, ...found.fns], made: [...made, ...found.made], open: found.open || origins.open, cast: found.cast || origins.cast, names: [...new Set([...origins.names, ...found.names])] };
  }

  private searchKept(origins: Origins, inTest: boolean): KeptFunctionsFound {
    const fns = new Map<string, { fn: FnNode; weak: boolean }>();
    const made = new Map<string, Made>();
    const seen = new Set<string>();
    const queue: Holder[] = [];
    const [searched, asked] = [new Set<string>(), new Set<string>()];
    let [open, cast] = [false, false];
    const names = new Set<string>();
    const add = (each: Origins | undefined, weak: boolean) => {
      if (!each || each.open) open = true;
      if (each?.cast) cast = true;
      for (const name of each?.names ?? []) names.add(name);
      for (const one of each?.fns ?? []) {
        const key = keyOf(one.fn);
        if (!fns.get(key) || fns.get(key)!.weak) fns.set(key, { fn: one.fn, weak: weak || one.weak });
      }
      for (const one of each?.made ?? []) made.set(madeId(one), one);
      for (const one of each?.holders ?? []) {
        const holder = weak && !one.weak ? { ...one, weak } : one;
        // (Followed as a sure one before: nothing more to find.)
        if (seen.has(idOf(holder)) || seen.has(idOf({ ...holder, weak: false }))) continue;
        seen.add(idOf(holder));
        if (queue.length < MOST) queue.push(holder);
        else open = true;
      }
    };
    add({ ...origins, fns: [], made: [], cast: false, names: [], open: false }, false);
    this.projectWideLookup = true;
    const k = this.backend.ast.SyntaxKind;
    const ask = (node: Ast.Node) => {
      const { fileName } = node.getSourceFile();
      if (!inTest && this.testOnlyForDispatch(fileName)) {
        searched.add(fileName);
        return undefined;
      }
      asked.add(fileName);
      return this.analysisOf(fileName);
    };
    for (const holder of queue) {
      const { declaration, only, weak } = holder;
      searched.add(declaration.getSourceFile().fileName);
      if (only !== 'given' && only !== 'called') add(ask(declaration)?.originsAt(holder), weak);
      if (declaration.kind === k.Parameter && only !== 'given') {
        const { sites, all } = this.sitesOf(declaration.parent as FnNode, searched);
        if (!all) open = true;
        for (const site of sites) {
          const analysis = ask(site);
          if (analysis) add(analysis.originsAt(holder, site), weak);
        }
        // (`constructor(private readonly show: Show)`: what is put in the member, too.)
        if (!(declaration as Ast.ParameterDeclaration).modifiers?.length) continue;
      }
      if (only === 'made' || only === 'result') continue;
      for (const name of this.namesOf(declaration)) {
        if (!name || this.notAUse(name)) continue;
        const analysis = ask(name);
        if (analysis?.refersTo(name, declaration)) add(analysis.originsAt(holder, name), weak);
      }
    }
    return { fns: [...fns.values()], made: [...made.values()], open, cast, names: [...names], searched, asked };
  }

  /** Each reference to what a declaration names. */
  private namesOf(declaration: Ast.Node): readonly (Ast.Node | undefined)[] {
    const k = this.backend.ast.SyntaxKind;
    const { name } = declaration as Ast.PropertyDeclaration;
    // (A function without a name of its own is called by that of what it is put in.)
    const literal = declaration.kind === k.ArrowFunction || declaration.kind === k.FunctionExpression;
    const named = literal ? this.analysisOf(declaration.getSourceFile().fileName)?.namedBy(declaration) : declaration;
    if (!named) return [];
    if (name?.kind !== k.PrivateIdentifier) return this.usagesOf(named).map((usage) => usage.name.resolve());
    // `#shows`: in its class alone, where the language service does not look.
    const found: Ast.Node[] = [];
    const visit = (node: Ast.Node): void => {
      if (node.kind === k.PrivateIdentifier && node !== name && (node as Ast.PrivateIdentifier).text === name.text) found.push(node);
      node.forEachChild(visit);
    };
    visit(declaration.parent);
    return found;
  }

  /** Where a function is called or rendered, by any name it goes by: a method, a member of an object, one handed on as a prop. `all`: whether that is everywhere. */
  private sitesOf(fn: FnNode, searched: Set<string>): { sites: CallLike[]; all: boolean } {
    const k = this.backend.ast.SyntaxKind;
    const sites = new Map<string, CallLike>();
    let all = true;
    const queue: Ast.Node[] = [];
    const enqueue = (declaration: Ast.Node) => {
      if (queue.some((each) => keyOf(each) === keyOf(declaration))) return;
      if (queue.length < MOST) queue.push(declaration);
      else all = false;
    };
    const follow = (value: Ast.Node) => {
      const named = this.analysisOf(value.getSourceFile().fileName)?.namedBy(value);
      if (named) enqueue(named);
      else all = false;
    };
    // (A callback handed to a call: what it is run with is asked of the call.)
    // One of the project runs it by the name of its parameter.
    const named = this.analysisOf(fn.getSourceFile().fileName)?.namedBy(fn);
    if (named?.kind !== k.Parameter && this.handedToCall(fn)) return { sites: [], all: true };
    follow(fn);
    for (const declaration of queue) {
      searched.add(declaration.getSourceFile().fileName);
      for (const usage of this.usagesOf(declaration)) {
        const name = usage.name.resolve();
        if (!name || (this.notAUse(name) && !usage.call)) continue;
        if (!this.analysisOf(name.getSourceFile().fileName)?.refersTo(name, declaration)) continue;
        const call = usage.call?.resolve();
        if (call && (call.kind === k.CallExpression || call.kind === k.NewExpression)) {
          sites.set(keyOf(call), call as Ast.CallExpression);
          continue;
        }
        const { parent } = name;
        if (!parent) continue;
        if (parent.kind === k.NewExpression && (parent as Ast.NewExpression).expression === name) sites.set(keyOf(parent), parent as Ast.NewExpression);
        else if (parent.kind === k.ExpressionWithTypeArguments) {
          // `class Mine extends Base`: made by `new Mine()`, or by what its constructor hands to `super()`.
          const made = parent.parent?.parent as Ast.ClassDeclaration | undefined;
          const own = made?.members?.find((each) => each.kind === k.Constructor);
          if (own) for (const call of superCalls(k, own)) sites.set(keyOf(call), call);
          else if (made?.members) enqueue(made);
        } else if (parent.kind === k.JsxSelfClosingElement || parent.kind === k.JsxOpeningElement) sites.set(keyOf(parent), parent as Ast.JsxOpeningElement);
        else if (parent.kind === k.BindingElement) {
          if ((parent as Ast.BindingElement).name?.kind === k.Identifier) enqueue(parent);
        } else if (parent.kind === k.ShorthandPropertyAssignment) {
          enqueue(parent);
          const written = this.analysisOf(parent.getSourceFile().fileName)?.namedBy(parent);
          if (written) enqueue(written);
        } else if (parent.kind === k.JsxClosingElement || (parent as Ast.PropertyAssignment).name === name && parent.kind !== k.PropertyAccessExpression) continue;
        else {
          // Handed on by that name (`{ add }`, `<Row onAdd={add} />`, `const put = this.add`).
          let value = parent.kind === k.PropertyAccessExpression && (parent as Ast.PropertyAccessExpression).name === name ? parent : name;
          while (value.parent && isWrapperOf(k, value.parent)) value = value.parent;
          // (`<Ui.Row />`, of a namespace import.)
          if (value.parent?.kind === k.JsxSelfClosingElement || value.parent?.kind === k.JsxOpeningElement) sites.set(keyOf(value.parent), value.parent as Ast.JsxOpeningElement);
          else if (makesElement(k, value.parent) && (value.parent as Ast.CallExpression).arguments[0] === value) sites.set(keyOf(value.parent), value.parent as Ast.CallExpression);
          else if (value.parent?.kind !== k.PropertyAccessExpression) follow(value);
        }
      }
    }
    return { sites: [...sites.values()], all };
  }

  private handedToCall(fn: FnNode): boolean {
    const k = this.backend.ast.SyntaxKind;
    if (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression) return false;
    let node: Ast.Node = fn;
    while (node.parent && isWrapperOf(k, node.parent)) node = node.parent;
    if (node.parent?.kind !== k.CallExpression) return false;
    while (node.parent && (isWrapperOf(k, node.parent) || node.parent.kind === k.CallExpression)) node = node.parent;
    // (`const Row = memo((props) => ...)`, `const add = useCallback((show) => ...)`: called by that name.)
    return node.parent?.kind !== k.VariableDeclaration && node.parent?.kind !== k.PropertyAssignment;
  }
}

/** The calls of `super()` in a constructor. */
function superCalls(k: typeof Ast.SyntaxKind, constructor: Ast.Node): Ast.CallExpression[] {
  const found: Ast.CallExpression[] = [];
  const visit = (node: Ast.Node): void => {
    if (node.kind === k.CallExpression && (node as Ast.CallExpression).expression.kind === k.SuperKeyword) found.push(node as Ast.CallExpression);
    node.forEachChild(visit);
  };
  visit(constructor);
  return found;
}
