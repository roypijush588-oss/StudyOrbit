import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

// Must match projectId in firebase-applet-config.json.
export const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'diesel-ocean-xs7sz';

const googleKeys = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

/** Returns the user id of a valid Firebase ID token, and throws for anything else. */
export async function verifyFirebaseToken(token: string, keys: JWTVerifyGetKey = googleKeys): Promise<string> {
  const { payload } = await jwtVerify(token, keys, {
    algorithms: ['RS256'],
    issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
    audience: FIREBASE_PROJECT_ID,
    requiredClaims: ['sub', 'exp'],
  });
  if (!payload.sub || payload.email_verified !== true) throw new Error('Unverified account');
  return payload.sub;
}
