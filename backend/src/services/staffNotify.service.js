// services/staffNotify.service.js — notifications push du personnel
// (remplacent les e-mails « nouvelle transaction » et « redirection »)
//
//   Événement                         Destinataires
//   Nouvelle transaction (client)     agent assigné + admins + semi-admins
//   Paiement confirmé par le client   agent assigné (c'est à lui de traiter)
//   Part redirigée (une ou plusieurs) chaque agent payeur + agent d'origine + admins + semi-admins
//   Part refusée                      agent d'origine + admins + semi-admins
//   Part retirée                      l'agent à qui elle était confiée
const push = require("./push.service");

// Page d'arrivée selon l'espace de la personne notifiée
const SPACE = {
  admin: { transactions: "/admin/transactions", redirections: "/admin/transactions" },
  "semi-admin": { transactions: "/semi-admin/transactions", redirections: "/semi-admin/transactions" },
  agent: { transactions: "/agent/transactions", redirections: "/agent/redirections" },
};

const fmt = (n) => Number(n || 0).toLocaleString("fr-FR", { maximumFractionDigits: 2 });
const quote = (reason) => (reason ? ` · « ${String(reason).slice(0, 80)} »` : "");

const safely = (label, promise) =>
  promise.catch((err) => console.error(`❌ push personnel (${label}):`, err.message));

// tx : ligne de v_transaction_details
const transactionCreated = (tx) => {
  // Transaction créée directement par un agent (déjà validée) : rien à signaler
  if (tx.status !== "en_attente") return Promise.resolve();
  return safely(
    "nouvelle transaction",
    push.sendToStaff({ roles: ["admin", "semi-admin"], agentIds: [tx.agent_id], event: "new_transaction" }, (role) => ({
      title: "Nouvelle transaction",
      body: `${fmt(tx.send_amount)} ${tx.from_currency_code} → ${fmt(tx.receive_amount)} ${tx.to_currency_code} · ${tx.sender_method} · ${tx.tracking_code}`,
      link: SPACE[role].transactions,
      tag: `staff-trx-${tx.tracking_code}`,
    }))
  );
};

const paymentConfirmed = (tx) =>
  safely(
    "paiement confirmé",
    push.sendToStaff({ agentIds: [tx.agent_id], event: "payment_confirmed" }, (role) => ({
      title: "Paiement confirmé · à traiter",
      body: `${tx.tracking_code} · ${fmt(tx.send_amount)} ${tx.from_currency_code} reçus via ${tx.sender_method}. Envoyez ${fmt(tx.receive_amount)} ${tx.to_currency_code} par ${tx.receiver_method}.`,
      link: SPACE[role].transactions,
      tag: `staff-trx-${tx.tracking_code}`,
    }))
  );

// result : retour de create_redirection ; actor : qui a réparti (pas notifié de sa propre action)
const redirectionCreated = (result, reason, actor = {}) => {
  const parts = result?.parts || [];
  if (!parts.length) return Promise.resolve();
  const cur = result.currency || "";

  // Chaque agent payeur : sa part à lui
  const toPayers = parts.map(({ redirection, target_agent }) =>
    safely(
      "redirection",
      push.sendToStaff({ agentIds: [target_agent?.id], event: "redirection" }, () => ({
        title: "Part d'une transaction à payer",
        body: `${result.tracking_code} · ${fmt(redirection.redirected_amount)} ${cur} à verser${quote(reason)} · acceptez ou refusez`,
        link: SPACE.agent.redirections,
        tag: `staff-redir-${redirection.id}`,
      }))
    )
  );

  // Back-office et agent d'origine : la répartition d'ensemble
  const names = parts.map((p) => p.target_agent?.name).filter(Boolean).join(", ");
  const summary = parts.length === 1
    ? `${fmt(parts[0].redirection.redirected_amount)} ${cur} confiés à ${names}`
    : `réparti entre ${parts.length} agents (${names})`;
  const originId = actor.type === "agent" && actor.id === result.from_agent_id ? null : result.from_agent_id;
  const toOthers = safely(
    "redirection",
    push.sendToStaff({ roles: ["admin", "semi-admin"], agentIds: [originId], event: "redirection" }, (role) => ({
      title: role === "agent" ? "Votre transaction est répartie" : "Redirection proposée",
      body: role === "agent"
        ? `${result.tracking_code} · ${summary} · il vous reste ${fmt(result.origin_due_amount)} ${cur} à payer`
        : `${result.tracking_code} · ${summary}${quote(reason)}`,
      link: SPACE[role].transactions,
      tag: `staff-redir-tx-${result.transaction_id}`,
    }))
  );

  return Promise.all([...toPayers, toOthers]);
};

// result : retour de reject_redirection
const redirectionRejected = (result) =>
  safely(
    "redirection refusée",
    push.sendToStaff({ roles: ["admin", "semi-admin"], agentIds: [result?.from_agent_id], event: "redirection" }, (role) => ({
      title: "Part refusée",
      body: `${result.tracking_code} · ${result.to_agent_name || "L'agent"} refuse ${fmt(result.amount)} ${result.currency || ""} : la part revient à l'agent d'origine`,
      link: SPACE[role].transactions,
      tag: `staff-redir-${result.redirection_id || result.transaction_id}`,
    }))
  );

// result : retour de cancel_redirection
const redirectionCancelled = (result) =>
  safely(
    "redirection retirée",
    push.sendToStaff({ agentIds: [result?.to_agent_id], event: "redirection" }, () => ({
      title: "Part retirée",
      body: `${result.tracking_code} · votre part de ${fmt(result.amount)} ${result.currency || ""} a été retirée : ne la payez pas`,
      link: SPACE.agent.redirections,
      tag: `staff-redir-tx-${result.transaction_id}`,
    }))
  );

module.exports = {
  transactionCreated,
  paymentConfirmed,
  redirectionCreated,
  redirectionRejected,
  redirectionCancelled,
};
