/**
 * Identities of nodes across the program, which an analysis compares nodes of several modules by.
 */
import type { Ast } from '../checker/backend.ts';

/**
 * Identity of a node across the program. An analysis also looks at nodes of other
 * modules (declarations it follows), and nodes of two files can share a span.
 */
const fileIds = new Map<string, number>();
/** By source file object: reading `fileName` decodes it from the file's buffer each time. */
const fileIdOf = new WeakMap<Ast.SourceFile, number>();
const fileIdOfNode = (node: Ast.Node): number => {
  const file = node.getSourceFile();
  let id = fileIdOf.get(file);
  if (id === undefined) {
    const name = file.fileName;
    id = fileIds.get(name);
    if (id === undefined) fileIds.set(name, (id = fileIds.size));
    fileIdOf.set(file, id);
  }
  return id;
};
export const keyOf = (node: Ast.Node): string => `${fileIdOfNode(node)}:${node.pos}:${node.end}:${node.kind}`;

/** The same node: nodes of two files can share a span. */
export const same = (a: Ast.Node | undefined, b: Ast.Node | undefined): boolean =>
  !!a && !!b && a.pos === b.pos && a.end === b.end && a.kind === b.kind && fileIdOfNode(a) === fileIdOfNode(b);
