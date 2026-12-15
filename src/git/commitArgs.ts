export interface CommitArgOptions {
  amend?: boolean;
  signoff?: boolean;
  /** GPG/SSH sign using the user's Git configuration (git commit -S). */
  sign?: boolean;
  /** "Name <email>" override (git commit --author=...). */
  author?: string;
}

/** Builds `git commit` arguments without any shell involvement. */
export function buildCommitArgs(message: string, options: CommitArgOptions = {}): string[] {
  const args = ['commit', '-m', message];
  if (options.amend) args.push('--amend');
  if (options.signoff) args.push('--signoff');
  if (options.sign) args.push('-S');
  if (options.author) args.push(`--author=${options.author}`);
  return args;
}
