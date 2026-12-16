import type {
  ApiError,
  CreateRoomResponse,
  HistoryResponse,
  PhraseView,
  PublicConfigResponse,
  RoomPreview,
} from './protocol';

export class ApiRequestError extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.name = 'ApiRequestError';
    this.code = code;
    this.status = status;
  }
}

async function parseError(res: Response): Promise<ApiRequestError> {
  let code = 'REQUEST_FAILED';
  let message = `请求失败（${res.status}）`;
  try {
    const body = (await res.json()) as Partial<ApiError>;
    if (body.code) code = body.code;
    if (body.message) message = body.message;
  } catch {
    // keep defaults
  }
  return new ApiRequestError(code, message, res.status);
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    throw new ApiRequestError('NETWORK_ERROR', '网络连接失败，请检查网络后重试', 0);
  }
  if (!res.ok) throw await parseError(res);
  return (await res.json()) as T;
}

export async function createRoom(
  name: string,
  token?: string | null,
  turnstileToken?: string | null,
): Promise<CreateRoomResponse> {
  return request<CreateRoomResponse>('/api/rooms', {
    method: 'POST',
    body: JSON.stringify({
      name,
      ...(token ? { token } : {}),
      ...(turnstileToken ? { turnstileToken } : {}),
    }),
  });
}

export async function fetchPreview(code: string): Promise<RoomPreview> {
  return request<RoomPreview>(`/api/rooms/${encodeURIComponent(code)}`);
}

export async function fetchHistory(code: string, token?: string | null): Promise<HistoryResponse> {
  const params = new URLSearchParams({ room: code });
  if (token) params.set('token', token);
  return request<HistoryResponse>(`/api/history?${params.toString()}`);
}

export async function fetchPhrases(): Promise<PhraseView[]> {
  const res = await request<{ phrases: PhraseView[] }>('/api/phrases');
  return res.phrases;
}

export async function fetchPublicConfig(): Promise<PublicConfigResponse> {
  return request<PublicConfigResponse>('/api/public-config');
}
