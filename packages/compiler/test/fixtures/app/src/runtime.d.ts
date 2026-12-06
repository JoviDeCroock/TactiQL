// What the fixture needs from the runtime the generated module imports.
declare module '@nogql/runtime/react' {
  export const startQuery: unknown;
  export const startMutation: unknown;
  export const startSubscription: unknown;
  export interface MutationOptions {
    context?: object;
  }
  export interface SubscriptionOptions {
    pause?: boolean;
    context?: object;
  }
}
