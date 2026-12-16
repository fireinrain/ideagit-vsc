import * as vscode from 'vscode';
import { linkifyIssues, type MessagePart } from '../domain/hosting/issueLinks';

/** Reads the issue-link settings and splits a commit message into parts. */
export function issueMessageParts(message: string): MessagePart[] {
  const config = vscode.workspace.getConfiguration('ideagit');
  const pattern = config.get<string>('issue.pattern', '');
  const urlTemplate = config.get<string>('issue.urlTemplate', '');
  return linkifyIssues(message, pattern, urlTemplate);
}
