import { useQuery } from 'urql';
import { createBindings } from './bindings.ts';

export { Provider } from 'urql';
export type { OperationArtifact } from './index.ts';

export const { startQuery } = createBindings({ useQuery });
