/** URL and path helpers for sampler files (flat or nested under samplers/). */

/**
 * @param {string} relativePath path under samplers/ (may include subfolders)
 * @returns {string}
 */
export function samplerUrl(relativePath) {
  if (!relativePath) return '';
  return (
    'samplers/' +
    relativePath
      .split('/')
      .filter(Boolean)
      .map((part) => encodeURIComponent(part))
      .join('/')
  );
}

/** @type {WeakMap<object, Map<string, string>>} */
const redirectLowerCache = new WeakMap();

/**
 * Sigue el mapa de redirects hasta el archivo actual.
 * Exacto primero; si no hay clave exacta, busca por minúsculas (un kit
 * guardado con otra capitalización no debe perder su sonido). Acotado a
 * 5 saltos por seguridad ante ciclos.
 * @param {string} stored
 * @param {Record<string, string>} redirects
 * @returns {string}
 */
export function resolveSamplerRedirect(stored, redirects) {
  if (!stored || !redirects) return stored;
  let current = stored.replace(/\\/g, '/');
  for (let i = 0; i < 5; i++) {
    let next = null;
    if (Object.prototype.hasOwnProperty.call(redirects, current)) {
      next = redirects[current];
    } else {
      let lower = redirectLowerCache.get(redirects);
      if (!lower) {
        lower = new Map();
        for (const [key, value] of Object.entries(redirects)) {
          const lk = key.toLowerCase();
          if (!lower.has(lk)) lower.set(lk, value);
        }
        redirectLowerCache.set(redirects, lower);
      }
      next = lower.get(current.toLowerCase()) || null;
    }
    if (!next || next === current) break;
    current = next.replace(/\\/g, '/');
  }
  return current;
}

/** @param {string} path */
export function samplerBasename(path) {
  if (!path) return '';
  const parts = path.split('/');
  return parts[parts.length - 1] || path;
}

/**
 * @param {string} stored
 * @param {Map<string, string>} byFullPath lower path -> path
 * @param {Map<string, string[]>} byBasename lower basename -> paths
 */
export function resolveSamplerPath(stored, byFullPath, byBasename) {
  if (!stored) return '';
  const key = stored.replace(/\\/g, '/');
  const lower = key.toLowerCase();
  if (byFullPath.has(lower)) return byFullPath.get(lower);

  const base = samplerBasename(key).toLowerCase();
  const matches = byBasename.get(base);
  if (!matches?.length) return key;
  if (matches.length === 1) return matches[0];
  const exact = matches.find((p) => p.toLowerCase() === lower);
  return exact || matches[0];
}
