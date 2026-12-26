/**
 * Components a loader names: `lazy(() => import('./Row'))`, `dynamic(...)`, and why a loader is not followed.
 */
import { dirname } from 'node:path';
import type { Entry } from '../analysis-results.ts';
import type { FnNode } from '../analysis-types.ts';
import type { Ast } from '../../checker/backend.ts';
import type { LoadedCode } from '../../ir.ts';
import { RENDER_HOOK_PACKAGES } from '../analyze-tables.ts';
import { isExternalPath } from '../builtins.ts';
import { loadedBy, loaderArgument, loadsModule, replacedBy, type Loaded } from '../../project/loader.ts';
import { MANIFESTS } from '../../shared/own-packages.ts';
import { MemberWrites } from './member-writes.ts';

export abstract class LoadedComponents extends MemberWrites {
  private readonly lazyComponents = new Map<Ast.CallExpression, { fn: FnNode; loaded: Loaded } | 'unread' | undefined>();

  /**
   * The component a library call made from a loader renders (`lazy(() => import('./Details'))`, `memo` of one,
   * `dynamic(...)` of `next/dynamic`): the export of the module the loader loads (`loadedBy`), the loader written in
   * the call or held in a `const` (of this module or one it imports). The code comes later; the data does not: what
   * the component reads is selected where it is rendered, as for a static import. `unread` for a loader the compiler
   * cannot read (a specifier not written out, a loader handed in, a module outside the project); undefined for a call
   * handed no loader.
   */
  lazyComponent(call: Ast.CallExpression): { fn: FnNode; loaded: Loaded } | 'unread' | undefined {
    // Asked of every call a value may come from, several times each: the syntax first, the checker only for a loader.
    if (this.lazyComponents.has(call)) return this.lazyComponents.get(call);
    const found = this.readLazyComponent(call);
    this.lazyComponents.set(call, found);
    return found;
  }

  private readLazyComponent(call: Ast.CallExpression): { fn: FnNode; loaded: Loaded } | 'unread' | undefined {
    const k = this.kind;
    const first = loaderArgument(k, call);
    if (!first) return undefined;
    // A function written in the call that loads no module (`useMemo(() => ...)`, `map((todo) => ...)`): no loader.
    if (this.isFunctionLiteral(this.skipOuter(first)) && !loadsModule(k, this.skipOuter(first))) return undefined;
    const loader = this.constLoader(first);
    if (!loader) return undefined;
    const loaded = loadedBy(k, loader);
    // A loader handed in (a prop, a parameter) is told by its type where the error needs it: see `unreadLoader`.
    // (Options whose `loader` a spread after it may replace, `dynamic({ loader: a, ...options })`, read as none: see `loaderArgument`.)
    if (!loaded) return (this.isFunctionLiteral(loader) || loader.kind === k.ObjectLiteralExpression) && loadsModule(k, loader) && this.isExternalCall(call) ? 'unread' : undefined;
    if (!this.isExternalCall(call)) return undefined;
    const target = this.symbolAt(loaded.specifier)?.declarations[0]?.resolve()?.getSourceFile().fileName;
    if (!target || isExternalPath(target)) return 'unread';
    for (const declaration of this.host.exportsNamed(target, loaded.name)) {
      const fn = this.functionFromDeclaration(declaration);
      if (fn) return { fn, loaded };
    }
    return 'unread';
  }

  /** The loader a `lazy()` / `dynamic()` argument is: itself, or what the `const` it names holds (of this module or one it imports). */
  private constLoader(node: Ast.Node): Ast.Node | undefined {
    const k = this.kind;
    let loader = this.skipOuter(node);
    for (let depth = 0; depth < 8 && loader.kind === k.Identifier; depth++) {
      const declaration = this.declarationOf(loader);
      const initializer = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (!initializer) break;
      loader = this.skipOuter(initializer);
    }
    return loader;
  }

  /** Whether a library call is made from a loader the compiler cannot read (`lazyComponent`'s `unread`, or a loader handed in by its type). */
  protected unreadLoader(call: Ast.CallExpression): boolean {
    const lazy = this.lazyComponent(call);
    if (lazy) return lazy === 'unread';
    const first = loaderArgument(this.kind, call);
    const loader = first && this.constLoader(first);
    return !!loader && !this.isFunctionLiteral(loader) && this.isExternalCall(call) && this.isLoader(loader);
  }

  /**
   * The `lazy()` / `dynamic()` call a JSX tag renders the function of `entry` through (`const Details = lazy(() => import('./Details'))`,
   * `memo(lazy(...))`), as written, for `tactiql why`, and what it imports; undefined when it renders it some other way.
   */
  protected lazyThrough(tag: Ast.Node, entry: Entry): { through: string; loads: LoadedCode } | undefined {
    const k = this.kind;
    const visit = (expression: Ast.Node, depth: number): Ast.CallExpression | undefined => {
      if (depth > 6) return undefined;
      const node = this.skipOuter(expression);
      if (node.kind === k.Identifier) {
        const declaration = this.declarationOf(node);
        const initializer = declaration?.kind === k.VariableDeclaration ? (declaration as Ast.VariableDeclaration).initializer : undefined;
        return initializer ? visit(initializer, depth + 1) : undefined;
      }
      if (node.kind !== k.CallExpression || !this.isExternalCall(node as Ast.CallExpression)) return undefined;
      const lazy = this.lazyComponent(node as Ast.CallExpression);
      if (lazy && lazy !== 'unread') {
        const loaded = this.host.entryFor(lazy.fn);
        return loaded?.file === entry.file && loaded.name === entry.name ? node as Ast.CallExpression : undefined;
      }
      for (const argument of (node as Ast.CallExpression).arguments) {
        const found = visit(argument, depth + 1);
        if (found) return found;
      }
      return undefined;
    };
    const call = visit(tag, 0);
    const lazy = call && this.lazyComponent(call);
    if (!call || !lazy || lazy === 'unread') return undefined;
    const { specifier } = lazy.loaded;
    return {
      through: (call.getSourceFile().fileName === this.file ? this.text(call) : this.foreignText(call)).replace(/\s+/g, ' '),
      loads: { specifier: specifier.text, file: specifier.getSourceFile().fileName, ...(this.isReactLazy(call) ? {} : { loader: this.loaderStart(call) }) },
    };
  }

  /** `lazy()` of React or Preact, which bundlers leave as it is: the only function of theirs whose result renders what a loader loads. */
  private isReactLazy(call: Ast.CallExpression): boolean {
    const path = this.signatureOf(call).declaration?.path;
    return !!path && RENDER_HOOK_PACKAGES.has(MANIFESTS.nearest(dirname(path))?.name ?? '');
  }

  /** Where the loader function of a call starts, when it is written at the top of this module (`dynamic(() => import('./Details'))`); -1 otherwise. */
  private loaderStart(call: Ast.CallExpression): number {
    const first = loaderArgument(this.kind, call);
    const loader = first && this.constLoader(first);
    if (!loader || loader.kind === this.kind.MethodDeclaration || loader.getSourceFile().fileName !== this.file) return -1;
    for (let node = loader.parent; node; node = node.parent) if (this.isFunctionBoundary(node)) return -1;
    return loader.getStart(this.sourceFile);
  }

  /** Why the loader of a `lazy()` / `dynamic()` call is not read (see `lazyComponent`), for its error. */
  protected unreadLoaderWhy(call: Ast.CallExpression): string {
    const k = this.kind;
    let loader = loaderArgument(k, call);
    for (let depth = 0; loader && depth < 8 && loader.kind === k.Identifier; depth++) {
      const declaration = this.declarationOf(loader);
      const initializer = declaration?.kind === k.VariableDeclaration && this.isConstName((declaration as Ast.VariableDeclaration).name)
        ? (declaration as Ast.VariableDeclaration).initializer : undefined;
      if (!initializer) return `"${this.text(loader)}" is handed in, not written where the component is made`;
      loader = this.skipOuter(initializer);
    }
    // `dynamic({ loader: a, ...options })`: what is spread after it may replace it.
    const options = loader && this.skipOuter(loader);
    const replacing = options?.kind === k.ObjectLiteralExpression ? replacedBy(k, options as Ast.ObjectLiteralExpression, 'loader') : undefined;
    if (replacing) return `"${this.text(replacing)}" is written after its \`loader\` and may replace it`;
    if (!loader || !this.isFunctionLiteral(loader)) return `"${loader ? this.text(loader) : 'its loader'}" is not a function written out`;
    // `.then((m) => ({ default: m.Details, ...m.override }))`: what is spread after `default` may replace it.
    let overridden: Ast.Node | undefined;
    const objects = (node: Ast.Node): void => {
      if (overridden) return;
      if (node.kind === k.ObjectLiteralExpression) overridden = replacedBy(k, node as Ast.ObjectLiteralExpression, 'default');
      node.forEachChild(objects);
    };
    objects(loader);
    if (overridden) return `"${this.text(overridden)}" is written after \`default\` and may replace the component`;
    let load: Ast.CallExpression | undefined;
    const visit = (node: Ast.Node): void => {
      if (load) return;
      if (node.kind === k.CallExpression && (node as Ast.CallExpression).expression.kind === k.ImportKeyword) load = node as Ast.CallExpression;
      else node.forEachChild(visit);
    };
    visit(loader);
    const specifier = load?.arguments[0] && this.skipOuter(load.arguments[0]);
    if (!specifier) return `"${this.text(loader)}" loads no module with \`import()\``;
    if (specifier.kind !== k.StringLiteral && specifier.kind !== k.NoSubstitutionTemplateLiteral) return `the path it loads, "${this.text(specifier)}", is not written out`;
    const target = this.symbolAt(specifier)?.declarations[0]?.resolve()?.getSourceFile().fileName;
    if (!target || isExternalPath(target)) return `it loads "${(specifier as Ast.StringLiteral).text}", which is not a module of the project`;
    return `"${this.text(loader)}" takes the component some other way`;
  }

  /** Whether a library call's argument is a loader: a function that loads a module (`import()`), or a value of a type taking nothing and returning a promise. */
  private isLoader(node: Ast.Node): boolean {
    const k = this.kind;
    const value = this.skipOuter(node);
    if (this.isFunctionLiteral(value) && loadsModule(k, value)) return true;
    return this.facts.callSignaturesOf(this.withoutNullish(this.typeAt(value))).some((signature) => signature.parameters.length === 0 &&
      !!this.facts.propertySymbol(this.withoutNullish(this.checker.getReturnTypeOfSignature(signature)), 'then'));
  }
}
