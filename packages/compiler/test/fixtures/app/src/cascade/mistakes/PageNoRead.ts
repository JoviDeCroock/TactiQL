import { startPages } from '../../graphql';
export function PageNoRead() {
  return startPages((_q) => 'local', () => null); // mistake
}
