/**
 * Prueba del ZIP de la Biblioteca y de las etiquetas de pack.
 * Uso: node scripts/check-biblioteca-zip.mjs  (exit 1 si algo falla)
 */
import { buildStoredZip, crc32, packLabelFromOldPath, zipEntryName, foldText } from '../js/biblioteca.js';

let failures = 0;
function check(cond, label) {
  if (!cond) {
    failures++;
    console.error('FALLA:', label);
  }
}

// CRC-32 estándar: "123456789" -> 0xCBF43926
check(crc32(new TextEncoder().encode('123456789')) === 0xcbf43926, 'crc32 vector conocido');

check(packLabelFromOldPath('GALERIA CHAMPETA/BATERIA DD14/44 bueno.wav') === 'BATERIA DD14', 'pack DD14');
check(packLabelFromOldPath('GALERIA CHAMPETA/SK5/VOCES SK5/x.mp3') === 'SK5', 'pack SK5');
check(packLabelFromOldPath('FDY/KING FREDDY Samples/x.wav') === 'KING FREDDY Samples', 'pack sin envoltura FDY');
check(packLabelFromOldPath('Timbales /0 FOO.wav') === 'Timbales', 'pack con espacio final');
check(packLabelFromOldPath('solo.wav') === 'Sin pack clasificado', 'sin pack');

check(foldText('CANARIO Ñandú') === 'canario nandu', 'foldText quita acentos');

{
  const used = new Set();
  check(zipEntryName('BATERIA DD14', '44 bueno.wav', used) === 'BATERIA DD14/44 bueno.wav', 'entry normal');
  check(zipEntryName('BATERIA DD14', '44 bueno.wav', used) === 'BATERIA DD14/44 bueno (2).wav', 'entry duplicado (2)');
  check(zipEntryName('BATERIA DD14', '44 bueno.wav', used) === 'BATERIA DD14/44 bueno (3).wav', 'entry duplicado (3)');
}

const binData = Uint8Array.from({ length: 256 }, (_, i) => i);
const textData = new TextEncoder().encode('¡Sonido champetero!');
const blob = buildStoredZip([
  { name: 'BATERIA DD14/44 bueno.wav', data: binData },
  { name: 'Sin pack clasificado/ÑOT (2).wav', data: textData },
]);
check(blob.type === 'application/zip', 'tipo zip');
const bytes = new Uint8Array(await blob.arrayBuffer());
const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

// EOCD al final (22 bytes, sin comentario).
const eocd = bytes.length - 22;
check(view.getUint32(eocd, true) === 0x06054b50, 'firma EOCD');
check(view.getUint16(eocd + 10, true) === 2, 'conteo central = 2');
const centralStart = view.getUint32(eocd + 16, true);
const centralSize = view.getUint32(eocd + 12, true);
check(centralStart + centralSize === eocd, 'directorio central cierra con EOCD');

// Recorrer entradas locales y comparar datos + CRC.
let offset = 0;
const seen = [];
while (offset < centralStart) {
  check(view.getUint32(offset, true) === 0x04034b50, `firma local en ${offset}`);
  const crc = view.getUint32(offset + 14, true);
  const size = view.getUint32(offset + 22, true);
  const nameLen = view.getUint16(offset + 26, true);
  const name = new TextDecoder().decode(bytes.subarray(offset + 30, offset + 30 + nameLen));
  const data = bytes.subarray(offset + 30 + nameLen, offset + 30 + nameLen + size);
  check(crc === crc32(data), `crc de ${name}`);
  seen.push({ name, data: Uint8Array.from(data) });
  offset += 30 + nameLen + size;
}
check(offset === centralStart, 'locales terminan donde empieza el directorio');
check(seen.length === 2, 'dos entradas');
check(seen[0].name === 'BATERIA DD14/44 bueno.wav' && seen[0].data.every((b, i) => b === i), 'entrada 1 íntegra');
check(new TextDecoder().decode(seen[1].data) === '¡Sonido champetero!', 'entrada 2 íntegra');

if (failures) {
  console.error(`FALLARON ${failures} comprobaciones.`);
  process.exit(1);
}
console.log('OK: ZIP válido (estructura, CRC y datos) y etiquetas de pack correctas.');
