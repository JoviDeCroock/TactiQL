import { startPages } from '../../graphql';
export function AsyncPage() {
  return startPages(async (q) => q.viewer, () => null); // mistake
}
