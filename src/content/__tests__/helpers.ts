/**
 * Shared test utilities for the content-script UI tests.
 *
 * happy-dom has no CSS Custom Highlight API, so the highlighter tests install a small registry.
 * Everything else (adoptedStyleSheets, closed shadow roots, MutationObserver) is supported.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Window } from 'happy-dom';
import type { ContentCommand, OffscreenEvent } from '../../shared/messages';
import type { HighlightApi } from '../highlight/highlighter';
import type { ContentTransport } from '../transport';

export interface FakeHighlight extends Iterable<Range> {
  priority: number;
  add(range: Range): FakeHighlight;
  clear(): void;
  has(range: Range): boolean;
  readonly size: number;
  readonly ranges: Range[];
}

export interface HighlightApiMock {
  api: HighlightApi;
  registry: Map<string, FakeHighlight>;
  restore(): void;
}

class TestHighlight implements FakeHighlight {
  priority = 0;
  private readonly set = new Set<Range>();

  constructor(...ranges: Range[]) {
    for (const range of ranges) this.set.add(range);
  }

  add(range: Range): this {
    this.set.add(range);
    return this;
  }

  clear(): void {
    this.set.clear();
  }

  has(range: Range): boolean {
    return this.set.has(range);
  }

  delete(range: Range): boolean {
    return this.set.delete(range);
  }

  get size(): number {
    return this.set.size;
  }

  get ranges(): Range[] {
    return [...this.set];
  }

  [Symbol.iterator](): Iterator<Range> {
    return this.set[Symbol.iterator]();
  }

  forEach(callback: (range: Range) => void): void {
    for (const range of this.set) callback(range);
  }
}

/**
 * Creates the Color Highlight API mock (happy-dom does not implement `CSS.highlights`). It is
 * injected into `Highlighter`/`Session`, so no global state is patched.
 */
export function installHighlightApiMock(): HighlightApiMock {
  const registry = new Map<string, FakeHighlight>();
  const api: HighlightApi = {
    registry: registry as unknown as HighlightRegistry,
    createHighlight: () => new TestHighlight() as unknown as Highlight,
  };
  return {
    api,
    registry,
    restore(): void {
      registry.clear();
    },
  };
}

export interface TestPage {
  window: Window;
  document: Document;
}

export function loadHtml(html: string, url = 'https://example.test/article'): TestPage {
  const window = new Window({ url });
  window.document.write(html);
  return { window, document: window.document as unknown as Document };
}

export function loadFixture(name: string, url = 'https://example.test/article'): TestPage {
  const html = readFileSync(join(process.cwd(), 'src/content/text/__fixtures__', name), 'utf8');
  return loadHtml(html, url);
}

export interface FakeTransport extends ContentTransport {
  readonly sent: ContentCommand[];
  emit(event: OffscreenEvent): void;
  fireDisconnect(): void;
  readonly closed: boolean;
}

export function createFakeTransport(): FakeTransport {
  const sent: ContentCommand[] = [];
  const eventHandlers = new Set<(event: OffscreenEvent) => void>();
  const disconnectHandlers = new Set<() => void>();
  let closed = false;

  return {
    sent,
    get closed(): boolean {
      return closed;
    },
    post(command: ContentCommand): void {
      sent.push(command);
    },
    onEvent(handler: (event: OffscreenEvent) => void): () => void {
      eventHandlers.add(handler);
      return () => eventHandlers.delete(handler);
    },
    onDisconnect(handler: () => void): () => void {
      disconnectHandlers.add(handler);
      return () => disconnectHandlers.delete(handler);
    },
    close(): void {
      closed = true;
      eventHandlers.clear();
      disconnectHandlers.clear();
    },
    emit(event: OffscreenEvent): void {
      for (const handler of [...eventHandlers]) handler(event);
    },
    fireDisconnect(): void {
      for (const handler of [...disconnectHandlers]) handler();
    },
  };
}

export function lastCommand(transport: FakeTransport): ContentCommand | undefined {
  return transport.sent[transport.sent.length - 1];
}

export function scopeOf(command: ContentCommand | undefined): {
  sessionId: string;
  generationId: number;
} {
  if (command === undefined) throw new Error('no command sent');
  return { sessionId: command.sessionId, generationId: command.generationId };
}
