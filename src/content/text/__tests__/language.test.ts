import { describe, expect, it } from 'vitest';
import { extract } from '../extract';
import { detectPageLanguage, detectTextLanguage } from '../language';
import { loadFixture } from './helpers';

const ENGLISH =
  'The city council voted on Tuesday to approve a new park for the neighborhood. ' +
  'Supporters said the park would reconnect several neighborhoods that have been separated ' +
  'for many years, and they expect construction to begin next spring.';

const SPANISH =
  'El ayuntamiento aprobó el martes un plan para construir un parque junto al río. ' +
  'Los vecinos que apoyan la idea dicen que el parque volverá a conectar varios barrios ' +
  'que llevan más de un siglo separados por las vías del tren.';

describe('text language scoring', () => {
  it('detects English and Spanish with high confidence', () => {
    const english = detectTextLanguage(ENGLISH);
    expect(english.lang).toBe('en');
    expect(english.confidence).toBeGreaterThan(0.5);

    const spanish = detectTextLanguage(SPANISH);
    expect(spanish.lang).toBe('es');
    expect(spanish.confidence).toBeGreaterThan(0.5);
    expect(spanish.scores.es).toBeGreaterThan(spanish.scores.en);
  });

  it('uses Spanish signals on short samples', () => {
    expect(detectTextLanguage('¿Dónde está la estación de tren?').lang).toBe('es');
    expect(detectTextLanguage('The train station is over there.').lang).toBe('en');
  });

  it('returns other for non-Latin scripts and for dominant foreign function words', () => {
    const japanese = detectTextLanguage('こんにちは世界。これは日本語の文章です。');
    expect(japanese.lang).toBe('other');

    const french = detectTextLanguage(
      'Bonjour, ceci est un texte français avec des mots ordinaires et une longue phrase.',
    );
    expect(french.lang).toBe('other');
  });

  it('stays low-confidence for a single word', () => {
    expect(detectTextLanguage('Introduction').confidence).toBe(0);
  });
});

describe('page language', () => {
  it('trusts a confident text detection over a contradictory lang attribute (AC-LG-2)', () => {
    const document = loadFixture('spanish-mislabeled.html');
    expect(document.documentElement.getAttribute('lang')).toBe('en');
    const extraction = extract(document, { mode: 'main' });

    expect(extraction.lang).toBe('es');
    expect(extraction.language.detected).toBe('es');
    expect(extraction.language.source).toBe('text');
    expect(extraction.sentences.every((sentence) => sentence.lang === 'es')).toBe(true);
  });

  it('honours lang="es" even when the text scorer is weak', () => {
    const document = loadFixture('spanish-article.html');
    const extraction = extract(document, { mode: 'main' });
    expect(extraction.lang).toBe('es');
    expect(extraction.sentences.every((sentence) => sentence.lang === 'es')).toBe(true);
  });

  it('falls back to English and marks unsupported languages (LG-4)', () => {
    const document = loadFixture('spanish-article.html');
    document.documentElement.setAttribute('lang', 'ja');
    document.body.innerHTML = '<article><p>これは日本語の文章です。短い例です。</p></article>';

    const info = detectPageLanguage(document, document.body.textContent ?? '');
    expect(info.lang).toBe('en');
    expect(info.detected).toBe('other');
    expect(info.unsupported).toBe(true);
  });

  it('detects per-block languages on a mixed page (LG-2)', () => {
    const extraction = extract(loadFixture('mixed-language.html'), { mode: 'main' });
    expect(extraction.lang).toBe('en');

    const spanishSection = extraction.blocks.find((block) =>
      block.text.includes('El museo publicó'),
    );
    expect(spanishSection?.lang).toBe('es');

    // No lang attribute, but confidently Spanish text.
    const untagged = extraction.blocks.find((block) =>
      block.text.includes('Esta sección no tiene etiqueta'),
    );
    expect(untagged?.lang).toBe('es');

    const english = extraction.blocks.find((block) =>
      block.text.includes('The museum published'),
    );
    expect(english?.lang).toBe('en');
  });
});
