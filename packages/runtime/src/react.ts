import { useQuery } from 'urql';
import { notCompiled, toDocument, type OperationArtifact } from './index.ts';

export { Provider } from 'urql';
export type { OperationArtifact } from './index.ts';

const SUSPENSE = { suspense: true };

/**
 * The runtime behind the generated `startQuery`. Source code calls it without
 * arguments; the compiler passes in the operation and its variables. It suspends
 * until the data is there, so the result reads like plain data.
 */
export function startQuery(artifact?: OperationArtifact, variables?: Record<string, unknown>): unknown {
  if (!artifact) notCompiled();
  const [result] = useQuery({ query: toDocument(artifact), variables, context: SUSPENSE });
  if (result.error && !result.data) throw result.error;
  return result.data;
}
