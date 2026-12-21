# Claude Mods

Personal Claude Code mods, published as a local plugin marketplace.

| Mod | What it does |
| --- | --- |
| [context-meter](context-meter) | Context window usage (bar, %, tokens) on the mods row under the prompt footer |
| [cache-warmth](cache-warmth) | Time left before the prompt cache goes cold, on the mods row |
| [git-branch](git-branch) | The working directory's git branch on the mods row, plus the worktree name when in a linked worktree |
| [image-preview](image-preview) | A thumbnail of each image pasted into the prompt, above the prompt box, before you send it |
| [model-effort](model-effort) | Current model and effort level, on the mods row |
| [profile-switch](profile-switch) | `/profile` switches the signed-in Claude account and shows each account's remaining usage (company or personal) |
| [workflow-dashboard](workflow-dashboard) | `/workflows-dashboard` opens a live browser dashboard of every workflow: each saved or run workflow's steps and script, and each run's steps, agents by step, and what every agent was asked and answered. Optional tabs for a folder of run results (`runs/<name>/<stamp>/`) |
| [request-log](request-log) | `/requests` opens a live browser dashboard of every model request: tokens, cache hits, the transcript sent, tools offered and the response. Writes plain-text transcripts to `~/.claude/request-log/`, keeping the last 500 requests per session and removing sessions idle for 14 days |
| [pretty-tables](pretty-tables) | Markdown tables in Claude's replies drawn as box-bordered grids sized to the terminal: long cells wrap, too-wide tables become one card per row. `/tables` toggles it for the session |

## Install

```sh
claude plugin marketplace add /Users/ivanyu/Projects/Claude-Mods
claude plugin install context-meter@claude-mods --scope user
claude plugin install cache-warmth@claude-mods --scope user
claude plugin install session-name@claude-mods --scope user
claude plugin install model-effort@claude-mods --scope user
claude plugin install profile-switch@claude-mods --scope user
claude plugin install request-log@claude-mods --scope user
claude plugin install workflow-dashboard@claude-mods --scope user
claude plugin install pretty-tables@claude-mods --scope user
```

Edits to a mod's folder take effect after `/reload-plugins` in a running session.

## Develop

```sh
claude plugin validate context-meter
claude plugin test context-meter
```
