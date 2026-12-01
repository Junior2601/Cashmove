// utils/dbError.js — erreurs métier levées par les fonctions SQL
//
// Les fonctions PL/pgSQL lèvent « CODE: message lisible ». On renvoie une
// Error portant le message lisible (et err.code), ou null si l'erreur n'est
// pas une des erreurs métier attendues.
const PREFIXES = {
  INSUFFICIENT_FUNDS: "Fonds insuffisants : ",
};

const businessError = (err, codes) => {
  const raw = err?.message || "";
  for (const code of codes) {
    const marker = `${code}:`;
    const at = raw.indexOf(marker);
    if (at === -1) continue;
    const text = raw.slice(at + marker.length).trim() || raw;
    const error = new Error((PREFIXES[code] || "") + text);
    error.code = code;
    return error;
  }
  return null;
};

module.exports = { businessError };
