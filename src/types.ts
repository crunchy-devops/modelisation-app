export type WorkspaceFileKind = 'html' | 'css' | 'image' | 'swf' | 'js' | 'pdf' | 'docx' | 'xlsx' | 'xls';
export type UserRole = 'admin' | 'member';

export interface WorkspaceFileSummary {
  name: string;
  folder?: string;
  extension: string;
  kind: WorkspaceFileKind;
  isBinary: boolean;
  sizeBytes: number;
  updatedAt: string;
  isIndex: boolean;
  title?: string;
}

export interface WorkspaceFileDetail extends WorkspaceFileSummary {
  content: string;
}

export interface ArchiveManifest {
  id: string;
  shortHash?: string;
  versionNumber: number;
  label: string;
  author: string;
  createdAt: string;
  fileCount: number;
  totalBytes: number;
  changedFiles?: string[];
  parentPath: string;
  files: Array<{
    name: string;
    extension: string;
    kind?: WorkspaceFileKind;
    isBinary?: boolean;
    sizeBytes: number;
  }>;
}

export interface GitDiffResult {
  command: string;
  fromRef: string;
  toRef: string;
  filePath?: string;
  diffText: string;
  statSummary: string;
}

export type AccountStatus = 'active' | 'pending_enrollment';

export interface WhitelistEntry {
  email: string;
  role: UserRole;
  accountStatus: AccountStatus;
  totpEnabled: boolean;
  totpEnrolledAt: string | null;
  inviteExpiresAt: string | null;
  inviteExpired: boolean;
  recoveryCodesRemaining: number;
  lastLoginAt: string | null;
  loginCount: number;
  passwordIssuedAt: string;
  passwordExpiresAt: string | null;
  passwordExpired: boolean;
  passwordRotationDays: number;
  daysUntilPasswordRotation: number | null;
  isExpired: boolean;
  createdAt: string;
}

export interface SessionInfo {
  sessionId: string;
  email: string;
  role: UserRole;
  issuedAt: string;
  expiresAt: string;
  passwordExpiresAt: string | null;
  passwordRotationDays: number;
  daysUntilPasswordRotation: number | null;
  passwordRotationDueSoon: boolean;
  passwordVersion: number;
  twoFactorEnabled: boolean;
  twoFactorEnrolledAt: string | null;
  storageMode: 'http_only_cookie_hmac_sha256' | 'memory_bearer_hmac_sha256';
  persistedInSqlite: boolean;
  firstLoginAt: string | null;
  lastLoginAt: string | null;
  loginCount: number;
  isFirstLogin: boolean;
}

export interface AuthStatus {
  configured: boolean;
  authenticated: boolean;
  email?: string;
  role?: UserRole;
  passwordExpiresAt?: string | null;
  whitelistCount: number;
  session?: SessionInfo | null;
}

export interface StackFile {
  path: string;
  category: string;
  language: string;
  content: string;
}

export type CommentStatus = 'active' | 'resolved' | 'deleted';
export type CommentHistoryAction = 'created' | 'updated' | 'resolved' | 'reopened' | 'deleted';
export type AuthorAccessStatus = 'admin' | 'active' | 'expired' | 'revoked';

export interface CommentRecord {
  id: number;
  pagePath: string;
  selectedText: string;
  contextPrefix: string;
  contextSuffix: string;
  occurrenceIndex: number;
  body: string;
  authorLabel: string;
  authorKey: string;
  authorRole: UserRole;
  authorAccessStatus: AuthorAccessStatus;
  passwordExpiresAt: string | null;
  currentPasswordExpiresAt: string | null;
  status: CommentStatus;
  isOwner: boolean;
  canEdit: boolean;
  historyCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CommentHistoryRecord {
  id: number;
  commentId: number;
  action: CommentHistoryAction;
  previousBody: string | null;
  newBody: string | null;
  actorLabel: string;
  actorRole: UserRole;
  passwordExpiresAt: string | null;
  createdAt: string;
}

export interface CommentUserSummary {
  authorKey: string;
  authorLabel: string;
  authorRole: UserRole;
  authorAccessStatus: AuthorAccessStatus;
  currentPasswordExpiresAt: string | null;
  totalComments: number;
  activeComments: number;
  resolvedComments: number;
  deletedComments: number;
  lastCommentAt: string;
}

export interface BackupRecord {
  id: number;
  filename: string;
  backupDate: string;
  sizeBytes: number;
  commentCount: number;
  historyCount: number;
  triggerType: 'daily_auto' | 'manual';
  createdAt: string;
  existsOnDisk: boolean;
}

export interface CommentsDatabaseSummary {
  databaseFile: string;
  databaseSizeBytes: number;
  totalComments: number;
  activeComments: number;
  resolvedComments: number;
  deletedComments: number;
  totalHistoryEvents: number;
  uniqueUsers: number;
  retentionDays: number;
  backups: BackupRecord[];
}

