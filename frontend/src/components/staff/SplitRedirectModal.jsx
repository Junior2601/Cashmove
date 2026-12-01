import { useEffect, useState } from "react";
import { Share2, Plus, Trash2, Loader2, AlertCircle, X } from "lucide-react";
import api from "../../api/axios";
import ModalShell from "./ModalShell";
import { fmtMoney, partStatus, round2, toNumber } from "./split";

const emptyLine = () => ({ agentId: "", amount: "" });

/**
 * Répartir le paiement d'une transaction entre plusieurs agents (multi-redirection).
 *
 *   transaction : ligne de la liste (id, tracking_code, receive_amount, to_currency_code, agent_id, agent_name)
 *   agents      : agents actifs [{ id, name, email, country_name }]
 *   onDone(data): appelé après la création (data = réponse de POST /redirections)
 *
 * Chaque ligne = une part (agent + montant). Ce qui n'est pas réparti reste à
 * payer par l'agent d'origine.
 *
 * À monter avec key={transaction.id} : chaque ouverture repart d'un formulaire vide.
 */
export default function SplitRedirectModal({ open, transaction, agents = [], onClose, onDone }) {
  const [split, setSplit] = useState(null);
  const [loadingSplit, setLoadingSplit] = useState(true);
  const [lines, setLines] = useState([emptyLine()]);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const txId = transaction?.id;

  // Répartition actuelle (parts existantes, reste exact)
  useEffect(() => {
    if (!txId) return;
    let cancelled = false;
    api
      .get(`/redirections/transaction/${txId}`)
      .then((res) => !cancelled && setSplit(res.data?.data || null))
      .catch((err) => !cancelled && setError(err.response?.data?.message || "Impossible de charger la répartition actuelle."))
      .finally(() => !cancelled && setLoadingSplit(false));
    return () => {
      cancelled = true;
    };
  }, [txId]);

  if (!open || !transaction) return null;

  const currency = split?.transaction?.currency_code || transaction.to_currency_code || "";
  const available = toNumber(split ? split.origin.due_amount : transaction.origin_due_amount ?? transaction.receive_amount);
  const originId = split?.origin?.agent_id ?? transaction.agent_id;
  const originName = split?.origin?.name || transaction.agent_name || "l'agent d'origine";
  const activeParts = (split?.parts || []).filter((p) => ["pending", "accepted", "paid"].includes(p.status));
  const busy = new Set(activeParts.map((p) => p.to_agent_id));

  const allocated = round2(lines.reduce((t, l) => t + toNumber(l.amount), 0));
  const remaining = round2(available - allocated);

  const choicesFor = (index) =>
    agents.filter(
      (a) =>
        a.id !== originId &&
        !busy.has(a.id) &&
        !lines.some((l, i) => i !== index && Number(l.agentId) === a.id)
    );
  // Encore un agent libre pour une nouvelle ligne (les lignes vides en réservent un chacune)
  const canAddLine = lines.length < 20 && choicesFor(-1).length > lines.filter((l) => !l.agentId).length;

  const setLine = (index, patch) => setLines((ls) => ls.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  const fillRest = (index) => {
    const others = lines.reduce((t, l, i) => (i === index ? t : t + toNumber(l.amount)), 0);
    const rest = round2(available - others);
    if (rest > 0) setLine(index, { amount: String(rest).replace(".", ",") });
  };

  const linesValid = lines.every((l) => l.agentId && toNumber(l.amount) > 0);
  const canSubmit = !saving && !loadingSplit && available > 0 && linesValid && remaining >= 0 && reason.trim();

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError("");
    try {
      const res = await api.post("/redirections", {
        transaction_id: transaction.id,
        reason: reason.trim(),
        parts: lines.map((l) => ({ to_agent_id: Number(l.agentId), amount: round2(toNumber(l.amount)) })),
      });
      onDone?.(res.data?.data);
    } catch (err) {
      setError(err.response?.data?.message || "Erreur lors de la redirection.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell open={open} onClose={saving ? undefined : onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full border border-gray-100 flex flex-col max-h-[90vh]">
        {/* En-tête */}
        <div className="flex items-start gap-3 px-5 pt-5 pb-3">
          <Share2 size={22} className="text-indigo-500 flex-shrink-0 mt-0.5" />
          <div className="flex-1 min-w-0">
            <h3 className="text-base font-semibold text-gray-900">Répartir le paiement</h3>
            <p className="text-sm text-gray-500 mt-0.5">
              <span className="font-mono">{transaction.tracking_code}</span> · {fmtMoney(transaction.receive_amount)} {currency} à verser
            </p>
          </div>
          <button onClick={onClose} disabled={saving} className="p-1 rounded-lg hover:bg-gray-100 text-gray-400" aria-label="Fermer">
            <X size={16} />
          </button>
        </div>

        <div className="px-5 pb-2 space-y-4 overflow-y-auto overscroll-contain">
          {/* Situation actuelle */}
          <div className="bg-indigo-50 border border-indigo-100 rounded-lg p-3 text-sm space-y-1.5">
            {loadingSplit ? (
              <p className="text-indigo-700 flex items-center gap-2">
                <Loader2 size={14} className="animate-spin" /> Chargement de la répartition…
              </p>
            ) : (
              <>
                <div className="flex justify-between gap-2">
                  <span className="text-indigo-700">Disponible à répartir</span>
                  <span className="font-semibold text-indigo-900 whitespace-nowrap">
                    {fmtMoney(available)} {currency}
                  </span>
                </div>
                {activeParts.map((p) => (
                  <div key={p.id} className="flex justify-between gap-2 text-xs text-indigo-700">
                    <span className="truncate">Déjà confié à {p.to_agent_name}</span>
                    <span className="whitespace-nowrap">
                      {fmtMoney(p.amount)} {currency} · {partStatus(p.status).label.toLowerCase()}
                    </span>
                  </div>
                ))}
              </>
            )}
          </div>

          {/* Parts */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-gray-700">
              Agents qui paient une part <span className="text-red-500">*</span>
            </p>
            {lines.map((line, index) => (
              <div key={index} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <select
                  value={line.agentId}
                  onChange={(e) => setLine(index, { agentId: e.target.value })}
                  aria-label={`Agent de la part ${index + 1}`}
                  className="w-full sm:flex-1 min-w-0 border border-gray-300 rounded-lg px-2 py-2 text-sm focus:ring-2 focus:ring-indigo-400 focus:border-transparent"
                >
                  <option value="">-- Choisir un agent --</option>
                  {choicesFor(index).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}{a.country_name ? ` – ${a.country_name}` : ""}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-1 flex-1 sm:flex-none">
                  <div className="relative flex-1 sm:w-36">
                    <input
                      type="text"
                      inputMode="decimal"
                      value={line.amount}
                      onChange={(e) => setLine(index, { amount: e.target.value })}
                      placeholder="Montant"
                      aria-label={`Montant de la part ${index + 1}`}
                      className="w-full border border-gray-300 rounded-lg pl-2 pr-12 py-2 text-sm text-right focus:ring-2 focus:ring-indigo-400 focus:border-transparent"
                    />
                    <span className="absolute right-2 top-1/2 -translate-y-1/2 text-xs text-gray-400">{currency}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => fillRest(index)}
                    title="Mettre tout le reste sur cette part"
                    className="px-2 py-2 text-xs text-indigo-600 border border-indigo-200 rounded-lg hover:bg-indigo-50"
                  >
                    Reste
                  </button>
                  {lines.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setLines((ls) => ls.filter((_, i) => i !== index))}
                      title="Supprimer cette part"
                      aria-label={`Supprimer la part ${index + 1}`}
                      className="p-2 text-gray-400 hover:text-red-500 rounded-lg hover:bg-red-50"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </div>
            ))}
            <button
              type="button"
              onClick={() => setLines((ls) => [...ls, emptyLine()])}
              disabled={!canAddLine}
              className="inline-flex items-center gap-1 text-xs font-medium text-indigo-600 hover:text-indigo-800 disabled:text-gray-300"
            >
              <Plus size={13} /> Ajouter un agent
            </button>
          </div>

          {/* Bilan */}
          <div
            className={`rounded-lg px-3 py-2 text-sm flex flex-col gap-0.5 border ${
              remaining < 0 ? "bg-red-50 border-red-200 text-red-700" : "bg-gray-50 border-gray-200 text-gray-700"
            }`}
          >
            <div className="flex justify-between gap-2">
              <span>Réparti</span>
              <span className="font-medium whitespace-nowrap">{fmtMoney(allocated)} {currency}</span>
            </div>
            <div className="flex justify-between gap-2">
              <span className="truncate">{remaining < 0 ? "Dépassement" : `Reste payé par ${originName}`}</span>
              <span className="font-semibold whitespace-nowrap">{fmtMoney(Math.abs(remaining))} {currency}</span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-gray-700 mb-1">
              Raison de la redirection <span className="text-red-500">*</span>
            </label>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex : fonds insuffisants chez l'agent, montant trop élevé pour un seul agent…"
              rows={2}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-indigo-400 resize-none"
            />
          </div>

          <p className="text-xs text-gray-500">
            Chaque agent accepte sa part, l'envoie au bénéficiaire puis confirme le paiement : son solde est débité à ce
            moment. La transaction est effectuée quand toutes les parts sont payées.
          </p>

          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 px-3 py-2 rounded-lg text-sm flex items-start gap-2">
              <AlertCircle size={14} className="mt-0.5 flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="flex justify-end gap-2 px-5 py-4 border-t border-gray-100">
          <button
            onClick={onClose}
            disabled={saving}
            className="px-4 py-2 text-sm text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50"
          >
            Annuler
          </button>
          <button
            onClick={submit}
            disabled={!canSubmit}
            className="px-4 py-2 text-sm text-white bg-indigo-600 rounded-lg flex items-center gap-2 hover:bg-indigo-700 transition-colors disabled:opacity-50"
          >
            {saving && <Loader2 size={14} className="animate-spin" />}
            Confirmer la répartition
          </button>
        </div>
      </div>
    </ModalShell>
  );
}
