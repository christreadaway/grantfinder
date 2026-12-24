/** Who a session belongs to, and whether the page has typing that isn't saved yet. */

/** The user id inside a session token. Not verified: only used to tell one person's session from another's. */
export function tokenSubject(token: string | null): string | null {
  const payload = token?.split('.')[1];
  if (!payload) return null;
  try {
    const base64 = payload.replace(/-/g, '+').replace(/_/g, '/');
    const claims = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')));
    return typeof claims?.sub === 'string' ? claims.sub : null;
  } catch {
    return null;
  }
}

const unsaved = new Set<symbol>();
/** Count one form with unsaved typing; call the answer once it is saved, discarded or gone. */
export function holdUnsaved(): () => void {
  const key = Symbol('unsaved');
  unsaved.add(key);
  return () => void unsaved.delete(key);
}
export const hasUnsaved = (): boolean => unsaved.size > 0;

export const SIGN_IN_ENDED =
  'Your sign-in ended, so this was not saved. What you typed is still on this page. Sign in again in a new tab, then come back to this tab and save. If you were using GrantFinder as a guest, copy your text somewhere safe first, because a guest session can\'t be reopened.';
