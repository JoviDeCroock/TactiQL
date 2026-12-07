'use client';
import { ClientPanel } from './Shared';

export function Island({ id }: { id: string }) {
  return <section><ClientPanel id={id} /></section>;
}
