# Claude History Export

Keep a local backup of your Claude Code conversations and read them as linked Markdown. The backup keeps conversations after Claude Code deletes the original files, which it does after 30 days by default.

With Node.js 22.18 or later and npm installed, run the backup from any directory.

```sh
npx -y --prefer-online claude-history-export@latest
```

If you use Bun, run `bunx --bun claude-history-export@latest` instead.

It saves all local conversations and prints a JSON summary. Open the file named in the `markdown` field to browse the index. Later runs read only what was added since the last run.

## Choose what to export

Add these arguments to the same command.

| Arguments | Result |
| --- | --- |
| none | Back up all conversations. |
| `SESSION-ID` | Back up one conversation and its subagents. |
| `--last 10` | Back up the 10 most recently updated conversations. |
| `SESSION-ID --chronological` | Also write a copy that starts with the oldest turn and return its path. |
| `--render` | Rebuild all Markdown from the saved database. |

The session ID is the name of the `.jsonl` file in `~/.claude/projects`.

## What the Markdown contains

- Your messages, Claude's replies and answers to Claude's questions. The newest turns come first, and messages within a turn are in chronological order.
- A list of tool calls in the place where they were used. Each one links to a file with its input and result. Failed calls are marked.
- Links to subagent conversations and to the conversation a fork came from. A line marks where the copied part of a fork ends.
- Images from messages and tool results.

When Claude Code shortens a long conversation, the full earlier messages stay in the export, with a link to the summary at the point where it was made. Claude's thinking and technical messages added by the application appear only in the database or are skipped.

## Export after every turn

Add a `Stop` hook to `~/.claude/settings.json`.

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "npx -y --prefer-online claude-history-export@latest --hook",
            "async": true,
            "timeout": 3600
          }
        ]
      }
    ]
  }
}
```

The hook runs in the background, updates only the current conversation and prints nothing on success. Several conversations can end a turn at the same time. Their exports run one after another, and each conversation has at most one export waiting. That export includes everything saved before it starts.

## Find your files

| Platform | Default data folder |
| --- | --- |
| Windows | `%LOCALAPPDATA%\claude-history\Data` |
| macOS | `~/Library/Application Support/claude-history` |
| Linux | `$XDG_DATA_HOME/claude-history` or `~/.local/share/claude-history` |

Set `CLAUDE_HISTORY_DIR` to use another folder. If you moved the Claude Code settings with `CLAUDE_CONFIG_DIR`, the exporter follows that variable.

- `history.sqlite` holds the original messages and large tool results. Keep this file when moving the backup.
- `exports/toc.md` lists conversations by working directory, with the latest first.
- `exports/history/md` holds the conversations, and `exports/history/tools` holds tool calls and images.

Conversations can contain passwords, keys and private files, so keep this folder private.

## Limitations

The exporter reads Claude Code's internal files on this computer. A Claude Code update can change their format. Conversations held only on claude.ai are not included.
