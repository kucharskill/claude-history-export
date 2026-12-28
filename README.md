# Claude History Export

Keep a local backup of your Claude Code conversations and read them as linked Markdown. The backup keeps conversations after Claude Code deletes the original files, which it does after 30 days by default.

You need Node.js 22.18 or later. Run this command in the tool's folder.

```sh
node cli.js
```

It saves all local conversations and prints a JSON summary. Open the file named in the `markdown` field to browse the index. Later runs read only what was added since the last run.

## Choose what to export

| Command | Result |
| --- | --- |
| `node cli.js` | Back up all conversations. |
| `node cli.js SESSION-ID` | Back up one conversation and its subagents. |
| `node cli.js --last 10` | Back up the 10 most recently updated conversations. |
| `node cli.js SESSION-ID --chronological` | Also write a copy that starts with the oldest turn and return its path. |
| `node cli.js --render` | Rebuild all Markdown from the saved database. |

The session ID is the name of the `.jsonl` file in `~/.claude/projects`.

## What the Markdown contains

- Your messages, Claude's replies and answers to Claude's questions. The newest turns come first, and messages within a turn are in chronological order.
- A list of tool calls in the place where they were used. Each one links to a file with its input and result. Failed calls are marked.
- Links to subagent conversations and to the conversation a fork came from. A line marks where the copied part of a fork ends.
- Images from messages and tool results.

When Claude Code shortens a long conversation, the full earlier messages stay in the export, with a link to the summary at the point where it was made. Claude's thinking and technical messages added by the application appear only in the database or are skipped.

## Export after every turn

Add a `Stop` hook to `~/.claude/settings.json`. Replace the path with the location of `cli.js`.

```json
{
  "hooks": {
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node \"C:/path/to/claude-history/cli.js\" --hook",
            "async": true
          }
        ]
      }
    ]
  }
}
```

The hook updates only the current conversation and prints nothing on success.

## Find your files

The backup is stored in `~/.claude-history`. Set `CLAUDE_HISTORY_DIR` to use another folder. If you moved the Claude Code settings with `CLAUDE_CONFIG_DIR`, the exporter follows that variable.

- `history.sqlite` holds the original messages and large tool results. Keep this file when moving the backup.
- `exports/toc.md` lists conversations by working directory, with the latest first.
- `exports/history/md` holds the conversations, and `exports/history/tools` holds tool calls and images.

Conversations can contain passwords, keys and private files, so keep this folder private.

## Limitations

The exporter reads Claude Code's internal files on this computer. A Claude Code update can change their format. Conversations held only on claude.ai are not included.
