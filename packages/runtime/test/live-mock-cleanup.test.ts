// Vitest's hooks imported (no global afterEach): mockLive() still undoes itself after the test.
import * as testing from '../src/testing.ts';
import { mockLiveCleanup } from './live-mock-cleanup.ts';

mockLiveCleanup(testing);
