import { DispatchBase } from './dispatchBase';

// A subclass the caller does not import: adding `render` here changes what the caller's query selects.
export class DispatchPlain extends DispatchBase {}
