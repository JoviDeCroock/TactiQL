/**
 * What a test mocks `@tactiql/runtime/insert-html` with: the framework's way to insert HTML, one per
 * request, in a context, as Next.js gives it (`ServerInsertedHTMLContext`).
 */
import { createContext, useContext } from 'react';

export const Inserting = createContext<((render: () => unknown) => void) | undefined>(undefined);
export const useInsertHTML = () => useContext(Inserting);
