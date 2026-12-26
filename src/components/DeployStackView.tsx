import React, { useMemo, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import type { StackFile } from '../types';

interface DeployStackViewProps {
  stackFiles: StackFile[];
}

export function DeployStackView({ stackFiles }: DeployStackViewProps) {
  const categories = useMemo(() => {
    const unique = Array.from(new Set(stackFiles.map((f) => f.category)));
    return ['Tous', ...unique];
  }, [stackFiles]);

  const [selectedCategory, setSelectedCategory] = useState('Tous');
  const [selectedPath, setSelectedPath] = useState(stackFiles[0]?.path || '');
  const [copied, setCopied] = useState(false);

  const filteredFiles = useMemo(() => {
    if (selectedCategory === 'Tous') return stackFiles;
    return stackFiles.filter((f) => f.category === selectedCategory);
  }, [stackFiles, selectedCategory]);

  const activeFile =
    filteredFiles.find((f) => f.path === selectedPath) || filteredFiles[0] || null;

  const handleCopy = async () => {
    if (!activeFile) return;
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleDownload = () => {
    if (!activeFile) return;
    const blob = new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = activeFile.path.split('/').pop() || 'config.txt';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-200 pb-6">
        <p className="font-mono text-xs text-slate-500">
          Architecture production · Go 1.23 · Vue.js 3 · Docker · CrowdSec · Let&apos;s Encrypt
        </p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
          Stack Go / Vue.js &amp; déploiement Docker sécurisé
        </h1>
        <p className="mt-1.5 max-w-3xl text-sm text-slate-600">
          Tous les fichiers de déploiement sont générés dans le dépôt <code className="font-mono text-xs">deploy/</code> :
          API Go avec connexion par liste blanche (mots de passe 48h) et historique Git local, interface Vue.js 3, orchestration
          Docker Compose, protection IPS CrowdSec + Bouncer et certificats automatiques Let&apos;s Encrypt via Traefik v3.
        </p>
      </div>

      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
              <th className="px-4 py-3">Composant</th>
              <th className="px-4 py-3">Technologie</th>
              <th className="px-4 py-3">Responsabilité clé</th>
              <th className="px-4 py-3">Fichier principal</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-xs">
            <tr>
              <td className="px-4 py-3 font-medium text-slate-900">Backend API</td>
              <td className="px-4 py-3 text-slate-600">Go 1.23 (Alpine + Git)</td>
              <td className="px-4 py-3 text-slate-600">Répertoire HTML/CSS/médias, commits Git locaux &amp; liste blanche 48h</td>
              <td className="px-4 py-3 font-mono text-slate-700">deploy/backend/main.go</td>
            </tr>
            <tr>
              <td className="px-4 py-3 font-medium text-slate-900">Frontend SPA</td>
              <td className="px-4 py-3 text-slate-600">Vue.js 3 + Nginx</td>
              <td className="px-4 py-3 text-slate-600">Navigation responsive index.html, éditeur &amp; restauration</td>
              <td className="px-4 py-3 font-mono text-slate-700">deploy/frontend/src/App.vue</td>
            </tr>
            <tr>
              <td className="px-4 py-3 font-medium text-slate-900">TLS &amp; Reverse Proxy</td>
              <td className="px-4 py-3 text-slate-600">Traefik v3 + ACME</td>
              <td className="px-4 py-3 text-slate-600">Gestion automatique des certificats Let&apos;s Encrypt HTTPS</td>
              <td className="px-4 py-3 font-mono text-slate-700">deploy/traefik/traefik.yml</td>
            </tr>
            <tr>
              <td className="px-4 py-3 font-medium text-slate-900">Défense IPS</td>
              <td className="px-4 py-3 text-slate-600">CrowdSec + Bouncer</td>
              <td className="px-4 py-3 text-slate-600">Analyse des logs Traefik JSON et blocage IP ForwardAuth</td>
              <td className="px-4 py-3 font-mono text-slate-700">deploy/crowdsec/acquis.yaml</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-slate-100 p-1">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap ${
                selectedCategory === cat
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          <div className="space-y-1 rounded-xl border border-slate-200 bg-white p-3 lg:col-span-4">
            {filteredFiles.map((file) => {
              const isSelected = activeFile?.path === file.path;
              return (
                <button
                  key={file.path}
                  type="button"
                  onClick={() => setSelectedPath(file.path)}
                  className={`flex w-full flex-col rounded-lg px-3 py-2 text-left transition-colors ${
                    isSelected ? 'bg-blue-50 text-blue-900' : 'text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <span className="truncate font-mono text-xs font-medium">{file.path}</span>
                  <span className="mt-0.5 text-[11px] text-slate-500">{file.category}</span>
                </button>
              );
            })}
          </div>

          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white lg:col-span-8">
            {activeFile ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5">
                  <div className="font-mono text-xs font-medium text-slate-800">{activeFile.path}</div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={handleCopy}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied ? 'Copié' : 'Copier'}
                    </button>
                    <button
                      type="button"
                      onClick={handleDownload}
                      className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Télécharger
                    </button>
                  </div>
                </div>
                <pre className="max-h-[560px] overflow-auto bg-slate-950 p-4 font-mono text-xs leading-relaxed text-slate-100">
                  {activeFile.content}
                </pre>
              </>
            ) : (
              <div className="p-8 text-center text-sm text-slate-500">
                Aucun fichier de déploiement disponible.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
