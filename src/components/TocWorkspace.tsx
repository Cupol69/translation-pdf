import React, { useState } from 'react';
import {
  ListTree,
  RefreshCw,
  AlertCircle,
  Plus,
  Scissors,
  Copy,
  Check,
  ArrowRight,
  AlertTriangle,
  Download,
} from 'lucide-react';
import type { ModelId, TocExtractionResult, TocSection, UploadedPdfInfo } from '../types';
import { parseJsonResponseSafe } from '../utils/safeFetchJson';
import { downloadRawTextFromServer } from '../utils/extractRawText';

interface TocWorkspaceProps {
  pdfInfo: UploadedPdfInfo;
  modelId: ModelId;
  tocResult: TocExtractionResult | null;
  onTocExtracted: (result: TocExtractionResult) => void;
  onUpdateSections: (sections: TocSection[]) => void;
  onEnqueueChunks: (
    items: Array<{ title: string; startPage: number; endPage: number }>,
    replaceQueue: boolean
  ) => void;
}

export function splitPageRange(
  title: string,
  startPage: number,
  endPage: number,
  maxChunkSize = 12
): Array<{ title: string; startPage: number; endPage: number }> {
  const total = endPage - startPage + 1;
  if (total <= maxChunkSize) {
    return [{ title, startPage, endPage }];
  }
  const parts: Array<{ title: string; startPage: number; endPage: number }> = [];
  const partCount = Math.ceil(total / maxChunkSize);
  let cursor = startPage;
  let idx = 1;
  while (cursor <= endPage) {
    const chunkEnd = Math.min(cursor + maxChunkSize - 1, endPage);
    parts.push({
      title: `${title} (часть ${idx}/${partCount})`,
      startPage: cursor,
      endPage: chunkEnd,
    });
    cursor = chunkEnd + 1;
    idx += 1;
  }
  return parts;
}

export const TocWorkspace: React.FC<TocWorkspaceProps> = ({
  pdfInfo,
  modelId,
  tocResult,
  onTocExtracted,
  onUpdateSections,
  onEnqueueChunks,
}) => {
  const [scanMode, setScanMode] = useState<'auto' | 'full' | 'range'>('auto');
  const [tocRangeStart, setTocRangeStart] = useState(1);
  const [tocRangeEnd, setTocRangeEnd] = useState(Math.min(15, pdfInfo.totalPages));
  const [isLoading, setIsLoading] = useState(false);
  const [isExtractingRaw, setIsExtractingRaw] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedToc, setCopiedToc] = useState(false);

  // Manual chunk / auto-split controls
  const [chunkSize, setChunkSize] = useState(12);
  const [customStart, setCustomStart] = useState(1);
  const [customEnd, setCustomEnd] = useState(Math.min(12, pdfInfo.totalPages));
  const [customTitle, setCustomTitle] = useState('');

  const handleExtractToc = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/pdf/toc', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          docId: pdfInfo.docId,
          scanMode,
          startPage: tocRangeStart,
          endPage: tocRangeEnd,
          modelId,
        }),
      });
      const data = await parseJsonResponseSafe<TocExtractionResult>(response);
      onTocExtracted(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка извлечения оглавления.');
    } finally {
      setIsLoading(false);
    }
  };

  const handleSectionPageChange = (
    id: string,
    field: 'pdfStartPage' | 'pdfEndPage',
    rawVal: string
  ) => {
    if (!tocResult) return;
    const parsed = Math.max(1, Math.min(pdfInfo.totalPages, Number(rawVal) || 1));
    const updated = tocResult.sections.map((sec) => {
      if (sec.id !== id) return sec;
      if (field === 'pdfStartPage') {
        return {
          ...sec,
          pdfStartPage: parsed,
          pdfEndPage: Math.max(parsed, sec.pdfEndPage),
        };
      }
      return {
        ...sec,
        pdfEndPage: Math.max(sec.pdfStartPage, parsed),
      };
    });
    onUpdateSections(updated);
  };

  const handleCopyTocMd = async () => {
    if (!tocResult) return;
    await navigator.clipboard.writeText(tocResult.tocMarkdown);
    setCopiedToc(true);
    setTimeout(() => setCopiedToc(false), 1800);
  };

  const handleEnqueueAllFromToc = () => {
    if (!tocResult || tocResult.sections.length === 0) return;
    const items: Array<{ title: string; startPage: number; endPage: number }> = [];
    for (const sec of tocResult.sections) {
      const split = splitPageRange(sec.titleRu, sec.pdfStartPage, sec.pdfEndPage, 14);
      items.push(...split);
    }
    onEnqueueChunks(items, true);
  };

  const handleAutoSplitEntirePdf = () => {
    const safeSize = Math.max(1, Math.min(15, chunkSize));
    const items = splitPageRange('Фрагмент отчёта', 1, pdfInfo.totalPages, safeSize).map(
      (item, idx) => ({
        ...item,
        title: `Блок ${idx + 1}: страницы ${item.startPage}–${item.endPage}`,
      })
    );
    onEnqueueChunks(items, true);
  };

  const handleAddCustomRange = (e: React.FormEvent) => {
    e.preventDefault();
    const s = Math.max(1, Math.min(customStart, pdfInfo.totalPages));
    const end = Math.max(s, Math.min(customEnd, pdfInfo.totalPages));
    const label = customTitle.trim() || `Страницы ${s}–${end}`;
    const items = splitPageRange(label, s, end, 15);
    onEnqueueChunks(items, false);
    setCustomTitle('');
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Оглавление отчёта и нарезка на фрагменты
          </h1>
          <p className="mt-1 text-sm text-slate-600 tabular-nums">
            {pdfInfo.fileName} · всего страниц в PDF: {pdfInfo.totalPages}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={async () => {
              setIsExtractingRaw(true);
              setError(null);
              try {
                await downloadRawTextFromServer(pdfInfo.docId, pdfInfo.fileName);
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Не удалось извлечь текст.');
              } finally {
                setIsExtractingRaw(false);
              }
            }}
            disabled={isExtractingRaw}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            {isExtractingRaw ? (
              <>
                <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                Выгрузка текста...
              </>
            ) : (
              <>
                <Download className="h-3.5 w-3.5" />
                Скачать сырой текст (.txt)
              </>
            )}
          </button>

          <button
            type="button"
            onClick={handleExtractToc}
            disabled={isLoading}
            className="inline-flex items-center gap-2 rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:bg-slate-300 whitespace-nowrap shrink-0"
          >
            {isLoading ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" />
                Анализ оглавления...
              </>
            ) : (
              <>
                <ListTree className="h-4 w-4" />
                {tocResult ? 'Обновить оглавление' : 'Извлечь оглавление'}
              </>
            )}
          </button>
        </div>
      </div>

      {/* Scan Options Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs font-medium text-slate-500">Режим поиска оглавления:</span>
          <div className="inline-flex items-center gap-1 rounded-lg bg-slate-100 p-1">
            <button
              type="button"
              onClick={() => setScanMode('auto')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                scanMode === 'auto'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Авто (стр. 1–20)
            </button>
            <button
              type="button"
              onClick={() => setScanMode('range')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                scanMode === 'range'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Указать страницы
            </button>
            <button
              type="button"
              onClick={() => setScanMode('full')}
              className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                scanMode === 'full'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Весь PDF целиком
            </button>
          </div>
        </div>

        {scanMode === 'range' && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-600">Стр. PDF с</span>
            <input
              type="number"
              min={1}
              max={pdfInfo.totalPages}
              value={tocRangeStart}
              onChange={(e) => setTocRangeStart(Math.max(1, Number(e.target.value) || 1))}
              className="w-16 rounded-md border border-slate-300 px-2 py-1 font-mono text-slate-900 tabular-nums"
            />
            <span className="text-slate-600">по</span>
            <input
              type="number"
              min={1}
              max={pdfInfo.totalPages}
              value={tocRangeEnd}
              onChange={(e) => setTocRangeEnd(Math.min(pdfInfo.totalPages, Number(e.target.value) || 1))}
              className="w-16 rounded-md border border-slate-300 px-2 py-1 font-mono text-slate-900 tabular-nums"
            />
          </div>
        )}
      </div>

      {error && (
        <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
          <span>{error}</span>
        </div>
      )}

      {/* TOC Table */}
      {tocResult ? (
        <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
          <div className="border-b border-slate-200 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-900">
                {tocResult.documentTitle}
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span>Язык: {tocResult.detectedLanguage}</span>
                <span aria-hidden="true">·</span>
                <span>Разделов: {tocResult.sections.length}</span>
                <span aria-hidden="true">·</span>
                <span>{tocResult.scannedPagesNote}</span>
              </div>
              <p className="text-xs text-amber-700">
                Нумерация: {tocResult.pageOffsetInfo}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleCopyTocMd}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                {copiedToc ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
                {copiedToc ? 'Скопировано' : 'Копировать оглавление .md'}
              </button>
              <button
                type="button"
                onClick={handleEnqueueAllFromToc}
                disabled={tocResult.sections.length === 0}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:bg-slate-300 whitespace-nowrap shrink-0"
              >
                Перевести все главы по очереди
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {tocResult.sections.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-600">
              В проанализированных страницах не найдено разделов. Попробуйте режим «Весь PDF целиком» или разбейте документ по 10–15 страниц ниже.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-600">
                  <tr>
                    <th className="px-6 py-3">Раздел</th>
                    <th className="px-4 py-3 text-right whitespace-nowrap">В отчёте</th>
                    <th className="px-4 py-3 text-right whitespace-nowrap">Стр. PDF (с)</th>
                    <th className="px-4 py-3 text-right whitespace-nowrap">Стр. PDF (по)</th>
                    <th className="px-4 py-3 text-right whitespace-nowrap">Объём</th>
                    <th className="px-6 py-3 text-right whitespace-nowrap">Действие</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tocResult.sections.map((sec) => {
                    const count = sec.pdfEndPage - sec.pdfStartPage + 1;
                    const isLong = count > 15;
                    return (
                      <tr key={sec.id} className="hover:bg-slate-50/70">
                        <td className="px-6 py-3">
                          <div className={sec.level === 2 ? 'pl-5' : ''}>
                            <p className="font-medium text-slate-900">{sec.titleRu}</p>
                            {sec.titleOriginal !== sec.titleRu && (
                              <p className="text-xs text-slate-500">{sec.titleOriginal}</p>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs text-slate-500 tabular-nums">
                          {sec.printedPageStart || '—'}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <input
                            type="number"
                            min={1}
                            max={pdfInfo.totalPages}
                            value={sec.pdfStartPage}
                            onChange={(e) =>
                              handleSectionPageChange(sec.id, 'pdfStartPage', e.target.value)
                            }
                            aria-label={`Начальная страница PDF для ${sec.titleRu}`}
                            className="w-16 rounded border border-slate-200 bg-white px-2 py-1 text-right font-mono text-xs text-slate-900 tabular-nums focus:border-blue-500 focus:outline-none"
                          />
                        </td>
                        <td className="px-4 py-3 text-right">
                          <input
                            type="number"
                            min={sec.pdfStartPage}
                            max={pdfInfo.totalPages}
                            value={sec.pdfEndPage}
                            onChange={(e) =>
                              handleSectionPageChange(sec.id, 'pdfEndPage', e.target.value)
                            }
                            aria-label={`Конечная страница PDF для ${sec.titleRu}`}
                            className="w-16 rounded border border-slate-200 bg-white px-2 py-1 text-right font-mono text-xs text-slate-900 tabular-nums focus:border-blue-500 focus:outline-none"
                          />
                        </td>
                        <td className="px-4 py-3 text-right font-mono text-xs tabular-nums whitespace-nowrap">
                          <span className={isLong ? 'text-amber-700 font-medium' : 'text-slate-600'}>
                            {isLong && (
                              <AlertTriangle className="mr-1 inline h-3.5 w-3.5 align-text-bottom text-amber-600" />
                            )}
                            {count} стр.
                          </span>
                        </td>
                        <td className="px-6 py-3 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              const split = splitPageRange(
                                sec.titleRu,
                                sec.pdfStartPage,
                                sec.pdfEndPage,
                                14
                              );
                              onEnqueueChunks(split, false);
                            }}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
                          >
                            <Plus className="h-3.5 w-3.5" />
                            {isLong ? 'В очередь (с нарезкой)' : 'В очередь'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="rounded-xl border border-slate-200 bg-white p-8 text-center space-y-3">
          <ListTree className="mx-auto h-8 w-8 text-slate-400" />
          <p className="text-sm font-medium text-slate-900">
            Оглавление ещё не извлечено
          </p>
          <p className="mx-auto max-w-md text-xs text-slate-500">
            Нажмите «Извлечь оглавление» выше, чтобы получить структуру отчёта с номерами страниц,
            либо сразу нарежьте документ на равные блоки по 10–15 страниц ниже.
          </p>
        </div>
      )}

      {/* Manual / Batch 10-15 page splitters */}
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">
              Автонарезка всего документа по 10–15 страниц
            </h3>
            <p className="text-xs text-slate-500">
              Удобно, если в PDF нет оглавления или нужна равномерная очередь перевода без пропусков.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <span>Страниц в блоке:</span>
              <input
                type="number"
                min={5}
                max={15}
                value={chunkSize}
                onChange={(e) =>
                  setChunkSize(Math.max(5, Math.min(15, Number(e.target.value) || 12)))
                }
                className="w-16 rounded-md border border-slate-300 px-2 py-1.5 font-mono text-slate-900 tabular-nums"
              />
            </label>
            <button
              type="button"
              onClick={handleAutoSplitEntirePdf}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Scissors className="h-3.5 w-3.5" />
              Нарезать весь PDF ({Math.ceil(pdfInfo.totalPages / Math.max(5, Math.min(15, chunkSize)))} блоков)
            </button>
          </div>
        </div>

        <form
          onSubmit={handleAddCustomRange}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
        >
          <div className="space-y-1">
            <h3 className="text-sm font-semibold text-slate-900">
              Добавить конкретные страницы (с X по Y)
            </h3>
            <p className="text-xs text-slate-500">
              Если диапазон больше 15 страниц, он автоматически разобьётся на подзадачи.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <input
              type="text"
              placeholder="Название раздела (необязательно)"
              value={customTitle}
              onChange={(e) => setCustomTitle(e.target.value)}
              className="min-w-[180px] flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-xs text-slate-900 placeholder:text-slate-400"
            />
            <div className="flex items-center gap-1.5 text-xs">
              <span className="text-slate-500">с</span>
              <input
                type="number"
                min={1}
                max={pdfInfo.totalPages}
                value={customStart}
                onChange={(e) => setCustomStart(Math.max(1, Number(e.target.value) || 1))}
                className="w-16 rounded-md border border-slate-300 px-2 py-1.5 font-mono text-slate-900 tabular-nums"
              />
              <span className="text-slate-500">по</span>
              <input
                type="number"
                min={1}
                max={pdfInfo.totalPages}
                value={customEnd}
                onChange={(e) =>
                  setCustomEnd(Math.min(pdfInfo.totalPages, Number(e.target.value) || 1))
                }
                className="w-16 rounded-md border border-slate-300 px-2 py-1.5 font-mono text-slate-900 tabular-nums"
              />
            </div>
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Добавить
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
