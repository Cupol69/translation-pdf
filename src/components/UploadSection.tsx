import React, { useRef, useState } from 'react';
import { FileText, Upload, AlertCircle, CheckCircle2, RefreshCw, Download } from 'lucide-react';
import type { UploadedPdfInfo } from '../types';
import { parseJsonResponseSafe } from '../utils/safeFetchJson';
import { downloadRawTextFromServer, type RawTextExtractionStats } from '../utils/extractRawText';

interface UploadSectionProps {
  uploadedPdf: UploadedPdfInfo | null;
  onUploaded: (info: UploadedPdfInfo) => void;
  onGoToToc: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
}

export const UploadSection: React.FC<UploadSectionProps> = ({
  uploadedPdf,
  onUploaded,
  onGoToToc,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isUploading, setIsUploading] = useState(false);
  const [isExtractingText, setIsExtractingText] = useState(false);
  const [rawExtractStats, setRawExtractStats] = useState<RawTextExtractionStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  const handleFilePick = (file: File | null) => {
    setError(null);
    if (!file) return;
    const lower = file.name.toLowerCase();
    const isAllowed =
      file.type === 'application/pdf' ||
      file.type === 'text/plain' ||
      file.type === 'text/markdown' ||
      lower.endsWith('.pdf') ||
      lower.endsWith('.md') ||
      lower.endsWith('.markdown') ||
      lower.endsWith('.txt');
    if (!isAllowed) {
      setError('Поддерживаются файлы .pdf, .md (после Docling/конвертера) и .txt.');
      return;
    }
    if (file.size > 30 * 1024 * 1024) {
      setError('Размер файла превышает лимит 30 МБ (ограничение прокси-сервера). Сожмите PDF или предварительно снимите текст в .md/.txt.');
      return;
    }
    setSelectedFile(file);
  };

  const uploadFile = async (fileToUpload: File) => {
    setIsUploading(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('file', fileToUpload);

      const response = await fetch('/api/pdf/upload', {
        method: 'POST',
        body: formData,
      });

      const data = await parseJsonResponseSafe<UploadedPdfInfo>(response);
      onUploaded(data);
      setSelectedFile(null);
      setRawExtractStats(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка загрузки файла.');
    } finally {
      setIsUploading(false);
    }
  };

  const handleDownloadRawText = async () => {
    if (!uploadedPdf) return;
    setIsExtractingText(true);
    setError(null);
    try {
      const stats = await downloadRawTextFromServer(uploadedPdf.docId, uploadedPdf.fileName);
      setRawExtractStats(stats);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось извлечь текст.');
    } finally {
      setIsExtractingText(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile) {
      setError('Выберите файл (.pdf, .md или .txt) перед загрузкой.');
      return;
    }
    await uploadFile(selectedFile);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0] ?? null;
    handleFilePick(file);
  };

  const isTextUpload = uploadedPdf?.fileType === 'text';

  return (
    <div className="mx-auto max-w-5xl space-y-8">
      <div className="space-y-2">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl text-balance">
          Загрузка отчёта и поглавный перевод в Markdown
        </h1>
        <p className="max-w-3xl text-sm leading-relaxed text-slate-600 sm:text-base">
          Загрузите исходный PDF (с графикой для извлечения цифр с диаграмм) или уже очищенный
          через Docling/конвертер файл <span className="font-mono text-xs">.md</span> /{' '}
          <span className="font-mono text-xs">.txt</span> для быстрого перевода в простой русский Markdown.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-6 space-y-5"
        >
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-base font-semibold text-slate-900">
              Форма загрузки документа
            </h2>
            <span className="text-xs text-slate-500 tabular-nums">
              Макс. 30 МБ · .pdf, .md, .txt
            </span>
          </div>

          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDrop}
            onClick={() => inputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                inputRef.current?.click();
              }
            }}
            className={`cursor-pointer rounded-lg border-2 border-dashed p-8 text-center transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ${
              isDragging
                ? 'border-blue-500 bg-blue-50/60'
                : 'border-slate-300 bg-slate-50/70 hover:border-slate-400 hover:bg-slate-50'
            }`}
          >
            <input
              ref={inputRef}
              type="file"
              accept=".pdf,.md,.markdown,.txt,application/pdf,text/plain,text/markdown"
              className="hidden"
              onChange={(e) => handleFilePick(e.target.files?.[0] ?? null)}
            />
            <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700">
              <Upload className="h-5 w-5" />
            </div>
            <p className="text-sm font-medium text-slate-900">
              Перетащите PDF, Markdown или TXT сюда, либо нажмите для выбора
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Исходный PDF с графиками или лёгкий текст после Docling / PDF-конвертера
            </p>
          </div>

          {selectedFile && (
            <div className="flex items-center justify-between gap-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3">
              <div className="flex min-w-0 items-center gap-3">
                <FileText className="h-5 w-5 shrink-0 text-blue-600" />
                <div className="min-w-0">
                  <p className="truncate text-sm font-medium text-slate-900">
                    {selectedFile.name}
                  </p>
                  <p className="text-xs text-slate-500 tabular-nums">
                    {formatBytes(selectedFile.size)} · готов к загрузке
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedFile(null)}
                className="text-xs font-medium text-slate-600 hover:text-slate-900 whitespace-nowrap shrink-0"
              >
                Сбросить
              </button>
            </div>
          )}

          {error && (
            <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex items-center justify-between gap-4 pt-1">
            <button
              type="submit"
              disabled={!selectedFile || isUploading}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-blue-600 px-5 py-2.5 text-sm font-medium text-white transition-colors hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300 whitespace-nowrap shrink-0"
            >
              {isUploading ? (
                <>
                  <RefreshCw className="h-4 w-4 animate-spin" />
                  Загрузка и разбор...
                </>
              ) : (
                <>
                  <Upload className="h-4 w-4" />
                  Загрузить документ
                </>
              )}
            </button>

            {uploadedPdf && (
              <button
                type="button"
                onClick={onGoToToc}
                className="text-sm font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap shrink-0"
              >
                Перейти к оглавлению →
              </button>
            )}
          </div>
        </form>

        <div className="lg:col-span-5 space-y-4">
          {uploadedPdf ? (
            <div className="rounded-xl border border-emerald-200 bg-white p-6 space-y-4">
              <div className="flex items-center gap-2 text-emerald-700">
                <CheckCircle2 className="h-5 w-5 shrink-0" />
                <h2 className="text-base font-semibold text-slate-900">
                  Активный документ загружен
                </h2>
              </div>

              <dl className="divide-y divide-slate-100 text-sm">
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-slate-500">Файл</dt>
                  <dd className="truncate font-medium text-slate-900 text-right">
                    {uploadedPdf.fileName}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-slate-500">
                    {isTextUpload ? 'Текстовых блоков' : 'Страниц в PDF'}
                  </dt>
                  <dd className="font-mono font-semibold text-slate-900 tabular-nums">
                    {uploadedPdf.totalPages}
                  </dd>
                </div>
                <div className="flex justify-between gap-4 py-2.5">
                  <dt className="text-slate-500">Размер</dt>
                  <dd className="font-mono text-slate-700 tabular-nums">
                    {formatBytes(uploadedPdf.fileSize)}
                  </dd>
                </div>
              </dl>

              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={onGoToToc}
                  className="w-full rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-medium text-white transition-colors hover:bg-slate-800 whitespace-nowrap"
                >
                  Шаг 1: Извлечь оглавление отчёта
                </button>
                <button
                  type="button"
                  onClick={handleDownloadRawText}
                  disabled={isExtractingText}
                  className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-medium text-slate-800 transition-colors hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  {isExtractingText ? (
                    <>
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                      Извлечение текста...
                    </>
                  ) : (
                    <>
                      <Download className="h-3.5 w-3.5" />
                      Скачать весь текст без перевода (.txt, без ИИ)
                    </>
                  )}
                </button>
              </div>

              {rawExtractStats && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs text-slate-700 space-y-1">
                  <p className="tabular-nums">
                    Выгружено {rawExtractStats.totalChars.toLocaleString('ru-RU')} симв. ({rawExtractStats.totalPages} стр.).
                  </p>
                  {rawExtractStats.emptyPagesCount > 0 && (
                    <p className="text-amber-700">
                      На {rawExtractStats.emptyPagesCount} стр. нет текстового слоя (сканы/картинки). Для них и для точных Markdown-таблиц с графиков используйте режим «Оригинал .md (без перевода)» во вкладке «Перевод».
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
              <h2 className="text-base font-semibold text-slate-900">
                Как работает перевод
              </h2>
              <ul className="space-y-2.5 text-sm text-slate-600 list-disc pl-4">
                <li>
                  <span className="font-medium text-slate-900">Быстрый .md и авто-переключение моделей:</span>{' '}
                  при переводе используется каскад бесплатных моделей <strong>Gemini 3.6 → 3.7 → 3.8 → 3.5 → 3.5 Lite</strong> — при исчерпании лимита одной модели очередь автоматически переходит к следующей.
                </li>
                <li>
                  <span className="font-medium text-slate-900">Контекст графиков и таблицы:</span>{' '}
                  при переводе сохраняются все цифры, таблицы и доступный контекст диаграмм из подписей и текста; при 429-лимите срабатывает авто-пауза и повтор.
                </li>
              </ul>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-slate-100/70 p-5 text-xs leading-relaxed text-slate-600 space-y-1.5">
            <p className="font-semibold text-slate-800">
              Если файл загружен без графики
            </p>
            <p>
              Когда картинки удалены заранее, ни одна модель не сможет увидеть скрытые на них кривые —
              но переводчик извлечёт все оставшиеся подписи к рисункам, заголовки графиков и поясняющий
              контекст из соседних абзацев, не додумывая отсутствующие числа.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
