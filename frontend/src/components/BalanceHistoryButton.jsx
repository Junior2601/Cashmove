// src/components/BalanceHistoryButton.jsx
// Ouvre l'historique des mouvements de ce solde (page « Mouvements de soldes »,
// filtrée sur l'agent et la devise) : transactions et opérations de l'admin.
import { Link } from "react-router-dom";
import { ReceiptText } from "lucide-react";

export default function BalanceHistoryButton({ balance, className = "" }) {
  const params = new URLSearchParams({
    agent_id: String(balance.agent_id),
    currency_id: String(balance.currency_id),
  });
  return (
    <Link
      to={`/admin/soldes?${params}`}
      onClick={(e) => e.stopPropagation()}
      title="Voir les mouvements de ce solde"
      aria-label={`Mouvements du solde ${balance.currency_code || ""} de ${balance.agent_name || "l'agent"}`}
      className={`text-gray-500 hover:text-gray-900 transition-colors flex items-center gap-1 ${className}`}
    >
      <ReceiptText size={16} />
    </Link>
  );
}
