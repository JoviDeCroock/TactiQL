import { signal } from '@preact/signals';

export const CFG = { detailed: true, deep: { on: true } };
export const show = signal(true);
export const Detailed = createContext(true);
