const API = import.meta.env.VITE_API_URL ?? 'http://localhost:4000';
export const API_BASE = API;

export interface User { id: string; email: string; name: string; avatar: string | null; }
export interface EmailRow { id: string; to: string; from: string; subject: string; body: string; bodyHtml?: string | null; isStarred: boolean; archivedAt: string | null; deletedAt: string | null; status: 'scheduled' | 'sending' | 'sent' | 'failed'; scheduledAt: string; sentAt: string | null; failedAt: string | null; error: string | null; }
export interface EmailAttachment { fileName: string; contentType: string; contentBase64: string; }
export interface EmailResponse { emails: EmailRow[]; counts: Record<string, number>; nextCursor: string | null; }
export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API}${path}`, { ...init, credentials: 'include', headers: { 'content-type': 'application/json', ...init.headers } });
  if (!response.ok) {
    const data = await response.json().catch(() => ({})) as { error?: string };
    throw new Error(data.error ?? `Request failed (${response.status})`);
  }
  if (response.status === 204) return undefined as T;
  return response.json() as Promise<T>;
}
export const googleLoginUrl = `${API}/auth/google`;
