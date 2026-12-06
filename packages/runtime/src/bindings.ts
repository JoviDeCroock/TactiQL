import type { AnyVariables, CombinedError, DocumentInput, OperationContext } from '@urql/core';
import { notCompiled, toDocument, type OperationArtifact } from './index.ts';

/**
 * The hooks a view library's urql binding provides. `urql` (React) and `@urql/preact`
 * share this shape, so one implementation serves both.
 */
export interface UrqlHooks {
  useQuery(args: {
    query: DocumentInput;
    variables?: AnyVariables;
    context?: Partial<OperationContext>;
  }): readonly [{ data?: unknown; error?: CombinedError | undefined }, ...unknown[]];
}

export interface Bindings {
  /**
   * The runtime behind the generated `startQuery`. Source code calls it without
   * arguments; the compiler passes in the operation and its variables. It suspends
   * until the data is there, so the result reads like plain data.
   */
  startQuery(artifact?: OperationArtifact, variables?: Record<string, unknown>): unknown;
}

const SUSPENSE = { suspense: true };

export function createBindings(hooks: UrqlHooks): Bindings {
  return {
    startQuery(artifact, variables) {
      if (!artifact) notCompiled();
      const [result] = hooks.useQuery({ query: toDocument(artifact), variables, context: SUSPENSE });
      if (result.error && !result.data) throw result.error;
      return result.data;
    },
  };
}
