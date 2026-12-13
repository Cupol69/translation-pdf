export async function parseJsonResponseSafe<T>(response: Response): Promise<T> {
  const rawText = await response.text();
  const trimmed = rawText.trim();

  const looksLikeHtml =
    trimmed.toLowerCase().startsWith('<!doctype') ||
    trimmed.toLowerCase().startsWith('<html');

  if (looksLikeHtml) {
    if (response.status === 413) {
      throw new Error(
        'Файл слишком большой для загрузки через прокси (лимит 30 МБ). Сожмите PDF до 30 МБ или предварительно извлеките текст в .md/.txt.'
      );
    }
    if (response.status === 502 || response.status === 503 || response.status === 504) {
      throw new Error(
        'Сервер ещё запускается или перезагружается (получена служебная страница вместо JSON). Подождите 3–5 секунд и повторите.'
      );
    }
    if (response.status === 403) {
      throw new Error(
        'Доступ к API отклонён прокси-сервером (403). Обновите страницу в браузере и повторите запрос.'
      );
    }
    throw new Error(
      `Сервер вернул HTML-страницу вместо JSON (HTTP ${response.status}). Обновите страницу или проверьте, что файл не превышает 30 МБ.`
    );
  }

  let parsed: unknown;
  try {
    parsed = trimmed ? JSON.parse(trimmed) : {};
  } catch {
    throw new Error(
      `Некорректный ответ сервера (HTTP ${response.status}): ${trimmed.slice(0, 140)}`
    );
  }

  if (!response.ok) {
    const errObj = parsed as { error?: string };
    throw new Error(errObj?.error || `Ошибка сервера (HTTP ${response.status}).`);
  }

  return parsed as T;
}
