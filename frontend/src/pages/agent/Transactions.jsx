import React, { useEffect, useState, useCallback } from "react";
import { createPortal } from "react-dom";
import api from "../../api/axios";
import useStaffLive from "../../realtime/useStaffLive";
import LiveNotice from "../../realtime/LiveNotice";
import PaymentSplitBlock, { SplitBadge } from "../../components/staff/PaymentSplitBlock";
import { fmtMoney, isSplit, partStatus, toNumber } from "../../components/staff/split";

// ─── Ce que l'agent connecté peut faire sur une ligne (multi-redirection) ────
//   agent d'origine : paie le reste qui lui revient (« Effectuer » / « Payer ma part »)
//   agent payeur    : accepte ou refuse sa part, puis confirme l'avoir payée
function rowState(t) {
  const open      = t.status === "validee";
  const isOrigin  = t.is_origin === true;
  const split     = isSplit(t);
  const originDue = toNumber(t.origin_due_amount);
  const part      = t.my_part_id
    ? { id: t.my_part_id, status: t.my_part_status, amount: t.my_part_amount, reason: t.my_part_reason }
    : null;
  return {
    isOrigin,
    isAway: t.is_redirected_away === true,   // ancien modèle : redirigée entièrement
    split,
    originDue,
    part,
    canFinalize:   isOrigin && open && originDue > 0,
    waitingOthers: isOrigin && open && originDue === 0 && split,
    canCancel:     isOrigin && (t.status === "en_attente" || (open && toNumber(t.paid_amount) === 0)),
    canAnswer:     !!part && part.status === "pending" && open,
    canPayPart:    !!part && part.status === "accepted" && open,
  };
}
import {
  Search,
  Filter,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Eye,
  Download,
  FileText,
  MapPin,
  User,
  Calendar,
  CreditCard,
  ArrowRight,
  CheckCircle,
  Clock,
  XCircle,
  AlertCircle,
  DollarSign,
  Hash,
  X,
  CheckCheck,
  Ban,
  Loader2,
  Share2,
  Copy,
  LockIcon,
  ShieldOff,
} from "lucide-react";

// ─── Enveloppe commune des modales ───────────────────────────────────────────
// Rendue via un portail sur document.body : indispensable, car un ancêtre
// portant une transform (sidebar mobile en translate-x, etc.) devient le
// référentiel de position:fixed et décale la modale hors de l'écran.
// Verrouille aussi le scroll de la page et ferme sur Échap.
function ModalShell({ open, onClose, children }) {
  useEffect(() => {
    if (!open) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose?.();
    };
    document.addEventListener("keydown", onKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4 overflow-y-auto overscroll-contain"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="w-full max-w-md my-auto" onMouseDown={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>,
    document.body
  );
}

// ─── Modal de confirmation ───────────────────────────────────────────────────
function ConfirmModal({
  open, onClose, onConfirm, title, message,
  confirmLabel, confirmColor, loading,
  reasonRequired, reason, setReason,
}) {
  return (
    <ModalShell open={open} onClose={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full p-6 border border-gray-100">
        <div className="flex items-start gap-3 mb-4">
          <AlertCircle
            size={22}
            className={
              confirmColor === "red"
                ? "text-red-500 flex-shrink-0 mt-0.5"
                : "text-green-500 flex-shrink-0 mt-0.5"
            }
          />
          <div>
            <h3 className="text-base font-semibold text-gray-900">{title}</h3>
            <p className="text-sm text-gray-500 mt-1">{message}</p>
          </div>
        </div>

        {reasonRequired && (
          <div className="mb-4">
            <label className="block text-xs font-medium text-gray-700 mb-1">
              Raison <span className="text-red-500">*</span>
            </label>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex : Demande du client, fonds insuffisants..."
              rows={3}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:ring-2 focus:ring-red-400 focus:border-transparent resize-none"
            />
          </div>
        )}

        <div className="flex justify-end gap-2">
          <button
            onClick={onClose}
            disabled={loading}
            className="px-4 py-2 text-sm text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50"
          >
            Annuler
          </button>
          <button
            onClick={onConfirm}
            disabled={loading || (reasonRequired && !reason.trim())}
            className={`px-4 py-2 text-sm text-white rounded-lg flex items-center gap-2 transition-colors disabled:opacity-50 disabled:cursor-not-allowed
              ${confirmColor === "red"
                ? "bg-red-600 hover:bg-red-700"
                : "bg-green-600 hover:bg-green-700"
              }`}
          >
            {loading && <Loader2 size={14} className="animate-spin" />}
            {confirmLabel}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

// ─── Modal de détail ─────────────────────────────────────────────────────────
function TransactionDetailModal({
  transaction, onClose, onFinalize, onCancel, onAnswer, onPayPart,
  actionLoading, canProcess, agentId, refreshKey,
}) {
  const [copied, setCopied] = useState(false);

  const copyToClipboard = (text) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }).catch((err) => console.error("Erreur copie :", err));
  };

  if (!transaction) return null;

  const state       = rowState(transaction);
  const canFinalize = state.canFinalize;
  const canCancel   = state.canCancel;
  const cur         = transaction.to_currency_code || "";

  return (
    <ModalShell open={!!transaction} onClose={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full max-h-[85vh] overflow-hidden border border-gray-100 flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 bg-gray-50">
          <div className="flex items-center gap-2 min-w-0">
            <FileText size={15} className="text-indigo-600 flex-shrink-0" />
            <span className="font-mono text-indigo-600 font-semibold text-sm truncate">
              {transaction.tracking_code}
            </span>
          </div>
          <button
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-gray-200 transition-colors flex-shrink-0 ml-2"
          >
            <X size={14} className="text-gray-500" />
          </button>
        </div>

        {/* Body scrollable */}
        <div className="p-4 space-y-3 flex-1 overflow-y-auto overscroll-contain">
          {/* Part confiée à cet agent */}
          {state.part && (
            <div className="bg-indigo-50 border border-indigo-200 rounded-lg p-3 text-sm space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-indigo-900">Votre part</span>
                <span className={`px-2 py-0.5 rounded-full border text-xs font-medium ${partStatus(state.part.status).className}`}>
                  {partStatus(state.part.status).label}
                </span>
              </div>
              <p className="text-indigo-900">
                Envoyez <strong>{fmtMoney(state.part.amount)} {cur}</strong> au {transaction.receiver_phone || "—"} via{" "}
                {transaction.receiver_method || "—"}
                {transaction.agent_name ? ` (transaction de ${transaction.agent_name})` : ""}.
              </p>
              {state.part.reason && <p className="text-xs text-indigo-700 italic">« {state.part.reason} »</p>}
            </div>
          )}

          {/* Agent d'origine : il ne reste rien à payer de son côté */}
          {state.waitingOthers && (
            <div className="flex items-start gap-2 bg-violet-50 border border-violet-200 text-violet-800 px-3 py-2 rounded-lg text-xs">
              <Share2 size={14} className="flex-shrink-0 mt-0.5" />
              <span>Tout le montant est confié à d'autres agents : la transaction sera effectuée quand ils auront payé leur part.</span>
            </div>
          )}

          <PaymentSplitBlock transactionId={transaction.id} viewer="agent" agentId={agentId} refreshKey={refreshKey} />

          {/* Avertissement si l'agent ne peut pas traiter */}
          {!canProcess && (canFinalize || state.canPayPart) && (
            <div className="flex items-start gap-2 bg-amber-50 border border-amber-200 text-amber-700 px-3 py-2 rounded-lg text-xs">
              <ShieldOff size={14} className="flex-shrink-0 mt-0.5" />
              <span>
                Vous n'avez pas l'autorisation de traiter des transactions.
                Contactez un administrateur.
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <InfoItem label="De" value={transaction.from_country} />
            <InfoItem label="Vers" value={transaction.to_country} />
            <InfoItem
              label="Montant envoyé"
              value={`${fmt(transaction.send_amount)} ${transaction.from_currency_code || ""}`}
            />
            <InfoItem
              label="Montant reçu"
              value={`${fmt(transaction.receive_amount)} ${transaction.to_currency_code || ""}`}
            />
            <InfoItem label="Méthode envoi" value={transaction.sender_method} />
            <InfoItem label="Méthode réception" value={transaction.receiver_method} />
            <InfoItem label="Tél. expéditeur" value={transaction.sender_phone} />

            {/* Destinataire avec copie */}
            <div>
              <p className="text-xs text-gray-400 mb-0.5">Tél. destinataire</p>
              <div className="flex items-center gap-1.5">
                <p className="text-sm font-medium text-gray-800">
                  {transaction.receiver_phone || "—"}
                </p>
                {transaction.receiver_phone && (
                  <button
                    onClick={() => copyToClipboard(transaction.receiver_phone)}
                    className="p-1 rounded-md hover:bg-gray-100 transition-colors text-gray-400 hover:text-gray-600"
                    title="Copier le numéro"
                  >
                    {copied
                      ? <CheckCircle size={14} className="text-green-500" />
                      : <Copy size={14} />}
                  </button>
                )}
              </div>
            </div>

            <InfoItem label="Numéro autorisé" value={transaction.authorized_number} />
            <InfoItem
              label="Statut"
              value={translateStatus(transaction.status)}
              colored
              status={transaction.status}
            />
            <InfoItem label="Créée le" value={fmtDate(transaction.created_at)} />
          </div>
        </div>

        {/* Actions */}
        {(canFinalize || canCancel || state.canAnswer || state.canPayPart) && (
          <div className="flex flex-wrap justify-center gap-2 px-4 py-3 border-t border-gray-100 bg-gray-50">
            {state.canAnswer && (
              <button
                onClick={() => onAnswer(transaction)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-indigo-600 border border-indigo-300 bg-white rounded-lg hover:bg-indigo-50 transition-colors"
              >
                <Share2 size={12} />
                Accepter / refuser ma part
              </button>
            )}
            {state.canPayPart && (
              <button
                onClick={() => canProcess && onPayPart(transaction)}
                disabled={actionLoading !== null || !canProcess}
                title={!canProcess ? "Vous n'êtes pas autorisé à traiter des transactions" : "Confirmer que vous avez payé votre part"}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 transition-colors disabled:opacity-40"
              >
                {actionLoading === "pay" ? <Loader2 size={12} className="animate-spin" /> : <CheckCheck size={12} />}
                J'ai payé ma part
              </button>
            )}
            {canCancel && (
              <button
                onClick={() => onCancel(transaction)}
                disabled={actionLoading !== null}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-red-600 border border-red-300 bg-white rounded-lg hover:bg-red-50 transition-colors disabled:opacity-50"
              >
                {actionLoading === "cancel"
                  ? <Loader2 size={12} className="animate-spin" />
                  : <Ban size={12} />}
                Annuler
              </button>
            )}
            {canFinalize && (
              <button
                onClick={() => canProcess && onFinalize(transaction)}
                disabled={actionLoading !== null || !canProcess}
                title={!canProcess ? "Vous n'êtes pas autorisé à traiter des transactions" : "Effectuer la transaction"}
                className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white rounded-lg transition-colors
                  ${canProcess
                    ? "bg-green-600 hover:bg-green-700 disabled:opacity-50"
                    : "bg-green-600 opacity-30 cursor-not-allowed"
                  }`}
              >
                {actionLoading === "finalize"
                  ? <Loader2 size={12} className="animate-spin" />
                  : <CheckCheck size={12} />}
                {state.split ? `Payer ma part (${fmtMoney(state.originDue)} ${cur})` : "Effectuer"}
              </button>
            )}
          </div>
        )}
      </div>
    </ModalShell>
  );
}

// ─── Modal Redirection reçue (accepter / refuser) ────────────────────────────
function RedirectionActionModal({
  open, onClose, onAccept, onReject, redirection, loading,
}) {
  if (!open || !redirection) return null;

  return (
    <ModalShell open={open} onClose={onClose}>
      <div className="bg-white rounded-2xl shadow-2xl w-full p-6 border border-gray-100">
        <div className="flex items-start gap-3 mb-4">
          <Share2 size={22} className="text-indigo-500 flex-shrink-0 mt-0.5" />
          <div>
            <h3 className="text-base font-semibold text-gray-900">Part d'une transaction à payer</h3>
            <p className="text-sm text-gray-500 mt-1">
              Transaction{" "}
              <span className="font-mono font-medium text-indigo-600">
                {redirection.tracking_code}
              </span>
            </p>
          </div>
        </div>

        <div className="bg-gray-50 rounded-xl p-3 text-sm space-y-1.5 mb-3">
          <div className="flex justify-between gap-3">
            <span className="text-gray-500">Votre part à verser</span>
            <span className="font-semibold text-gray-900 text-right">
              {fmtMoney(redirection.my_part_amount ?? redirection.receive_amount)} {redirection.to_currency_code || ""}
            </span>
          </div>
          {toNumber(redirection.my_part_amount) > 0 && toNumber(redirection.my_part_amount) < toNumber(redirection.receive_amount) && (
            <div className="flex justify-between gap-3">
              <span className="text-gray-500">Montant total de la transaction</span>
              <span className="text-gray-800 text-right">{fmtMoney(redirection.receive_amount)} {redirection.to_currency_code || ""}</span>
            </div>
          )}
          <div className="flex justify-between gap-3">
            <span className="text-gray-500">Bénéficiaire</span>
            <span className="text-gray-800 text-right">{redirection.receiver_phone || "—"} · {redirection.receiver_method || "—"}</span>
          </div>
          <div className="flex justify-between gap-3">
            <span className="text-gray-500">Raison</span>
            <span className="font-medium text-gray-800 text-right">{redirection.my_part_reason || redirection.reason || "—"}</span>
          </div>
        </div>
        <p className="text-xs text-gray-500 mb-5">
          En acceptant, vous vous engagez à envoyer cette part au bénéficiaire puis à confirmer le paiement
          (« J'ai payé ma part ») : votre solde sera débité à ce moment. Si vous refusez, la part revient à l'agent d'origine.
        </p>

        <div className="flex justify-end gap-2">
          <button
            onClick={onClose}
            disabled={loading}
            className="px-4 py-2 text-sm text-gray-600 border border-gray-300 rounded-lg hover:bg-gray-50 transition-colors disabled:opacity-50"
          >
            Plus tard
          </button>
          <button
            onClick={() => onReject(redirection.redirection_id)}
            disabled={loading}
            className="px-4 py-2 text-sm text-white bg-red-600 rounded-lg flex items-center gap-2 hover:bg-red-700 transition-colors disabled:opacity-50"
          >
            {loading === "reject" && <Loader2 size={14} className="animate-spin" />}
            <Ban size={14} />
            Refuser
          </button>
          <button
            onClick={() => onAccept(redirection.redirection_id)}
            disabled={loading}
            className="px-4 py-2 text-sm text-white bg-indigo-600 rounded-lg flex items-center gap-2 hover:bg-indigo-700 transition-colors disabled:opacity-50"
          >
            {loading === "accept" && <Loader2 size={14} className="animate-spin" />}
            <CheckCheck size={14} />
            Accepter
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

// ─── Badges d'une ligne : redirigée (ancien modèle), part reçue, répartie ────
function RowBadges({ t, st }) {
  return (
    <>
      {st.isAway && (
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-xs bg-orange-100 text-orange-700 border border-orange-200 flex-shrink-0">
          <Share2 size={9} />
          Redirigé
        </span>
      )}
      {st.part && (
        <span
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-xs border flex-shrink-0 ${partStatus(st.part.status).className}`}
          title={`Part qui vous est confiée : ${partStatus(st.part.status).label}`}
        >
          <Share2 size={9} />
          Ma part · {partStatus(st.part.status).label.toLowerCase()}
        </span>
      )}
      {st.isOrigin && <SplitBadge tx={t} />}
    </>
  );
}

// ─── Montant à payer par l'agent connecté (sa part, ou le reste s'il est l'origine) ─
function PartLine({ t, st }) {
  const cur = t.to_currency_code || "";
  if (st.part) {
    return (
      <p className="text-[11px] text-indigo-700 mt-0.5">
        Ma part : {fmtMoney(st.part.amount)} {cur}
      </p>
    );
  }
  if (st.isOrigin && st.split && t.status === "validee") {
    return (
      <p className="text-[11px] text-violet-700 mt-0.5">
        {st.originDue > 0 ? `Reste à payer : ${fmtMoney(st.originDue)} ${cur}` : "En attente des autres agents"}
      </p>
    );
  }
  return null;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────
function InfoItem({ label, value, colored, status }) {
  return (
    <div>
      <p className="text-xs text-gray-400 mb-0.5">{label}</p>
      {colored ? (
        <span
          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border ${getStatusColor(status)}`}
        >
          {value}
        </span>
      ) : (
        <p className="text-sm font-medium text-gray-800">{value || "—"}</p>
      )}
    </div>
  );
}

const fmt = (amount) => {
  if (!amount || isNaN(amount)) return "0.00";
  return new Intl.NumberFormat("fr-FR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount);
};

const fmtDate = (d) => {
  if (!d) return "N/A";
  return new Date(d).toLocaleDateString("fr-FR", {
    day: "2-digit", month: "2-digit", year: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
};

const fmtDateShort = (d) => {
  if (!d) return "N/A";
  return new Date(d).toLocaleDateString("fr-FR", {
    day: "2-digit", month: "2-digit", year: "2-digit",
  });
};

function translateStatus(status) {
  const map = {
    en_attente: "En attente",
    validee: "Validée",
    effectuee: "Effectuée",
    annulee: "Annulée",
    expiree: "Expirée",
    echouee: "Échouée",
    pending: "En attente",
    completed: "Complétée",
    validated: "Validée",
    cancelled: "Annulée",
  };
  return map[status] || status || "Inconnu";
}

function getStatusColor(status) {
  switch (status) {
    case "effectuee": case "completed": case "validated": case "validee":
      return "bg-green-100 text-green-800 border-green-200";
    case "en_attente": case "pending":
      return "bg-yellow-100 text-yellow-800 border-yellow-200";
    case "annulee": case "cancelled": case "echouee": case "expiree":
      return "bg-red-100 text-red-800 border-red-200";
    default:
      return "bg-gray-100 text-gray-800 border-gray-200";
  }
}

function getStatusIcon(status) {
  switch (status) {
    case "effectuee": case "completed": case "validated": case "validee":
      return <CheckCircle size={14} className="text-green-600" />;
    case "en_attente": case "pending":
      return <Clock size={14} className="text-yellow-600" />;
    case "annulee": case "cancelled": case "echouee": case "expiree":
      return <XCircle size={14} className="text-red-600" />;
    default:
      return <AlertCircle size={14} className="text-gray-600" />;
  }
}

// ─── Composant principal ───────────────────────────────────────────────────────
export default function AgentTransactions() {
  const [transactions, setTransactions]   = useState([]);
  const [loading, setLoading]             = useState(true);
  const [error, setError]                 = useState(null);
  const [actionLoading, setActionLoading] = useState(null);
  const [actionError, setActionError]     = useState(null);
  const [actionSuccess, setActionSuccess] = useState(null);

  // can_process et id de l'agent connecté (récupérés via /agents/me/profile)
  const [canProcess, setCanProcess] = useState(false);
  const [agentId, setAgentId]       = useState(null);
  const [splitRefresh, setSplitRefresh] = useState(0);

  const [pagination, setPagination] = useState({
    page: 1, pages: 1, total: 0, limit: 10,
  });

  const [filters, setFilters] = useState({ status: "", from_date: "", to_date: "" });
  const [showFilters, setShowFilters]             = useState(false);
  const [selectedTransaction, setSelectedTransaction] = useState(null);

  // Modales
  const [finalizeModal, setFinalizeModal] = useState({ open: false, transaction: null });
  const [cancelModal, setCancelModal]     = useState({ open: false, transaction: null });
  const [cancelReason, setCancelReason]   = useState("");

  // Part redirigée reçue : accepter / refuser, puis « J'ai payé ma part »
  const [redirectionModal, setRedirectionModal]     = useState({ open: false, redirection: null });
  const [redirectionLoading, setRedirectionLoading] = useState(null);
  const [payModal, setPayModal]                     = useState({ open: false, transaction: null });

  // ── Charger le profil de l'agent (pour can_process) ─────────────────────
  const fetchAgentProfile = useCallback(async () => {
    try {
      const res = await api.get("/agents/me/profile");
      if (res.data?.success) {
        setCanProcess(res.data.data?.can_process ?? false);
        setAgentId(res.data.data?.id ?? null);
      }
    } catch (err) {
      console.error("Erreur chargement profil agent:", err);
    }
  }, []);

  // ── Charger les transactions de l'agent ──────────────────────────────────
  const fetchTransactions = useCallback(async (page = 1) => {
    setLoading(true);
    setError(null);
    try {
      const params = { page, limit: pagination.limit };
      if (filters.status)    params.status    = filters.status;
      if (filters.from_date) params.from_date = filters.from_date;
      if (filters.to_date)   params.to_date   = filters.to_date;

      const res = await api.get("/transactions/my-transactions", { params });

      if (res.data?.success) {
        setTransactions(res.data.data || []);
        const pg = res.data.pagination || { page: 1, limit: 10, total: 0, totalPages: 1 };
        setPagination({
          page: pg.page,
          limit: pg.limit,
          total: pg.total,
          pages: pg.totalPages,
        });
      } else {
        setTransactions([]);
        setPagination({ page: 1, pages: 1, total: 0, limit: 10 });
      }
    } catch (err) {
      if (err.response?.status === 401) setError("Token invalide ou expiré.");
      else if (err.response?.status === 403) setError("Accès non autorisé.");
      else setError("Erreur lors de la récupération des transactions.");
      setTransactions([]);
      setPagination({ page: 1, pages: 1, total: 0, limit: 10 });
    } finally {
      setLoading(false);
    }
  }, [filters, pagination.limit]);

  useEffect(() => {
    fetchAgentProfile();
  }, [fetchAgentProfile]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setPagination((p) => ({ ...p, page: 1 }));
      fetchTransactions(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [filters, pagination.limit, fetchTransactions]);

  // Temps réel (cahier V2 · NOT-05) : la liste se met à jour sans recharger la page
  const live = useStaffLive(() => {
    fetchTransactions(pagination.page);
    setSplitRefresh((k) => k + 1);
  });

  // La modale de détail suit la liste rechargée (parts, statut)
  const shownTransaction = selectedTransaction
    ? transactions.find((t) => t.id === selectedTransaction.id) || selectedTransaction
    : null;

  // ── Actions ───────────────────────────────────────────────────────────────
  const handleFinalizeConfirm = async () => {
    const tx = finalizeModal.transaction;
    if (!tx || !canProcess) return;
    setActionLoading("finalize");
    setActionError(null);
    try {
      const res = await api.put(`/transactions/process/${tx.id}`, {});
      setActionSuccess(res.data?.data?.message || "Transaction effectuée avec succès !");
      setFinalizeModal({ open: false, transaction: null });
      setSelectedTransaction(null);
      fetchTransactions(pagination.page);
    } catch (err) {
      setActionError(err.response?.data?.message || "Erreur lors de la finalisation.");
    } finally {
      setActionLoading(null);
    }
  };

  // « J'ai payé ma part » : le solde de l'agent est débité de sa part (+ frais d'envoi)
  const handlePayPartConfirm = async () => {
    const tx = payModal.transaction;
    if (!tx?.my_part_id || !canProcess) return;
    setActionLoading("pay");
    setActionError(null);
    try {
      const res = await api.put(`/redirections/${tx.my_part_id}/pay`);
      setActionSuccess(res.data?.message || "Part payée.");
      setPayModal({ open: false, transaction: null });
      setSelectedTransaction(null);
      fetchTransactions(pagination.page);
    } catch (err) {
      setActionError(err.response?.data?.message || "Erreur lors de la confirmation du paiement.");
    } finally {
      setActionLoading(null);
    }
  };

  const openAnswer = (tx) =>
    setRedirectionModal({ open: true, redirection: { ...tx, redirection_id: tx.my_part_id } });

  const handleCancelConfirm = async () => {
    const tx = cancelModal.transaction;
    if (!tx || !cancelReason.trim()) return;
    setActionLoading("cancel");
    setActionError(null);
    try {
      await api.put(`/transactions/cancel/${tx.id}`, { reason: cancelReason });
      setActionSuccess("Transaction annulée avec succès.");
      setCancelModal({ open: false, transaction: null });
      setCancelReason("");
      setSelectedTransaction(null);
      fetchTransactions(pagination.page);
    } catch (err) {
      setActionError(err.response?.data?.message || "Erreur lors de l'annulation.");
    } finally {
      setActionLoading(null);
    }
  };

  const handleAcceptRedirection = async (redirection_id) => {
    setRedirectionLoading("accept");
    try {
      await api.put(`/redirections/${redirection_id}/accept`);
      setActionSuccess("Part acceptée : envoyez-la au bénéficiaire puis confirmez « J'ai payé ma part ».");
      setRedirectionModal({ open: false, redirection: null });
      fetchTransactions(pagination.page);
    } catch (err) {
      setActionError(err.response?.data?.message || "Erreur lors de l'acceptation.");
    } finally {
      setRedirectionLoading(null);
    }
  };

  const handleRejectRedirection = async (redirection_id) => {
    setRedirectionLoading("reject");
    try {
      await api.put(`/redirections/${redirection_id}/reject`);
      setActionSuccess("Part refusée : elle revient à l'agent d'origine.");
      setRedirectionModal({ open: false, redirection: null });
      fetchTransactions(pagination.page);
    } catch (err) {
      setActionError(err.response?.data?.message || "Erreur lors du refus.");
    } finally {
      setRedirectionLoading(null);
    }
  };

  const openFinalize = (tx) => {
    setActionError(null);
    setFinalizeModal({ open: true, transaction: tx });
  };

  const openCancel = (tx) => {
    setActionError(null);
    setCancelReason("");
    setCancelModal({ open: true, transaction: tx });
  };

  // ── Filtres ───────────────────────────────────────────────────────────────
  const handleFilterChange = (key, value) =>
    setFilters((p) => ({ ...p, [key]: value }));
  const clearFilter = (key) => setFilters((p) => ({ ...p, [key]: "" }));
  const resetFilters = () =>
    setFilters({ status: "", from_date: "", to_date: "" });

  const hasActiveFilters = Object.values(filters).some((v) => v !== "");
  const activeFilters    = Object.entries(filters)
    .filter(([, v]) => v !== "")
    .map(([k, v]) => ({ key: k, value: v }));

  const handlePageChange = (newPage) => {
    if (newPage >= 1 && newPage <= pagination.pages) fetchTransactions(newPage);
  };

  // ─── Render ───────────────────────────────────────────────────────────────
  return (
    <div className="p-3 sm:p-4 lg:p-6 bg-gray-50 min-h-screen">
      <LiveNotice notice={live.notice} onClose={live.dismiss} />

      {/* ── Modales ── */}
      <ConfirmModal
        open={finalizeModal.open}
        onClose={() => setFinalizeModal({ open: false, transaction: null })}
        onConfirm={handleFinalizeConfirm}
        title={finalizeModal.transaction && isSplit(finalizeModal.transaction) ? "Confirmer le paiement de votre part" : "Confirmer la finalisation"}
        message={
          finalizeModal.transaction && isSplit(finalizeModal.transaction)
            ? `Confirmez-vous avoir envoyé votre part de ${fmtMoney(finalizeModal.transaction.origin_due_amount)} ${finalizeModal.transaction.to_currency_code || ""} au bénéficiaire (${finalizeModal.transaction.tracking_code}) ? Votre solde est débité maintenant ; la transaction sera effectuée quand toutes les parts seront payées.`
            : `Voulez-vous marquer la transaction ${finalizeModal.transaction?.tracking_code} comme effectuée ? Cette action est irréversible.`
        }
        confirmLabel={finalizeModal.transaction && isSplit(finalizeModal.transaction) ? "Oui, j'ai payé" : "Oui, effectuer"}
        confirmColor="green"
        loading={actionLoading === "finalize"}
      />

      <ConfirmModal
        open={payModal.open}
        onClose={() => setPayModal({ open: false, transaction: null })}
        onConfirm={handlePayPartConfirm}
        title="Confirmer le paiement de votre part"
        message={
          payModal.transaction
            ? `Confirmez-vous avoir envoyé ${fmtMoney(payModal.transaction.my_part_amount)} ${payModal.transaction.to_currency_code || ""} au ${payModal.transaction.receiver_phone} (${payModal.transaction.receiver_method}) pour ${payModal.transaction.tracking_code} ? Votre solde est débité de ce montant plus les frais d'envoi. Action irréversible.`
            : ""
        }
        confirmLabel="Oui, j'ai payé"
        confirmColor="green"
        loading={actionLoading === "pay"}
      />

      <ConfirmModal
        open={cancelModal.open}
        onClose={() => {
          setCancelModal({ open: false, transaction: null });
          setCancelReason("");
        }}
        onConfirm={handleCancelConfirm}
        title="Confirmer l'annulation"
        message={`Annuler la transaction ${cancelModal.transaction?.tracking_code} ?`}
        confirmLabel="Oui, annuler"
        confirmColor="red"
        loading={actionLoading === "cancel"}
        reasonRequired
        reason={cancelReason}
        setReason={setCancelReason}
      />

      <RedirectionActionModal
        open={redirectionModal.open}
        onClose={() => setRedirectionModal({ open: false, redirection: null })}
        onAccept={handleAcceptRedirection}
        onReject={handleRejectRedirection}
        redirection={redirectionModal.redirection}
        loading={redirectionLoading}
      />

      <TransactionDetailModal
        transaction={shownTransaction}
        onClose={() => setSelectedTransaction(null)}
        onFinalize={(tx) => { setSelectedTransaction(null); openFinalize(tx); }}
        onCancel={(tx) => { setSelectedTransaction(null); openCancel(tx); }}
        onAnswer={(tx) => { setSelectedTransaction(null); openAnswer(tx); }}
        onPayPart={(tx) => { setSelectedTransaction(null); setPayModal({ open: true, transaction: tx }); }}
        actionLoading={actionLoading}
        canProcess={canProcess}
        agentId={agentId}
        refreshKey={splitRefresh}
      />

      {/* ── Toasts ── */}
      {actionSuccess && (
        <div className="fixed top-4 right-4 z-50 bg-green-600 text-white px-4 py-3 rounded-xl shadow-lg flex items-center gap-2 text-sm animate-pulse">
          <CheckCircle size={16} />
          {actionSuccess}
          <button onClick={() => setActionSuccess(null)} className="ml-2">
            <X size={14} />
          </button>
        </div>
      )}
      {actionError && (
        <div className="fixed top-4 right-4 z-50 bg-red-600 text-white px-4 py-3 rounded-xl shadow-lg flex items-center gap-2 text-sm">
          <AlertCircle size={16} />
          {actionError}
          <button onClick={() => setActionError(null)} className="ml-2">
            <X size={14} />
          </button>
        </div>
      )}

      {/* ── En-tête ── */}
      <div className="flex flex-col gap-4 mb-6">
        <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
          <div className="flex-1 min-w-0">
            <h1 className="text-lg sm:text-xl lg:text-2xl font-bold text-gray-800 flex items-center gap-2 truncate">
              <FileText size={20} className="text-indigo-600 flex-shrink-0" />
              <span className="truncate">Mes Transactions</span>
            </h1>
            <div className="flex items-center gap-2 mt-1 flex-wrap">
              <p className="text-xs sm:text-sm text-gray-600">
                Consultez et gérez vos transactions assignées
              </p>
              {/* Badge can_process */}
              {canProcess ? (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-green-100 text-green-700 border border-green-200">
                  <CheckCircle size={10} />
                  Peut traiter
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-amber-100 text-amber-700 border border-amber-200">
                  <ShieldOff size={10} />
                  Traitement désactivé
                </span>
              )}
            </div>
          </div>

          <div className="flex gap-2 w-full sm:w-auto">
            <button
              onClick={() => setShowFilters(!showFilters)}
              className="flex items-center justify-center gap-2 px-3 sm:px-4 py-2 bg-white border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 transition-colors text-sm"
            >
              <Filter size={14} />
              <span className="hidden xs:inline">Filtres</span>
              {hasActiveFilters && (
                <span className="bg-indigo-600 text-white rounded-full w-4 h-4 text-xs flex items-center justify-center">
                  {activeFilters.length}
                </span>
              )}
            </button>
            <button
              onClick={() => fetchTransactions(pagination.page)}
              disabled={loading}
              className="flex items-center justify-center gap-2 px-3 sm:px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 transition-colors text-sm"
            >
              <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
              <span className="hidden xs:inline">
                {loading ? "Chargement..." : "Actualiser"}
              </span>
            </button>
          </div>
        </div>

        {/* Panneau filtres */}
        {showFilters && (
          <div className="bg-white p-3 sm:p-4 rounded-xl shadow-sm border border-gray-200">
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4">
              {/* Statut */}
              <div className="space-y-1">
                <label className="block text-xs font-medium text-gray-700">Statut</label>
                <select
                  value={filters.status}
                  onChange={(e) => handleFilterChange("status", e.target.value)}
                  className="w-full border border-gray-300 rounded-lg px-3 py-2 focus:ring-1 focus:ring-indigo-500 text-sm"
                >
                  <option value="">Tous les statuts</option>
                  <option value="effectuee">Effectuée</option>
                  <option value="validee">Validée</option>
                  <option value="en_attente">En attente</option>
                  <option value="annulee">Annulée</option>
                  <option value="expiree">Expirée</option>
                </select>
              </div>

              {/* Date début */}
              <div className="space-y-1">
                <label className="block text-xs font-medium text-gray-700">Date début</label>
                <div className="relative">
                  <Calendar size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="date"
                    value={filters.from_date}
                    onChange={(e) => handleFilterChange("from_date", e.target.value)}
                    className="w-full pl-8 pr-8 py-2 border border-gray-300 rounded-lg focus:ring-1 focus:ring-indigo-500 text-sm"
                  />
                  {filters.from_date && (
                    <button
                      onClick={() => clearFilter("from_date")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>

              {/* Date fin */}
              <div className="space-y-1">
                <label className="block text-xs font-medium text-gray-700">Date fin</label>
                <div className="relative">
                  <Calendar size={14} className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-400" />
                  <input
                    type="date"
                    value={filters.to_date}
                    onChange={(e) => handleFilterChange("to_date", e.target.value)}
                    className="w-full pl-8 pr-8 py-2 border border-gray-300 rounded-lg focus:ring-1 focus:ring-indigo-500 text-sm"
                  />
                  {filters.to_date && (
                    <button
                      onClick={() => clearFilter("to_date")}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="flex justify-between">
              <button
                onClick={resetFilters}
                className="text-xs text-gray-600 hover:text-gray-800 hover:bg-gray-100 px-3 py-1.5 rounded transition-colors"
              >
                Tout réinitialiser
              </button>
              <button
                onClick={() => setShowFilters(false)}
                className="text-xs bg-gray-500 text-white px-3 py-1.5 rounded-lg hover:bg-gray-600 transition-colors"
              >
                Fermer
              </button>
            </div>
          </div>
        )}

        {/* Filtres actifs */}
        {hasActiveFilters && (
          <div className="bg-blue-50 border border-blue-200 text-blue-700 px-3 py-2 rounded-lg text-sm flex flex-wrap items-center gap-2">
            <Filter size={13} />
            <span className="font-medium">{activeFilters.length} filtre(s) actif(s)</span>
            {activeFilters.map(({ key, value }) => (
              <span
                key={key}
                className="inline-flex items-center gap-1 bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full text-xs"
              >
                {value}
                <button onClick={() => clearFilter(key)}>
                  <X size={11} />
                </button>
              </span>
            ))}
            <button onClick={resetFilters} className="text-xs underline ml-1">
              Tout effacer
            </button>
          </div>
        )}
      </div>

      {/* ── Erreur ── */}
      {error && (
        <div className="bg-red-100 border border-red-400 text-red-700 px-3 py-2 rounded-lg mb-4 text-sm flex items-start gap-2">
          <AlertCircle size={15} className="mt-0.5 flex-shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* ── Compteur ── */}
      {!loading && !error && pagination.total > 0 && (
        <div className="bg-blue-50 border border-blue-200 text-blue-700 px-3 py-2 rounded-lg mb-4 flex justify-between items-center text-sm">
          <div className="flex items-center gap-2">
            <FileText size={14} />
            <span className="font-medium">{pagination.total} transaction(s)</span>
          </div>
          <span className="text-xs">
            Page {pagination.page} / {pagination.pages}
          </span>
        </div>
      )}

      {/* ── États ── */}
      {loading ? (
        <div className="bg-white rounded-xl shadow-sm p-8 text-center">
          <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-indigo-600 mx-auto" />
          <p className="mt-3 text-gray-500 text-sm">Chargement des transactions…</p>
        </div>
      ) : error ? (
        <div className="bg-white rounded-xl shadow-sm p-8 text-center">
          <AlertCircle size={32} className="text-red-300 mx-auto mb-3" />
          <p className="text-gray-500 text-sm mb-4">{error}</p>
          <button
            onClick={() => fetchTransactions(1)}
            className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 text-sm"
          >
            Réessayer
          </button>
        </div>
      ) : transactions.length === 0 ? (
        <div className="bg-white rounded-xl shadow-sm p-8 text-center">
          <Search size={32} className="text-gray-300 mx-auto mb-3" />
          <p className="text-gray-500 text-sm">
            {hasActiveFilters
              ? "Aucune transaction ne correspond à vos critères"
              : "Aucune transaction assignée"}
          </p>
          {hasActiveFilters && (
            <button
              onClick={resetFilters}
              className="mt-3 text-indigo-600 text-sm"
            >
              Réinitialiser les filtres
            </button>
          )}
        </div>
      ) : (
        <>
          {/* ── TABLEAU desktop ── */}
          <div className="hidden md:block bg-white rounded-xl shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px]">
                <thead className="bg-gray-50">
                  <tr>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Code
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Pays
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Montant
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Statut
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Date
                    </th>
                    <th className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody className="bg-white divide-y divide-gray-200">
                  {transactions.map((t) => {
                    const st = rowState(t);
                    const canFinalize = st.canFinalize;
                    const canCancel   = st.canCancel;

                    return (
                      <tr key={t.id} className="hover:bg-gray-50 transition-colors">
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="flex items-center gap-2">
                            <Hash size={13} className="text-gray-400" />
                            <span className="font-mono text-blue-600 font-medium text-sm">
                              {t.tracking_code || "N/A"}
                            </span>
                            <RowBadges t={t} st={st} />
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="flex items-center gap-1 text-sm">
                            <span className="text-gray-600 truncate max-w-[70px]">
                              {t.from_country || "N/A"}
                            </span>
                            <ArrowRight size={11} className="text-gray-400 flex-shrink-0" />
                            <span className="font-medium text-gray-900 truncate max-w-[70px]">
                              {t.to_country || "N/A"}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="flex items-center gap-1 font-semibold text-gray-900 text-sm">
                            <DollarSign size={12} className="text-green-600" />
                            {fmt(t.send_amount)} {t.from_currency_code || ""}
                          </div>
                          <PartLine t={t} st={st} />
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium border ${getStatusColor(t.status)}`}
                          >
                            {getStatusIcon(t.status)}
                            {translateStatus(t.status)}
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap text-sm text-gray-600">
                          <div className="flex items-center gap-1.5">
                            <Calendar size={12} className="text-gray-400" />
                            {fmtDateShort(t.created_at)}
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          <div className="flex items-center justify-start gap-1">
                            {/* Détail */}
                            <button
                              title="Voir les détails"
                              onClick={() => setSelectedTransaction(t)}
                              className="p-1.5 rounded-lg text-indigo-600 hover:bg-indigo-50 transition-colors"
                            >
                              <Eye size={15} />
                            </button>

                            {/* Part reçue en attente : accepter / refuser */}
                            {st.canAnswer && (
                              <button
                                title="Accepter ou refuser la part qui vous est confiée"
                                onClick={() => openAnswer(t)}
                                className="p-1.5 rounded-lg text-indigo-500 hover:bg-indigo-50 transition-colors"
                              >
                                <Share2 size={15} />
                              </button>
                            )}

                            {/* Part acceptée : « J'ai payé ma part » */}
                            {st.canPayPart && (
                              <button
                                title={!canProcess ? "Vous n'êtes pas autorisé à traiter des transactions" : `J'ai payé ma part (${fmtMoney(t.my_part_amount)} ${t.to_currency_code || ""})`}
                                onClick={() => canProcess && setPayModal({ open: true, transaction: t })}
                                disabled={actionLoading !== null}
                                className={`p-1.5 rounded-lg text-green-600 hover:bg-green-50 transition-colors
                                  ${!canProcess ? "opacity-30 cursor-not-allowed" : "disabled:opacity-40"}`}
                              >
                                <CheckCheck size={15} />
                              </button>
                            )}

                            {/* Effectuer — opacité réduite si can_process = false */}
                            {canFinalize && (
                              <button
                                title={
                                  !canProcess
                                    ? "Vous n'êtes pas autorisé à traiter des transactions"
                                    : st.split
                                      ? `Payer ma part (${fmtMoney(st.originDue)} ${t.to_currency_code || ""})`
                                      : "Effectuer la transaction"
                                }
                                onClick={() => canProcess && openFinalize(t)}
                                disabled={actionLoading !== null}
                                className={`p-1.5 rounded-lg text-green-600 hover:bg-green-50 transition-colors
                                  ${!canProcess ? "opacity-30 cursor-not-allowed" : "disabled:opacity-40"}`}
                              >
                                <CheckCheck size={15} />
                              </button>
                            )}

                            {/* Annuler */}
                            {canCancel && (
                              <button
                                title="Annuler la transaction"
                                onClick={() => openCancel(t)}
                                disabled={actionLoading !== null}
                                className="p-1.5 rounded-lg text-red-500 hover:bg-red-50 transition-colors disabled:opacity-40"
                              >
                                <Ban size={15} />
                              </button>
                            )}

                            {/* Télécharger */}
                            <button
                              title="Télécharger"
                              className="p-1.5 rounded-lg text-gray-500 hover:bg-gray-100 transition-colors"
                            >
                              <Download size={15} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* ── CARTES mobile ── */}
          <div className="md:hidden space-y-3">
            {transactions.map((t) => {
              const st = rowState(t);
              const canFinalize = st.canFinalize;
              const canCancel   = st.canCancel;

              return (
                <div
                  key={t.id}
                  className={`bg-white rounded-xl shadow-sm p-3 border ${st.part || st.split ? "border-violet-300" : "border-gray-200"}`}
                >
                  <div className="flex justify-between items-start mb-3">
                    <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                      <Hash size={13} className="text-blue-600 flex-shrink-0" />
                      <span className="font-mono text-blue-600 font-medium text-sm truncate">
                        {t.tracking_code || "N/A"}
                      </span>
                      <RowBadges t={t} st={st} />
                    </div>
                    <div
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border ${getStatusColor(t.status)} flex-shrink-0 ml-2`}
                    >
                      {getStatusIcon(t.status)}
                      {translateStatus(t.status)}
                    </div>
                  </div>

                  <div className="space-y-2 text-sm">
                    <div className="flex items-center gap-2">
                      <MapPin size={11} className="text-gray-400 flex-shrink-0" />
                      <span className="text-gray-600 text-xs">{t.from_country || "N/A"}</span>
                      <ArrowRight size={10} className="text-gray-400" />
                      <span className="font-medium text-gray-900 text-xs">{t.to_country || "N/A"}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <DollarSign size={11} className="text-green-600 flex-shrink-0" />
                      <span className="font-semibold text-gray-900 text-sm">
                        {fmt(t.send_amount)} {t.from_currency_code || ""}
                      </span>
                      {t.receive_amount && (
                        <span className="text-xs text-gray-500">
                          → {fmt(t.receive_amount)} {t.to_currency_code || ""}
                        </span>
                      )}
                    </div>
                    <PartLine t={t} st={st} />
                    <div className="flex items-center gap-2">
                      <CreditCard size={11} className="text-gray-400 flex-shrink-0" />
                      <span className="text-xs bg-gray-100 px-1.5 py-0.5 rounded text-gray-700">
                        {t.sender_method || "N/A"}
                      </span>
                      <ArrowRight size={8} className="text-gray-400" />
                      <span className="text-xs bg-gray-100 px-1.5 py-0.5 rounded text-gray-700">
                        {t.receiver_method || "N/A"}
                      </span>
                    </div>
                    <div className="flex items-center justify-end">
                      <div className="flex items-center gap-1.5">
                        <Calendar size={11} className="text-gray-400" />
                        <span className="text-xs text-gray-500">{fmtDateShort(t.created_at)}</span>
                      </div>
                    </div>
                  </div>

                  {/* Boutons mobile */}
                  <div className="flex flex-wrap justify-center items-center gap-1.5 mt-3 pt-3 border-t border-gray-100">
                    <button
                      onClick={() => setSelectedTransaction(t)}
                      className="p-2 rounded-lg text-indigo-600 hover:bg-indigo-50 transition-colors"
                      title="Détails"
                    >
                      <Eye size={15} />
                    </button>

                    {st.canAnswer && (
                      <button
                        onClick={() => openAnswer(t)}
                        className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-indigo-600 border border-indigo-300 rounded-lg hover:bg-indigo-50 transition-colors"
                      >
                        <Share2 size={13} />
                        Ma part
                      </button>
                    )}

                    {st.canPayPart && (
                      <button
                        onClick={() => canProcess && setPayModal({ open: true, transaction: t })}
                        disabled={actionLoading !== null}
                        title={!canProcess ? "Traitement non autorisé" : ""}
                        className={`flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 transition-colors
                          ${!canProcess ? "opacity-30 cursor-not-allowed" : "disabled:opacity-40"}`}
                      >
                        <CheckCheck size={13} />
                        J'ai payé ma part
                      </button>
                    )}

                    {canFinalize && (
                      <button
                        onClick={() => canProcess && openFinalize(t)}
                        disabled={actionLoading !== null}
                        title={!canProcess ? "Traitement non autorisé" : ""}
                        className={`flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-green-600 rounded-lg hover:bg-green-700 transition-colors
                          ${!canProcess ? "opacity-30 cursor-not-allowed" : "disabled:opacity-40"}`}
                      >
                        <CheckCheck size={13} />
                        {st.split ? "Payer ma part" : "Effectuer"}
                      </button>
                    )}

                    {canCancel && (
                      <button
                        onClick={() => openCancel(t)}
                        disabled={actionLoading !== null}
                        className="flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-white bg-red-500 rounded-lg hover:bg-red-600 transition-colors disabled:opacity-40"
                      >
                        <Ban size={13} />
                        Annuler
                      </button>
                    )}

                    <button
                      className="p-2 rounded-lg text-gray-500 hover:bg-gray-100 transition-colors"
                      title="Télécharger"
                    >
                      <Download size={15} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* ── Pagination ── */}
          {pagination.pages > 1 && (
            <div className="bg-white rounded-xl shadow-sm p-3 sm:p-4 mt-4 border border-gray-200">
              <div className="flex flex-col xs:flex-row justify-between items-center gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs text-gray-600">Lignes :</span>
                  <select
                    value={pagination.limit}
                    onChange={(e) =>
                      setPagination((p) => ({
                        ...p,
                        limit: parseInt(e.target.value, 10),
                        page: 1,
                      }))
                    }
                    className="border border-gray-300 rounded px-2 py-1 text-xs"
                  >
                    {[10, 25, 50].map((n) => (
                      <option key={n} value={n}>{n}</option>
                    ))}
                  </select>
                </div>
                <span className="text-xs text-gray-600">
                  {(pagination.page - 1) * pagination.limit + 1}–
                  {Math.min(pagination.page * pagination.limit, pagination.total)}{" "}
                  sur {pagination.total}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => handlePageChange(1)}
                    disabled={pagination.page === 1}
                    className="p-1.5 rounded border border-gray-300 disabled:opacity-30 hover:bg-gray-50 transition-colors"
                  >
                    <ChevronsLeft size={14} />
                  </button>
                  <button
                    onClick={() => handlePageChange(pagination.page - 1)}
                    disabled={pagination.page === 1}
                    className="p-1.5 rounded border border-gray-300 disabled:opacity-30 hover:bg-gray-50 transition-colors"
                  >
                    <ChevronLeft size={14} />
                  </button>
                  <button
                    onClick={() => handlePageChange(pagination.page + 1)}
                    disabled={pagination.page === pagination.pages}
                    className="p-1.5 rounded border border-gray-300 disabled:opacity-30 hover:bg-gray-50 transition-colors"
                  >
                    <ChevronRight size={14} />
                  </button>
                  <button
                    onClick={() => handlePageChange(pagination.pages)}
                    disabled={pagination.page === pagination.pages}
                    className="p-1.5 rounded border border-gray-300 disabled:opacity-30 hover:bg-gray-50 transition-colors"
                  >
                    <ChevronsRight size={14} />
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
