import type { RepositoryId } from '../domain/repository/repositoryId';
import type { GitRepositoryKind, ResolvedIdentity } from './identity';

export interface RepositoryIdentity extends ResolvedIdentity {
  repoId: RepositoryId;
  kind: GitRepositoryKind;
}
