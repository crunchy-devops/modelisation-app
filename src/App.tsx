import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Download,
  ExternalLink,
  FilePlus2,
  Film,
  Folder,
  FolderOpen,
  FolderUp,
  Image as ImageIcon,
  Lock,
  LogOut,
  Menu,
  RefreshCw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { ArchivesView } from './components/ArchivesView';
import { AuthModal } from './components/AuthModal';
import { CommentsView } from './components/CommentsView';
import { DeployStackView } from './components/DeployStackView';
import { DocumentViewer } from './components/DocumentViewer';
import {
  extractItemsFromDataTransfer,
  type ExtractedUploadItem,
  ImportFolderModal,
} from './components/ImportFolderModal';
import { LoginGateScreen } from './components/LoginGateScreen';
import { MultiPaneBrowser } from './components/MultiPaneBrowser';
import { NewFileModal } from './components/NewFileModal';
import { SessionBanner } from './components/SessionBanner';
import { WhitelistView } from './components/WhitelistView';
import type {
  ArchiveManifest,
  AuthStatus,
  CommentHistoryRecord,
  CommentRecord,
  CommentsDatabaseSummary,
  CommentUserSummary,
  SessionInfo,
  StackFile,
  UserRole,
  WhitelistEntry,
  WorkspaceFileSummary,
} from './types';
import { logClientErrorTrace, tracedFetch } from './utils/errorTrace';

type ActiveView = 'preview' | 'editor' | 'comments' | 'archives' | 'access' | 'deploy';
type FileFilter = 'all' | 'html' | 'css' | 'docs' | 'media';

function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} Ko`;
}

function encodePathSegments(relPath: string): string {
  return relPath
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function buildAuthHeaders(token: string): Record<string, string> {
  if (!token) return {};
  return {
    Authorization: `Bearer ${token}`,
    'X-Session-Token': token,
  };
}

function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers || {});
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'XMLHttpRequest');
  }
  return fetch(input, {
    credentials: 'include',
    cache: 'no-store',
    ...init,
    headers,
  });
}

export default function App() {
  const [activeView, setActiveView] = useState<ActiveView>('preview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);

  // Auth state (Bearer token kept in React memory + HttpOnly session cookie on server)
  const [bearerToken, setBearerToken] = useState<string>('');
  const bearerTokenRef = useRef<string>('');
  const isAuthenticatedRef = useRef<boolean>(false);
  const [authStatus, setAuthStatus] = useState<AuthStatus>({
    configured: false,
    authenticated: false,
    whitelistCount: 0,
  });
  const [whitelistEntries, setWhitelistEntries] = useState<WhitelistEntry[]>([]);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [sessionDetailsOpen, setSessionDetailsOpen] = useState(false);
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [sessionError, setSessionError] = useState('');

  // Directory, comments & editor state
  const [files, setFiles] = useState<WorkspaceFileSummary[]>([]);
  const [archives, setArchives] = useState<ArchiveManifest[]>([]);
  const [archivesPath, setArchivesPath] = useState('git local · branche main');
  const [stackFiles, setStackFiles] = useState<StackFile[]>([]);
  const [comments, setComments] = useState<CommentRecord[]>([]);
  const [commentUsers, setCommentUsers] = useState<CommentUserSummary[]>([]);
  const [commentsDbSummary, setCommentsDbSummary] = useState<CommentsDatabaseSummary | null>(null);
  const [includeDeletedComments, setIncludeDeletedComments] = useState(false);
  const [loadingComments, setLoadingComments] = useState(false);

  const [fileFilter, setFileFilter] = useState<FileFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedFile, setSelectedFile] = useState<string>('index.html');
  const [previewPage, setPreviewPage] = useState<string>('index.html');
  const [previewVersion, setPreviewVersion] = useState<number>(() => Date.now());

  const [editorContent, setEditorContent] = useState<string>('');
  const [savedContent, setSavedContent] = useState<string>('');
  const [saveNote, setSaveNote] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [syncingIndex, setSyncingIndex] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [newFileModalOpen, setNewFileModalOpen] = useState(false);
  const [importModalOpen, setImportModalOpen] = useState(false);
  const [droppedImportItems, setDroppedImportItems] = useState<ExtractedUploadItem[] | undefined>(undefined);
  const [sidebarDragOver, setSidebarDragOver] = useState(false);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [folderDisplayLimits, setFolderDisplayLimits] = useState<Record<string, number>>({});

  const [loadingWorkspace, setLoadingWorkspace] = useState(true);
  const [notice, setNotice] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);

  const showNotice = useCallback((text: string, kind: 'info' | 'error' = 'info') => {
    setNotice({ kind, text });
  }, []);

  const authHeaders = useCallback((): Record<string, string> => {
    return buildAuthHeaders(bearerTokenRef.current || bearerToken);
  }, [bearerToken]);

  const fetchAuthStatus = useCallback(async (tokenOverride?: string): Promise<AuthStatus | null> => {
    const token = tokenOverride !== undefined ? tokenOverride : bearerTokenRef.current;
    try {
      const res = await tracedFetch('/api/auth/status', {
        cache: 'no-store',
        credentials: 'include',
        headers: buildAuthHeaders(token),
      });
      if (res.ok) {
        const data = (await res.json()) as AuthStatus & { authError?: string };
        if (!token && bearerTokenRef.current && !data.authenticated) {
          return null;
        }
        if (token && !data.authenticated) {
          const reason = data.authError || 'header_or_session_rejected';
          logClientErrorTrace(
            'CONNECTION_DOWN',
            `Session rejected by /api/auth/status after login (${reason})`,
            new Error(reason),
            { reason }
          );
          bearerTokenRef.current = '';
          isAuthenticatedRef.current = false;
          setBearerToken('');
          setSessionError(
            `La session ouverte n’a pas été validée par le serveur (${reason}). Vérifiez SESSION_SECRET ou la transmission des en-têtes proxy.`
          );
        } else if (data.authenticated) {
          isAuthenticatedRef.current = true;
          setSessionError('');
        } else {
          isAuthenticatedRef.current = false;
        }
        setAuthStatus(data);
        return data;
      }
      return null;
    } catch (err) {
      showNotice(
        err instanceof Error ? err.message : 'Connexion au serveur indisponible.',
        'error'
      );
      return null;
    }
  }, [showNotice]);

  const fetchFiles = useCallback(
    async (tokenOverride?: string, force = false) => {
      const token = tokenOverride !== undefined ? tokenOverride : bearerTokenRef.current || bearerToken;
      if (!token && !isAuthenticatedRef.current && !force) {
        setFiles([]);
        return;
      }
      const res = await tracedFetch('/api/files', {
        cache: 'no-store',
        credentials: 'include',
        headers: buildAuthHeaders(token),
      });
      if (res.ok) {
        const data = await res.json();
        setFiles(data.files || []);
      }
    },
    [bearerToken]
  );

  const fetchWhitelist = useCallback(
    async (tokenOverride?: string, force = false) => {
      const token = tokenOverride !== undefined ? tokenOverride : bearerTokenRef.current || bearerToken;
      if (!token && !isAuthenticatedRef.current && !force) {
        setWhitelistEntries([]);
        return;
      }
      const res = await apiFetch('/api/auth/whitelist', {
        headers: buildAuthHeaders(token),
      });
      if (res.ok) {
        const data = await res.json();
        setWhitelistEntries(data.entries || []);
      } else {
        setWhitelistEntries([]);
      }
    },
    [bearerToken]
  );

  const fetchArchives = useCallback(
    async (tokenOverride?: string, force = false) => {
      const token = tokenOverride !== undefined ? tokenOverride : bearerTokenRef.current || bearerToken;
      if (!token && !isAuthenticatedRef.current && !force) {
        setArchives([]);
        return;
      }
      const res = await apiFetch('/api/archives', {
        headers: buildAuthHeaders(token),
      });
      if (res.ok) {
        const data = await res.json();
        setArchives(data.archives || []);
        if (data.archivesPath) setArchivesPath(data.archivesPath);
      }
    },
    [bearerToken]
  );

  const fetchStack = useCallback(
    async (tokenOverride?: string, force = false) => {
      const token = tokenOverride !== undefined ? tokenOverride : bearerTokenRef.current || bearerToken;
      if (!token && !isAuthenticatedRef.current && !force) {
        setStackFiles([]);
        return;
      }
      const res = await apiFetch('/api/stack', {
        headers: buildAuthHeaders(token),
      });
      if (res.ok) {
        const data = await res.json();
        setStackFiles(data.files || []);
      } else {
        setStackFiles([]);
      }
    },
    [bearerToken]
  );

  const fetchCommentsData = useCallback(
    async (options?: { tokenOverride?: string; includeDeletedOverride?: boolean; force?: boolean }) => {
      const token =
        options?.tokenOverride !== undefined ? options.tokenOverride : bearerTokenRef.current || bearerToken;
      if (!token && !isAuthenticatedRef.current && !options?.force) {
        setComments([]);
        setCommentUsers([]);
        setCommentsDbSummary(null);
        return;
      }
      const includeDel =
        options?.includeDeletedOverride !== undefined
          ? options.includeDeletedOverride
          : includeDeletedComments;
      setLoadingComments(true);
      try {
        const headers = buildAuthHeaders(token);
        const [commentsRes, usersRes, backupsRes] = await Promise.all([
          apiFetch(`/api/comments${includeDel ? '?includeDeleted=1' : ''}`, { headers }),
          apiFetch('/api/comments/users', { headers }),
          apiFetch('/api/comments/backups', { headers }),
        ]);
        if (commentsRes.ok) {
          const data = await commentsRes.json();
          setComments(data.comments || []);
        }
        if (usersRes.ok) {
          const data = await usersRes.json();
          setCommentUsers(data.users || []);
        }
        if (backupsRes.ok) {
          const data = (await backupsRes.json()) as CommentsDatabaseSummary;
          setCommentsDbSummary(data);
        }
      } finally {
        setLoadingComments(false);
      }
    },
    [bearerToken, includeDeletedComments]
  );

  const loadFileContent = useCallback(
    async (filename: string, tokenOverride?: string, force = false) => {
      const token = tokenOverride !== undefined ? tokenOverride : bearerTokenRef.current || bearerToken;
      if (!token && !isAuthenticatedRef.current && !force) return;
      const res = await apiFetch(`/api/files/${encodePathSegments(filename)}`, {
        headers: buildAuthHeaders(token),
      });
      if (!res.ok) return;
      const data = await res.json();
      setEditorContent(data.content || '');
      setSavedContent(data.content || '');
      setConfirmDelete(false);
    },
    [bearerToken]
  );

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const status = await fetchAuthStatus();
        if (active && status?.authenticated) {
          isAuthenticatedRef.current = true;
          const tasks: Array<Promise<unknown>> = [
            fetchFiles(undefined, true),
            fetchArchives(undefined, true),
            fetchCommentsData({ force: true }),
          ];
          if (status.role === 'admin') {
            tasks.push(
              fetchWhitelist(undefined, true),
              fetchStack(undefined, true),
              loadFileContent('index.html', undefined, true)
            );
          }
          await Promise.allSettled(tasks);
        }
      } finally {
        if (active) {
          setCheckingAuth(false);
          setLoadingWorkspace(false);
        }
      }
    })();

    return () => {
      active = false;
    };
    // Initial session status check (restores HttpOnly cookie session if present) runs strictly once on mount
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const handleOffline = () => {
      logClientErrorTrace('CONNECTION_DOWN', 'Browser lost network connectivity (offline event)');
      showNotice('Connexion réseau interrompue : impossible de joindre le serveur.', 'error');
    };
    const handleOnline = () => {
      void fetchAuthStatus();
    };
    window.addEventListener('offline', handleOffline);
    window.addEventListener('online', handleOnline);

    return () => {
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('online', handleOnline);
    };
  }, [fetchAuthStatus, showNotice]);

  const filteredFiles = useMemo(() => {
    return files.filter((file) => {
      if (fileFilter === 'html' && file.kind !== 'html') return false;
      if (fileFilter === 'css' && file.kind !== 'css') return false;
      if (
        fileFilter === 'docs' &&
        file.kind !== 'pdf' &&
        file.kind !== 'docx' &&
        file.kind !== 'xlsx' &&
        file.kind !== 'xls'
      ) {
        return false;
      }
      if (fileFilter === 'media' && file.kind !== 'image' && file.kind !== 'swf') return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        return (
          file.name.toLowerCase().includes(q) ||
          (file.title && file.title.toLowerCase().includes(q))
        );
      }
      return true;
    });
  }, [files, fileFilter, searchQuery]);

  const htmlPages = useMemo(() => files.filter((f) => f.kind === 'html'), [files]);
  const cssCount = useMemo(() => files.filter((f) => f.kind === 'css').length, [files]);
  const docsCount = useMemo(
    () =>
      files.filter(
        (f) => f.kind === 'pdf' || f.kind === 'docx' || f.kind === 'xlsx' || f.kind === 'xls'
      ).length,
    [files]
  );
  const mediaCount = useMemo(
    () => files.filter((f) => f.kind === 'image' || f.kind === 'swf').length,
    [files]
  );

  const groupedFiles = useMemo(() => {
    const rootFiles: WorkspaceFileSummary[] = [];
    const byFolder = new Map<string, WorkspaceFileSummary[]>();
    for (const file of filteredFiles) {
      const folder = file.folder || (file.name.includes('/') ? file.name.slice(0, file.name.lastIndexOf('/')) : '');
      if (!folder) {
        rootFiles.push(file);
      } else {
        const list = byFolder.get(folder) || [];
        list.push(file);
        byFolder.set(folder, list);
      }
    }
    const folderGroups = Array.from(byFolder.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([folder, items]) => ({ folder, items }));
    return { rootFiles, folderGroups };
  }, [filteredFiles]);

  const totalFolderCount = useMemo(() => {
    const set = new Set<string>();
    for (const file of files) {
      const folder = file.folder || (file.name.includes('/') ? file.name.slice(0, file.name.lastIndexOf('/')) : '');
      if (folder) set.add(folder);
    }
    return set.size;
  }, [files]);

  const selectedFileMeta = useMemo(
    () => files.find((f) => f.name === selectedFile) || null,
    [files, selectedFile]
  );
  const hasUnsavedChanges = !selectedFileMeta?.isBinary && editorContent !== savedContent;

  const isAdmin = authStatus.authenticated && authStatus.role === 'admin';

  const handleSelectFile = async (file: WorkspaceFileSummary) => {
    setSelectedFile(file.name);
    setMobileSidebarOpen(false);
    const isDocument =
      file.kind === 'pdf' ||
      file.kind === 'docx' ||
      file.kind === 'xlsx' ||
      file.kind === 'xls';
    if (file.kind === 'html' || isDocument) {
      setPreviewPage(file.name);
      setPreviewVersion(Date.now());
      if (isAdmin) {
        await loadFileContent(file.name);
      }
      return;
    }
    if (isAdmin) {
      await loadFileContent(file.name);
      if (activeView === 'preview') {
        setActiveView('editor');
      }
    } else {
      showNotice('L’édition et la consultation du code source des fichiers sont réservées à l’administrateur.');
    }
  };

  const handleSaveFile = async () => {
    if (!isAdmin) {
      showNotice('L’édition des fichiers est réservée à l’administrateur.', 'error');
      return;
    }
    setSaving(true);
    try {
      const res = await apiFetch(`/api/files/${encodePathSegments(selectedFile)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(),
        },
        body: JSON.stringify({
          content: editorContent,
          label: saveNote.trim() || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Échec de la sauvegarde.');

      setSavedContent(editorContent);
      setSaveNote('');
      setPreviewVersion(Date.now());
      await Promise.all([fetchFiles(), fetchArchives()]);
      const shortHash = data.archive?.shortHash || '';
      showNotice(`Fichier ${selectedFile} enregistré · git commit ${shortHash}.`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Erreur de sauvegarde.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateFile = async (name: string, content: string) => {
    if (!isAdmin) {
      throw new Error('La création de fichiers est réservée à l’administrateur.');
    }
    const res = await apiFetch('/api/files', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(),
      },
      body: JSON.stringify({ name, content }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Impossible de créer le fichier.');

    await Promise.all([fetchFiles(), fetchArchives()]);
    setSelectedFile(name);
    setEditorContent(content);
    setSavedContent(content);
    if (name.endsWith('.html')) {
      setPreviewPage(name);
      setPreviewVersion(Date.now());
    }
    setActiveView('editor');
    const shortHash = data.archive?.shortHash || '';
    showNotice(`Fichier ${name} créé · git commit ${shortHash}.`);
  };

  const handleImportFolder = async (
    payload: {
      files: Array<{ name: string; content: string; encoding: 'utf8' | 'base64' }>;
      mode: 'merge' | 'replace';
      autoSyncIndex: boolean;
      label?: string;
    },
    onProgress?: (progress: {
      currentChunk: number;
      totalChunks: number;
      sentFiles: number;
      totalFiles: number;
    }) => void
  ) => {
    if (!isAdmin) {
      throw new Error('L’importation de dossiers est réservée à l’administrateur.');
    }

    const MAX_CHUNK_FILES = 200;
    const MAX_CHUNK_CHARS = 12 * 1024 * 1024;
    const chunks: Array<Array<{ name: string; content: string; encoding: 'utf8' | 'base64' }>> = [];
    let currentChunk: Array<{ name: string; content: string; encoding: 'utf8' | 'base64' }> = [];
    let currentChars = 0;

    for (const file of payload.files) {
      const approxChars = file.name.length + file.content.length + 64;
      if (
        currentChunk.length > 0 &&
        (currentChunk.length >= MAX_CHUNK_FILES || currentChars + approxChars > MAX_CHUNK_CHARS)
      ) {
        chunks.push(currentChunk);
        currentChunk = [];
        currentChars = 0;
      }
      currentChunk.push(file);
      currentChars += approxChars;
    }
    if (currentChunk.length > 0) {
      chunks.push(currentChunk);
    }

    let lastData: { importedCount?: number; archive?: { shortHash?: string } } = {};
    let sentFiles = 0;

    for (let i = 0; i < chunks.length; i++) {
      const isFirst = i === 0;
      const isLast = i === chunks.length - 1;
      const chunkFiles = chunks[i];

      onProgress?.({
        currentChunk: i + 1,
        totalChunks: chunks.length,
        sentFiles,
        totalFiles: payload.files.length,
      });

      const res = await tracedFetch('/api/files/import', {
        method: 'POST',
        timeoutMs: 60000,
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(),
        },
        body: JSON.stringify({
          files: chunkFiles,
          mode: isFirst ? payload.mode : 'merge',
          autoSyncIndex: isLast ? payload.autoSyncIndex : false,
          label: isLast ? payload.label : undefined,
          skipCommit: !isLast,
          totalBatchCount: payload.files.length,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Échec de l’importation.');
      lastData = data;
      sentFiles += chunkFiles.length;
    }

    await Promise.all([fetchFiles(), fetchArchives()]);
    setSelectedFile('index.html');
    setPreviewPage('index.html');
    setPreviewVersion(Date.now());
    await loadFileContent('index.html');
    setActiveView('preview');
    const shortHash = lastData.archive?.shortHash || '';
    showNotice(`${lastData.importedCount ?? payload.files.length} fichier(s) importé(s) · git commit ${shortHash}.`);
  };

  const handleSidebarDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setSidebarDragOver(false);
    if (!isAdmin) {
      showNotice('L’importation de dossiers et de fichiers est réservée à l’administrateur.', 'error');
      return;
    }
    const extracted = await extractItemsFromDataTransfer(e.dataTransfer);
    if (extracted.length === 0) return;
    setDroppedImportItems(extracted);
    setImportModalOpen(true);
  };

  const handleDeleteSelectedFile = async () => {
    if (!isAdmin) {
      showNotice('La suppression de fichiers est réservée à l’administrateur.', 'error');
      return;
    }
    const res = await apiFetch(`/api/files/${encodePathSegments(selectedFile)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Suppression impossible.', 'error');
      return;
    }
    await Promise.all([fetchFiles(), fetchArchives()]);
    setSelectedFile('index.html');
    setPreviewPage('index.html');
    setPreviewVersion(Date.now());
    await loadFileContent('index.html');
    setConfirmDelete(false);
    const shortHash = data.archive?.shortHash || '';
    showNotice(`Fichier ${selectedFile} supprimé · git commit ${shortHash}.`);
  };

  const handleSyncIndex = async () => {
    if (!isAdmin) {
      showNotice('La synchronisation de index.html est réservée à l’administrateur.', 'error');
      return;
    }
    setSyncingIndex(true);
    try {
      const res = await apiFetch('/api/index/sync', {
        method: 'POST',
        headers: authHeaders(),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Échec de synchronisation.');
      await Promise.all([fetchFiles(), fetchArchives()]);
      if (selectedFile === 'index.html') {
        await loadFileContent('index.html');
      }
      setPreviewPage('index.html');
      setPreviewVersion(Date.now());
      showNotice(`Fichier index.html synchronisé · git commit ${data.archive?.shortHash || ''}.`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Erreur de synchronisation.', 'error');
    } finally {
      setSyncingIndex(false);
    }
  };

  const handleCreateSnapshot = async (label: string) => {
    const res = await apiFetch('/api/archives', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(),
      },
      body: JSON.stringify({ label }),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Échec du commit Git.', 'error');
      return;
    }
    await fetchArchives();
    showNotice(`Commit Git ${data.shortHash || ''} enregistré.`);
  };

  const handleRestoreArchive = async (archiveId: string) => {
    const res = await apiFetch(`/api/archives/${encodeURIComponent(archiveId)}/restore`, {
      method: 'POST',
      headers: authHeaders(),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Échec de la restauration.', 'error');
      return;
    }
    await Promise.all([fetchFiles(), fetchArchives()]);
    const restoredNames = (data.files as WorkspaceFileSummary[]).map((f) => f.name);
    const nextFile = restoredNames.includes(selectedFile) ? selectedFile : 'index.html';
    setSelectedFile(nextFile);
    setPreviewPage('index.html');
    setPreviewVersion(Date.now());
    await loadFileContent(nextFile);
    showNotice(
      `Commit ${data.restoredFrom.shortHash || ''} (v${String(data.restoredFrom.versionNumber).padStart(3, '0')}) restauré · nouveau commit ${data.safetyBackup?.shortHash || ''}.`
    );
  };

  const handleInviteWhitelistMember = async (
    email: string
  ): Promise<{ entry: WhitelistEntry; inviteCode: string; inviteExpiresAt: string } | null> => {
    const res = await apiFetch('/api/auth/whitelist', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(),
      },
      body: JSON.stringify({ email }),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Impossible de créer l’invitation 2FA.', 'error');
      return null;
    }
    await Promise.all([fetchWhitelist(), fetchAuthStatus()]);
    showNotice(`Invitation 2FA générée pour ${data.entry.email}.`);
    return data as { entry: WhitelistEntry; inviteCode: string; inviteExpiresAt: string };
  };

  const handleResetMember2fa = async (
    email: string
  ): Promise<{ entry: WhitelistEntry; inviteCode: string; inviteExpiresAt: string } | null> => {
    const res = await apiFetch(`/api/auth/whitelist/${encodeURIComponent(email)}/reset-2fa`, {
      method: 'POST',
      headers: authHeaders(),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Impossible de réinitialiser la 2FA.', 'error');
      return null;
    }
    await Promise.all([fetchWhitelist(), fetchAuthStatus()]);
    showNotice(`2FA réinitialisée pour ${data.entry.email} · nouveau code d’activation généré.`);
    return data as { entry: WhitelistEntry; inviteCode: string; inviteExpiresAt: string };
  };

  const handleStartAdmin2fa = async () => {
    const res = await apiFetch('/api/auth/2fa/admin/setup', {
      method: 'POST',
      headers: authHeaders(),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Impossible de préparer la 2FA administrateur.', 'error');
      return null;
    }
    return data as {
      setupToken: string;
      email: string;
      manualSecret: string;
      otpAuthUri: string;
      qrCodeDataUrl: string;
    };
  };

  const handleConfirmAdmin2fa = async (
    setupToken: string,
    code: string
  ): Promise<string[] | null> => {
    const res = await apiFetch('/api/auth/2fa/admin/confirm', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(),
      },
      body: JSON.stringify({ setupToken, code }),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Code 2FA invalide.', 'error');
      return null;
    }
    if (Array.isArray(data.entries)) {
      setWhitelistEntries(data.entries);
    }
    await fetchAuthStatus();
    showNotice('Double authentification 2FA activée sur votre compte administrateur.');
    return (data.recoveryCodes || []) as string[];
  };

  const handleDisableAdmin2fa = async (
    password: string,
    code: string,
    useRecoveryCode: boolean
  ): Promise<boolean> => {
    const res = await apiFetch('/api/auth/2fa/admin/disable', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(),
      },
      body: JSON.stringify({ password, code, useRecoveryCode }),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Impossible de désactiver la 2FA administrateur.', 'error');
      return false;
    }
    if (Array.isArray(data.entries)) {
      setWhitelistEntries(data.entries);
    }
    await fetchAuthStatus();
    showNotice('Double authentification 2FA désactivée sur le compte administrateur.');
    return true;
  };

  const handleForcePasswordRotation = async (email: string) => {
    const res = await apiFetch(
      `/api/auth/whitelist/${encodeURIComponent(email)}/force-rotation`,
      {
        method: 'POST',
        headers: authHeaders(),
      }
    );
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Impossible de forcer la rotation du mot de passe.', 'error');
      return;
    }
    if (Array.isArray(data.entries)) {
      setWhitelistEntries(data.entries);
    }
    showNotice(`Rotation du mot de passe imposée pour ${email} dès sa prochaine connexion.`);
  };

  const handleRotateOwnPassword = async (
    currentPassword: string,
    newPassword: string
  ): Promise<boolean> => {
    try {
      const res = await tracedFetch('/api/auth/password/rotate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(),
        },
        body: JSON.stringify({ currentPassword, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        showNotice(data.error || 'Impossible de renouveler votre mot de passe.', 'error');
        return false;
      }
      if (data.token) {
        bearerTokenRef.current = data.token;
        setBearerToken(data.token);
      }
      await fetchAuthStatus(data.token || bearerTokenRef.current);
      if (authStatus.role === 'admin') {
        await fetchWhitelist(data.token || bearerTokenRef.current);
      }
      showNotice('Mot de passe renouvelé avec succès (valide pour les 30 prochains jours).');
      return true;
    } catch (err) {
      showNotice(
        err instanceof Error ? err.message : 'Erreur lors de la rotation du mot de passe.',
        'error'
      );
      return false;
    }
  };

  const handleUpdateAdminWhitelist = async (
    email: string,
    password?: string
  ): Promise<boolean> => {
    try {
      const res = await tracedFetch('/api/auth/whitelist/admin', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          ...authHeaders(),
        },
        body: JSON.stringify({ email, password }),
      });
      const data = await res.json();
      if (!res.ok) {
        showNotice(data.error || 'Impossible de mettre à jour le compte administrateur.', 'error');
        return false;
      }
      if (data.token) {
        bearerTokenRef.current = data.token;
        setBearerToken(data.token);
      }
      if (Array.isArray(data.entries)) {
        setWhitelistEntries(data.entries);
      }
      await fetchAuthStatus(data.token || bearerTokenRef.current);
      showNotice(`Compte administrateur mis à jour dans la liste blanche SQLite3 (${data.entry?.email || email}).`);
      return true;
    } catch (err) {
      showNotice(err instanceof Error ? err.message : 'Erreur de mise à jour administrateur.', 'error');
      return false;
    }
  };

  const handleRemoveWhitelist = async (email: string) => {
    const res = await apiFetch(`/api/auth/whitelist/${encodeURIComponent(email)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Impossible de retirer cette adresse.', 'error');
      return;
    }
    setWhitelistEntries(data.entries || []);
    await fetchAuthStatus();
    showNotice(`Adresse ${email} retirée de la liste blanche.`);
  };

  const handleCreateComment = async (payload: {
    pagePath: string;
    selectedText: string;
    contextPrefix: string;
    contextSuffix: string;
    occurrenceIndex: number;
    body: string;
  }): Promise<CommentRecord | null> => {
    if (!authStatus.authenticated) {
      setAuthModalOpen(true);
      return null;
    }
    const res = await apiFetch('/api/comments', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(),
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Impossible de publier le commentaire.', 'error');
      return null;
    }
    await fetchCommentsData();
    showNotice('Commentaire enregistré dans SQLite3.');
    return data.comment as CommentRecord;
  };

  const handleUpdateComment = async (
    id: number,
    payload: { body?: string; status?: 'active' | 'resolved' }
  ) => {
    const res = await apiFetch(`/api/comments/${id}`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(),
      },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Modification refusée (lecture seule).', 'error');
      return;
    }
    await fetchCommentsData();
    showNotice('Commentaire mis à jour (historique conservé).');
  };

  const handleDeleteComment = async (id: number) => {
    const res = await apiFetch(`/api/comments/${id}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Suppression refusée (lecture seule).', 'error');
      return;
    }
    await fetchCommentsData();
    showNotice('Commentaire retiré de la page (conservé dans l’historique SQLite3).');
  };

  const handleLoadCommentHistory = async (commentId: number): Promise<CommentHistoryRecord[]> => {
    const res = await apiFetch(`/api/comments/${commentId}/history`, {
      headers: authHeaders(),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.history || []) as CommentHistoryRecord[];
  };

  const handleTriggerSqliteBackup = async () => {
    const res = await apiFetch('/api/comments/backups', {
      method: 'POST',
      headers: authHeaders(),
    });
    const data = await res.json();
    if (!res.ok) {
      showNotice(data.error || 'Impossible de créer la sauvegarde SQLite3.', 'error');
      return;
    }
    if (data.summary) {
      setCommentsDbSummary(data.summary as CommentsDatabaseSummary);
    }
    showNotice(`Sauvegarde SQLite3 créée : ${data.backup?.filename || ''}.`);
  };

  const handleDownloadSqliteBackup = async (filename: string) => {
    const res = await apiFetch(`/api/comments/backups/${encodeURIComponent(filename)}/download`, {
      headers: authHeaders(),
    });
    if (!res.ok) {
      showNotice('Impossible de télécharger cette sauvegarde SQLite3.', 'error');
      return;
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleLogout = async () => {
    await apiFetch('/api/auth/logout', {
      method: 'POST',
      headers: authHeaders(),
    });
    bearerTokenRef.current = '';
    isAuthenticatedRef.current = false;
    setBearerToken('');
    setSessionError('');
    setAuthStatus((prev) => ({
      ...prev,
      authenticated: false,
      email: undefined,
      role: undefined,
      passwordExpiresAt: undefined,
      session: null,
    }));
    setWhitelistEntries([]);
    setFiles([]);
    setArchives([]);
    setStackFiles([]);
    setComments([]);
    setCommentUsers([]);
    setCommentsDbSummary(null);
    setEditorContent('');
    setSavedContent('');
    setNotice(null);
    setSessionDetailsOpen(false);
    setActiveView('preview');
    await fetchAuthStatus('');
  };

  const handleAuthenticated = async (
    token: string,
    email: string,
    role: UserRole,
    passwordExpiresAt: string | null,
    session?: SessionInfo | null
  ) => {
    bearerTokenRef.current = token;
    isAuthenticatedRef.current = true;
    setBearerToken(token);
    setSessionError('');
    setAuthStatus((prev) => ({
      ...prev,
      configured: true,
      authenticated: true,
      email,
      role,
      passwordExpiresAt,
      session: session ?? prev.session ?? null,
    }));
    setLoadingWorkspace(true);
    if (session?.isFirstLogin) {
      setSessionDetailsOpen(true);
    }
    try {
      const tasks: Array<Promise<unknown>> = [
        fetchAuthStatus(token),
        fetchFiles(token),
        fetchArchives(token),
        fetchCommentsData({ tokenOverride: token }),
      ];
      if (role === 'admin') {
        tasks.push(fetchWhitelist(token), fetchStack(token), loadFileContent('index.html', token));
      } else {
        setWhitelistEntries([]);
        setStackFiles([]);
        if (activeView === 'editor' || activeView === 'access' || activeView === 'deploy') {
          setActiveView('preview');
        }
      }
      await Promise.allSettled(tasks);
      setPreviewPage('index.html');
      setSelectedFile('index.html');
      setPreviewVersion(Date.now());
      if (role === 'admin') {
        showNotice(
          session?.isFirstLogin
            ? `Connecté en tant qu’administrateur (${email}) · login enregistré dans SQLite3.`
            : `Connecté en tant qu’administrateur (${email}).`
        );
      } else {
        showNotice(`Connecté avec 2FA TOTP (${email}) · consultation et commentaires autorisés.`);
      }
    } finally {
      setLoadingWorkspace(false);
    }
  };

  const navItems: Array<{ id: ActiveView; label: string }> = [
    { id: 'preview', label: 'Navigation' },
    ...(isAdmin ? [{ id: 'editor' as const, label: 'Éditeur' }] : []),
    { id: 'comments', label: 'Commentaires' },
    { id: 'archives', label: 'Archives' },
    ...(isAdmin ? [{ id: 'access' as const, label: 'Accès' }] : []),
    ...(isAdmin ? [{ id: 'deploy' as const, label: 'Déploiement' }] : []),
  ];

  const showDirectorySidebar = activeView === 'preview' || (activeView === 'editor' && isAdmin);

  if (!authStatus.authenticated) {
    return (
      <LoginGateScreen
        authStatus={authStatus}
        checkingAuth={checkingAuth}
        sessionError={sessionError}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-[1440px] items-center justify-between gap-8 px-4 sm:px-6">
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setMobileNavOpen((v) => !v)}
              aria-label="Menu de navigation"
              className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 md:hidden"
            >
              {mobileNavOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
            <a
              href="#top"
              onClick={(e) => {
                e.preventDefault();
                setActiveView('preview');
                setPreviewPage('index.html');
              }}
              className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0"
            >
              modelisation-app
            </a>
          </div>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`relative py-5 transition-colors whitespace-nowrap shrink-0 ${
                  activeView === item.id
                    ? 'text-blue-700 font-semibold after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-blue-700'
                    : 'hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            {authStatus.authenticated ? (
              <>
                <button
                  type="button"
                  onClick={() => setSessionDetailsOpen((prev) => !prev)}
                  title="Afficher ou masquer la valeur de la session ouverte"
                  className="hidden sm:inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-xs text-slate-700 transition-colors hover:bg-slate-100 max-w-[260px]"
                >
                  <ShieldCheck
                    className={`h-3.5 w-3.5 shrink-0 ${
                      isAdmin ? 'text-blue-700' : 'text-emerald-700'
                    }`}
                  />
                  <span className="truncate font-medium text-slate-900">{authStatus.email}</span>
                  <span className="shrink-0 text-[11px] font-semibold text-slate-500">
                    {isAdmin
                      ? authStatus.session?.twoFactorEnabled
                        ? 'Admin · 2FA'
                        : 'Admin'
                      : '2FA'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleLogout}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 whitespace-nowrap shrink-0"
                >
                  <LogOut className="h-3.5 w-3.5 text-slate-500" />
                  Déconnexion
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => setAuthModalOpen(true)}
                className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                <ShieldCheck className="h-3.5 w-3.5" />
                {authStatus.configured ? 'Connexion' : 'Initialiser admin'}
              </button>
            )}
          </div>
        </div>

        {/* Mobile navigation panel */}
        {mobileNavOpen && (
          <nav className="border-t border-slate-200 bg-white px-4 py-3 md:hidden">
            <div className="flex flex-col gap-1">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setActiveView(item.id);
                    setMobileNavOpen(false);
                  }}
                  className={`rounded-lg px-3 py-2.5 text-left text-sm font-medium ${
                    activeView === item.id
                      ? 'bg-blue-50 text-blue-700'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </nav>
        )}
      </header>

      {/* Main Responsive Workspace Container */}
      <div className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6">
        <SessionBanner
          authStatus={authStatus}
          detailsOpen={sessionDetailsOpen}
          onToggleDetails={() => setSessionDetailsOpen((prev) => !prev)}
          onRequireAuth={() => setAuthModalOpen(true)}
          onRotateOwnPassword={handleRotateOwnPassword}
        />

        {notice && (
          <div
            className={`mb-5 flex items-center justify-between gap-4 rounded-lg border px-4 py-3 text-sm ${
              notice.kind === 'error'
                ? 'border-red-200 bg-red-50 text-red-800'
                : 'border-blue-200 bg-blue-50 text-blue-900'
            }`}
            role="status"
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              aria-label="Fermer la notification"
              className="rounded p-1 hover:bg-black/5"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {showDirectorySidebar ? (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            {/* Mobile directory trigger */}
            <div className="flex items-center justify-between lg:hidden">
              <button
                type="button"
                onClick={() => setMobileSidebarOpen((v) => !v)}
                className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-medium text-slate-700"
              >
                <FolderOpen className="h-4 w-4 text-slate-500" />
                {mobileSidebarOpen ? 'Masquer le répertoire' : `Répertoire (${files.length} fichiers)`}
              </button>
              <span className="font-mono text-xs text-slate-500">{selectedFile}</span>
            </div>

            {/* Sidebar HTML/CSS Directory Explorer */}
            <aside
              onDragOver={
                isAdmin
                  ? (e) => {
                      e.preventDefault();
                      setSidebarDragOver(true);
                    }
                  : undefined
              }
              onDragLeave={isAdmin ? () => setSidebarDragOver(false) : undefined}
              onDrop={isAdmin ? handleSidebarDrop : undefined}
              className={`${
                mobileSidebarOpen ? 'block' : 'hidden'
              } lg:col-span-3 lg:block`}
            >
              <div
                className={`rounded-xl border bg-white p-4 transition-colors ${
                  sidebarDragOver && isAdmin ? 'border-blue-600 ring-2 ring-blue-600/20' : 'border-slate-200'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">Répertoire actif</h2>
                    <p className="mt-0.5 font-mono text-xs text-slate-500">
                      modelisation / current
                    </p>
                  </div>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => setNewFileModalOpen(true)}
                      title="Créer un fichier HTML ou CSS"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
                    >
                      <FilePlus2 className="h-3.5 w-3.5" />
                      Nouveau
                    </button>
                  )}
                </div>

                {/* Direct Browser Launch + Admin-Only Import Action */}
                <div className={`mt-3 grid gap-2 ${isAdmin ? 'grid-cols-2' : 'grid-cols-1'}`}>
                  <a
                    href="/preview/index.html"
                    target="_blank"
                    rel="noopener noreferrer"
                    title="Lancer current/index.html dans un onglet du navigateur (panneaux complets)"
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-2.5 py-2 text-xs font-medium text-white transition-colors hover:bg-blue-800 whitespace-nowrap"
                  >
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                    Ouvrir index
                  </a>
                  {isAdmin && (
                    <button
                      type="button"
                      onClick={() => {
                        setDroppedImportItems(undefined);
                        setImportModalOpen(true);
                      }}
                      className="flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-slate-300 bg-slate-50/80 px-2.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-blue-500 hover:bg-blue-50/50 hover:text-blue-800 whitespace-nowrap"
                    >
                      <FolderUp className="h-3.5 w-3.5 shrink-0" />
                      Importer
                    </button>
                  )}
                </div>

                {/* Unboxed quiet metadata summary */}
                <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 border-y border-slate-100 py-2.5 text-xs text-slate-500 tabular-nums">
                  {totalFolderCount > 0 && (
                    <>
                      <span>{totalFolderCount} dossier(s)</span>
                      <span aria-hidden="true">·</span>
                    </>
                  )}
                  <span>{htmlPages.length} HTML</span>
                  <span aria-hidden="true">·</span>
                  <span>{cssCount} CSS</span>
                  {docsCount > 0 && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span>{docsCount} docs</span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{mediaCount} médias</span>
                  <span aria-hidden="true">·</span>
                  <span>{archives.length} commits</span>
                </div>

                {/* Search & Segmented Filter */}
                <div className="mt-3 space-y-2.5">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Filtrer les fichiers..."
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
                    />
                  </div>

                  <div className="grid grid-cols-5 gap-1 rounded-lg bg-slate-100 p-1">
                    {(['all', 'html', 'css', 'docs', 'media'] as FileFilter[]).map((filter) => (
                      <button
                        key={filter}
                        type="button"
                        onClick={() => setFileFilter(filter)}
                        className={`rounded-md py-1.5 text-[11px] font-medium transition-colors whitespace-nowrap ${
                          fileFilter === filter
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {filter === 'all'
                          ? 'Tous'
                          : filter === 'docs'
                            ? 'Docs'
                            : filter === 'media'
                              ? 'Médias'
                              : filter.toUpperCase()}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Directory File Listing (Root files + Collapsible Subdirectories) */}
                <div className="mt-3 max-h-[58vh] space-y-2 overflow-y-auto pr-0.5">
                  {loadingWorkspace ? (
                    <div className="space-y-2 py-2">
                      {[1, 2, 3, 4].map((row) => (
                        <div key={row} className="h-10 animate-pulse rounded-lg bg-slate-100" />
                      ))}
                    </div>
                  ) : filteredFiles.length === 0 ? (
                    <p className="py-6 text-center text-xs text-slate-500">
                      Aucun fichier ne correspond au filtre.
                    </p>
                  ) : (
                    <>
                      {/* Root files directly in current/ */}
                      {groupedFiles.rootFiles.length > 0 && (
                        <div className="divide-y divide-slate-100 rounded-lg border border-slate-100">
                          {groupedFiles.rootFiles.map((file) => {
                            const isSelected = selectedFile === file.name;
                            return (
                              <button
                                key={file.name}
                                type="button"
                                onClick={() => handleSelectFile(file)}
                                className={`flex w-full items-center justify-between gap-2 px-2.5 py-2 text-left transition-colors first:rounded-t-lg last:rounded-b-lg ${
                                  isSelected
                                    ? 'bg-blue-50 text-blue-900'
                                    : 'text-slate-800 hover:bg-slate-50'
                                }`}
                              >
                                <div className="min-w-0">
                                  <div className="truncate font-mono text-xs font-medium">
                                    {file.name}
                                  </div>
                                  <div className="mt-0.5 truncate text-[11px] text-slate-500">
                                    {file.isIndex
                                      ? 'Sommaire principal (current/index.html)'
                                      : file.title ||
                                        (file.kind === 'css'
                                          ? 'Feuille de style'
                                          : file.kind === 'js'
                                            ? 'Script JavaScript'
                                            : file.kind === 'pdf'
                                              ? 'Document PDF'
                                              : file.kind === 'docx'
                                                ? 'Document Word (DOCX)'
                                                : file.kind === 'xlsx'
                                                  ? 'Classeur Excel (XLSX)'
                                                  : file.kind === 'xls'
                                                    ? 'Classeur Excel (.xls)'
                                                    : file.kind === 'swf'
                                                    ? 'Animation Flash SWF'
                                                    : file.kind === 'image'
                                                      ? `Image ${file.extension.toUpperCase()}`
                                                      : 'Page HTML')}
                                  </div>
                                </div>
                                <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
                                  {formatKb(file.sizeBytes)}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Imported subdirectories inside current/ */}
                      {groupedFiles.folderGroups.map(({ folder, items }) => {
                        const isSearching = Boolean(searchQuery.trim());
                        const isOpen =
                          isSearching ||
                          (expandedFolders[folder] !== undefined
                            ? expandedFolders[folder]
                            : items.length <= 15);
                        const displayLimit = folderDisplayLimits[folder] || 60;
                        const visibleItems = items.slice(0, displayLimit);

                        return (
                          <div key={folder} className="overflow-hidden rounded-lg border border-slate-200/80">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedFolders((prev) => ({
                                  ...prev,
                                  [folder]: !isOpen,
                                }))
                              }
                              className="flex w-full items-center justify-between gap-2 bg-slate-50/90 px-2.5 py-2 text-left transition-colors hover:bg-slate-100/80"
                            >
                              <div className="flex min-w-0 items-center gap-1.5">
                                {isOpen ? (
                                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                                ) : (
                                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                                )}
                                <Folder className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                                <span className="truncate font-mono text-xs font-semibold text-slate-800">
                                  {folder}/
                                </span>
                              </div>
                              <span className="shrink-0 font-mono text-[11px] text-slate-500 tabular-nums">
                                {items.length}
                              </span>
                            </button>

                            {isOpen && (
                              <div className="divide-y divide-slate-100 border-t border-slate-100 bg-white">
                                {visibleItems.map((file) => {
                                  const isSelected = selectedFile === file.name;
                                  const baseName = file.name.slice(folder.length + 1);
                                  return (
                                    <button
                                      key={file.name}
                                      type="button"
                                      onClick={() => handleSelectFile(file)}
                                      className={`flex w-full items-center justify-between gap-2 py-2 pl-6 pr-2.5 text-left transition-colors ${
                                        isSelected
                                          ? 'bg-blue-50 text-blue-900'
                                          : 'text-slate-800 hover:bg-slate-50'
                                      }`}
                                    >
                                      <div className="min-w-0">
                                        <div className="truncate font-mono text-xs font-medium">
                                          {baseName}
                                        </div>
                                        <div className="mt-0.5 truncate text-[11px] text-slate-500">
                                          {file.title ||
                                            (file.kind === 'css'
                                              ? 'Feuille de style'
                                              : file.kind === 'js'
                                                ? 'Script JavaScript'
                                                : file.kind === 'pdf'
                                                  ? 'Document PDF'
                                                  : file.kind === 'docx'
                                                    ? 'Document Word (DOCX)'
                                                    : file.kind === 'xlsx'
                                                      ? 'Classeur Excel (XLSX)'
                                                      : file.kind === 'xls'
                                                        ? 'Classeur Excel (.xls)'
                                                        : file.kind === 'swf'
                                                        ? 'Animation Flash SWF'
                                                        : file.kind === 'image'
                                                          ? `Image ${file.extension.toUpperCase()}`
                                                          : 'Page HTML')}
                                        </div>
                                      </div>
                                      <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
                                        {formatKb(file.sizeBytes)}
                                      </span>
                                    </button>
                                  );
                                })}

                                {items.length > displayLimit && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setFolderDisplayLimits((prev) => ({
                                        ...prev,
                                        [folder]: displayLimit + 100,
                                      }))
                                    }
                                    className="w-full bg-slate-50/70 py-2 text-center text-[11px] font-medium text-blue-700 hover:bg-slate-100"
                                  >
                                    Afficher plus ({items.length - displayLimit} restants)
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </>
                  )}
                </div>

                {isAdmin && (
                  <div className="mt-4 border-t border-slate-100 pt-3">
                    <button
                      type="button"
                      disabled={syncingIndex}
                      onClick={handleSyncIndex}
                      className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100 disabled:opacity-60"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${syncingIndex ? 'animate-spin' : ''}`} />
                      {syncingIndex ? 'Synchronisation...' : 'Synchroniser index.html'}
                    </button>
                  </div>
                )}
              </div>
            </aside>

            {/* Primary Main Panel: Built-in Multi-Pane Web Browser OR Admin HTML/CSS Code Editor */}
            <main className="lg:col-span-9">
              {activeView === 'preview' || !isAdmin ? (
                <MultiPaneBrowser
                  files={files}
                  activePage={previewPage}
                  refreshNonce={previewVersion}
                  authStatus={authStatus}
                  comments={comments}
                  onActivePageChange={(relPath) => {
                    setPreviewPage(relPath);
                    setSelectedFile(relPath);
                  }}
                  onEditFile={(relPath) => {
                    if (!isAdmin) return;
                    setSelectedFile(relPath);
                    void loadFileContent(relPath);
                    setActiveView('editor');
                  }}
                  onRequireAuth={() => setAuthModalOpen(true)}
                  onOpenCommentsView={() => setActiveView('comments')}
                  onCreateComment={handleCreateComment}
                  onUpdateComment={handleUpdateComment}
                  onDeleteComment={handleDeleteComment}
                  onLoadCommentHistory={handleLoadCommentHistory}
                />
              ) : (
                <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <h1 className="font-mono text-sm font-semibold text-slate-900">
                          {selectedFile}
                        </h1>
                        <span className="text-xs text-slate-500">
                          · {hasUnsavedChanges ? 'Modifications non enregistrées' : 'Enregistré'}
                        </span>
                      </div>
                      <p className="mt-0.5 text-xs text-slate-500">
                        {authStatus.authenticated
                          ? `Connecté (${authStatus.email}) · git commit local automatique`
                          : 'Mode lecture seule · Connectez-vous via la liste blanche pour enregistrer vos modifications'}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {selectedFile !== 'index.html' &&
                        (confirmDelete ? (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={handleDeleteSelectedFile}
                              className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-700"
                            >
                              Confirmer suppression
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDelete(false)}
                              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
                            >
                              Annuler
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              if (!authStatus.authenticated) {
                                setAuthModalOpen(true);
                                return;
                              }
                              setConfirmDelete(true);
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:border-red-200 hover:bg-red-50 hover:text-red-700"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            Supprimer
                          </button>
                        ))}

                      <button
                        type="button"
                        onClick={() => {
                          if (
                            selectedFile.endsWith('.html') ||
                            selectedFile.endsWith('.pdf') ||
                            selectedFile.endsWith('.docx') ||
                            selectedFile.endsWith('.xlsx') ||
                            selectedFile.endsWith('.xls')
                          ) {
                            setPreviewPage(selectedFile);
                          }
                          setPreviewVersion(Date.now());
                          setActiveView('preview');
                        }}
                        className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Voir l’aperçu
                      </button>

                      {!selectedFileMeta?.isBinary && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={handleSaveFile}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-4 py-1.5 text-xs font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
                        >
                          {authStatus.authenticated ? (
                            <Save className="h-3.5 w-3.5" />
                          ) : (
                            <Lock className="h-3.5 w-3.5" />
                          )}
                          {saving ? 'Sauvegarde...' : 'Sauvegarder et archiver'}
                        </button>
                      )}
                    </div>
                  </div>

                  {selectedFileMeta?.isBinary ? (
                    selectedFileMeta.kind === 'pdf' ||
                    selectedFileMeta.kind === 'docx' ||
                    selectedFileMeta.kind === 'xlsx' ||
                    selectedFileMeta.kind === 'xls' ? (
                      <div className="h-[68vh] min-h-[480px]">
                        <DocumentViewer
                          relPath={selectedFile}
                          kind={selectedFileMeta.kind}
                          refreshNonce={previewVersion}
                          className="h-full w-full"
                        />
                      </div>
                    ) : (
                      <div className="p-6">
                        {selectedFileMeta.kind === 'image' ? (
                          <div className="space-y-4">
                            <div className="flex items-center justify-between text-xs text-slate-500">
                              <span className="inline-flex items-center gap-1.5">
                                <ImageIcon className="h-4 w-4" />
                                Aperçu de l’image ({selectedFileMeta.extension.toUpperCase()} · {formatKb(selectedFileMeta.sizeBytes)})
                              </span>
                              <a
                                href={`/preview/${encodePathSegments(selectedFile)}`}
                                download={selectedFile.split('/').pop()}
                                className="inline-flex items-center gap-1.5 font-medium text-blue-700 hover:text-blue-900"
                              >
                                <Download className="h-3.5 w-3.5" />
                                Télécharger
                              </a>
                            </div>
                            <div className="flex min-h-[360px] items-center justify-center rounded-lg border border-slate-200 bg-slate-100/70 p-6">
                              <img
                                src={`/preview/${encodePathSegments(selectedFile)}?v=${previewVersion}`}
                                alt={selectedFile}
                                className="max-h-[56vh] max-w-full rounded border border-slate-200 bg-white object-contain shadow-xs"
                              />
                            </div>
                          </div>
                        ) : (
                          <div className="rounded-lg border border-slate-200 bg-slate-50 p-6">
                            <div className="flex items-start gap-3">
                              <Film className="mt-0.5 h-5 w-5 text-slate-600" />
                              <div className="space-y-2 text-sm">
                                <h2 className="font-semibold text-slate-900">
                                  Ressource Flash SWF ({formatKb(selectedFileMeta.sizeBytes)})
                                </h2>
                                <p className="text-xs text-slate-600">
                                  Ce fichier binaire <code className="font-mono">.swf</code> est stocké intact dans le répertoire actif,
                                  archivé dans le dossier parent et servi sur{' '}
                                  <code className="font-mono">/preview/{selectedFile}</code> avec le type MIME{' '}
                                  <code className="font-mono">application/x-shockwave-flash</code>.
                                </p>
                                <div className="pt-2">
                                  <a
                                    href={`/preview/${encodePathSegments(selectedFile)}`}
                                    download={selectedFile.split('/').pop()}
                                    className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
                                  >
                                    <Download className="h-3.5 w-3.5" />
                                    Télécharger le fichier SWF
                                  </a>
                                </div>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  ) : (
                    <>
                      {/* Optional git commit message bar */}
                      <div className="flex flex-col gap-2 border-b border-slate-100 bg-slate-50 px-4 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                        <label htmlFor="archive-note" className="text-xs font-medium text-slate-600 whitespace-nowrap">
                          Message git commit :
                        </label>
                        <input
                          id="archive-note"
                          type="text"
                          value={saveNote}
                          onChange={(e) => setSaveNote(e.target.value)}
                          placeholder={`Ex. Mise à jour de ${selectedFile}`}
                          className="w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none sm:max-w-md"
                        />
                      </div>

                      <textarea
                        value={editorContent}
                        onChange={(e) => setEditorContent(e.target.value)}
                        spellCheck={false}
                        aria-label={`Contenu de ${selectedFile}`}
                        className="code-editor h-[66vh] w-full resize-none bg-slate-950 p-5 text-[13px] leading-relaxed text-slate-100 focus:outline-none"
                      />
                    </>
                  )}
                </div>
              )}
            </main>
          </div>
        ) : activeView === 'comments' ? (
          <CommentsView
            authStatus={authStatus}
            comments={comments}
            users={commentUsers}
            dbSummary={commentsDbSummary}
            loading={loadingComments}
            includeDeleted={includeDeletedComments}
            onToggleIncludeDeleted={(next) => {
              setIncludeDeletedComments(next);
              void fetchCommentsData({ includeDeletedOverride: next });
            }}
            onOpenPageInBrowser={(pagePath) => {
              setPreviewPage(pagePath);
              setSelectedFile(pagePath);
              setActiveView('preview');
            }}
            onUpdateComment={handleUpdateComment}
            onDeleteComment={handleDeleteComment}
            onLoadHistory={handleLoadCommentHistory}
            onTriggerBackup={handleTriggerSqliteBackup}
            onDownloadBackup={handleDownloadSqliteBackup}
            onRequireAuth={() => setAuthModalOpen(true)}
          />
        ) : activeView === 'archives' ? (
          <ArchivesView
            archives={archives}
            archivesPath={archivesPath}
            authenticated={authStatus.authenticated}
            isAdmin={isAdmin}
            bearerToken={bearerToken}
            onRequireAuth={() => setAuthModalOpen(true)}
            onCreateSnapshot={handleCreateSnapshot}
            onRestoreArchive={handleRestoreArchive}
          />
        ) : activeView === 'access' && isAdmin ? (
          <WhitelistView
            authStatus={authStatus}
            entries={whitelistEntries}
            onRequireAuth={() => setAuthModalOpen(true)}
            onInviteMember={handleInviteWhitelistMember}
            onResetMember2fa={handleResetMember2fa}
            onForcePasswordRotation={handleForcePasswordRotation}
            onUpdateAdmin={handleUpdateAdminWhitelist}
            onStartAdmin2fa={handleStartAdmin2fa}
            onConfirmAdmin2fa={handleConfirmAdmin2fa}
            onDisableAdmin2fa={handleDisableAdmin2fa}
            onRemove={handleRemoveWhitelist}
          />
        ) : isAdmin ? (
          <DeployStackView stackFiles={stackFiles} />
        ) : null}
      </div>

      {/* Modals */}
      <AuthModal
        open={authModalOpen}
        authStatus={authStatus}
        onClose={() => setAuthModalOpen(false)}
        onAuthenticated={handleAuthenticated}
      />
      {isAdmin && (
        <>
          <NewFileModal
            open={newFileModalOpen}
            onClose={() => setNewFileModalOpen(false)}
            onCreate={handleCreateFile}
          />
          <ImportFolderModal
            open={importModalOpen}
            initialItems={droppedImportItems}
            onClose={() => {
              setImportModalOpen(false);
              setDroppedImportItems(undefined);
            }}
            onImport={handleImportFolder}
          />
        </>
      )}
    </div>
  );
}
