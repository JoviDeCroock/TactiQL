import { startPages } from '../../graphql';
const view = (q: unknown) => q;
export function PassingPage() {
  return startPages((q) => view(q), () => null); // mistake
}
