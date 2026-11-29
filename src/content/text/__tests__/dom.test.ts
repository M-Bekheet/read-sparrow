import { Window } from 'happy-dom';
import { describe, expect, it } from 'vitest';
import { matchesChromeHeuristic } from '../dom';

function matches(className: string, id = ''): boolean {
  const window = new Window({ url: 'https://example.test/' });
  window.document.write(`<body><div id="${id}" class="${className}"></div></body>`);
  const element = window.document.querySelector('div');
  if (element === null) throw new Error('missing element');
  return matchesChromeHeuristic(element as unknown as Element);
}

describe('chrome id/class heuristic', () => {
  it('matches chrome words as whole words, including camel-case compounds', () => {
    for (const className of [
      'share',
      'share-buttons',
      'shareButtons',
      'sd-sharing',
      'stellar-sharebar',
      'related-posts',
      'relatedPosts',
      'cookieBanner',
      'sidebar',
      'widget widget_text',
      'widget-area',
      'widgetArea',
    ]) {
      expect(matches(className), className).toBe(true);
    }
  });

  it('does not match ordinary words that merely start with a chrome word', () => {
    // AnkiWeb's shared-deck description: prose in a `shared-item-description` wrapper.
    for (const className of [
      'shared-item-description',
      'shared-content',
      'sharedfolder',
      'sharers',
      'reader-shared-notes',
    ]) {
      expect(matches(className), className).toBe(false);
    }
    expect(matches('', 'shared-deck')).toBe(false);
  });

  it('does not treat a page builder\'s widget wrappers as chrome', () => {
    // Elementor wraps every content block in these; `widget` only counts as a class name's head.
    for (const className of [
      'elementor-widget-container',
      'elementor-widget-wrap elementor-element-populated',
      'elementor-element elementor-widget elementor-widget-text-editor',
      'panel-widget-style',
    ]) {
      expect(matches(className), className).toBe(false);
    }
    // Other chrome words in a page builder's class names still count.
    expect(matches('elementor-widget elementor-widget-share-buttons')).toBe(true);
  });
});
