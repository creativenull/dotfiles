import type { Diagnostic } from 'vscode-languageserver-protocol';

export interface LspServerConfig {
  command: string
  args?: string[]
  extensions: string[]
  env?: Record<string, string>
  initializationOptions?: Record<string, unknown>
  disabled?: boolean
  /**
   * Max time in ms to wait for the `initialize` handshake before giving up
   * and killing the server process. Defaults to 10000.
   */
  initializeTimeoutMs?: number
  /**
   * Name of another configured server that should answer this server's
   * `tsserver/request` notifications. Used for servers that depend on a
   * tsserver-backed server (e.g. `vue-language-server` hybrid mode).
   */
  forwardTsserverRequestsTo?: string
}

export interface LspConfig {
  lspServers?: Record<string, LspServerConfig>
}

export interface DiagnosticsResult {
  server: string
  filePath: string
  diagnostics: Diagnostic[]
}

export interface DiagnosticsError {
  error: string
}

export interface LspSessionState {
  servers: string[]
  timestamp: number
}
