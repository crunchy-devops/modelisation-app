import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Columns2,
  Columns3,
  ExternalLink,
  FileCode2,
  Globe,
  Home,
  Maximize2,
  Minimize2,
  MessageSquare,
  MessageSquarePlus,
  Monitor,
  Plus,
  RotateCw,
  Smartphone,
  Square,
  Tablet,
  X,
} from 'lucide-react';
import type { AuthStatus, CommentHistoryRecord, CommentRecord, WorkspaceFileSummary } from '../types';
import {
  applyCommentHighlightsToDocument,
  attachCommentInteractionListeners,
  CommentHoverOverlay,
  type HoverCommentsState,
  type PendingCommentTarget,
} from './CommentHoverOverlay';
import { DocumentViewer, getDocumentViewerKind } from './DocumentViewer';

export type BrowserLayoutMode = 'single' | 'split-2' | 'multi-3';
type PaneId = 'main' | 'nav' | 'menu';
type ViewportMode = 'desktop' | 'tablet' | 'mobile';

interface PaneHistory {
  entries: string[];
  index: number;
}

interface BrowserTab {
  id: string;
  path: string;
  title: string;
  history: string[];
  historyIndex: number;
}

interface MultiPaneBrowserProps {
  files: WorkspaceFileSummary[];
  activePage: string;
  refreshNonce: number;
  authStatus: AuthStatus;
  comments: CommentRecord[];
  onActivePageChange: (relPath: string) => void;
  onEditFile: (relPath: string) => void;
  onRequireAuth: () => void;
  onOpenCommentsView: () => void;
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
  onLoadCommentHistory: (commentId: number) => Promise<CommentHistoryRecord[]>;
}

/**
 * Splits a workspace path into (pathname, search, hash) so that only pathname
 * segments are percent-encoded while `?query` and `#hash` remain intact.
 */
function splitPathParts(rawPath: string): { pathOnly: string; search: string; hash: string } {
  let rest = rawPath.trim();
  let hash = '';
  const hashIdx = rest.indexOf('#');
  if (hashIdx >= 0) {
    hash = rest.slice(hashIdx);
    rest = rest.slice(0, hashIdx);
  }
  let search = '';
  const qIdx = rest.indexOf('?');
  if (qIdx >= 0) {
    search = rest.slice(qIdx);
    rest = rest.slice(0, qIdx);
  }
  const pathOnly = rest
    .replace(/\\/g, '/')
    .replace(/^\/?preview\//i, '')
    .replace(/^\/?current\//i, '')
    .replace(/^\/+/, '');
  return { pathOnly: pathOnly || 'index.html', search, hash };
}

function buildPreviewUrl(rawPath: string): string {
  const { pathOnly, search, hash } = splitPathParts(rawPath);
  const encodedPath = pathOnly
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `/preview/${encodedPath}${search}${hash}`;
}

function stripHashAndQuery(rawPath: string): string {
  return splitPathParts(rawPath).pathOnly;
}

function resolveRelativeWorkspacePath(rawInput: string, currentPanePath: string, fileSet: Set<string>): {
  externalUrl?: string;
  workspacePath?: string;
} {
  const trimmed = rawInput.trim();
  if (!trimmed) return { workspacePath: 'index.html' };

  // External HTTP(S) URL
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.origin === window.location.origin) {
        const clean = parsed.pathname
          .replace(/^\/?preview\//i, '')
          .replace(/^\/?current\//i, '')
          .replace(/^\/+/, '');
        return { workspacePath: `${clean || 'index.html'}${parsed.search}${parsed.hash}` };
      }
      return { externalUrl: parsed.href };
    } catch {
      return { workspacePath: 'index.html' };
    }
  }

  // Root-relative / global path inside workspace (starts with /, preview/, or current/)
  if (trimmed.startsWith('/') || /^(preview|current)\//i.test(trimmed)) {
    const { pathOnly, search, hash } = splitPathParts(trimmed);
    return { workspacePath: `${pathOnly}${search}${hash}` };
  }

  // Relative path: resolve relative to current pane directory first if it uses ./ or ../
  // or if it doesn't exist directly at current/ root.
  const currentBase = buildPreviewUrl(currentPanePath);
  try {
    const resolvedFromPane = new URL(trimmed, `${window.location.origin}${currentBase}`);
    const relFromPane = resolvedFromPane.pathname
      .replace(/^\/?preview\//i, '')
      .replace(/^\/?current\//i, '')
      .replace(/^\/+/, '');
    if (trimmed.startsWith('./') || trimmed.startsWith('../')) {
      return { workspacePath: `${relFromPane}${resolvedFromPane.search}${resolvedFromPane.hash}` };
    }
    const { pathOnly: directPath, search, hash } = splitPathParts(trimmed);
    if (fileSet.has(directPath)) {
      return { workspacePath: `${directPath}${search}${hash}` };
    }
    if (fileSet.has(relFromPane)) {
      return { workspacePath: `${relFromPane}${resolvedFromPane.search}${resolvedFromPane.hash}` };
    }
    return { workspacePath: `${directPath}${search}${hash}` };
  } catch {
    const { pathOnly, search, hash } = splitPathParts(trimmed);
    return { workspacePath: `${pathOnly}${search}${hash}` };
  }
}

function extractWorkspacePathFromLocation(loc: Location | undefined): string | null {
  try {
    if (!loc) return null;
    const pathname = loc.pathname || '';
    if (pathname.startsWith('/preview/')) {
      const rel = decodeURIComponent(pathname.slice('/preview/'.length));
      return `${rel}${loc.search || ''}${loc.hash || ''}`;
    }
    if (pathname.startsWith('/current/')) {
      const rel = decodeURIComponent(pathname.slice('/current/'.length));
      return `${rel}${loc.search || ''}${loc.hash || ''}`;
    }
    if (pathname.length > 1) {
      const rel = decodeURIComponent(pathname.slice(1));
      return `${rel}${loc.search || ''}${loc.hash || ''}`;
    }
    return null;
  } catch {
    return null;
  }
}

function extractTitleFromDocument(doc: Document | null | undefined, fallback: string): string {
  try {
    const title = doc?.title?.trim();
    if (title) return title;
  } catch {
    // Ignore
  }
  const clean = stripHashAndQuery(fallback);
  const slashIdx = clean.lastIndexOf('/');
  return slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean;
}

export function MultiPaneBrowser({
  files,
  activePage,
  refreshNonce,
  authStatus,
  comments,
  onActivePageChange,
  onEditFile,
  onRequireAuth,
  onOpenCommentsView,
  onCreateComment,
  onUpdateComment,
  onDeleteComment,
  onLoadCommentHistory,
}: MultiPaneBrowserProps) {
  const fileSet = useMemo(() => new Set(files.map((f) => f.name)), [files]);
  const htmlFiles = useMemo(() => files.filter((f) => f.kind === 'html'), [files]);

  // Auto-detect classic 3-pane modeling exports (e.g. Visual Paradigm / UML HTML reports)
  const detectedReport = useMemo(() => {
    const navPage =
      (fileSet.has('content/diagram_navigator.html') && 'content/diagram_navigator.html') ||
      (fileSet.has('content/model_navigator.html') && 'content/model_navigator.html') ||
      null;
    const menuPage =
      (fileSet.has('content/all_diagrams_menu.html') && 'content/all_diagrams_menu.html') ||
      (fileSet.has('content/blank_menu.html') && 'content/blank_menu.html') ||
      (fileSet.has('content/all_models_menu.html') && 'content/all_models_menu.html') ||
      null;
    const contentPage =
      (fileSet.has('content/project_content.html') && 'content/project_content.html') || null;
    const isMultiPaneReport = Boolean(navPage && (menuPage || contentPage));
    return { isMultiPaneReport, navPage, menuPage, contentPage };
  }, [fileSet]);

  const [layoutMode, setLayoutMode] = useState<BrowserLayoutMode>('single');
  const [hasAutoSwitchedLayout, setHasAutoSwitchedLayout] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [viewportMode, setViewportMode] = useState<ViewportMode>('desktop');
  const [activePane, setActivePane] = useState<PaneId>('main');
  const [externalLinkNotice, setExternalLinkNotice] = useState<string | null>(null);

  // Mouse-hover comment overlay state
  const [hoverAnnotateMode, setHoverAnnotateMode] = useState(false);
  const [hoverState, setHoverState] = useState<HoverCommentsState | null>(null);
  const [pendingTarget, setPendingTarget] = useState<PendingCommentTarget | null>(null);
  const hoverCloseTimerRef = useRef<number | null>(null);
  const hoverAnnotateModeRef = useRef(hoverAnnotateMode);
  hoverAnnotateModeRef.current = hoverAnnotateMode;
  const commentsRef = useRef(comments);
  commentsRef.current = comments;

  // Resizable splitter percentages
  const [leftColPct, setLeftColPct] = useState(27);
  const [topLeftPct, setTopLeftPct] = useState(44);
  const [draggingAxis, setDraggingAxis] = useState<'col' | 'row' | null>(null);

  // Multi-tab state for single-pane browsing
  const [tabs, setTabs] = useState<BrowserTab[]>(() => [
    {
      id: 'tab-1',
      path: activePage || 'index.html',
      title: activePage || 'index.html',
      history: [activePage || 'index.html'],
      historyIndex: 0,
    },
  ]);
  const [activeTabId, setActiveTabId] = useState('tab-1');

  // Explicit per-pane history stacks (so Back / Forward always work cleanly)
  const [paneHistories, setPaneHistories] = useState<Record<PaneId, PaneHistory>>({
    nav: { entries: ['index.html'], index: 0 },
    menu: { entries: ['index.html'], index: 0 },
    main: { entries: [activePage || 'index.html'], index: 0 },
  });

  // Initial src attributes for iframes (changed only when programmatically navigating)
  const [iframeSrcs, setIframeSrcs] = useState<Record<PaneId, string>>({
    nav: buildPreviewUrl('index.html'),
    menu: buildPreviewUrl('index.html'),
    main: buildPreviewUrl(activePage || 'index.html'),
  });

  // Explicit reload counters (only bumped on user reload or workspace save/import)
  const [reloadKeys, setReloadKeys] = useState<Record<PaneId, number>>({
    nav: 1,
    menu: 1,
    main: 1,
  });

  // Address bar input
  const [addressInput, setAddressInput] = useState<string>(activePage || 'index.html');

  const containerRef = useRef<HTMLDivElement | null>(null);
  const leftColRef = useRef<HTMLDivElement | null>(null);
  const navIframeRef = useRef<HTMLIFrameElement | null>(null);
  const menuIframeRef = useRef<HTMLIFrameElement | null>(null);
  const mainIframeRef = useRef<HTMLIFrameElement | null>(null);

  // Keep latest values accessible inside iframe click listeners without re-attaching
  const layoutModeRef = useRef(layoutMode);
  layoutModeRef.current = layoutMode;
  const activeTabIdRef = useRef(activeTabId);
  activeTabIdRef.current = activeTabId;

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) || tabs[0],
    [tabs, activeTabId]
  );

  const currentPanePath = useCallback(
    (pane: PaneId): string => {
      if (layoutMode === 'single' && pane === 'main') return activeTab.path;
      const h = paneHistories[pane];
      return h.entries[h.index] || 'index.html';
    },
    [layoutMode, activeTab.path, paneHistories]
  );

  const recordPaneHistory = useCallback(
    (pane: PaneId, nextPath: string, replaceCurrent = false) => {
      setPaneHistories((prev) => {
        const cur = prev[pane];
        const currentEntry = cur.entries[cur.index];
        if (currentEntry === nextPath) return prev;
        if (replaceCurrent) {
          const copy = [...cur.entries];
          copy[cur.index] = nextPath;
          return { ...prev, [pane]: { entries: copy, index: cur.index } };
        }
        const nextEntries = [...cur.entries.slice(0, cur.index + 1), nextPath];
        return {
          ...prev,
          [pane]: { entries: nextEntries, index: nextEntries.length - 1 },
        };
      });

      if (pane === 'main') {
        setTabs((prev) =>
          prev.map((tab) => {
            if (tab.id !== activeTabIdRef.current) return tab;
            if (tab.path === nextPath) return tab;
            const nextHistory = replaceCurrent
              ? tab.history.map((item, idx) => (idx === tab.historyIndex ? nextPath : item))
              : [...tab.history.slice(0, tab.historyIndex + 1), nextPath];
            return {
              ...tab,
              path: nextPath,
              title: stripHashAndQuery(nextPath).split('/').pop() || nextPath,
              history: nextHistory,
              historyIndex: replaceCurrent ? tab.historyIndex : nextHistory.length - 1,
            };
          })
        );
      }
    },
    []
  );

  const navigatePane = useCallback(
    (pane: PaneId, targetPath: string, options?: { pushHistory?: boolean }) => {
      const pushHistory = options?.pushHistory !== false;
      const previewUrl = buildPreviewUrl(targetPath);

      setExternalLinkNotice(null);
      if (pushHistory) {
        recordPaneHistory(pane, targetPath, false);
      }

      const iframe =
        pane === 'nav'
          ? navIframeRef.current
          : pane === 'menu'
            ? menuIframeRef.current
            : mainIframeRef.current;

      // Update React src state AND imperatively navigate existing iframe without remounting
      setIframeSrcs((prev) => ({ ...prev, [pane]: previewUrl }));
      if (iframe) {
        try {
          if (iframe.contentWindow) {
            iframe.contentWindow.location.assign(previewUrl);
          } else {
            iframe.src = previewUrl;
          }
        } catch {
          iframe.src = previewUrl;
        }
      }

      if (pane === 'main') {
        onActivePageChange(stripHashAndQuery(targetPath));
      }
      if (layoutModeRef.current === 'single' || pane === activePane) {
        setAddressInput(targetPath);
      }
    },
    [activePane, onActivePageChange, recordPaneHistory]
  );

  const navigatePaneRef = useRef(navigatePane);
  navigatePaneRef.current = navigatePane;

  /**
   * Attaches a click interceptor inside an iframe document (and any nested <frame>s)
   * so relative links (`all_diagrams_menu.html`, `../images/foo.png`, `Grid.html#id`),
   * root-relative/global links (`/content/foo.html`), named multi-pane targets
   * (`target="_menu_pane"`, `target="_content_pane2"`, `target="_navigator_pane"`),
   * and external `https://` links ALL navigate seamlessly.
   */
  const attachDocumentLinkInterceptor = useCallback(
    (doc: Document | null | undefined, sourcePane: PaneId) => {
      if (!doc || !doc.documentElement) return;
      const markedDoc = doc as Document & { __modelisationBound?: boolean };
      if (markedDoc.__modelisationBound) return;
      markedDoc.__modelisationBound = true;

      // Ensure external links have safe target="_blank" so they never load into an iframe blocked by X-Frame-Options
      const links = doc.querySelectorAll<HTMLAnchorElement | HTMLAreaElement>('a[href], area[href]');
      links.forEach((el) => {
        const rawHref = el.getAttribute('href')?.trim() || '';
        if (/^https?:\/\//i.test(rawHref)) {
          try {
            const parsed = new URL(rawHref);
            if (parsed.origin !== window.location.origin) {
              el.setAttribute('target', '_blank');
              el.setAttribute('rel', 'noopener noreferrer');
            }
          } catch {
            // Ignore malformed URLs
          }
        }
      });

      doc.addEventListener(
        'click',
        (event: MouseEvent) => {
          if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
            return;
          }
          const targetEl = event.target as Element | null;
          const anchor = targetEl?.closest?.('a[href], area[href]') as
            | HTMLAnchorElement
            | HTMLAreaElement
            | null;
          if (!anchor) return;

          const rawHref = (anchor.getAttribute('href') || '').trim();
          if (!rawHref || rawHref.startsWith('#') || /^javascript:/i.test(rawHref) || /^mailto:/i.test(rawHref)) {
            return;
          }

          let resolvedUrl: URL;
          try {
            resolvedUrl = new URL(rawHref, doc.baseURI || window.location.href);
          } catch {
            return;
          }

          // External website (different origin): ensure it opens cleanly in a real browser tab
          if (resolvedUrl.origin !== window.location.origin) {
            anchor.setAttribute('target', '_blank');
            anchor.setAttribute('rel', 'noopener noreferrer');
            return;
          }

          // Same-origin link: normalize relative / root-relative / global path into workspace path
          let relPath = resolvedUrl.pathname;
          if (relPath.startsWith('/preview/')) {
            relPath = decodeURIComponent(relPath.slice('/preview/'.length));
          } else if (relPath.startsWith('/current/')) {
            relPath = decodeURIComponent(relPath.slice('/current/'.length));
          } else {
            relPath = decodeURIComponent(relPath.replace(/^\/+/, ''));
          }

          const fullWorkspacePath = `${relPath || 'index.html'}${resolvedUrl.search}${resolvedUrl.hash}`;
          const linkTarget = (anchor.getAttribute('target') || '').trim().toLowerCase();

          // Determine which pane should receive this navigation
          let destinationPane: PaneId | null = sourcePane;
          if (linkTarget === '_blank') {
            // Allow native new tab on /preview/<path>
            anchor.setAttribute('href', buildPreviewUrl(fullWorkspacePath));
            anchor.setAttribute('rel', 'noopener noreferrer');
            return;
          } else if (linkTarget === '_menu_pane') {
            destinationPane = layoutModeRef.current === 'single' ? 'main' : 'menu';
          } else if (linkTarget === '_content_pane2' || linkTarget === '_content_pane' || linkTarget === 'content') {
            destinationPane = 'main';
          } else if (linkTarget === '_navigator_pane') {
            destinationPane = layoutModeRef.current === 'multi-3' ? 'nav' : 'main';
          } else if (linkTarget === '_top' || linkTarget === '_parent') {
            destinationPane = 'main';
          }

          event.preventDefault();
          if (destinationPane) {
            setActivePane(destinationPane);
            navigatePaneRef.current(destinationPane, fullWorkspacePath, { pushHistory: true });
          }
        },
        true
      );

      // Also hook nested <frame> / <iframe> elements (e.g. if index.html itself is a <frameset>)
      const nestedFrames = doc.querySelectorAll<HTMLFrameElement | HTMLIFrameElement>('frame, iframe');
      nestedFrames.forEach((frameEl) => {
        const bindChild = () => {
          try {
            attachDocumentLinkInterceptor(frameEl.contentDocument, sourcePane);
          } catch {
            // Ignore cross-origin frames
          }
        };
        bindChild();
        frameEl.addEventListener('load', bindChild);
      });
    },
    []
  );

  const cancelHoverClose = useCallback(() => {
    if (hoverCloseTimerRef.current !== null) {
      window.clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);

  const scheduleHoverClose = useCallback(() => {
    cancelHoverClose();
    hoverCloseTimerRef.current = window.setTimeout(() => {
      setHoverState(null);
    }, 280);
  }, [cancelHoverClose]);

  const bindCommentsOnDocument = useCallback(
    (doc: Document | null | undefined, iframeEl: HTMLIFrameElement | null, fallbackPagePath: string) => {
      if (!doc || !iframeEl) return;
      try {
        const cleanPage = stripHashAndQuery(
          extractWorkspacePathFromLocation(doc.defaultView?.location) || fallbackPagePath
        );
        const pageComments = commentsRef.current.filter(
          (c) => c.pagePath === cleanPage && c.status !== 'deleted'
        );
        applyCommentHighlightsToDocument(doc, pageComments);
        attachCommentInteractionListeners({
          doc,
          iframeEl,
          pagePath: cleanPage,
          getHoverAnnotateEnabled: () => hoverAnnotateModeRef.current,
          onHoverMarkEnter: (state) => {
            cancelHoverClose();
            setHoverState(state);
          },
          onHoverMarkLeave: () => {
            scheduleHoverClose();
          },
          onHoverTextCandidate: (candidate) => {
            setPendingTarget((prev) => {
              if (prev?.mode === 'compose') return prev;
              return candidate;
            });
          },
          onSelectText: (target) => {
            cancelHoverClose();
            setHoverState(null);
            setPendingTarget(target);
          },
          onClickHoverCandidate: (target) => {
            cancelHoverClose();
            setHoverState(null);
            setPendingTarget(target);
          },
        });

        // Recurse into nested <frame> / <iframe> elements (frameset support)
        const nestedFrames = doc.querySelectorAll<HTMLFrameElement | HTMLIFrameElement>('frame, iframe');
        nestedFrames.forEach((childFrame) => {
          const bindChild = () => {
            try {
              const childRel = extractWorkspacePathFromLocation(childFrame.contentWindow?.location) || cleanPage;
              bindCommentsOnDocument(
                childFrame.contentDocument,
                childFrame as unknown as HTMLIFrameElement,
                childRel
              );
            } catch {
              // Ignore cross-origin nested frames
            }
          };
          bindChild();
          if (!(childFrame as HTMLFrameElement & { __commentLoadBound?: boolean }).__commentLoadBound) {
            (childFrame as HTMLFrameElement & { __commentLoadBound?: boolean }).__commentLoadBound = true;
            childFrame.addEventListener('load', bindChild);
          }
        });
      } catch {
        // Ignore cross-origin frame access errors
      }
    },
    [cancelHoverClose, scheduleHoverClose]
  );

  const handleIframeLoad = useCallback(
    (pane: PaneId, iframe: HTMLIFrameElement | null) => {
      if (!iframe) return;
      try {
        attachDocumentLinkInterceptor(iframe.contentDocument, pane);
        const rel = extractWorkspacePathFromLocation(iframe.contentWindow?.location);
        const effectiveRel = rel || currentPanePath(pane);
        bindCommentsOnDocument(iframe.contentDocument, iframe, effectiveRel);
        if (rel) {
          recordPaneHistory(pane, rel, false);
          if (pane === 'main') {
            const title = extractTitleFromDocument(iframe.contentDocument, rel);
            setTabs((prev) =>
              prev.map((tab) =>
                tab.id === activeTabIdRef.current ? { ...tab, path: rel, title } : tab
              )
            );
            onActivePageChange(stripHashAndQuery(rel));
          }
          if (layoutModeRef.current === 'single' || pane === activePane) {
            setAddressInput(rel);
          }
        }
      } catch {
        // Ignore cross-origin frames
      }
    },
    [
      activePane,
      attachDocumentLinkInterceptor,
      bindCommentsOnDocument,
      currentPanePath,
      onActivePageChange,
      recordPaneHistory,
    ]
  );

  // Re-apply highlights across loaded iframes whenever comments list updates
  useEffect(() => {
    const pairs: Array<{ pane: PaneId; iframe: HTMLIFrameElement | null }> = [
      { pane: 'nav', iframe: navIframeRef.current },
      { pane: 'menu', iframe: menuIframeRef.current },
      { pane: 'main', iframe: mainIframeRef.current },
    ];
    for (const { pane, iframe } of pairs) {
      if (iframe?.contentDocument) {
        bindCommentsOnDocument(iframe.contentDocument, iframe, currentPanePath(pane));
      }
    }
  }, [comments, bindCommentsOnDocument, currentPanePath]);

  useEffect(() => {
    return () => cancelHoverClose();
  }, [cancelHoverClose]);

  // Auto-configure 3-pane layout once when a multi-pane report structure is detected
  useEffect(() => {
    if (!hasAutoSwitchedLayout && detectedReport.isMultiPaneReport) {
      setHasAutoSwitchedLayout(true);
      setLayoutMode('multi-3');
      const navTarget = detectedReport.navPage || 'index.html';
      const menuTarget = detectedReport.menuPage || 'index.html';
      const mainTarget = detectedReport.contentPage || activePage || 'index.html';

      setPaneHistories({
        nav: { entries: [navTarget], index: 0 },
        menu: { entries: [menuTarget], index: 0 },
        main: { entries: [mainTarget], index: 0 },
      });
      setIframeSrcs({
        nav: buildPreviewUrl(navTarget),
        menu: buildPreviewUrl(menuTarget),
        main: buildPreviewUrl(mainTarget),
      });
      setAddressInput(mainTarget);
    }
  }, [activePage, detectedReport, hasAutoSwitchedLayout]);

  // Sync external page selection (clicking a file in the left workspace sidebar)
  useEffect(() => {
    if (!activePage) return;
    const currentMainClean = stripHashAndQuery(paneHistories.main.entries[paneHistories.main.index] || '');
    if (activePage !== currentMainClean) {
      navigatePane('main', activePage, { pushHistory: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePage]);

  // Refresh iframes when workspace files are modified/imported
  useEffect(() => {
    if (refreshNonce <= 0) return;
    setReloadKeys((prev) => ({ nav: prev.nav + 1, menu: prev.menu + 1, main: prev.main + 1 }));
  }, [refreshNonce]);

  // Keep address bar synced when active pane or tab changes
  useEffect(() => {
    setAddressInput(currentPanePath(layoutMode === 'single' ? 'main' : activePane));
  }, [layoutMode, activePane, currentPanePath]);

  // Escape exits fullscreen
  useEffect(() => {
    if (!isFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen]);

  // Smooth drag handling for vertical & horizontal splitters
  useEffect(() => {
    if (!draggingAxis) return;
    const handleMove = (e: MouseEvent) => {
      if (draggingAxis === 'col' && containerRef.current) {
        const rect = containerRef.current.getBoundingClientRect();
        if (rect.width > 0) {
          const pct = ((e.clientX - rect.left) / rect.width) * 100;
          setLeftColPct(Math.min(55, Math.max(15, pct)));
        }
      } else if (draggingAxis === 'row' && leftColRef.current) {
        const rect = leftColRef.current.getBoundingClientRect();
        if (rect.height > 0) {
          const pct = ((e.clientY - rect.top) / rect.height) * 100;
          setTopLeftPct(Math.min(78, Math.max(18, pct)));
        }
      }
    };
    const handleUp = () => setDraggingAxis(null);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    return () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  }, [draggingAxis]);

  const targetPaneForBar: PaneId = layoutMode === 'single' ? 'main' : activePane;
  const activeHistory =
    layoutMode === 'single'
      ? { entries: activeTab.history, index: activeTab.historyIndex }
      : paneHistories[targetPaneForBar];

  const canGoBack = activeHistory.index > 0;
  const canGoForward = activeHistory.index < activeHistory.entries.length - 1;

  const handleBack = () => {
    if (!canGoBack) return;
    const nextIdx = activeHistory.index - 1;
    const target = activeHistory.entries[nextIdx];
    if (layoutMode === 'single') {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTab.id
            ? {
                ...t,
                path: target,
                title: stripHashAndQuery(target).split('/').pop() || target,
                historyIndex: nextIdx,
              }
            : t
        )
      );
    }
    setPaneHistories((prev) => ({
      ...prev,
      [targetPaneForBar]: { ...prev[targetPaneForBar], index: nextIdx },
    }));
    navigatePane(targetPaneForBar, target, { pushHistory: false });
  };

  const handleForward = () => {
    if (!canGoForward) return;
    const nextIdx = activeHistory.index + 1;
    const target = activeHistory.entries[nextIdx];
    if (layoutMode === 'single') {
      setTabs((prev) =>
        prev.map((t) =>
          t.id === activeTab.id
            ? {
                ...t,
                path: target,
                title: stripHashAndQuery(target).split('/').pop() || target,
                historyIndex: nextIdx,
              }
            : t
        )
      );
    }
    setPaneHistories((prev) => ({
      ...prev,
      [targetPaneForBar]: { ...prev[targetPaneForBar], index: nextIdx },
    }));
    navigatePane(targetPaneForBar, target, { pushHistory: false });
  };

  const handleReload = () => {
    if (layoutMode === 'single') {
      setReloadKeys((v) => ({ ...v, main: v.main + 1 }));
    } else {
      setReloadKeys((v) => ({ nav: v.nav + 1, menu: v.menu + 1, main: v.main + 1 }));
    }
  };

  const handleHome = () => {
    if (layoutMode === 'multi-3' && detectedReport.isMultiPaneReport) {
      if (detectedReport.navPage) navigatePane('nav', detectedReport.navPage);
      if (detectedReport.menuPage) navigatePane('menu', detectedReport.menuPage);
      if (detectedReport.contentPage) navigatePane('main', detectedReport.contentPage);
      return;
    }
    navigatePane(targetPaneForBar, 'index.html');
  };

  const handleSwitchLayout = (next: BrowserLayoutMode) => {
    setLayoutMode(next);
    if (next === 'multi-3') {
      if (detectedReport.navPage && stripHashAndQuery(currentPanePath('nav')) === 'index.html') {
        navigatePane('nav', detectedReport.navPage);
      }
      if (detectedReport.menuPage && stripHashAndQuery(currentPanePath('menu')) === 'index.html') {
        navigatePane('menu', detectedReport.menuPage);
      } else if (stripHashAndQuery(currentPanePath('menu')) === 'index.html' && htmlFiles[1]) {
        navigatePane('menu', htmlFiles[1].name);
      }
      if (detectedReport.contentPage && stripHashAndQuery(currentPanePath('main')) === 'index.html') {
        navigatePane('main', detectedReport.contentPage);
      }
    } else if (next === 'split-2') {
      if (detectedReport.menuPage && stripHashAndQuery(currentPanePath('menu')) === 'index.html') {
        navigatePane('menu', detectedReport.menuPage);
      } else if (detectedReport.navPage && stripHashAndQuery(currentPanePath('menu')) === 'index.html') {
        navigatePane('menu', detectedReport.navPage);
      }
      if (detectedReport.contentPage && stripHashAndQuery(currentPanePath('main')) === 'index.html') {
        navigatePane('main', detectedReport.contentPage);
      }
    }
  };

  const handleAddTab = (initialPath = 'index.html') => {
    const newId = `tab-${Date.now()}`;
    const newTab: BrowserTab = {
      id: newId,
      path: initialPath,
      title: stripHashAndQuery(initialPath).split('/').pop() || initialPath,
      history: [initialPath],
      historyIndex: 0,
    };
    setTabs((prev) => [...prev, newTab]);
    setActiveTabId(newId);
    navigatePane('main', initialPath, { pushHistory: false });
    setPaneHistories((prev) => ({ ...prev, main: { entries: [initialPath], index: 0 } }));
  };

  const handleCloseTab = (id: string) => {
    if (tabs.length <= 1) return;
    const idx = tabs.findIndex((t) => t.id === id);
    const nextTabs = tabs.filter((t) => t.id !== id);
    setTabs(nextTabs);
    if (activeTabId === id) {
      const fallback = nextTabs[Math.max(0, idx - 1)] || nextTabs[0];
      setActiveTabId(fallback.id);
      navigatePane('main', fallback.path, { pushHistory: false });
      setPaneHistories((prev) => ({
        ...prev,
        main: { entries: fallback.history, index: fallback.historyIndex },
      }));
    }
  };

  const handleAddressSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const resolved = resolveRelativeWorkspacePath(
      addressInput,
      currentPanePath(targetPaneForBar),
      fileSet
    );
    if (resolved.externalUrl) {
      setExternalLinkNotice(resolved.externalUrl);
      return;
    }
    if (resolved.workspacePath) {
      navigatePane(targetPaneForBar, resolved.workspacePath, { pushHistory: true });
    }
  };

  const activeDisplayPath = currentPanePath(targetPaneForBar);
  const activeCleanFile = stripHashAndQuery(activeDisplayPath);

  const viewportWidthClass =
    layoutMode === 'single' && viewportMode === 'mobile'
      ? 'max-w-[390px]'
      : layoutMode === 'single' && viewportMode === 'tablet'
        ? 'max-w-[768px]'
        : 'max-w-full';

  const quickNavTabs = useMemo(() => {
    const candidates = [
      { label: 'Diagrammes', path: 'content/diagram_navigator.html' },
      { label: 'Modèles', path: 'content/model_navigator.html' },
      { label: 'Classes', path: 'content/class_navigator.html' },
      { label: 'Vue logique', path: 'content/logical_view.html' },
    ];
    return candidates.filter((item) => fileSet.has(item.path));
  }, [fileSet]);

  const liveNavPath = currentPanePath('nav');
  const liveMenuPath = currentPanePath('menu');
  const liveMainPath = currentPanePath('main');
  const mainCleanPath = stripHashAndQuery(liveMainPath);
  const mainDocumentKind = getDocumentViewerKind(mainCleanPath);

  const addressSuggestions = useMemo(() => {
    const query = addressInput.trim().toLowerCase();
    const currentNormalized = liveMainPath.trim().toLowerCase();
    const isFiltering = Boolean(query) && query !== currentNormalized;

    const kindPriority = (kind: WorkspaceFileSummary['kind']): number => {
      if (kind === 'pdf' || kind === 'docx' || kind === 'xlsx' || kind === 'xls') return 0;
      if (kind === 'html') return 1;
      if (kind === 'image') return 2;
      if (kind === 'css' || kind === 'js') return 3;
      return 4;
    };

    const matched = isFiltering
      ? files.filter(
          (f) =>
            f.name.toLowerCase().includes(query) ||
            f.extension.toLowerCase().includes(query) ||
            (f.title && f.title.toLowerCase().includes(query))
        )
      : [...files].sort((a, b) => {
          if (a.isIndex) return -1;
          if (b.isIndex) return 1;
          const pa = kindPriority(a.kind);
          const pb = kindPriority(b.kind);
          if (pa !== pb) return pa - pb;
          return a.name.localeCompare(b.name);
        });

    return matched.slice(0, 200);
  }, [files, addressInput, liveMainPath]);

  return (
    <div
      className={
        isFullscreen
          ? 'fixed inset-0 z-50 flex flex-col bg-white'
          : 'flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white'
      }
    >
      {/* Top Browser Tab Strip / Layout Switcher */}
      <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-100/90 px-2.5 pt-2">
        {layoutMode === 'single' ? (
          <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
            {tabs.map((tab) => {
              const isCurrent = tab.id === activeTab.id;
              return (
                <div
                  key={tab.id}
                  onClick={() => {
                    setActiveTabId(tab.id);
                    navigatePane('main', tab.path, { pushHistory: false });
                    setPaneHistories((prev) => ({
                      ...prev,
                      main: { entries: tab.history, index: tab.historyIndex },
                    }));
                  }}
                  role="tab"
                  aria-selected={isCurrent}
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      setActiveTabId(tab.id);
                      navigatePane('main', tab.path, { pushHistory: false });
                    }
                  }}
                  className={`group flex max-w-[210px] cursor-pointer items-center gap-2 rounded-t-lg border border-b-0 px-3 py-1.5 text-xs transition-colors ${
                    isCurrent
                      ? 'border-slate-200 bg-white font-medium text-slate-900'
                      : 'border-transparent bg-transparent text-slate-600 hover:bg-slate-200/70'
                  }`}
                >
                  <Globe className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                  <span className="truncate font-mono text-[11px]">{tab.title}</span>
                  {tabs.length > 1 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleCloseTab(tab.id);
                      }}
                      aria-label={`Fermer l’onglet ${tab.title}`}
                      className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>
              );
            })}
            <button
              type="button"
              onClick={() => handleAddTab('index.html')}
              title="Nouvel onglet (current/index.html)"
              className="mb-1 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-200 hover:text-slate-900"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : (
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-x-auto pb-1.5 text-xs">
            <span className="inline-flex items-center gap-1.5 font-medium text-slate-800 whitespace-nowrap">
              <Globe className="h-3.5 w-3.5 text-blue-700" />
              Navigateur intégré
            </span>
            <span className="text-slate-300" aria-hidden="true">|</span>
            <span className="truncate font-mono text-[11px] text-slate-500">
              {layoutMode === 'multi-3'
                ? '3 panneaux liés (_navigator_pane → _menu_pane → _content_pane2)'
                : '2 panneaux côte à côte (_menu_pane → _content_pane2)'}
            </span>
          </div>
        )}

        {/* Layout Mode Switcher */}
        <div className="mb-1.5 flex shrink-0 items-center gap-1 rounded-lg bg-slate-200/80 p-0.5">
          <button
            type="button"
            onClick={() => handleSwitchLayout('multi-3')}
            title="Mode 3 panneaux (Navigateur + Menu + Contenu)"
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
              layoutMode === 'multi-3'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Columns3 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">3 panneaux</span>
          </button>
          <button
            type="button"
            onClick={() => handleSwitchLayout('split-2')}
            title="Mode 2 panneaux côte à côte"
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
              layoutMode === 'split-2'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Columns2 className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">2 panneaux</span>
          </button>
          <button
            type="button"
            onClick={() => handleSwitchLayout('single')}
            title="Mode 1 panneau avec onglets"
            className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
              layoutMode === 'single'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Square className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">1 panneau</span>
          </button>
        </div>
      </div>

      {/* Simple Browser Navigation & Address Bar */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleBack}
            disabled={!canGoBack}
            title="Page précédente"
            aria-label="Page précédente"
            className="rounded-lg p-1.5 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-35"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleForward}
            disabled={!canGoForward}
            title="Page suivante"
            aria-label="Page suivante"
            className="rounded-lg p-1.5 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 disabled:opacity-35"
          >
            <ArrowRight className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleReload}
            title="Actualiser les panneaux"
            aria-label="Actualiser les panneaux"
            className="rounded-lg p-1.5 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            <RotateCw className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={handleHome}
            title="Accueil (index.html / vue initiale)"
            aria-label="Accueil"
            className="rounded-lg p-1.5 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900"
          >
            <Home className="h-4 w-4" />
          </button>
        </div>

        {/* Editable Address Bar (supports relative, root-relative /content/..., #anchors, and https://...) */}
        <form onSubmit={handleAddressSubmit} className="flex min-w-[200px] flex-1 items-center">
          <div className="flex w-full items-center overflow-hidden rounded-lg border border-slate-200 bg-slate-50 focus-within:border-blue-600 focus-within:bg-white focus-within:ring-2 focus-within:ring-blue-600/15">
            <span className="shrink-0 border-r border-slate-200 bg-slate-100/80 px-2.5 py-1.5 font-mono text-[11px] font-medium text-slate-500">
              {layoutMode === 'single'
                ? 'current/'
                : activePane === 'nav'
                  ? 'nav: current/'
                  : activePane === 'menu'
                    ? 'menu: current/'
                    : 'current/'}
            </span>
            <input
              type="text"
              list="browser-file-suggestions"
              value={addressInput}
              onChange={(e) => {
                const nextVal = e.target.value;
                setAddressInput(nextVal);
                // When user clicks/selects a suggestion from the datalist, navigate immediately
                const nativeEvt = e.nativeEvent as Event & { inputType?: string };
                if (!nativeEvt.inputType && fileSet.has(nextVal.trim())) {
                  navigatePane(targetPaneForBar, nextVal.trim(), { pushHistory: true });
                }
              }}
              placeholder="index.html, docs/rapport.pdf, .docx, .xlsx, .xls, images/... ou https://..."
              aria-label="Adresse du fichier dans current (HTML, PDF, DOCX, XLSX, XLS, images et autres)"
              className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:outline-none"
            />
            <datalist id="browser-file-suggestions">
              {addressSuggestions.map((f) => (
                <option
                  key={f.name}
                  value={f.name}
                  label={`${f.extension.toUpperCase()}${f.title ? ` — ${f.title}` : ''}`}
                />
              ))}
            </datalist>
          </div>
        </form>

        {/* Browser Actions */}
        <div className="flex flex-wrap items-center gap-1.5">
          {layoutMode === 'single' && (
            <div className="flex items-center gap-0.5 rounded-lg bg-slate-100 p-0.5">
              <button
                type="button"
                onClick={() => setViewportMode('desktop')}
                aria-label="Vue bureau"
                className={`rounded-md p-1.5 transition-colors ${
                  viewportMode === 'desktop'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Monitor className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewportMode('tablet')}
                aria-label="Vue tablette"
                className={`rounded-md p-1.5 transition-colors ${
                  viewportMode === 'tablet'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Tablet className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setViewportMode('mobile')}
                aria-label="Vue mobile"
                className={`rounded-md p-1.5 transition-colors ${
                  viewportMode === 'mobile'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                <Smartphone className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {!mainDocumentKind && (
            <button
              type="button"
              onClick={() => {
                setHoverAnnotateMode((v) => !v);
                setPendingTarget(null);
              }}
              title="Activer le survol de texte pour commenter directement dans la page (le survol des textes déjà commentés fonctionne toujours)"
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                hoverAnnotateMode
                  ? 'border-blue-600 bg-blue-50 text-blue-800'
                  : 'border-slate-200 text-slate-700 hover:bg-slate-50'
              }`}
            >
              <MessageSquarePlus className="h-3.5 w-3.5" />
              <span>{hoverAnnotateMode ? 'Survol actif' : 'Annoter au survol'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setIsFullscreen(false);
              onOpenCommentsView();
            }}
            title="Voir tous les commentaires centralisés par utilisateur (SQLite3)"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap tabular-nums"
          >
            <MessageSquare className="h-3.5 w-3.5 text-amber-600" />
            <span>
              {
                comments.filter(
                  (c) => c.status !== 'deleted' && c.pagePath === activeCleanFile
                ).length
              }
            </span>
          </button>

          <button
            type="button"
            onClick={() => setIsFullscreen((v) => !v)}
            title={isFullscreen ? 'Quitter le plein écran (Échap)' : 'Plein écran multi-panneaux'}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
          >
            {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            <span className="hidden xl:inline">{isFullscreen ? 'Réduire' : 'Plein écran'}</span>
          </button>

          <a
            href={buildPreviewUrl(activeDisplayPath)}
            target="_blank"
            rel="noopener noreferrer"
            title="Ouvrir cette page dans un onglet externe du navigateur"
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 whitespace-nowrap"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            <span className="hidden xl:inline">Onglet externe</span>
          </a>

          {authStatus.authenticated && authStatus.role === 'admin' && (
            <button
              type="button"
              onClick={() => {
                setIsFullscreen(false);
                onEditFile(activeCleanFile);
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap"
            >
              <FileCode2 className="h-3.5 w-3.5" />
              Éditer
            </button>
          )}
        </div>
      </div>

      {hoverAnnotateMode && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-200 bg-blue-50/80 px-3.5 py-1.5 text-xs text-blue-900">
          <span>
            Mode annotation au survol activé : passez la souris sur n’importe quel texte et cliquez pour ajouter un
            commentaire (ou survolez un passage surligné en jaune pour lire les commentaires existants).
          </span>
          <button
            type="button"
            onClick={() => {
              setHoverAnnotateMode(false);
              setPendingTarget(null);
            }}
            className="font-medium text-blue-800 hover:underline whitespace-nowrap"
          >
            Terminer
          </button>
        </div>
      )}

      {/* External URL Banner when user enters an external https:// URL in the address bar */}
      {externalLinkNotice && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-blue-200 bg-blue-50 px-3.5 py-2 text-xs text-blue-900">
          <span className="truncate">
            Lien externe détecté : <span className="font-mono font-medium">{externalLinkNotice}</span>
          </span>
          <div className="flex items-center gap-2">
            <a
              href={externalLinkNotice}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-md bg-blue-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-800 whitespace-nowrap"
            >
              <ExternalLink className="h-3 w-3" />
              Ouvrir le site externe
            </a>
            <button
              type="button"
              onClick={() => setExternalLinkNotice(null)}
              aria-label="Fermer"
              className="rounded p-1 hover:bg-blue-100"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Main Browser Viewport Area */}
      <div
        ref={containerRef}
        className={`relative flex w-full flex-1 overflow-hidden bg-slate-100/70 ${
          isFullscreen ? 'h-full' : 'h-[76vh] min-h-[540px]'
        }`}
      >
        {/* Invisible drag shield so iframes don't capture mousemove while resizing splitters */}
        {draggingAxis && (
          <div
            className={`absolute inset-0 z-30 ${
              draggingAxis === 'col' ? 'cursor-col-resize' : 'cursor-row-resize'
            }`}
          />
        )}

        {layoutMode === 'single' ? (
          <div className="flex h-full w-full justify-center p-2 sm:p-3">
            <div
              className={`h-full w-full overflow-hidden rounded-lg border border-slate-200 bg-white transition-all duration-200 ${viewportWidthClass}`}
            >
              {mainDocumentKind ? (
                <DocumentViewer
                  relPath={mainCleanPath}
                  kind={mainDocumentKind}
                  refreshNonce={reloadKeys.main}
                  className="h-full w-full"
                />
              ) : (
                <iframe
                  ref={mainIframeRef}
                  name="_content_pane2"
                  key={`single-${activeTab.id}-${reloadKeys.main}`}
                  src={iframeSrcs.main}
                  title={`Navigateur : ${liveMainPath}`}
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
                  onLoad={() => handleIframeLoad('main', mainIframeRef.current)}
                  className="h-full w-full bg-white"
                />
              )}
            </div>
          </div>
        ) : (
          <div className="flex h-full w-full overflow-hidden">
            {/* Left Column (1 pane in split-2, or 2 stacked panes in multi-3) */}
            <div
              ref={leftColRef}
              style={{ width: `${leftColPct}%` }}
              className="flex h-full shrink-0 flex-col overflow-hidden bg-white"
            >
              {layoutMode === 'multi-3' && (
                <>
                  {/* Top-Left Pane: Navigator (_navigator_pane) */}
                  <div
                    style={{ height: `${topLeftPct}%` }}
                    onMouseDown={() => setActivePane('nav')}
                    className={`flex flex-col overflow-hidden ${
                      activePane === 'nav' ? 'ring-1 ring-inset ring-blue-500/40' : ''
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-2.5 py-1.5">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">
                          Navigateur
                        </span>
                        {quickNavTabs.length > 0 && (
                          <div className="flex items-center gap-1 overflow-x-auto">
                            {quickNavTabs.map((item) => (
                              <button
                                key={item.path}
                                type="button"
                                onClick={() => navigatePane('nav', item.path)}
                                className={`rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors whitespace-nowrap ${
                                  stripHashAndQuery(liveNavPath) === item.path
                                    ? 'bg-blue-700 text-white'
                                    : 'text-slate-600 hover:bg-slate-200'
                                }`}
                              >
                                {item.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setReloadKeys((v) => ({ ...v, nav: v.nav + 1 }))}
                        title="Actualiser le panneau Navigateur"
                        className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                      >
                        <RotateCw className="h-3 w-3" />
                      </button>
                    </div>
                    <iframe
                      ref={navIframeRef}
                      name="_navigator_pane"
                      key={`nav-${reloadKeys.nav}`}
                      src={iframeSrcs.nav}
                      title="Panneau Navigateur"
                      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
                      onLoad={() => handleIframeLoad('nav', navIframeRef.current)}
                      className="h-full w-full flex-1 bg-white"
                    />
                  </div>

                  {/* Draggable Horizontal Splitter */}
                  <div
                    role="separator"
                    aria-orientation="horizontal"
                    onMouseDown={() => setDraggingAxis('row')}
                    title="Redimensionner les panneaux verticalement"
                    className="h-1.5 shrink-0 cursor-row-resize border-y border-slate-200 bg-slate-100 transition-colors hover:bg-blue-200"
                  />
                </>
              )}

              {/* Bottom-Left (or Full-Left in split-2) Pane: Menu / List (_menu_pane) */}
              <div
                onMouseDown={() => setActivePane('menu')}
                className={`flex min-h-0 flex-1 flex-col overflow-hidden ${
                  activePane === 'menu' ? 'ring-1 ring-inset ring-blue-500/40' : ''
                }`}
              >
                <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-2.5 py-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">
                      {layoutMode === 'multi-3' ? 'Menu' : 'Panneau gauche'}
                    </span>
                    <span className="truncate font-mono text-[10px] text-slate-500">
                      {liveMenuPath}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setReloadKeys((v) => ({ ...v, menu: v.menu + 1 }))}
                    title="Actualiser ce panneau"
                    className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                  >
                    <RotateCw className="h-3 w-3" />
                  </button>
                </div>
                <iframe
                  ref={menuIframeRef}
                  name="_menu_pane"
                  key={`menu-${reloadKeys.menu}`}
                  src={iframeSrcs.menu}
                  title="Panneau Menu"
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
                  onLoad={() => handleIframeLoad('menu', menuIframeRef.current)}
                  className="h-full w-full flex-1 bg-white"
                />
              </div>
            </div>

            {/* Draggable Vertical Splitter */}
            <div
              role="separator"
              aria-orientation="vertical"
              onMouseDown={() => setDraggingAxis('col')}
              title="Redimensionner les panneaux horizontalement"
              className="w-1.5 shrink-0 cursor-col-resize border-x border-slate-200 bg-slate-100 transition-colors hover:bg-blue-200"
            />

            {/* Right Main Content Pane (_content_pane2) */}
            <div
              onMouseDown={() => setActivePane('main')}
              className={`flex min-w-0 flex-1 flex-col overflow-hidden bg-white ${
                activePane === 'main' ? 'ring-1 ring-inset ring-blue-500/40' : ''
              }`}
            >
              <div className="flex items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-1.5">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="text-[11px] font-semibold text-slate-700 whitespace-nowrap">
                    Contenu
                  </span>
                  <span className="truncate font-mono text-[11px] text-slate-500">
                    current/{liveMainPath}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setReloadKeys((v) => ({ ...v, main: v.main + 1 }))}
                    title="Actualiser le panneau Contenu"
                    className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                  >
                    <RotateCw className="h-3 w-3" />
                  </button>
                </div>
              </div>
              {mainDocumentKind ? (
                <DocumentViewer
                  relPath={mainCleanPath}
                  kind={mainDocumentKind}
                  refreshNonce={reloadKeys.main}
                  className="h-full w-full flex-1"
                />
              ) : (
                <iframe
                  ref={mainIframeRef}
                  name="_content_pane2"
                  key={`main-${reloadKeys.main}`}
                  src={iframeSrcs.main}
                  title="Panneau Contenu principal"
                  sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
                  onLoad={() => handleIframeLoad('main', mainIframeRef.current)}
                  className="h-full w-full flex-1 bg-white"
                />
              )}
            </div>
          </div>
        )}
      </div>
      <CommentHoverOverlay
        authStatus={authStatus}
        hoverState={hoverState}
        pendingTarget={pendingTarget}
        allComments={comments}
        onKeepHoverOpen={cancelHoverClose}
        onScheduleHoverClose={scheduleHoverClose}
        onCloseAll={() => {
          cancelHoverClose();
          setHoverState(null);
          setPendingTarget(null);
        }}
        onStartComposeFromPrompt={() => {
          setPendingTarget((prev) => (prev ? { ...prev, mode: 'compose' } : null));
        }}
        onStartComposeFromHover={(hover) => {
          cancelHoverClose();
          setHoverState(null);
          setPendingTarget({
            pagePath: hover.pagePath,
            selectedText: hover.selectedText,
            contextPrefix: '',
            contextSuffix: '',
            occurrenceIndex: 0,
            x: hover.x,
            y: hover.y,
            mode: 'compose',
          });
        }}
        onRequireAuth={onRequireAuth}
        onCreateComment={onCreateComment}
        onUpdateComment={onUpdateComment}
        onDeleteComment={onDeleteComment}
        onLoadHistory={onLoadCommentHistory}
      />
    </div>
  );
}
