import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { dataDir } from '../modules/backup.js';

const base = join(import.meta.dirname, '..', '.tmp');
const main = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const fork = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const agent = 'agent-a0123456789abcdef';

function setup(t) {
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, 'test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, 'claude', 'projects', 'demo');
  mkdirSync(project, { recursive: true });
  let count = 0;
  const env = { ...process.env, CLAUDE_CONFIG_DIR: join(dir, 'claude'), CLAUDE_HISTORY_DIR: join(dir, 'backup') };
  const cli = join(base, '..', 'cli.js');
  const data = join(dir, 'backup');
  return {
    project, data,
    // Hold the lock that a running export uses.
    hold() {
      mkdirSync(data, { recursive: true });
      const db = new DatabaseSync(join(data, 'process.lock.sqlite'));
      db.exec('BEGIN IMMEDIATE');
      return () => db.close();
    },
    async start(args, input) {
      const child = spawn(process.execPath, [cli, ...args], { env, stdio: 'pipe', windowsHide: true });
      child.stdin.end(input ?? '');
      let output = '';
      for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', part => output += part);
      const [code] = await once(child, 'close');
      return { code, output };
    },
    file: id => join(project, id + '.jsonl'),
    record: (type, fields, session = main) => ({ type, uuid: 'entry-' + ++count, sessionId: session, cwd: 'C:\\demo',
      timestamp: new Date(Date.UTC(2026, 0, 1, 12, count)).toISOString(), ...fields }),
    run(args = [], input) {
      const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { env, input, encoding: 'utf8' });
      return { status, stdout, stderr, result: stdout.startsWith('{') ? JSON.parse(stdout) : null };
    },
    read: (id, folder = 'md') => readFileSync(join(dir, 'backup', 'exports', 'history', folder, id + '.md'), 'utf8'),
    tools: id => {
      const folder = join(dir, 'backup', 'exports', 'history', 'tools', id);
      return readdirSync(folder).filter(f => f.endsWith('.md')).map(f => readFileSync(join(folder, f), 'utf8'));
    },
    toc: () => readFileSync(join(dir, 'backup', 'exports', 'toc.md'), 'utf8'),
  };
}

const lines = records => records.map(r => JSON.stringify(r) + '\n').join('');
const user = content => ({ message: { role: 'user', content }, origin: { kind: 'human' } });
const claude = (...content) => ({ message: { role: 'assistant', content } });
const text = value => ({ type: 'text', text: value });
const call = (id, name, input) => ({ type: 'tool_use', id, name, input });
const result = (id, content, extra) => ({ type: 'tool_result', tool_use_id: id, content, ...extra });

test('writes readable turns, tools and an index', t => {
  const s = setup(t);
  writeFileSync(s.file(main), lines([
    { type: 'custom-title', customTitle: 'Old' }, { type: 'custom-title', customTitle: 'Demo *title*' }, { type: 'future-type', x: 1 },
    s.record('user', user('<system-reminder>hidden note</system-reminder>\n\nFirst question')),
    s.record('assistant', claude({ type: 'thinking', thinking: 'secret thought' }, text('Checking.'), call('t1', 'Bash', { command: 'ls', description: 'List files' }))),
    s.record('user', { message: { content: [result('t1', 'a.txt ``` b.txt')] } }),
    s.record('assistant', claude(call('t2', 'mcp__hub__call', { tool: 'x.y' }))),
    s.record('user', { message: { content: [result('t2', [text('broken')], { is_error: true })] } }),
    s.record('attachment', { attachment: { type: 'queued_command', prompt: 'Added while working', origin: { kind: 'human' } } }),
    s.record('user', { message: { content: '<task-notification>done</task-notification>' }, origin: { kind: 'task-notification' } }),
    s.record('user', { message: { content: 'internal instruction' }, isMeta: true }),
    s.record('assistant', claude(text('First answer'))),
    s.record('user', user('Second question')),
    s.record('assistant', claude(call('t3', 'AskUserQuestion', { questions: [] }))),
    s.record('user', { message: { content: [result('t3', 'ok')] }, toolUseResult: { answers: { 'Which one?': 'The blue one' } } }),
  ]));
  const { status, result: out } = s.run();
  assert.equal(status, 0);
  assert.equal(out.rendered, 1);
  assert.match(s.toc(), /## C:\\\\demo\n\n- \[Demo \\\*title\\\*\]/);
  const doc = s.read(main);
  assert.ok(doc.indexOf('Second question') < doc.indexOf('First question'));
  assert.ok(doc.indexOf('Checking.') < doc.indexOf('First answer'));
  for (const part of ['Bash: List files', 'hub.call: x.y', '(failed)', 'Added while working', '> Which one?\n\nThe blue one'])
    assert.ok(doc.includes(part), part);
  assert.doesNotMatch(doc, /hidden note|secret thought|task-notification|internal instruction/);
  assert.ok(s.tools(main).some(tool => tool.includes('````text\na.txt ``` b.txt\n````')));

  const ordered = s.run([main, '--chronological']);
  assert.match(ordered.result.markdown, /chronological/);
  const old = s.read(main, 'chronological');
  assert.ok(old.indexOf('First question') < old.indexOf('Second question'));
});

test('reads only new lines, keeps removed conversations and survives a rewrite', t => {
  const s = setup(t);
  const first = s.record('user', user('One')), second = s.record('assistant', claude(text('Two')));
  writeFileSync(s.file(main), lines([first]) + JSON.stringify(second).slice(0, 40));
  s.run();
  assert.doesNotMatch(s.read(main), /Two/);
  assert.equal(s.run().result.rendered, 0);
  appendFileSync(s.file(main), JSON.stringify(second).slice(40) + '\n');
  assert.equal(s.run().result.updated, 1);
  assert.match(s.read(main), /Two/);

  // Same length or longer, but different text before the saved position.
  writeFileSync(s.file(main), lines([s.record('user', user('Rewritten '.repeat(100)))]));
  s.run();
  assert.match(s.read(main), /Rewritten/);
  assert.match(s.read(main), /\*\*User · \d\d:\d\d:\*\* One/);
  rmSync(s.file(main));
  assert.equal(s.run(['--render']).result.rendered, 1);
  assert.match(s.toc(), /history\/md/);
  assert.equal(s.run([main]).status, 0);
});

test('links subagents, forks, summaries and saved outputs', t => {
  const s = setup(t);
  const first = [s.record('user', user('USER:\nShared question')),
    s.record('assistant', claude(call('t1', 'Agent', { description: 'Look around' }))),
    s.record('user', { message: { content: [result('t1', '<persisted-output>\nFull output saved to: C:\\x\\tool-results\\big.txt\n')] } })];
  writeFileSync(s.file(main), lines(first));
  writeFileSync(s.file(fork), lines([...first,
    s.record('user', { message: { content: 'The summary text' }, isCompactSummary: true }, fork),
    s.record('user', user('Fork question'), fork)]));
  mkdirSync(join(s.project, main, 'subagents'), { recursive: true });
  mkdirSync(join(s.project, main, 'tool-results'));
  writeFileSync(join(s.project, main, 'tool-results', 'big.txt'), 'complete output');
  writeFileSync(join(s.project, main, 'subagents', agent + '.jsonl'), lines([
    s.record('user', { message: { content: 'Do the work' }, isSidechain: true }),
    s.record('assistant', claude(call('h', 'SubagentHandback', { message: 'Final report' })))]));
  writeFileSync(join(s.project, main, 'subagents', agent + '.meta.json'), JSON.stringify({ toolUseId: 't1', description: 'Look around' }));
  assert.equal(s.run().status, 0);
  assert.ok(s.read(main).includes('[Subagent conversation](' + main + '.' + agent + '.md)'));
  assert.ok(s.tools(main).some(tool => tool.includes('complete output')));
  const sub = s.read(main + '.' + agent);
  assert.match(sub, /Subagent of \[Shared question\]/);
  assert.match(sub, /\*\*Task · .*Do the work/);
  assert.match(sub, /Final report/);
  assert.doesNotMatch(s.toc(), /agent-/);
  const copy = s.read(fork);
  assert.ok(copy.includes('Forked from [Shared question](' + main + '.md)'));
  assert.ok(copy.indexOf('Fork question') < copy.indexOf('Everything below this line was copied'));
  assert.ok(copy.indexOf('Everything below this line was copied') < copy.lastIndexOf('Shared question'));
  assert.match(copy, /summary of the earlier conversation/);
  assert.doesNotMatch(copy, /The summary text/);
});

test('hook exports one session silently and never exits with code 2', t => {
  const s = setup(t);
  writeFileSync(s.file(main), lines([s.record('user', user('One'))]));
  writeFileSync(s.file(fork), lines([s.record('user', user('Other'), fork)]));
  const done = s.run(['--hook'], JSON.stringify({ hook_event_name: 'Stop', session_id: main }));
  assert.deepEqual([done.status, done.stdout, done.stderr], [0, '', '']);
  assert.ok(existsSync(join(s.project, '..', '..', '..', 'backup', 'exports', 'history', 'md', main + '.md')));
  assert.doesNotMatch(s.toc(), new RegExp(fork));
  for (const input of ['', '{}', JSON.stringify({ hook_event_name: 'Stop', session_id: '../x' })])
    assert.equal(s.run(['--hook'], input).status, 1);
  assert.equal(s.run(['--last', '0']).status, 1);
  assert.equal(s.run(['cccccccc-cccc-4ccc-8ccc-cccccccccccc']).status, 1);
});

test('uses the data folder of each system unless another one is set', () => {
  const at = (platform, env) => dataDir({ platform, env }, 'home').replaceAll('\\', '/');
  assert.equal(at('win32', { LOCALAPPDATA: 'local' }), 'local/claude-history/Data');
  assert.equal(at('darwin', {}), 'home/Library/Application Support/claude-history');
  assert.equal(at('linux', {}), 'home/.local/share/claude-history');
  assert.equal(at('linux', { XDG_DATA_HOME: 'data' }), 'data/claude-history');
  assert.equal(at('win32', { CLAUDE_HISTORY_DIR: 'custom' }), 'custom');
});

const stop = (id, reply) => JSON.stringify({ hook_event_name: 'Stop', session_id: id, last_assistant_message: reply });

test('one export per conversation waits, repeated events end silently and other conversations keep their place', async t => {
  const s = setup(t);
  writeFileSync(s.file(main), lines([s.record('user', user('One'))]));
  writeFileSync(s.file(fork), lines([s.record('user', user('Other'), fork)]));
  const release = s.hold();
  const pending = [], results = [];
  try {
    for (const id of [main, main, main, main, fork, fork])
      pending.push(s.start(['--hook'], stop(id)).then(result => results.push(result)));
    while (results.length < 4) await sleep(20);
    // One export of each conversation still waits for the running one.
    await sleep(500);
    assert.equal(results.length, 4);
    assert.ok(results.every(r => r.code === 0 && r.output === ''));
    assert.ok(!existsSync(join(s.data, 'history.sqlite')));
    const manual = await s.start([main]);
    assert.equal(manual.code, 2);
    assert.match(manual.output, /already waiting/);
    appendFileSync(s.file(main), lines([s.record('assistant', claude(text('Added while waiting')))]));
  } finally { release(); }
  await Promise.all(pending);
  assert.ok(results.every(r => r.code === 0 && r.output === ''));
  assert.match(s.read(main), /Added while waiting/);
  assert.match(s.read(fork), /Other/);
});

test('many conversations finishing together leave a complete database', async t => {
  const s = setup(t);
  const ids = Array.from({ length: 8 }, (_, i) => String(i).repeat(8) + '-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  for (const id of ids) writeFileSync(s.file(id), lines([s.record('user', user('Question ' + id), id)]));
  const results = await Promise.all(ids.map(id => s.start(['--hook'], stop(id))));
  assert.ok(results.every(r => r.code === 0 && r.output === ''), JSON.stringify(results));
  for (const id of ids) assert.match(s.read(id), new RegExp('Question ' + id));
  const db = new DatabaseSync(join(s.data, 'history.sqlite'), { readOnly: true });
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(db.prepare('SELECT count(*) AS n FROM conversations').get().n, ids.length);
  } finally { db.close(); }
});

test('the hook waits for a reply that reaches the file after the event', async t => {
  const s = setup(t);
  writeFileSync(s.file(main), lines([s.record('user', user('One'))]));
  const running = s.start(['--hook'], stop(main, 'Late reply'));
  await sleep(700);
  appendFileSync(s.file(main), lines([s.record('assistant', claude(text('Late reply')))]));
  assert.deepEqual(await running, { code: 0, output: '' });
  assert.match(s.read(main), /Late reply/);
});

test('the hook ignores a matching reply from the previous turn and waits for a complete line', async t => {
  const s = setup(t);
  const reply = () => s.record('assistant', claude(text('OK')));
  writeFileSync(s.file(main), lines([s.record('user', user('One')), reply(), s.record('user', user('Two'))]));
  const running = s.start(['--hook'], stop(main, 'OK'));
  await sleep(500);
  appendFileSync(s.file(main), JSON.stringify(reply()));
  await sleep(500);
  appendFileSync(s.file(main), '\n');
  assert.deepEqual(await running, { code: 0, output: '' });
  assert.equal(s.read(main).match(/OK/g)?.length, 2);
});

test('late and growing outputs refresh session and subagent documents without new messages', t => {
  const s = setup(t);
  const records = lines([s.record('user', user('Read')),
    s.record('assistant', claude(call('read', 'Read', {}))),
    s.record('user', user([result('read', '<persisted-output>\nFull output saved to: /demo/big.txt\n')]))]);
  const root = join(s.project, main);
  mkdirSync(join(root, 'subagents'), { recursive: true });
  writeFileSync(join(root, 'subagents', agent + '.jsonl'), records);
  writeFileSync(s.file(main), records);
  assert.equal(s.run().status, 0);
  mkdirSync(join(root, 'tool-results'));
  const file = join(root, 'tool-results', 'big.txt');
  const check = (expected, rendered) => {
    const { status, result, stderr } = s.run([main]);
    assert.equal(status, 0, stderr);
    assert.equal(result.rendered, rendered);
    for (const id of [main, main + '.' + agent]) assert.ok(s.tools(id)[0].includes(expected));
  };
  writeFileSync(file, 'Partial');
  check('Partial', 2);
  appendFileSync(file, ' and complete');
  check('Partial and complete', 2);
  check('Partial and complete', 0);
  writeFileSync(file, '');
  check('Partial and complete', 0);
  rmSync(file);
  assert.equal(s.run(['--render']).status, 0);
  assert.match(s.tools(main)[0], /Partial and complete/);
});
