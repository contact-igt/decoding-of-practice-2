import { cookies } from 'next/headers';
const cookieName = 'dop_vls_application';
const base = () => (process.env.INVICTUS_BACKEND_URL || '').replace(/\/$/, '');
const key = () => process.env.VLS_CLIENT_KEY || 'vls_law';
export type Session = { requestId: string; mobile: string };
export async function api(path: string, method: string, body?: object) {
  if (!base()) throw new Error('Assessment service is unavailable.');
  const response = await fetch(base() + '/api/v1/vls-assessment' + path, { method, headers: { 'Content-Type': 'application/json', 'X-Client-Key': key() }, body: body ? JSON.stringify(body) : undefined, cache: 'no-store', signal: AbortSignal.timeout(20000) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok || result.success !== true) throw new Error(result.message || 'Unable to save your assessment.');
  return result.data;
}
export async function session() { const raw = (await cookies()).get(cookieName)?.value; try { return raw ? JSON.parse(raw) as Session : null; } catch { return null; } }
export async function saveSession(value: Session) { (await cookies()).set(cookieName, JSON.stringify(value), { httpOnly: true, sameSite: 'strict', secure: process.env.NODE_ENV === 'production', path: '/', maxAge: 7 * 86400 }); }
