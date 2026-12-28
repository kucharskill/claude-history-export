const subagent = /^a[a-f0-9]{16}$/;
const reminder = /^\s*<(system-reminder|cu_window_hints)>[\s\S]*?<\/\1>/;

function clean(text) {
  while (reminder.test(text)) text = text.replace(reminder, '');
  return text.replace(/^\s*<!-- reply \d+ -->[ \t]*\n/gm, '').trim();
}

const parts = content => typeof content === 'string' ? [{ type: 'text', text: content }]
  : Array.isArray(content) ? content : [];

// Returns null for entries that the application added for the model.
function incoming(record, content, origin) {
  const blocks = parts(content);
  if (blocks.some(p => p.type === 'tool_result')) return null;
  const text = clean(blocks.filter(p => p.type === 'text').map(p => p.text).join('\n\n'));
  if (origin?.kind === 'peer') {
    // The complete report of a subagent is in its own document.
    if (subagent.test(origin.from)) return null;
    return { kind: 'message', author: 'Another session' + (origin.name ? ' (' + origin.name + ')' : ''),
      text: clean(origin.body ?? text) };
  }
  if (record.isMeta || (origin && origin.kind !== 'human') || /^<(?:task-notification|local-command-\w+)>/.test(text)) return null;
  if (/^\[Request interrupted by user[^\]]*\]$/.test(text)) return { kind: 'note', text: 'Interrupted by the user' };
  const command = /^<command-name>([^<]*)<\/command-name>/.exec(text);
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1].trim();
  const images = blocks.filter(p => p.type === 'image');
  const body = command ? '`' + (command[1] + ' ' + (args ?? '')).trim() + '`' : text;
  return body || images.length ? { kind: 'message', author: 'User', text: body, images } : null;
}

function answered(result) {
  const answers = result?.details?.answers;
  if (!answers || !Object.keys(answers).length) return null;
  return Object.entries(answers).map(([question, answer]) =>
    '> ' + question.replaceAll('\n', '\n> ') + '\n\n' + [answer].flat().join(', ')).join('\n\n');
}

// Group entries into turns. A turn starts with a message from the user or
// another session. Work resumed by a finished background task stays in it.
export function turns(records, { agent, id }) {
  const results = new Map();
  for (const record of records) {
    if (record.type !== 'user') continue;
    for (const part of parts(record.message?.content))
      if (part.type === 'tool_result')
        results.set(part.tool_use_id, { content: part.content, failed: part.is_error === true, details: record.toolUseResult });
  }
  const list = [];
  let copied = false;
  function start(record) {
    list.push({ id: record.uuid, items: [], copied });
  }
  function add(record, item) {
    if (!list.length) start(record);
    list.at(-1).items.push({ ...item, time: record.timestamp });
  }
  for (const record of records) {
    copied = !agent && !!record.sessionId && record.sessionId.toLowerCase() !== id;
    if (record.type === 'user') {
      if (record.isCompactSummary) {
        add(record, { kind: 'summary', id: record.uuid, text: parts(record.message.content).map(p => p.text ?? '').join('\n') });
        continue;
      }
      const item = incoming(record, record.message?.content, record.origin);
      if (!item) continue;
      if (item.author === 'User' && agent) item.author = 'Task';
      if (item.kind === 'message') start(record);
      add(record, item);
    } else if (record.type === 'attachment') {
      // Sent while the agent was working, so it belongs to the current turn.
      const item = incoming(record.attachment, record.attachment.prompt, record.attachment.origin);
      if (item) add(record, item);
    } else if (record.type === 'assistant') {
      for (const part of parts(record.message?.content)) {
        if (part.type === 'text' && part.text.trim()) {
          add(record, record.isApiErrorMessage ? { kind: 'note', text: part.text }
            : { kind: 'message', author: 'Claude', text: part.text.trim() });
        } else if (part.type === 'tool_use') {
          const result = results.get(part.id);
          const answer = part.name === 'AskUserQuestion' && answered(result);
          if (answer) add(record, { kind: 'message', author: 'User', text: answer });
          else if (part.name === 'SubagentHandback' && part.input?.message)
            add(record, { kind: 'message', author: 'Claude', text: part.input.message });
          else {
            if (part.name === 'ExitPlanMode' && part.input?.plan)
              add(record, { kind: 'message', author: 'Claude', text: part.input.plan });
            add(record, { kind: 'tool', id: part.id, name: part.name, input: part.input ?? {}, result });
          }
        }
      }
    }
  }
  return list;
}
