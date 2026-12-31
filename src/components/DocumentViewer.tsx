import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Download,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  Loader2,
  Search,
} from 'lucide-react';

export type SupportedDocumentKind = 'pdf' | 'docx' | 'xlsx' | 'xls';

interface DocumentViewerProps {
  relPath: string;
  kind: SupportedDocumentKind;
  refreshNonce?: number;
  className?: string;
}

interface ParsedSheet {
  name: string;
  rows: string[][];
}

const ALLOWED_DOCX_TAGS = new Set([
  'p',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'del',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'blockquote',
  'br',
  'hr',
  'a',
  'img',
  'pre',
  'code',
  'sup',
  'sub',
  'span',
  'div',
]);

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;
const INITIAL_XLSX_ROW_LIMIT = 400;

export function getDocumentViewerKind(relPath: string): SupportedDocumentKind | null {
  const clean = relPath.split('#')[0].split('?')[0].trim().toLowerCase();
  if (clean.endsWith('.pdf')) return 'pdf';
  if (clean.endsWith('.docx')) return 'docx';
  if (clean.endsWith('.xlsx')) return 'xlsx';
  if (clean.endsWith('.xls')) return 'xls';
  return null;
}

function encodePreviewPath(relPath: string): string {
  return relPath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join('/');
}

function isSafeExternalHref(href: string): boolean {
  const trimmed = href.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('#')) return true;
  try {
    const parsed = new URL(trimmed, 'https://example.invalid');
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function getTagClassName(tag: string): string | undefined {
  switch (tag) {
    case 'h1':
      return 'mt-6 mb-3 text-2xl font-bold tracking-tight text-slate-900 border-b border-slate-200 pb-1.5';
    case 'h2':
      return 'mt-5 mb-2.5 text-xl font-semibold text-slate-900';
    case 'h3':
      return 'mt-4 mb-2 text-lg font-semibold text-slate-800';
    case 'h4':
    case 'h5':
    case 'h6':
      return 'mt-3 mb-1.5 text-base font-semibold text-slate-800';
    case 'p':
      return 'my-2.5 text-sm leading-6 text-slate-700';
    case 'ul':
      return 'my-2.5 list-disc pl-6 space-y-1 text-sm text-slate-700';
    case 'ol':
      return 'my-2.5 list-decimal pl-6 space-y-1 text-sm text-slate-700';
    case 'li':
      return 'leading-6';
    case 'blockquote':
      return 'my-3 border-l-3 border-blue-500 bg-slate-50 px-4 py-2 text-sm italic text-slate-700';
    case 'table':
      return 'my-4 w-full border-collapse text-xs text-slate-800 border border-slate-200';
    case 'th':
      return 'border border-slate-200 bg-slate-100 px-3 py-2 text-left font-semibold text-slate-900';
    case 'td':
      return 'border border-slate-200 px-3 py-2 align-top text-slate-700';
    case 'a':
      return 'text-blue-700 underline underline-offset-2 hover:text-blue-900';
    case 'img':
      return 'my-3 max-w-full rounded-md border border-slate-200 bg-white';
    case 'pre':
      return 'my-3 overflow-x-auto rounded-lg bg-slate-900 p-3 font-mono text-xs text-slate-100';
    case 'code':
      return 'rounded bg-slate-100 px-1 py-0.5 font-mono text-xs text-slate-800';
    case 'hr':
      return 'my-4 border-slate-200';
    default:
      return undefined;
  }
}

/**
 * Safely converts Mammoth's parsed HTML document into pure React elements
 * using a strict tag/attribute allowlist (no dangerouslySetInnerHTML).
 */
function domNodeToReact(node: Node, key: string): React.ReactNode {
  if (node.nodeType === Node.TEXT_NODE) {
    return node.textContent;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  const el = node as HTMLElement;
  const tag = el.tagName.toLowerCase();

  // Drop scripts, styles, iframes, objects, SVGs, and forms completely
  if (
    tag === 'script' ||
    tag === 'style' ||
    tag === 'iframe' ||
    tag === 'object' ||
    tag === 'embed' ||
    tag === 'svg' ||
    tag === 'form'
  ) {
    return null;
  }

  const children: React.ReactNode[] = [];
  el.childNodes.forEach((child, idx) => {
    const rendered = domNodeToReact(child, `${key}-${idx}`);
    if (rendered !== null && rendered !== undefined && rendered !== '') {
      children.push(rendered);
    }
  });

  if (!ALLOWED_DOCX_TAGS.has(tag)) {
    return children.length > 0 ? <React.Fragment key={key}>{children}</React.Fragment> : null;
  }

  if (tag === 'br' || tag === 'hr') {
    return React.createElement(tag, { key, className: getTagClassName(tag) });
  }

  if (tag === 'img') {
    const src = el.getAttribute('src') || '';
    if (!SAFE_IMAGE_DATA_URL_RE.test(src)) {
      return null;
    }
    const alt = el.getAttribute('alt') || 'Image intégrée au document';
    return React.createElement('img', {
      key,
      src,
      alt,
      className: getTagClassName('img'),
      loading: 'lazy',
    });
  }

  if (tag === 'a') {
    const href = el.getAttribute('href') || '';
    if (!isSafeExternalHref(href)) {
      return React.createElement('span', { key }, children);
    }
    return React.createElement(
      'a',
      {
        key,
        href,
        target: href.startsWith('#') ? undefined : '_blank',
        rel: href.startsWith('#') ? undefined : 'noopener noreferrer',
        className: getTagClassName('a'),
      },
      children
    );
  }

  const props: Record<string, unknown> = {
    key,
    className: getTagClassName(tag),
  };

  if (tag === 'td' || tag === 'th') {
    const colSpan = Number(el.getAttribute('colspan'));
    const rowSpan = Number(el.getAttribute('rowspan'));
    if (Number.isInteger(colSpan) && colSpan > 1 && colSpan <= 50) props.colSpan = colSpan;
    if (Number.isInteger(rowSpan) && rowSpan > 1 && rowSpan <= 50) props.rowSpan = rowSpan;
  }

  if (tag === 'table') {
    return (
      <div key={key} className="my-4 overflow-x-auto">
        {React.createElement('table', { className: getTagClassName('table') }, children)}
      </div>
    );
  }

  return React.createElement(tag, props, children);
}

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    return Number.isNaN(value.getTime())
      ? ''
      : new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short' }).format(value);
  }
  if (typeof value === 'boolean') return value ? 'VRAI' : 'FAUX';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  return String(value);
}

function excelColLabel(index: number): string {
  let label = '';
  let n = index;
  while (n >= 0) {
    label = String.fromCharCode((n % 26) + 65) + label;
    n = Math.floor(n / 26) - 1;
  }
  return label;
}

export function DocumentViewer({
  relPath,
  kind,
  refreshNonce = 0,
  className = 'h-full',
}: DocumentViewerProps) {
  const previewUrl = useMemo(() => {
    const base = `/preview/${encodePreviewPath(relPath)}`;
    return refreshNonce > 0 ? `${base}?v=${refreshNonce}` : base;
  }, [relPath, refreshNonce]);

  const downloadName = useMemo(() => relPath.split('/').pop() || relPath, [relPath]);

  const [loading, setLoading] = useState(kind === 'docx' || kind === 'xlsx');
  const [error, setError] = useState<string | null>(null);

  // DOCX rendered React nodes
  const [docxNodes, setDocxNodes] = useState<React.ReactNode[]>([]);
  const [docxWarnings, setDocxWarnings] = useState<number>(0);

  // XLSX sheets state
  const [sheets, setSheets] = useState<ParsedSheet[]>([]);
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);
  const [sheetFilter, setSheetFilter] = useState('');
  const [rowLimit, setRowLimit] = useState(INITIAL_XLSX_ROW_LIMIT);

  useEffect(() => {
    let cancelled = false;

    if (kind === 'pdf' || kind === 'xls') {
      setLoading(false);
      setError(null);
      return;
    }

    setLoading(true);
    setError(null);
    setDocxNodes([]);
    setDocxWarnings(0);
    setSheets([]);
    setActiveSheetIdx(0);
    setSheetFilter('');
    setRowLimit(INITIAL_XLSX_ROW_LIMIT);

    const loadDocument = async () => {
      try {
        const res = await fetch(previewUrl, { credentials: 'same-origin' });
        if (!res.ok) {
          throw new Error(`Impossible de charger le document (${res.status}).`);
        }

        if (kind === 'docx') {
          const arrayBuffer = await res.arrayBuffer();
          const mammothMod = await import('mammoth/mammoth.browser');
          const mammoth = (mammothMod.default || mammothMod) as {
            convertToHtml: (input: { arrayBuffer: ArrayBuffer }) => Promise<{
              value: string;
              messages: Array<{ type: string; message: string }>;
            }>;
          };
          const result = await mammoth.convertToHtml({ arrayBuffer });
          if (cancelled) return;

          const parser = new DOMParser();
          const parsedDoc = parser.parseFromString(result.value || '', 'text/html');
          const nodes: React.ReactNode[] = [];
          parsedDoc.body.childNodes.forEach((child, idx) => {
            const rendered = domNodeToReact(child, `docx-${idx}`);
            if (rendered !== null && rendered !== undefined && rendered !== '') {
              nodes.push(rendered);
            }
          });
          setDocxNodes(nodes);
          setDocxWarnings(result.messages?.length || 0);
        } else if (kind === 'xlsx') {
          const blob = await res.blob();
          const xlsxMod = await import('read-excel-file/browser');
          const readXlsxFile = xlsxMod.default;
          const parsed = await readXlsxFile(blob);
          if (cancelled) return;

          const normalizedSheets: ParsedSheet[] = parsed.map((sheetObj, idx) => ({
            name: sheetObj.sheet || `Feuille ${idx + 1}`,
            rows: (sheetObj.data || []).map((row) =>
              Array.isArray(row) ? row.map(formatCellValue) : []
            ),
          }));
          setSheets(normalizedSheets);
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : 'Impossible d’afficher ce document dans le navigateur.'
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadDocument();
    return () => {
      cancelled = true;
    };
  }, [kind, previewUrl]);

  const activeSheet = sheets[activeSheetIdx] || null;
  const maxColCount = useMemo(() => {
    if (!activeSheet) return 0;
    let max = 0;
    for (const row of activeSheet.rows) {
      if (row.length > max) max = row.length;
    }
    return Math.max(max, 1);
  }, [activeSheet]);

  const filteredXlsxRows = useMemo(() => {
    if (!activeSheet) return [];
    const q = sheetFilter.trim().toLowerCase();
    const indexed = activeSheet.rows.map((cells, idx) => ({ rowNum: idx + 1, cells }));
    if (!q) return indexed;
    return indexed.filter((r) => r.cells.some((c) => c.toLowerCase().includes(q)));
  }, [activeSheet, sheetFilter]);

  const kindLabel =
    kind === 'pdf'
      ? 'PDF · Lecteur natif navigateur'
      : kind === 'docx'
        ? 'Word (.docx) · Rendu intégré sécurisé'
        : kind === 'xlsx'
          ? 'Excel (.xlsx) · Tableur intégré sécurisé'
          : 'Excel 97-2003 (.xls) · Téléchargement direct';

  return (
    <div className={`flex flex-col overflow-hidden bg-slate-50 ${className}`}>
      {/* Document Header Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          {kind === 'xlsx' || kind === 'xls' ? (
            <FileSpreadsheet className="h-4 w-4 shrink-0 text-emerald-700" />
          ) : (
            <FileText
              className={`h-4 w-4 shrink-0 ${kind === 'pdf' ? 'text-red-600' : 'text-blue-700'}`}
            />
          )}
          <div className="min-w-0">
            <div className="truncate font-mono text-xs font-semibold text-slate-900">
              {relPath}
            </div>
            <div className="text-[11px] text-slate-500">{kindLabel}</div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {kind === 'pdf' && (
            <a
              href={previewUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              <ExternalLink className="h-3.5 w-3.5" />
              Ouvrir PDF
            </a>
          )}
          <a
            href={previewUrl}
            download={downloadName}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            Télécharger
          </a>
        </div>
      </div>

      {/* Document Viewport */}
      {kind === 'xls' ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <FileSpreadsheet className="h-9 w-9 text-emerald-700" />
          <div className="max-w-md space-y-1.5">
            <div className="text-sm font-semibold text-slate-900">
              Classeur Excel ancien format (.xls)
            </div>
            <p className="text-xs text-slate-600">
              Les navigateurs ne prennent pas en charge l’aperçu direct du format binaire{' '}
              <code className="font-mono">.xls</code>. Téléchargez le fichier pour l’ouvrir dans
              Excel ou LibreOffice, ou enregistrez-le en <code className="font-mono">.xlsx</code>{' '}
              pour profiter de l’aperçu tableur intégré.
            </p>
          </div>
          <a
            href={previewUrl}
            download={downloadName}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            Télécharger {downloadName}
          </a>
        </div>
      ) : kind === 'pdf' ? (
        <div className="flex min-h-0 flex-1 flex-col bg-slate-200/70">
          <iframe
            src={previewUrl}
            title={`Document PDF : ${relPath}`}
            className="h-full w-full flex-1 bg-white"
          />
          <div className="border-t border-slate-200 bg-white px-4 py-1.5 text-[11px] text-slate-500">
            Si l’aperçu PDF ne s’affiche pas sur votre appareil mobile, utilisez{' '}
            <a
              href={previewUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-blue-700 underline"
            >
              Ouvrir PDF
            </a>{' '}
            ou{' '}
            <a
              href={previewUrl}
              download={downloadName}
              className="font-medium text-blue-700 underline"
            >
              Télécharger
            </a>
            .
          </div>
        </div>
      ) : loading ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 p-8 text-slate-500">
          <Loader2 className="h-6 w-6 animate-spin text-blue-600" />
          <span className="text-xs font-medium">
            {kind === 'docx'
              ? 'Conversion du document Word (.docx)...'
              : 'Lecture du classeur Excel (.xlsx)...'}
          </span>
        </div>
      ) : error ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          <AlertCircle className="h-8 w-8 text-red-500" />
          <div className="max-w-md space-y-1">
            <div className="text-sm font-semibold text-slate-900">
              Aperçu indisponible pour ce document
            </div>
            <p className="text-xs text-slate-600">{error}</p>
          </div>
          <a
            href={previewUrl}
            download={downloadName}
            className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white hover:bg-slate-800"
          >
            <Download className="h-3.5 w-3.5" />
            Télécharger le fichier original
          </a>
        </div>
      ) : kind === 'docx' ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
          <article className="mx-auto max-w-4xl rounded-xl border border-slate-200 bg-white px-6 py-7 shadow-xs sm:px-10 sm:py-9">
            {docxNodes.length === 0 ? (
              <p className="text-center text-sm text-slate-500">
                Ce document Word ne contient aucun texte affichable.
              </p>
            ) : (
              docxNodes
            )}
          </article>
          {docxWarnings > 0 && (
            <p className="mx-auto mt-3 max-w-4xl text-center text-[11px] text-slate-500">
              Rendu simplifié dans le navigateur ({docxWarnings} élément(s) de mise en forme
              avancée ignoré(s)). Téléchargez le fichier pour l’ouvrir dans Microsoft Word ou
              LibreOffice.
            </p>
          )}
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {/* XLSX Sheet Tabs & Quick Search */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-100/80 px-3 py-2">
            <div className="flex min-w-0 flex-wrap items-center gap-1">
              {sheets.map((sheet, idx) => (
                <button
                  key={`${sheet.name}-${idx}`}
                  type="button"
                  onClick={() => {
                    setActiveSheetIdx(idx);
                    setRowLimit(INITIAL_XLSX_ROW_LIMIT);
                  }}
                  className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                    idx === activeSheetIdx
                      ? 'bg-white text-emerald-800 shadow-xs ring-1 ring-slate-200'
                      : 'text-slate-600 hover:bg-slate-200/70 hover:text-slate-900'
                  }`}
                >
                  {sheet.name}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  value={sheetFilter}
                  onChange={(e) => setSheetFilter(e.target.value)}
                  placeholder="Filtrer les lignes..."
                  className="w-44 rounded-md border border-slate-200 bg-white py-1 pl-7 pr-2.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-emerald-600 focus:outline-none"
                />
              </div>
              {activeSheet && (
                <span className="font-mono text-[11px] text-slate-500 tabular-nums">
                  {filteredXlsxRows.length} ligne(s)
                </span>
              )}
            </div>
          </div>

          {/* XLSX Data Table */}
          <div className="min-h-0 flex-1 overflow-auto bg-white">
            {!activeSheet || activeSheet.rows.length === 0 ? (
              <div className="p-8 text-center text-xs text-slate-500">
                Cette feuille de calcul est vide.
              </div>
            ) : (
              <>
                <table className="w-full border-collapse text-xs">
                  <thead className="sticky top-0 z-10 bg-slate-100 text-slate-600">
                    <tr>
                      <th className="w-10 border-b border-r border-slate-200 bg-slate-100 px-2 py-1.5 text-center font-mono text-[10px] font-semibold">
                        #
                      </th>
                      {Array.from({ length: maxColCount }).map((_, colIdx) => (
                        <th
                          key={colIdx}
                          className="min-w-[110px] border-b border-r border-slate-200 px-2.5 py-1.5 text-left font-mono text-[11px] font-semibold text-slate-700"
                        >
                          {excelColLabel(colIdx)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredXlsxRows.slice(0, rowLimit).map(({ rowNum, cells }) => (
                      <tr
                        key={rowNum}
                        className={
                          rowNum === 1
                            ? 'bg-emerald-50/50 font-semibold text-slate-900'
                            : 'hover:bg-slate-50'
                        }
                      >
                        <td className="border-r border-slate-200 bg-slate-50 px-2 py-1.5 text-center font-mono text-[10px] text-slate-400 tabular-nums">
                          {rowNum}
                        </td>
                        {Array.from({ length: maxColCount }).map((_, colIdx) => (
                          <td
                            key={colIdx}
                            className="max-w-[360px] break-words border-r border-slate-100 px-2.5 py-1.5 text-slate-800"
                          >
                            {cells[colIdx] ?? ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {filteredXlsxRows.length > rowLimit && (
                  <div className="border-t border-slate-200 bg-slate-50 p-3 text-center">
                    <button
                      type="button"
                      onClick={() => setRowLimit((n) => n + 400)}
                      className="rounded-lg border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-50"
                    >
                      Afficher plus de lignes ({filteredXlsxRows.length - rowLimit} restantes)
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
