# Pi LSP Diagnostics Extension

Connect to LSP (Language Server Protocol) servers and expose real compiler/linter diagnostics as a tool the LLM can call. This gives Pi deeper context about your code - type errors, lint warnings, and more - straight from the same language servers your editor uses.

## Features

- **Real diagnostics** - Get actual compiler errors, type errors, and lint warnings from LSP servers
- **Multi-language** - Run multiple LSP servers simultaneously (TypeScript, Python, Rust, Lua, etc.)
- **Standard protocol** - Uses `vscode-languageserver-protocol` for LSP communication
- **Separate config** - Uses its own `lsp.json` config file (`~/.pi/lsp.json` for global, `.pi/lsp.json` for project-local)
- **Automatic routing** - Files are automatically routed to the correct LSP server by extension

## Installation

1. Copy this extension to `~/.pi/agent/extensions/lsp/`
2. Install dev dependencies (for type checking only):

   ```bash
   cd ~/.pi/agent/extensions/lsp
   npm install
   ```

3. Restart Pi or start a new session

## Configuration

The extension reads `lspServers` from a dedicated `lsp.json` config file.

### Configuration Locations

The extension reads `lspServers` from a dedicated `lsp.json` config file, loaded from both levels and merged:

| Location          | Level   | Purpose                                        |
| ----------------- | ------- | ---------------------------------------------- |
| `~/.pi/lsp.json`  | Global  | Configuration (applies to all projects)        |
| `.pi/lsp.json`    | Project | Project-local configuration (overrides global) |

Merge rules: configs are merged by server name. If a server with the same name exists in the project config, it fully replaces the global one (no deep merge of `args`, `env`, etc.).

### Configuration Schema

```jsonc
{
  "lspServers": {
    "<name>": {
      "command": "server-command",
      "args": ["--stdio"],
      "extensions": ["ts", "js"],
      "env": {},
      "initializationOptions": {},
      "forwardTsserverRequestsTo": "typescript",
      "disabled": false
    }
  }
}
```

Each server entry supports these fields:

| Field                       | Required | Description                                                              |
| --------------------------- | -------- | ------------------------------------------------------------------------ |
| `command`                   | Yes      | LSP server executable                                                     |
| `args`                      | No       | Arguments passed to the executable                                        |
| `extensions`                | Yes      | File extensions this server handles (non-empty array)                     |
| `env`                       | No       | Environment variables for the server process                              |
| `initializationOptions`     | No       | Passed to the LSP `initialize` request                                    |
| `forwardTsserverRequestsTo` | No       | Forward this server's tsserver requests to another server (see [Vue](#vue-hybrid-mode-servers-that-need-other-servers)) |
| `disabled`                  | No       | Set `true` to skip this server                                            |

### Example Configuration

Save this to `~/.pi/lsp.json`:

```jsonc
{
  "lspServers": {
    "typescript": {
      "command": "typescript-language-server",
      "args": ["--stdio"],
      "extensions": ["ts", "tsx", "js", "jsx", "mjs", "cjs"]
    },
    "python": {
      "command": "pyright-langserver",
      "args": ["--stdio"],
      "extensions": ["py", "pyi"]
    },
    "lua": {
      "command": "lua-language-server",
      "args": [],
      "extensions": ["lua"]
    },
    "rust": {
      "command": "rust-analyzer",
      "args": [],
      "extensions": ["rs"]
    },
    "php": {
      "command": "mise",
      "args": ["exec", "--", "intelephense", "--stdio"],
      "extensions": ["php"]
    }
  }
}
```

The `php` server runs through mise so the version pinned in `.mise.toml` is used — see [Servers Managed by mise](#servers-managed-by-mise) below.

### Servers Managed by mise

If you install language servers with [mise](https://mise.jdx.dev/) (e.g. `mise use npm:intelephense`), they may not be on your `PATH` when Pi spawns them. Run the server through `mise exec`:

```jsonc
{
  "lspServers": {
    "php": {
      "command": "mise",
      "args": ["exec", "--", "intelephense", "--stdio"],
      "extensions": ["php"]
    }
  }
}
```

This works for any mise-managed tool, e.g. `["exec", "--", "typescript-language-server", "--stdio"]`.

### Vue (Hybrid Mode: Servers That Need Other Servers)

Some language servers don't work alone — they depend on another server at runtime. `vue-language-server` is the classic example: in [hybrid mode](https://github.com/vuejs/language-tools/wiki/Neovim) it sends `tsserver/request` notifications and expects the **client** to forward them to a tsserver-backed TypeScript server, which must also have `@vue/typescript-plugin` loaded. Without that wiring, the Vue server falls back to a simple project model and diagnostics become unreliable.

This extension handles the forwarding itself when you set `forwardTsserverRequestsTo` on the dependent server. Configure **both** servers — each needs a reference to the other's setup. Save this to `~/.pi/lsp.json` (or `.pi/lsp.json` in the project):

```jsonc
{
  "lspServers": {
    "typescript": {
      "command": "typescript-language-server",
      "args": ["--stdio"],
      "extensions": ["ts", "tsx", "js", "jsx", "mjs", "cjs"],
      "initializationOptions": {
        "plugins": [
          {
            "name": "@vue/typescript-plugin",
            "location": "/absolute/path/to/@vue/language-server",
            "languages": ["vue"]
          }
        ]
      }
    },
    "vue": {
      "command": "vue-language-server",
      "args": ["--stdio"],
      "extensions": ["vue"],
      "forwardTsserverRequestsTo": "typescript"
    }
  }
}
```

What each part does:

- The typescript server's `initializationOptions.plugins` loads `@vue/typescript-plugin` into tsserver. The `location` points to the installed `@vue/language-server` package — tsserver resolves `@vue/typescript-plugin` from there, since it's a dependency of it.
- Do not add `"vue"` to the typescript server's `extensions`: `.vue` files are routed to the vue server, and this extension mirrors them into the typescript server automatically.
- The vue server's `forwardTsserverRequestsTo` names the typescript server above, so its `tsserver/request` notifications get forwarded there and the responses are sent back.

How to find the `location` path:

- Global install (`npm i -g @vue/language-server`): `$(npm root -g)/@vue/language-server`
- Project-local install: `<project>/node_modules/@vue/language-server`
- Via mise (`mise use npm:@vue/language-server`): `$(mise where npm:@vue/language-server)/lib/node_modules/@vue/language-server`
- Or use env expansion: set `VUE_LANGUAGE_SERVER_PATH` in your environment and use `"location": "${VUE_LANGUAGE_SERVER_PATH}"`

Notes:

- The forwarding target should be a tsserver-backed server: `typescript-language-server` or `vtsls` (both implement the `typescript.tsserverRequest` command). Run `vue-language-server --version` to check you have v3.x.
- For Vue 2 projects, use `@vue/language-server` `~3.0.x` with a `0` minor version (see the [language-tools wiki](https://github.com/vuejs/language-tools/wiki/Neovim#vue-2-support)).
- This setup also benefits TypeScript files: with the plugin loaded, `.ts` files importing `.vue` components get proper diagnostics instead of "cannot find module" errors.

### Environment Variable Expansion

Configuration values support `${VAR_NAME}` syntax:

```json
{
  "lspServers": {
    "custom": {
      "command": "${HOME}/.local/bin/my-lsp-server",
      "args": ["--stdio"],
      "extensions": ["custom"]
    }
  }
}
```

## The `lsp_diagnostics` Tool

The extension registers a single tool that the LLM can call:

### Usage

The LLM calls `lsp_diagnostics` with a file path:

```
lsp_diagnostics({ filePath: "src/app.ts" })
```

### Output Format

**With diagnostics:**

```
Diagnostics for app.ts (typescript):

  Error (12:5): Property 'foo' does not exist on type 'Bar'. [ts(2339)]
  Warning (45:1): 'unused' is declared but its value is never read. [ts(6133)]
  Hint (78:10): Did you mean 'toString'? [ts(2551)]

3 diagnostics: 1 error, 1 warning, 1 hint
```

**Without diagnostics:**

```
No diagnostics for app.ts (typescript)
```

### Typical Workflow

```
User: Fix the type errors in src/app.ts
LLM: [reads src/app.ts with read tool]
LLM: [edits the file with edit tool]
LLM: [calls lsp_diagnostics to check for remaining errors]  ← NEW
LLM: "Fixed 2 type errors. LSP shows no remaining diagnostics."
```

## Commands

| Command       | Description                                  |
| ------------- | -------------------------------------------- |
| `/lsp`        | List all LSP servers and their status        |
| `/lsp-reload` | Reload configuration and restart all servers |

## Supported Languages

The extension automatically maps file extensions to LSP language IDs. Common mappings include:

| Extension                 | Language ID                 |
| ------------------------- | --------------------------- |
| `ts`, `tsx`               | typescript, typescriptreact |
| `js`, `jsx`, `mjs`, `cjs` | javascript, javascriptreact |
| `py`, `pyi`               | python                      |
| `rs`                      | rust                        |
| `go`                      | go                          |
| `lua`                     | lua                         |
| `java`                    | java                        |
| `kt`, `kts`               | kotlin                      |
| `c`, `h`                  | c                           |
| `cpp`, `hpp`, `cc`        | cpp                         |
| `cs`                      | csharp                      |
| `rb`                      | ruby                        |
| `php`                     | php                         |
| `swift`                   | swift                       |
| `dart`                    | dart                        |
| `vue`                     | vue                         |
| `svelte`                  | svelte                      |
| `html`, `css`, `scss`     | html, css, scss             |

## Popular LSP Servers

| Language              | Server                       | Install                                      |
| --------------------- | ---------------------------- | -------------------------------------------- |
| TypeScript/JavaScript | `typescript-language-server` | `npm i -g typescript-language-server`        |
| Python                | `pyright-langserver`         | `npm i -g pyright`                           |
| Python                | `pylsp`                      | `pip install python-lsp-server`              |
| Rust                  | `rust-analyzer`              | Built into rustup                            |
| Go                    | `gopls`                      | `go install golang.org/x/tools/gopls@latest` |
| Lua                   | `lua-language-server`        | See [LuaLS](https://luals.github.io/)        |
| C/C++                 | `clangd`                     | `brew install clangd` or system package      |
| Ruby                  | `solargraph`                 | `gem install solargraph`                     |
| PHP                   | `intelephense`               | `npm i -g intelephense` or `mise use npm:intelephense` |
| Vue                   | `vue-language-server`        | `npm i -g @vue/language-server`              |
| Svelte                | `svelteserver`               | `npm i -g svelte-language-server`            |

Tools installed with mise aren't automatically on the `PATH` Pi uses when spawning servers — see [Servers Managed by mise](#servers-managed-by-mise) for how to configure those.

## How It Works

1. **Startup**: Reads `lspServers` from `~/.pi/lsp.json` plus project-local `.pi/lsp.json`, spawns each server as a child process
2. **Initialize**: Performs the LSP `initialize` handshake using `vscode-languageserver-protocol`
3. **On tool call**: When `lsp_diagnostics` is called:
   - Finds the right server by file extension
   - Reads the current file from disk
   - Opens or updates the document in the LSP server
   - Waits for `textDocument/publishDiagnostics` notification
   - Returns formatted diagnostics
4. **Server-to-server forwarding**: If a server has `forwardTsserverRequestsTo` set (e.g. vue-language-server), its `tsserver/request` notifications are forwarded to the target server via the `typescript.tsserverRequest` command, and documents are mirrored to the target so it sees current content
5. **Shutdown**: Gracefully shuts down all servers on session end

## Troubleshooting

### Server won't start

1. Check that the `command` is in your PATH or use an absolute path
2. Verify the server supports `--stdio` mode (most do)
3. Check the server's documentation for required setup

### No diagnostics returned

1. Run `/lsp` to check server status
2. Ensure the file extension is in the server's `extensions` list in your `lsp.json` (see [Configuration Locations](#configuration-locations))
3. Some servers need time to index the workspace - try again after a few seconds

### View server status

```
/lsp
```

This shows all servers and their status:

- ✓ Ready
- … Starting
- ✗ Error (with error message)
- ○ Shutdown

## Development

```bash
# Install dependencies
npm install

# Type check
npx tsc --noEmit
```

## License

MIT
