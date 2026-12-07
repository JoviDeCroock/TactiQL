import { signal } from '@preact/signals';

export const currency = signal('EUR');
export const CFG = { size: 32, deep: { locale: 'en' } };
export const labels: { locale?: string } = { locale: 'en' };
export const show = signal(false);
export const shown = { on: false };

export function bump() {
  currency.value = 'JPY';
}
