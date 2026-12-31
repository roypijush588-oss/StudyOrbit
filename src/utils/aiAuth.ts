import { auth } from '../firebase';

/** Headers for the AI routes, which only accept signed-in students. */
export async function aiHeaders(): Promise<Record<string, string>> {
  const token = await auth.currentUser?.getIdToken();
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}
