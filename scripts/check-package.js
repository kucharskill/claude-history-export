import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import pkg from '../package.json' with { type: 'json' };
import { checkArchive, packageFiles } from './package-files.mjs';

const tmp = resolve('.tmp');
mkdirSync(tmp, { recursive: true });
const dir = mkdtempSync(join(tmp, 'Łódź consumer '));
try {
  const options = { encoding: 'utf8', windowsHide: true };
  const [pack] = Object.values(JSON.parse(execFileSync(process.execPath, [
    process.env.npm_execpath, 'pack', '--json', '--ignore-scripts', '--pack-destination', dir,
  ], options)));
  const archive = readFileSync(join(dir, pack.filename));
  const files = packageFiles();
  assert.equal(checkArchive(process.cwd(), join(dir, pack.filename)), pack.integrity);
  writeFileSync(join(dir, 'package.json'), '{"name":"consumer","private":true}');
  const npx = (...args) => execFileSync(process.execPath, [
    join(dirname(process.env.npm_execpath), 'npx-cli.js'), '-y', '--prefer-online',
    '--package=./' + pack.filename, '--', pkg.name, ...args,
  ], { ...options, cwd: dir, env: { ...process.env, npm_config_cache: join(dir, 'cache'),
    npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_fund: 'false',
    LOCALAPPDATA: dir, HOME: dir, USERPROFILE: dir, XDG_DATA_HOME: dir,
    CLAUDE_CONFIG_DIR: '', CLAUDE_HISTORY_DIR: '' } });
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const project = join(dir, '.claude', 'projects', 'demo');
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, id + '.jsonl'), JSON.stringify({ type: 'user', uuid: 'u1', sessionId: id, cwd: dir,
    timestamp: '2026-01-01T12:00:00.000Z', message: { role: 'user', content: 'Packaged question' } }) + '\n');
  assert.match(npx('--help'), /Usage: claude-history-export \[SESSION-ID\]/);
  assert.equal(npx('--version').trim(), pkg.version);
  const result = JSON.parse(npx());
  assert.ok(result.root.startsWith(dir));
  assert.equal(result.failed, 0);
  assert.equal(result.markdown, join(result.root, 'toc.md'));
  assert.match(readFileSync(result.markdown, 'utf8'), /Packaged question/);
  assert.match(readFileSync(JSON.parse(npx(id)).markdown, 'utf8'), /Packaged question/);
  writeFileSync(join(tmp, pack.filename), archive);
  console.log(pack.filename, files.length, 'files verified', pack.integrity);
} finally { rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); }
