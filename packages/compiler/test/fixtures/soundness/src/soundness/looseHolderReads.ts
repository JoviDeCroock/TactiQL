import { useContext } from 'react';
import { lhCacheAny, lhCacheUnknown, LhCtxUnknown, lhHolder } from './looseHolders';

// What another module reads of them: any field, cast as it likes.
export const lhReadAny = (id: string): boolean => lhCacheAny.get(id).done;
export const lhReadUnknown = (id: string): boolean => (lhCacheUnknown.get(id) as { done: boolean }).done;
export const lhReadHeld = (): boolean => (lhHolder.todo as { done: boolean }).done;
export function useLhReadContext(): boolean { return (useContext(LhCtxUnknown) as { done: boolean }).done; }
