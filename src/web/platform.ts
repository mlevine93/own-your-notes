// Which kind of device and window the app is running in.

/** Opened from the home screen (Android, desktop) or as an iOS home screen app. */
export function isStandalone(w: { matchMedia?: (q: string) => { matches: boolean }; navigator?: any } = globalThis as never): boolean {
  return !!(w.matchMedia?.('(display-mode: standalone)').matches || w.matchMedia?.('(display-mode: fullscreen)').matches || w.navigator?.standalone === true);
}

/** iPhone or iPad Safari, where the only way to install is Share, then Add to Home Screen. */
export function isIosSafari(ua: string, maxTouchPoints = 0): boolean {
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && maxTouchPoints > 1); // iPadOS says "Macintosh"
  if (!ios) return false;
  // Other iOS browsers can add to the home screen too since iOS 16.4, but their menus differ; we only give Safari's steps.
  return /Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);
}

