# Claude Mods

Personal Claude Code mods, published as a local plugin marketplace.

| Mod | What it does |
| --- | --- |
| [context-meter](context-meter) | Context window usage (bar, %, tokens) in the prompt footer |

## Install

```sh
claude plugin marketplace add /Users/ivanyu/Projects/Claude-Mods
claude plugin install context-meter@claude-mods --scope user
```

Edits to a mod's folder take effect after `/reload-plugins` in a running session.

## Develop

```sh
claude plugin validate context-meter
claude plugin test context-meter
```
