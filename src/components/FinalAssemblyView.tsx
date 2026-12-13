import React, { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Download, Copy, Check, Eye, FileCode, ArrowLeft } from 'lucide-react';
import type { TocExtractionResult, TranslationChunk, TranslationStyle, UploadedPdfInfo } from '../types';

interface FinalAssemblyViewProps {
  pdfInfo: UploadedPdfInfo;
  tocResult: TocExtractionResult | null;
  chunks: TranslationChunk[];
  translationStyle: TranslationStyle;
  onGoToTranslate: () => void;
}

export const FinalAssemblyView: React.FC<FinalAssemblyViewProps> = ({
  pdfInfo,
  tocResult,
  chunks,
  translationStyle,
  onGoToTranslate,
}) => {
  const [includeToc, setIncludeToc] = useState(true);
  const [includePageMarkers, setIncludePageMarkers] = useState(false);
  const [sortByPageOrder, setSortByPageOrder] = useState(true);
  const [viewMode, setViewMode] = useState<'preview' | 'raw'>('raw');
  const [copied, setCopied] = useState(false);

  const completedChunks = useMemo(() => {
    const done = chunks.filter((c) => c.status === 'done' && c.markdown.trim().length > 0);
    if (!sortByPageOrder) return done;
    return [...done].sort((a, b) => a.startPage - b.startPage);
  }, [chunks, sortByPageOrder]);

  const assembledMarkdown = useMemo(() => {
    const parts: string[] = [];

    if (includeToc && tocResult?.tocMarkdown) {
      parts.push(tocResult.tocMarkdown.trim());
    } else if (tocResult?.documentTitle) {
      parts.push(`# ${tocResult.documentTitle}`);
    } else {
      parts.push(`# ${pdfInfo.fileName.replace(/\.(pdf|md|markdown|txt)$/i, '')} (перевод на русский)`);
    }

    for (const chunk of completedChunks) {
      const marker = includePageMarkers
        ? `<!-- Фрагмент: ${chunk.title} (стр. PDF ${chunk.startPage}–${chunk.endPage}) -->\n\n`
        : '';
      parts.push(`${marker}${chunk.markdown.trim()}`);
    }

    return parts.join('\n\n---\n\n') + '\n';
  }, [completedChunks, includePageMarkers, includeToc, pdfInfo.fileName, tocResult]);

  const stats = useMemo(() => {
    const translatedPages = completedChunks.reduce(
      (sum, c) => sum + (c.endPage - c.startPage + 1),
      0
    );
    const tableRows = (assembledMarkdown.match(/^\|.+\|$/gm) || []).length;
    const words = assembledMarkdown.trim().split(/\s+/).filter(Boolean).length;
    return {
      chunksCount: completedChunks.length,
      translatedPages,
      words,
      chars: assembledMarkdown.length,
      tableRows,
    };
  }, [assembledMarkdown, completedChunks]);

  const handleDownloadAll = () => {
    const baseName = pdfInfo.fileName.replace(/\.(pdf|md|markdown|txt)$/i, '');
    const suffix = translationStyle === 'original_md' ? '_original.md' : '_ru.md';
    const blob = new Blob([assembledMarkdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName}${suffix}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleCopyAll = async () => {
    await navigator.clipboard.writeText(assembledMarkdown);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  if (completedChunks.length === 0) {
    return (
      <div className="mx-auto max-w-3xl rounded-xl border border-slate-200 bg-white p-10 text-center space-y-4">
        <h2 className="text-lg font-semibold text-slate-900">
          Пока нет переведённых фрагментов для сборки
        </h2>
        <p className="text-sm text-slate-600">
          Переведите хотя бы один фрагмент во вкладке «Перевод», чтобы собрать единый .md-документ.
        </p>
        <button
          type="button"
          onClick={onGoToTranslate}
          className="inline-flex items-center gap-2 rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 whitespace-nowrap"
        >
          <ArrowLeft className="h-4 w-4" />
          Вернуться к переводу
        </button>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Итоговый Markdown-документ (.md)
          </h1>
          <p className="mt-1 text-sm text-slate-600 tabular-nums">
            Собран из {stats.chunksCount} переведённых фрагментов · {stats.translatedPages} из {pdfInfo.totalPages} стр. PDF
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={handleCopyAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            {copied ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
            {copied ? 'Весь .md скопирован' : 'Копировать весь .md'}
          </button>
          <button
            type="button"
            onClick={handleDownloadAll}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-700 whitespace-nowrap shrink-0"
          >
            <Download className="h-4 w-4" />
            Скачать {pdfInfo.fileName.replace(/\.(pdf|md|markdown|txt)$/i, '')}{translationStyle === 'original_md' ? '_original.md' : '_ru.md'}
          </button>
        </div>
      </div>

      {/* Metrics Strip */}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 rounded-xl border border-slate-200 bg-white p-5">
        <div>
          <p className="text-xs text-slate-500">Переведено страниц</p>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {stats.translatedPages} / {pdfInfo.totalPages}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Готовых блоков</p>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {stats.chunksCount}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Слов в переводе</p>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {stats.words.toLocaleString('ru-RU')}
          </p>
        </div>
        <div>
          <p className="text-xs text-slate-500">Строк Markdown-таблиц</p>
          <p className="mt-1 font-mono text-xl font-semibold text-slate-900 tabular-nums">
            {stats.tableRows.toLocaleString('ru-RU')}
          </p>
        </div>
      </div>

      {/* Assembly Options + Preview Toggle */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="border-b border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-5 text-xs text-slate-700">
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includeToc}
                onChange={(e) => setIncludeToc(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              Включить оглавление в начало файла
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={includePageMarkers}
                onChange={(e) => setIncludePageMarkers(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              Оставлять метки страниц (&lt;!-- стр. --&gt;)
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={sortByPageOrder}
                onChange={(e) => setSortByPageOrder(e.target.checked)}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              Сортировать по порядку страниц
            </label>
          </div>

          <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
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
              Исходник .md
            </button>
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
          </div>
        </div>

        <div className="max-h-[680px] overflow-y-auto p-6">
          {viewMode === 'raw' ? (
            <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed text-slate-800">
              {assembledMarkdown}
            </pre>
          ) : (
            <div className="md-preview">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>
                {assembledMarkdown}
              </ReactMarkdown>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
