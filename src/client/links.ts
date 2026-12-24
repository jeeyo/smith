/** The address of a link that leads out of Smith, or null for one that stays in it. */
export function externalUrl(href: string, page: string): string | null {
  try {
    const url = new URL(href, page);
    if (url.protocol === 'mailto:') return url.href;
    return /^https?:$/.test(url.protocol) && url.origin !== new URL(page).origin ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Opens links to other sites in a new window, which the desktop app hands to the default
 * browser. Followed in place, they would replace Smith, and the desktop app has no way back.
 */
export function keepLinksOutside() {
  document.addEventListener('click', event => {
    if (event.defaultPrevented || !(event.target instanceof Element)) return;
    const href = event.target.closest('a[href]')?.getAttribute('href');
    const url = href && externalUrl(href, window.location.href);
    if (!url) return;
    event.preventDefault();
    window.open(url, '_blank', 'noopener,noreferrer');
  });
}
