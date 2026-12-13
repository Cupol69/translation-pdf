export type ModelId =
  | 'gemini-3.6-flash'
  | 'gemini-3.7-flash'
  | 'gemini-3.8-flash'
  | 'gemini-3.5-flash'
  | 'gemini-3.5-flash-lite';

export const DEFAULT_MODEL_QUEUE: ModelId[] = [
  'gemini-3.6-flash',
  'gemini-3.7-flash',
  'gemini-3.8-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
];

export type TranslationStyle = 'simple' | 'detailed' | 'original_md';

export interface UploadedPdfInfo {
  docId: string;
  fileName: string;
  fileSize: number;
  totalPages: number;
  fileType?: 'pdf' | 'text';
  uploadedAt: string;
}

export interface TocSection {
  id: string;
  titleOriginal: string;
  titleRu: string;
  printedPageStart: string;
  pdfStartPage: number;
  pdfEndPage: number;
  level: number;
}

export interface TocExtractionResult {
  tocFound: boolean;
  documentTitle: string;
  detectedLanguage: string;
  pageOffsetInfo: string;
  sections: TocSection[];
  tocMarkdown: string;
  scannedPagesNote: string;
}

export type ChunkStatus = 'pending' | 'translating' | 'done' | 'error';

export interface TranslationChunk {
  id: string;
  title: string;
  startPage: number;
  endPage: number;
  status: ChunkStatus;
  markdown: string;
  statusNote?: string;
  usedModel?: string;
  errorMessage?: string;
  updatedAt?: string;
}
