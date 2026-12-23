/**
 * What views and parts read of a client's hydration record (hydration.ts) without loading it.
 * Only createClient makes a record (`connect(options)`, `<Hydrate>`'s tab client, the testing
 * client), and it fills `features.hydration` as it makes its first one: a client made any other
 * way (`new Client()` in a `Provider`) holds nothing a server sent, so each read here is false
 * for it, as hydration.ts's own would be. An app that never calls createClient ships none of it.
 */
import type { Client, OperationResult } from '@urql/core';
import { features } from './features.ts';

/** Whether a call site's first render reads what a server sent for this request (hydration.ts `isRestored`). */
export const isRestored = (client: Client, key: number, hydrating = false): boolean => !!features.hydration?.isRestored(client, key, hydrating);

/** Whether a query in parts answers with its first part here (hydration.ts `streams`). */
export const streams = (client: Client): boolean => !!features.hydration?.streams(client);

/** Whether `answerWith` can give the client's queries a result (hydration.ts `canAnswer`). */
export const canAnswer = (client: Client): boolean => !!features.hydration?.canAnswer(client);

/** Gives the client's query of the result's key that result, as its exchange's next (hydration.ts `answerWith`). */
export const answerWith = (client: Client, result: OperationResult): boolean => !!features.hydration?.answerWith(client, result);
