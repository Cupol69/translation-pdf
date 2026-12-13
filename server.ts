import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import type { Request, Response } from 'express';
import multer from 'multer';
import { PDFDocument } from 'pdf-lib';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { GoogleGenAI, Type } from '@google/genai';

const PORT = Number(process.env.PORT) || 3000;
const UPLOAD_DIR = path.join(os.tmpdir(), 'doctranslate-md-uploads');

const DEFAULT_MODEL_QUEUE = [
  'gemini-3.6-flash',
  'gemini-3.7-flash',
  'gemini-3.8-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
] as const;

const SUPPORTED_TEXT_MODELS = new Set<string>(DEFAULT_MODEL_QUEUE);
type TranslationStyle = 'simple' | 'detailed' | 'original_md';

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

interface StoredDocMeta {
  docId: string;
  fileName: string;
  fileSize: number;
  totalPages: number;
  fileType: 'pdf' | 'text';
  pdfPath: string;
  chunksPath?: string;
  uploadedAt: string;
}

function resolveModelQueue(requestedQueue?: string[], singleModel?: string): string[] {
  const rawList =
    Array.isArray(requestedQueue) && requestedQueue.length > 0
      ? requestedQueue
      : singleModel
        ? [singleModel]
        : [...DEFAULT_MODEL_QUEUE];

  const valid = rawList.filter((m) => SUPPORTED_TEXT_MODELS.has(m));
  if (valid.length === 0) return [...DEFAULT_MODEL_QUEUE];
  // Append remaining fallback models so queue always falls through
  const rest = DEFAULT_MODEL_QUEUE.filter((m) => !valid.includes(m));
  return [...valid, ...rest];
}

function isFailoverError(err: unknown): boolean {
  const raw = err instanceof Error ? err.message : String(err);
  return (
    raw.includes('RESOURCE_EXHAUSTED') ||
    raw.includes('429') ||
    raw.includes('UNAVAILABLE') ||
    raw.includes('503') ||
    raw.includes('NOT_FOUND') ||
    raw.includes('404') ||
    raw.includes('high demand')
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY не настроен на сервере. Проверьте панель Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function formatGeminiError(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('PERMISSION_DENIED') || raw.includes('API_KEY_INVALID') || raw.includes('403')) {
    return {
      status: 400,
      message: 'Ошибка ключа Gemini API (Permission Denied / Invalid). Проверьте ключ в панели Settings > Secrets.',
    };
  }
  if (raw.includes('RESOURCE_EXHAUSTED') || raw.includes('429')) {
    return {
      status: 429,
      message: 'Превышена квота или лимит запросов Gemini API (429). Попробуйте через несколько секунд или выберите более лёгкую модель.',
    };
  }
  if (raw.includes('NOT_FOUND') || raw.includes('404')) {
    return {
      status: 404,
      message: `Модель или ресурс не найден (404): ${raw}`,
    };
  }
  return {
    status: 500,
    message: raw || 'Внутренняя ошибка сервера при обращении к Gemini API.',
  };
}

function getDocMeta(docId: string): StoredDocMeta | null {
  if (!/^[a-f0-9-]+$/i.test(docId)) return null;
  const metaPath = path.join(UPLOAD_DIR, `${docId}.json`);
  if (!fs.existsSync(metaPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as StoredDocMeta;
    if (!fs.existsSync(parsed.pdfPath)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function cleanupOldUploads(): void {
  const cutoff = Date.now() - 12 * 60 * 60 * 1000;
  try {
    for (const file of fs.readdirSync(UPLOAD_DIR)) {
      const fullPath = path.join(UPLOAD_DIR, file);
      const stat = fs.statSync(fullPath);
      if (stat.mtimeMs < cutoff) {
        fs.rmSync(fullPath, { force: true });
      }
    }
  } catch {
    // Ignore cleanup errors
  }
}

function splitTextIntoLogicalChunks(rawText: string, maxChars = 12000): string[] {
  const normalized = rawText.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  const paragraphs = normalized.split(/\n{2,}/);
  const chunks: string[] = [];
  let current = '';

  for (const para of paragraphs) {
    const isMajorHeading = /^#{1,2}\s+/.test(para.trim());
    if (
      current.length > 0 &&
      (current.length + para.length + 2 > maxChars ||
        (isMajorHeading && current.length > maxChars * 0.45))
    ) {
      chunks.push(current.trim());
      current = para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  if (current.trim()) {
    chunks.push(current.trim());
  }
  return chunks;
}

async function slicePdfPages(pdfPath: string, startPage: number, endPage: number): Promise<Uint8Array> {
  const existingBytes = await fs.promises.readFile(pdfPath);
  const srcDoc = await PDFDocument.load(existingBytes, { ignoreEncryption: true });
  const total = srcDoc.getPageCount();
  const safeStart = Math.max(1, Math.min(startPage, total));
  const safeEnd = Math.max(safeStart, Math.min(endPage, total));

  const newDoc = await PDFDocument.create();
  const indices: number[] = [];
  for (let p = safeStart; p <= safeEnd; p++) {
    indices.push(p - 1);
  }
  const copiedPages = await newDoc.copyPages(srcDoc, indices);
  for (const page of copiedPages) {
    newDoc.addPage(page);
  }
  return newDoc.save();
}

async function waitForFileActive(ai: GoogleGenAI, fileName: string): Promise<void> {
  for (let i = 0; i < 30; i++) {
    const fileInfo = await ai.files.get({ name: fileName });
    if (fileInfo.state === 'ACTIVE') return;
    if (fileInfo.state === 'FAILED') {
      throw new Error('Gemini File API не смог обработать этот PDF.');
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error('Истекло время ожидания обработки PDF в Gemini File API.');
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const id = crypto.randomUUID();
    const ext = path.extname(file.originalname).toLowerCase() || '.pdf';
    cb(null, `${id}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 30 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const lower = file.originalname.toLowerCase();
    const isAllowed =
      file.mimetype === 'application/pdf' ||
      file.mimetype === 'text/plain' ||
      file.mimetype === 'text/markdown' ||
      lower.endsWith('.pdf') ||
      lower.endsWith('.md') ||
      lower.endsWith('.markdown') ||
      lower.endsWith('.txt');
    if (!isAllowed) {
      cb(new Error('Допускаются файлы .pdf, .md или .txt.'));
      return;
    }
    cb(null, true);
  },
});

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  app.post('/api/pdf/upload', (req: Request, res: Response) => {
    cleanupOldUploads();
    upload.single('file')(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        const msg = uploadErr instanceof Error ? uploadErr.message : 'Ошибка загрузки файла.';
        res.status(400).json({ error: msg });
        return;
      }

      if (!req.file) {
        res.status(400).json({ error: 'Файл не передан.' });
        return;
      }

      const ext = path.extname(req.file.filename).toLowerCase();
      const docId = path.basename(req.file.filename, ext);
      const filePath = req.file.path;

      let fileName = req.file.originalname;
      try {
        const decoded = Buffer.from(fileName, 'latin1').toString('utf8');
        if (!decoded.includes('\ufffd')) {
          fileName = decoded;
        }
      } catch {
        // Keep original
      }

      try {
        if (ext === '.md' || ext === '.markdown' || ext === '.txt') {
          const textContent = await fs.promises.readFile(filePath, 'utf-8');
          const textChunks = splitTextIntoLogicalChunks(textContent, 12000);
          if (textChunks.length === 0) {
            fs.rmSync(filePath, { force: true });
            res.status(400).json({ error: 'Загруженный текстовый файл пуст.' });
            return;
          }

          const chunksPath = path.join(UPLOAD_DIR, `${docId}.chunks.json`);
          await fs.promises.writeFile(chunksPath, JSON.stringify(textChunks), 'utf-8');

          const meta: StoredDocMeta = {
            docId,
            fileName,
            fileSize: req.file.size,
            totalPages: textChunks.length,
            fileType: 'text',
            pdfPath: filePath,
            chunksPath,
            uploadedAt: new Date().toISOString(),
          };

          await fs.promises.writeFile(
            path.join(UPLOAD_DIR, `${docId}.json`),
            JSON.stringify(meta, null, 2),
            'utf-8'
          );

          res.json({
            docId: meta.docId,
            fileName: meta.fileName,
            fileSize: meta.fileSize,
            totalPages: meta.totalPages,
            fileType: meta.fileType,
            uploadedAt: meta.uploadedAt,
          });
          return;
        }

        const pdfBytes = await fs.promises.readFile(filePath);
        const pdfDoc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
        const totalPages = pdfDoc.getPageCount();

        if (totalPages < 1) {
          fs.rmSync(filePath, { force: true });
          res.status(400).json({ error: 'PDF не содержит ни одной страницы.' });
          return;
        }

        const meta: StoredDocMeta = {
          docId,
          fileName,
          fileSize: req.file.size,
          totalPages,
          fileType: 'pdf',
          pdfPath: filePath,
          uploadedAt: new Date().toISOString(),
        };

        await fs.promises.writeFile(
          path.join(UPLOAD_DIR, `${docId}.json`),
          JSON.stringify(meta, null, 2),
          'utf-8'
        );

        res.json({
          docId: meta.docId,
          fileName: meta.fileName,
          fileSize: meta.fileSize,
          totalPages: meta.totalPages,
          fileType: meta.fileType,
          uploadedAt: meta.uploadedAt,
        });
      } catch (err) {
        fs.rmSync(filePath, { force: true });
        const message =
          err instanceof Error
            ? `Не удалось прочитать структуру файла: ${err.message}`
            : 'Повреждённый или нечитаемый файл.';
        res.status(400).json({ error: message });
      }
    });
  });

  app.post('/api/pdf/extract-text', async (req: Request, res: Response) => {
    const { docId } = req.body as { docId?: string };
    if (!docId) {
      res.status(400).json({ error: 'Не указан идентификатор документа (docId).' });
      return;
    }

    const meta = getDocMeta(docId);
    if (!meta) {
      res.status(404).json({
        error: 'Документ не найден на сервере (сессия истекла). Загрузите файл заново.',
      });
      return;
    }

    try {
      if (meta.fileType === 'text') {
        const text = await fs.promises.readFile(meta.pdfPath, 'utf-8');
        res.json({
          text,
          totalPages: meta.totalPages,
          totalChars: text.length,
          emptyPagesCount: 0,
        });
        return;
      }

      const rawBytes = new Uint8Array(await fs.promises.readFile(meta.pdfPath));
      const pdfDoc = await pdfjsLib.getDocument({
        data: rawBytes,
        useSystemFonts: true,
        disableFontFace: true,
      }).promise;

      const pageTexts: string[] = [];
      let emptyPagesCount = 0;

      for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
        const page = await pdfDoc.getPage(pageNum);
        const textContent = await page.getTextContent();

        type PositionedItem = { str: string; x: number; y: number; width: number };
        const items: PositionedItem[] = [];
        for (const rawItem of textContent.items) {
          if ('str' in rawItem && rawItem.str.trim().length > 0) {
            const tr = rawItem.transform as number[];
            items.push({
              str: rawItem.str,
              x: tr[4] ?? 0,
              y: tr[5] ?? 0,
              width: rawItem.width ?? 0,
            });
          }
        }

        // Group items by Y line (top-to-bottom) and sort each line left-to-right
        items.sort((a, b) => {
          if (Math.abs(b.y - a.y) > 3) return b.y - a.y;
          return a.x - b.x;
        });

        const lines: string[] = [];
        let currentLineY: number | null = null;
        let currentLineItems: PositionedItem[] = [];

        const flushLine = () => {
          if (currentLineItems.length === 0) return;
          currentLineItems.sort((a, b) => a.x - b.x);
          let lineStr = '';
          let prevEnd = 0;
          for (let i = 0; i < currentLineItems.length; i++) {
            const it = currentLineItems[i];
            if (i > 0) {
              const gap = it.x - prevEnd;
              if (gap > 18) {
                lineStr += '\t';
              } else if (gap > 2) {
                lineStr += ' ';
              }
            }
            lineStr += it.str;
            prevEnd = it.x + it.width;
          }
          lines.push(lineStr.trimEnd());
          currentLineItems = [];
        };

        for (const it of items) {
          if (currentLineY === null || Math.abs(it.y - currentLineY) <= 3.5) {
            if (currentLineY === null) currentLineY = it.y;
            currentLineItems.push(it);
          } else {
            flushLine();
            currentLineY = it.y;
            currentLineItems.push(it);
          }
        }
        flushLine();

        const pageBody = lines.join('\n').trim();
        if (pageBody.length < 15) {
          emptyPagesCount++;
        }
        pageTexts.push(`=== Страница ${pageNum} ===\n\n${pageBody || '[Текстовый слой на странице отсутствует — вероятно, скан или изображение]'}`);
      }

      const fullText = pageTexts.join('\n\n') + '\n';
      res.json({
        text: fullText,
        totalPages: pdfDoc.numPages,
        totalChars: fullText.length,
        emptyPagesCount,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Не удалось извлечь текст из PDF.';
      res.status(500).json({ error: msg });
    }
  });

  app.post('/api/pdf/toc', async (req: Request, res: Response) => {
    const {
      docId,
      scanMode = 'auto',
      startPage = 1,
      endPage,
      modelId,
      modelQueue,
    } = req.body as {
      docId?: string;
      scanMode?: 'auto' | 'full' | 'range';
      startPage?: number;
      endPage?: number;
      modelId?: string;
      modelQueue?: string[];
    };

    if (!docId) {
      res.status(400).json({ error: 'Не указан идентификатор документа (docId).' });
      return;
    }

    const meta = getDocMeta(docId);
    if (!meta) {
      res.status(404).json({
        error: 'Документ не найден на сервере (возможно, сессия истекла). Загрузите файл заново.',
      });
      return;
    }

    const queue = resolveModelQueue(modelQueue, modelId);
    let usedTocModel = queue[0];
    let uploadedGeminiFileName: string | null = null;

    const generateContentWithFailover = async (
      contents: Parameters<GoogleGenAI['models']['generateContent']>[0]['contents'],
      config: Parameters<GoogleGenAI['models']['generateContent']>[0]['config'],
      aiClient: GoogleGenAI
    ) => {
      let lastErr: unknown = null;
      for (const candidate of queue) {
        try {
          const resp = await aiClient.models.generateContent({
            model: candidate,
            contents,
            config,
          });
          usedTocModel = candidate;
          return resp;
        } catch (err) {
          lastErr = err;
          if (isFailoverError(err)) {
            continue;
          }
          throw err;
        }
      }
      throw lastErr || new Error('Все модели в очереди временно недоступны.');
    };

    try {
      const ai = getAiClient();

      const tocResponseSchema = {
        type: Type.OBJECT,
        properties: {
          tocFound: {
            type: Type.BOOLEAN,
            description: 'True if an explicit Table of Contents was found.',
          },
          documentTitle: {
            type: Type.STRING,
            description: 'Exact title of the report/document.',
          },
          detectedLanguage: {
            type: Type.STRING,
            description: 'Primary source language of the document.',
          },
          pageOffsetInfo: {
            type: Type.STRING,
            description: 'Explanation of how printed report page numbers map to 1-based PDF page numbers.',
          },
          sections: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                titleOriginal: {
                  type: Type.STRING,
                  description: 'Exact section heading as printed in the original language.',
                },
                titleRu: {
                  type: Type.STRING,
                  description: 'Accurate Russian translation of the section heading.',
                },
                printedPageStart: {
                  type: Type.STRING,
                  description: 'Printed page label from the TOC (e.g. "12", "iv"), or empty string if none.',
                },
                pdfStartPage: {
                  type: Type.INTEGER,
                  description: 'Actual 1-based start page/block index (1..totalPages).',
                },
                pdfEndPage: {
                  type: Type.INTEGER,
                  description: 'Actual 1-based end page/block index (>= pdfStartPage and <= totalPages).',
                },
                level: {
                  type: Type.INTEGER,
                  description: 'Hierarchy level: 1 for main chapter/part, 2 for subsection.',
                },
              },
              required: ['titleOriginal', 'titleRu', 'printedPageStart', 'pdfStartPage', 'pdfEndPage', 'level'],
            },
          },
        },
        required: ['tocFound', 'documentTitle', 'detectedLanguage', 'pageOffsetInfo', 'sections'],
      };

      // Handle text/markdown files (e.g., extracted via Docling)
      if (meta.fileType === 'text' && meta.chunksPath) {
        const textChunks = JSON.parse(
          await fs.promises.readFile(meta.chunksPath, 'utf-8')
        ) as string[];
        const previewSummary = textChunks
          .map((chunk, idx) => {
            const headings = chunk
              .split('\n')
              .filter((line) => /^#{1,3}\s+/.test(line.trim()))
              .slice(0, 8)
              .join('\n');
            const sample = chunk.slice(0, 450).replace(/\s+/g, ' ');
            return `--- БЛОК ${idx + 1} ---\nЗаголовки:\n${headings || '(нет заголовков)'}\nНачало: ${sample}`;
          })
          .join('\n\n')
          .slice(0, 90000);

        const textPrompt = `Проанализируй структуру текстового/Markdown документа, разбитого на блоки с 1 по ${meta.totalPages}.
Выведи точное оглавление разделов с номерами блоков (pdfStartPage..pdfEndPage в диапазоне 1..${meta.totalPages}).
Переведи названия разделов на русский. Не выдумывай разделы, которых нет в тексте.

Фрагменты блоков:\n${previewSummary}`;

        const response = await generateContentWithFailover(
          textPrompt,
          {
            responseMimeType: 'application/json',
            responseSchema: tocResponseSchema,
          },
          ai
        );

        const parsedResult = JSON.parse((response.text ?? '{}').trim());
        const rawSections = Array.isArray(parsedResult.sections) ? parsedResult.sections : [];
        const sections = rawSections
          .map((sec: Record<string, unknown>, idx: number) => {
            const sPage = Math.max(1, Math.min(Number(sec.pdfStartPage) || 1, meta.totalPages));
            const ePage = Math.max(sPage, Math.min(Number(sec.pdfEndPage) || sPage, meta.totalPages));
            return {
              id: `toc-${idx + 1}`,
              titleOriginal: String(sec.titleOriginal || `Block ${idx + 1}`).trim(),
              titleRu: String(sec.titleRu || sec.titleOriginal || `Раздел ${idx + 1}`).trim(),
              printedPageStart: String(sec.printedPageStart || '').trim(),
              pdfStartPage: sPage,
              pdfEndPage: ePage,
              level: Number(sec.level) === 2 ? 2 : 1,
            };
          })
          .sort((a: { pdfStartPage: number }, b: { pdfStartPage: number }) => a.pdfStartPage - b.pdfStartPage);

        const docTitle = String(
          parsedResult.documentTitle || meta.fileName.replace(/\.(md|markdown|txt)$/i, '')
        ).trim();
        const tocLines = sections.map((s: { level: number; titleRu: string; pdfStartPage: number; pdfEndPage: number }) => {
          const indent = s.level === 2 ? '  ' : '';
          return `${indent}- **${s.titleRu}** — блоки ${s.pdfStartPage}–${s.pdfEndPage}`;
        });

        res.json({
          tocFound: Boolean(parsedResult.tocFound),
          documentTitle: docTitle,
          detectedLanguage: String(parsedResult.detectedLanguage || 'Не определён').trim(),
          pageOffsetInfo: 'Текстовый/Markdown файл (разбит на логические блоки без графики).',
          sections,
          tocMarkdown: `# ${docTitle}\n\n## Оглавление\n\n${tocLines.join('\n')}\n`,
          scannedPagesNote: `Проанализировано ${meta.totalPages} текстовых блоков (модель: ${usedTocModel}).`,
        });
        return;
      }

      const buildPrompt = (inspectedDesc: string) => `Выведи точное оглавление отчёта с номерами страниц каждого раздела.
Всего страниц в PDF-файле: ${meta.totalPages}.
Сейчас ты анализируешь: ${inspectedDesc}.

Правила:
1. Не выдумывай разделы, которых нет в документе. Если на страницах есть напечатанное оглавление (Table of Contents / Contents), извлеки все его пункты точно и последовательно, установи tocFound = true.
2. Определи реальные 1-based номера страниц PDF (pdfStartPage и pdfEndPage в диапазоне 1..${meta.totalPages}). Учитывай, что печатная нумерация (printedPageStart) часто сдвинута относительно номеров страниц PDF из-за обложки и вводных страниц. В pageOffsetInfo честно укажи, совпадают ли печатные номера со страницами PDF или есть смещение (и если смещение точно определить по проанализированным страницам нельзя — так и напиши).
3. Для каждого раздела укажи titleOriginal (оригинальное название), titleRu (точный перевод на русский), printedPageStart, pdfStartPage, pdfEndPage, level (1 или 2).
4. Соседние разделы должны последовательно покрывать документ без противоречий (pdfEndPage >= pdfStartPage).`;

      const useFullFile = scanMode === 'full';
      let rangeStart = 1;
      let rangeEnd = meta.totalPages;
      let scannedPagesNote = '';

      if (scanMode === 'range') {
        rangeStart = Math.max(1, Math.min(Number(startPage) || 1, meta.totalPages));
        rangeEnd = Math.max(
          rangeStart,
          Math.min(Number(endPage) || Math.min(rangeStart + 19, meta.totalPages), meta.totalPages)
        );
      } else if (scanMode === 'auto') {
        if (meta.totalPages <= 25) {
          rangeStart = 1;
          rangeEnd = meta.totalPages;
        } else {
          rangeStart = 1;
          rangeEnd = 20;
        }
      }

      const runTocWithInlineRange = async (s: number, e: number) => {
        const sliced = await slicePdfPages(meta.pdfPath, s, e);
        const base64 = Buffer.from(sliced).toString('base64');
        const response = await generateContentWithFailover(
          {
            parts: [
              { inlineData: { mimeType: 'application/pdf', data: base64 } },
              { text: buildPrompt(`страницы PDF с ${s} по ${e}`) },
            ],
          },
          {
            responseMimeType: 'application/json',
            responseSchema: tocResponseSchema,
          },
          ai
        );
        return JSON.parse((response.text ?? '{}').trim());
      };

      const runTocWithFullFile = async () => {
        const uploaded = await ai.files.upload({
          file: meta.pdfPath,
          config: {
            mimeType: 'application/pdf',
            displayName: meta.fileName,
          },
        });
        if (!uploaded.name || !uploaded.uri) {
          throw new Error('Не удалось загрузить PDF в Gemini Files API.');
        }
        uploadedGeminiFileName = uploaded.name;
        await waitForFileActive(ai, uploaded.name);

        const response = await generateContentWithFailover(
          {
            parts: [
              { fileData: { fileUri: uploaded.uri, mimeType: 'application/pdf' } },
              { text: buildPrompt(`весь PDF-документ целиком (стр. 1–${meta.totalPages})`) },
            ],
          },
          {
            responseMimeType: 'application/json',
            responseSchema: tocResponseSchema,
          },
          ai
        );
        return JSON.parse((response.text ?? '{}').trim());
      };

      let parsedResult: {
        tocFound?: boolean;
        documentTitle?: string;
        detectedLanguage?: string;
        pageOffsetInfo?: string;
        sections?: Array<{
          titleOriginal?: string;
          titleRu?: string;
          printedPageStart?: string;
          pdfStartPage?: number;
          pdfEndPage?: number;
          level?: number;
        }>;
      };

      if (useFullFile) {
        parsedResult = await runTocWithFullFile();
        scannedPagesNote = `Просканирован весь PDF целиком (${meta.totalPages} стр. · ${usedTocModel}).`;
      } else {
        parsedResult = await runTocWithInlineRange(rangeStart, rangeEnd);
        scannedPagesNote = `Проанализированы страницы PDF ${rangeStart}–${rangeEnd} из ${meta.totalPages} (${usedTocModel}).`;

        if (scanMode === 'auto' && meta.totalPages > 25 && !parsedResult.tocFound) {
          parsedResult = await runTocWithFullFile();
          scannedPagesNote = `Оглавление не найдено на стр. 1–20; выполнен полный скан PDF (${meta.totalPages} стр. · ${usedTocModel}).`;
        }
      }

      const rawSections = Array.isArray(parsedResult.sections) ? parsedResult.sections : [];
      const sections = rawSections
        .map((sec, idx) => {
          const sPage = Math.max(1, Math.min(Number(sec.pdfStartPage) || 1, meta.totalPages));
          const ePage = Math.max(sPage, Math.min(Number(sec.pdfEndPage) || sPage, meta.totalPages));
          return {
            id: `toc-${idx + 1}`,
            titleOriginal: (sec.titleOriginal || `Section ${idx + 1}`).trim(),
            titleRu: (sec.titleRu || sec.titleOriginal || `Раздел ${idx + 1}`).trim(),
            printedPageStart: (sec.printedPageStart || '').trim(),
            pdfStartPage: sPage,
            pdfEndPage: ePage,
            level: Number(sec.level) === 2 ? 2 : 1,
          };
        })
        .sort((a, b) => a.pdfStartPage - b.pdfStartPage);

      const tocLines = sections.map((s) => {
        const indent = s.level === 2 ? '  ' : '';
        const printedInfo = s.printedPageStart ? ` (в отчёте стр. ${s.printedPageStart})` : '';
        return `${indent}- **${s.titleRu}** — стр. PDF ${s.pdfStartPage}–${s.pdfEndPage}${printedInfo}`;
      });

      const docTitle = (parsedResult.documentTitle || meta.fileName.replace(/\.pdf$/i, '')).trim();
      const tocMarkdown = `# ${docTitle}\n\n## Оглавление\n\n${tocLines.join('\n')}\n`;

      res.json({
        tocFound: Boolean(parsedResult.tocFound),
        documentTitle: docTitle,
        detectedLanguage: (parsedResult.detectedLanguage || 'Не определён').trim(),
        pageOffsetInfo: (
          parsedResult.pageOffsetInfo ||
          'Проверьте соответствие страниц PDF и номеров в отчёте вручную.'
        ).trim(),
        sections,
        tocMarkdown,
        scannedPagesNote,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    } finally {
      if (uploadedGeminiFileName) {
        try {
          const ai = getAiClient();
          await ai.files.delete({ name: uploadedGeminiFileName });
        } catch {
          // Ignore cleanup errors
        }
      }
    }
  });

  app.post('/api/pdf/translate', async (req: Request, res: Response) => {
    const {
      docId,
      startPage,
      endPage,
      sectionTitle = '',
      customInstructions = '',
      modelId,
      modelQueue,
      style = 'simple',
    } = req.body as {
      docId?: string;
      startPage?: number;
      endPage?: number;
      sectionTitle?: string;
      customInstructions?: string;
      modelId?: string;
      modelQueue?: string[];
      style?: TranslationStyle;
    };

    if (!docId) {
      res.status(400).json({ error: 'Не указан docId.' });
      return;
    }

    const meta = getDocMeta(docId);
    if (!meta) {
      res.status(404).json({
        error: 'Документ не найден на сервере (сессия истекла). Загрузите файл заново.',
      });
      return;
    }

    const queue = resolveModelQueue(modelQueue, modelId);
    const sPage = Math.max(1, Math.min(Number(startPage) || 1, meta.totalPages));
    const ePage = Math.max(sPage, Math.min(Number(endPage) || sPage, meta.totalPages));
    const pageSpan = ePage - sPage + 1;

    if (pageSpan > 25) {
      res.status(400).json({
        error: `Выбрано ${pageSpan} ед. Максимум за один запрос — 25 (рекомендуется 10–15 страниц для дословного перевода без обрыва). Разбейте диапазон на части.`,
      });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    const sendEvent = (payload: Record<string, unknown>) => {
      if (!clientClosed && !res.writableEnded) {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
      }
    };

    let clientClosed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        clientClosed = true;
      }
    });

    let tempSubPdfPath: string | null = null;
    let uploadedGeminiFileName: string | null = null;

    try {
      const ai = getAiClient();

      const sectionLabel = sectionTitle.trim() ? ` (раздел: «${sectionTitle.trim()}»)` : '';
      const extraNote = customInstructions.trim()
        ? `\nДополнительные указания по терминологии/оформлению:\n${customInstructions.trim()}`
        : '';

      const systemInstruction =
        style === 'original_md'
          ? `Ты — высокоточный экстрактор документов и OCR-разметчик в Markdown.
Твоя задача — извлечь ПОЛНЫЙ текст предоставленных страниц НА ЯЗЫКЕ ОРИГИНАЛА (НЕ ПЕРЕВОДИТЬ на русский!) в чистом формате Markdown (.md).

Строгие правила:
1. НИЧЕГО НЕ ПЕРЕВОДИ — оставляй весь текст, заголовки, единицы измерения и термины строго на исходном языке документа.
2. НИЧЕГО НЕ СОКРАЩАЙ И НЕ ПРОПУСКАЙ: перенеси каждый абзац, список, сноску и подпись к рисунку.
3. ТАБЛИЦЫ: каждую таблицу (включая таблицы на сканах/изображениях) оформи валидной Markdown-таблицей (| Col 1 | Col 2 | с разделителем | --- | --- |).
4. ГРАФИКИ И РИСУНКИ: для каждого графика/диаграммы выпиши его оригинальный заголовок и все видимые числовые подписи, оси и легенду в виде Markdown-таблицы или списка. Если точных числовых подписей на графике нет, честно напиши «[no exact numeric labels on chart]».
5. ВЫВОД: возвращай только чистый Markdown без вводных слов и без обёртки \`\`\`markdown.`
          : style === 'simple'
            ? `Ты — профессиональный технический переводчик.
Твоя задача — выдать простой, чистый, аккуратный и дословный перевод предоставленного фрагмента на русский язык в формате обычного Markdown (.md).

Строгие правила:
1. НЕ СОКРАЩАЙ И НЕ ПЕРЕСКАЗЫВАЙ основной текст, не выбрасывай цифры, проценты, даты, единицы измерения и факты.
2. Форматируй документ просто и чисто: заголовки (#, ##, ###), обычные абзацы, списки и понятные Markdown-таблицы (| ... |). Не добавляй служебные HTML-комментарии вроде <!-- стр. X -->.
3. Работа с графиками и контекстом: если в документе есть изображения графиков ИЛИ только текстовые подписи/упоминания графиков (например, после удаления графики конвертером), извлеки все доступные цифры, подписи к рисункам и текстовый контекст (что именно показывает график, какие выводы и показатели к нему относятся в соседних абзацах).
4. ЧЕСТНОСТЬ: если график отсутствует (графика вырезана) или на нём нет числовых подписей — не выдумывай точные числа, а опирайся строго на то, что видно или написано в тексте.
5. Возвращай сразу чистый русский Markdown без вводных фраз («Вот перевод:») и без обёртки \`\`\`markdown.`
            : `Ты — профессиональный технический и финансовый переводчик.
Твоя задача — выполнить полный, дословный, точный перевод предоставленных страниц на русский язык в формате чистого Markdown (.md).

Строгие правила:
1. НИЧЕГО НЕ СОКРАЩАЙ И НЕ ПЕРЕСКАЗЫВАЙ. Переводи каждый абзац, заголовок, пункт списка, сноску и подпись к рисунку последовательно от начала фрагмента до конца.
2. СОХРАНЯЙ ВСЕ ЦИФРЫ И ФАКТЫ В ТОЧНОСТИ: числа, проценты, даты, валюты, артикулы, формулы, коэффициенты.
3. ТАБЛИЦЫ: каждую таблицу оформляй валидными Markdown-таблицами (| Колонка 1 | Колонка 2 | с разделителем | --- | --- |). Не пропускай строки и столбцы.
4. ГРАФИКИ И КОНТЕКСТ: для каждого графика/диаграммы приведи его переведённое название, извлеки все числовые значения с осей/подписей/легенды в виде Markdown-таблицы или списка и обязательно сохрани/подтяни поясняющий контекст из текста (выводы, комментарии, ссылки на рисунок). Если графика в файле отсутствует или числовых подписей нет — честно напиши «[точные числовые значения на графике отсутствуют]» и дай только подтверждённый контекст из текста, без домыслов.
5. ВЫВОД: возвращай сразу готовый чистый Markdown без вводных слов и без обёртки \`\`\`markdown ... \`\`\`.`;

      let contentsPayload:
        | string
        | { parts: Array<{ inlineData?: { mimeType: string; data: string }; fileData?: { fileUri: string; mimeType: string }; text?: string }> };

      if (meta.fileType === 'text' && meta.chunksPath) {
        const textChunks = JSON.parse(
          await fs.promises.readFile(meta.chunksPath, 'utf-8')
        ) as string[];
        const slicedText = textChunks.slice(sPage - 1, ePage).join('\n\n');
        contentsPayload =
          style === 'original_md'
            ? `Извлеки и структурируй в чистый Markdown без перевода (строго на исходном языке) следующий фрагмент (блоки с ${sPage} по ${ePage}${sectionLabel}). Сохрани весь текст дословно, все цифры, таблицы в Markdown и подписи/контекст рисунков.${extraNote}

--- НАЧАЛО ФРАГМЕНТА ---
${slicedText}
--- КОНЕЦ ФРАГМЕНТА ---`
            : `Переведи дословно на русский язык следующий фрагмент (блоки с ${sPage} по ${ePage}${sectionLabel}).
Файл загружен в текстовом виде (без растровой графики), поэтому для любых упомянутых графиков, таблиц и рисунков обязательно извлеки весь доступный числовой и смысловой контекст из подписей и окружающих абзацев.
Не сокращай текст, сохрани все цифры, оформи таблицы в Markdown.${extraNote}

--- НАЧАЛО ФРАГМЕНТА ---
${slicedText}
--- КОНЕЦ ФРАГМЕНТА ---`;
      } else {
        const subPdfBytes = await slicePdfPages(meta.pdfPath, sPage, ePage);
        let pdfPart:
          | { inlineData: { mimeType: string; data: string } }
          | { fileData: { fileUri: string; mimeType: string } };

        if (subPdfBytes.byteLength <= 15 * 1024 * 1024) {
          pdfPart = {
            inlineData: {
              mimeType: 'application/pdf',
              data: Buffer.from(subPdfBytes).toString('base64'),
            },
          };
        } else {
          tempSubPdfPath = path.join(UPLOAD_DIR, `slice-${crypto.randomUUID()}.pdf`);
          await fs.promises.writeFile(tempSubPdfPath, subPdfBytes);
          const uploaded = await ai.files.upload({
            file: tempSubPdfPath,
            config: { mimeType: 'application/pdf' },
          });
          if (!uploaded.name || !uploaded.uri) {
            throw new Error('Не удалось загрузить фрагмент PDF в Gemini File API.');
          }
          uploadedGeminiFileName = uploaded.name;
          await waitForFileActive(ai, uploaded.name);
          pdfPart = {
            fileData: { fileUri: uploaded.uri, mimeType: 'application/pdf' },
          };
        }

        const userPrompt =
          style === 'original_md'
            ? `Извлеки дословно НА ЯЗЫКЕ ОРИГИНАЛА (без перевода на русский) приложенный фрагмент — страницы PDF с ${sPage} по ${ePage}${sectionLabel}.
Не сокращай, сохрани все цифры, даты, единицы измерения. Все таблицы и читаемые значения с графиков/рисунков оформи в Markdown.${extraNote}`
            : `Переведи дословно на русский язык приложенный фрагмент — страницы PDF с ${sPage} по ${ePage}${sectionLabel}.
Не сокращай, не пересказывай, сохрани все цифры, даты, единицы измерения, названия компаний и сноски.
Таблицы и ключевые значения с графиков (а также контекст к графикам из текста и подписей) оформи в Markdown.${extraNote}`;

        contentsPayload = {
          parts: [pdfPart, { text: userPrompt }],
        };
      }

      let completed = false;
      let lastError: unknown = null;
      const totalPasses = 2;

      for (let pass = 1; pass <= totalPasses; pass++) {
        if (clientClosed) break;

        for (let i = 0; i < queue.length; i++) {
          if (clientClosed) break;
          const candidateModel = queue[i];
          const hasNext = i < queue.length - 1;
          sendEvent({ type: 'model', model: candidateModel });

          let receivedAnyToken = false;
          try {
            const stream = await ai.models.generateContentStream({
              model: candidateModel,
              contents: contentsPayload,
              config: {
                systemInstruction,
              },
            });

            for await (const chunk of stream) {
              if (clientClosed) break;
              const text = chunk.text;
              if (text) {
                receivedAnyToken = true;
                sendEvent({ type: 'chunk', text });
              }
            }

            if (receivedAnyToken || !clientClosed) {
              completed = true;
              break;
            }
          } catch (err) {
            lastError = err;
            if (isFailoverError(err)) {
              if (receivedAnyToken) {
                sendEvent({ type: 'reset_chunk' });
              }
              if (hasNext) {
                const nextModel = queue[i + 1];
                sendEvent({
                  type: 'status',
                  message: `Модель ${candidateModel} недоступна или лимит исчерпан — переключаюсь на ${nextModel}...`,
                });
                continue;
              }
              if (pass < totalPasses) {
                const waitSec = 30;
                sendEvent({
                  type: 'status',
                  message: `Все 5 моделей временно упёрлись в минутный лимит. Пауза ${waitSec} сек и повторный проход...`,
                });
                await sleep(waitSec * 1000);
                break;
              }
            }
            throw err;
          }
        }

        if (completed) break;
      }

      if (!completed && !clientClosed) {
        throw lastError || new Error('Не удалось выполнить перевод ни одной моделью из очереди.');
      }

      if (!clientClosed) {
        sendEvent({ type: 'done' });
        res.end();
      }
    } catch (err) {
      if (!clientClosed) {
        const formatted = formatGeminiError(err);
        sendEvent({ type: 'error', error: formatted.message });
        res.end();
      }
    } finally {
      if (tempSubPdfPath) {
        fs.rmSync(tempSubPdfPath, { force: true });
      }
      if (uploadedGeminiFileName) {
        try {
          const ai = getAiClient();
          await ai.files.delete({ name: uploadedGeminiFileName });
        } catch {
          // Ignore cleanup errors
        }
      }
    }
  });

  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'API-маршрут не найден.' });
  });

  app.use((err: unknown, req: Request, res: Response, next: (e?: unknown) => void) => {
    if (req.path.startsWith('/api')) {
      const msg = err instanceof Error ? err.message : 'Ошибка обработки запроса на сервере.';
      res.status(500).json({ error: msg });
      return;
    }
    next(err);
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DocTranslate MD server running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
