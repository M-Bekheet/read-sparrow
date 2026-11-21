import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  normalizeSpanishText,
  phonemizeSpanish,
  phonemizeSpanishWord,
  romanToNumber,
  spanishCardinal,
  spanishOrdinal,
} from '../src/engine/g2p-es';

interface FixtureEntry {
  text: string;
  ipa: string;
}

interface Fixture {
  generatedBy: string;
  words: FixtureEntry[];
  sentences: FixtureEntry[];
}

const fixture = JSON.parse(
  readFileSync(resolve(__dirname, '../src/engine/__fixtures__/es-espeak.json'), 'utf8'),
) as Fixture;

/** Removes punctuation, stress marks and whitespace so only phonemes are compared. */
function phonemesOnly(ipa: string): string {
  return ipa.replace(/[;:,.!?¡¿—…"«»“”()[\]\sˈˌ]/g, '');
}

/** Levenshtein distance over Unicode code points. */
function editDistance(a: string, b: string): number {
  const left = Array.from(a);
  const right = Array.from(b);
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const substitution = (previous[j - 1] as number) + (left[i - 1] === right[j - 1] ? 0 : 1);
      current[j] = Math.min((previous[j] as number) + 1, (current[j - 1] as number) + 1, substitution);
    }
    previous = current;
  }
  return previous[right.length] as number;
}

function spokenOf(text: string): string[] {
  return normalizeSpanishText(text).refs.map((ref) => ref.text);
}

describe('Spanish G2P against the eSpeak-NG fixture', () => {
  it(`matches at least 85% of ${fixture.words.length} words exactly`, () => {
    const mismatches: string[] = [];
    let matches = 0;
    for (const { text, ipa } of fixture.words) {
      const ours = phonemizeSpanishWord(text);
      if (ours === ipa) {
        matches += 1;
      } else {
        mismatches.push(`  ${text.padEnd(16)} espeak=${ipa}  ours=${ours}`);
      }
    }
    const rate = matches / fixture.words.length;
    if (mismatches.length > 0) {
      console.log(`Spanish word mismatches (${mismatches.length}):\n${mismatches.join('\n')}`);
    }
    expect(rate).toBeGreaterThanOrEqual(0.85);
  });

  it('stays within 5% phoneme edit distance on the sentence corpus', () => {
    let distance = 0;
    let length = 0;
    const mismatches: string[] = [];
    for (const { text, ipa } of fixture.sentences) {
      const ours = phonemesOnly(phonemizeSpanish(text).phonemes);
      const expected = phonemesOnly(ipa);
      distance += editDistance(ours, expected);
      length += expected.length;
      if (ours !== expected) mismatches.push(`  ${text}\n    espeak=${expected}\n    ours=  ${ours}`);
    }
    const ratio = distance / Math.max(1, length);
    console.log(
      `Spanish sentence phoneme edit distance ${distance}/${length} = ${(ratio * 100).toFixed(2)}%`,
    );
    if (mismatches.length > 0) console.log(mismatches.join('\n'));
    expect(ratio).toBeLessThanOrEqual(0.05);
  });
});

describe('Spanish rule coverage', () => {
  it('handles digraphs and Castilian consonants', () => {
    expect(phonemizeSpanishWord('chico')).toBe('tʃˈiko');
    expect(phonemizeSpanishWord('calle')).toBe('kˈaʎe');
    expect(phonemizeSpanishWord('perro')).toBe('pˈero');
    expect(phonemizeSpanishWord('queso')).toBe('kˈeso');
    expect(phonemizeSpanishWord('guerra')).toBe('ɡˈera');
    expect(phonemizeSpanishWord('pingüino')).toBe('pˌiŋɡuˈino');
    expect(phonemizeSpanishWord('cinco')).toBe('θˈinko');
    expect(phonemizeSpanishWord('gente')).toBe('xˈɛnte');
    expect(phonemizeSpanishWord('joven')).toBe('xˈoβen');
    expect(phonemizeSpanishWord('niño')).toBe('nˈiɲo');
    expect(phonemizeSpanishWord('hola')).toBe('ˈola');
    expect(phonemizeSpanishWord('taxi')).toBe('tˈaksi');
  });

  it('spirantizes b/d/g in the right contexts', () => {
    expect(phonemizeSpanishWord('cabeza')).toBe('kaβˈeθa');
    expect(phonemizeSpanishWord('dedo')).toBe('dˈeðo');
    expect(phonemizeSpanishWord('amigo')).toBe('amˈiɣo');
    expect(phonemizeSpanishWord('tengo')).toBe('tˈɛŋɡo');
    expect(phonemizeSpanishWord('caldo')).toBe('kˈalðo');
    expect(phonemizeSpanishWord('dogma')).toBe('dˈoɡma');
    expect(phonemizeSpanish('la boca').phonemes).toBe('la βˈoka');
    expect(phonemizeSpanish('un bebé').phonemes).toBe('ˈum beβˈe');
    expect(phonemizeSpanish('el dedo').phonemes).toBe('el ðˈeðo');
    expect(phonemizeSpanish('es grande').phonemes).toBe('ˈes ɣɾˈande');
  });

  it('distinguishes r and ɾ and assimilates nasals across words', () => {
    expect(phonemizeSpanishWord('perro')).toBe('pˈero');
    expect(phonemizeSpanishWord('pera')).toBe('pˈeɾa');
    expect(phonemizeSpanishWord('radio')).toBe('rˈaðjo');
    expect(phonemizeSpanish('un gato').phonemes).toBe('ˈuŋ ɡˈato');
    expect(phonemizeSpanish('un viaje').phonemes).toBe('ˈum bjˈaxe');
    expect(phonemizeSpanish('en Madrid').phonemes).toBe('en maðɾˈid');
    expect(phonemizeSpanish('conmigo').phonemes).toBe('konmˈiɣo');
  });

  it('handles diphthongs, hiatus and the l/r exception', () => {
    expect(phonemizeSpanishWord('tiene')).toBe('tjˈene');
    expect(phonemizeSpanishWord('bueno')).toBe('bwˈeno');
    expect(phonemizeSpanishWord('ciudad')).toBe('θjuðˈad');
    expect(phonemizeSpanishWord('cuidado')).toBe('kwiðˈaðo');
    expect(phonemizeSpanishWord('ruido')).toBe('ruˈiðo');
    expect(phonemizeSpanishWord('triunfo')).toBe('tɾiˈunfo');
    expect(phonemizeSpanishWord('caliente')).toBe('kaljˈɛnte');
    expect(phonemizeSpanishWord('aire')).toBe('ˈaɪɾe');
    expect(phonemizeSpanishWord('aula')).toBe('ˈaʊla');
    expect(phonemizeSpanishWord('río')).toBe('rˈio');
    expect(phonemizeSpanishWord('país')).toBe('paˈis');
    expect(phonemizeSpanishWord('ahora')).toBe('aˈoɾa');
    expect(phonemizeSpanishWord('prohibir')).toBe('pɾˌoiβˈiɾ');
  });

  it('places primary and secondary stress like eSpeak', () => {
    expect(phonemizeSpanishWord('médico')).toBe('mˈeðiko');
    expect(phonemizeSpanishWord('teléfono')).toBe('telˈefono');
    expect(phonemizeSpanishWord('papel')).toBe('papˈel');
    expect(phonemizeSpanishWord('corazón')).toBe('kˌoɾaθˈon');
    expect(phonemizeSpanishWord('importante')).toBe('ˌimpoɾtˈante');
    expect(phonemizeSpanishWord('universidad')).toBe('ˌuniβˌeɾsiðˈad');
    expect(phonemizeSpanishWord('rápidamente')).toBe('rˈapiðamˈente');
  });

  it('unstresses function words only when another word follows in the clause', () => {
    expect(phonemizeSpanish('de casa').phonemes).toBe('de kˈasa');
    expect(phonemizeSpanish('casa de').phonemes).toBe('kˈasa ðˈe');
    expect(phonemizeSpanish('de, casa').phonemes).toBe('dˈe, kˈasa');
    expect(phonemizeSpanish('para ella').phonemes).toBe('pˌaɾa ˈeʎa');
    expect(phonemizeSpanish('nuestro casa').phonemes).toBe('nwˌestɾo kˈasa');
    expect(phonemizeSpanish('quien casa').phonemes).toBe('kjen kˈasa');
  });

  it('expands numbers, ordinals, currency and abbreviations', () => {
    expect(spokenOf('Tengo 25 años')).toEqual(['Tengo', 'veinticinco', 'años']);
    expect(spokenOf('El año 1995')).toEqual(['El', 'año', 'mil', 'novecientos', 'noventa', 'y', 'cinco']);
    expect(spokenOf('Cuesta 3,14 euros')).toEqual(['Cuesta', 'tres', 'coma', 'catorce', 'euros']);
    expect(spokenOf('El 1º de mayo')).toEqual(['El', 'primero', 'de', 'mayo']);
    expect(spokenOf('El 21º puesto')).toEqual(['El', 'vigésimo', 'primero', 'puesto']);
    expect(spokenOf('Cuesta 20 €')).toEqual(['Cuesta', 'veinte', 'euros']);
    expect(spokenOf('El 50 % vino')).toEqual(['El', 'cincuenta', 'por', 'ciento', 'vino']);
    expect(spokenOf('El Dr. García')).toEqual(['El', 'doctor', 'García']);
    expect(spokenOf('La Sra. López')).toEqual(['La', 'señora', 'López']);
    expect(spokenOf('EE. UU. y México')).toEqual(['ee', 'uu', 'y', 'México']);
    expect(spokenOf('La pág. 12')).toEqual(['La', 'página', 'doce']);
    expect(spokenOf('El núm. 5')).toEqual(['El', 'número', 'cinco']);
    expect(phonemizeSpanish('El 3,14').phonemes).toContain('kˌoma');
    // The degree sign is not an ordinal indicator.
    expect(spokenOf('Hace 25 °C')).toEqual(['Hace', 'veinticinco', 'C']);
    expect(spokenOf('Visita https://example.com ahora')).toEqual(['Visita', 'enlace', 'ahora']);
    expect(spokenOf('Escribe a ana@example.com')).toEqual([
      'Escribe',
      'a',
      'correo',
      'electrónico',
    ]);
  });

  it('reads Roman numerals and builds cardinals and ordinals', () => {
    expect(romanToNumber('XXI')).toBe(21);
    expect(romanToNumber('IV')).toBe(4);
    expect(romanToNumber('MADRID')).toBeNull();
    expect(spanishCardinal(1995)).toEqual(['mil', 'novecientos', 'noventa', 'y', 'cinco']);
    expect(spanishCardinal(1_250_050)).toEqual([
      'un',
      'millón',
      'doscientos',
      'cincuenta',
      'mil',
      'cincuenta',
    ]);
    expect(spanishOrdinal(21)).toEqual(['vigésimo', 'primero']);
    expect(spanishOrdinal(1, true)).toEqual(['primera']);
  });

  it('returns a consistent word map', () => {
    const text = 'El niño comió 25 manzanas.';
    const result = phonemizeSpanish(text);
    const chars = Array.from(result.phonemes);
    expect(result.charToWord).toHaveLength(chars.length);
    for (const [index, char] of chars.entries()) {
      if (/\s/.test(char)) continue;
      const word = result.charToWord[index];
      expect(word === -1 || (word !== undefined && word >= 0 && word < result.words.length)).toBe(true);
    }
    const spoken = result.words.map((word) => text.slice(word.charStart, word.charEnd));
    expect(spoken).toEqual(['El', 'niño', 'comió', '25', 'manzanas']);
    // "25" expands to veinticinco; all of its phonemes map to the same source word.
    const mapped = new Set<number>();
    result.charToWord.forEach((word, index) => {
      if (word >= 0 && !/\s/.test(chars[index] as string)) mapped.add(word);
    });
    expect(mapped.size).toBe(5);
  });
});
