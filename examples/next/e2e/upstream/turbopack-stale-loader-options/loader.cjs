// A webpack loader for Turbopack that changes nothing and logs the options it was given.
const { appendFileSync } = require('node:fs');
const { join, relative } = require('node:path');

module.exports = function (source) {
  const entry = { run: process.env.REPRO_RUN, pid: process.pid, file: relative(__dirname, this.resourcePath), options: this.getOptions() };
  appendFileSync(join(__dirname, 'loader-calls.log'), JSON.stringify(entry) + '\n');
  // As a compiler that sees the whole project does (a module's output depends on the others).
  // Without these two lines it reproduces too, in about one run of two.
  this.addDependency(join(__dirname, 'app', 'message.js'));
  this.addContextDependency(join(__dirname, 'app'));
  return source;
};
