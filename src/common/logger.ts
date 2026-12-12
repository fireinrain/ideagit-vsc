import * as vscode from 'vscode';

export type LogLevel = 'error' | 'warn' | 'info' | 'debug';

/**
 * Diagnostics channel. Never log credentials, stdin, env, full file contents
 * or untruncated remote URLs; callers pass already-sanitized text.
 */
export class Logger implements vscode.Disposable {
  constructor(
    private readonly channel: vscode.OutputChannel,
    private level: LogLevel = 'info',
  ) {}

  private write(level: LogLevel, message: string): void {
    const order: Record<LogLevel, number> = { error: 0, warn: 1, info: 2, debug: 3 };
    if (order[level] > order[this.level]) return;
    this.channel.appendLine(`[${new Date().toISOString()}] [${level}] ${message}`);
  }

  error(message: string, error?: unknown): void {
    this.write('error', error === undefined ? message : `${message}: ${describeError(error)}`);
  }

  warn(message: string): void {
    this.write('warn', message);
  }

  info(message: string): void {
    this.write('info', message);
  }

  debug(message: string): void {
    this.write('debug', message);
  }

  dispose(): void {
    this.channel.dispose();
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}
