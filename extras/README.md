# Extras

Tools for working with Rattle, added in this fork by Ralpberry Labs. They are not part of Anthropic's release, and upstream does not take contributions, so they live here.

| Folder | What it does |
|---|---|
| [`vscode-rattle/`](vscode-rattle/README.md) | A VS Code extension: highlighting for `.rt` files with AnTT inside contracts, snippets, and a **Rattle: Check** command that turns open proof goals into editor diagnostics and a goals view. |
| [`rattle-mcp/`](rattle-mcp/README.md) | An MCP server for AI agents: lists a crate's contracts, runs the proving loop and returns open goals as data, searches AnTT lemmas by name, and has prompts that explain contracts in plain English. |
| [`antt-cache-check/`](antt-cache-check/README.md) | A CLI for the "stale AnTT caches" hole in the threat model: it finds checked files that no longer match their sources or allowed axioms, and with `--clean` removes them. |

## Status

All three are tested without the compiler: 14, 21 and 7 tests pass. The compiler needs x86-64 Linux, so none of them has run against real compiler output yet. The goal-report format they parse was rebuilt from the compiler's format strings, and each README says what is still unverified. Run the compiler elsewhere and point the tools at it over `ssh` or `docker exec`.

## Install the extension

Download `vscode-rattle-0.1.0.vsix` from this fork's [releases](https://github.com/Ralpberry-Labs/rattle/releases), then:

```sh
code --install-extension vscode-rattle-0.1.0.vsix
```

## License

Apache-2.0, like the rest of the repository.
