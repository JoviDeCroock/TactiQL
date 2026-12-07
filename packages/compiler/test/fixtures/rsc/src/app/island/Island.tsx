'use client';
import { Inner } from './Inner';
import { Shared } from './Shared';

export function Island({ id }: { id: string }) {
  return <section><Inner id={id} /><Shared id={id} /></section>;
}
