import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  History,
  RefreshCw,
  RotateCcw,
  Terminal,
} from 'lucide-react';
import type { ArchiveManifest, GitDiffResult } from '../types';

interface ArchivesViewProps {
  archives: ArchiveManifest[];
  archivesPath: string;
  authenticated: boolean;
  isAdmin: boolean;
  bearerToken: string;
  onRequireAuth: () => void;
  onCreateSnapshot: (label: string) => Promise<void>;
  onRestoreArchive: (archiveId: string) => Promise<void>;
}

function formatDateFr(iso: string): string {
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      dateStyle: 'short',
      timeStyle: 'medium',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function formatKb(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} Ko`;
}

function renderDiffLineClass(line: string): string {
  if (line.startsWith('diff --git') || line.startsWith('index ') || line.startsWith('--- ') || line.startsWith('+++ ')) {
    return 'font-semibold text-slate-100';
  }
  if (line.startsWith('@@')) {
    return 'bg-sky-950/60 text-sky-300';
  }
  if (line.startsWith('+')) {
    return 'bg-emerald-950/50 text-emerald-300';
  }
  if (line.startsWith('-')) {
    return 'bg-rose-950/50 text-rose-300';
  }
  return 'text-slate-300';
}

export function ArchivesView({
  archives,
  archivesPath,
  authenticated,
  isAdmin,
  bearerToken,
  onRequireAuth,
  onCreateSnapshot,
  onRestoreArchive,
}: ArchivesViewProps) {
  const [commitMessage, setCommitMessage] = useState('');
  const [creating, setCreating] = useState(false);

  // Restore & file inspect state
  const [confirmRestoreId, setConfirmRestoreId] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<string | null>(null);
  const [selectedArchive, setSelectedArchive] = useState<ArchiveManifest | null>(null);
  const [inspectedFile, setInspectedFile] = useState<{ name: string; content: string } | null>(null);
  const [loadingInspect, setLoadingInspect] = useState(false);

  // Interactive git diff console state
  const consoleRef = useRef<HTMLDivElement | null>(null);
  const [diffMode, setDiffMode] = useState<'compare' | 'commit'>('compare');
  const [fromCommit, setFromCommit] = useState<string>('');
  const [toCommit, setToCommit] = useState<string>('HEAD');
  const [diffFileFilter, setDiffFileFilter] = useState<string>('');
  const [diffResult, setDiffResult] = useState<GitDiffResult | null>(null);
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [diffError, setDiffError] = useState('');
  const [copiedDiff, setCopiedDiff] = useState(false);

  useEffect(() => {
    if (archives.length === 0) return;
    const validIds = new Set(archives.map((a) => a.id));
    if (!fromCommit || !validIds.has(fromCommit)) {
      if (archives.length >= 2) {
        setDiffMode('compare');
        setFromCommit(archives[1].id);
        setToCommit(archives[0].id);
      } else {
        setDiffMode('commit');
        setFromCommit(archives[0].id);
        setToCommit('HEAD');
      }
    }
  }, [archives, fromCommit]);

  const availableFiles = useMemo(() => {
    const names = new Set<string>();
    for (const arch of archives) {
      for (const f of arch.files) {
        names.add(f.name);
      }
    }
    return Array.from(names).sort((a, b) => a.localeCompare(b));
  }, [archives]);

  const fetchGitDiff = useCallback(
    async (params: { mode: 'compare' | 'commit'; from: string; to: string; file: string }) => {
      if (!params.from) return;
      setLoadingDiff(true);
      setDiffError('');
      try {
        const qs = new URLSearchParams({
          from: params.from,
          mode: params.mode,
        });
        if (params.mode === 'compare' && params.to) {
          qs.set('to', params.to);
        }
        if (params.file) {
          qs.set('file', params.file);
        }
        const res = await fetch(`/api/git/diff?${qs.toString()}`, {
          credentials: 'include',
          cache: 'no-store',
          headers: bearerToken
            ? { Authorization: `Bearer ${bearerToken}`, 'X-Session-Token': bearerToken }
            : {},
        });
        const data = await res.json();
        if (!res.ok) {
          throw new Error(data.error || 'Impossible de charger git diff.');
        }
        setDiffResult(data as GitDiffResult);
      } catch (err) {
        setDiffError(err instanceof Error ? err.message : 'Erreur git diff.');
        setDiffResult(null);
      } finally {
        setLoadingDiff(false);
      }
    },
    [bearerToken]
  );

  useEffect(() => {
    if (!fromCommit) return;
    fetchGitDiff({ mode: diffMode, from: fromCommit, to: toCommit, file: diffFileFilter });
  }, [diffMode, fromCommit, toCommit, diffFileFilter, fetchGitDiff]);

  const handleManualCommit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authenticated) {
      onRequireAuth();
      return;
    }
    setCreating(true);
    try {
      await onCreateSnapshot(commitMessage.trim() || 'Commit manuel');
      setCommitMessage('');
    } finally {
      setCreating(false);
    }
  };

  const handleConfirmRestore = async (archiveId: string) => {
    if (!authenticated) {
      onRequireAuth();
      return;
    }
    setRestoringId(archiveId);
    try {
      await onRestoreArchive(archiveId);
      setConfirmRestoreId(null);
    } finally {
      setRestoringId(null);
    }
  };

  const handleInspectFile = async (archive: ArchiveManifest, filename: string) => {
    setSelectedArchive(archive);
    setLoadingInspect(true);
    try {
      const encodedFilePath = filename
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/');
      const res = await fetch(
        `/api/archives/${encodeURIComponent(archive.id)}/files/${encodedFilePath}`,
        {
          credentials: 'include',
          cache: 'no-store',
          headers: bearerToken
            ? { Authorization: `Bearer ${bearerToken}`, 'X-Session-Token': bearerToken }
            : {},
        }
      );
      if (res.ok) {
        const data = await res.json();
        setInspectedFile(data);
      }
    } finally {
      setLoadingInspect(false);
    }
  };

  const handleOpenCommitDiff = (commit: ArchiveManifest) => {
    setDiffMode('commit');
    setFromCommit(commit.id);
    setDiffFileFilter('');
    consoleRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleCopyDiff = async () => {
    if (!diffResult) return;
    const text = `$ ${diffResult.command}\n\n${diffResult.diffText || '(Aucune différence)'}`;
    await navigator.clipboard.writeText(text);
    setCopiedDiff(true);
    setTimeout(() => setCopiedDiff(false), 1800);
  };

  const diffLines = useMemo(() => {
    if (!diffResult?.diffText) return [];
    return diffResult.diffText.split('\n');
  }, [diffResult]);

  return (
    <div className="space-y-6">
      {/* Header & Local Commit Action */}
      <div className="flex flex-col gap-4 border-b border-slate-200 pb-6 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="flex flex-wrap items-center gap-2 font-mono text-xs text-slate-500">
            <GitBranch className="h-3.5 w-3.5 text-slate-400" />
            <span>{archivesPath || 'git local · branche main'}</span>
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            Historique Git &amp; console git diff
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-slate-600">
            Chaque modification de fichier enregistre automatiquement un <code className="font-mono text-xs">git commit</code>{' '}
            local sans validation distante. Comparez les versions ci-dessous directement dans la console{' '}
            <code className="font-mono text-xs">git diff</code>.
          </p>
        </div>

        {isAdmin && (
          <form onSubmit={handleManualCommit} className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <input
              type="text"
              value={commitMessage}
              onChange={(e) => setCommitMessage(e.target.value)}
              placeholder="Message de commit..."
              className="w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20 sm:w-60"
            />
            <button
              type="submit"
              disabled={creating}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
            >
              <GitCommitHorizontal className="h-4 w-4" />
              {creating ? 'Commit...' : 'Créer un commit'}
            </button>
          </form>
        )}
      </div>

      {/* Interactive git diff Console Window */}
      <section
        ref={consoleRef}
        className="overflow-hidden rounded-xl border border-slate-200 bg-white"
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-3">
          <div className="flex items-center gap-2">
            <Terminal className="h-4 w-4 text-slate-700" />
            <h2 className="text-sm font-semibold text-slate-900">Console git diff</h2>
            <span className="hidden text-xs text-slate-500 sm:inline">
              · Comparaison directe des versions Git
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg bg-slate-200/70 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => setDiffMode('compare')}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  diffMode === 'compare'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Comparer deux commits
              </button>
              <button
                type="button"
                onClick={() => setDiffMode('commit')}
                className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                  diffMode === 'commit'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Modifications du commit
              </button>
            </div>

            <button
              type="button"
              onClick={() =>
                fetchGitDiff({ mode: diffMode, from: fromCommit, to: toCommit, file: diffFileFilter })
              }
              disabled={loadingDiff || !fromCommit}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingDiff ? 'animate-spin' : ''}`} />
              Actualiser
            </button>

            <button
              type="button"
              onClick={handleCopyDiff}
              disabled={!diffResult}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-50"
            >
              {copiedDiff ? (
                <>
                  <Check className="h-3.5 w-3.5 text-emerald-600" />
                  Copié
                </>
              ) : (
                <>
                  <Copy className="h-3.5 w-3.5" />
                  Copier
                </>
              )}
            </button>
          </div>
        </div>

        {/* Commit & File Selectors */}
        <div className="grid grid-cols-1 gap-3 border-b border-slate-200 bg-white px-4 py-3 md:grid-cols-12">
          <div className={diffMode === 'compare' ? 'md:col-span-4' : 'md:col-span-7'}>
            <label htmlFor="diff-from" className="block text-[11px] font-medium text-slate-500">
              {diffMode === 'compare' ? 'Commit source (avant)' : 'Commit à analyser'}
            </label>
            <select
              id="diff-from"
              value={fromCommit}
              onChange={(e) => setFromCommit(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
            >
              {archives.map((arch) => (
                <option key={arch.id} value={arch.id}>
                  v{String(arch.versionNumber).padStart(3, '0')} · {arch.shortHash || arch.id.slice(0, 7)} — {arch.label}
                </option>
              ))}
            </select>
          </div>

          {diffMode === 'compare' && (
            <div className="md:col-span-4">
              <label htmlFor="diff-to" className="block text-[11px] font-medium text-slate-500">
                Commit cible (après)
              </label>
              <select
                id="diff-to"
                value={toCommit}
                onChange={(e) => setToCommit(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
              >
                <option value="HEAD">HEAD (version active)</option>
                {archives.map((arch) => (
                  <option key={arch.id} value={arch.id}>
                    v{String(arch.versionNumber).padStart(3, '0')} · {arch.shortHash || arch.id.slice(0, 7)} — {arch.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className={diffMode === 'compare' ? 'md:col-span-4' : 'md:col-span-5'}>
            <label htmlFor="diff-file" className="block text-[11px] font-medium text-slate-500">
              Filtrer sur un fichier (optionnel)
            </label>
            <select
              id="diff-file"
              value={diffFileFilter}
              onChange={(e) => setDiffFileFilter(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-600 focus:bg-white focus:outline-none"
            >
              <option value="">Tous les fichiers du dépôt</option>
              {availableFiles.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Dark Console Output */}
        <div className="bg-slate-950 text-slate-100">
          <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/90 px-4 py-2 font-mono text-xs">
            <span className="truncate text-emerald-400">
              $ {diffResult?.command || 'git diff'}
            </span>
            <span className="ml-4 shrink-0 text-slate-500 tabular-nums">
              {diffLines.length} ligne(s)
            </span>
          </div>

          {diffResult?.statSummary && diffResult.statSummary.trim() && (
            <pre className="overflow-x-auto border-b border-slate-800/80 bg-slate-900/40 px-4 py-2.5 font-mono text-[11px] leading-relaxed text-slate-400">
              {diffResult.statSummary.trimEnd()}
            </pre>
          )}

          <div className="max-h-[420px] overflow-auto p-4 font-mono text-xs leading-relaxed">
            {loadingDiff ? (
              <p className="text-slate-400">Exécution de git diff...</p>
            ) : diffError ? (
              <p className="text-rose-400">{diffError}</p>
            ) : diffLines.length === 0 || (diffLines.length === 1 && diffLines[0] === '') ? (
              <p className="text-slate-400">
                Aucune différence détectée pour cette sélection. Modifiez un fichier ou sélectionnez deux commits distincts.
              </p>
            ) : (
              <div className="min-w-max">
                {diffLines.map((line, index) => (
                  <div
                    key={index}
                    className={`whitespace-pre px-2 py-0.5 ${renderDiffLineClass(line)}`}
                  >
                    {line || ' '}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Git Commit History Table */}
      {archives.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
          <History className="mx-auto h-8 w-8 text-slate-400" />
          <h2 className="mt-3 text-base font-semibold text-slate-900">Aucun commit Git enregistré</h2>
          <p className="mt-1 text-sm text-slate-500">
            Modifiez un fichier ou créez votre premier commit pour initialiser l’historique Git.
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <th className="px-4 py-3">Commit</th>
                  <th className="px-4 py-3">Message</th>
                  <th className="px-4 py-3">Auteur</th>
                  <th className="px-4 py-3 text-right">Fichiers</th>
                  <th className="px-4 py-3 text-right">Taille</th>
                  <th className="px-4 py-3 text-right">Date</th>
                  <th className="px-4 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {archives.map((arch, idx) => {
                  const isSelected = selectedArchive?.id === arch.id;
                  const isConfirming = confirmRestoreId === arch.id;
                  const hashLabel = arch.shortHash || arch.id.slice(0, 7);
                  return (
                    <tr
                      key={arch.id}
                      className={`transition-colors ${isSelected ? 'bg-blue-50/50' : 'hover:bg-slate-50/80'}`}
                    >
                      <td className="px-4 py-3.5 font-mono text-xs whitespace-nowrap tabular-nums">
                        <div className="font-semibold text-slate-900">
                          v{String(arch.versionNumber).padStart(3, '0')} · {hashLabel}
                        </div>
                        {idx === 0 && (
                          <div className="mt-0.5 text-[11px] font-medium text-blue-700">HEAD · main</div>
                        )}
                      </td>
                      <td className="px-4 py-3.5">
                        <div className="font-medium text-slate-900">{arch.label}</div>
                        <div className="mt-0.5 font-mono text-xs text-slate-500">{arch.parentPath}</div>
                      </td>
                      <td className="px-4 py-3.5 text-xs text-slate-600 whitespace-nowrap">{arch.author}</td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs text-slate-700 tabular-nums">
                        {arch.fileCount}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                        {formatKb(arch.totalBytes)}
                      </td>
                      <td className="px-4 py-3.5 text-right font-mono text-xs text-slate-500 tabular-nums whitespace-nowrap">
                        {formatDateFr(arch.createdAt)}
                      </td>
                      <td className="px-4 py-3.5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => handleOpenCommitDiff(arch)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
                          >
                            <Terminal className="h-3.5 w-3.5" />
                            git diff
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              setSelectedArchive(arch);
                              if (arch.files[0]) {
                                handleInspectFile(arch, arch.files[0].name);
                              }
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            Fichiers
                          </button>

                          {isAdmin &&
                            (isConfirming ? (
                              <div className="inline-flex items-center gap-1.5">
                                <button
                                  type="button"
                                  disabled={restoringId === arch.id}
                                  onClick={() => handleConfirmRestore(arch.id)}
                                  className="rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-60"
                                >
                                  {restoringId === arch.id ? 'Restauration...' : 'Confirmer'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmRestoreId(null)}
                                  className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-600 hover:bg-slate-100"
                                >
                                  Annuler
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  if (!authenticated) {
                                    onRequireAuth();
                                    return;
                                  }
                                  setConfirmRestoreId(arch.id);
                                }}
                                className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-800 transition-colors hover:bg-blue-100"
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                Restaurer
                              </button>
                            ))}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Commit Files Browser */}
      {selectedArchive && (
        <div className="rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-100 pb-4">
            <div className="flex items-center gap-2.5">
              <FolderGit2 className="h-4 w-4 text-slate-500" />
              <h2 className="text-base font-semibold text-slate-900">
                Fichiers du commit v{String(selectedArchive.versionNumber).padStart(3, '0')} (
                <span className="font-mono">{selectedArchive.shortHash || selectedArchive.id.slice(0, 7)}</span>)
              </h2>
              <span className="text-xs text-slate-500">· {selectedArchive.label}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setSelectedArchive(null);
                setInspectedFile(null);
              }}
              className="text-xs font-medium text-slate-500 hover:text-slate-900"
            >
              Fermer l’aperçu
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="space-y-1 lg:col-span-3">
              {selectedArchive.files.map((f) => (
                <button
                  key={f.name}
                  type="button"
                  onClick={() => handleInspectFile(selectedArchive, f.name)}
                  className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                    inspectedFile?.name === f.name
                      ? 'bg-blue-50 font-semibold text-blue-800'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span className="truncate font-mono">{f.name}</span>
                  <span className="ml-2 shrink-0 font-mono text-slate-400 tabular-nums">
                    {formatKb(f.sizeBytes)}
                  </span>
                </button>
              ))}
            </div>

            <div className="lg:col-span-9">
              {loadingInspect ? (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-6 font-mono text-xs text-slate-500">
                  Chargement via git show...
                </div>
              ) : inspectedFile ? (
                <div className="overflow-hidden rounded-lg border border-slate-200">
                  <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
                    <span className="font-mono font-medium text-slate-900">
                      git show {(selectedArchive.shortHash || selectedArchive.id.slice(0, 7))}:{inspectedFile.name}
                    </span>
                    <span>Lecture seule</span>
                  </div>
                  <pre className="max-h-80 overflow-auto bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100">
                    {inspectedFile.content}
                  </pre>
                </div>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
