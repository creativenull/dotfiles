import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import type { Diagnostic } from 'vscode-languageserver-protocol';
import type { LspManager } from './lsp-manager.js';
import type { DiagnosticsResult } from './types.js';
import type { JsonValue } from '@earendil-works/pi-ai';
import { basename, resolve } from 'node:path';
import { Type } from 'typebox';
import { DiagnosticSeverity } from 'vscode-languageserver-protocol';

function formatDiagnostics(result: DiagnosticsResult): string {
  const { server, filePath, diagnostics } = result;
  const fileName = basename(filePath);

  if (diagnostics.length === 0) {
    return `No diagnostics for ${fileName} (${server})`;
  }

  const lines: string[] = [];
  lines.push(`Diagnostics for ${fileName} (${server}):`);
  lines.push('');

  const sorted = [...diagnostics].sort((a, b) => {
    const sevA = a.severity ?? 4;
    const sevB = b.severity ?? 4;
    if (sevA !== sevB)
      return sevA - sevB;
    return a.range.start.line - b.range.start.line;
  });

  for (const diag of sorted) {
    const label = severityLabel(diag.severity);
    const line = diag.range.start.line + 1;
    const col = diag.range.start.character + 1;
    const code = formatCode(diag);
    lines.push(`  ${label} (${line}:${col}): ${diag.message}${code}`);
  }

  lines.push('');

  const errors = diagnostics.filter(
    d => d.severity === DiagnosticSeverity.Error,
  ).length;
  const warnings = diagnostics.filter(
    d => d.severity === DiagnosticSeverity.Warning,
  ).length;
  const infos = diagnostics.filter(
    d => d.severity === DiagnosticSeverity.Information,
  ).length;
  const hints = diagnostics.filter(
    d => d.severity === DiagnosticSeverity.Hint || !d.severity,
  ).length;

  const parts: string[] = [];
  if (errors > 0)
    parts.push(`${errors} error${errors !== 1 ? 's' : ''}`);
  if (warnings > 0)
    parts.push(`${warnings} warning${warnings !== 1 ? 's' : ''}`);
  if (infos > 0)
    parts.push(`${infos} info`);
  if (hints > 0)
    parts.push(`${hints} hint${hints !== 1 ? 's' : ''}`);

  lines.push(
    `${diagnostics.length} diagnostic${diagnostics.length !== 1 ? 's' : ''}: ${parts.join(', ')}`,
  );

  return lines.join('\n');
}

function severityLabel(severity?: DiagnosticSeverity): string {
  switch (severity) {
    case DiagnosticSeverity.Error:
      return 'Error';
    case DiagnosticSeverity.Warning:
      return 'Warning';
    case DiagnosticSeverity.Information:
      return 'Info';
    default:
      return 'Hint';
  }
}

function formatCode(diag: Diagnostic): string {
  if (diag.code === undefined || diag.code === null)
    return '';
  if (diag.source)
    return ` [${diag.source}(${diag.code})]`;
  return ` [${diag.code}]`;
}

const rangeSchema = Type.Object({
  start: Type.Object({ line: Type.Number(), character: Type.Number() }),
  end: Type.Object({ line: Type.Number(), character: Type.Number() }),
});

const diagnosticSchema = Type.Object({
  severity: Type.Optional(Type.Number()),
  message: Type.String(),
  range: rangeSchema,
  code: Type.Optional(Type.Union([Type.Number(), Type.String()])),
  source: Type.Optional(Type.String()),
});

const lspDiagnosticsOutputSchema = Type.Union([
  Type.Object({
    server: Type.String(),
    filePath: Type.String(),
    diagnostics: Type.Array(diagnosticSchema),
  }),
  Type.Object({ error: Type.String() }),
]);

function toStructuredDiagnostics(result: DiagnosticsResult): JsonValue {
  return {
    server: result.server,
    filePath: result.filePath,
    diagnostics: result.diagnostics.map((diag): JsonValue => {
      const entry: Record<string, JsonValue> = {
        message: diag.message,
        range: {
          start: {
            line: diag.range.start.line,
            character: diag.range.start.character,
          },
          end: {
            line: diag.range.end.line,
            character: diag.range.end.character,
          },
        },
      };
      if (diag.severity !== undefined)
        entry.severity = diag.severity;
      if (diag.code !== undefined && diag.code !== null)
        entry.code = diag.code;
      if (diag.source !== undefined)
        entry.source = diag.source;
      return entry;
    }),
  };
}

export function registerLspTools(pi: ExtensionAPI, manager: LspManager): void {
  pi.registerTool({
    name: 'lsp_diagnostics',
    label: 'LSP Diagnostics',
    description:
      'Get compiler/linter diagnostics (errors, warnings, hints) for a file from configured LSP servers. ' +
      'Use after editing files to verify changes did not introduce problems.',
    promptSnippet: 'Get LSP diagnostics (errors, warnings) for a file',
    promptGuidelines: [
      'Use lsp_diagnostics after editing or writing a file to check for ' +
      'compiler errors, type errors, or lint warnings.',
      'Run lsp_diagnostics to verify that code changes did not introduce ' +
      'new problems before declaring a task complete.',
    ],
    parameters: Type.Object({
      filePath: Type.String({
        description:
          'Path to the file to check (absolute or relative to working directory)',
      }),
    }),
    outputSchema: lspDiagnosticsOutputSchema,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const absolutePath = resolve(ctx.cwd, params.filePath);
      const result = await manager.getDiagnosticsForFile(
        absolutePath,
        signal,
      );

      if ('error' in result) {
        return {
          content: [{ type: 'text', text: result.error }],
          structuredContent: { error: result.error },
          details: {},
          isError: true,
        };
      }

      const diagResult = result;
      const text = formatDiagnostics(diagResult);

      return {
        content: [{ type: 'text', text }],
        structuredContent: toStructuredDiagnostics(diagResult),
        details: {
          server: diagResult.server,
          filePath: diagResult.filePath,
          diagnosticCount: diagResult.diagnostics.length,
        },
      };
    },
  });
}
