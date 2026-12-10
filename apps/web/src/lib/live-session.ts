import { signWalletMessage } from './wallet';

const SESSION_KEY = 'clearance.live.session';

export interface LiveWalletSession {
  token: string;
  account: string;
  expiresAt: string;
}

export function getLiveSession(): LiveWalletSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<LiveWalletSession>;
    if (!parsed.token || !parsed.account || !parsed.expiresAt) return null;
    if (Date.parse(parsed.expiresAt) <= Date.now() + 5_000) {
      window.sessionStorage.removeItem(SESSION_KEY);
      return null;
    }
    return parsed as LiveWalletSession;
  } catch {
    return null;
  }
}

export function getLiveSessionToken(): string | null {
  return getLiveSession()?.token ?? null;
}

export function clearLiveSession(): void {
  if (typeof window !== 'undefined') {
    window.sessionStorage.removeItem(SESSION_KEY);
  }
}

export async function ensureLiveSession(address: string): Promise<LiveWalletSession> {
  const existing = getLiveSession();
  if (existing && existing.account === address) {
    return existing;
  }

  const challengeRes = await fetch('/api/v1/wallet/challenge', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ address }),
  });
  const challenge = (await challengeRes.json()) as { challengeId?: string; message?: string };
  if (!challengeRes.ok || !challenge.challengeId || !challenge.message) {
    throw new Error(challenge.message || 'Could not start wallet sign-in.');
  }

  const signature = await signWalletMessage(address, challenge.message);
  const sessionRes = await fetch('/api/v1/wallet/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challengeId: challenge.challengeId, signature }),
  });
  const session = (await sessionRes.json()) as Partial<LiveWalletSession> & { message?: string };
  if (!sessionRes.ok || !session.token || !session.account || !session.expiresAt || session.account !== address) {
    throw new Error(session.message ?? 'Wallet sign-in failed.');
  }

  const next: LiveWalletSession = {
    token: session.token,
    account: session.account,
    expiresAt: session.expiresAt,
  };
  if (typeof window !== 'undefined') {
    window.sessionStorage.setItem(SESSION_KEY, JSON.stringify(next));
  }
  return next;
}
