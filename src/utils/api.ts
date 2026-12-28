import { Capacitor } from '@capacitor/core';

const PRODUCTION_API_BASE_URL =
  'https://studyorbit-six.vercel.app';

const configuredApiBaseUrl =
  (import.meta.env?.VITE_API_BASE_URL || '').trim();

const apiBaseUrl = (
  configuredApiBaseUrl ||
  (Capacitor.isNativePlatform()
    ? PRODUCTION_API_BASE_URL
    : '')
).replace(/\/+$/, '');

export function apiUrl(path: string): string {
  const normalizedPath = path.startsWith('/')
    ? path
    : `/${path}`;

  return `${apiBaseUrl}${normalizedPath}`;
}
