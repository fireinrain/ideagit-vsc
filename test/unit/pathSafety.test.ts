import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import { isPathInside, toRepoRelativePath } from '../../src/common/pathSafety';

const root = path.resolve('/workspace/repo');

describe('isPathInside', () => {
  it('accepts the root and descendants', () => {
    expect(isPathInside(root, root)).toBe(true);
    expect(isPathInside(root, path.join(root, 'src', 'a.ts'))).toBe(true);
  });

  it('rejects siblings that share a prefix', () => {
    expect(isPathInside(root, path.resolve('/workspace/repo-evil/a.ts'))).toBe(false);
  });

  it('rejects parent traversal', () => {
    expect(isPathInside(root, path.join(root, '..', 'secret.txt'))).toBe(false);
  });
});

describe('toRepoRelativePath', () => {
  it('produces POSIX-style relative paths', () => {
    expect(toRepoRelativePath(root, path.join(root, 'src', 'deep', 'file.ts'))).toBe('src/deep/file.ts');
  });
});
