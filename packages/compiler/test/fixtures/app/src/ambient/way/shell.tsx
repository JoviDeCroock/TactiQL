import type { ReactNode } from 'react';
import { CFG } from '../writes/settings';

// A layout of another module that writes a module-level value while it renders.
export function Shell({ children }: { children: ReactNode }) {
  CFG.size = 48;
  return <main>{children}</main>;
}
