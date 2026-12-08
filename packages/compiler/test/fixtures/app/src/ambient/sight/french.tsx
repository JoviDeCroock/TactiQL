import type { ReactNode } from 'react';
import { Locale } from '../providers/providers';

// A component of another module that puts a provider around what it is handed.
export function French({ children }: { children: ReactNode }) {
  return <Locale value="fr">{children}</Locale>;
}
export function FrenchHeader({ header }: { header: ReactNode }) {
  return <Locale value="fr"><header>{header}</header></Locale>;
}
