import { useQuery } from '@urql/preact';
import { createBindings } from './bindings.ts';

export { Provider } from '@urql/preact';
export type { OperationArtifact } from './index.ts';

export const { startQuery } = createBindings({ useQuery });
