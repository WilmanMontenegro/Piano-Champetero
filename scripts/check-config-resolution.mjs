/**
 * Prueba anti-pérdida: TODA configuración guardada debe seguir resolviendo.
 *
 * Recorre el universo completo de valores que un navegador pudo guardar:
 * - claves y valores del mapa de redirects publicado
 * - rutas de la galería remota y nombres del plano (reporte de auditoría)
 * - nombres eliminados por la limpieza y variantes de mayúsculas
 * - las tres formas reales: mapa de samplers de batería, arreglos de pads
 *   y kit importado compartido
 *
 * Usa el resolver REAL (resolveSamplerRedirect + resolveSamplerPath de
 * js/sampler-path.js); el espejo de normalizeStoredSamplerPath se verifica
 * contra el texto de virtual.js para que no se desincronice.
 *
 * Uso: node scripts/check-config-resolution.mjs   (exit 1 si algo se pierde)
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { SAMPLER_REDIRECTS } from '../js/sampler-redirects.js';
import { resolveSamplerPath, resolveSamplerRedirect, samplerBasename } from '../js/sampler-path.js';

const report = JSON.parse(readFileSync(new URL('./audit-duplicates-report.json', import.meta.url), 'utf8'));
const catalog = JSON.parse(readFileSync(new URL('../samplers-catalog.json', import.meta.url), 'utf8'));
const virtualJs = readFileSync(new URL('../js/virtual.js', import.meta.url), 'utf8');

let failures = 0;
function check(cond, label) {
  if (!cond) {
    failures++;
    if (failures <= 20) console.error('FALLA:', label);
  }
}

// Guarda anti-desincronización: virtual.js debe usar el resolver real.
check(virtualJs.includes('resolveSamplerRedirect(s, SAMPLER_REDIRECTS)'),
  'virtual.js no usa resolveSamplerRedirect en normalizeStoredSamplerPath');
check(virtualJs.includes('normalizeStoredSamplerPath(String(s))'),
  'virtual.js no normaliza los pads guardados al cargar');

// Índices igual que rebuildSamplerIndexes (catálogo + plano).
const byFullPath = new Map();
const byBasename = new Map();
function addPath(p) {
  if (!p) return;
  const norm = p.replace(/\\/g, '/');
  byFullPath.set(norm.toLowerCase(), norm);
  const base = samplerBasename(norm).toLowerCase();
  const list = byBasename.get(base) || [];
  if (!list.some((x) => x.toLowerCase() === norm.toLowerCase())) list.push(norm);
  byBasename.set(base, list);
}
for (const f of catalog.files || []) addPath(f.path);
for (const name of report.flatNames) addPath(name);

// Existencia real en disco (plano) + rutas del catálogo.
const flatDir = new URL('../samplers/', import.meta.url);
const flatFiles = new Set(readdirSync(flatDir).filter((n) => /\.(wav|mp3)$/i.test(n)));
const catalogPaths = new Set((catalog.files || []).map((f) => f.path.toLowerCase()));

// Espejo de normalizeStoredSamplerPath (virtual.js): prefijos + redirects reales.
function normalizeStored(stored) {
  let s = stored.replace(/^Legado sitio\//, 'Originales web/').replace(/\\/g, '/');
  s = s.replace(/^(Originales web\/)00/, '$1');
  if (/^00/.test(s) && !s.includes('/')) s = s.slice(2);
  return resolveSamplerRedirect(s, SAMPLER_REDIRECTS);
}

function resolveChain(stored) {
  if (!stored) return stored;
  const normalized = normalizeStored(stored);
  const resolved = resolveSamplerPath(normalized, byFullPath, byBasename) || normalized;
  const flat = samplerBasename(resolved);
  if (flatFiles.has(flat) || catalogPaths.has(resolved.toLowerCase())) return resolved;
  // Último recurso de la app: buscar el basename en el plano sin importar caso.
  const lowerFlat = [...flatFiles].find((n) => n.toLowerCase() === flat.toLowerCase());
  return lowerFlat || null;
}

// Universo completo. Las rutas del reporte traen el prefijo de escaneo
// "samplers/" que ningún navegador guarda jamás: se retira.
const stripPrefix = (p) => p.replace(/^samplers\//, '');
const removedNames = report.flatDuplicateGroups.flatMap((g) => g.removed);
const universe = new Set([
  ...Object.keys(SAMPLER_REDIRECTS),
  ...Object.values(SAMPLER_REDIRECTS),
  ...report.sourcePaths.map(stripPrefix),
  ...report.flatNames,
  ...(catalog.files || []).map((f) => f.path),
  ...removedNames,
  ...report.gaps.flatMap((g) => g.galleryPaths.map(stripPrefix)),
]);
// Variantes de capitalización de los eliminados y de todas las claves.
for (const name of [...removedNames, ...Object.keys(SAMPLER_REDIRECTS)]) {
  universe.add(name.toLowerCase());
  universe.add(name.toUpperCase());
}

let checked = 0;
for (const stored of universe) {
  if (!stored) continue;
  checked++;
  const resolved = resolveChain(stored);
  check(resolved !== null, `sin resolución: ${JSON.stringify(stored)}`);
}

// Sonido contra sonido: cada ruta de la galería debe resolver a un archivo
// plano con el MISMO audio (bytes, PCM o decodificado), no a cualquier otro.
const srcPrints = report.sourcePrints || {};
const flatPrints = report.flatPrints || {};
for (const [rawRel, print] of Object.entries(srcPrints)) {
  const rel = stripPrefix(rawRel);
  const resolved = resolveChain(rel);
  if (!resolved) continue; // ya contado como falla arriba
  let fp = flatPrints[samplerBasename(resolved)];
  if (!fp) {
    // Archivo rescatado tras la auditoría: su huella es la del disco actual.
    try {
      const buf = readFileSync(new URL(`../samplers/${encodeURIComponent(samplerBasename(resolved))}`, import.meta.url));
      fp = { shaBytes: createHash('sha256').update(buf).digest('hex'), decode: null, pcm: null };
    } catch { fp = null; }
  }
  const same = fp && (fp.shaBytes === print.shaBytes
    || (print.decode && fp.decode === print.decode)
    || (print.pcm && fp.pcm === print.pcm));
  check(same, `audio distinto al resolver ${rel} -> ${samplerBasename(resolved)}`);
}

// Las tres formas reales de configuración, con eliminados y rutas viejas.
const sampleRemoved = removedNames.slice(0, 9);
const batterySamplers = Object.fromEntries(sampleRemoved.map((n, i) => [`tom-${i + 1}`, n]));
const padsByGrid = {
  '3x3': sampleRemoved,
  '3x4': [...sampleRemoved].reverse(),
  '4x4': Object.keys(SAMPLER_REDIRECTS).slice(0, 9),
  '4x6': report.sourcePaths.slice(0, 9).map(stripPrefix),
};
const importedKit = {
  samplers: batterySamplers,
  pads: padsByGrid,
  keyMap: {},
  gridType: '3x4',
};
const configValues = [
  ...Object.values(batterySamplers),
  ...Object.values(padsByGrid).flat(),
  ...Object.values(importedKit.samplers),
  ...Object.values(importedKit.pads).flat(),
];
for (const value of configValues) {
  const resolved = resolveChain(value);
  check(resolved !== null, `configuración sin resolución: ${JSON.stringify(value)}`);
}

// Todo valor del mapa debe existir hoy en el plano.
for (const [from, to] of Object.entries(SAMPLER_REDIRECTS)) {
  check(flatFiles.has(samplerBasename(to)) || catalogPaths.has(to.toLowerCase()),
    `redirect muerto: ${from} -> ${to}`);
}

console.log(`universo: ${checked} valores · redirects: ${Object.keys(SAMPLER_REDIRECTS).length} claves`);
if (failures) {
  console.error(`FALLARON ${failures} resoluciones — NO publicar así.`);
  process.exit(1);
}
console.log('OK: toda configuración guardada resuelve a un archivo existente.');
