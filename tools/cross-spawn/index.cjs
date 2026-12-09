'use strict';
// cross-spawn's API on Node's child_process, never through a shell (0.62.1, replacing cross-spawn after its Windows
// command-injection advisories). Only ESLint loads it, for `--inspect-config` and `--env-info`; neither is part of the checks.
const cp = require('node:child_process');

const opts = (o) => ({ ...o, shell: false });
function spawn(cmd, args, o) {
  return Array.isArray(args) ? cp.spawn(cmd, args, opts(o)) : cp.spawn(cmd, opts(args));
}
spawn.spawn = spawn;
spawn.sync = (cmd, args, o) => (Array.isArray(args) ? cp.spawnSync(cmd, args, opts(o)) : cp.spawnSync(cmd, opts(args)));
spawn._parse = (command, args, options) => ({ command, args: args ?? [], options: options ?? {} });
spawn._enoent = { hookChildProcess() {}, verifyENOENT() {}, verifyENOENTSync() {} };
module.exports = spawn;
