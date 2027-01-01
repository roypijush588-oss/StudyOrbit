import { auth } from '../firebase';

const TOKEN_TIMEOUT_MS = 3000;

/**
 * Headers for the AI routes. Sign-in is optional: when a student is signed in,
 * the token is sent so the server can rate-limit their account separately.
 */
export async function aiHeaders(): Promise<Record<string, string>> {
  let token: string | undefined;
  const user = auth.currentUser;
  if (user) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      token = await Promise.race([
        user.getIdToken(),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), TOKEN_TIMEOUT_MS);
        }),
      ]);
    } catch {
      // A stale session must never stop an anonymous AI request.
      token = undefined;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}
