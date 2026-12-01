const apiHost = typeof window === 'undefined' ? 'localhost' : window.location.hostname;
const isLocalHost = ['localhost', '127.0.0.1', '::1'].includes(apiHost);
const localApiOrigin = `http://${apiHost}:5000`;
const deployedApiOrigin = 'https://immigration-portal-downtown-cameras.trycloudflare.com';

export const API_ORIGIN = isLocalHost ? localApiOrigin : deployedApiOrigin;
export const API_BASE_URL = `${API_ORIGIN}/api`;

export function resolveApiImageUrl(imageUrl: string | null): string | null {
  if (!imageUrl) return null;
  return imageUrl.startsWith('/uploads/') ? `${API_ORIGIN}${imageUrl}` : imageUrl;
}