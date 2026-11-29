/**
 * The reader's one-click permission request, for a PDF it cannot fetch yet: a site's PDF the tab
 * could not copy (too large, or the copy failed) or, in Chrome, a local file.
 *
 * permissions.request needs a user gesture, so the request is made only inside the button's click
 * handler, never on load. A "no" is final for this page: the button goes away and the status points
 * to the file picker, so the user is not asked again. The same applies when the toolbar click's own
 * prompt was just declined (`denied`): the button is never offered.
 */

export interface AccessRequest {
  /** Optional host permission pattern to request, e.g. `https://example.com/*` or `file:///*`. */
  pattern: string;
  /** A local file (Chrome) rather than a site. */
  local: boolean;
  /** Host name shown in the explanation (null for local files). */
  host: string | null;
  /** Button text. */
  label: string;
  /** The user already declined the toolbar click's prompt for this PDF. */
  denied: boolean;
}

export interface AccessUi {
  button: HTMLButtonElement;
  setStatus(text: string): void;
  request(origins: string[]): Promise<boolean>;
}

export function deniedText(local: boolean): string {
  return local
    ? 'Permission not given. You can still open the file with “Open a PDF file”.'
    : 'Permission not given. You can still save the PDF and open it with “Open a PDF file”.';
}

function askText(request: AccessRequest): string {
  return request.host === null
    ? 'To read this PDF, allow Read Sparrow to open local files. The file stays on this computer.'
    : `To read this PDF, allow Read Sparrow to download files from ${request.host}. Nothing is sent anywhere.`;
}

/**
 * Offers the button and resolves with `load()`'s bytes once the user allowed access. Resolves with
 * null when the user declines (now or in the toolbar prompt); rejects when loading fails after the
 * grant (`loadError` maps the error).
 */
export function offerAccess(
  ui: AccessUi,
  request: AccessRequest,
  load: () => Promise<Uint8Array>,
  loadError: (error: unknown) => Error = (error) => (error instanceof Error ? error : new Error(String(error))),
): Promise<Uint8Array | null> {
  if (request.denied) {
    ui.button.hidden = true;
    ui.setStatus(deniedText(request.local));
    return Promise.resolve(null);
  }
  ui.setStatus(askText(request));
  ui.button.textContent = request.label;
  ui.button.hidden = false;
  return new Promise((resolve, reject) => {
    ui.button.onclick = () => {
      // Synchronously inside the click: the gesture ends at the first await.
      ui.button.disabled = true;
      void ui.request([request.pattern]).then(
        async (granted) => {
          ui.button.hidden = true;
          ui.button.disabled = false;
          ui.button.onclick = null;
          if (!granted) {
            ui.setStatus(deniedText(request.local));
            resolve(null);
            return;
          }
          ui.setStatus(request.local ? 'Opening the PDF…' : 'Downloading the PDF…');
          try {
            resolve(await load());
          } catch (error) {
            reject(loadError(error));
          }
        },
        (error: unknown) => {
          ui.button.disabled = false;
          reject(error instanceof Error ? error : new Error(String(error)));
        },
      );
    };
  });
}
