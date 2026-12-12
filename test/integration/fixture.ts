import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';

/**
 * Creates a real temporary Git repository. Tests intentionally exercise real
 * Git commands and real output instead of mocking them.
 */
export class GitFixture {
  readonly dir: string;

  constructor() {
    this.dir = mkdtempSync(path.join(tmpdir(), 'ideagit-fixture-'));
    this.git('init', '-b', 'main');
    this.git('config', 'user.name', 'Test User');
    this.git('config', 'user.email', 'test@example.com');
    this.git('config', 'core.autocrlf', 'false');
  }

  private env(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      HOME: this.dir,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
    };
  }

  git(...args: string[]): string {
    return execFileSync('git', args, { cwd: this.dir, encoding: 'utf8', env: this.env() }).trim();
  }

  gitRaw(...args: string[]): Buffer {
    return execFileSync('git', args, { cwd: this.dir, env: this.env() });
  }

  write(relativePath: string, content: string): void {
    const absolute = path.join(this.dir, relativePath);
    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content);
  }

  commit(message: string): string {
    this.git('add', '-A');
    this.git('commit', '-m', message);
    return this.git('rev-parse', 'HEAD');
  }

  cleanup(): void {
    rmSync(this.dir, { recursive: true, force: true });
  }
}
