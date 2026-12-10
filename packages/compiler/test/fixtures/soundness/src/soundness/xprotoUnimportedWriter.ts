import { XDone } from './xprotoDefs';
import { xUnimported } from './xprotoInstances';

// Loaded by the entry (xprotoEntry.ts), never by the reader.
Object.setPrototypeOf(xUnimported, XDone.prototype);
