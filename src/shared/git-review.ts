export const GIT_CHANGE_SECTIONS = ['Staged', 'Conflicts', 'Unstaged', 'Untracked'] as const;
export const GIT_COMMIT_DETAIL = 'commit' as const;

export interface GitReviewFile {
  path: string;
  previousPath?: string;
  status: string;
}

export type GitChangeSection = typeof GIT_CHANGE_SECTIONS[number];

export interface GitReviewCommit {
  hash: string;
  shortHash: string;
  refs: string;
  subject: string;
}

export type GitReviewRequest =
  | { kind: 'changes' }
  | { kind: 'commits' }
  | { kind: typeof GIT_COMMIT_DETAIL; commit: string }
  | { kind: 'diff'; commit?: string; file: GitReviewFile; untracked?: boolean };

export type GitReviewResult =
  | { kind: 'changes'; sections: Record<GitChangeSection, GitReviewFile[]> }
  | { kind: 'commits'; commits: GitReviewCommit[] }
  | { kind: typeof GIT_COMMIT_DETAIL; message: string; files: GitReviewFile[] }
  | { kind: 'diff'; patch: string }
  | { kind: 'notice'; message: string };
