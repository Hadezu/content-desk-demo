import { CONTENT_DESK_LIMITS, type ContentDeskError } from './content-desk-contract';

export class DeskRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export async function deskRequest<T>(path: string, payload?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, {
    cache: 'no-store', signal: signal ?? AbortSignal.timeout(15000),
    ...(payload === undefined ? {} : {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload)}),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as ContentDeskError | null;
    throw new DeskRequestError(response.status, body?.error?.code ?? '', body?.error?.message ?? '');
  }
  return response.status === 204 ? undefined as T : response.json();
}

export async function readDemoPng(file: File) {
  if (file.size === 0 || file.size > CONTENT_DESK_LIMITS.pngBytes || !/\.png$/i.test(file.name)) {
    throw new DeskRequestError(422, 'invalid_media', '');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
