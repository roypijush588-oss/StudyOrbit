import { auth } from '../firebase';

/**
 * Headers for the AI routes. Sign-in is optional: when a student is signed in,
 * the token is sent so the server can rate-limit their account separately.
 */
export async function aiHeaders(): Promise<Record<string, string>> {
  let token: string | undefined;
  try {
    token = await auth.currentUser?.getIdToken();
  } catch {
    // A stale session must never stop an anonymous AI request.
    token = undefined;
  }
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}
