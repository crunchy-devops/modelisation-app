<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';

interface FileSummary {
  name: string;
  extension: 'html' | 'css';
  sizeBytes: number;
  updatedAt: string;
  isIndex: boolean;
}

interface ArchiveManifest {
  id: string;
  versionNumber: number;
  label: string;
  author: string;
  createdAt: string;
  fileCount: number;
  parentPath: string;
}

const activeTab = ref<'preview' | 'editor' | 'archives'>('preview');
const files = ref<FileSummary[]>([]);
const archives = ref<ArchiveManifest[]>([]);
const selectedFile = ref<string>('index.html');
const fileContent = ref<string>('');
const previewNonce = ref<number>(Date.now());
const bearerToken = ref<string>('');
const userEmail = ref<string>('');
const statusMessage = ref<string>('');

const htmlFiles = computed(() => files.value.filter((f) => f.extension === 'html'));
const cssFiles = computed(() => files.value.filter((f) => f.extension === 'css'));

async function fetchFiles() {
  const res = await fetch('/api/files');
  const data = await res.json();
  files.value = data.files ?? [];
}

async function fetchArchives() {
  const res = await fetch('/api/archives');
  const data = await res.json();
  archives.value = data.archives ?? [];
}

async function openFile(name: string) {
  selectedFile.value = name;
  const res = await fetch(`/api/files/${encodeURIComponent(name)}`);
  const data = await res.json();
  fileContent.value = data.content ?? '';
}

async function saveCurrentFile() {
  if (!bearerToken.value) {
    statusMessage.value = 'Veuillez vous connecter via la liste blanche (mot de passe 48h) avant de sauvegarder.';
    return;
  }
  const res = await fetch(`/api/files/${encodeURIComponent(selectedFile.value)}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${bearerToken.value}`,
    },
    body: JSON.stringify({ content: fileContent.value }),
  });
  if (res.ok) {
    statusMessage.value = 'Fichier sauvegardé et enregistré dans l’historique Git local.';
    previewNonce.value = Date.now();
    await Promise.all([fetchFiles(), fetchArchives()]);
  }
}

async function restoreArchive(id: string) {
  if (!bearerToken.value) {
    statusMessage.value = 'Connexion par liste blanche requise pour restaurer un commit.';
    return;
  }
  const res = await fetch(`/api/archives/${encodeURIComponent(id)}/restore`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${bearerToken.value}` },
  });
  if (res.ok) {
    statusMessage.value = `Archive ${id} restaurée avec succès.`;
    previewNonce.value = Date.now();
    await Promise.all([fetchFiles(), fetchArchives(), openFile(selectedFile.value)]);
  }
}

onMounted(async () => {
  await Promise.all([fetchFiles(), fetchArchives()]);
  await openFile('index.html');
});
</script>

<template>
  <div class="min-h-screen bg-slate-50 text-slate-900">
    <header class="flex items-center justify-between gap-8 border-b border-slate-200 bg-white px-6 py-4">
      <span class="text-lg font-bold tracking-tight whitespace-nowrap">modelisation-app</span>
      <nav class="flex items-center gap-6 text-sm font-medium text-slate-600">
        <button @click="activeTab = 'preview'" :class="activeTab === 'preview' ? 'text-blue-700' : 'hover:text-slate-900'">
          Navigation index.html
        </button>
        <button @click="activeTab = 'editor'" :class="activeTab === 'editor' ? 'text-blue-700' : 'hover:text-slate-900'">
          Éditeur HTML/CSS
        </button>
        <button @click="activeTab = 'archives'" :class="activeTab === 'archives' ? 'text-blue-700' : 'hover:text-slate-900'">
          Archives parentes ({{ archives.length }})
        </button>
      </nav>
      <span class="text-xs text-slate-500 whitespace-nowrap">
        {{ userEmail || 'Lecture seule (accès liste blanche requis pour éditer)' }}
      </span>
    </header>

    <div class="mx-auto grid max-w-7xl grid-cols-1 gap-6 p-6 lg:grid-cols-12">
      <aside class="lg:col-span-3 space-y-6 rounded-xl border border-slate-200 bg-white p-4">
        <div>
          <h2 class="text-xs font-semibold text-slate-500">Pages HTML ({{ htmlFiles.length }})</h2>
          <ul class="mt-2 space-y-1">
            <li v-for="file in htmlFiles" :key="file.name">
              <button
                @click="openFile(file.name)"
                class="w-full rounded-lg px-3 py-2 text-left text-sm transition-colors"
                :class="selectedFile === file.name ? 'bg-blue-50 font-semibold text-blue-700' : 'hover:bg-slate-100'"
              >
                {{ file.name }}
              </button>
            </li>
          </ul>
        </div>
        <div>
          <h2 class="text-xs font-semibold text-slate-500">Feuilles CSS ({{ cssFiles.length }})</h2>
          <ul class="mt-2 space-y-1">
            <li v-for="file in cssFiles" :key="file.name">
              <button
                @click="openFile(file.name)"
                class="w-full rounded-lg px-3 py-2 text-left text-sm transition-colors"
                :class="selectedFile === file.name ? 'bg-blue-50 font-semibold text-blue-700' : 'hover:bg-slate-100'"
              >
                {{ file.name }}
              </button>
            </li>
          </ul>
        </div>
      </aside>

      <main class="lg:col-span-9 rounded-xl border border-slate-200 bg-white p-6">
        <p v-if="statusMessage" class="mb-4 text-sm text-blue-700">{{ statusMessage }}</p>

        <iframe
          v-if="activeTab === 'preview'"
          :src="`/preview/${selectedFile.endsWith('.html') ? selectedFile : 'index.html'}?t=${previewNonce}`"
          sandbox="allow-same-origin"
          class="h-[72vh] w-full rounded-lg border border-slate-200"
          title="Aperçu HTML"
        />

        <div v-else-if="activeTab === 'editor'" class="space-y-4">
          <div class="flex items-center justify-between">
            <h2 class="font-semibold">{{ selectedFile }}</h2>
            <button @click="saveCurrentFile" class="rounded-lg bg-blue-700 px-4 py-2 text-sm font-medium text-white hover:bg-blue-800">
              Sauvegarder et archiver
            </button>
          </div>
          <textarea
            v-model="fileContent"
            rows="22"
            class="w-full rounded-lg border border-slate-200 bg-slate-950 p-4 font-mono text-sm text-slate-100"
          />
        </div>

        <div v-else class="space-y-3">
          <h2 class="text-lg font-semibold">Versions archivées dans le répertoire parent</h2>
          <div v-for="arch in archives" :key="arch.id" class="flex items-center justify-between border-b border-slate-100 py-3">
            <div>
              <div class="font-medium">v{{ arch.versionNumber }} — {{ arch.label }}</div>
              <div class="text-xs text-slate-500">{{ arch.parentPath }} · {{ arch.fileCount }} fichiers · {{ arch.createdAt }}</div>
            </div>
            <button @click="restoreArchive(arch.id)" class="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium hover:bg-slate-100">
              Restaurer
            </button>
          </div>
        </div>
      </main>
    </div>
  </div>
</template>
