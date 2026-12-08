// services/wrapped.service.js — « Mon année MoveCash » : le récap annuel d'un agent
//
// Tout est calculé à la volée sur l'année civile (dates de la base, fuseau
// Africa/Nairobi) à partir des transactions EFFECTUÉES dont l'agent est l'agent
// d'origine. Volumes convertis en RUB au taux interne (rub_value), comme la page
// Profits. Aucune donnée d'un autre agent n'est renvoyée, seulement son rang.
const db = require("../config/db");

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const num = (v) => (v === null || v === undefined ? null : Number(v));

// Année par défaut : l'année en cours, sauf en janvier (récap de l'année écoulée)
const defaultYear = async () => {
  const { rows } = await db.query(
    `SELECT EXTRACT(YEAR FROM CURRENT_DATE)::INT AS y, EXTRACT(MONTH FROM CURRENT_DATE)::INT AS m`
  );
  return rows[0].m === 1 ? rows[0].y - 1 : rows[0].y;
};

const resolveYear = async (raw) => {
  if (raw === undefined || raw === null || raw === "") return defaultYear();
  const y = Number.parseInt(raw, 10);
  const current = (await db.query(`SELECT EXTRACT(YEAR FROM CURRENT_DATE)::INT AS y`)).rows[0].y;
  if (!Number.isInteger(y) || y < 2020 || y > current) throw fail("Année invalide");
  return y;
};

// Transactions effectuées de l'agent sur l'année ($1 agent, $2 début, $3 fin exclue)
const TX = `
  WITH tx AS (
    SELECT t.id, t.send_amount, t.receive_amount, t.sender_phone, t.completed_at,
           cf.name AS from_country, ct.name AS to_country,
           cf.currency_id AS from_cur, ct.currency_id AS to_cur,
           sm.method AS sender_method, rm.method AS receiver_method
    FROM transactions t
    JOIN countries cf       ON cf.id = t.from_country_id
    JOIN countries ct       ON ct.id = t.to_country_id
    JOIN payment_methods sm ON sm.id = t.sender_method_id
    JOIN payment_methods rm ON rm.id = t.receiver_method_id
    WHERE t.status = 'effectuee'
      AND t.assigned_agent_id = $1
      AND t.completed_at >= $2::date AND t.completed_at < $3::date
  )`;

// Délai entre le paiement du client (statut « validee ») et la transaction effectuée
const DELAYS = `
  SELECT t.assigned_agent_id AS agent_id,
         EXTRACT(EPOCH FROM (e2.created_at - e1.created_at)) AS secs
  FROM transactions t
  JOIN LATERAL (SELECT created_at FROM transaction_events
                WHERE transaction_id = t.id AND to_status = 'validee'
                ORDER BY created_at DESC LIMIT 1) e1 ON true
  JOIN LATERAL (SELECT created_at FROM transaction_events
                WHERE transaction_id = t.id AND to_status = 'effectuee'
                ORDER BY created_at LIMIT 1) e2 ON true
  WHERE t.status = 'effectuee'
    AND t.completed_at >= $1::date AND t.completed_at < $2::date`;

const MIN_TIMED = 5; // transactions chronométrées nécessaires pour parler de rapidité

const getAgentWrapped = async (agentId, rawYear) => {
  const id = Number.parseInt(agentId, 10);
  if (!Number.isInteger(id)) throw fail("Agent invalide");
  const year = await resolveYear(rawYear);
  const from = `${year}-01-01`;
  const to = `${year + 1}-01-01`;
  const p = [id, from, to];

  const { rows: [agent] } = await db.query(
    `SELECT a.id, a.name, a.created_at, c.name AS country
     FROM agents a LEFT JOIN countries c ON c.id = a.country_id
     WHERE a.id = $1 AND a.deleted_at IS NULL`,
    [id]
  );
  if (!agent) throw fail("Agent introuvable", 404);

  const q = (sql, params = p) => db.query(sql, params).then((r) => r.rows);

  const [
    [totals], sent, paid, [corridor], [method], months, [recordDay], [peakHour],
    [biggest], ranks, delays, commissions, [team], [today],
  ] = await Promise.all([
    q(`${TX}
       SELECT COUNT(*)::INT AS transactions,
              COUNT(DISTINCT completed_at::date)::INT AS active_days,
              COUNT(DISTINCT sender_phone)::INT AS clients,
              MIN(completed_at) AS first_at, MAX(completed_at) AS last_at,
              COALESCE(SUM(rub_value(send_amount, from_cur)), 0) AS volume_rub
       FROM tx`),
    q(`${TX}
       SELECT c.code, c.symbol, SUM(tx.send_amount) AS amount, SUM(rub_value(tx.send_amount, tx.from_cur)) AS rub
       FROM tx JOIN currencies c ON c.id = tx.from_cur
       GROUP BY c.code, c.symbol ORDER BY rub DESC NULLS LAST`),
    q(`${TX}
       SELECT c.code, c.symbol, SUM(tx.receive_amount) AS amount, SUM(rub_value(tx.receive_amount, tx.to_cur)) AS rub
       FROM tx JOIN currencies c ON c.id = tx.to_cur
       GROUP BY c.code, c.symbol ORDER BY rub DESC NULLS LAST`),
    q(`${TX}
       SELECT from_country, to_country, COUNT(*)::INT AS count
       FROM tx GROUP BY 1, 2 ORDER BY count DESC, 1, 2 LIMIT 1`),
    q(`${TX}
       SELECT sender_method AS name, from_country AS country, COUNT(*)::INT AS count
       FROM tx GROUP BY 1, 2 ORDER BY count DESC, 1 LIMIT 1`),
    q(`${TX}
       SELECT EXTRACT(MONTH FROM completed_at)::INT AS month, COUNT(*)::INT AS count
       FROM tx GROUP BY 1 ORDER BY 1`),
    q(`${TX}
       SELECT completed_at::date::TEXT AS date, COUNT(*)::INT AS count
       FROM tx GROUP BY 1 ORDER BY count DESC, 1 LIMIT 1`),
    q(`${TX}
       SELECT EXTRACT(HOUR FROM completed_at)::INT AS hour, COUNT(*)::INT AS count
       FROM tx GROUP BY 1 ORDER BY count DESC, 1 LIMIT 1`),
    q(`${TX}
       SELECT tx.send_amount AS amount, c.code, c.symbol, tx.to_country, tx.completed_at::date::TEXT AS date
       FROM tx JOIN currencies c ON c.id = tx.from_cur
       ORDER BY rub_value(tx.send_amount, tx.from_cur) DESC NULLS LAST, tx.send_amount DESC LIMIT 1`),
    // Rang : transactions effectuées par agent sur l'année (identifiants seulement)
    q(`SELECT assigned_agent_id AS agent_id, COUNT(*)::INT AS count
       FROM transactions
       WHERE status = 'effectuee' AND assigned_agent_id IS NOT NULL
         AND completed_at >= $1::date AND completed_at < $2::date
       GROUP BY 1`, [from, to]),
    // Rapidité : délai médian par agent (pour situer l'agent parmi les autres)
    q(`SELECT agent_id, COUNT(*)::INT AS timed,
              percentile_cont(0.5) WITHIN GROUP (ORDER BY secs) AS median_secs
       FROM (${DELAYS}) d
       WHERE secs >= 0 AND secs < 3 * 86400
       GROUP BY agent_id`, [from, to]),
    q(`SELECT c.code, c.symbol, SUM(g.gain_amount) AS amount, SUM(rub_value(g.gain_amount, g.currency_id)) AS rub
       FROM gains g JOIN currencies c ON c.id = g.currency_id
       WHERE g.agent_id = $1 AND g.created_at >= $2::date AND g.created_at < $3::date
       GROUP BY c.code, c.symbol ORDER BY rub DESC NULLS LAST`),
    // Esprit d'équipe : parts payées pour des collègues / parts confiées à d'autres
    q(`SELECT
         COUNT(*) FILTER (WHERE to_agent_id = $1)::INT   AS parts_paid,
         COUNT(*) FILTER (WHERE from_agent_id = $1)::INT AS parts_shared
       FROM redirections
       WHERE status = 'paid' AND ($1 IN (to_agent_id, from_agent_id))
         AND COALESCE(paid_at, processed_at, created_at) >= $2::date
         AND COALESCE(paid_at, processed_at, created_at) < $3::date`),
    q(`SELECT LEAST(CURRENT_DATE, $1::date - 1)::TEXT AS d`, [to]),
  ]);

  const count = totals.transactions;

  // Rang parmi les agents qui ont effectué au moins une transaction
  const sorted = ranks.map((r) => r.count).sort((a, b) => b - a);
  const position = count > 0 ? sorted.findIndex((c) => c <= count) + 1 : null;
  const rank = count > 0
    ? { position, of: sorted.length, top_pct: Math.max(1, Math.ceil((position / sorted.length) * 100)) }
    : null;

  // Rapidité, comparée aux agents assez chronométrés
  const timedAgents = delays.filter((d) => d.timed >= MIN_TIMED);
  const mine = timedAgents.find((d) => d.agent_id === id);
  const speed = mine
    ? {
        median_minutes: Math.max(1, Math.round(num(mine.median_secs) / 60)),
        timed: mine.timed,
        faster_than_pct: timedAgents.length > 1
          ? Math.round((timedAgents.filter((d) => num(d.median_secs) > num(mine.median_secs)).length / (timedAgents.length - 1)) * 100)
          : null,
      }
    : null;

  // Mois par mois (12 valeurs) et meilleur mois
  const byMonth = Array(12).fill(0);
  for (const m of months) byMonth[m.month - 1] = m.count;
  const bestMonth = count > 0 ? byMonth.indexOf(Math.max(...byMonth)) + 1 : null;

  // Régularité : jours actifs depuis la première transaction de l'année
  const spanDays = totals.first_at
    ? Math.max(1, Math.round((new Date(`${today.d}T12:00:00`) - new Date(`${String(totals.first_at).slice(0, 10)}T12:00:00`)) / 86400000) + 1)
    : 0;

  const shape = (rows) => rows.map((r) => ({ code: r.code, symbol: r.symbol, amount: num(r.amount), rub: num(r.rub) }));
  const commissionRows = shape(commissions);

  const wrapped = {
    year,
    agent: { id: agent.id, name: agent.name, country: agent.country, since: agent.created_at },
    period: { from, to: today.d, first_at: totals.first_at, last_at: totals.last_at, span_days: spanDays },
    totals: {
      transactions: count,
      active_days: totals.active_days,
      clients: totals.clients,
      volume_rub: num(totals.volume_rub),
      per_active_day: totals.active_days ? Math.round((count / totals.active_days) * 10) / 10 : 0,
    },
    sent: shape(sent),
    paid: shape(paid),
    corridor: corridor ? { ...corridor, share: Math.round((corridor.count / count) * 100) } : null,
    method: method ? { ...method, share: Math.round((method.count / count) * 100) } : null,
    months: byMonth,
    best_month: bestMonth ? { month: bestMonth, count: byMonth[bestMonth - 1] } : null,
    record_day: recordDay || null,
    peak_hour: peakHour ? { ...peakHour, share: Math.round((peakHour.count / count) * 100) } : null,
    biggest: biggest ? { ...biggest, amount: num(biggest.amount) } : null,
    rank,
    speed,
    commissions: {
      total_rub: commissionRows.reduce((t, r) => t + (r.rub || 0), 0),
      by_currency: commissionRows,
    },
    team: team || { parts_paid: 0, parts_shared: 0 },
  };
  wrapped.persona = personaOf(wrapped);
  return wrapped;
};

// Le « profil de l'année » : un seul trait marquant, du plus rare au plus courant
const personaOf = (w) => {
  const t = w.totals;
  if (t.transactions === 0) {
    return { key: "debut", title: "Tout commence", text: "Votre première transaction de l'année vous attend. Belle route avec MoveCash !" };
  }
  // « Éclair » : vraiment rapide (≤ 30 min) ET plus rapide que la plupart des agents
  if (w.speed && w.speed.median_minutes <= 30 && w.speed.faster_than_pct !== null && w.speed.faster_than_pct >= 70) {
    return { key: "eclair", title: "L'Éclair", text: `Vos clients n'attendent pas : vous traitez plus vite que ${w.speed.faster_than_pct} % des agents.` };
  }
  if (w.rank && w.rank.position === 1 && w.rank.of > 1) {
    return { key: "pilier", title: "Le Pilier", text: "Personne n'a effectué plus de transactions que vous cette année." };
  }
  if (w.team.parts_paid + w.team.parts_shared >= 5) {
    return { key: "equipe", title: "Esprit d'équipe", text: `${w.team.parts_paid + w.team.parts_shared} parts de transactions partagées avec vos collègues.` };
  }
  if (w.period.span_days >= 14 && t.active_days / w.period.span_days >= 0.5) {
    return { key: "marathon", title: "Marathon", text: `Présence remarquable : ${t.active_days} jours d'activité depuis votre première transaction de l'année.` };
  }
  if (w.peak_hour && (w.peak_hour.hour >= 21 || w.peak_hour.hour < 5)) {
    return { key: "nuit", title: "Oiseau de nuit", text: `C'est vers ${w.peak_hour.hour} h que votre activité bat son plein.` };
  }
  if (w.peak_hour && w.peak_hour.hour < 9) {
    return { key: "matin", title: "Lève-tôt", text: `Dès ${w.peak_hour.hour} h, vos clients sont servis.` };
  }
  return { key: "fidele", title: "Fidèle au poste", text: `${t.transactions} transactions effectuées : vos clients peuvent compter sur vous.` };
};

// Liste des agents pour le personnel, avec leur nombre de transactions de l'année
const listAgentsWrapped = async (rawYear) => {
  const year = await resolveYear(rawYear);
  const { rows } = await db.query(
    `SELECT a.id, a.name, a.is_active, c.name AS country,
            COUNT(t.id)::INT AS transactions
     FROM agents a
     LEFT JOIN countries c ON c.id = a.country_id
     LEFT JOIN transactions t
            ON t.assigned_agent_id = a.id AND t.status = 'effectuee'
           AND t.completed_at >= $1::date AND t.completed_at < $2::date
     WHERE a.deleted_at IS NULL
     GROUP BY a.id, a.name, a.is_active, c.name
     ORDER BY transactions DESC, a.name`,
    [`${year}-01-01`, `${year + 1}-01-01`]
  );
  return { year, agents: rows };
};

module.exports = { getAgentWrapped, listAgentsWrapped };
