# Claude Mods

Personal Claude Code mods, published as a local plugin marketplace.

| Mod | What it does |
| --- | --- |
| [context-meter](context-meter) | Context window usage (bar, %, tokens) in the prompt footer |
| [cache-warmth](cache-warmth) | Time left before the prompt cache goes cold, in the prompt footer |
| [model-effort](model-effort) | Current model and effort level, in the prompt footer |
| [profile-switch](profile-switch) | `/profile` switches the signed-in Claude account and shows each account's remaining usage (company or personal) |

## Install

```sh
claude plugin marketplace add /Users/ivanyu/Projects/Claude-Mods
claude plugin install context-meter@claude-mods --scope user
claude plugin install cache-warmth@claude-mods --scope user
claude plugin install model-effort@claude-mods --scope user
claude plugin install profile-switch@claude-mods --scope user
```

Edits to a mod's folder take effect after `/reload-plugins` in a running session.

## Develop

```sh
claude plugin validate context-meter
claude plugin test context-meter
```
