/**
 * Keys a reading site can take, so that a component read on its own is cached and refetched on its own.
 */
import { print, visit } from 'graphql';
import '../analysis/analysis-frames.ts';
import { sourceText } from '../shared/source-text.ts';
import { ModuleAnalysis } from '../analysis/module/module-analysis.ts';
import { same } from '../shared/node-keys.ts';
import { type FnNode } from '../analysis/analysis-types.ts';
import { type KeySites } from '../analysis/analysis-results.ts';
import { type Ast } from '../checker/backend.ts';
import { emptyPartsOf } from '../link/later.ts';
import { codes, type Diagnostic } from '../diagnostics/diagnostics.ts';
import { walkSelectionSets, type FragmentIR, type OperationIR, type RootIR } from '../ir.ts';
import { Linker, type LinkResult } from '../link/link.ts';
import { ARRAY_METHODS, unique } from './compiler-types.ts';
import { InsertPlans } from './insert-plans.ts';

export abstract class SiteKeys extends InsertPlans {
  /**
   * Whether an operation can include a fragment. The analysis gives a function literal
   * passed straight to a call one when its parameter holds schema data; when that call is
   * a method of an array (`pages.flatMap((page) => page.list)`), whose callback the compiler
   * follows where it is passed, the reads land in the selection of the data it is called
   * with, and nothing ever spreads the fragment. (A method of the same name of anything else
   * is not followed that way: `R.find((todo: Todo) => todo.done)`, called with the list later.)
   */
  spreadable(fragment: FragmentIR): boolean {
    const analysis = this.analyze(fragment.file);
    if (!analysis || fragment.consumer || analysis.ownerOf(fragment).calledBy) return true;
    const k = this.backend.ast.SyntaxKind;
    const sourceFile = this.program.getSourceFile(fragment.file);
    if (!sourceFile) return true;
    const find = (node: Ast.Node): Ast.Node | undefined => {
      if (node.getStart(sourceFile) === fragment.start && node.end === fragment.end &&
          (node.kind === k.ArrowFunction || node.kind === k.FunctionExpression)) return node;
      if (node.pos > fragment.start || node.end < fragment.end) return undefined;
      return node.forEachChild(find);
    };
    let node = find(sourceFile);
    if (!node) return true;
    while (node.parent?.kind === k.ParenthesizedExpression) node = node.parent;
    const call = node.parent;
    if (!call || call.kind !== k.CallExpression) return true;
    const { expression, arguments: args } = call as Ast.CallExpression;
    // A wrapper (`memo((props) => ...)`) is seen through to a component that is rendered.
    if (expression.kind !== k.PropertyAccessExpression || !ARRAY_METHODS.has((expression as Ast.PropertyAccessExpression).name.text) ||
      !analysis.isListAt((expression as Ast.PropertyAccessExpression).expression)) return true;
    return !args.some((argument) => argument.pos === node!.pos && argument.end === node!.end);
  }

  /**
   * An invalid document (TACTIQL2003) at the code its invalid part comes from: the reads of
   * the fields the error names, or the arguments sent as the variable it names. Undefined
   * when none is found, and the error stays at the operation as unexplained.
   */
  protected traceInvalid(operation: OperationIR, result: LinkResult, problem: LinkResult['problems'][number]): Diagnostic | undefined {
    const files = [...new Set([operation.file, ...result.fragments.map((fragment) => fragment.file)])];
    const sites: { file: string; start: number; end: number; text: string }[] = [];
    for (const origin of problem.origins ?? []) {
      for (const file of files) {
        const analysis = this.analysisOf(file);
        if (!analysis) continue;
        const text = analysis.sourceText;
        if ('variable' in origin) {
          for (const site of analysis.argumentSites) {
            if (site.root.name === origin.definition && site.variable?.name === origin.variable) sites.push({ file, start: site.start, end: site.end, text: text.slice(site.start, site.end) });
          }
        } else {
          for (const read of analysis.readsLandingAt(origin.definition, origin.path)) sites.push({ file, start: read.start, end: read.end, text: text.slice(read.start, read.end) });
        }
      }
    }
    const unique = sites.filter((site, index) => sites.findIndex((other) => other.file === site.file && other.start === site.start && other.end === site.end) === index);
    const [first, ...others] = unique;
    if (!first) return undefined;
    const name = operation.name;
    // A field of an interface a type implementing it lacks (the schema's, see operation-link.ts `incomplete`): at the read.
    if (problem.code === codes.incompleteImplementation) {
      const diagnostic = this.analysisOf(first.file)!.diagnostic('error', codes.incompleteImplementation, first.start, first.end,
        `"${first.text}" reads ${problem.message} Read it where the value is narrowed to a type that has the field (by __typename), ` +
          'or have the server\'s schema fixed.',
        { recipe: 'narrow-to-types' });
      if (others.length) diagnostic.related = others.map((site) => this.locate(site.file, site.start, site.end, `also reads it: "${site.text}"`));
      return diagnostic;
    }
    // GraphQL's own advice (aliases) is for whoever writes the document, which here is the compiler.
    const reason = problem.message.replace(/ Use different aliases on the fields to fetch both if this was intentional\.$/, '').replace(/\.?$/, '.');
    const conflict = /conflict because they return conflicting types/.test(reason);
    const diagnostic = this.analysisOf(first.file)!.diagnostic(
      'error',
      codes.invalidDocument,
      first.start,
      first.end,
      `${reason} It comes from "${first.text}" here${others.length ? ' (and the places listed as related)' : ''}, which the compiler builds this part of the query from.`,
      {
        recipe: 'read-in-own-query',
        help: conflict
          ? 'The field has a different type on the types this object can be, and one query cannot select it under one name with both: ' +
            'the compiler does not give each type its own alias yet. Read it where the object is narrowed to one type, in a component ' +
            `that starts a query of its own. \`tactiql print ${name}\` shows the document.`
          : `Read this differently, so that the query no longer needs what GraphQL rejects. \`tactiql print ${name}\` shows the document.`,
      },
    );
    if (others.length) diagnostic.related = others.map((site) => this.locate(site.file, site.start, site.end, `also part of it: "${site.text}"`));
    return diagnostic;
  }

  /**
   * Whether the function owning a fragment can take the response keys a JSX site passes it
   * (see `KeyPlan` in link.ts), from its own module alone: its fragment has value arguments,
   * it is not only ever called by its name in its module (a helper, which no element
   * renders), `keyParameter` says how it takes the prop, and no read of the fields whose
   * arguments it is passed is where the keys do not reach.
   */
  private canTakeKeys(fragment: FragmentIR): boolean {
    return this.canTake.get(fragment, () => {
      let result = false;
      const analysis = this.analyze(fragment.file);
      const fn = analysis?.fragmentFunction(fragment);
      if (analysis && fn && this.linker.valueNames(fragment).size) {
        const k = this.backend.ast.SyntaxKind;
        let declared: Ast.Identifier | undefined;
        if (fn.kind === k.FunctionDeclaration) declared = (fn as Ast.FunctionDeclaration).name;
        else {
          let node = fn.parent;
          while (node && (node.kind === k.ParenthesizedExpression || node.kind === k.AsExpression || node.kind === k.SatisfiesExpression || node.kind === k.CallExpression)) node = node.parent;
          if (node?.kind === k.VariableDeclaration && (node as Ast.VariableDeclaration).name.kind === k.Identifier) declared = (node as Ast.VariableDeclaration).name as Ast.Identifier;
        }
        const parameter = analysis.keyParameter(fragment);
        result = !(declared && this.calledOnlyByName(fn, declared)) && !('reason' in parameter) && !analysis.keyReadsProblem(fragment, this.linker.dependentKeys(fragment));
      }
      return result;
    });
  }

  /**
   * What the function owning a fragment does with the response keys a JSX site passes it
   * (see `KeyPlan` in link.ts): when it can take them (`canTakeKeys`), it reads the keys of
   * the fields whose arguments it is passed through them (`keys`) and passes them on at the
   * elements where it passes those arguments on to a child that can take them too
   * (`forwards`). It does whether or not a site passes any: without, the lookup finds none
   * and reads the key the compiler writes. So its compiled code depends on its own module
   * and those it imports, never on the modules rendering it: a compile of a component
   * analyses none of them (asking would analyse every module naming it, at every save).
   */
  private takesKeys(fragment: FragmentIR): { keys: ReadonlySet<string>; forwards: readonly number[] } | undefined {
    if (!this.canTakeKeys(fragment)) return undefined;
    const keys = this.linker.dependentKeys(fragment);
    const forwards: number[] = [];
    walkSelectionSets(fragment.set, (set) => {
      for (const spread of set.spreads.values()) {
        const child = this.analyze(spread.file)?.fragments.get(spread.name);
        if (child && spread.elements?.length && this.linker.forwards(spread, child, fragment) && this.canTakeKeys(child)) forwards.push(...spread.elements);
      }
    });
    return keys.size || forwards.length ? { keys, forwards } : undefined;
  }

  /**
   * Whether a function of a module is only ever reached by calling it by its name there: the
   * module does not export it, is not a script whose declarations are global, and mentions
   * the name nowhere but as the callee of a call (a mention as a value, a JSX tag, a property
   * or an export counts as another use, whatever it denotes).
   */
  private calledOnlyByName(fn: FnNode, declared: Ast.Identifier): boolean {
    const source = fn.getSourceFile();
    if (this.callerIndex().globalFiles().includes(source.fileName)) return false;
    if (this.exportsOf(source.fileName).some((entry) => this.denotes(entry.declaration, fn) || this.wraps(entry.declaration, fn))) return false;
    const k = this.backend.ast.SyntaxKind;
    const name = declared.text;
    let other = false;
    const visit = (node: Ast.Node): void => {
      if (other) return;
      if (node.kind === k.Identifier) {
        if ((node as Ast.Identifier).text !== name || same(node, declared)) return;
        const parent = node.parent;
        if (!(parent?.kind === k.CallExpression && same((parent as Ast.CallExpression).expression, node))) other = true;
        return;
      }
      node.forEachChild(visit);
    };
    visit(source);
    return !other;
  }

  /** A `const` holding a component through a wrapper (`memo(function Row() {})`, `forwardRef(...)`). */
  private wraps(declaration: Ast.Node, fn: FnNode): boolean {
    const k = this.backend.ast.SyntaxKind;
    if (declaration.kind !== k.VariableDeclaration) return false;
    let value = (declaration as Ast.VariableDeclaration).initializer;
    while (value && (value.kind === k.CallExpression || value.kind === k.ParenthesizedExpression || value.kind === k.AsExpression || value.kind === k.SatisfiesExpression)) {
      if (same(value, fn)) return true;
      value = value.kind === k.CallExpression ? (value as Ast.CallExpression).arguments[0] : (value as Ast.ParenthesizedExpression).expression;
    }
    return !!value && same(value, fn);
  }

  /**
   * What a module's key plan reads (see `Linker.plan`), as the module's dependencies: the
   * fragments under its roots, any depth, as their analyses say. The linker keeps one plan per
   * module for the snapshot, which may first be made while another module's operation is
   * linked, so its reads are recorded here rather than where it happened to be made.
   */
  protected recordKeyPlan(analysis: ModuleAnalysis, uses = this.usesOf(analysis.file)): void {
    uses.analyses.add(analysis.file);
    // The same for every operation linked in the snapshot that asks of the plan (a test-reads
    // check asks at each spread): walked once.
    let reads = this.planReads.get(analysis.file);
    if (!reads) {
      this.recordingWork.planWalks++;
      const files = new Set<string>();
      const seen = new Set<FragmentIR>();
      const visit = (root: RootIR) =>
        walkSelectionSets(root.set, (set) => {
          for (const spread of set.spreads.values()) {
            files.add(spread.file);
            const child = this.analyze(spread.file)?.fragments.get(spread.name);
            if (child && !seen.has(child)) {
              seen.add(child);
              visit(child);
            }
          }
        });
      for (const root of [...analysis.operations, ...analysis.fragments.values()]) visit(root);
      this.planReads.set(analysis.file, (reads = [...files]));
    }
    for (const file of reads) uses.analyses.add(file);
  }

  /** What a module's compiled code does with sites' own response keys (see `ModuleAnalysis.keyRewrites`). */
  protected keySites(analysis: ModuleAnalysis): KeySites {
    const constants = this.linker.plan(analysis.file).elements;
    const takers = new Map<string, { keys: ReadonlySet<string>; forwards: readonly number[] }>();
    for (const fragment of analysis.fragments.values()) {
      const taker = this.takesKeys(fragment);
      if (taker) takers.set(fragment.name, taker);
    }
    return { constants, takers };
  }

  /**
   * The key fields `startQuery(object)` calls ask by, by the fragment that reads the object: the call that asks
   * (`startQuery(todo) in Row`), for a field and fragment (see `emptyPartsOf`). Read from the analyses of the modules
   * whose fragments the document holds, which the link already depends on.
   */
  protected askedKeys(files: readonly string[]): (fragment: string, field: string) => string | undefined {
    const asked = new Map<string, string>();
    for (const file of new Set(files)) {
      for (const query of this.analysisOf(file)?.keyedQueries() ?? []) {
        for (const fragment of query.fragments) {
          for (const key of query.keys) if (!asked.has(`${fragment}.${key}`)) asked.set(`${fragment}.${key}`, `startQuery(${query.text}) in ${query.component}`);
        }
      }
    }
    return (fragment, field) => asked.get(`${fragment}.${field}`);
  }
}
