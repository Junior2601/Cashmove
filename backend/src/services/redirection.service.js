// services/redirection.service.js
//
// Multi-redirection (migration 009) : le montant à verser au bénéficiaire
// d'une transaction peut être réparti en plusieurs parts, chacune payée par
// un agent. L'agent d'origine paie le reste.
//
// Toute la logique métier est dans des fonctions PL/pgSQL atomiques
// (create_redirection, accept/reject/cancel/pay_redirection). Node.js :
//   1. appelle la fonction SQL (une seule requête)
//   2. prévient le personnel par push APRÈS le commit (sans bloquer la réponse)
//   3. traduit les erreurs métier levées par RAISE EXCEPTION

const db = require("../config/db");
const staffNotify = require("./staffNotify.service");
const { businessError } = require("../utils/dbError");

const KNOWN_CODES = [
  "TRANSACTION_NOT_FOUND",
  "TRANSACTION_NOT_REDIRECTABLE",
  "UNAUTHORIZED",
  "SAME_AGENT",
  "AGENT_NOT_FOUND",
  "DUPLICATE_AGENT",
  "INVALID_PARTS",
  "AMOUNT_EXCEEDS_REMAINING",
  "LOCK_CONFLICT",
  "REDIRECTION_NOT_FOUND",
  "REDIRECTION_ALREADY_PROCESSED",
  "REDIRECTION_NOT_ACCEPTED",
  "AGENT_INACTIVE",
  "AGENT_CANNOT_PROCESS",
  "BALANCE_NOT_FOUND_RECV",
  "BALANCE_NOT_FOUND_SEND",
  "INSUFFICIENT_FUNDS",
];

const parseDbError = (err) => businessError(err, KNOWN_CODES) || err;

const fail = (message, status = 400) => {
  const err = new Error(message);
  err.status = status;
  return err;
};

const MAX_PARTS = 20;

// Corps accepté :
//   { transaction_id, reason, parts: [{ to_agent_id, amount }] }
//   { transaction_id, reason, to_agent_id }   (ancien format : tout le reste à un agent)
const normalizeParts = (data) => {
  const raw = Array.isArray(data.parts) ? data.parts : data.to_agent_id ? [{ to_agent_id: data.to_agent_id }] : [];
  if (!raw.length) throw fail("Indiquez au moins un agent et un montant");
  if (raw.length > MAX_PARTS) throw fail(`${MAX_PARTS} parts au maximum`);

  return raw.map((p) => {
    const agentId = Number.parseInt(p?.to_agent_id, 10);
    if (!Number.isInteger(agentId) || agentId <= 0) throw fail("Agent destinataire invalide");
    if (p.amount === undefined || p.amount === null || p.amount === "") return { to_agent_id: agentId };
    const amount = Number(p.amount);
    if (!Number.isFinite(amount) || amount <= 0) throw fail("Chaque part doit avoir un montant positif");
    return { to_agent_id: agentId, amount: Math.round(amount * 100) / 100 };
  });
};

// ─── 1. Créer une ou plusieurs parts ───────────────────────────────────────
const createRedirectionService = async (data, actor) => {
  const transactionId = Number.parseInt(data.transaction_id, 10);
  if (!Number.isInteger(transactionId)) throw fail("Transaction invalide");
  const parts = normalizeParts(data);
  const reason = typeof data.reason === "string" && data.reason.trim() ? data.reason.trim().slice(0, 500) : null;

  let result;
  try {
    const res = await db.query(
      `SELECT create_redirection($1, $2::jsonb, $3, $4, $5) AS payload`,
      [transactionId, JSON.stringify(parts), reason, actor.id, actor.type]
    );
    result = res.rows[0].payload;
  } catch (err) {
    throw parseDbError(err);
  }

  // La base a commité : push aux agents concernés et au back-office
  staffNotify.redirectionCreated(result, reason, actor);
  return result;
};

// ─── 2. Accepter une part ──────────────────────────────────────────────────
const acceptRedirectionService = async (redirection_id, actor) => {
  try {
    const res = await db.query(`SELECT accept_redirection($1, $2, $3) AS payload`, [redirection_id, actor.id, actor.type]);
    return res.rows[0].payload;
  } catch (err) {
    throw parseDbError(err);
  }
};

// ─── 3. Refuser une part (elle revient à l'agent d'origine) ───────────────
const rejectRedirectionService = async (redirection_id, actor) => {
  let result;
  try {
    const res = await db.query(`SELECT reject_redirection($1, $2, $3) AS payload`, [redirection_id, actor.id, actor.type]);
    result = res.rows[0].payload;
  } catch (err) {
    throw parseDbError(err);
  }
  staffNotify.redirectionRejected(result);
  return result;
};

// ─── 4. Retirer une part pas encore payée ─────────────────────────────────
const cancelRedirectionService = async (redirection_id, actor) => {
  let result;
  try {
    const res = await db.query(`SELECT cancel_redirection($1, $2, $3) AS payload`, [redirection_id, actor.id, actor.type]);
    result = res.rows[0].payload;
  } catch (err) {
    throw parseDbError(err);
  }
  staffNotify.redirectionCancelled(result);
  return result;
};

// ─── 5. « J'ai payé ma part » ──────────────────────────────────────────────
const payRedirectionService = async (redirection_id, actor) => {
  try {
    const res = await db.query(`SELECT pay_redirection($1, $2, $3) AS payload`, [redirection_id, actor.id, actor.type]);
    return res.rows[0].payload;
  } catch (err) {
    throw parseDbError(err);
  }
};

// ─── 6. Parts reçues par un agent ──────────────────────────────────────────
const getAgentRedirectionsService = async (agent_id, status = null) => {
  const values = [agent_id];
  let filter = "";
  if (status) {
    values.push(status);
    filter = `AND r.status = $2`;
  }

  const result = await db.query(
    `SELECT
       r.*,
       t.tracking_code,
       t.send_amount,
       t.receive_amount,
       t.receiver_phone,
       t.status            AS transaction_status,
       vtd.to_country,
       vtd.to_currency_code,
       vtd.receiver_method,
       fa.name             AS from_agent_name,
       fa.email            AS from_agent_email,
       p.sending_fee_amount,
       p.total_debit_amount
     FROM redirections r
     JOIN transactions t           ON t.id   = r.transaction_id
     JOIN v_transaction_details vtd ON vtd.id = t.id
     JOIN agents fa                ON fa.id  = r.from_agent_id
     LEFT JOIN transaction_payouts p ON p.redirection_id = r.id
     WHERE r.to_agent_id = $1 ${filter}
     ORDER BY r.created_at DESC`,
    values
  );
  return result.rows;
};

// ─── 7. Répartition d'une transaction ─────────────────────────────────────
// Agent : seulement s'il est l'agent d'origine ou qu'une part lui est confiée.
const getTransactionSplitService = async (transactionId, actor) => {
  const id = Number.parseInt(transactionId, 10);
  if (!Number.isInteger(id)) throw fail("Transaction invalide");

  const { rows: [tx] } = await db.query(
    `SELECT t.id, t.tracking_code, t.status, t.send_amount, t.receive_amount,
            t.sending_fee_amount, t.receiver_phone, t.assigned_agent_id,
            a.name  AS origin_agent_name,
            a.email AS origin_agent_email,
            vtd.to_currency_code, vtd.to_currency_symbol, vtd.receiver_method,
            s.parts_count, s.pending_parts, s.accepted_parts, s.paid_parts,
            s.redirected_amount, s.paid_amount, s.origin_paid_amount, s.origin_due_amount
     FROM transactions t
     JOIN v_transaction_details vtd ON vtd.id = t.id
     JOIN v_transaction_split s     ON s.transaction_id = t.id
     LEFT JOIN agents a             ON a.id = t.assigned_agent_id
     WHERE t.id = $1`,
    [id]
  );
  if (!tx) throw fail("Transaction introuvable", 404);

  const { rows: parts } = await db.query(
    `SELECT r.id, r.to_agent_id, ag.name AS to_agent_name, ag.email AS to_agent_email,
            r.redirected_amount AS amount, r.status, r.reason,
            r.created_at, r.processed_at, r.paid_at, r.cancelled_at,
            p.sending_fee_amount, p.total_debit_amount, p.paid_by_type
     FROM redirections r
     JOIN agents ag ON ag.id = r.to_agent_id
     LEFT JOIN transaction_payouts p ON p.redirection_id = r.id
     WHERE r.transaction_id = $1
     ORDER BY r.created_at, r.id`,
    [id]
  );

  const { rows: originPayouts } = await db.query(
    `SELECT amount, sending_fee_amount, total_debit_amount, paid_by_type, paid_at
     FROM transaction_payouts
     WHERE transaction_id = $1 AND redirection_id IS NULL
     ORDER BY paid_at`,
    [id]
  );

  const isAgent = actor.type === "agent";
  if (isAgent && tx.assigned_agent_id !== actor.id && !parts.some((p) => p.to_agent_id === actor.id)) {
    throw fail("Accès non autorisé à cette transaction", 403);
  }

  return {
    transaction: {
      id: tx.id,
      tracking_code: tx.tracking_code,
      status: tx.status,
      send_amount: tx.send_amount,
      receive_amount: tx.receive_amount,
      sending_fee_amount: tx.sending_fee_amount,
      receiver_phone: tx.receiver_phone,
      receiver_method: tx.receiver_method,
      currency_code: tx.to_currency_code,
      currency_symbol: tx.to_currency_symbol,
    },
    summary: {
      parts_count: tx.parts_count,
      pending_parts: tx.pending_parts,
      accepted_parts: tx.accepted_parts,
      paid_parts: tx.paid_parts,
      redirected_amount: tx.redirected_amount,
      paid_amount: tx.paid_amount,
    },
    origin: {
      agent_id: tx.assigned_agent_id,
      name: tx.origin_agent_name,
      email: isAgent ? null : tx.origin_agent_email,
      paid_amount: tx.origin_paid_amount,
      due_amount: tx.origin_due_amount,
      payouts: originPayouts,
    },
    // Un agent voit qui paie quoi, sans les e-mails de ses collègues
    parts: isAgent ? parts.map(({ to_agent_email, ...p }) => p) : parts,
  };
};

module.exports = {
  createRedirectionService,
  acceptRedirectionService,
  rejectRedirectionService,
  cancelRedirectionService,
  payRedirectionService,
  getAgentRedirectionsService,
  getTransactionSplitService,
};
