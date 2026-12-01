import { useEffect, useState } from "react";
import { Share2, Loader2, Undo2, User } from "lucide-react";
import api from "../../api/axios";
import { fmtMoney, isSplit, partStatus, payerCount, toNumber } from "./split";

const fmtDate = (d) =>
  d
    ? new Date(d).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "";

/** Badge compact pour les listes : « Répartie · 3 agents » (+ parts en attente) */
export function SplitBadge({ tx, size = "sm" }) {
  if (!isSplit(tx)) return null;
  const pending = toNumber(tx.pending_parts);
  const small = size === "sm";
  return (
    <span
      className={`inline-flex items-center gap-1 rounded bg-violet-100 text-violet-800 font-medium border border-violet-200 ${
        small ? "px-1.5 py-0.5 text-[10px]" : "px-2 py-1 text-xs"
      }`}
      title={`Paiement réparti entre plusieurs agents · versé ${fmtMoney(tx.paid_amount)} / ${fmtMoney(tx.receive_amount)} ${tx.to_currency_code || ""}`}
    >
      <Share2 size={small ? 9 : 11} />
      Répartie · {payerCount(tx)} agents
      {pending > 0 && <span className="text-amber-700">· {pending} en attente</span>}
    </span>
  );
}

/**
 * Répartition du paiement d'une transaction : agent d'origine + parts redirigées.
 *
 *   transactionId
 *   viewer       : "staff" (admin / semi-admin) ou "agent"
 *   agentId      : agent connecté (viewer = "agent")
 *   refreshKey   : à changer pour recharger
 *   onChanged()  : après une action (part retirée)
 *
 * Rien n'est affiché si aucune part n'a jamais été confiée à un autre agent.
 * Action : « Retirer » une part pas encore payée (personnel, ou agent d'origine).
 */
export default function PaymentSplitBlock({ transactionId, viewer = "staff", agentId = null, refreshKey = 0, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [reload, setReload] = useState(0);   // après une action locale

  useEffect(() => {
    if (!transactionId) return;
    let cancelled = false;
    api
      .get(`/redirections/transaction/${transactionId}`)
      .then((res) => {
        if (cancelled) return;
        setData(res.data?.data || null);
        setError("");
      })
      .catch((err) => !cancelled && setError(err.response?.data?.message || "Répartition indisponible."));
    return () => {
      cancelled = true;
    };
  }, [transactionId, refreshKey, reload]);

  if (error) return <p className="text-xs text-red-600">{error}</p>;
  if (!data) return null;
  if (!data.parts.length) return null;

  const { transaction: tx, origin, parts, summary } = data;
  const cur = tx.currency_code || "";
  const open = tx.status === "validee";
  const total = toNumber(tx.receive_amount);
  const paid = toNumber(summary.paid_amount);
  const originShare = toNumber(origin.paid_amount) + (open ? toNumber(origin.due_amount) : 0);
  const originPaid = toNumber(origin.paid_amount) > 0 && toNumber(origin.due_amount) === 0;
  const canWithdraw = open && (viewer === "staff" || (viewer === "agent" && agentId === origin.agent_id));

  const withdraw = async (part) => {
    if (!window.confirm(`Retirer la part de ${fmtMoney(part.amount)} ${cur} confiée à ${part.to_agent_name} ? Elle reviendra à ${origin.name}.`)) return;
    setBusyId(part.id);
    try {
      await api.put(`/redirections/${part.id}/cancel`);
      setReload((k) => k + 1);
      onChanged?.();
    } catch (err) {
      setError(err.response?.data?.message || "Impossible de retirer cette part.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="bg-violet-50 border border-violet-200 rounded-lg p-3 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold flex items-center gap-1 text-violet-800">
          <Share2 size={12} />
          Répartition du paiement
        </p>
        <span className="text-[11px] text-violet-700 whitespace-nowrap">
          Versé {fmtMoney(paid)} / {fmtMoney(total)} {cur}
        </span>
      </div>

      <div className="h-1.5 rounded-full bg-violet-100 overflow-hidden" aria-hidden="true">
        <div className="h-full bg-violet-500" style={{ width: `${total ? Math.min(100, (paid / total) * 100) : 0}%` }} />
      </div>

      <ul className="divide-y divide-violet-100">
        {originShare > 0 && (
          <li className="flex items-center justify-between gap-2 py-1.5 text-xs">
            <div className="min-w-0">
              <p className="font-semibold text-violet-900 truncate flex items-center gap-1">
                <User size={11} className="flex-shrink-0" />
                {origin.name} <span className="font-normal text-violet-600">(agent d'origine)</span>
              </p>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <span className="font-medium text-violet-900">{fmtMoney(originShare)} {cur}</span>
              <span className={`px-1.5 py-0.5 rounded-full border text-[10px] font-medium ${partStatus(originPaid ? "paid" : "accepted").className}`}>
                {originPaid ? "Payée" : "À payer"}
              </span>
            </div>
          </li>
        )}

        {parts.map((p) => {
          const st = partStatus(p.status);
          const inactive = p.status === "rejected" || p.status === "cancelled";
          const mine = viewer === "agent" && p.to_agent_id === agentId;
          return (
            <li key={p.id} className={`flex items-center justify-between gap-2 py-1.5 text-xs ${inactive ? "opacity-60" : ""}`}>
              <div className="min-w-0">
                <p className="font-semibold text-violet-900 truncate">
                  {p.to_agent_name}
                  {mine && <span className="ml-1 font-normal text-violet-600">(vous)</span>}
                </p>
                {p.status === "paid" && p.paid_at && (
                  <p className="text-[10px] text-violet-600">
                    Payée le {fmtDate(p.paid_at)}
                    {toNumber(p.sending_fee_amount) > 0 && ` · frais ${fmtMoney(p.sending_fee_amount)} ${cur}`}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-2 flex-shrink-0">
                <span className={`font-medium text-violet-900 ${inactive ? "line-through" : ""}`}>
                  {fmtMoney(p.amount)} {cur}
                </span>
                <span className={`px-1.5 py-0.5 rounded-full border text-[10px] font-medium ${st.className}`}>{st.label}</span>
                {canWithdraw && (p.status === "pending" || p.status === "accepted") && (
                  <button
                    onClick={() => withdraw(p)}
                    disabled={busyId !== null}
                    title="Retirer cette part : elle revient à l'agent d'origine"
                    aria-label={`Retirer la part de ${p.to_agent_name}`}
                    className="p-1 rounded text-gray-500 hover:text-red-600 hover:bg-red-50 disabled:opacity-40"
                  >
                    {busyId === p.id ? <Loader2 size={12} className="animate-spin" /> : <Undo2 size={12} />}
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      {open && toNumber(summary.pending_parts) > 0 && (
        <p className="text-[11px] text-amber-700">
          {summary.pending_parts} part(s) en attente de réponse de l'agent.
        </p>
      )}
    </div>
  );
}
