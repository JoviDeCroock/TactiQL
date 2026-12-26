import { signal } from '@preact/signals';

// Values every query can compute for itself: a signal, a constant, a context.
export const locale = signal('en');
export const sizes = { avatar: 48 as number };
export const LocaleContext = createContext({ locale: 'en', detailed: false });
