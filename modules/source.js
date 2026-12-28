import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const validId = value => typeof value === 'string' && uuid.test(value);

export const projectsDir = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects');

function entries(dir) {
  try { return readdirSync(dir, { withFileTypes: true }); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
}

// A conversation is <project>/<session>.jsonl. Its subagents are stored in
// <project>/<session>/subagents. Forks copy that folder, so an agent ID is
// unique only together with its session ID.
export function conversations(dir) {
  const found = [];
  for (const project of entries(dir)) {
    if (!project.isDirectory()) continue;
    for (const file of entries(join(dir, project.name))) {
      const session = basename(file.name, '.jsonl');
      if (!file.isFile() || !file.name.endsWith('.jsonl') || !validId(session)) continue;
      const path = join(dir, project.name, file.name);
      found.push({ id: session.toLowerCase(), path, modified: statSync(path).mtimeMs });
    }
  }
  return found.sort((a, b) => b.modified - a.modified);
}

export function subagents({ id, path }) {
  const dir = join(dirname(path), basename(path, '.jsonl'), 'subagents');
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true })
    .filter(name => /(?:^|[\\/])agent-[\w-]+\.jsonl$/.test(name))
    .map(name => {
      const agent = basename(name, '.jsonl');
      const file = join(dir, name);
      let meta = {};
      try { meta = JSON.parse(readFileSync(file.replace(/\.jsonl$/, '.meta.json'), 'utf8')); }
      catch { /* Optional details. The conversation is complete without them. */ }
      return { id: id + '.' + agent, path: file, session: id,
        agent: { session: id, toolUseId: meta.toolUseId ?? null, title: meta.description ?? null } };
    });
}

// Large tool results are kept beside the conversation, with only a preview inside it.
export function* savedOutputs({ path }) {
  const dir = join(dirname(path), basename(path, '.jsonl'), 'tool-results');
  for (const file of entries(dir))
    if (file.isFile() && /\.(?:txt|json|md)$/i.test(file.name)) yield { name: file.name, path: join(dir, file.name) };
}

function includesReply(path, reply) {
  const fd = openSync(path, 'r');
  try {
    const { size } = fstatSync(fd);
    const length = Math.min(size, 1 << 20);
    const lines = read(fd, size - length, length).toString('utf8').split('\n');
    lines.pop(); // readNew also waits for the terminating newline.
    for (const line of lines.reverse()) {
      let record;
      try { record = JSON.parse(line); } catch { continue; }
      // Older turns may end with precisely the same reply.
      if (record?.type === 'user' || record?.attachment?.type === 'queued_command') return false;
      if (record?.type !== 'assistant') continue;
      const content = record.message?.content;
      if (typeof content === 'string') return content.trim() === reply;
      if (!Array.isArray(content)) return false;
      const texts = content.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text.trim()).filter(Boolean);
      return texts.at(-1) === reply || texts.join('\n') === reply || texts.join('\n\n') === reply;
    }
    return false;
  } finally { closeSync(fd); }
}

// Claude Code writes the file in the background, so the last reply can appear
// shortly after the Stop event. Wait for it, but never for long.
export function waitForReply(id, reply, limit = 10000) {
  const path = conversations(projectsDir()).find(source => source.id === id)?.path;
  if (!path || typeof reply !== 'string' || !reply.trim()) return;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (const end = Date.now() + limit; Date.now() < end && !includesReply(path, reply.trim());) Atomics.wait(pause, 0, 0, 200);
}

const tailSize = 1024;

function read(fd, start, length) {
  const buffer = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const count = readSync(fd, buffer, done, length - done, start + done);
    if (!count) break;
    done += count;
  }
  return buffer.subarray(0, done);
}

// Read only complete lines added since the last run. If the text before the
// saved position differs, the file was rewritten and is read from the start.
export function readNew(path, saved) {
  const fd = openSync(path, 'r');
  try {
    const { size } = fstatSync(fd);
    let start = 0;
    if (saved && size >= saved.position) {
      const length = Math.min(tailSize, saved.position);
      if (read(fd, saved.position - length, length).toString('base64') === saved.tail) start = saved.position;
    }
    const data = read(fd, start, size - start);
    const end = data.lastIndexOf(10) + 1;
    const position = start + end;
    const length = Math.min(tailSize, position);
    const records = [];
    let invalid = 0;
    for (const line of data.toString('utf8', 0, end).split('\n')) {
      if (!line.trim()) continue;
      try { records.push(JSON.parse(line)); }
      catch { invalid++; }
    }
    return { records, invalid, position, tail: read(fd, position - length, length).toString('base64') };
  } finally { closeSync(fd); }
}
