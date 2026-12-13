import { parseJsonResponseSafe } from './safeFetchJson';

export interface RawTextExtractionStats {
  totalPages: number;
  totalChars: number;
  emptyPagesCount: number;
}

export async function downloadRawTextFromServer(
  docId: string,
  fileName: string
): Promise<RawTextExtractionStats> {
  const response = await fetch('/api/pdf/extract-text', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ docId }),
  });

  const data = await parseJsonResponseSafe<{
    text: string;
    totalPages: number;
    totalChars: number;
    emptyPagesCount: number;
  }>(response);

  const baseName = fileName.replace(/\.(pdf|md|markdown|txt)$/i, '');
  const blob = new Blob([data.text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${baseName}_original.txt`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);

  return {
    totalPages: data.totalPages,
    totalChars: data.totalChars,
    emptyPagesCount: data.emptyPagesCount,
  };
}
