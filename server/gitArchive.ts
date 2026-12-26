import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { getConfiguredAdminEmail } from './auth.ts';
import {
  classifyFile,
  CURRENT_DIR,
  isValidFilename,
  normalizeRelativePath,
  PARENT_DIR,
  WorkspaceFileKind,
} from './storage.ts';

const COMMIT_HASH_RE = /^[a-f0-9]{7,40}$/;

export interface GitCommitFileEntry {
  name: string;
  extension: string;
  kind: WorkspaceFileKind;
  isBinary: boolean;
  sizeBytes: number;
}

export interface GitCommitSummary {
  id: string; // Full commit SHA
  shortHash: string;
  versionNumber: number;
  label: string; // Commit subject
  author: string;
  createdAt: string;
  fileCount: number;
  totalBytes: number;
  parentPath: string;
  files: GitCommitFileEntry[];
}

export interface GitDiffResult {
  command: string;
  fromRef: string;
  toRef: string;
  filePath?: string;
  diffText: string;
  statSummary: string;
}

function runGit(
  args: string[],
  options?: {
    cwd?: string;
    allowFailure?: boolean;
  }
): { stdout: string; stderr: string; ok: boolean } {
  const cwd = options?.cwd || CURRENT_DIR;
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    LC_ALL: 'C',
  };

  try {
    const stdout = execFileSync('git', args, {
      cwd,
      env,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { stdout, stderr: '', ok: true };
  } catch (err: unknown) {
    const e = err as { stdout?: string | Buffer; stderr?: string | Buffer; message?: string };
    const stdout = String(e.stdout || '');
    const stderr = String(e.stderr || e.message || 'Erreur Git').trim();
    if (options?.allowFailure) {
      return { stdout, stderr, ok: false };
    }
    throw new Error(stderr || 'Échec de la commande Git.');
  }
}

export function ensureGitRepository(): void {
  fs.mkdirSync(PARENT_DIR, { recursive: true });
  fs.mkdirSync(CURRENT_DIR, { recursive: true });

  // Clean up any legacy git-askpass or remote auth artifacts if present
  const legacyAskpass = path.resolve(process.cwd(), 'workspace', '.auth', 'git-askpass.sh');
  const legacyRemoteMeta = path.resolve(process.cwd(), 'workspace', '.auth', 'git-remote.json');
  try {
    if (fs.existsSync(legacyAskpass)) fs.unlinkSync(legacyAskpass);
    if (fs.existsSync(legacyRemoteMeta)) fs.unlinkSync(legacyRemoteMeta);
  } catch {
    // Ignore cleanup errors
  }

  if (!fs.existsSync(path.join(CURRENT_DIR, '.git'))) {
    runGit(['init']);
    runGit(['checkout', '-B', 'main']);
    runGit(['config', 'user.name', 'modelisation-app']);
    runGit(['config', 'user.email', 'system@modelisation-app.local']);
    runGit(['config', 'core.quotepath', 'false']);
  }
}

function getCommitFiles(commitHash: string): { files: GitCommitFileEntry[]; totalBytes: number } {
  const res = runGit(['ls-tree', '-r', '-l', commitHash], { allowFailure: true });
  if (!res.ok || !res.stdout) return { files: [], totalBytes: 0 };

  const files: GitCommitFileEntry[] = [];
  let totalBytes = 0;

  for (const line of res.stdout.split('\n')) {
    if (!line.trim()) continue;
    const tabIdx = line.indexOf('\t');
    if (tabIdx === -1) continue;
    const meta = line.slice(0, tabIdx).trim().split(/\s+/);
    const relPath = line.slice(tabIdx + 1).trim();
    if (!isValidFilename(relPath)) continue;

    const sizeBytes = Number(meta[3]) || 0;
    const info = classifyFile(relPath);
    totalBytes += sizeBytes;
    files.push({
      name: relPath,
      extension: info.extension,
      kind: info.kind,
      isBinary: info.isBinary,
      sizeBytes,
    });
  }

  files.sort((a, b) => {
    if (a.name === 'index.html') return -1;
    if (b.name === 'index.html') return 1;
    return a.name.localeCompare(b.name);
  });

  return { files, totalBytes };
}

export function listGitCommits(limit = 50): GitCommitSummary[] {
  ensureGitRepository();
  const hasCommits = runGit(['rev-parse', '--verify', 'HEAD'], { allowFailure: true });
  if (!hasCommits.ok) return [];

  const totalCountRes = runGit(['rev-list', '--count', 'HEAD'], { allowFailure: true });
  const totalCount = Number(totalCountRes.stdout.trim()) || 0;

  const logRes = runGit(
    ['log', '-n', String(limit), '--format=%H%x1f%h%x1f%s%x1f%an%x1f%ae%x1f%aI'],
    { allowFailure: true }
  );
  if (!logRes.ok || !logRes.stdout) return [];

  const lines = logRes.stdout.split('\n').filter(Boolean);
  const commits: GitCommitSummary[] = [];

  const adminEmail = getConfiguredAdminEmail();

  lines.forEach((line, idx) => {
    const [hash, shortHash, subject, authorName, authorEmail, isoDate] = line.split('\x1f');
    if (!hash || !COMMIT_HASH_RE.test(hash)) return;
    const { files, totalBytes } = getCommitFiles(hash);
    const versionNumber = Math.max(1, totalCount - idx);
    const cleanEmail = (authorEmail || '').trim().toLowerCase();
    let displayAuthor = authorName || 'système';
    if (cleanEmail === adminEmail || cleanEmail === 'admin@modelisation-app.local') {
      displayAuthor = 'Administrateur';
    } else if (cleanEmail && cleanEmail !== 'system@modelisation-app.local') {
      displayAuthor = authorEmail;
    }
    commits.push({
      id: hash,
      shortHash: shortHash || hash.slice(0, 7),
      versionNumber,
      label: subject || `Commit ${shortHash}`,
      author: displayAuthor,
      createdAt: isoDate || new Date().toISOString(),
      fileCount: files.length,
      totalBytes,
      parentPath: `git · local main (${shortHash})`,
      files,
    });
  });

  return commits;
}

export function commitLocal(params: {
  message: string;
  authorEmail: string;
  allowEmpty?: boolean;
}): GitCommitSummary | null {
  ensureGitRepository();
  const cleanMessage = (params.message || 'Mise à jour des fichiers').replace(/[\r\n]+/g, ' ').trim();
  const cleanEmail = params.authorEmail.includes('@')
    ? params.authorEmail.trim()
    : 'system@modelisation-app.local';
  const authorName = cleanEmail.split('@')[0] || 'utilisateur';

  runGit(['add', '-A']);
  const status = runGit(['status', '--porcelain']);
  const hasChanges = Boolean(status.stdout.trim());

  if (hasChanges || params.allowEmpty) {
    const commitArgs = [
      'commit',
      '-m',
      cleanMessage,
      '--author',
      `${authorName} <${cleanEmail}>`,
    ];
    if (params.allowEmpty && !hasChanges) {
      commitArgs.push('--allow-empty');
    }
    runGit(commitArgs);
  }

  return listGitCommits(1)[0] || null;
}

export function getGitDiff(params: {
  fromHash: string;
  toHash?: string;
  mode?: 'compare' | 'commit';
  filePath?: string;
}): GitDiffResult {
  ensureGitRepository();
  const from = params.fromHash.trim();
  if (from !== 'HEAD' && !COMMIT_HASH_RE.test(from)) {
    throw new Error('Hash de commit source invalide.');
  }

  const to = (params.toHash || 'HEAD').trim();
  if (to !== 'HEAD' && !COMMIT_HASH_RE.test(to)) {
    throw new Error('Hash de commit cible invalide.');
  }

  let cleanFile: string | undefined;
  if (params.filePath && params.filePath.trim()) {
    const normalized = normalizeRelativePath(params.filePath.trim());
    if (!isValidFilename(normalized)) {
      throw new Error('Chemin de fichier invalide pour git diff.');
    }
    cleanFile = normalized;
  }

  if (params.mode === 'commit') {
    const args = ['show', '--no-color', '--format=', '--patch', from];
    const statArgs = ['show', '--no-color', '--format=', '--stat', from];
    if (cleanFile) {
      args.push('--', cleanFile);
      statArgs.push('--', cleanFile);
    }
    const diffRes = runGit(args);
    const statRes = runGit(statArgs, { allowFailure: true });
    return {
      command: `git diff ${from.slice(0, 7)}~1 ${from.slice(0, 7)}${cleanFile ? ` -- ${cleanFile}` : ''}`,
      fromRef: `${from.slice(0, 7)}~1`,
      toRef: from.slice(0, 7),
      filePath: cleanFile,
      diffText: diffRes.stdout,
      statSummary: statRes.stdout,
    };
  }

  const args = ['diff', '--no-color', from, to];
  const statArgs = ['diff', '--no-color', '--stat', from, to];
  if (cleanFile) {
    args.push('--', cleanFile);
    statArgs.push('--', cleanFile);
  }

  const diffRes = runGit(args);
  const statRes = runGit(statArgs, { allowFailure: true });

  return {
    command: `git diff ${from === 'HEAD' ? 'HEAD' : from.slice(0, 7)} ${to === 'HEAD' ? 'HEAD' : to.slice(0, 7)}${cleanFile ? ` -- ${cleanFile}` : ''}`,
    fromRef: from,
    toRef: to,
    filePath: cleanFile,
    diffText: diffRes.stdout,
    statSummary: statRes.stdout,
  };
}

export function readFileAtCommit(commitHash: string, relPath: string): {
  name: string;
  isBinary: boolean;
  extension: string;
  sizeBytes: number;
  content: string;
} {
  ensureGitRepository();
  if (!COMMIT_HASH_RE.test(commitHash)) {
    throw new Error('Hash de commit invalide.');
  }
  const normalized = normalizeRelativePath(relPath);
  if (!isValidFilename(normalized)) {
    throw new Error('Chemin de fichier invalide.');
  }

  const info = classifyFile(normalized);
  if (info.isBinary) {
    const sizeRes = runGit(['cat-file', '-s', `${commitHash}:${normalized}`], { allowFailure: true });
    const sizeBytes = Number(sizeRes.stdout.trim()) || 0;
    return {
      name: normalized,
      isBinary: true,
      extension: info.extension,
      sizeBytes,
      content: `[Fichier binaire .${info.extension.toUpperCase()} archivé dans le commit ${commitHash.slice(0, 7)} — ${(sizeBytes / 1024).toFixed(1)} Ko]`,
    };
  }

  const contentRes = runGit(['show', `${commitHash}:${normalized}`]);
  return {
    name: normalized,
    isBinary: false,
    extension: info.extension,
    sizeBytes: Buffer.byteLength(contentRes.stdout, 'utf8'),
    content: contentRes.stdout,
  };
}

export function restoreGitCommit(params: {
  commitHash: string;
  authorEmail: string;
}): {
  restoredFrom: GitCommitSummary;
  commit: GitCommitSummary | null;
} {
  ensureGitRepository();
  const hash = params.commitHash.trim();
  if (!COMMIT_HASH_RE.test(hash)) {
    throw new Error('Hash de commit invalide.');
  }

  const allCommits = listGitCommits(100);
  const targetCommit = allCommits.find((c) => c.id === hash || c.shortHash === hash);
  if (!targetCommit) {
    throw new Error(`Commit introuvable : ${hash}`);
  }

  runGit(['read-tree', '--reset', '-u', targetCommit.id]);
  runGit(['clean', '-fd']);

  const commit = commitLocal({
    message: `Restauration de la version v${String(targetCommit.versionNumber).padStart(3, '0')} (${targetCommit.shortHash})`,
    authorEmail: params.authorEmail,
    allowEmpty: true,
  });

  return {
    restoredFrom: targetCommit,
    commit,
  };
}
