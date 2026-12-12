import { spawn } from 'node:child_process';

export interface GitCommandSpec {
  /** Argument array. Never a shell string. */
  args: readonly string[];
  cwd: string;
  stdin?: string | Buffer;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Guard against a runaway command filling memory. Default 64 MiB. */
  maxBufferBytes?: number;
}

export interface GitCommandResult {
  args: readonly string[];
  cwd: string;
  exitCode: number;
  stdout: Buffer;
  stderr: Buffer;
  durationMs: number;
  cancelled: boolean;
  timedOut: boolean;
}

/** Bounded, in-memory record of executed commands (never stdin/env/content). */
export interface GitCommandRecord {
  at: number;
  args: readonly string[];
  cwd: string;
  exitCode: number;
  durationMs: number;
  cancelled: boolean;
  timedOut: boolean;
}

const HISTORY_LIMIT = 50;

const DEFAULT_MAX_BUFFER = 64 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;

/**
 * Single execution layer for every Git CLI call.
 *
 * - spawns with an argv array (no shell, no quoting, no injection);
 * - captures stdout/stderr as Buffers (binary-safe) plus exit code, duration,
 *   cancellation and timeout;
 * - serializes mutations per common Git directory so two commands never
 *   mutate the same index/refs concurrently.
 *
 * It never logs stdin, env or full stderr: callers decide what is safe to show.
 */
export class GitRunner {
  private readonly mutationQueues = new Map<string, Promise<void>>();
  private readonly history: GitCommandRecord[] = [];

  constructor(private readonly executable: string = 'git') {}

  get gitExecutable(): string {
    return this.executable;
  }

  /** Most recent commands, oldest first, capped at 50. */
  getHistory(): readonly GitCommandRecord[] {
    return this.history;
  }

  private record(record: GitCommandRecord): void {
    this.history.push(record);
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
  }

  run(spec: GitCommandSpec): Promise<GitCommandResult> {
    const started = Date.now();
    const maxBuffer = spec.maxBufferBytes ?? DEFAULT_MAX_BUFFER;
    const timeoutMs = spec.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    return new Promise((resolve, reject) => {
      let child;
      try {
        child = spawn(this.executable, [...spec.args], {
          cwd: spec.cwd,
          // Force a stable locale: Git diagnostics are localized, and machine
          // parsing/classification must not depend on the user's language.
          env: { ...process.env, LANG: 'C', LC_ALL: 'C', ...spec.env },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
      } catch (error) {
        reject(error);
        return;
      }

      const stdoutChunks: Buffer[] = [];
      const stderrChunks: Buffer[] = [];
      let stdoutSize = 0;
      let stderrSize = 0;
      let cancelled = false;
      let timedOut = false;
      let settled = false;

      const kill = (): void => {
        if (!child.killed) child.kill('SIGTERM');
      };

      const timer = setTimeout(() => {
        timedOut = true;
        kill();
      }, timeoutMs);

      const onAbort = (): void => {
        cancelled = true;
        kill();
      };
      spec.signal?.addEventListener('abort', onAbort, { once: true });
      if (spec.signal?.aborted) onAbort();

      const cleanup = (): void => {
        clearTimeout(timer);
        spec.signal?.removeEventListener('abort', onAbort);
      };

      child.stdout?.on('data', (chunk: Buffer) => {
        stdoutSize += chunk.length;
        if (stdoutSize > maxBuffer) {
          kill();
          return;
        }
        stdoutChunks.push(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        stderrSize += chunk.length;
        if (stderrSize > maxBuffer) {
          kill();
          return;
        }
        stderrChunks.push(chunk);
      });

      child.on('error', (error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
      });

      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        cleanup();
        const exitCode = code ?? -1;
        this.record({
          at: Date.now(),
          args: spec.args,
          cwd: spec.cwd,
          exitCode,
          durationMs: Date.now() - started,
          cancelled,
          timedOut,
        });
        resolve({
          args: spec.args,
          cwd: spec.cwd,
          exitCode,
          stdout: Buffer.concat(stdoutChunks),
          stderr: Buffer.concat(stderrChunks),
          durationMs: Date.now() - started,
          cancelled,
          timedOut,
        });
      });

      if (spec.stdin !== undefined) {
        child.stdin?.end(spec.stdin);
      } else {
        child.stdin?.end();
      }
    });
  }

  /**
   * Serializes a mutation for one common Git directory. Read-only commands do
   * not go through this queue.
   */
  async runMutation<T>(commonGitDir: string, task: () => Promise<T>): Promise<T> {
    const previous = this.mutationQueues.get(commonGitDir) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.mutationQueues.set(commonGitDir, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (this.mutationQueues.get(commonGitDir) === tail) {
        this.mutationQueues.delete(commonGitDir);
      }
    }
  }
}
