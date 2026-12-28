import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { turns } from './conversation.js';

const hash = text => createHash('sha256').update(text).digest('hex');
// Changing the formatting code refreshes saved documents. Normalize line
// endings so that a different checkout does not.
const template = hash(['./markdown.js', './conversation.js']
  .map(file => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\r\n/g, '\n')).join('\0'));

const inline = text => String(text).replace(/\s+/g, ' ').trim().replace(/[\\`*_[\]<>|]/g, '\\$&');
const shorten = (text, limit) => text.length > limit ? text.slice(0, limit - 1).trimEnd() + '…' : text;
const pad = value => String(value).padStart(2, '0');
const dayOf = date => [pad(date.getDate()), pad(date.getMonth() + 1), date.getFullYear()].join('.');
const timeOf = date => pad(date.getHours()) + ':' + pad(date.getMinutes());

function write(path, content) {
  if (existsSync(path)) {
    if (readFileSync(path).equals(Buffer.from(content))) return;
  } else mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temp, content, { mode: 0o600, flag: 'wx' });
    renameSync(temp, path);
  } catch (e) { rmSync(temp, { force: true }); throw e; }
}

function fence(text, language = 'text') {
  let length = 3;
  for (const [run] of text.matchAll(/`+/g)) length = Math.max(length, run.length + 1);
  const mark = '`'.repeat(length);
  return mark + language + '\n' + text.replace(/\n$/, '') + '\n' + mark + '\n';
}

function saveImage(folder, part) {
  const { type, media_type: media, data } = part.source ?? {};
  if (type !== 'base64' || typeof data !== 'string') return null;
  const extension = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' }[media];
  if (!extension) return null;
  const name = hash(data).slice(0, 32) + '.' + extension;
  write(join(folder, name), Buffer.from(data, 'base64'));
  return name;
}

function toolTitle({ name, input }) {
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  const detail = [input.description, input.title, input.file_path && basename(String(input.file_path).replaceAll('\\', '/')),
    input.command, input.skill, input.query, input.pattern, input.url, mcp && input.tool].find(v => typeof v === 'string' && v.trim());
  return (mcp ? mcp[1] + '.' + mcp[2] : name) + (detail ? ': ' + shorten(detail.trim().split('\n')[0], 100) : '');
}

function toolDocument(info, turn, item, folder, output) {
  const lines = ['# ' + inline(toolTitle(item)) + '\n\n[Return to the conversation](../../md/' + info.id + '.md#turn-' + turn.id + ')\n\n## Input\n'];
  for (const [key, value] of Object.entries(item.input)) {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    lines.push('\n**' + inline(key) + '**\n\n' + fence(text, typeof value === 'string' ? 'text' : 'json'));
  }
  lines.push('\n## ' + (item.result?.failed ? 'Result (failed)' : 'Result') + '\n');
  const content = item.result?.content;
  if (content == null || content.length === 0) lines.push('\nNo result recorded.\n');
  for (const part of typeof content === 'string' ? [{ type: 'text', text: content }] : content ?? []) {
    const image = part.type === 'image' && saveImage(folder, part);
    if (image) lines.push('\n![Image](' + image + ')\n');
    else if (part.type === 'image') lines.push('\nImage available only in SQLite.\n');
    else if (part.type === 'text') {
      lines.push('\n' + fence(part.text));
      const full = part.text.startsWith('<persisted-output>') &&
        /Full output saved to: .*?([^\\/\r\n]+)\r?$/m.exec(part.text)?.[1];
      const saved = full && output(full);
      if (typeof saved === 'string') lines.push('\n## Full output\n\n' + fence(saved));
    } else lines.push('\n' + fence(JSON.stringify(part, null, 2), 'json'));
  }
  return lines.join('');
}

// Multi-line text and block Markdown start on their own line.
function message(author, time, text) {
  const separate = text.includes('\n') || /^(?:[#>|`~!]|[-+*](?:\s|[-*])|\d+[.)]\s)/.test(text);
  return '\n**' + inline(author) + (time ? ' · ' + time : '') + ':**' + (separate ? '\n\n' : ' ') + text + '\n';
}

function document(info, list, catalog, folder, output, chronological) {
  const up = chronological ? '../md/' : '';
  const other = target => '[' + inline(target.title) + '](' + up + target.id + '.md)';
  const front = { title: info.title, session_id: info.session, cwd: info.cwd, created_at: info.created ?? null,
    updated_at: info.updated ?? null, forked_from: info.parent ?? null, turn_count: list.length, source: 'claude-code' };
  const lines = ['---\n', ...Object.entries(front).map(([key, value]) => key + ': ' + JSON.stringify(value) + '\n'), '---\n\n# ',
    inline(info.title), '\n\n[All conversations](../../toc.md) · ', chronological ? 'Oldest' : 'Newest',
    ' turns first. Messages within each turn are chronological.\n'];
  const parent = info.parent && catalog.get(info.parent);
  const origin = parent ? other(parent) : info.parent + ' (unavailable)';
  if (info.parent) lines.push('\nForked from ' + origin + '\n');
  if (info.agent) {
    const owner = catalog.get(info.agent.session);
    if (owner) lines.push('\nSubagent of ' + other(owner) + '\n');
  }
  const agents = new Map(info.agents.map(agent => [agent.agent.toolUseId, agent]));
  const called = new Set(list.flatMap(turn => turn.items.map(item => item.id)));
  const loose = info.agents.filter(agent => !called.has(agent.agent.toolUseId));
  if (loose.length) lines.push('\nOther subagents: ' + loose.map(other).join(' · ') + '\n');

  const blocks = [];
  let previous;
  for (const turn of list) {
    // The parent holds these turns too. Mark where the fork goes its own way.
    if (previous?.copied && !turn.copied) blocks.push('\n---\n\nEverything ' +
      (chronological ? 'above' : 'below') + ' this line was copied from ' + origin + '\n\n---\n');
    blocks.push(render(turn));
    previous = turn;
  }
  let day;
  for (const block of chronological ? blocks : blocks.reverse()) {
    if (typeof block === 'string') { lines.push(block); continue; }
    if (block.day && block.day !== day) lines.push('\n**' + (day = block.day) + '**\n');
    lines.push(block.text);
  }
  return lines.join('');

  function render(turn) {
    const text = ['\n<a id="turn-' + turn.id + '"></a>\n'];
    let shown, tools = false, first;
    for (const item of turn.items) {
      const date = item.time ? new Date(item.time) : null;
      first ??= date;
      const now = date && timeOf(date);
      if (item.kind === 'tool') {
        const name = hash(item.id).slice(0, 32) + '.md';
        write(join(folder, name), toolDocument(info, turn, item, folder, output));
        if (!tools) text.push('\n');
        const agent = agents.get(item.id);
        text.push('- [' + inline(toolTitle(item)) + '](../tools/' + info.id + '/' + name + ')' +
          (item.result?.failed ? ' (failed)' : '') + (agent ? ' · [Subagent conversation](' + up + agent.id + '.md)' : '') + '\n');
        tools = true;
        continue;
      }
      tools = false;
      if (item.kind === 'note') text.push('\n*' + inline(item.text) + '*\n');
      else if (item.kind === 'summary') {
        const name = hash(item.id).slice(0, 32) + '.md';
        write(join(folder, name), '# Summary of the earlier conversation\n\n[Return to the conversation](../../md/' +
          info.id + '.md#turn-' + turn.id + ')\n\n' + item.text + '\n');
        text.push('\n*Claude continued from a [summary of the earlier conversation](../tools/' + info.id + '/' + name + ').*\n');
      } else {
        const images = (item.images ?? []).map(part => {
          const name = saveImage(folder, part);
          return name ? '![Image](../tools/' + info.id + '/' + name + ')' : '*Image available only in SQLite.*';
        });
        text.push(message(item.author, now === shown ? null : now, [item.text, ...images].filter(Boolean).join('\n\n')));
        shown = now;
      }
    }
    return { text: text.join(''), day: first && dayOf(first) };
  }
}

function load(db, id) {
  return db.prepare('SELECT entry FROM entries WHERE conversation=? ORDER BY position').all(id).map(row => JSON.parse(row.entry));
}

// Skip labels such as "USER:" that tools put before the actual prompt.
function titleLine(text) {
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  return lines.find(line => !/^[\w ]{1,20}:$/.test(line)) ?? lines[0];
}

function firstMessage(db, id, meta) {
  for (const { entry } of db.prepare('SELECT entry FROM entries WHERE conversation=? ORDER BY position').iterate(id)) {
    const text = turns([JSON.parse(entry)], { ...meta, id })[0]?.items.find(item => item.kind === 'message')?.text;
    if (text) return shorten(titleLine(text), 100);
  }
}

export function renderAll(db, root, { ids, force, chronological, stats }) {
  const catalog = new Map();
  for (const row of db.prepare('SELECT * FROM conversations ORDER BY id').all()) {
    const meta = JSON.parse(row.metadata);
    const title = meta.title || meta.agent?.title || meta.suggested || firstMessage(db, row.id, meta) || row.id;
    catalog.set(row.id, { ...meta, id: row.id, session: row.session, title, cwd: meta.cwd ?? '',
      revision: row.revision, rendered: row.rendered, agents: [] });
  }
  for (const info of catalog.values()) if (info.agent) catalog.get(info.session)?.agents.push(info);
  const history = join(root, 'history');
  const output = session => name => db.prepare('SELECT content FROM outputs WHERE session=? AND name=?').get(session, name)?.content;
  for (const info of catalog.values()) {
    if (ids && !ids.has(info.session)) continue;
    const path = join(history, 'md', info.id + '.md');
    const signature = hash(JSON.stringify([template, info.revision, info.title, catalog.get(info.parent)?.title,
      catalog.get(info.agent?.session)?.title, info.agents.map(agent => [agent.id, agent.title])]));
    const extra = chronological && !info.agent;
    if (!force && !extra && info.rendered === signature && existsSync(path)) continue;
    try {
      const list = turns(load(db, info.id), info);
      const folder = join(history, 'tools', info.id);
      write(path, document(info, list, catalog, folder, output(info.session), false));
      if (extra) write(join(history, 'chronological', info.id + '.md'),
        document(info, list, catalog, folder, output(info.session), true));
      db.prepare('UPDATE conversations SET rendered=? WHERE id=?').run(signature, info.id);
      stats.rendered++;
    } catch (e) {
      console.error(info.id + ': Markdown export failed (' + (e.code || e.message) + ').');
      stats.failed++;
    }
  }
  writeIndex(root, catalog);
}

function writeIndex(root, catalog) {
  const lines = ['# Claude Code conversations\n\nWorking directories and conversations are sorted by latest activity.\n'];
  const latest = [...catalog.values()].filter(info => !info.agent)
    .sort((a, b) => (b.updated ?? '').localeCompare(a.updated ?? ''));
  for (const [cwd, list] of Map.groupBy(latest, info => info.cwd)) {
    lines.push('\n## ' + inline(cwd || 'Unknown directory') + '\n\n');
    for (const info of list) {
      const title = existsSync(join(root, 'history', 'md', info.id + '.md'))
        ? '[' + inline(info.title) + '](history/md/' + info.id + '.md)' : inline(info.title) + ' (not rendered)';
      lines.push('- ' + title + (info.updated ? ' · ' + dayOf(new Date(info.updated)) + ' ' + timeOf(new Date(info.updated)) : '') + '\n');
    }
  }
  write(join(root, 'toc.md'), lines.join(''));
}
