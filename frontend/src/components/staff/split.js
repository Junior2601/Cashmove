// components/staff/split.js — multi-redirection : montants et libellés communs
//
// Une transaction peut être payée au bénéficiaire par plusieurs agents :
// l'agent d'origine paie le reste, chaque part redirigée est payée par son agent.
// Les lignes de transaction renvoyées par l'API portent la répartition
// (v_transaction_split) : parts_count, pending_parts, paid_amount, origin_due_amount…

// Accepte "1 234,5", "1234.5", 1234.5 (espaces fines et insécables comprises)
export const toNumber = (value) => {
  if (value === null || value === undefined || value === "") return 0;
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  // \s couvre aussi les espaces insécables et fines (U+00A0, U+202F)
  const n = Number(String(value).replace(/\s/g, "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};

export const round2 = (n) => Math.round(n * 100) / 100;

export const fmtMoney = (value) =>
  new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(toNumber(value));

// Au moins une part confiée à un autre agent (en attente, acceptée ou payée)
export const isSplit = (tx) => toNumber(tx?.parts_count) > 0;

// Il reste un montant que l'agent d'origine pourrait confier à d'autres agents
export const canRedirect = (tx) =>
  tx?.status === "validee" && (tx.origin_due_amount === undefined || toNumber(tx.origin_due_amount) > 0);

// Nombre d'agents qui paient (parts + agent d'origine s'il a une part)
export const payerCount = (tx) =>
  toNumber(tx?.parts_count) + (toNumber(tx?.origin_due_amount) + toNumber(tx?.origin_paid_amount) > 0 ? 1 : 0);

export const PART_STATUS = {
  pending:   { label: "En attente",   className: "bg-yellow-100 text-yellow-800 border-yellow-200" },
  accepted:  { label: "À payer",      className: "bg-blue-100 text-blue-800 border-blue-200" },
  paid:      { label: "Payée",        className: "bg-green-100 text-green-800 border-green-200" },
  rejected:  { label: "Refusée",      className: "bg-red-100 text-red-700 border-red-200" },
  cancelled: { label: "Retirée",      className: "bg-gray-100 text-gray-600 border-gray-200" },
};

export const partStatus = (status) =>
  PART_STATUS[status] || { label: status || "—", className: "bg-gray-100 text-gray-600 border-gray-200" };
