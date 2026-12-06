import type { type } from './graphql';

export function TypeBadge({ type }: { type: type | null }) {
  return <span className={`type type-${type?.name}`}>{type?.name}</span>;
}
