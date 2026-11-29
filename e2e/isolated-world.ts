import type { CDPSession, Page } from '@playwright/test';

/**
 * A content script injected with `chrome.scripting.executeScript` runs in the extension's isolated
 * world, which `page.evaluate` (the page's main world) cannot see. `Probe` evaluates expressions in
 * that world through its CDP execution context, so e2e tests can read the fake build's test hook.
 */

interface ExecutionContext {
  id: number;
  origin: string;
  auxData?: { type?: string; frameId?: string };
}

/** Evaluates expressions in the extension's isolated world of a page (where content.js runs). */
export class Probe {
  private readonly contexts: ExecutionContext[] = [];

  private constructor(
    private readonly cdp: CDPSession,
    private readonly extensionId: string,
  ) {
    cdp.on('Runtime.executionContextCreated', (event: { context: ExecutionContext }) => this.contexts.push(event.context));
    cdp.on('Runtime.executionContextsCleared', () => {
      this.contexts.length = 0;
    });
  }

  private mainFrameId = '';

  static async attach(page: Page, extensionId: string): Promise<Probe> {
    const probe = new Probe(await page.context().newCDPSession(page), extensionId);
    const tree = (await probe.cdp.send('Page.getFrameTree')) as { frameTree: { frame: { id: string } } };
    probe.mainFrameId = tree.frameTree.frame.id;
    await probe.cdp.send('Runtime.enable');
    return probe;
  }

  async eval<T>(expression: string): Promise<T | null> {
    const context = this.contexts
      .filter(
        (candidate) =>
          candidate.auxData?.type === 'isolated' &&
          candidate.auxData.frameId === this.mainFrameId &&
          candidate.origin.includes(this.extensionId),
      )
      .at(-1);
    if (context === undefined) return null;
    const answer = (await this.cdp.send('Runtime.evaluate', { expression, contextId: context.id, returnByValue: true })) as {
      result: { value?: T };
    };
    return answer.result.value ?? null;
  }
}
