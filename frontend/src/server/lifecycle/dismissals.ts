/** Grants a person set aside, with the reason. One small record per user: life/{userId}/dismissals */
import { keyPart, kv, update } from '../store';

export type Dismissals = Record<string, { reason: string | null; at: string }>;

export const dismissalsKey = (userId: string) => `life/${keyPart(userId)}/dismissals`;

export const loadDismissals = async (userId: string): Promise<Dismissals> => (await kv().get<Dismissals>(dismissalsKey(userId))) ?? {};

export async function saveDismissal(userId: string, grantId: string, reason: string | null): Promise<void> {
  await update<Dismissals>(dismissalsKey(userId), (current) => ({ ...(current ?? {}), [grantId]: { reason, at: new Date().toISOString() } }));
}

export async function clearDismissals(userId: string, grantIds: string[]): Promise<void> {
  const gone = new Set(grantIds);
  await update<Dismissals>(dismissalsKey(userId), (current) => {
    const kept = Object.entries(current ?? {}).filter(([id]) => !gone.has(id));
    return kept.length === Object.keys(current ?? {}).length ? undefined : Object.fromEntries(kept);
  });
}
