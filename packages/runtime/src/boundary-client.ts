'use client';
/** The client components of the bindings, as server components render them: client references. */
import { Provider as UrqlProvider } from 'urql';
import { Later as Deferred, QueryBoundary as Boundary } from './react.ts';

export const QueryBoundary = Boundary;
export const Later = Deferred;
export const Provider = UrqlProvider;
