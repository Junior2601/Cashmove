// wrapped/format.js — mise en forme des chiffres du récap annuel

export const MONTHS = ["janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre", "décembre"];
export const MONTH_INITIALS = ["J", "F", "M", "A", "M", "J", "J", "A", "S", "O", "N", "D"];

const intFmt = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 0 });
const moneyFmt = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const compactFmt = new Intl.NumberFormat("fr-FR", { notation: "compact", maximumFractionDigits: 1 });

export const fmtInt = (n) => intFmt.format(Math.round(Number(n) || 0));
export const fmtMoney = (n) => moneyFmt.format(Number(n) || 0);
// Grands montants lisibles d'un coup d'œil : « 1,6 Md », « 230 k »
export const fmtCompact = (n) => (Math.abs(Number(n) || 0) >= 100000 ? compactFmt.format(Number(n) || 0) : fmtInt(n));

// « 2026-12-01 » → « 1er décembre » (date de la base, sans fuseau)
export const fmtDay = (iso) => {
  if (!iso) return "";
  const [, m, d] = String(iso).slice(0, 10).split("-").map(Number);
  return `${d === 1 ? "1er" : d} ${MONTHS[m - 1]}`;
};

export const plural = (n, one, many) => (Number(n) > 1 ? many : one);
