/**
 * Register the production service worker without relying on inline script.
 * Keeping this in the module graph lets the app retain a strict CSP.
 */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  if (window.location.protocol === 'file:') return;

  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {
      // Offline support is progressive; a failed registration must not break the app.
    });
  }, { once: true });
}