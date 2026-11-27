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
| [request-log](request-log) | `/requests` opens a live browser dashboard of every model request: tokens, cache hits, the transcript sent, tools offered and the response. Writes plain-text transcripts to `~/.claude/request-log/` |

## Install

```sh
claude plugin marketplace add /Users/ivanyu/Projects/Claude-Mods
claude plugin install context-meter@claude-mods --scope user
claude plugin install cache-warmth@claude-mods --scope user
claude plugin install session-name@claude-mods --scope user
claude plugin install model-effort@claude-mods --scope user
claude plugin install profile-switch@claude-mods --scope user
claude plugin install request-log@claude-mods --scope user
```

Edits to a mod's folder take effect after `/reload-plugins` in a running session.

## request-proxy (exact API capture)

Not a mod: a local proxy that sits between Claude Code and the API and records every request
and response exactly as sent — system prompt, tool schemas, messages, parameters — with its own
live dashboard. Auth headers are redacted before anything is written.

```sh
request-proxy/claude-logged            # starts the proxy if needed, then runs claude through it
open http://127.0.0.1:8787/            # dashboard
```

Or by hand: `node request-proxy/proxy.mjs`, then `ANTHROPIC_BASE_URL=http://127.0.0.1:8787 claude`.
Records go to `~/.claude/request-log/proxy/<run>/` (gzipped JSON, plain text inside; system prompts
and tool lists stored once under `parts/`). Env: `PORT`, `UPSTREAM`, `LOG_DIR`.

## Develop

```sh
claude plugin validate context-meter
claude plugin test context-meter
```
