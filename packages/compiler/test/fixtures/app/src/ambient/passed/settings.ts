import { signal } from '@preact/signals';
import { createContext } from 'react';

export const SIZES = { avatar: 32, page: 2 };
export const shown = signal(true);
export const Density = createContext<'compact' | 'comfortable'>('comfortable');
