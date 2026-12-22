import type { ChildProcess } from 'node:child_process';
import type {
  Diagnostic,
  ProtocolConnection,
} from 'vscode-languageserver-protocol/node';
import type { LspServerConfig } from './types.js';
import { spawn } from 'node:child_process';
import { basename } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import {
  createProtocolConnection,
  DidChangeTextDocumentNotification,
  DidCloseTextDocumentNotification,
  DidOpenTextDocumentNotification,
  ExecuteCommandRequest,
  ExitNotification,
  InitializedNotification,
  InitializeRequest,
  PublishDiagnosticsNotification,
  ShutdownRequest,
} from 'vscode-languageserver-protocol/node';

export class LspClient {
  readonly name: string;
  readonly config: LspServerConfig;
  status: 'starting' | 'ready' | 'error' | 'shutdown' = 'starting';
  error?: string;

  private proc!: ChildProcess;
  private connection!: ProtocolConnection;
  private diagnostics = new Map<string, Diagnostic[]>();
  private openFiles = new Set<string>();
  private fileVersions = new Map<string, number>();
  private fileContents = new Map<string, string>();
  private diagnosticWaiters = new Map<
    string,
    Array<(diags: Diagnostic[]) => void>
  >();
  /** Last stderr lines, kept so a crash can report why the server died. */
  private stderrTail: string[] = [];

  /**
   * Set by the manager when this server's `tsserver/request` notifications
   * should be forwarded to another server (e.g. Vue hybrid mode).
   */
  onTsserverRequest?: (id: number, command: string, args: unknown) => void;

  constructor(name: string, config: LspServerConfig) {
    this.name = name;
    this.config = config;
  }

  async initialize(rootPath: string): Promise<void> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined)
        env[key] = value;
    }
    if (this.config.env) {
      Object.assign(env, this.config.env);
    }

    this.proc = spawn(this.config.command, this.config.args ?? [], {
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    this.proc.on('error', (err) => {
      if (this.status !== 'shutdown') {
        this.status = 'error';
        this.error = `Failed to start: ${err.message}`;
      }
    });

    // Stream errors (e.g. EPIPE) must not surface as uncaught exceptions.
    for (const stream of [this.proc.stdin, this.proc.stdout, this.proc.stderr]) {
      stream?.on('error', () => {});
    }

    // Drain stderr so a chatty server can't fill the OS pipe buffer and
    // deadlock; keep a tail for the crash message.
    this.proc.stderr!.setEncoding('utf8');
    this.proc.stderr!.on('data', (chunk: string) => {
      this.stderrTail.push(chunk);
      if (this.stderrTail.length > 20)
        this.stderrTail.shift();
    });

    this.connection = createProtocolConnection(
      this.proc.stdout!,
      this.proc.stdin!,
    );

    this.connection.onNotification(
      PublishDiagnosticsNotification.type,
      (params) => {
        this.handleDiagnostics(params.uri, params.diagnostics);
      },
    );

    this.connection.onRequest(
      'workspace/configuration',
      (params: { items: unknown[] }) => {
        return params.items.map(() => null);
      },
    );

    this.connection.onRequest('window/workDoneProgress/create', () => null);
    this.connection.onRequest('client/registerCapability', () => null);
    this.connection.onRequest('client/unregisterCapability', () => null);
    this.connection.onRequest('window/showMessageRequest', () => null);

    this.connection.onNotification('tsserver/request', (params: unknown) => {
      if (!Array.isArray(params) || params.length !== 3)
        return;
      const [id, command, args] = params as [number, string, unknown];
      this.onTsserverRequest?.(id, command, args);
    });

    this.proc.on('exit', (code) => {
      if (this.status !== 'shutdown') {
        this.status = 'error';
        const tail = this.stderrTail.join('').trimEnd();
        this.error
          = `Process exited with code ${code}${tail ? ` — last stderr: ${tail.slice(-500)}` : ''}`;
      }
    });

    this.connection.listen();

    const rootUri = pathToFileURL(rootPath).href;
    const initParams: any = {
      processId: process.pid,
      rootUri,
      capabilities: {
        textDocument: {
          publishDiagnostics: { relatedInformation: false },
        },
      },
      workspaceFolders: [{ uri: rootUri, name: basename(rootPath) }],
    };

    if (this.config.initializationOptions) {
      initParams.initializationOptions = this.config.initializationOptions;
    }

    const timeoutMs = this.config.initializeTimeoutMs ?? 10_000;
    try {
      await this.withTimeout(
        this.connection.sendRequest(InitializeRequest.type, initParams),
        timeoutMs,
        `LSP server '${this.name}' initialize`,
      );
    }
    catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.status = 'error';
      this.error = message;
      // Let any queued write settle before the streams are destroyed.
      await new Promise((resolve) => setImmediate(resolve));
      this.connection.dispose();
      if (!this.proc.killed)
        this.proc.kill();
      throw err;
    }
    this.connection.sendNotification(InitializedNotification.type, {});
    this.status = 'ready';
  }

  private withTimeout<T>(
    promise: Promise<T>,
    timeoutMs: number,
    label: string,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`${label} timed out after ${timeoutMs}ms`)),
        timeoutMs,
      );
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });
  }

  async openDocument(
    uri: string,
    languageId: string,
    text: string,
  ): Promise<void> {
    if (!this.canWrite())
      return;
    const version = 1;
    this.fileVersions.set(uri, version);
    this.fileContents.set(uri, text);
    this.openFiles.add(uri);

    this.connection.sendNotification(DidOpenTextDocumentNotification.type, {
      textDocument: { uri, languageId, version, text },
    });
  }

  async changeDocument(uri: string, text: string): Promise<void> {
    if (!this.canWrite())
      return;
    const version = (this.fileVersions.get(uri) ?? 0) + 1;
    this.fileVersions.set(uri, version);
    this.fileContents.set(uri, text);

    this.connection.sendNotification(DidChangeTextDocumentNotification.type, {
      textDocument: { uri, version },
      contentChanges: [{ text }],
    });
  }

  async closeDocument(uri: string): Promise<void> {
    this.openFiles.delete(uri);
    this.fileVersions.delete(uri);
    this.fileContents.delete(uri);

    if (this.canWrite()) {
      this.connection.sendNotification(DidCloseTextDocumentNotification.type, {
        textDocument: { uri },
      });
    }
  }

  getDiagnostics(uri: string): Diagnostic[] {
    return this.diagnostics.get(uri) ?? [];
  }

  async waitForDiagnostics(
    uri: string,
    timeoutMs = 3000,
    signal?: AbortSignal,
  ): Promise<Diagnostic[]> {
    return new Promise<Diagnostic[]>((resolve, reject) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout>;
      let callback: (diags: Diagnostic[]) => void;

      const cleanupWaiter = (): void => {
        const waiters = this.diagnosticWaiters.get(uri);
        if (waiters) {
          const idx = waiters.indexOf(callback);
          if (idx >= 0)
            waiters.splice(idx, 1);
          if (waiters.length === 0)
            this.diagnosticWaiters.delete(uri);
        }
      };

      const settle = (diags: Diagnostic[]): void => {
        if (settled)
          return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        cleanupWaiter();
        resolve(diags);
      };

      const onAbort = (): void => {
        if (settled)
          return;
        settled = true;
        clearTimeout(timer);
        cleanupWaiter();
        const err = new Error('Aborted while waiting for diagnostics');
        err.name = 'AbortError';
        reject(err);
      };

      callback = (diags: Diagnostic[]): void => settle(diags);
      timer = setTimeout(() => settle(this.getDiagnostics(uri)), timeoutMs);

      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      if (!this.diagnosticWaiters.has(uri)) {
        this.diagnosticWaiters.set(uri, []);
      }
      this.diagnosticWaiters.get(uri)!.push(callback);
    });
  }

  isFileOpen(uri: string): boolean {
    return this.openFiles.has(uri);
  }

  async executeCommand(command: string, args?: unknown[]): Promise<unknown> {
    if (!this.canWrite())
      return undefined;
    return await this.connection.sendRequest(ExecuteCommandRequest.type, {
      command,
      arguments: args,
    });
  }

  sendTsserverResponse(id: number, response: unknown): void {
    if (!this.canWrite())
      return;
    this.connection.sendNotification('tsserver/response', [id, response]);
  }

  /** True when the connection can still send messages to the server. */
  private canWrite(): boolean {
    return (
      this.status !== 'shutdown'
      && this.proc.stdin !== null
      && !this.proc.stdin.destroyed
      && this.proc.stdin.writable
    );
  }

  getLastContent(uri: string): string | undefined {
    return this.fileContents.get(uri);
  }

  async shutdown(): Promise<void> {
    if (this.status === 'shutdown')
      return;

    // Mark first so the process exit handler doesn't record a spurious error
    // once we kill the process below.
    this.status = 'shutdown';

    const processAlive
      = this.proc.exitCode === null && this.proc.signalCode === null;
    if (processAlive) {
      try {
        await this.connection.sendRequest(ShutdownRequest.type);
      }
      catch {
        // Server may have died mid-handshake; fall through to cleanup.
      }

      if (this.canWrite()) {
        try {
          this.connection.sendNotification(ExitNotification.type);
          // The notification write is queued, not synchronous. Let it reach
          // the wire before tearing the streams down, otherwise the queued
          // write hits a destroyed stream (ERR_STREAM_DESTROYED) on the
          // next tick.
          await new Promise((resolve) => setImmediate(resolve));
        }
        catch {
          // ignore
        }
      }
    }

    try {
      this.connection.dispose();
    }
    catch {
      // ignore
    }
    if (processAlive && !this.proc.killed)
      this.proc.kill();
  }

  private handleDiagnostics(uri: string, diagnostics: Diagnostic[]): void {
    this.diagnostics.set(uri, diagnostics);

    const waiters = this.diagnosticWaiters.get(uri);
    if (waiters && waiters.length > 0) {
      this.diagnosticWaiters.delete(uri);
      for (const resolve of waiters) {
        resolve(diagnostics);
      }
    }
  }
}
