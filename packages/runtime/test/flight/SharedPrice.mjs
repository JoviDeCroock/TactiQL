'use client';
import { startQuery } from '../../src/react.ts';
import { product } from './shared-price-definition.mjs';

export function SharedPrice({ id }) {
  return startQuery(product, id);
}
