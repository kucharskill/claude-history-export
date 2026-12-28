import { homedir } from 'node:os';
import { join } from 'node:path';
import { renderAll } from './markdown.js';
import { conversations, projectsDir, subagents } from './source.js';
import { importFile, importOutputs, locked } from './store.js';

// Follow the usual application data folder of each system.
export function dataDir({ env, platform } = process, home = homedir()) {
  if (env.CLAUDE_HISTORY_DIR) return env.CLAUDE_HISTORY_DIR;
  if (platform === 'win32') return join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'claude-history', 'Data');
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'claude-history');
  return join(env.XDG_DATA_HOME || join(home, '.local', 'share'), 'claude-history');
}

export function backup({ id, last, render = false, chronological = false } = {}) {
  const dir = dataDir(), root = join(dir, 'exports');
  return locked(dir, db => {
    const stats = { found: 0, updated: 0, rendered: 0, failed: 0, invalid_lines: 0 };
    let ids = id ? new Set([id]) : null;
    if (!render) {
      let sources = conversations(projectsDir());
      if (id) sources = sources.filter(source => source.id === id);
      if (last) {
        sources = sources.slice(0, last);
        ids = new Set(sources.map(source => source.id));
      }
      stats.found = sources.length;
      for (const source of sources) {
        let sessionUpdated = false;
        for (const file of [source, ...subagents(source)]) {
          try {
            const { changed, invalid } = importFile(db, file);
            if (changed) stats.updated++;
            if (file === source) sessionUpdated = changed;
            stats.invalid_lines += invalid;
          } catch (e) {
            if (e.code === 'ERR_SQLITE_ERROR') throw e;
            console.error(file.id + ': could not read the conversation (' + (e.code || e.message) + ').');
            stats.failed++;
          }
        }
        if (importOutputs(db, source) && !sessionUpdated) stats.updated++;
      }
    }
    if (id && !db.prepare('SELECT 1 FROM conversations WHERE id=?').get(id))
      throw Error('Conversation not found: ' + id);
    renderAll(db, root, { ids, force: render, chronological, stats });
    const folder = join(root, 'history', chronological ? 'chronological' : 'md');
    return { root, markdown: id ? join(folder, id + '.md') : join(root, 'toc.md'), ...stats };
  }, id);
}
