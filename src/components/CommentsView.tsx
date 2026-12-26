import React, { useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  Database,
  Download,
  ExternalLink,
  HardDriveDownload,
  History,
  Lock,
  MessageSquare,
  Pencil,
  RotateCcw,
  Search,
  Trash2,
  Users,
} from 'lucide-react';
import type {
  AuthStatus,
  CommentHistoryRecord,
  CommentRecord,
  CommentsDatabaseSummary,
  CommentUserSummary,
} from '../types';

interface CommentsViewProps {
  authStatus: AuthStatus;
  comments: CommentRecord[];
  users: CommentUserSummary[];
  dbSummary: CommentsDatabaseSummary | null;
  loading: boolean;
  includeDeleted: boolean;
  onToggleIncludeDeleted: (next: boolean) => void;
  onOpenPageInBrowser: (pagePath: string) => void;
  onUpdateComment: (id: number, payload: { body?: string; status?: 'active' | 'resolved' }) => Promise<void>;
  onDeleteComment: (id: number) => Promise<void>;
  onLoadHistory: (commentId: number) => Promise<CommentHistoryRecord[]>;
  onTriggerBackup: () => Promise<void>;
  onDownloadBackup: (filename: string) => Promise<void>;
  onRequireAuth: () => void;
}

type StatusFilter = 'all' | 'active' | 'resolved';

function formatDateFr(iso: string | null): string {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat('fr-FR', {
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

function formatAccessLabel(status: CommentRecord['authorAccessStatus']): string {
  switch (status) {
    case 'admin':
      return 'Administrateur';
    case 'active':
      return 'Accès 48h actif';
    case 'expired':
      return 'Mot de passe 48h expiré · historique conservé';
    case 'revoked':
      return 'Accès retiré · historique conservé';
  }
}

function formatHistoryAction(action: CommentHistoryRecord['action']): string {
  switch (action) {
    case 'created':
      return 'Création';
    case 'updated':
      return 'Modification';
    case 'resolved':
      return 'Résolu';
    case 'reopened':
      return 'Rouvert';
    case 'deleted':
      return 'Supprimé (conservé en historique)';
  }
}

export function CommentsView({
  authStatus,
  comments,
  users,
  dbSummary,
  loading,
  includeDeleted,
  onToggleIncludeDeleted,
  onOpenPageInBrowser,
  onUpdateComment,
  onDeleteComment,
  onLoadHistory,
  onTriggerBackup,
  onDownloadBackup,
  onRequireAuth,
}: CommentsViewProps) {
  const [selectedUserKey, setSelectedUserKey] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [selectedPage, setSelectedPage] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editBody, setEditBody] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const [expandedHistoryIds, setExpandedHistoryIds] = useState<Record<number, boolean>>({});
  const [historyCache, setHistoryCache] = useState<Record<number, CommentHistoryRecord[]>>({});
  const [loadingHistoryId, setLoadingHistoryId] = useState<number | null>(null);

  const [runningBackup, setRunningBackup] = useState(false);

  const isAdmin = authStatus.authenticated && authStatus.role === 'admin';

  const commentedPages = useMemo(() => {
    const set = new Set<string>();
    for (const c of comments) set.add(c.pagePath);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [comments]);

  const filteredComments = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return comments.filter((c) => {
      if (selectedUserKey !== 'all' && c.authorKey !== selectedUserKey) return false;
      if (selectedPage !== 'all' && c.pagePath !== selectedPage) return false;
      if (statusFilter === 'active' && c.status !== 'active') return false;
      if (statusFilter === 'resolved' && c.status !== 'resolved') return false;
      if (q) {
        return (
          c.body.toLowerCase().includes(q) ||
          c.selectedText.toLowerCase().includes(q) ||
          c.pagePath.toLowerCase().includes(q) ||
          c.authorLabel.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [comments, selectedUserKey, selectedPage, statusFilter, searchQuery]);

  const handleToggleHistory = async (commentId: number) => {
    const isCurrentlyOpen = Boolean(expandedHistoryIds[commentId]);
    if (isCurrentlyOpen) {
      setExpandedHistoryIds((prev) => ({ ...prev, [commentId]: false }));
      return;
    }
    setExpandedHistoryIds((prev) => ({ ...prev, [commentId]: true }));
    setLoadingHistoryId(commentId);
    try {
      const records = await onLoadHistory(commentId);
      setHistoryCache((prev) => ({ ...prev, [commentId]: records }));
    } finally {
      setLoadingHistoryId(null);
    }
  };

  const handleSaveEdit = async (id: number) => {
    if (!editBody.trim()) return;
    setSavingEdit(true);
    try {
      await onUpdateComment(id, { body: editBody.trim() });
      setEditingId(null);
      setEditBody('');
      if (expandedHistoryIds[id]) {
        const records = await onLoadHistory(id);
        setHistoryCache((prev) => ({ ...prev, [id]: records }));
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const handleManualBackup = async () => {
    setRunningBackup(true);
    try {
      await onTriggerBackup();
    } finally {
      setRunningBackup(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-6">
        <div>
          <p className="font-mono text-xs text-slate-500 tabular-nums">
            Base centralisée SQLite3 · {dbSummary?.totalComments ?? comments.length} commentaire(s) ·{' '}
            {dbSummary?.totalHistoryEvents ?? 0} événement(s) d’historique · {dbSummary?.uniqueUsers ?? users.length}{' '}
            utilisateur(s)
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
            Commentaires centralisés par utilisateur
          </h1>
          <p className="mt-1.5 max-w-2xl text-sm text-slate-600">
            Chaque commentaire survolé dans le navigateur est enregistré dans SQLite3 avec son historique complet,
            conservé même après expiration du mot de passe 48 heures. Les commentaires des autres utilisateurs sont en
            lecture seule.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {!authStatus.authenticated && (
            <button
              type="button"
              onClick={onRequireAuth}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
            >
              Se connecter pour commenter
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenPageInBrowser('index.html')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Annoter dans le navigateur
          </button>
        </div>
      </div>

      {/* Main Split: Users Directory + Centralized Comment Stream */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left Column: Users Index (Centralization by User) */}
        <aside className="lg:col-span-3 space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <Users className="h-4 w-4 text-slate-500" />
                Utilisateurs
              </h2>
              <span className="font-mono text-xs text-slate-500 tabular-nums">{users.length}</span>
            </div>

            <div className="mt-3 space-y-1">
              <button
                type="button"
                onClick={() => setSelectedUserKey('all')}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs transition-colors ${
                  selectedUserKey === 'all'
                    ? 'bg-blue-50 font-semibold text-blue-900'
                    : 'text-slate-700 hover:bg-slate-50'
                }`}
              >
                <span>Tous les utilisateurs</span>
                <span className="font-mono text-[11px] tabular-nums">{comments.length}</span>
              </button>

              {users.map((user) => {
                const isSelected = selectedUserKey === user.authorKey;
                return (
                  <button
                    key={user.authorKey}
                    type="button"
                    onClick={() => setSelectedUserKey(user.authorKey)}
                    className={`w-full rounded-lg px-3 py-2 text-left transition-colors ${
                      isSelected ? 'bg-blue-50 text-blue-900' : 'text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate font-mono text-xs font-medium">{user.authorLabel}</span>
                      <span className="shrink-0 font-mono text-[11px] text-slate-500 tabular-nums">
                        {user.totalComments}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-500">
                      {user.authorAccessStatus === 'expired' || user.authorAccessStatus === 'revoked' ? (
                        <span className="text-amber-700">Accès expiré · historique conservé</span>
                      ) : user.authorAccessStatus === 'admin' ? (
                        <span>Administrateur</span>
                      ) : (
                        <span className="text-emerald-700">Accès 48h actif</span>
                      )}
                    </div>
                  </button>
                );
              })}

              {users.length === 0 && (
                <p className="px-2 py-4 text-center text-xs text-slate-500">
                  Aucun auteur enregistré.
                </p>
              )}
            </div>
          </div>
        </aside>

        {/* Right Column: Filter Bar + Comment List */}
        <div className="lg:col-span-9 space-y-4">
          {/* Controls Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3.5">
            <div className="relative min-w-[200px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Rechercher un commentaire, passage cité, page ou utilisateur..."
                className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:bg-white focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedPage}
                onChange={(e) => setSelectedPage(e.target.value)}
                aria-label="Filtrer par page"
                className="max-w-[210px] rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 font-mono text-xs text-slate-700 focus:border-blue-600 focus:bg-white focus:outline-none"
              >
                <option value="all">Toutes les pages ({commentedPages.length})</option>
                {commentedPages.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-0.5 rounded-lg bg-slate-100 p-1">
                {(['all', 'active', 'resolved'] as StatusFilter[]).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setStatusFilter(st)}
                    className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                      statusFilter === st
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {st === 'all' ? 'Tous' : st === 'active' ? 'Actifs' : 'Résolus'}
                  </button>
                ))}
              </div>

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600 whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={includeDeleted}
                  onChange={(e) => onToggleIncludeDeleted(e.target.checked)}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                Inclure supprimés
              </label>
            </div>
          </div>

          {/* Comment List */}
          {loading ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-28 animate-pulse rounded-xl border border-slate-200 bg-white" />
              ))}
            </div>
          ) : filteredComments.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center">
              <MessageSquare className="mx-auto h-8 w-8 text-slate-300" />
              <h3 className="mt-3 text-sm font-semibold text-slate-900">Aucun commentaire trouvé</h3>
              <p className="mt-1 text-xs text-slate-500">
                Ouvrez l’onglet Navigation, activez « Annoter au survol » ou sélectionnez du texte dans une page pour
                ajouter un commentaire.
              </p>
              <button
                type="button"
                onClick={() => onOpenPageInBrowser('index.html')}
                className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-800"
              >
                Ouvrir le navigateur
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 overflow-hidden rounded-xl border border-slate-200 bg-white">
              {filteredComments.map((comment) => {
                const isEditing = editingId === comment.id;
                const isHistoryOpen = Boolean(expandedHistoryIds[comment.id]);
                const history = historyCache[comment.id] || [];
                return (
                  <article key={comment.id} className="p-4 sm:p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono font-semibold text-slate-900">{comment.authorLabel}</span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span
                            className={
                              comment.authorAccessStatus === 'expired' || comment.authorAccessStatus === 'revoked'
                                ? 'text-amber-700 font-medium'
                                : 'text-slate-500'
                            }
                          >
                            {formatAccessLabel(comment.authorAccessStatus)}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="font-mono text-slate-500 tabular-nums">
                            {formatDateFr(comment.createdAt)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                          <button
                            type="button"
                            onClick={() => onOpenPageInBrowser(comment.pagePath)}
                            className="inline-flex items-center gap-1 font-mono text-blue-700 hover:text-blue-900 hover:underline"
                          >
                            {comment.pagePath}
                            <ExternalLink className="h-3 w-3" />
                          </button>
                          <span aria-hidden="true">·</span>
                          <span>
                            {comment.status === 'deleted'
                              ? 'Supprimé (archive)'
                              : comment.status === 'resolved'
                                ? 'Résolu'
                                : 'Actif'}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 text-xs">
                        {comment.canEdit ? (
                          <span className="font-medium text-blue-700">Votre commentaire</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <Lock className="h-3.5 w-3.5" />
                            Lecture seule
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Quoted Text Anchor */}
                    <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
                      « {comment.selectedText} »
                    </div>

                    {/* Comment Body or Owner Edit Form */}
                    {isEditing ? (
                      <div className="mt-3 space-y-2.5">
                        <textarea
                          value={editBody}
                          onChange={(e) => setEditBody(e.target.value)}
                          rows={3}
                          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                          >
                            Annuler
                          </button>
                          <button
                            type="button"
                            disabled={savingEdit || !editBody.trim()}
                            onClick={() => handleSaveEdit(comment.id)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                          >
                            <Check className="h-3.5 w-3.5" />
                            Enregistrer
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p
                        className={`mt-3 whitespace-pre-wrap text-sm leading-relaxed ${
                          comment.status === 'deleted' ? 'italic text-slate-400 line-through' : 'text-slate-800'
                        }`}
                      >
                        {comment.body}
                      </p>
                    )}

                    {/* Action Bar */}
                    {!isEditing && (
                      <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                        <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                          <button
                            type="button"
                            onClick={() => handleToggleHistory(comment.id)}
                            className="inline-flex items-center gap-1.5 font-medium text-slate-600 hover:text-slate-900"
                          >
                            <History className="h-3.5 w-3.5" />
                            {isHistoryOpen
                              ? 'Masquer l’historique'
                              : `Voir l’historique (${comment.historyCount})`}
                          </button>
                          {comment.passwordExpiresAt && (
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums">
                              <Clock className="h-3 w-3" />
                              Expiration mot de passe : {formatDateFr(comment.passwordExpiresAt)}
                            </span>
                          )}
                        </div>

                        {comment.canEdit && (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(comment.id);
                                setEditBody(comment.body);
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              Modifier
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateComment(comment.id, {
                                  status: comment.status === 'resolved' ? 'active' : 'resolved',
                                })
                              }
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                            >
                              {comment.status === 'resolved' ? (
                                <>
                                  <RotateCcw className="h-3.5 w-3.5" />
                                  Rouvrir
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  Résoudre
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteComment(comment.id)}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-red-600 hover:border-red-200 hover:bg-red-50"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              Supprimer
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Audit History Drawer */}
                    {isHistoryOpen && (
                      <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/80 p-3.5">
                        <h4 className="text-xs font-semibold text-slate-800">
                          Historique des modifications (SQLite3)
                        </h4>
                        {loadingHistoryId === comment.id ? (
                          <p className="mt-2 text-xs text-slate-500">Chargement...</p>
                        ) : history.length === 0 ? (
                          <p className="mt-2 text-xs text-slate-500">Aucun événement enregistré.</p>
                        ) : (
                          <div className="mt-2.5 space-y-2.5">
                            {history.map((item) => (
                              <div
                                key={item.id}
                                className="border-b border-slate-200/80 pb-2.5 text-xs last:border-b-0 last:pb-0"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-medium text-slate-900">
                                    {formatHistoryAction(item.action)} ·{' '}
                                    <span className="font-mono text-slate-700">{item.actorLabel}</span>
                                  </span>
                                  <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                                    {formatDateFr(item.createdAt)}
                                  </span>
                                </div>
                                {item.previousBody && item.action === 'updated' && (
                                  <p className="mt-1 text-[11px] text-slate-500 line-through">
                                    Ancien texte : {item.previousBody}
                                  </p>
                                )}
                                {item.newBody && (
                                  <p className="mt-1 text-slate-700">{item.newBody}</p>
                                )}
                                {item.passwordExpiresAt && (
                                  <p className="mt-1 font-mono text-[11px] text-slate-500 tabular-nums">
                                    Validité du mot de passe au moment de l’action : jusqu’au{' '}
                                    {formatDateFr(item.passwordExpiresAt)}
                                  </p>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* SQLite3 Database & Daily Automated Backups Panel */}
      <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 px-5 py-4">
          <div>
            <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
              <Database className="h-4 w-4 text-blue-700" />
              Base SQLite3 &amp; sauvegardes quotidiennes automatiques
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
              {dbSummary?.databaseFile || 'workspace/.db/comments.sqlite3'} ·{' '}
              {formatSize(dbSummary?.databaseSizeBytes || 0)} · Rétention automatique{' '}
              {dbSummary?.retentionDays ?? 30} jours
            </p>
          </div>

          {isAdmin && (
            <button
              type="button"
              disabled={runningBackup}
              onClick={handleManualBackup}
              className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:opacity-60 whitespace-nowrap"
            >
              <HardDriveDownload className="h-3.5 w-3.5" />
              {runningBackup ? 'Sauvegarde en cours...' : 'Sauvegarder maintenant (SQLite3)'}
            </button>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 font-semibold text-slate-600">
                <th className="px-5 py-2.5">Fichier de sauvegarde</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5 text-right">Commentaires</th>
                <th className="px-4 py-2.5 text-right">Historique</th>
                <th className="px-4 py-2.5 text-right">Taille</th>
                <th className="px-4 py-2.5 text-right">Date de création</th>
                {isAdmin && <th className="px-5 py-2.5 text-right">Export</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {!dbSummary || dbSummary.backups.length === 0 ? (
                <tr>
                  <td colSpan={isAdmin ? 7 : 6} className="px-5 py-6 text-center text-slate-500">
                    Aucune sauvegarde SQLite3 enregistrée pour le moment.
                  </td>
                </tr>
              ) : (
                dbSummary.backups.map((b) => (
                  <tr key={b.filename} className="hover:bg-slate-50/70">
                    <td className="px-5 py-3 font-mono font-medium text-slate-900">{b.filename}</td>
                    <td className="px-4 py-3 text-slate-600">
                      {b.triggerType === 'daily_auto' ? 'Quotidienne automatique' : 'Sauvegarde manuelle'}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-700 tabular-nums">
                      {b.commentCount}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-700 tabular-nums">
                      {b.historyCount}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-500 tabular-nums whitespace-nowrap">
                      {formatSize(b.sizeBytes)}
                    </td>
                    <td className="px-4 py-3 text-right font-mono text-slate-500 tabular-nums whitespace-nowrap">
                      {formatDateFr(b.createdAt)}
                    </td>
                    {isAdmin && (
                      <td className="px-5 py-3 text-right whitespace-nowrap">
                        {b.existsOnDisk ? (
                          <button
                            type="button"
                            onClick={() => onDownloadBackup(b.filename)}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100"
                          >
                            <Download className="h-3.5 w-3.5" />
                            Télécharger
                          </button>
                        ) : (
                          <span className="text-slate-400">Archivé</span>
                        )}
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
