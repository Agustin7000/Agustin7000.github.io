const clock = String.raw`(?:\d{1,3}:)?\d{1,3}:[0-5]\d(?:[.,]\d{1,3})?`;
const row = new RegExp(String.raw`^(?:(?:[-*+]|\d+[.)])\s+)?(${clock})\s*\|\s*(${clock})\s*\|\s*([^|]+)$`, "u");

function seconds(time) {
  const parts = time.replace(",", ".").split(":").map(Number);
  if (parts.length === 3 && parts[1] >= 60) return NaN;
  return Math.round(parts.reduce((total, part) => total * 60 + part, 0) * 1000) / 1000;
}

export function parseCutList(text, duration, minCut = 0.1) {
  const cuts = [], errors = [];
  let count = 0;
  for (const [index, raw] of text.split(/\r\n?|\n/u).entries()) {
    const line = raw.trim();
    if (!line || /^#{1,6}\s/u.test(line) || /^\x60{3}(?:[\w-]+)?$/u.test(line)) continue;
    if (++count > 100) return { cuts: [], errors: ["Importá hasta 100 cortes por archivo."] };
    const match = line.match(row);
    const error = message => errors.push("Línea " + (index + 1) + ": " + message);
    if (!match) {
      error("usá inicio | fin | nombre.");
      continue;
    }
    const [, start, end, label] = match;
    const a = seconds(start), b = seconds(end), name = label.trim();
    const clampedEnd = Math.min(b, duration);
    if (!Number.isFinite(a) || !Number.isFinite(b)) {
      error("revisá el formato de los tiempos.");
    } else if (a >= duration || b > duration + 0.00051) {
      error("el inicio o el fin está fuera del video.");
    } else if (clampedEnd - a < minCut - 1e-8) {
      error("el fin debe quedar al menos 0,1 s después del inicio.");
    } else if (!name || name.length > 72 || /[\u0000-\u001f\u007f]/u.test(name)) {
      error("el nombre debe tener entre 1 y 72 caracteres de texto.");
    } else {
      cuts.push({ a, b: clampedEnd, name });
    }
  }
  if (!count) errors.push("El archivo no tiene cortes. Mirá «Mostrar instrucciones» para ver un ejemplo.");
  return { cuts: errors.length ? [] : cuts, errors };
}
