// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { PDF_SITES_DECLINED, PDF_SITES_GRANTED, PDF_SITE_ORIGINS, mountPdfSitesOffer } from '../src/ui/pdf-sites';

function mount(granted: boolean, answer: boolean | Error) {
  document.body.innerHTML = `<section id="pdf-sites" hidden>
    <button data-role="allow-pdf-sites">Allow reading PDFs from websites</button>
    <p data-role="pdf-sites-status"></p></section>`;
  const root = document.getElementById('pdf-sites') as HTMLElement;
  const contains = vi.fn(async () => granted);
  const request = vi.fn(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const offer = mountPdfSitesOffer(root, { contains, request });
  const button = root.querySelector('button') as HTMLButtonElement;
  const status = root.querySelector('[data-role="pdf-sites-status"]') as HTMLElement;
  return { root, offer, button, status, contains, request };
}

const flush = () => new Promise((done) => setTimeout(done, 0));

describe('onboarding: optional permission for PDFs from websites', () => {
  it('is offered without asking anything on load', async () => {
    const view = mount(false, true);
    await view.offer.refresh();
    expect(view.root.hidden).toBe(false);
    expect(view.button.hidden).toBe(false);
    expect(view.status.textContent).toBe('');
    expect(view.request).not.toHaveBeenCalled();
  });

  it('asks for http and https only on the click (granted)', async () => {
    const view = mount(false, true);
    await view.offer.refresh();
    view.button.click();
    expect(view.request).toHaveBeenCalledWith(PDF_SITE_ORIGINS);
    await flush();
    expect(view.button.hidden).toBe(true);
    expect(view.status.textContent).toBe(PDF_SITES_GRANTED);
  });

  it('a no (or a refused request) leaves everything working and says so', async () => {
    for (const answer of [false, new Error('no gesture')]) {
      const view = mount(false, answer);
      await view.offer.refresh();
      view.button.click();
      await flush();
      expect(view.button.hidden).toBe(false);
      expect(view.button.disabled).toBe(false);
      expect(view.status.textContent).toBe(PDF_SITES_DECLINED);
    }
  });

  it('shows the permission as already allowed', async () => {
    const view = mount(true, true);
    await view.offer.refresh();
    expect(view.button.hidden).toBe(true);
    expect(view.status.textContent).toBe(PDF_SITES_GRANTED);
  });
});
