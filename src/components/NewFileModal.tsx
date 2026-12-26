import React, { useState } from 'react';
import { FilePlus2, X } from 'lucide-react';

interface NewFileModalProps {
  open: boolean;
  onClose: () => void;
  onCreate: (name: string, content: string) => Promise<void>;
}

function buildStarterContent(name: string): string {
  if (name.endsWith('.css')) {
    return `/* Feuille de style : ${name} */\n\n.section-custom {\n  background: #ffffff;\n  border: 1px solid #e2e8f0;\n  border-radius: 10px;\n  padding: 1.5rem;\n}\n`;
  }
  const title = name
    .replace(/\.html$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());

  return `<!doctype html>
<html lang="fr">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${title} — modelisation-app</title>
    <link rel="stylesheet" href="styles.css" />
  </head>
  <body>
    <header class="topbar">
      <a class="brand" href="index.html">modelisation-app</a>
      <nav class="nav">
        <a href="index.html">Sommaire</a>
        <a href="${name}" class="active">${title}</a>
      </nav>
    </header>
    <main class="container">
      <h1>${title}</h1>
      <p class="lead">Nouvelle page HTML créée dans le répertoire de modélisation.</p>
      <div class="diagram">
        <h2>Spécification</h2>
        <p>Modifiez ce fichier depuis l'éditeur puis synchronisez <code>index.html</code> pour mettre à jour le sommaire.</p>
      </div>
      <footer class="footer">
        <span>${name}</span>
        <a href="index.html">Retour au sommaire</a>
      </footer>
    </main>
  </body>
</html>
`;
}

export function NewFileModal({ open, onClose, onCreate }: NewFileModalProps) {
  const [baseName, setBaseName] = useState('');
  const [extension, setExtension] = useState<'html' | 'css'>('html');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  if (!open) return null;

  const fullName = `${baseName.trim().toLowerCase().replace(/\.(html|css)$/i, '')}.${extension}`;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!/^[a-z0-9][a-z0-9._-]{0,60}$/.test(baseName.trim().toLowerCase().replace(/\.(html|css)$/i, ''))) {
      setError('Utilisez uniquement des lettres minuscules, chiffres et tirets (ex. schema-reseau).');
      return;
    }
    setSubmitting(true);
    try {
      await onCreate(fullName, buildStarterContent(fullName));
      setBaseName('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la création.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-file-title"
    >
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-6 shadow-xl">
        <div className="flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
          <div>
            <h2 id="new-file-title" className="text-lg font-semibold text-slate-900">
              Nouveau fichier HTML ou CSS
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              L’état actuel du répertoire est automatiquement archivé dans le dossier parent avant création.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Fermer"
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {error && (
          <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <span className="block text-xs font-medium text-slate-700">Type de fichier</span>
            <div className="mt-1.5 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setExtension('html')}
                className={`rounded-md px-3 py-2 text-xs font-medium transition-colors ${
                  extension === 'html'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Page HTML (.html)
              </button>
              <button
                type="button"
                onClick={() => setExtension('css')}
                className={`rounded-md px-3 py-2 text-xs font-medium transition-colors ${
                  extension === 'css'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Feuille CSS (.css)
              </button>
            </div>
          </div>

          <div>
            <label htmlFor="new-filename" className="block text-xs font-medium text-slate-700">
              Nom du fichier
            </label>
            <div className="mt-1.5 flex items-center rounded-lg border border-slate-300 bg-white focus-within:border-blue-600 focus-within:ring-2 focus-within:ring-blue-600/20">
              <input
                id="new-filename"
                type="text"
                required
                value={baseName}
                onChange={(e) => setBaseName(e.target.value)}
                placeholder={extension === 'html' ? 'schema-reseau' : 'composants'}
                className="w-full rounded-l-lg bg-transparent px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
              />
              <span className="border-l border-slate-200 px-3 py-2.5 font-mono text-xs text-slate-500">
                .{extension}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-end gap-3 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-200 px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              Annuler
            </button>
            <button
              type="submit"
              disabled={submitting || !baseName.trim()}
              className="inline-flex items-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-800 disabled:opacity-60"
            >
              <FilePlus2 className="h-4 w-4" />
              {submitting ? 'Création...' : 'Créer le fichier'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
