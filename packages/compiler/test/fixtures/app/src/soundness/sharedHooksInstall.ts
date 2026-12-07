import { sharedHooks } from './sharedHooks';

export function install(f: () => void) {
  sharedHooks.run = f;
}
