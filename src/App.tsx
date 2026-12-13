import { useEffect, useRef, useState } from 'react';
import { Download } from 'lucide-react';
import { UploadSection } from './components/UploadSection';
import { TocWorkspace } from './components/TocWorkspace';
import { TranslationWorkbench } from './components/TranslationWorkbench';
import { FinalAssemblyView } from './components/FinalAssemblyView';
import {
  DEFAULT_MODEL_QUEUE,
  type ModelId,
  type TocExtractionResult,
  type TocSection,
  type TranslationChunk,
  type TranslationStyle,
  type UploadedPdfInfo,
} from './types';
import { parseJsonResponseSafe } from './utils/safeFetchJson';

type ActiveTab = 'upload' | 'toc' | 'translate' | 'assembly';

const STORAGE_KEY = 'doctranslate_md_session_v1';

interface SavedSession {
  pdfInfo: UploadedPdfInfo | null;
  tocResult: TocExtractionResult | null;
  chunks: TranslationChunk[];
  customInstructions: string;
  modelId?: ModelId;
  translationStyle?: TranslationStyle;
}

function loadSavedSession(): SavedSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedSession;
    return {
      pdfInfo: parsed.pdfInfo ?? null,
      tocResult: parsed.tocResult ?? null,
      chunks: Array.isArray(parsed.chunks)
        ? parsed.chunks.map((c) =>
            c.status === 'translating' ? { ...c, status: 'pending' as const } : c
          )
        : [],
      customInstructions: parsed.customInstructions ?? '',
      modelId: DEFAULT_MODEL_QUEUE.includes(parsed.modelId as ModelId)
        ? (parsed.modelId as ModelId)
        : 'gemini-3.6-flash',
      translationStyle: parsed.translationStyle ?? 'simple',
    };
  } catch {
    return null;
  }
}

export default function App() {
  const initial = loadSavedSession();

  const [activeTab, setActiveTab] = useState<ActiveTab>(
    initial?.pdfInfo ? 'toc' : 'upload'
  );
  const [pdfInfo, setPdfInfo] = useState<UploadedPdfInfo | null>(
    initial?.pdfInfo ?? null
  );
  const [tocResult, setTocResult] = useState<TocExtractionResult | null>(
    initial?.tocResult ?? null
  );
  const [chunks, setChunks] = useState<TranslationChunk[]>(initial?.chunks ?? []);
  const [selectedChunkId, setSelectedChunkId] = useState<string | null>(
    initial?.chunks?.[0]?.id ?? null
  );
  const [customInstructions, setCustomInstructions] = useState<string>(
    initial?.customInstructions ?? ''
  );
  const [modelId, setModelId] = useState<ModelId>(
    initial?.modelId ?? 'gemini-3.6-flash'
  );
  const [translationStyle, setTranslationStyle] = useState<TranslationStyle>(
    initial?.translationStyle ?? 'simple'
  );
  const [isBatchRunning, setIsBatchRunning] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const stopBatchRef = useRef(false);
  const chunksRef = useRef(chunks);
  chunksRef.current = chunks;

  useEffect(() => {
    try {
      const payload: SavedSession = {
        pdfInfo,
        tocResult,
        chunks,
        customInstructions,
        modelId,
        translationStyle,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // Ignore storage quota issues
    }
  }, [pdfInfo, tocResult, chunks, customInstructions, modelId, translationStyle]);

  const handleUploaded = (info: UploadedPdfInfo) => {
    setPdfInfo(info);
    setTocResult(null);
    setChunks([]);
    setSelectedChunkId(null);
    if (info.fileType === 'text') {
      setModelId('gemini-3.6-flash');
      setTranslationStyle('simple');
    }
    setActiveTab('toc');
  };

  const handleUpdateSections = (sections: TocSection[]) => {
    if (!tocResult) return;
    const tocLines = sections.map((s) => {
      const indent = s.level === 2 ? '  ' : '';
      const printedInfo = s.printedPageStart
        ? ` (в отчёте стр. ${s.printedPageStart})`
        : '';
      return `${indent}- **${s.titleRu}** — стр. PDF ${s.pdfStartPage}–${s.pdfEndPage}${printedInfo}`;
    });
    setTocResult({
      ...tocResult,
      sections,
      tocMarkdown: `# ${tocResult.documentTitle}\n\n## Оглавление\n\n${tocLines.join('\n')}\n`,
    });
  };

  const handleEnqueueChunks = (
    items: Array<{ title: string; startPage: number; endPage: number }>,
    replaceQueue: boolean
  ) => {
    const created: TranslationChunk[] = items.map((item, idx) => ({
      id: `chunk-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 7)}`,
      title: item.title,
      startPage: item.startPage,
      endPage: item.endPage,
      status: 'pending',
      markdown: '',
    }));

    if (replaceQueue) {
      setChunks(created);
      setSelectedChunkId(created[0]?.id ?? null);
    } else {
      setChunks((prev) => [...prev, ...created]);
      if (!selectedChunkId && created[0]) {
        setSelectedChunkId(created[0].id);
      }
    }
    setActiveTab('translate');
  };

  const runSingleTranslation = async (chunkId: string): Promise<boolean> => {
    if (!pdfInfo) return false;
    const target = chunksRef.current.find((c) => c.id === chunkId);
    if (!target) return false;

    setSelectedChunkId(chunkId);
    setChunks((prev) =>
      prev.map((c) =>
        c.id === chunkId
          ? { ...c, status: 'translating', markdown: '', errorMessage: undefined }
          : c
      )
    );

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const response = await fetch('/api/pdf/translate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docId: pdfInfo.docId,
          startPage: target.startPage,
          endPage: target.endPage,
          sectionTitle: target.title,
          customInstructions,
          modelId,
          modelQueue: [
            modelId,
            ...DEFAULT_MODEL_QUEUE.filter((m) => m !== modelId),
          ],
          style: translationStyle,
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        await parseJsonResponseSafe(response);
        throw new Error(`Ошибка запуска перевода (HTTP ${response.status}).`);
      }

      const contentType = response.headers.get('content-type') || '';
      if (contentType.includes('text/html')) {
        throw new Error(
          'Сервер вернул HTML-страницу вместо потока перевода. Подождите пару секунд и повторите.'
        );
      }

      if (!response.body) {
        throw new Error('Сервер не вернул поток данных.');
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let accumulated = '';
      let streamError: string | null = null;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const lines = buffer.split('\n\n');
        buffer = lines.pop() ?? '';

        for (const block of lines) {
          const trimmed = block.trim();
          if (!trimmed.startsWith('data:')) continue;
          const jsonStr = trimmed.slice(5).trim();
          if (!jsonStr) continue;
          try {
            const evt = JSON.parse(jsonStr) as {
              type: 'chunk' | 'done' | 'error' | 'status' | 'model' | 'reset_chunk';
              text?: string;
              error?: string;
              message?: string;
              model?: string;
            };
            if (evt.type === 'reset_chunk') {
              accumulated = '';
              setChunks((prev) =>
                prev.map((c) =>
                  c.id === chunkId ? { ...c, markdown: '' } : c
                )
              );
            } else if (evt.type === 'model' && evt.model) {
              setChunks((prev) =>
                prev.map((c) =>
                  c.id === chunkId ? { ...c, usedModel: evt.model, statusNote: undefined } : c
                )
              );
            } else if (evt.type === 'status' && evt.message) {
              setChunks((prev) =>
                prev.map((c) =>
                  c.id === chunkId ? { ...c, statusNote: evt.message } : c
                )
              );
            } else if (evt.type === 'chunk' && evt.text) {
              accumulated += evt.text;
              setChunks((prev) =>
                prev.map((c) =>
                  c.id === chunkId ? { ...c, markdown: accumulated, statusNote: undefined } : c
                )
              );
            } else if (evt.type === 'error') {
              streamError = evt.error || 'Ошибка во время потокового перевода.';
            }
          } catch {
            // Ignore malformed partial SSE line
          }
        }
      }

      if (streamError) {
        throw new Error(streamError);
      }

      setChunks((prev) =>
        prev.map((c) =>
          c.id === chunkId
            ? {
                ...c,
                status: 'done',
                statusNote: undefined,
                markdown: accumulated,
                updatedAt: new Date().toISOString(),
              }
            : c
        )
      );
      return true;
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      setChunks((prev) =>
        prev.map((c) =>
          c.id === chunkId
            ? {
                ...c,
                status: isAbort ? 'pending' : 'error',
                errorMessage: isAbort
                  ? 'Перевод остановлен пользователем.'
                  : err instanceof Error
                    ? err.message
                    : 'Ошибка перевода.',
              }
            : c
        )
      );
      return false;
    } finally {
      abortControllerRef.current = null;
    }
  };

  const handleStopTranslation = () => {
    stopBatchRef.current = true;
    abortControllerRef.current?.abort();
    setIsBatchRunning(false);
  };

  const handleStartBatch = async () => {
    if (isBatchRunning) return;
    stopBatchRef.current = false;
    setIsBatchRunning(true);

    const queueIds = chunksRef.current
      .filter((c) => c.status === 'pending' || c.status === 'error')
      .map((c) => c.id);

    const failedIds: string[] = [];

    for (let idx = 0; idx < queueIds.length; idx++) {
      if (stopBatchRef.current) break;
      const id = queueIds[idx];
      const ok = await runSingleTranslation(id);
      if (!ok) {
        if (stopBatchRef.current) break;
        failedIds.push(id);
      }
      // Small cooldown between chunks to preserve free-tier RPM/TPM headroom
      if (idx < queueIds.length - 1 && !stopBatchRef.current) {
        await new Promise((r) => setTimeout(r, 3000));
      }
    }

    // Automatic recovery pass for any slices that failed due to burst limits
    if (failedIds.length > 0 && !stopBatchRef.current) {
      await new Promise((r) => setTimeout(r, 15000));
      for (let idx = 0; idx < failedIds.length; idx++) {
        if (stopBatchRef.current) break;
        await runSingleTranslation(failedIds[idx]);
        if (idx < failedIds.length - 1 && !stopBatchRef.current) {
          await new Promise((r) => setTimeout(r, 3000));
        }
      }
    }

    setIsBatchRunning(false);

    // If every chunk succeeded hands-free, move straight to the assembled .md view
    if (
      !stopBatchRef.current &&
      chunksRef.current.length > 0 &&
      chunksRef.current.every((c) => c.status === 'done')
    ) {
      setActiveTab('assembly');
    }
  };

  const handleQuickDownload = () => {
    const done = chunks
      .filter((c) => c.status === 'done' && c.markdown.trim().length > 0)
      .sort((a, b) => a.startPage - b.startPage);

    if (done.length === 0) {
      setActiveTab(pdfInfo ? 'translate' : 'upload');
      return;
    }

    const parts: string[] = [];
    if (tocResult?.tocMarkdown) {
      parts.push(tocResult.tocMarkdown.trim());
    }
    for (const chunk of done) {
      if (translationStyle === 'simple') {
        parts.push(chunk.markdown.trim());
      } else {
        parts.push(
          `<!-- Фрагмент: ${chunk.title} (стр. PDF ${chunk.startPage}–${chunk.endPage}) -->\n\n${chunk.markdown.trim()}`
        );
      }
    }
    const content = parts.join('\n\n---\n\n') + '\n';
    const baseName = pdfInfo ? pdfInfo.fileName.replace(/\.(pdf|md|markdown|txt)$/i, '') : 'report';
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const suffix = translationStyle === 'original_md' ? '_original.md' : '_ru.md';
    a.download = `${baseName}${suffix}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const doneChunksCount = chunks.filter((c) => c.status === 'done').length;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Bar: strict 3-zone contract */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-xs">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-8 px-6 py-3.5">
          <button
            type="button"
            onClick={() => setActiveTab('upload')}
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            DocTranslate MD
          </button>

          <nav className="flex items-center gap-6 overflow-x-auto text-sm font-medium">
            <button
              type="button"
              onClick={() => setActiveTab('upload')}
              className={`border-b-2 py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                activeTab === 'upload'
                  ? 'border-blue-600 text-slate-900'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Загрузка
            </button>
            <button
              type="button"
              disabled={!pdfInfo}
              onClick={() => setActiveTab('toc')}
              className={`border-b-2 py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                activeTab === 'toc'
                  ? 'border-blue-600 text-slate-900'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Оглавление
            </button>
            <button
              type="button"
              disabled={!pdfInfo}
              onClick={() => setActiveTab('translate')}
              className={`border-b-2 py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                activeTab === 'translate'
                  ? 'border-blue-600 text-slate-900'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Перевод{chunks.length > 0 ? ` (${doneChunksCount}/${chunks.length})` : ''}
            </button>
            <button
              type="button"
              disabled={!pdfInfo}
              onClick={() => setActiveTab('assembly')}
              className={`border-b-2 py-1 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:cursor-not-allowed disabled:opacity-40 ${
                activeTab === 'assembly'
                  ? 'border-blue-600 text-slate-900'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              Итоговый .md
            </button>
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={handleQuickDownload}
              disabled={doneChunksCount === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-medium text-white transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300 whitespace-nowrap shrink-0"
            >
              <Download className="h-3.5 w-3.5" />
              Скачать .md
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 px-6 py-8">
        {activeTab === 'upload' && (
          <UploadSection
            uploadedPdf={pdfInfo}
            onUploaded={handleUploaded}
            onGoToToc={() => setActiveTab('toc')}
          />
        )}

        {activeTab === 'toc' && pdfInfo && (
          <TocWorkspace
            pdfInfo={pdfInfo}
            modelId={modelId}
            tocResult={tocResult}
            onTocExtracted={setTocResult}
            onUpdateSections={handleUpdateSections}
            onEnqueueChunks={handleEnqueueChunks}
          />
        )}

        {activeTab === 'translate' && pdfInfo && (
          <TranslationWorkbench
            chunks={chunks}
            selectedChunkId={selectedChunkId}
            onSelectChunk={setSelectedChunkId}
            isBatchRunning={isBatchRunning}
            modelId={modelId}
            onModelChange={setModelId}
            translationStyle={translationStyle}
            onTranslationStyleChange={setTranslationStyle}
            customInstructions={customInstructions}
            onCustomInstructionsChange={setCustomInstructions}
            onTranslateChunk={runSingleTranslation}
            onStopTranslation={handleStopTranslation}
            onStartBatch={handleStartBatch}
            onRemoveChunk={(id) =>
              setChunks((prev) => prev.filter((c) => c.id !== id))
            }
            onClearQueue={() => {
              setChunks([]);
              setSelectedChunkId(null);
            }}
            onUpdateChunkMarkdown={(id, markdown) =>
              setChunks((prev) =>
                prev.map((c) => (c.id === id ? { ...c, markdown } : c))
              )
            }
            onGoToToc={() => setActiveTab('toc')}
            onGoToAssembly={() => setActiveTab('assembly')}
          />
        )}

        {activeTab === 'assembly' && pdfInfo && (
          <FinalAssemblyView
            pdfInfo={pdfInfo}
            tocResult={tocResult}
            chunks={chunks}
            translationStyle={translationStyle}
            onGoToTranslate={() => setActiveTab('translate')}
          />
        )}
      </main>
    </div>
  );
}
