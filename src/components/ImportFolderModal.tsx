import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileUp, Folder, FolderPlus, FolderUp, Trash2, Upload, X } from 'lucide-react';
import type { WorkspaceFileKind } from '../types';

export interface ExtractedUploadItem {
  file: File;
  relativePath: string;
  fromDirectory: boolean;
}

export interface StagedImportFile {
  name: string; // Relative POSIX path (e.g. "index.html", "images/schema.png", "anim/model.swf")
  folder: string;
  content: string;
  encoding: 'utf8' | 'base64';
  sizeBytes: number;
  extension: string;
  kind: WorkspaceFileKind;
}

interface ImportFolderModalProps {
  open: boolean;
  initialItems?: ExtractedUploadItem[];
  onClose: () => void;
  onImport: (
    payload: {
      files: Array<{ name: string; content: string; encoding: 'utf8' | 'base64' }>;
      mode: 'merge' | 'replace';
      autoSyncIndex: boolean;
      label?: string;
    },
    onProgress?: (progress: { currentChunk: number; totalChunks: number; sentFiles: number; totalFiles: number }) => void
  ) => Promise<void>;
}

interface FsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (success: (f: File) => void, error?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: FsEntry[]) => void, error?: (err: unknown) => void) => void;
  };
}

const ALLOWED_EXTENSIONS = new Set([
  'html',
  'htm',
  'css',
  'js',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'ico',
  'swf',
  'pdf',
  'docx',
  'xlsx',
  'xls',
]);

const TEXT_EXTENSIONS = new Set(['html', 'htm', 'css', 'js', 'svg']);
const VALID_SEGMENT_RE = /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,179}$/;
const VALID_FILE_SEGMENT_RE =
  /^[a-zA-Z0-9_][a-zA-Z0-9._-]{0,179}\.(html|htm|css|js|png|jpg|jpeg|gif|svg|webp|ico|swf|pdf|docx|xlsx|xls)$/i;
const MAX_PATH_DEPTH = 12;
const MAX_IMPORT_FILES = 5000;
const MAX_SINGLE_FILE_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_BYTES = 250 * 1024 * 1024;
const MAX_PREVIEW_ROWS = 200;

function getKind(ext: string): WorkspaceFileKind {
  if (ext === 'html' || ext === 'htm') return 'html';
  if (ext === 'css') return 'css';
  if (ext === 'js') return 'js';
  if (ext === 'pdf') return 'pdf';
  if (ext === 'docx') return 'docx';
  if (ext === 'xlsx') return 'xlsx';
  if (ext === 'xls') return 'xls';
  if (ext === 'swf') return 'swf';
  return 'image';
}

function sanitizeSegment(segment: string, isLast: boolean): string | null {
  const trimmed = segment.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..') return null;

  if (isLast) {
    const dotIdx = trimmed.lastIndexOf('.');
    if (dotIdx <= 0) return null;
    const ext = trimmed.slice(dotIdx + 1).toLowerCase();
    if (!ALLOWED_EXTENSIONS.has(ext)) return null;
    if (VALID_FILE_SEGMENT_RE.test(trimmed)) return trimmed;

    const stem = trimmed
      .slice(0, dotIdx)
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9._-]+/g, '-')
      .replace(/^[^a-zA-Z0-9_]+/, '')
      .replace(/-+$/, '')
      .slice(0, 170);
    if (!stem) return null;
    const candidate = `${stem}.${ext}`;
    return VALID_FILE_SEGMENT_RE.test(candidate) ? candidate : null;
  }

  if (VALID_SEGMENT_RE.test(trimmed)) return trimmed;
  const cleaned = trimmed
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^[^a-zA-Z0-9_]+/, '')
    .replace(/-+$/, '')
    .slice(0, 179);
  return cleaned && VALID_SEGMENT_RE.test(cleaned) ? cleaned : null;
}

function sanitizeRelativePath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!normalized) return null;
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length === 0 || parts.length > MAX_PATH_DEPTH) return null;

  const cleanParts: string[] = [];
  for (let i = 0; i < parts.length; i++) {
    const clean = sanitizeSegment(parts[i], i === parts.length - 1);
    if (!clean) return null;
    cleanParts.push(clean);
  }
  return cleanParts.join('/');
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error || new Error(`Impossible de lire ${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function readDirectoryEntry(entry: FsEntry, prefix = ''): Promise<ExtractedUploadItem[]> {
  if (entry.isFile && entry.file) {
    return new Promise<ExtractedUploadItem[]>((resolve) => {
      entry.file!(
        (file) => {
          const relPath = prefix ? `${prefix}/${file.name}` : file.name;
          resolve([{ file, relativePath: relPath, fromDirectory: Boolean(prefix) }]);
        },
        () => resolve([])
      );
    });
  }

  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    const allEntries: FsEntry[] = [];

    const readBatch = (): Promise<FsEntry[]> =>
      new Promise((resolve) => {
        reader.readEntries(
          (entries) => resolve(entries),
          () => resolve([])
        );
      });

    while (true) {
      const batch = await readBatch();
      if (batch.length === 0) break;
      allEntries.push(...batch);
    }

    const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const nested = await Promise.all(allEntries.map((child) => readDirectoryEntry(child, nextPrefix)));
    return nested.flat();
  }

  return [];
}

function hasTopLevelIndexHtml(paths: string[], rootDirName: string): boolean {
  const target = `${rootDirName}/index.html`.toLowerCase();
  return paths.some((p) => p.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase() === target);
}

/**
 * Extracts both folders (recursively preserving subfolders) and individual files
 * dropped together in a single drag-and-drop operation.
 *
 * Smart directory rule:
 * - If a single folder is dropped AND directly contains `index.html` at its top level
 *   (e.g. an entire project export folder with `index.html`, `content/`, `images/`),
 *   unwrap that outer wrapper so `index.html` lands in `current/index.html` and
 *   `content/`, `images/`, etc. land in `current/content/`, `current/images/`.
 * - If a single folder is dropped WITHOUT a top-level `index.html` (e.g. dropping
 *   `content/` or `images/` individually), KEEP the folder name so files land inside
 *   `current/content/...` and `current/images/...`.
 */
export async function extractItemsFromDataTransfer(
  dataTransfer: DataTransfer
): Promise<ExtractedUploadItem[]> {
  const items = Array.from(dataTransfer.items || []);
  const entries: FsEntry[] = [];

  for (const item of items) {
    const withEntry = item as DataTransferItem & { webkitGetAsEntry?: () => FsEntry | null };
    if (typeof withEntry.webkitGetAsEntry === 'function') {
      const entry = withEntry.webkitGetAsEntry();
      if (entry) entries.push(entry);
    }
  }

  if (entries.length > 0) {
    const isSingleRootFolder = entries.length === 1 && entries[0].isDirectory;
    const nested = await Promise.all(entries.map((entry) => readDirectoryEntry(entry, '')));
    const flat = nested.flat();

    if (isSingleRootFolder && hasTopLevelIndexHtml(flat.map((item) => item.relativePath), entries[0].name)) {
      const wrapperPrefix = `${entries[0].name}/`;
      return flat.map((item) => ({
        ...item,
        relativePath: item.relativePath.startsWith(wrapperPrefix)
          ? item.relativePath.slice(wrapperPrefix.length)
          : item.relativePath,
      }));
    }
    return flat;
  }

  return Array.from(dataTransfer.files || []).map((file) => {
    const withRel = file as File & { webkitRelativePath?: string };
    return {
      file,
      relativePath: withRel.webkitRelativePath || file.name,
      fromDirectory: Boolean(withRel.webkitRelativePath),
    };
  });
}

function extractItemsFromFolderInput(files: File[], alwaysKeepOuterFolder: boolean): ExtractedUploadItem[] {
  const rawPaths = files.map((file) => {
    const withRel = file as File & { webkitRelativePath?: string };
    return (withRel.webkitRelativePath || file.name).replace(/\\/g, '/').replace(/^\/+/, '');
  });

  // Detect whether the user selected the root export folder (which directly contains index.html)
  // vs. an individual subfolder like `content/` or `images/`.
  const firstSlash = rawPaths[0]?.indexOf('/') ?? -1;
  const commonRoot = firstSlash > 0 ? rawPaths[0].slice(0, firstSlash) : '';
  const allShareRoot =
    Boolean(commonRoot) && rawPaths.every((p) => p.startsWith(`${commonRoot}/`));
  const shouldStripOuter =
    !alwaysKeepOuterFolder && allShareRoot && hasTopLevelIndexHtml(rawPaths, commonRoot);

  return files.map((file, idx) => {
    let relPath = rawPaths[idx];
    if (shouldStripOuter) {
      relPath = relPath.slice(commonRoot.length + 1);
    }
    return {
      file,
      relativePath: relPath,
      fromDirectory: true,
    };
  });
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
  return `${(bytes / 1024).toFixed(1)} Ko`;
}

export function ImportFolderModal({
  open,
  initialItems,
  onClose,
  onImport,
}: ImportFolderModalProps) {
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const filesInputRef = useRef<HTMLInputElement | null>(null);

  const [staged, setStaged] = useState<StagedImportFile[]>([]);
  const [ignoredCount, setIgnoredCount] = useState(0);
  const [alwaysKeepOuterFolder, setAlwaysKeepOuterFolder] = useState(false);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [autoSyncIndex, setAutoSyncIndex] = useState(false);
  const [archiveLabel, setArchiveLabel] = useState('');
  const [dragging, setDragging] = useState(false);
  const [reading, setReading] = useState(false);
  const [readProgress, setReadProgress] = useState<{ done: number; total: number } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{
    currentChunk: number;
    totalChunks: number;
    sentFiles: number;
    totalFiles: number;
  } | null>(null);
  const [error, setError] = useState('');

  const ingestItems = async (incoming: ExtractedUploadItem[]) => {
    setError('');
    setReading(true);
    setReadProgress(incoming.length > 50 ? { done: 0, total: incoming.length } : null);
    try {
      const nextMap = new Map<string, StagedImportFile>();
      for (const existing of staged) {
        nextMap.set(existing.name, existing);
      }

      let ignored = 0;
      let totalBytes = Array.from(nextMap.values()).reduce((sum, f) => sum + f.sizeBytes, 0);

      for (let idx = 0; idx < incoming.length; idx++) {
        const item = incoming[idx];
        const cleanPath = sanitizeRelativePath(item.relativePath);
        if (!cleanPath) {
          ignored += 1;
          continue;
        }
        if (!nextMap.has(cleanPath) && nextMap.size >= MAX_IMPORT_FILES) {
          setError(`Import limité à ${MAX_IMPORT_FILES} fichiers par opération.`);
          break;
        }
        if (item.file.size > MAX_SINGLE_FILE_BYTES) {
          setError(`Le fichier ${item.relativePath} dépasse 25 Mo et a été ignoré.`);
          ignored += 1;
          continue;
        }
        if (totalBytes + item.file.size > MAX_TOTAL_BYTES) {
          setError('Taille totale maximale (250 Mo) atteinte pour un seul import.');
          break;
        }

        const ext = cleanPath.slice(cleanPath.lastIndexOf('.') + 1).toLowerCase();
        const isText = TEXT_EXTENSIONS.has(ext);
        const content = isText ? await item.file.text() : await readFileAsBase64(item.file);
        const lastSlash = cleanPath.lastIndexOf('/');

        const previous = nextMap.get(cleanPath);
        if (previous) {
          totalBytes -= previous.sizeBytes;
        }

        nextMap.set(cleanPath, {
          name: cleanPath,
          folder: lastSlash >= 0 ? cleanPath.slice(0, lastSlash) : '',
          content,
          encoding: isText ? 'utf8' : 'base64',
          sizeBytes: item.file.size,
          extension: ext,
          kind: getKind(ext),
        });
        totalBytes += item.file.size;

        if (incoming.length > 50 && (idx + 1) % 50 === 0) {
          setReadProgress({ done: idx + 1, total: incoming.length });
        }
      }

      const list = Array.from(nextMap.values()).sort((a, b) => {
        if (a.name === 'index.html') return -1;
        if (b.name === 'index.html') return 1;
        if (a.folder !== b.folder) {
          if (a.folder === '') return -1;
          if (b.folder === '') return 1;
          return a.folder.localeCompare(b.folder);
        }
        return a.name.localeCompare(b.name);
      });

      setStaged(list);
      setIgnoredCount((prev) => prev + ignored);
    } finally {
      setReading(false);
      setReadProgress(null);
    }
  };

  useEffect(() => {
    if (open && initialItems && initialItems.length > 0) {
      void ingestItems(initialItems);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialItems]);

  const stats = useMemo(() => {
    const folders = new Set<string>();
    const topLevelDirs = new Map<string, number>();
    const rootFiles: string[] = [];
    let html = 0;
    let css = 0;
    let js = 0;
    let docs = 0;
    let image = 0;
    let swf = 0;
    let bytes = 0;
    for (const f of staged) {
      if (f.folder) {
        folders.add(f.folder);
        const topDir = f.folder.split('/')[0];
        topLevelDirs.set(topDir, (topLevelDirs.get(topDir) || 0) + 1);
      } else {
        rootFiles.push(f.name);
      }
      if (f.kind === 'html') html += 1;
      else if (f.kind === 'css') css += 1;
      else if (f.kind === 'js') js += 1;
      else if (f.kind === 'pdf' || f.kind === 'docx' || f.kind === 'xlsx' || f.kind === 'xls') docs += 1;
      else if (f.kind === 'image') image += 1;
      else if (f.kind === 'swf') swf += 1;
      bytes += f.sizeBytes;
    }
    const topDirList = Array.from(topLevelDirs.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    return { folderCount: folders.size, topDirList, rootFiles, html, css, js, docs, image, swf, bytes };
  }, [staged]);

  if (!open) return null;

  const resetAndClose = () => {
    setStaged([]);
    setIgnoredCount(0);
    setArchiveLabel('');
    setError('');
    setDragging(false);
    onClose();
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    const extracted = await extractItemsFromDataTransfer(e.dataTransfer);
    if (extracted.length > 0) {
      await ingestItems(extracted);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (staged.length === 0) {
      setError('Ajoutez au moins un fichier (.html, .css, .png, .swf, .pdf, .docx, .xlsx, .xls) avant d’importer.');
      return;
    }
    if (staged.length > MAX_IMPORT_FILES) {
      setError(`Import limité à ${MAX_IMPORT_FILES} fichiers par opération.`);
      return;
    }
    setError('');
    setSubmitting(true);
    setUploadProgress(null);
    try {
      await onImport(
        {
          files: staged.map((f) => ({ name: f.name, content: f.content, encoding: f.encoding })),
          mode,
          autoSyncIndex,
          label: archiveLabel.trim() || undefined,
        },
        (progress) => setUploadProgress(progress)
      );
      resetAndClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de l’importation.');
    } finally {
      setSubmitting(false);
      setUploadProgress(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-folder-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-2xl flex-col rounded-xl border border-slate-200 bg-white shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 px-6 py-4">
          <div>
            <h2 id="import-folder-title" className="text-lg font-semibold text-slate-900">
              Importer votre répertoire de modélisation
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              <code className="font-mono">index.html</code> va à la racine de <code className="font-mono">current/</code> et
              chaque dossier importé (<code className="font-mono">content/</code>, <code className="font-mono">images/</code>, …)
              est conservé comme sous-dossier de <code className="font-mono">current/</code>.
            </p>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="Fermer"
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-1 flex-col overflow-y-auto p-6">
          {error && (
            <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700" role="alert">
              {error}
            </div>
          )}

          {/* Hidden native OS pickers (each has its own explicit button below) */}
          <input
            ref={folderInputRef}
            type="file"
            multiple
            webkitdirectory=""
            className="hidden"
            onChange={(e) => {
              const list = Array.from(e.target.files || []);
              if (list.length > 0) {
                void ingestItems(extractItemsFromFolderInput(list, alwaysKeepOuterFolder));
              }
              e.target.value = '';
            }}
          />
          <input
            ref={filesInputRef}
            type="file"
            multiple
            accept=".html,.htm,.css,.js,.png,.jpg,.jpeg,.gif,.svg,.webp,.ico,.swf,.pdf,.docx,.xlsx,.xls"
            className="hidden"
            onChange={(e) => {
              const list = Array.from(e.target.files || []);
              if (list.length > 0) {
                void ingestItems(
                  list.map((file) => ({ file, relativePath: file.name, fromDirectory: false }))
                );
              }
              e.target.value = '';
            }}
          />

          {/* Primary Method: Drag & Drop supports folders + files simultaneously without OS picker limits */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            className={`rounded-xl border-2 border-dashed p-5 text-center transition-colors ${
              dragging
                ? 'border-blue-600 bg-blue-50/70'
                : 'border-slate-300 bg-slate-50/70 hover:border-slate-400'
            }`}
          >
            <FolderUp className="mx-auto h-6 w-6 text-slate-500" />
            <p className="mt-2 text-sm font-medium text-slate-900">
              {reading
                ? readProgress
                  ? `Lecture des fichiers (${readProgress.done} / ${readProgress.total})...`
                  : 'Lecture des dossiers et fichiers en cours...'
                : 'Glissez-déposez plusieurs dossiers et fichiers ensemble ici'}
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Combinez plusieurs sous-dossiers et fichiers en un seul geste (jusqu’à 5 000 fichiers par import).
            </p>
          </div>

          {/* Explicit, separated OS pickers with honest descriptions */}
          <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => folderInputRef.current?.click()}
              className="flex items-start gap-3 rounded-lg border border-slate-200 bg-white p-3 text-left transition-colors hover:border-blue-400 hover:bg-blue-50/30"
            >
              <FolderPlus className="mt-0.5 h-4 w-4 shrink-0 text-blue-700" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900">Choisir un dossier entier</div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  Ouvre le sélecteur de dossier système et inclut tous ses sous-dossiers.
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => filesInputRef.current?.click()}
              className="flex items-start gap-3 rounded-lg border border-slate-200 bg-white p-3 text-left transition-colors hover:border-blue-400 hover:bg-blue-50/30"
            >
              <FileUp className="mt-0.5 h-4 w-4 shrink-0 text-slate-700" />
              <div className="min-w-0">
                <div className="text-xs font-semibold text-slate-900">Choisir des fichiers</div>
                <div className="mt-0.5 text-[11px] text-slate-500">
                  Ouvre le sélecteur de fichiers (.html, .css, .png, .swf, .pdf, .docx, .xlsx, .xls) à ajouter au lot.
                </div>
              </div>
            </button>
          </div>

          <label className="mt-2.5 inline-flex items-center gap-2 text-[11px] text-slate-500 cursor-pointer">
            <input
              type="checkbox"
              checked={alwaysKeepOuterFolder}
              onChange={(e) => setAlwaysKeepOuterFolder(e.target.checked)}
              className="h-3.5 w-3.5 rounded border-slate-300 text-blue-700"
            />
            <span>
              Toujours garder le nom du dossier parent (par défaut, un dossier sans <code className="font-mono">index.html</code> comme{' '}
              <code className="font-mono">content</code> ou <code className="font-mono">images</code> est déjà conservé tel quel dans{' '}
              <code className="font-mono">current/</code>)
            </span>
          </label>

          {/* Staged Files & Subfolders Summary */}
          {staged.length > 0 && (
            <div className="mt-5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 tabular-nums">
                <div>
                  <span className="font-semibold text-slate-900">{staged.length} fichier(s)</span>
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span>{formatSize(stats.bytes)}</span>
                  {stats.folderCount > 0 && (
                    <>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span>{stats.folderCount} sous-dossier(s)</span>
                    </>
                  )}
                  <span className="mx-1.5" aria-hidden="true">·</span>
                  <span>
                    {stats.html} HTML · {stats.css} CSS
                    {stats.js > 0 ? ` · ${stats.js} JS` : ''}
                    {stats.docs > 0 ? ` · ${stats.docs} Doc(s)` : ''} · {stats.image} Img · {stats.swf} SWF
                  </span>
                  {ignoredCount > 0 && (
                    <>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span className="text-slate-500">{ignoredCount} ignoré(s)</span>
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setStaged([]);
                    setIgnoredCount(0);
                  }}
                  className="text-xs font-medium text-slate-500 hover:text-red-700"
                >
                  Vider la liste
                </button>
              </div>

              {/* Explicit Destination Preview in current/ */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-xs">
                <div className="font-medium text-slate-700">Destination dans <code className="font-mono">current/</code> :</div>
                <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 font-mono text-[11px] text-slate-600">
                  {stats.rootFiles.length > 0 && (
                    <span>
                      current/ ({stats.rootFiles.slice(0, 3).join(', ')}
                      {stats.rootFiles.length > 3 ? ` +${stats.rootFiles.length - 3}` : ''})
                    </span>
                  )}
                  {stats.topDirList.map(([dirName, count]) => (
                    <span key={dirName} className="text-blue-800">
                      current/{dirName}/ ({count})
                    </span>
                  ))}
                </div>
              </div>

              <div className="max-h-44 overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
                {staged.slice(0, MAX_PREVIEW_ROWS).map((file) => (
                  <div
                    key={file.name}
                    className="flex items-center justify-between gap-3 px-3.5 py-2 text-xs"
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      {file.folder && <Folder className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
                      <span className="truncate font-mono text-slate-800">{file.name}</span>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      <span className="font-mono text-[11px] uppercase text-slate-400">
                        {file.extension}
                      </span>
                      <span className="font-mono text-slate-500 tabular-nums">
                        {formatSize(file.sizeBytes)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setStaged((prev) => prev.filter((item) => item.name !== file.name))}
                        aria-label={`Retirer ${file.name}`}
                        className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-red-600"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
                {staged.length > MAX_PREVIEW_ROWS && (
                  <div className="bg-slate-50 px-3.5 py-2 text-center text-[11px] text-slate-500 tabular-nums">
                    Affichage des {MAX_PREVIEW_ROWS} premiers fichiers sur {staged.length} (tous seront importés).
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Import Mode & Options */}
          <div className="mt-5 space-y-4 border-t border-slate-100 pt-4">
            <div>
              <span className="block text-xs font-medium text-slate-700">Mode d’importation</span>
              <div className="mt-1.5 grid grid-cols-1 gap-1 rounded-lg bg-slate-100 p-1 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setMode('merge')}
                  className={`rounded-md px-3 py-2 text-xs font-medium transition-colors ${
                    mode === 'merge'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Fusionner dans current/ (recommandé)
                </button>
                <button
                  type="button"
                  onClick={() => setMode('replace')}
                  className={`rounded-md px-3 py-2 text-xs font-medium transition-colors ${
                    mode === 'replace'
                      ? 'bg-white text-slate-900 shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Remplacer tout current/
                </button>
              </div>
            </div>

            <label className="flex items-start gap-2.5 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={autoSyncIndex}
                onChange={(e) => setAutoSyncIndex(e.target.checked)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              <span>
                Écraser et régénérer <code className="font-mono">current/index.html</code> automatiquement (laissez décoché pour conserver votre propre <code className="font-mono">index.html</code>)
              </span>
            </label>

            <div>
              <label htmlFor="import-archive-label" className="block text-xs font-medium text-slate-700">
                Libellé de l’archive parente (optionnel)
              </label>
              <input
                id="import-archive-label"
                type="text"
                value={archiveLabel}
                onChange={(e) => setArchiveLabel(e.target.value)}
                placeholder="Ex. Avant import du dossier de test"
                className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-600 focus:outline-none focus:ring-2 focus:ring-blue-600/20"
              />
            </div>
          </div>

          <div className="mt-6 flex items-center justify-end gap-3 border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={resetAndClose}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submitting || staged.length === 0}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
            >
              <Upload className="h-4 w-4" />
              {submitting
                ? uploadProgress && uploadProgress.totalChunks > 1
                  ? `Importation (lot ${uploadProgress.currentChunk}/${uploadProgress.totalChunks})...`
                  : 'Importation...'
                : `Importer ${staged.length > 0 ? `(${staged.length})` : ''}`}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
