/**
 * What a callback does to the names its arguments and guards read before the read runs: a name it changes is not, where
 * the call computes the variables, what the read sees, and a const read before it is declared has no value to compute.
 */
import type { FnNode, Write } from '../analysis-types.ts';
import { within } from '../analyze-functions.ts';
import type { Ast } from '../../checker/backend.ts';
import type { ModuleAnalysis } from '../module/module-analysis.ts';
import { usesOf } from '../argument-sites.ts';
import { classifyWrite, writesOf } from '../bindings/assignments.ts';
import { declarationOf } from '../checker-access.ts';
import { isLoop } from '../places/run-order.ts';
import { keyOf, same } from '../../shared/node-keys.ts';
import { codes } from '../../diagnostics/diagnostics.ts';
import { isFunctionBoundary, isFunctionLiteral, isWrapper, reportAt, textOf } from '../syntax-helpers.ts';

/** The name around the call that `expression` reads and the callback of `api.query()` changes before it reads it. */
export function changedInCallback(mod: ModuleAnalysis, expression: Ast.Node, callback: FnNode): Ast.Identifier | undefined {
  const k = mod.kind;
  let found: Ast.Identifier | undefined;
  const visit = (node: Ast.Node): void => {
    if (found) return;
    if (node.kind === k.Identifier) {
      const declaration = declarationOf(mod, node);
      const name = (declaration as Ast.VariableDeclaration | undefined)?.name;
      if (declaration && name?.kind === k.Identifier && declaration.getSourceFile().fileName === mod.file && !within(declaration, callback) &&
          (declaration.kind === k.VariableDeclaration || declaration.kind === k.BindingElement || declaration.kind === k.Parameter) &&
          writesOf(mod, name).length && writeSites(mod, name as Ast.Identifier, callback).some((site) => mayRunBefore(mod, site, node, callback))) {
        found = node as Ast.Identifier;
      }
    }
    node.forEachChild(visit);
  };
  visit(expression);
  return found;
}

/** Reports an argument of `api.query()` that its callback changes first (TACTIQL1004); false when it changes none it reads. */
export function saidChangedInCallback(mod: ModuleAnalysis, argument: Ast.Node, callback: FnNode, hint: string): boolean {
  const changed = changedInCallback(mod, argument, callback);
  if (!changed) return false;
  reportAt(mod, 'error', codes.notHoistable, argument,
    `"${textOf(mod, argument)}" must be known when api.query() is called, and the function given to api.query() changes "${changed.text}" before ` +
    'it reads it, so the request would have the value of before the change. Compute the final value before api.query() ' +
    `(const ${hint} = ...;) and pass that.`, { recipe: 'read-into-const' });
  return true;
}

/** Where a callback assigns a name: in it, or by naming a function around the call that does (`const next = () => { n = 3; }`). */
function writeSites(mod: ModuleAnalysis, name: Ast.Identifier, callback: FnNode): Ast.Node[] {
  const seen = new Set<string>();
  const sites = (written: Ast.Node): Ast.Node[] => {
    if (within(written, callback)) return [written];
    // The functions the write is in that the callback is not.
    const out: Ast.Node[] = [];
    for (let node = written.parent; node && !within(callback, node); node = node.parent) {
      if (!isFunctionBoundary(mod, node) || seen.has(keyOf(node))) continue;
      seen.add(keyOf(node));
      const own = functionName(mod, node);
      if (own) out.push(...usesOf(mod, own).flatMap(sites));
    }
    return out;
  };
  return usesOf(mod, name).filter((use) => {
    const writes: Write[] = [];
    classifyWrite(mod, use, writes);
    return writes.length > 0;
  }).flatMap(sites);
}

/** The name a function is called by: its own, or the variable that holds it. */
function functionName(mod: ModuleAnalysis, fn: Ast.Node): Ast.Identifier | undefined {
  const k = mod.kind;
  let held = fn;
  while (held.parent && isWrapper(mod, held.parent)) held = held.parent;
  const name = fn.kind === k.FunctionDeclaration ? (fn as Ast.FunctionDeclaration).name
    : isFunctionLiteral(mod, fn) && held.parent?.kind === k.VariableDeclaration ? (held.parent as Ast.VariableDeclaration).name : undefined;
  return name?.kind === k.Identifier ? name as Ast.Identifier : undefined;
}

/** Whether a write in a callback may have run by the time of a read in it: written before it, or in a loop or function that runs again. */
function mayRunBefore(mod: ModuleAnalysis, write: Ast.Node, read: Ast.Node, callback: FnNode): boolean {
  if (write.pos < read.pos) return true;
  for (let node = write.parent; node && !same(node, callback); node = node.parent) {
    // A function declaration can be called above where it is written.
    if (node.kind === mod.kind.FunctionDeclaration) return true;
    if (within(read, node) && (isFunctionBoundary(mod, node) || isLoop(mod, node))) return true;
  }
  return false;
}

/** Whether a const's initializer reads the const itself, or one declared after it, which has no value then (half-written code). */
export function readsUndeclared(mod: ModuleAnalysis, variable: Ast.VariableDeclaration): boolean {
  const k = mod.kind;
  let found = false;
  const visit = (node: Ast.Node): void => {
    if (found || isFunctionLiteral(mod, node)) return;
    if (node.kind === k.Identifier) {
      let holder = declarationOf(mod, node);
      while (holder?.kind === k.BindingElement) holder = holder.parent.parent;
      if (holder?.kind === k.VariableDeclaration && holder.getSourceFile().fileName === mod.file && holder.pos >= variable.pos) found = true;
    }
    node.forEachChild(visit);
  };
  if (variable.initializer) visit(variable.initializer);
  return found;
}
