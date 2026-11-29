/**
 * Optional (Chrome onboarding): let the PDF reader download PDFs from any website without asking
 * for each site. Most PDFs never need it (the toolbar click copies the PDF out of the tab with
 * activeTab); the reader needs a site's permission only when that copy fails or the file is very
 * large. Everything works without it. The request is made only inside the button's click handler.
 */

export const PDF_SITE_ORIGINS = ['http://*/*', 'https://*/*'];

export interface PdfSitesDeps {
  contains(origins: string[]): Promise<boolean>;
  request(origins: string[]): Promise<boolean>;
}

export const PDF_SITES_GRANTED =
  'Allowed. Read Sparrow uses this only to download PDFs you ask it to read. You can remove it on the extension’s Details page.';
export const PDF_SITES_DECLINED = 'Not allowed. Everything still works; the PDF reader asks for a site only if it needs to.';

export function mountPdfSitesOffer(root: HTMLElement, deps: PdfSitesDeps): { refresh(): Promise<void> } {
  const button = root.querySelector<HTMLButtonElement>('[data-role="allow-pdf-sites"]');
  const status = root.querySelector<HTMLElement>('[data-role="pdf-sites-status"]');
  const show = (granted: boolean, text: string): void => {
    if (button !== null) button.hidden = granted;
    if (status !== null) status.textContent = text;
  };
  button?.addEventListener('click', () => {
    // Synchronously inside the click: the gesture ends at the first await.
    button.disabled = true;
    void deps
      .request(PDF_SITE_ORIGINS)
      .then(
        (granted) => show(granted, granted ? PDF_SITES_GRANTED : PDF_SITES_DECLINED),
        () => show(false, PDF_SITES_DECLINED),
      )
      .finally(() => {
        button.disabled = false;
      });
  });
  return {
    async refresh() {
      root.hidden = false;
      const granted = await deps.contains(PDF_SITE_ORIGINS).catch(() => false);
      show(granted, granted ? PDF_SITES_GRANTED : '');
    },
  };
}
