import React, { useEffect, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Clock,
  History,
  Lock,
  MessageSquarePlus,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type { AuthStatus, CommentHistoryRecord, CommentRecord } from '../types';

export interface HoverCommentsState {
  pagePath: string;
  selectedText: string;
  commentIds: number[];
  x: number;
  y: number;
}

export interface PendingCommentTarget {
  pagePath: string;
  selectedText: string;
  contextPrefix: string;
  contextSuffix: string;
  occurrenceIndex: number;
  x: number;
  y: number;
  mode: 'prompt' | 'compose';
}

const STYLE_ATTR = 'data-modelisation-comment-style';
const MARK_ATTR = 'data-modelisation-comment';
const HOVER_CANDIDATE_ATTR = 'data-modelisation-hover-candidate';
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'SVG', 'CANVAS']);
const HOVER_TEXT_TAGS = new Set([
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'LI',
  'TD',
  'TH',
  'SPAN',
  'A',
  'BLOCKQUOTE',
  'DT',
  'DD',
  'FIGCAPTION',
  'CAPTION',
  'LABEL',
  'STRONG',
  'EM',
  'B',
  'I',
  'DIV',
]);

function ensureIframeStyles(doc: Document): void {
  if (!doc.head || doc.head.querySelector(`style[${STYLE_ATTR}="1"]`)) return;
  const style = doc.createElement('style');
  style.setAttribute(STYLE_ATTR, '1');
  style.textContent = `
    mark[${MARK_ATTR}="1"] {
      background: rgba(251, 191, 36, 0.34);
      border-bottom: 2px solid #d97706;
      border-radius: 2px;
      padding: 0 1px;
      color: inherit;
      cursor: pointer;
      transition: background-color 140ms ease;
    }
    mark[${MARK_ATTR}="1"]:hover {
      background: rgba(245, 158, 11, 0.52);
    }
    mark[${MARK_ATTR}="1"][data-resolved="1"] {
      background: rgba(16, 185, 129, 0.16);
      border-bottom: 1.5px dashed #059669;
    }
    [${HOVER_CANDIDATE_ATTR}="1"] {
      outline: 1.5px dashed #2563eb !important;
      outline-offset: 2px;
      background-color: rgba(37, 99, 235, 0.08) !important;
      border-radius: 3px;
      cursor: pointer !important;
    }
  `;
  doc.head.appendChild(style);
}

function unwrapExistingHighlights(doc: Document): void {
  const marks = Array.from(doc.querySelectorAll(`mark[${MARK_ATTR}="1"]`));
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
    parent.normalize();
  }
}

function collectTextNodes(doc: Document): Text[] {
  if (!doc.body) return [];
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node: Node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (SKIP_TAGS.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
      if (parent.closest(`mark[${MARK_ATTR}="1"]`)) return NodeFilter.FILTER_REJECT;
      if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_SKIP;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  const nodes: Text[] = [];
  let current = walker.nextNode();
  while (current) {
    nodes.push(current as Text);
    current = walker.nextNode();
  }
  return nodes;
}

export function applyCommentHighlightsToDocument(
  doc: Document | null | undefined,
  pageComments: CommentRecord[]
): void {
  if (!doc || !doc.body) return;
  try {
    ensureIframeStyles(doc);
    unwrapExistingHighlights(doc);

    const visibleComments = pageComments.filter((c) => c.status !== 'deleted' && c.selectedText.trim().length > 0);
    if (visibleComments.length === 0) return;

    // Group comments sharing the exact same selectedText + occurrenceIndex
    const groups = new Map<
      string,
      { selectedText: string; occurrenceIndex: number; comments: CommentRecord[] }
    >();
    for (const c of visibleComments) {
      const key = `${c.selectedText.trim()}::${c.occurrenceIndex}`;
      const existing = groups.get(key);
      if (existing) {
        existing.comments.push(c);
      } else {
        groups.set(key, {
          selectedText: c.selectedText.trim(),
          occurrenceIndex: c.occurrenceIndex || 0,
          comments: [c],
        });
      }
    }

    for (const group of groups.values()) {
      const needle = group.selectedText;
      const needleLower = needle.toLowerCase();
      const textNodes = collectTextNodes(doc);
      let seenCount = 0;
      let matchedNode: Text | null = null;
      let matchedIndex = -1;

      // Fallback first match if exact occurrenceIndex isn't found
      let firstMatchNode: Text | null = null;
      let firstMatchIndex = -1;

      for (const node of textNodes) {
        const text = node.nodeValue || '';
        const lower = text.toLowerCase();
        let searchFrom = 0;
        while (searchFrom < lower.length) {
          const idx = lower.indexOf(needleLower, searchFrom);
          if (idx === -1) break;
          if (!firstMatchNode) {
            firstMatchNode = node;
            firstMatchIndex = idx;
          }
          if (seenCount === group.occurrenceIndex) {
            matchedNode = node;
            matchedIndex = idx;
            break;
          }
          seenCount++;
          searchFrom = idx + Math.max(1, needleLower.length);
        }
        if (matchedNode) break;
      }

      const targetNode = matchedNode || firstMatchNode;
      const startIdx = matchedNode ? matchedIndex : firstMatchIndex;
      if (!targetNode || startIdx < 0) continue;

      try {
        const middle = startIdx > 0 ? targetNode.splitText(startIdx) : targetNode;
        if (needle.length < (middle.nodeValue?.length || 0)) {
          middle.splitText(needle.length);
        }
        const mark = doc.createElement('mark');
        mark.setAttribute(MARK_ATTR, '1');
        mark.setAttribute(
          'data-comment-ids',
          group.comments.map((c) => String(c.id)).join(',')
        );
        mark.setAttribute('data-selected-text', group.selectedText);
        const allResolved = group.comments.every((c) => c.status === 'resolved');
        if (allResolved) {
          mark.setAttribute('data-resolved', '1');
        }
        mark.setAttribute(
          'title',
          `${group.comments.length} commentaire(s) — survolez pour lire`
        );
        middle.parentNode?.insertBefore(mark, middle);
        mark.appendChild(middle);
      } catch {
        // Skip nodes that cannot be cleanly split
      }
    }
  } catch {
    // Ignore cross-origin or detached iframe errors
  }
}

function getDirectReadableText(el: Element): string {
  if (SKIP_TAGS.has(el.tagName)) return '';
  if (!HOVER_TEXT_TAGS.has(el.tagName)) return '';
  // For generic DIV, only allow leaf-ish blocks with concise text so we don't highlight entire page wrappers
  if (el.tagName === 'DIV') {
    const hasBlockChild = Array.from(el.children).some((child) =>
      ['DIV', 'SECTION', 'TABLE', 'UL', 'OL', 'MAIN', 'ARTICLE', 'HEADER', 'FOOTER'].includes(child.tagName)
    );
    if (hasBlockChild) return '';
  }
  const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
  if (text.length < 2 || text.length > 320) return '';
  return text;
}

function countOccurrencesBefore(doc: Document, needle: string, targetNode: Node | null): number {
  if (!doc.body || !targetNode) return 0;
  const textNodes = collectTextNodes(doc);
  const needleLower = needle.toLowerCase();
  let count = 0;
  for (const node of textNodes) {
    if (node === targetNode || targetNode.contains(node)) {
      break;
    }
    const lower = (node.nodeValue || '').toLowerCase();
    let from = 0;
    while (from < lower.length) {
      const idx = lower.indexOf(needleLower, from);
      if (idx === -1) break;
      count++;
      from = idx + Math.max(1, needleLower.length);
    }
  }
  return count;
}

export function attachCommentInteractionListeners(params: {
  doc: Document | null | undefined;
  iframeEl: HTMLIFrameElement | null;
  pagePath: string;
  getHoverAnnotateEnabled: () => boolean;
  onHoverMarkEnter: (state: HoverCommentsState) => void;
  onHoverMarkLeave: () => void;
  onHoverTextCandidate: (target: PendingCommentTarget | null) => void;
  onSelectText: (target: PendingCommentTarget) => void;
  onClickHoverCandidate: (target: PendingCommentTarget) => void;
}): void {
  const { doc, iframeEl, pagePath } = params;
  if (!doc || !doc.body || !iframeEl) return;

  const markedDoc = doc as Document & { __modelisationCommentBound?: boolean };
  if (markedDoc.__modelisationCommentBound) return;
  markedDoc.__modelisationCommentBound = true;

  let activeHoverEl: Element | null = null;

  const clearHoverEl = () => {
    if (activeHoverEl) {
      activeHoverEl.removeAttribute(HOVER_CANDIDATE_ATTR);
      activeHoverEl = null;
    }
  };

  const toViewportCoords = (rect: DOMRect): { x: number; y: number } => {
    let offsetX = 0;
    let offsetY = 0;
    let win: Window | null = doc.defaultView;
    try {
      while (win && win !== window && win.frameElement) {
        const frameRect = win.frameElement.getBoundingClientRect();
        offsetX += frameRect.left;
        offsetY += frameRect.top;
        win = win.parent;
      }
    } catch {
      const frameRect = iframeEl.getBoundingClientRect();
      offsetX = frameRect.left;
      offsetY = frameRect.top;
    }
    return {
      x: offsetX + rect.left,
      y: offsetY + rect.bottom + 6,
    };
  };

  doc.addEventListener('mouseover', (event: MouseEvent) => {
    const target = event.target as Element | null;
    if (!target) return;

    // 1) Hover over existing highlighted comment mark (ALWAYS active)
    const mark = target.closest?.(`mark[${MARK_ATTR}="1"]`) as HTMLElement | null;
    if (mark) {
      clearHoverEl();
      const rawIds = mark.getAttribute('data-comment-ids') || '';
      const ids = rawIds
        .split(',')
        .map((v) => Number(v))
        .filter((n) => Number.isInteger(n) && n > 0);
      if (ids.length > 0) {
        const coords = toViewportCoords(mark.getBoundingClientRect());
        params.onHoverMarkEnter({
          pagePath,
          selectedText: mark.getAttribute('data-selected-text') || mark.textContent || '',
          commentIds: ids,
          x: coords.x,
          y: coords.y,
        });
      }
      return;
    }

    // 2) Hover-to-comment mode: outline readable text element under cursor
    if (!params.getHoverAnnotateEnabled()) {
      clearHoverEl();
      return;
    }

    let candidate: Element | null = target;
    while (candidate && candidate !== doc.body) {
      if (getDirectReadableText(candidate)) break;
      candidate = candidate.parentElement;
    }
    if (!candidate || candidate === doc.body) {
      clearHoverEl();
      params.onHoverTextCandidate(null);
      return;
    }

    if (activeHoverEl !== candidate) {
      clearHoverEl();
      activeHoverEl = candidate;
      activeHoverEl.setAttribute(HOVER_CANDIDATE_ATTR, '1');
      const text = getDirectReadableText(candidate);
      const coords = toViewportCoords(candidate.getBoundingClientRect());
      params.onHoverTextCandidate({
        pagePath,
        selectedText: text,
        contextPrefix: '',
        contextSuffix: '',
        occurrenceIndex: countOccurrencesBefore(doc, text, candidate),
        x: coords.x,
        y: coords.y,
        mode: 'prompt',
      });
    }
  });

  doc.addEventListener('mouseout', (event: MouseEvent) => {
    const target = event.target as Element | null;
    const related = event.relatedTarget as Element | null;
    const leavingMark = target?.closest?.(`mark[${MARK_ATTR}="1"]`);
    if (leavingMark && (!related || !leavingMark.contains(related))) {
      params.onHoverMarkLeave();
    }
    if (activeHoverEl && (!related || !activeHoverEl.contains(related))) {
      clearHoverEl();
      params.onHoverTextCandidate(null);
    }
  });

  // Clicking a hovered text block while Hover-to-Comment mode is enabled opens composer directly
  doc.addEventListener(
    'click',
    (event: MouseEvent) => {
      if (!params.getHoverAnnotateEnabled()) return;
      const target = event.target as Element | null;
      if (!target) return;
      const existingMark = target.closest?.(`mark[${MARK_ATTR}="1"]`) as HTMLElement | null;
      if (existingMark) return;

      const candidate = activeHoverEl || target;
      const text = getDirectReadableText(candidate);
      if (!text) return;

      event.preventDefault();
      event.stopPropagation();
      const coords = toViewportCoords(candidate.getBoundingClientRect());
      params.onClickHoverCandidate({
        pagePath,
        selectedText: text,
        contextPrefix: '',
        contextSuffix: '',
        occurrenceIndex: countOccurrencesBefore(doc, text, candidate),
        x: coords.x,
        y: coords.y,
        mode: 'compose',
      });
    },
    true
  );

  // Selecting text with the mouse always offers quick commenting
  doc.addEventListener('mouseup', () => {
    try {
      const sel = doc.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
      const text = sel.toString().replace(/\s+/g, ' ').trim();
      if (text.length < 2 || text.length > 480) return;

      const range = sel.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;

      const fullContainerText = (range.commonAncestorContainer.textContent || '').replace(/\s+/g, ' ');
      const pos = fullContainerText.indexOf(text);
      const contextPrefix = pos > 0 ? fullContainerText.slice(Math.max(0, pos - 60), pos).trim() : '';
      const contextSuffix =
        pos >= 0 ? fullContainerText.slice(pos + text.length, pos + text.length + 60).trim() : '';

      const coords = toViewportCoords(rect);
      params.onSelectText({
        pagePath,
        selectedText: text,
        contextPrefix,
        contextSuffix,
        occurrenceIndex: countOccurrencesBefore(doc, text, range.startContainer),
        x: coords.x,
        y: coords.y,
        mode: 'prompt',
      });
    } catch {
      // Ignore selection read errors
    }
  });
}

function formatDateShort(iso: string | null): string {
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

function formatAccessNote(comment: CommentRecord): string {
  if (comment.authorAccessStatus === 'admin') return 'Administrateur';
  if (comment.authorAccessStatus === 'expired') return 'Mot de passe 48h expiré · historique conservé';
  if (comment.authorAccessStatus === 'revoked') return 'Accès expiré · historique conservé';
  return 'Accès 48h actif';
}

function formatHistoryAction(action: CommentHistoryRecord['action']): string {
  switch (action) {
    case 'created':
      return 'Création';
    case 'updated':
      return 'Modification';
    case 'resolved':
      return 'Marqué résolu';
    case 'reopened':
      return 'Rouvert';
    case 'deleted':
      return 'Supprimé (archivé)';
  }
}

interface CommentHoverOverlayProps {
  authStatus: AuthStatus;
  hoverState: HoverCommentsState | null;
  pendingTarget: PendingCommentTarget | null;
  allComments: CommentRecord[];
  onKeepHoverOpen: () => void;
  onScheduleHoverClose: () => void;
  onCloseAll: () => void;
  onStartComposeFromPrompt: () => void;
  onStartComposeFromHover: (hover: HoverCommentsState) => void;
  onRequireAuth: () => void;
  onCreateComment: (payload: {
    pagePath: string;
    selectedText: string;
    contextPrefix: string;
    contextSuffix: string;
    occurrenceIndex: number;
    body: string;
  }) => Promise<CommentRecord | null>;
  onUpdateComment: (id: number, payload: { body?: string; status?: 'active' | 'resolved' }) => Promise<void>;
  onDeleteComment: (id: number) => Promise<void>;
  onLoadHistory: (commentId: number) => Promise<CommentHistoryRecord[]>;
}

function clampPosition(x: number, y: number, width: number, estimatedHeight: number): { left: number; top: number } {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
  const left = Math.max(12, Math.min(x, vw - width - 16));
  const top = y + estimatedHeight > vh - 12 ? Math.max(12, y - estimatedHeight - 28) : Math.max(12, y);
  return { left, top };
}

export function CommentHoverOverlay({
  authStatus,
  hoverState,
  pendingTarget,
  allComments,
  onKeepHoverOpen,
  onScheduleHoverClose,
  onCloseAll,
  onStartComposeFromPrompt,
  onStartComposeFromHover,
  onRequireAuth,
  onCreateComment,
  onUpdateComment,
  onDeleteComment,
  onLoadHistory,
}: CommentHoverOverlayProps) {
  const [draftBody, setDraftBody] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [editBody, setEditBody] = useState('');

  const [expandedHistoryId, setExpandedHistoryId] = useState<number | null>(null);
  const [historyItems, setHistoryItems] = useState<CommentHistoryRecord[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  useEffect(() => {
    setDraftBody('');
    setEditingId(null);
    setExpandedHistoryId(null);
  }, [pendingTarget?.selectedText, pendingTarget?.mode]);

  const hoveredComments = hoverState
    ? allComments.filter((c) => hoverState.commentIds.includes(c.id) && c.status !== 'deleted')
    : [];

  const handleToggleHistory = async (commentId: number) => {
    if (expandedHistoryId === commentId) {
      setExpandedHistoryId(null);
      return;
    }
    setExpandedHistoryId(commentId);
    setLoadingHistory(true);
    try {
      const items = await onLoadHistory(commentId);
      setHistoryItems(items);
    } finally {
      setLoadingHistory(false);
    }
  };

  const handleSubmitNew = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingTarget || !draftBody.trim()) return;
    setSubmitting(true);
    try {
      const created = await onCreateComment({
        pagePath: pendingTarget.pagePath,
        selectedText: pendingTarget.selectedText,
        contextPrefix: pendingTarget.contextPrefix,
        contextSuffix: pendingTarget.contextSuffix,
        occurrenceIndex: pendingTarget.occurrenceIndex,
        body: draftBody.trim(),
      });
      if (created) {
        setDraftBody('');
        onCloseAll();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async (id: number) => {
    if (!editBody.trim()) return;
    setSubmitting(true);
    try {
      await onUpdateComment(id, { body: editBody.trim() });
      setEditingId(null);
      setEditBody('');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      {/* 1. Floating Hover Popover for Existing Commented Text */}
      {hoverState && hoveredComments.length > 0 && !pendingTarget && (() => {
        const pos = clampPosition(hoverState.x, hoverState.y, 380, 320);
        return (
          <div
            onMouseEnter={onKeepHoverOpen}
            onMouseLeave={onScheduleHoverClose}
            style={{ left: `${pos.left}px`, top: `${pos.top}px`, width: '380px' }}
            className="fixed z-50 rounded-xl border border-slate-200 bg-white shadow-xl"
            role="dialog"
            aria-label="Commentaires sur le texte survolé"
          >
            <div className="flex items-start justify-between gap-2 border-b border-slate-100 bg-slate-50/90 px-3.5 py-2.5 rounded-t-xl">
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-slate-500">
                  {hoveredComments.length} commentaire(s) · {hoverState.pagePath}
                </div>
                <p className="mt-0.5 truncate text-xs font-medium text-slate-900">
                  « {hoverState.selectedText} »
                </p>
              </div>
              <button
                type="button"
                onClick={onCloseAll}
                aria-label="Fermer"
                className="rounded p-1 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="max-h-[300px] divide-y divide-slate-100 overflow-y-auto px-3.5 py-1">
              {hoveredComments.map((comment) => {
                const isEditing = editingId === comment.id;
                const isHistoryOpen = expandedHistoryId === comment.id;
                return (
                  <div key={comment.id} className="py-2.5 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div className="flex flex-wrap items-center gap-1.5 text-slate-600">
                        <span className="font-semibold text-slate-900">{comment.authorLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums text-slate-500">
                          {formatDateShort(comment.updatedAt)}
                        </span>
                      </div>
                      <span className="text-[11px] font-medium text-slate-500">
                        {comment.canEdit ? (
                          comment.status === 'resolved' ? 'Résolu' : 'Votre commentaire'
                        ) : (
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <Lock className="h-3 w-3" />
                            Lecture seule
                          </span>
                        )}
                      </span>
                    </div>

                    <div className="text-[11px] text-slate-500">
                      {formatAccessNote(comment)}
                      {comment.status === 'resolved' && ' · Résolu'}
                    </div>

                    {isEditing ? (
                      <div className="space-y-2 pt-1">
                        <textarea
                          value={editBody}
                          onChange={(e) => setEditBody(e.target.value)}
                          rows={3}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-600 focus:outline-none"
                        />
                        <div className="flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => setEditingId(null)}
                            className="rounded-md border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:bg-slate-50"
                          >
                            Annuler
                          </button>
                          <button
                            type="button"
                            disabled={submitting || !editBody.trim()}
                            onClick={() => handleSaveEdit(comment.id)}
                            className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                          >
                            <Check className="h-3 w-3" />
                            Enregistrer
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="whitespace-pre-wrap text-xs leading-relaxed text-slate-800">
                        {comment.body}
                      </p>
                    )}

                    {/* Action row: History for everyone, Edit/Resolve/Delete strictly for owner */}
                    {!isEditing && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => handleToggleHistory(comment.id)}
                          className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800"
                        >
                          <History className="h-3 w-3" />
                          Historique ({comment.historyCount})
                        </button>

                        {comment.canEdit && (
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(comment.id);
                                setEditBody(comment.body);
                              }}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                            >
                              <Pencil className="h-3 w-3" />
                              Modifier
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateComment(comment.id, {
                                  status: comment.status === 'resolved' ? 'active' : 'resolved',
                                })
                              }
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                            >
                              {comment.status === 'resolved' ? (
                                <>
                                  <RotateCcw className="h-3 w-3" />
                                  Rouvrir
                                </>
                              ) : (
                                <>
                                  <CheckCircle2 className="h-3 w-3" />
                                  Résoudre
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteComment(comment.id)}
                              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-red-600 hover:bg-red-50"
                            >
                              <Trash2 className="h-3 w-3" />
                              Supprimer
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Inline History Timeline */}
                    {isHistoryOpen && (
                      <div className="mt-2 rounded-lg border border-slate-100 bg-slate-50 p-2.5 text-[11px]">
                        {loadingHistory ? (
                          <p className="text-slate-500">Chargement de l’historique...</p>
                        ) : historyItems.length === 0 ? (
                          <p className="text-slate-500">Aucun événement enregistré.</p>
                        ) : (
                          <ul className="space-y-1.5">
                            {historyItems.map((h) => (
                              <li key={h.id} className="border-b border-slate-200/70 pb-1.5 last:border-b-0 last:pb-0">
                                <div className="flex items-center justify-between gap-2 text-slate-700">
                                  <span className="font-medium">
                                    {formatHistoryAction(h.action)} · {h.actorLabel}
                                  </span>
                                  <span className="font-mono text-[10px] text-slate-500 tabular-nums">
                                    {formatDateShort(h.createdAt)}
                                  </span>
                                </div>
                                {h.passwordExpiresAt && (
                                  <div className="mt-0.5 flex items-center gap-1 text-[10px] text-slate-500 tabular-nums">
                                    <Clock className="h-2.5 w-2.5" />
                                    Expiration accès lors de l’action : {formatDateShort(h.passwordExpiresAt)}
                                  </div>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-between gap-2 border-t border-slate-100 bg-slate-50/70 px-3.5 py-2 rounded-b-xl">
              <span className="text-[11px] text-slate-500">
                Stocké dans SQLite3 · historique permanent
              </span>
              <button
                type="button"
                onClick={() => {
                  if (!authStatus.authenticated) {
                    onRequireAuth();
                    return;
                  }
                  onStartComposeFromHover(hoverState);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-2.5 py-1.5 text-[11px] font-medium text-white hover:bg-blue-800 whitespace-nowrap"
              >
                <MessageSquarePlus className="h-3.5 w-3.5" />
                Ajouter un commentaire
              </button>
            </div>
          </div>
        );
      })()}

      {/* 2. Quick Floating Prompt on Hover Candidate or Text Selection */}
      {pendingTarget && pendingTarget.mode === 'prompt' && (() => {
        const pos = clampPosition(pendingTarget.x, pendingTarget.y, 260, 68);
        return (
          <div
            onMouseEnter={onKeepHoverOpen}
            style={{ left: `${pos.left}px`, top: `${pos.top}px` }}
            className="fixed z-50 flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 shadow-lg"
          >
            <button
              type="button"
              onClick={() => {
                if (!authStatus.authenticated) {
                  onRequireAuth();
                  return;
                }
                onStartComposeFromPrompt();
              }}
              className="inline-flex items-center gap-1.5 rounded-md bg-blue-700 px-2.5 py-1 text-xs font-medium text-white hover:bg-blue-800 whitespace-nowrap"
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              Commenter ce texte
            </button>
            <button
              type="button"
              onClick={onCloseAll}
              aria-label="Fermer"
              className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        );
      })()}

      {/* 3. Inline Comment Composer anchored to Hovered / Selected Text */}
      {pendingTarget && pendingTarget.mode === 'compose' && (() => {
        const pos = clampPosition(pendingTarget.x, pendingTarget.y, 380, 260);
        return (
          <div
            style={{ left: `${pos.left}px`, top: `${pos.top}px`, width: '380px' }}
            className="fixed z-50 rounded-xl border border-slate-200 bg-white p-4 shadow-xl"
            role="dialog"
            aria-label="Nouveau commentaire"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-xs font-semibold text-slate-900">
                  Nouveau commentaire sur le texte
                </h3>
                <p className="mt-0.5 truncate font-mono text-[11px] text-slate-500">
                  {pendingTarget.pagePath}
                </p>
              </div>
              <button
                type="button"
                onClick={onCloseAll}
                aria-label="Fermer"
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="mt-2.5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700">
              <span className="line-clamp-2">« {pendingTarget.selectedText} »</span>
            </div>

            {!authStatus.authenticated ? (
              <div className="mt-3 space-y-2.5">
                <p className="text-xs text-slate-600">
                  Connectez-vous avec votre accès en liste blanche (48h) pour enregistrer un commentaire dans la base SQLite3.
                </p>
                <button
                  type="button"
                  onClick={onRequireAuth}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-blue-700 px-3 py-2 text-xs font-medium text-white hover:bg-blue-800"
                >
                  Se connecter pour commenter
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmitNew} className="mt-3 space-y-3">
                <textarea
                  autoFocus
                  required
                  rows={3}
                  maxLength={4000}
                  value={draftBody}
                  onChange={(e) => setDraftBody(e.target.value)}
                  placeholder="Saisissez votre commentaire (lecture seule pour les autres utilisateurs)..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500">
                    Conservé même après expiration 48h
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={onCloseAll}
                      className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
                    >
                      Annuler
                    </button>
                    <button
                      type="submit"
                      disabled={submitting || !draftBody.trim()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-blue-700 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-800 disabled:opacity-50"
                    >
                      {submitting ? 'Enregistrement...' : 'Publier'}
                    </button>
                  </div>
                </div>
              </form>
            )}
          </div>
        );
      })()}
    </>
  );
}
