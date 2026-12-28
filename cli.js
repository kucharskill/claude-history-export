#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { validId } from './modules/source.js';
import pkg from './package.json' with { type: 'json' };

// Node.js 22 warns about its built-in SQLite. Load it after hiding that one
// message so that hooks stay silent.
const { emitWarning } = process;
process.emitWarning = (warning, ...rest) => {
  if (!String(warning).startsWith('SQLite is an experimental feature')) emitWarning.call(process, warning, ...rest);
};
const { backup } = await import('./modules/backup.js');

const help = `Usage: ${pkg.name} [SESSION-ID] [options]
Save local Claude Code conversations in SQLite and export them to Markdown.

  No target        Back up all conversations. Later runs read only what is new.
  SESSION-ID       Back up one conversation and its subagents.
  --last N         Back up the N most recently updated conversations.
  --chronological  With SESSION-ID, also write a copy with the oldest turn first
                   and return its path.
  --render         Rebuild Markdown from SQLite without reading Claude Code files.
  --hook           Read a Claude Code Stop event from stdin and back up that session.
                   Prints nothing on success.
  -h, --help       Show this help.
  --version        Show the version.

Prints JSON with the Markdown path and statistics.
CLAUDE_HISTORY_DIR changes the backup folder.
CLAUDE_CONFIG_DIR is respected when locating Claude Code files.`;

function stopSession() {
  if (process.stdin.isTTY) throw Error('Expected a Stop event on stdin.');
  const event = JSON.parse(readFileSync(0, 'utf8').replace(/^\uFEFF/, ''));
  if (event?.hook_event_name !== 'Stop') throw Error('Expected a Claude Code Stop event.');
  return event.session_id;
}

function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean', short: 'h' }, version: { type: 'boolean' }, last: { type: 'string' },
    chronological: { type: 'boolean' }, render: { type: 'boolean' }, hook: { type: 'boolean' },
  } });
  if (values.help) return console.log(help);
  if (values.version) return console.log(pkg.version);
  if (positionals.length > 1) throw Error('Specify only one conversation.');
  if (values.hook && (positionals.length || values.last || values.render || values.chronological))
    throw Error('Use --hook without other options.');
  if (values.last && (positionals.length || values.render)) throw Error('Use --last without a conversation or --render.');
  if (values.last && !/^[1-9]\d{0,8}$/.test(values.last)) throw Error('Expected --last followed by a positive integer.');
  if (values.chronological && !positionals.length) throw Error('--chronological requires a conversation.');
  const id = values.hook ? stopSession() : positionals[0];
  if ((id !== undefined || values.hook) && !validId(id)) throw Error('Expected a session UUID.');
  const start = performance.now();
  const result = backup({ id: id?.toLowerCase(), last: values.last && Number(values.last),
    render: values.render, chronological: values.chronological });
  if (result.failed) process.exitCode = 1;
  if (!values.hook) console.log(JSON.stringify({ ...result, duration_ms: Math.round(performance.now() - start) }));
}

// Exit code 2 from a Stop hook would make Claude continue, so always use 1.
try { main(); }
catch (e) {
  console.error(e instanceof SyntaxError ? 'Invalid JSON.' : e.message);
  process.exitCode = 1;
}
