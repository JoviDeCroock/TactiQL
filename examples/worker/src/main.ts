import { report } from './report.ts';
import { createClient } from './server.ts';

const summary = await report(createClient());
console.log(JSON.stringify(summary));
