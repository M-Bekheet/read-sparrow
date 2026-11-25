#!/usr/bin/env node
/**
 * Dev-only fixture generator for the Spanish G2P (`src/engine/g2p-es.ts`).
 *
 * Runs the real eSpeak-NG binary over a fixed list of Spanish words and sentences and writes
 * `src/engine/__fixtures__/es-espeak.json`. eSpeak is NOT shipped with the extension; this script
 * only documents/refreshes the reference output the unit test compares against.
 *
 *   brew install espeak-ng
 *   node scripts/gen-es-fixture.mjs
 *
 * Flags: `espeak-ng -q -v es --ipa` (quiet, Spanish voice, IPA output). That is the same
 * conversion the Python `phonemizer` package uses (with_stress=True) and therefore the same IPA
 * the Spanish voices were trained on (eSpeak NG style); `--ipa` writes stress marks and no tie bars.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'src', 'engine', '__fixtures__', 'es-espeak.json');
const ESPEAK = process.env.ESPEAK_NG ?? 'espeak-ng';

/** Words chosen to exercise every rule the G2P implements. */
const WORDS = [
  // Articles, prepositions, conjunctions, pronouns (stress in isolation and in context).
  'el', 'la', 'los', 'las', 'lo', 'un', 'una', 'unos', 'unas',
  'de', 'del', 'al', 'a', 'en', 'con', 'por', 'para', 'sin', 'sobre', 'entre', 'desde', 'hasta',
  'hacia', 'tras', 'ante', 'bajo',
  'y', 'e', 'o', 'u', 'que', 'se', 'me', 'te', 'le', 'les', 'nos', 'os',
  'mi', 'mis', 'tu', 'tus', 'su', 'sus', 'nuestro', 'nuestra', 'vuestro',
  'si', 'cuando', 'donde', 'adonde', 'como', 'porque', 'pero', 'aunque', 'mientras', 'cuanto',
  'quien', 'quienes', 'no', 'ya', 'muy', 'mas', 'pero',
  // Everyday nouns and adjectives.
  'casa', 'perro', 'pera', 'gato', 'libro', 'mesa', 'silla', 'puerta', 'ventana', 'ciudad',
  'país', 'calle', 'plaza', 'coche', 'niño', 'niña', 'señor', 'señora', 'madre', 'padre',
  'hermano', 'hermana', 'amigo', 'amiga', 'agua', 'fuego', 'tierra', 'aire', 'tiempo', 'día',
  'noche', 'mañana', 'tarde', 'año', 'mes', 'semana', 'hora', 'minuto', 'grande', 'pequeño',
  'bueno', 'malo', 'nuevo', 'viejo', 'blanco', 'negro', 'rojo', 'verde', 'frío', 'caliente',
  'fácil', 'difícil', 'rápido', 'lento', 'feliz', 'triste',
  // Verbs, conjugated forms and gerunds.
  'hablar', 'hablo', 'hablas', 'habla', 'hablamos', 'hablan', 'comer', 'comí', 'comió',
  'vivir', 'vivo', 'vive', 'vivimos', 'correr', 'corre', 'caminar', 'camina', 'escribir',
  'escribe', 'leer', 'leo', 'cantar', 'canta', 'bailar', 'baila', 'jugar', 'juega', 'trabajar',
  'trabaja', 'estudiar', 'estudia', 'pensar', 'piensa', 'querer', 'quiere', 'poder', 'puede',
  'tener', 'tiene', 'tengo', 'hacer', 'hace', 'hago', 'decir', 'dice', 'digo', 'venir', 'viene',
  'ir', 'va', 'ser', 'es', 'estar', 'está', 'haber', 'hay', 'saber', 'sabe', 'ver', 've',
  'dar', 'da', 'poner', 'pone', 'salir', 'sale', 'llegar', 'llega', 'pasar', 'pasa', 'dejar',
  'deja', 'seguir', 'sigue', 'encontrar', 'encuentra', 'llamar', 'llama', 'llevar', 'lleva',
  'volver', 'vuelve', 'tomar', 'toma', 'conocer', 'conoce', 'sentir', 'siente',
  'cantando', 'comiendo', 'vivido', 'hablaré', 'hablaría', 'hable', 'hablara',
  // ll / ñ / rr / ch / qu / gu / gü.
  'llave', 'calle', 'lluvia', 'caballo', 'botella', 'millón', 'amarillo', 'llevar', 'llegar',
  'lleno', 'ella', 'ellos', 'allí', 'allá', 'niño', 'año', 'mañana', 'señor', 'España',
  'español', 'montaña', 'sueño', 'pequeño', 'cariño', 'baño', 'piña',
  'perro', 'carro', 'tierra', 'guerra', 'correo', 'carrera', 'río', 'rata', 'radio', 'pero',
  'ahora', 'alrededor', 'Israel',
  'chico', 'coche', 'leche', 'noche', 'ocho', 'hecho', 'mucho', 'escuchar', 'ancho', 'chiste',
  'queso', 'quiero', 'aquí', 'aquel', 'máquina', 'quince', 'guitarra', 'guapo', 'conseguir',
  'águila', 'vergüenza', 'pingüino', 'cigüeña', 'antigüedad',
  // c / z / g(e,i) / j / h / x.
  'cero', 'cinco', 'cocina', 'cena', 'cine', 'zapato', 'azul', 'paz', 'luz', 'voz', 'feliz',
  'corazón', 'cerveza', 'caza', 'pozo', 'gente', 'general', 'gigante', 'girasol', 'energía',
  'página', 'mágico', 'colegio', 'elegir', 'dirigir', 'región',
  'joven', 'jardín', 'trabajo', 'viaje', 'mejor', 'mujer', 'hijo', 'ojo', 'ajo', 'jamón',
  'jefe', 'ejemplo', 'ejercicio', 'hola', 'hombre', 'hambre', 'hielo', 'huevo', 'huerto',
  'ahí', 'hermano', 'hasta', 'examen', 'exacto', 'éxito', 'México', 'taxi', 'texto', 'próximo',
  'saxofón', 'web', 'wifi',
  // b / v / d / g contexts.
  'bebé', 'beber', 'cabeza', 'abajo', 'arriba', 'nueve', 'nieve', 'invierno', 'enviar', 'obvio',
  'absoluto', 'submarino', 'caldo', 'saldo', 'falda', 'sueldo', 'sordo', 'gordo', 'algo', 'alga',
  'tengo', 'vengo', 'luego', 'hongo', 'manga', 'dogma', 'acto', 'apto', 'ritmo', 'étnico',
  'tecnología', 'admirar', 'adjetivo', 'adquiere', 'confuso', 'ánfora', 'enfermo', 'banco',
  'manco', 'dedo', 'dado', 'nada', 'todo', 'verdad', 'usted', 'ustedes', 'desde', 'adonde',
  // y.
  'yo', 'ya', 'muy', 'hay', 'soy', 'estoy', 'voy', 'doy', 'rey', 'ley', 'hoy', 'ayer', 'ayuda',
  'mayor', 'playa', 'yate', 'yema', 'reyes', 'leyes', 'bueyes', 'proyecto', 'ayuno', 'yogur',
  'yunta', 'yacimiento', 'Uruguay', 'Paraguay', 'guay', 'buey',
  // Diphthongs.
  'tiene', 'cielo', 'bueno', 'cuatro', 'puerta', 'muerte', 'ruido', 'cuidado', 'aire', 'causa',
  'peine', 'reina', 'oigo', 'Europa', 'deuda', 'fuente', 'cuenta', 'hierro', 'hueso', 'siete',
  'diente', 'siempre', 'mientras', 'pienso', 'quiero', 'puedo', 'juego', 'duele', 'sueño',
  'ruina', 'ruiseñor', 'viuda', 'viudo', 'continuo', 'continuó', 'arduo', 'tenue', 'fluido',
  'juicio', 'ciudad', 'diurno', 'triunfo', 'construir', 'incluir', 'Luisa', 'huida', 'jesuita',
  // Hiatus.
  'río', 'ríe', 'veía', 'leía', 'caía', 'país', 'maíz', 'baúl', 'Raúl', 'aula', 'ahora',
  'alcohol', 'cooperar', 'creer', 'leer', 'poseer', 'héroe', 'océano', 'poeta', 'toalla',
  'teatro', 'realidad', 'poesía', 'alegría', 'María', 'Lucía', 'todavía', 'tío', 'mío', 'frío',
  'había', 'tenía', 'quería', 'sabía', 'oído', 'oír', 'reír', 'prohibir', 'búho', 'cacahuete',
  'ahínco', 'ahí',
  // Stress: aguda, llana, esdrujula, sobresdrujula, -mente, long words.
  'médico', 'teléfono', 'música', 'público', 'rápido', 'lápiz', 'árbol', 'azúcar', 'fútbol',
  'difícil', 'fácil', 'útil', 'débil', 'hábil', 'cuadro', 'calendario', 'importante',
  'universidad', 'oportunidad', 'libertad', 'corazón', 'jamón', 'canción', 'español', 'papel',
  'hotel', 'animal', 'doctor', 'pared', 'reloj', 'revolución', 'comunista', 'socialista',
  'literatura', 'matemáticas', 'economía', 'dificilísimo', 'importantísimo', 'trabajador',
  'rápidamente', 'claramente', 'lentamente', 'llamativamente', 'fácilmente', 'fuertemente',
  // Numbers, ordinals and abbreviations are exercised by the sentences.
];

/** Sentences: function words in context, punctuation, numbers, abbreviations, spirantization. */
const SENTENCES = [
  'Hola, ¿cómo estás?',
  'El perro corre por la calle.',
  'La casa de mi abuela es grande.',
  'El niño juega con el perro en el parque.',
  'Yo tengo veintiún años.',
  'El agua está fría.',
  'Mi amigo vive en Madrid.',
  'La verdad es que no lo sé.',
  'Ella dijo que llegaría tarde.',
  'Los niños juegan mientras su madre cocina.',
  'Ayer llovió mucho en la ciudad.',
  'El pequeño pingüino nada en el agua.',
  'La vergüenza no me deja hablar.',
  'El juez escuchó al testigo.',
  'El ejercicio físico es muy útil.',
  'La gente del pueblo es muy amable.',
  'Mi hermano mayor vive en el extranjero.',
  'El bebé duerme en la cuna.',
  'Ustedes pueden venir cuando quieran.',
  'El reloj de la torre marca las doce.',
  'La playa de arena blanca era preciosa.',
  'Había una vez un rey muy sabio.',
  'El oído humano es muy sensible.',
  'La poesía de García Lorca es famosa.',
  'María y Lucía estudian música.',
  'El médico llegó rápido al hospital.',
  'Es difícil aprender otro idioma.',
  'La universidad está en el centro.',
  'Los trabajadores pidieron un aumento.',
  'La revolución cambió el país.',
  'El examen de matemáticas fue fácil.',
  'México es un país muy grande.',
  'El taxi llegó en cinco minutos.',
  'El éxito depende del trabajo.',
  'Cien mil personas asistieron.',
  'Dos millones de euros fueron invertidos.',
  'El primer premio fue para ella.',
  'Vivimos en el siglo veintiuno.',
  'La zapatería está cerrada los domingos.',
  'El corazón late sin parar.',
  'El árbol del jardín creció mucho.',
  'Este es el lápiz que perdí.',
  'Aquella montaña es la más alta.',
  'Se lo dije ayer por teléfono.',
  '¿Cuánto cuesta? Cuesta diez euros.',
  'El fútbol es el deporte más popular.',
  'La caza del zorro está prohibida.',
  'La cerveza está fría.',
  'Aquel muchacho tiene veinte años.',
  'Añadió que no vendría.',
  'La niña pequeña come piña.',
  'El hombre honrado devolvió el dinero.',
  'Los huevos están en la nevera.',
  'El hielo cubrió el lago.',
  'Mi hijo trabaja en el jardín.',
  'El viaje fue maravilloso.',
  'La mujer joven cantaba una canción.',
  'El gigante comía girasoles.',
  'La página siguiente es la mejor.',
  'Tengo 25 años.',
  'Cuesta 15 euros.',
  'El año 1995 fue importante.',
  'Han pasado 1.000 días.',
  'El 3,14 es un número famoso.',
  'La reunión es a las 9:30.',
  'El 50 % de la gente vino.',
  'Compré un libro por 20 €.',
  'Pagué 5 $ por el café.',
  'El Dr. García y la Sra. López llegaron.',
  'El Sr. Ruiz vive en la pág. 12.',
  'Me gustan las manzanas, las peras y las naranjas.',
  '¿Quieres venir conmigo o prefieres quedarte?',
  'No sé si él vendrá mañana.',
  'Dos más dos son cuatro.',
  'El libro tiene 300 páginas.',
  'En 2024 hubo elecciones.',
  'El 1º de mayo es fiesta.',
  'La temperatura es de 21,5 grados.',
  'El siglo XXI empezó en 2001.',
  'Cuesta 1.250,50 euros.',
];

function ipa(text) {
  const output = execFileSync(ESPEAK, ['-q', '-v', 'es', '--ipa', text], {
    encoding: 'utf8',
  });
  return output
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join(' ');
}

let version = 'unknown';
try {
  version = execFileSync(ESPEAK, ['--version'], { encoding: 'utf8' }).trim().split('\n')[0];
} catch {
  console.error(`Cannot run ${ESPEAK}. Install it with: brew install espeak-ng`);
  process.exit(1);
}

const fixture = {
  generatedBy: `${version} (-q -v es --ipa)`,
  note: 'Reference IPA for the rule-based Spanish G2P. eSpeak-NG is a development dependency only.',
  words: WORDS.filter((word, index, all) => all.indexOf(word) === index).map((text) => ({
    text,
    ipa: ipa(text),
  })),
  sentences: SENTENCES.map((text) => ({ text, ipa: ipa(text) })),
};

mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(fixture, null, 2)}\n`);
console.log(`Wrote ${OUT}: ${fixture.words.length} words, ${fixture.sentences.length} sentences`);
