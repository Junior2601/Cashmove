// models/balanceMovement.model.js — historique des mouvements de soldes (migration 010)
const db = require("../config/db");

// Types de mouvement regroupés pour le filtre « type »
const TYPE_FILTERS = {
  in: "m.amount > 0",
  out: "m.amount < 0",
  tx_in: "m.kind = 'tx_in'",
  tx_out: "m.kind = 'tx_out'",
  admin: "m.kind IN ('credit', 'debit', 'adjust', 'initial', 'removed', 'other')",
};

// filters : { agent_id, currency_id, balance_id, type, search, from, to }
const buildWhere = (filters) => {
  const values = [];
  const where = [];
  const param = (v) => {
    values.push(v);
    return `$${values.length}`;
  };

  if (filters.agent_id) where.push(`m.agent_id = ${param(filters.agent_id)}`);
  if (filters.currency_id) where.push(`m.currency_id = ${param(filters.currency_id)}`);
  if (filters.balance_id) where.push(`m.balance_id = ${param(filters.balance_id)}`);
  if (filters.type && TYPE_FILTERS[filters.type]) where.push(TYPE_FILTERS[filters.type]);
  if (filters.search) where.push(`t.tracking_code ILIKE ${param(`%${filters.search}%`)}`);
  // Dates du jour au sens de la base (fuseau Africa/Nairobi), bornes incluses
  if (filters.from) where.push(`m.created_at >= ${param(filters.from)}::date`);
  if (filters.to) where.push(`m.created_at < ${param(filters.to)}::date + 1`);

  return { values, whereSQL: where.length ? `WHERE ${where.join(" AND ")}` : "" };
};

const FROM = `
  FROM balance_movements m
  JOIN agents a          ON a.id = m.agent_id
  JOIN currencies c      ON c.id = m.currency_id
  LEFT JOIN transactions t ON t.id = m.transaction_id`;

const BalanceMovementModel = {
  TYPE_FILTERS,

  list: async (filters, page, limit) => {
    const { values, whereSQL } = buildWhere(filters);
    const n = values.length;
    // Le résumé couvre toutes les devises (une carte par devise côté écran),
    // avec les autres filtres : on n'y applique pas le filtre devise
    const all = buildWhere({ ...filters, currency_id: null });

    const [rows, count, summary] = await Promise.all([
      db.query(
        `SELECT m.id, m.created_at, m.kind, m.amount, m.balance_before, m.balance_after,
                m.description, m.is_backfill, m.actor_type,
                m.balance_id, m.agent_id, a.name AS agent_name,
                m.currency_id, c.code AS currency_code, c.symbol AS currency_symbol,
                m.transaction_id, t.tracking_code, m.redirection_id
         ${FROM}
         ${whereSQL}
         ORDER BY m.created_at DESC, m.id DESC
         LIMIT $${n + 1} OFFSET $${n + 2}`,
        [...values, limit, (page - 1) * limit]
      ),
      db.query(`SELECT COUNT(*)::INT AS total ${FROM} ${whereSQL}`, values),
      // Entrées / sorties de la sélection, par devise (jamais additionnées entre devises)
      db.query(
        `SELECT c.code AS currency_code, c.symbol AS currency_symbol,
                COALESCE(SUM(m.amount) FILTER (WHERE m.amount > 0), 0)  AS total_in,
                COALESCE(-SUM(m.amount) FILTER (WHERE m.amount < 0), 0) AS total_out,
                COUNT(*)::INT AS count
         ${FROM}
         ${all.whereSQL}
         GROUP BY c.code, c.symbol
         ORDER BY c.code`,
        all.values
      ),
    ]);

    return { rows: rows.rows, total: count.rows[0].total, summary: summary.rows };
  },

  // Soldes actuels, toutes devises : ceux d'un agent, ou le total par devise de tous les agents
  currentBalances: async ({ agent_id }) => {
    const values = [];
    const where = ["b.deleted_at IS NULL", "a.deleted_at IS NULL"];
    if (agent_id) {
      values.push(agent_id);
      where.push(`b.agent_id = $${values.length}`);
    }
    const { rows } = await db.query(
      `SELECT c.id AS currency_id, c.code AS currency_code, c.symbol AS currency_symbol,
              SUM(b.amount) AS amount, COUNT(*)::INT AS balances_count
       FROM balances b
       JOIN agents a     ON a.id = b.agent_id
       JOIN currencies c ON c.id = b.currency_id
       WHERE ${where.join(" AND ")}
       GROUP BY c.id, c.code, c.symbol
       ORDER BY c.code`,
      values
    );
    return rows;
  },
};

module.exports = BalanceMovementModel;
