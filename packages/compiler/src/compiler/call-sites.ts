/**
 * The calls of a function across the program, writers of its lists and members, and what a callback parameter is bound
 * to.
 */
import { basename } from 'node:path';
import '../analysis/analysis-frames.ts';
import { isWrapperOf } from '../analysis/syntax-helpers.ts';
import { CLONE, MAX_CALLBACK_HOPS } from '../analysis/analyze-tables.ts';
import { type FnNode, type PropertyValues } from '../analysis/analysis-types.ts';
import { type Binders, type ClonedProps, type Member, type Passed } from '../analysis/analysis-results.ts';
import { CallerIndex, DEFAULT_READ } from '../project/callers.ts';
import { type Ast, type Sync } from '../checker/backend.ts';
import type { Called, Effects } from '../analysis/generic-effects.ts';
import type { HandedOn } from '../analysis/positions/handed-on.ts';
import { entered, NAMED, NAMED_ANYHOW, ownFrame, within } from '../checker/text-reads.ts';
import { same } from '../shared/node-keys.ts';
import { Readers } from './readers.ts';

export abstract class CallSites extends Readers {
  /** The modules whose text can write a member of the name (in `Dependents`). */
  protected abstract filesSpelling(name: string): Set<string>;

  /** The caller index, brought up to date with this snapshot's files. */
  protected callerIndex(): CallerIndex {
    if (!this.indexFresh) {
      // It reads every file; what it answers is recorded as names and importers, so the reads stay with it.
      within(ownFrame(), () => this.callers.refresh(this.program, this.api));
      this.indexFresh = true;
    }
    return this.callers;
  }

  /** The caller index of the current program, for questions about one part of the project (see scope.ts). */
  callerIndexOfProgram(): CallerIndex {
    return this.callerIndex();
  }

  position(node: Ast.Node): string {
    const file = node.getSourceFile().fileName;
    const at = this.analysisOf(file)?.diagnostic('error', '', node.getStart(node.getSourceFile()), node.end, '');
    return at ? `${basename(file)}:${at.line}:${at.column}` : basename(file);
  }

  /**
   * Where a function is called or rendered in the project, found through its declaration:
   * the function itself, or the const it is assigned to, also when wrapped in a library
   * call (`const Row = memo(function Row() { ... })`).
   */
  protected callSitesOf(fn: FnNode): readonly (Ast.CallExpression | Ast.NewExpression | Ast.JsxSelfClosingElement | Ast.JsxOpeningElement)[] {
    const k = this.backend.ast.SyntaxKind;
    const key = `${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}`;
    return this.callSites.get(key, () => {
      let declaration: Ast.Node | undefined = fn;
      if (fn.kind === k.ArrowFunction || fn.kind === k.FunctionExpression) {
        let node = fn.parent;
        while (
          node &&
          (isWrapperOf(k, node) || node.kind === k.CallExpression)
        ) {
          node = node.parent;
        }
        declaration = node && node.kind === k.VariableDeclaration ? node : undefined;
      }
      const sites: (Ast.CallExpression | Ast.NewExpression | Ast.JsxSelfClosingElement | Ast.JsxOpeningElement)[] = [];
      if (declaration) this.projectWideLookup = true;
      for (const usage of declaration ? this.usagesOf(declaration) : []) {
        const call = usage.call?.resolve();
        if (call && (call.kind === k.CallExpression || call.kind === k.NewExpression)) {
          sites.push(call as Ast.CallExpression);
          continue;
        }
        // JSX: the reference is the tag name.
        const name = usage.name.resolve();
        const element = name?.parent;
        if (element && (element.kind === k.JsxSelfClosingElement || element.kind === k.JsxOpeningElement) &&
            (element as Ast.JsxSelfClosingElement).tagName.pos === name.pos && (element as Ast.JsxSelfClosingElement).tagName.end === name.end) {
          sites.push(element as Ast.JsxSelfClosingElement);
        }
      }
      return sites;
    });
  }

  /**
   * The keys the calls of a function pass at `index` (`by('text')` for `by(key)`), for a computed
   * key read through that parameter: undefined unless a declaration or `const` names the function
   * and every reference to it besides imports, exports and `typeof` is a call passing a key the
   * compiler can tell (`ModuleAnalysis.keysAt`).
   */
  keysPassed(fn: FnNode, index: number, callers?: Set<string>): string[] | undefined {
    const k = this.backend.ast.SyntaxKind;
    const declaration = this.namingDeclaration(fn);
    if (!declaration) return undefined;
    // A key passed around a cycle of calls (`ping(xs, key)` calls `pong(xs, key)`, which calls `ping(xs, key)`): asked
    // again while it is being searched, it is one the compiler cannot tell.
    const searching = `${fn.getSourceFile().fileName}:${fn.pos}:${index}`;
    if (this.searchingKeys.has(searching)) return undefined;
    this.searchingKeys.add(searching);
    try {
      const keys = new Set<string>();
      this.projectWideLookup = true;
      for (const usage of this.usagesOf(declaration)) {
        const call = usage.call?.resolve();
        if (call?.kind === k.CallExpression) {
          callers?.add(call.getSourceFile().fileName);
          const found = this.analysisOf(call.getSourceFile().fileName)?.keysAt(call as Ast.CallExpression, index, fn.parameters[index]?.initializer);
          if (!found) return undefined;
          for (const key of found) keys.add(key);
          continue;
        }
        if (!this.notAUse(usage.name.resolve())) return undefined;
      }
      return keys.size ? [...keys].sort() : undefined;
    } finally {
      this.searchingKeys.delete(searching);
    }
  }

  /** Every reference to a function's declaration, searched for in the whole program once per snapshot: each question about its callers starts from them. */
  protected usagesOf(declaration: Ast.Node): readonly Sync.SignatureUsage[] {
    const key = `${declaration.getSourceFile().fileName}:${declaration.kind}:${declaration.pos}:${declaration.end}`;
    return this.usages.get(key, () => {
      // A file with none of these names, and imports that stay as they are, holds no reference to it.
      const k = this.backend.ast.SyntaxKind;
      const named = (declaration as Ast.FunctionDeclaration).name;
      const names = named?.kind === k.Identifier ? this.callerIndex().namesFor((named as Ast.Identifier).text, k) : undefined;
      if (!names) entered(NAMED_ANYHOW);
      else for (const name of names) entered(NAMED + (name === 'default' ? DEFAULT_READ : name));
      // (`export default function useIt`: by no rename.)
      if ((declaration as Ast.FunctionDeclaration).modifiers?.some((modifier) => modifier.kind === k.DefaultKeyword)) entered(NAMED + DEFAULT_READ);
      return this.languageService.getSignatureUsage(declaration);
    });
  }

  /** The declaration or `const` that names a function, for `getSignatureUsage`: undefined for a method or a callback. */
  private namingDeclaration(fn: FnNode): Ast.Node | undefined {
    const k = this.backend.ast.SyntaxKind;
    if (fn.kind === k.FunctionDeclaration) return (fn as Ast.FunctionDeclaration).name ? fn : undefined;
    if (fn.kind !== k.ArrowFunction && fn.kind !== k.FunctionExpression) return undefined;
    let node = fn.parent;
    while (node && isWrapperOf(k, node)) node = node.parent;
    return node?.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).name.kind === k.Identifier ? node : undefined;
  }

  /** Whether a reference to a function uses it: not its own name, an import or export of it, or `typeof` it. */
  protected notAUse(name: Ast.Node | undefined): boolean {
    const k = this.backend.ast.SyntaxKind;
    const parent = name?.parent;
    if (!name || !parent) return true;
    return parent.kind === k.ImportSpecifier || parent.kind === k.ExportSpecifier || parent.kind === k.ImportClause || parent.kind === k.TypeQuery ||
      parent.kind === k.ExportAssignment || ((parent.kind === k.FunctionDeclaration || parent.kind === k.VariableDeclaration) &&
      (parent as Ast.FunctionDeclaration).name?.pos === name.pos);
  }

  /**
   * Where what a function of the project returns may be changed out of sight, for a list or
   * object it returns (`return columns`): undefined when every reference to the function is a
   * call whose result is only read (`unreadUse` at each call), else the first that
   * is not. A function no declaration or `const` names (a method, a callback) is referenced where
   * the compiler does not look: the function itself.
   */
  returnedUse(fn: FnNode): Ast.Node | undefined {
    const k = this.backend.ast.SyntaxKind;
    const key = `${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}`;
    return this.returnedUses.get(key, () => {
      const declaration = this.namingDeclaration(fn);
      let use: Ast.Node | undefined = declaration ? undefined : fn;
      if (declaration) this.projectWideLookup = true;
      for (const usage of declaration ? this.usagesOf(declaration) : []) {
        if (use) break;
        const call = usage.call?.resolve();
        const name = usage.name.resolve();
        if (call?.kind === k.CallExpression) {
          use = this.analysisOf(call.getSourceFile().fileName)?.resultUse(call as Ast.CallExpression) ?? undefined;
          continue;
        }
        // Its own name, an import or export of it, `typeof` it: no use of what it returns.
        if (!this.notAUse(name)) use = name;
      }
      return use;
    }, { value: undefined });
  }

  /**
   * Whether every reference to a function of the project is a call of it, whose result is only called in turn, or a member of it
   * is (`const { save } = useSave(); await save(input)`): what it returns then stays in the modules that import it. Not for one
   * no declaration or `const` names, nor for one that nothing calls (a framework may).
   */
  resultCalled(fn: FnNode): boolean {
    const k = this.backend.ast.SyntaxKind;
    const declaration = this.namingDeclaration(fn);
    if (!declaration) return false;
    this.projectWideLookup = true;
    let calls = 0;
    for (const usage of this.usagesOf(declaration)) {
      const call = usage.call?.resolve();
      if (call?.kind !== k.CallExpression) {
        if (this.notAUse(usage.name.resolve())) continue;
        return false;
      }
      if (!this.analysisOf(call.getSourceFile().fileName)?.resultCalled(call as Ast.CallExpression)) return false;
      calls++;
    }
    return calls > 0;
  }

  listWriter(variable: Ast.VariableDeclaration, elsewhere = false): Ast.Node | undefined {
    const home = variable.getSourceFile().fileName;
    const key = `${home}:${variable.pos}:${variable.end}${elsewhere ? ':elsewhere' : ''}`;
    return this.listWriters.get(key, () => {
      let writer: Ast.Node | undefined;
      // Every module that can name it, in a stable order: the one named in a message does not depend on the request.
      for (const file of this.modulesNamingVariable(variable)) {
        if (elsewhere && file === home) continue;
        // (The generated schema module has no analysis, and writes nothing of the project.)
        writer = this.analysisOf(file)?.writesList(variable);
        if (writer) break;
      }
      // A module that loads it with `import()` or `require()` may change it under any name.
      if (!writer) {
        this.watchesImporters.add(home);
        for (const file of [...this.callerIndex().importersOf(home)].sort()) {
          if (file === home) continue;
          writer = this.analysisOf(file)?.dynamicLoadOf(home);
          if (writer) break;
        }
      }
      return writer;
    });
  }

  exportsNamed(file: string, name: string): readonly Ast.Node[] {
    return this.exportsOf(file).filter((entry) => entry.name === name && entry.module === undefined).map((entry) => entry.declaration);
  }

  mapUse(variable: Ast.VariableDeclaration): { node: Ast.Node; changed: boolean } | 'unseen' | undefined {
    const home = variable.getSourceFile().fileName;
    const key = `${home}:${variable.pos}:${variable.end}`;
    return this.mapUses.get(key, () => {
      let use: { node: Ast.Node; changed: boolean } | 'unseen' | undefined;
      // Every module that can name it, in a stable order: the one named in a message does not depend on the request.
      for (const file of this.modulesNamingVariable(variable)) {
        use = this.analysisOf(file)?.mapUseIn(variable);
        if (use) break;
      }
      if (!use) {
        this.watchesImporters.add(home);
        for (const file of [...this.callerIndex().importersOf(home)].sort()) {
          if (file === home) continue;
          const load = this.analysisOf(file)?.dynamicLoadOf(home);
          if (load) {
            use = { node: load, changed: true };
            break;
          }
        }
      }
      return use;
    });
  }

  membersNamed(name: string): readonly Member[] {
    // A structural implementation or prototype write can be declared in an unrelated module,
    // including the first implementation of a member for which the old search found none.
    this.searchedMembers.add(name);
    return this.memberIndex.get(name, () => {
      const members: Member[] = [];
      // Every module that mentions the name, in a stable order. (A prototype set and a write of a name
      // the compiler cannot tell are indexed under names no code spells: the built-ins that make them.)
      const files = this.filesSpelling(name);
      for (const file of [...files].sort()) members.push(...(this.analysisOf(file)?.membersNamed(name) ?? []));
      return members;
    });
  }

  /** The props the `cloneElement()` calls of these modules may set (see `ModuleAnalysis.clonedProps`). */
  clonedProps(files: ReadonlySet<string> = new Set(this.membersNamed(CLONE).map((each) => each.member.getSourceFile().fileName))): ClonedProps {
    const all = [...files].flatMap((file) => this.analysisOf(file)?.clonedProps() ?? []);
    return {
      names: new Set(all.flatMap((each) => [...each.names])),
      any: all.find((each) => each.any)?.any,
      at: new Map(all.toReversed().flatMap((each) => [...each.at])),
    };
  }

  memberFunctions(member: Member): Passed {
    return this.analysisOf(member.member.getSourceFile().fileName)?.memberFunctions(member) ?? { fns: [], params: [], unknown: member.member };
  }

  returnedValues(fn: FnNode, name: string, depth: number): PropertyValues | undefined {
    return this.analysisOf(fn.getSourceFile().fileName)?.returnedValues(fn, name, depth);
  }

  genericEffectsFor(fn: FnNode, index: number, items: boolean, depth: number, called?: Called): Effects | undefined {
    return this.analysisOf(fn.getSourceFile().fileName)?.genericEffects(fn, index, items, depth, called);
  }

  looseEffectsFor(fn: FnNode, index: number, path: readonly string[], items: boolean, depth: number): Effects | undefined {
    return this.analysisOf(fn.getSourceFile().fileName)?.looseEffects(fn, index, path, items, depth);
  }

  handedOnFor(fn: FnNode): readonly HandedOn[] {
    return this.analysisOf(fn.getSourceFile().fileName)?.handedOn(fn) ?? [];
  }

  /**
   * The outermost functions of the project that name what a declaration declares (a function, a variable of a module, a
   * class, whose own members count), also through a variable of a module made with it (`const useIt = create(it)`).
   */
  functionsNaming(declaration: Ast.Node): readonly FnNode[] {
    const k = this.backend.ast.SyntaxKind;
    const isFn = (node: Ast.Node) => node.kind === k.FunctionDeclaration || node.kind === k.FunctionExpression || node.kind === k.ArrowFunction ||
      node.kind === k.MethodDeclaration || node.kind === k.Constructor || node.kind === k.GetAccessor || node.kind === k.SetAccessor;
    /** The outermost function a node is in, and the declaration of its module it is written in. */
    const around = (node: Ast.Node): { fn: FnNode | undefined; named: Ast.Node | undefined } => {
      let fn: FnNode | undefined;
      let named: Ast.Node | undefined;
      for (let at: Ast.Node | undefined = node; at; at = at.parent) {
        if (isFn(at)) fn = at as FnNode;
        if (at.kind === k.VariableDeclaration || at.kind === k.FunctionDeclaration || at.kind === k.ClassDeclaration) named = at;
      }
      return { fn, named };
    };
    const { named: start } = around(declaration);
    if (!start) return [];
    return this.namingFunctions.get(`${start.getSourceFile().fileName}:${start.pos}:${start.end}`, () => {
      const found = new Map<string, FnNode>();
      const add = (fn: FnNode) => found.set(`${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}`, fn);
      const queue = [start];
      this.projectWideLookup = true;
      for (const each of queue) {
        if (each.kind === k.ClassDeclaration) {
          for (const member of (each as Ast.ClassDeclaration).members) {
            // (`url = () => this.account.name`, too.)
            const body = member.kind === k.PropertyDeclaration ? (member as Ast.PropertyDeclaration).initializer : member;
            if (body && isFn(body)) add(body as FnNode);
          }
        }
        for (const usage of this.usagesOf(each)) {
          const name = usage.name.resolve();
          if (!name || this.notAUse(name)) continue;
          const { fn, named } = around(name);
          if (fn) add(fn);
          else if (named && !queue.some((other) => same(other, named))) queue.push(named);
        }
      }
      return [...found.values()];
    });
  }

  heldValues(variable: Ast.VariableDeclaration, name: string, depth: number): PropertyValues | undefined {
    return this.analysisOf(variable.getSourceFile().fileName)?.heldValues(variable, name, depth);
  }

  bindersOf(fn: FnNode, index: number, path: readonly string[], forResult = false): Binders {
    const key = `${forResult ? 'result:' : ''}${fn.getSourceFile().fileName}:${fn.pos}:${fn.end}:${index}:${path.join('.')}`;
    return this.binders.get(key, () => {
      const found = new Map<string, FnNode>();
      const seen = new Set<string>();
      let overflow = false;
      let unknown: Ast.Node | undefined;
      let untyped: Ast.Node | undefined;
      const k = this.backend.ast.SyntaxKind;
      // Callbacks passed on (`<Row onSelect={onSelect} />`) lead to the callers of the component passing them.
      const visit = (callee: FnNode, at: number, into: readonly string[], hops: number) => {
        const id = `${callee.getSourceFile().fileName}:${callee.pos}:${at}:${into.join('.')}`;
        if (seen.has(id)) return;
        seen.add(id);
        if (hops > MAX_CALLBACK_HOPS) {
          overflow = true;
          return;
        }
        const sites = this.callSitesOf(callee);
        const passes = sites.map((site) => this.analysisOf(site.getSourceFile().fileName)?.callbacksPassed(site, at, into, forResult));
        // A function literal nothing names: the call it is handed to calls it (`columns.map((column) => ...)`).
        if (!sites.length && (callee.kind === k.ArrowFunction || callee.kind === k.FunctionExpression)) {
          passes.push(this.analysisOf(callee.getSourceFile().fileName)?.literalBinders(callee, at, into));
        }
        // `(read = (todo) => todo.text) => ...`: a call that passes nothing there runs the default.
        passes.push(this.analysisOf(callee.getSourceFile().fileName)?.parameterDefault(callee, at, into));
        for (const passed of passes) {
          for (const binder of passed?.fns ?? []) found.set(`${binder.getSourceFile().fileName}:${binder.pos}:${binder.end}`, binder);
          for (const param of passed?.params ?? []) visit(param.fn, param.index, param.path, hops + 1);
          unknown ??= passed?.unknown;
          untyped ??= passed?.untyped;
        }
      };
      visit(fn, index, path, 0);
      // Spreads print in the order they are added: keep it independent of the language service.
      const fns = [...found.values()].sort((a, b) => {
        const [fa, fb] = [a.getSourceFile().fileName, b.getSourceFile().fileName];
        return fa < fb ? -1 : fa > fb ? 1 : a.pos - b.pos;
      });
      return { fns, overflow, unknown, untyped };
    });
  }
}
