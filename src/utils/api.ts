import { Capacitor } from '@capacitor/core';

export const PRODUCTION_API_BASE_URL =
  'https://studyorbit-six.vercel.app';

export function resolveApiBaseUrl(params: {
  isNative: boolean;
  configuredUrl?: string;
}): string {
  const configured = (params.configuredUrl || '').trim().replace(/\/+$/, '');
  if (params.isNative) {
    if (configured) {
      try {
        const parsed = new URL(configured);
        const isLocalHost =
          parsed.hostname === 'localhost' ||
          parsed.hostname === '127.0.0.1' ||
          parsed.hostname === '0.0.0.0';
        if (parsed.protocol === 'https:' && !isLocalHost) {
          return configured;
        }
      } catch {
        // Fall through to production HTTPS origin
      }
    }
    return PRODUCTION_API_BASE_URL;
  }
  return configured;
}

const apiBaseUrl = resolveApiBaseUrl({
  isNative: Capacitor.isNativePlatform(),
  configuredUrl: import.meta.env?.VITE_API_BASE_URL || '',
});

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/')
    ? path
    : `/${path}`;

  return `${apiBaseUrl}${normalizedPath}`;
}
