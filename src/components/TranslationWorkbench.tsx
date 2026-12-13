import React, { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Play,
  Square,
  RotateCcw,
  Trash2,
  Copy,
  Check,
  Download,
  Loader2,
  CheckCircle2,
  AlertCircle,
  Clock,
  FileCode,
  Eye,
  ArrowLeft,
} from 'lucide-react';
import type { ModelId, TranslationChunk, TranslationStyle } from '../types';

interface TranslationWorkbenchProps {
  chunks: TranslationChunk[];
  selectedChunkId: string | null;
  onSelectChunk: (id: string) => void;
  isBatchRunning: boolean;
  modelId: ModelId;
  onModelChange: (model: ModelId) => void;
  translationStyle: TranslationStyle;
  onTranslationStyleChange: (style: TranslationStyle) => void;
  customInstructions: string;
  onCustomInstructionsChange: (value: string) => void;
  onTranslateChunk: (id: string) => void;
  onStopTranslation: () => void;
  onStartBatch: () => void;
  onRemoveChunk: (id: string) => void;
  onClearQueue: () => void;
  onUpdateChunkMarkdown: (id: string, markdown: string) => void;
  onGoToToc: () => void;
  onGoToAssembly: () => void;
}

export const TranslationWorkbench: React.FC<TranslationWorkbenchProps> = ({
  chunks,
  selectedChunkId,
  onSelectChunk,
  isBatchRunning,
  modelId,
  onModelChange,
  translationStyle,
  onTranslationStyleChange,
  customInstructions,
  onCustomInstructionsChange,
  onTranslateChunk,
  onStopTranslation,
  onStartBatch,
  onRemoveChunk,
  onClearQueue,
  onUpdateChunkMarkdown,
  onGoToToc,
  onGoToAssembly,
}) => {
  const [viewMode, setViewMode] = useState<'preview' | 'raw'>('preview');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [showGlossary, setShowGlossary] = useState(false);

  const activeChunk = chunks.find((c) => c.id === selectedChunkId) ?? chunks[0] ?? null;
  const doneCount = chunks.filter((c) => c.status === 'done').length;
  const pendingOrErrorCount = chunks.filter(
    (c) => c.status === 'pending' || c.status === 'error'
  ).length;
  const isAnyTranslating = chunks.some((c) => c.status === 'translating') || isBatchRunning;

  const handleCopyChunk = async (chunk: TranslationChunk) => {
    await navigator.clipboard.writeText(chunk.markdown);
    setCopiedId(chunk.id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleDownloadChunk = (chunk: TranslationChunk) => {
    const blob = new Blob([chunk.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `pages_${chunk.startPage}-${chunk.endPage}_ru.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  if (chunks.length === 0) {
    return (
      <div className="mx-auto max-w-3xl rounded-xl border border-slate-200 bg-white p-10 text-center space-y-4">
        <Clock className="mx-auto h-9 w-9 text-slate-400" />
        <h2 className="text-lg font-semibold text-slate-900">
          Очередь перевода пока пуста
        </h2>
        <p className="text-sm text-slate-600">
          Добавьте главы из оглавления или нарежьте документ на блоки по 10–15 страниц на предыдущем шаге.
        </p>
        <button
          type="button"
          onClick={onGoToToc}
          className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap"
        >
          <ArrowLeft className="h-4 w-4" />
          Перейти к оглавлению и нарезке
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-7xl space-y-4">
      {/* Top Toolbar */}
      <div className="rounded-xl border border-slate-200 bg-white px-5 py-3.5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4">
            <div>
              <h1 className="text-lg font-bold text-slate-900">
                Пофрагментный перевод в Markdown
              </h1>
              <p className="text-xs text-slate-500 tabular-nums">
                Готово {doneCount} из {chunks.length} фрагментов ({Math.round((doneCount / chunks.length) * 100)}%)
              </p>
            </div>

            <button
              type="button"
              onClick={() => setShowGlossary((v) => !v)}
              className="text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
            >
              {showGlossary ? 'Скрыть глоссарий' : 'Глоссарий / уточнения'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            {isAnyTranslating ? (
              <button
                type="button"
                onClick={onStopTranslation}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-100 whitespace-nowrap shrink-0"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                Остановить
              </button>
            ) : (
              <button
                type="button"
                onClick={onStartBatch}
                disabled={pendingOrErrorCount === 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 disabled:bg-slate-300 whitespace-nowrap shrink-0"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Перевести все автоматически ({pendingOrErrorCount})
              </button>
            )}

            <button
              type="button"
              onClick={onGoToAssembly}
              disabled={doneCount === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              Собрать итоговый .md ({doneCount})
            </button>

            <button
              type="button"
              onClick={onClearQueue}
              disabled={isAnyTranslating}
              className="inline-flex items-center gap-1 rounded-lg px-2.5 py-2 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800 disabled:opacity-40 whitespace-nowrap shrink-0"
            >
              Очистить
            </button>
          </div>
        </div>

        {/* Model Queue & Output Mode Controls */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-medium text-slate-500">Старт очереди:</span>
            <select
              value={modelId}
              disabled={isAnyTranslating}
              onChange={(e) => onModelChange(e.target.value as ModelId)}
              aria-label="Стартовая модель очереди"
              className="rounded-md border border-slate-300 bg-white px-2.5 py-1 font-mono text-xs text-slate-900 disabled:opacity-60"
            >
              <option value="gemini-3.6-flash">gemini-3.6-flash</option>
              <option value="gemini-3.7-flash">gemini-3.7-flash</option>
              <option value="gemini-3.8-flash">gemini-3.8-flash</option>
              <option value="gemini-3.5-flash">gemini-3.5-flash</option>
              <option value="gemini-3.5-flash-lite">gemini-3.5-flash-lite</option>
            </select>
            <span className="text-slate-500">
              Автопереход при лимите/сбое: 3.6 → 3.7 → 3.8 → 3.5 → 3.5 Lite
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-slate-500">Формат:</span>
            <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
              <button
                type="button"
                disabled={isAnyTranslating}
                onClick={() => onTranslationStyleChange('simple')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 ${
                  translationStyle === 'simple'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Простой .md
              </button>
              <button
                type="button"
                disabled={isAnyTranslating}
                onClick={() => onTranslationStyleChange('detailed')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 ${
                  translationStyle === 'detailed'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                С графикой и контекстом
              </button>
              <button
                type="button"
                disabled={isAnyTranslating}
                onClick={() => onTranslationStyleChange('original_md')}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 ${
                  translationStyle === 'original_md'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Оригинал .md (без перевода)
              </button>
            </div>
          </div>
        </div>
      </div>

      {showGlossary && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-2">
          <label className="block text-xs font-semibold text-slate-700">
            Глоссарий терминов и особые правила перевода (применяется ко всем последующим фрагментам)
          </label>
          <textarea
            rows={2}
            value={customInstructions}
            onChange={(e) => onCustomInstructionsChange(e.target.value)}
            placeholder="Например: EBITDA, YoY, CAGR оставлять латиницей; названия компаний не переводить; единицы измерения приводить к системе СИ."
            className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
          />
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
        {/* Left Queue */}
        <aside className="lg:col-span-4 rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-4 py-3 flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-700">Очередь фрагментов</span>
            <button
              type="button"
              onClick={onGoToToc}
              className="text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap"
            >
              + Добавить
            </button>
          </div>
          <ul className="divide-y divide-slate-100 max-h-[680px] overflow-y-auto">
            {chunks.map((chunk, index) => {
              const isSelected = activeChunk?.id === chunk.id;
              const pageCount = chunk.endPage - chunk.startPage + 1;
              return (
                <li
                  key={chunk.id}
                  className={`transition-colors ${
                    isSelected ? 'bg-blue-50/60' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2 px-4 py-3">
                    <button
                      type="button"
                      onClick={() => onSelectChunk(chunk.id)}
                      className="min-w-0 flex-1 text-left focus-visible:outline-2 focus-visible:outline-blue-600"
                    >
                      <p className="truncate text-sm font-medium text-slate-900">
                        {index + 1}. {chunk.title}
                      </p>
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-500 tabular-nums">
                        <span>Стр. {chunk.startPage}–{chunk.endPage}</span>
                        <span aria-hidden="true">·</span>
                        <span>{pageCount} стр.</span>
                        <span aria-hidden="true">·</span>
                        {chunk.status === 'pending' && (
                          <span className="inline-flex items-center gap-1 text-slate-500">
                            <Clock className="h-3 w-3" /> Ожидает
                          </span>
                        )}
                        {chunk.status === 'translating' && (
                          <span className="inline-flex items-center gap-1 font-medium text-blue-700">
                            <Loader2 className="h-3 w-3 animate-spin" /> Переводится
                          </span>
                        )}
                        {chunk.status === 'done' && (
                          <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                            <CheckCircle2 className="h-3 w-3" /> Готово
                          </span>
                        )}
                        {chunk.status === 'error' && (
                          <span className="inline-flex items-center gap-1 font-medium text-red-700">
                            <AlertCircle className="h-3 w-3" /> Ошибка
                          </span>
                        )}
                      </div>
                    </button>

                    <div className="flex items-center gap-1 shrink-0 pt-0.5">
                      {chunk.status !== 'translating' && (
                        <button
                          type="button"
                          onClick={() => onTranslateChunk(chunk.id)}
                          disabled={isAnyTranslating}
                          title={chunk.status === 'done' ? 'Перевести заново' : 'Перевести фрагмент'}
                          className="rounded p-1.5 text-slate-500 hover:bg-slate-200/70 hover:text-slate-900 disabled:opacity-30"
                        >
                          {chunk.status === 'done' ? (
                            <RotateCcw className="h-3.5 w-3.5" />
                          ) : (
                            <Play className="h-3.5 w-3.5" />
                          )}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onRemoveChunk(chunk.id)}
                        disabled={chunk.status === 'translating'}
                        title="Удалить из очереди"
                        className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:opacity-30"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </aside>

        {/* Right Preview / Editor */}
        <section className="lg:col-span-8 rounded-xl border border-slate-200 bg-white overflow-hidden">
          {activeChunk && (
            <>
              <div className="border-b border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="truncate text-base font-semibold text-slate-900">
                    {activeChunk.title}
                  </h2>
                  <p className="text-xs text-slate-500 tabular-nums">
                    Страницы / блоки {activeChunk.startPage}–{activeChunk.endPage}
                    {activeChunk.usedModel && (
                      <>
                        {' · '}
                        {activeChunk.usedModel}
                      </>
                    )}
                    {activeChunk.markdown.length > 0 && (
                      <>
                        {' · '}
                        {activeChunk.markdown.length.toLocaleString('ru-RU')} симв.
                      </>
                    )}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
                    <button
                      type="button"
                      onClick={() => setViewMode('preview')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        viewMode === 'preview'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Eye className="h-3.5 w-3.5" />
                      Просмотр
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('raw')}
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                        viewMode === 'raw'
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <FileCode className="h-3.5 w-3.5" />
                      Markdown (.md)
                    </button>
                  </div>

                  {activeChunk.status !== 'translating' && (
                    <button
                      type="button"
                      onClick={() => onTranslateChunk(activeChunk.id)}
                      disabled={isAnyTranslating}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:bg-slate-300 whitespace-nowrap shrink-0"
                    >
                      {activeChunk.status === 'done' ? (
                        <>
                          <RotateCcw className="h-3.5 w-3.5" />
                          Перевести заново
                        </>
                      ) : (
                        <>
                          <Play className="h-3.5 w-3.5" />
                          Перевести фрагмент
                        </>
                      )}
                    </button>
                  )}

                  {activeChunk.markdown && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleCopyChunk(activeChunk)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        {copiedId === activeChunk.id ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                        {copiedId === activeChunk.id ? 'Скопировано' : 'Копировать'}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadChunk(activeChunk)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                      >
                        <Download className="h-3.5 w-3.5" />
                        .md
                      </button>
                    </>
                  )}
                </div>
              </div>

              {activeChunk.statusNote && activeChunk.status === 'translating' && (
                <div className="mx-5 mt-4 flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-800">
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-amber-600" />
                  <span>{activeChunk.statusNote}</span>
                </div>
              )}

              {activeChunk.errorMessage && (
                <div className="m-5 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                  <span>{activeChunk.errorMessage}</span>
                </div>
              )}

              <div className="min-h-[520px] max-h-[680px] overflow-y-auto p-6">
                {activeChunk.status === 'pending' && !activeChunk.markdown ? (
                  <div className="flex h-96 flex-col items-center justify-center text-center space-y-3">
                    <p className="text-sm font-medium text-slate-700">
                      Фрагмент ожидает перевода (стр. PDF {activeChunk.startPage}–{activeChunk.endPage})
                    </p>
                    <p className="max-w-md text-xs text-slate-500">
                      Нажмите «Перевести фрагмент», чтобы получить дословный русский перевод в Markdown с таблицами и значениями с графиков.
                    </p>
                  </div>
                ) : activeChunk.status === 'translating' && !activeChunk.markdown ? (
                  <div className="flex h-96 flex-col items-center justify-center text-center space-y-3">
                    <Loader2 className="h-7 w-7 animate-spin text-blue-600" />
                    <p className="text-sm font-medium text-slate-700">
                      Сервер вырезает страницы {activeChunk.startPage}–{activeChunk.endPage} и переводит...
                    </p>
                  </div>
                ) : viewMode === 'raw' ? (
                  <textarea
                    value={activeChunk.markdown}
                    onChange={(e) => onUpdateChunkMarkdown(activeChunk.id, e.target.value)}
                    spellCheck={false}
                    className="h-[540px] w-full resize-none rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs leading-relaxed text-slate-900 focus:border-blue-500 focus:bg-white focus:outline-none"
                  />
                ) : (
                  <div className="md-preview">
                    <ReactMarkdown remarkPlugins={[remarkGfm]}>
                      {activeChunk.markdown}
                    </ReactMarkdown>
                  </div>
                )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
};
