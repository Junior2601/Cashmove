// models/transaction.model.js
const db = require("../config/db");
const History = require("./history.model");

const Transaction = {
  // CORRECTION : accepte un client optionnel pour s'exécuter dans une transaction existante
  create: async (data, client = null) => {
    const ownClient = !client;
    if (ownClient) client = await db.getClient();

    try {
      if (ownClient) await client.query("BEGIN");

      const query = `
        INSERT INTO transactions (
          tracking_code,
          from_country_id,
          to_country_id,
          sender_phone,
          receiver_phone,
          sender_method_id,
          receiver_method_id,
          send_amount,
          receive_amount,
          rate_applied,
          commission_applied,
          assigned_agent_id,
          authorized_number_id,
          expires_at
        )
        VALUES (
          generate_tracking_code(),
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,
          NOW() + INTERVAL '5 minutes'
        )
        RETURNING *
      `;

      const values = [
        data.from_country_id,
        data.to_country_id,
        data.sender_phone,
        data.receiver_phone,
        data.sender_method_id,
        data.receiver_method_id,
        data.send_amount,
        data.receive_amount,
        data.rate_applied,
        data.commission_applied,
        data.assigned_agent_id,
        data.authorized_number_id,
      ];

      const result = await client.query(query, values);
      const transaction = result.rows[0];

      // Passe le même client pour éviter un deadlock sur la row transactions
      await History.create(
        {
          action_type: "transaction_created",
          actor_type: "client",
          actor_id: null,
          entity_type: "transaction",
          entity_id: transaction.id,
          description: `Transaction créée avec code ${transaction.tracking_code}`,
          metadata: JSON.stringify({ transaction_id: transaction.id, amount: transaction.send_amount }),
        },
        client
      );

      if (ownClient) await client.query("COMMIT");
      return transaction;

    } catch (error) {
      if (ownClient) await client.query("ROLLBACK");
      throw error;
    } finally {
      if (ownClient) client.release();
    }
  },

  findById: async (id, forUpdate = false) => {
    const query = forUpdate
      ? `SELECT * FROM transactions WHERE id = $1 FOR UPDATE`
      : `SELECT * FROM transactions WHERE id = $1`;
    const result = await db.query(query, [id]);
    return result.rows[0];
  },

  findDetailedById: async (id) => {
    const query = `
      SELECT 
        t.*,
        t.client_validated,
        c_from.name as from_country_name,
        c_from.currency_id as from_currency_id,
        curr_from.code as from_currency_code,
        curr_from.symbol as from_currency_symbol,
        c_to.name as to_country_name,
        c_to.currency_id as to_currency_id,
        curr_to.code as to_currency_code,
        curr_to.symbol as to_currency_symbol,
        sm.method as sender_method_name,
        rm.method as receiver_method_name,
        a.name as agent_name,
        a.email as agent_email,
        an.number as authorized_number,
        CASE 
          WHEN t.processed_by_type = 'agent' THEN ag.name
          WHEN t.processed_by_type = 'admin' THEN adm.name
          WHEN t.processed_by_type = 'semi-admin' THEN sa.name
          ELSE NULL
        END as processed_by_name
      FROM transactions t
      LEFT JOIN countries c_from ON c_from.id = t.from_country_id
      LEFT JOIN countries c_to ON c_to.id = t.to_country_id
      LEFT JOIN currencies curr_from ON curr_from.id = c_from.currency_id
      LEFT JOIN currencies curr_to ON curr_to.id = c_to.currency_id
      LEFT JOIN payment_methods sm ON sm.id = t.sender_method_id
      LEFT JOIN payment_methods rm ON rm.id = t.receiver_method_id
      LEFT JOIN agents a ON a.id = t.assigned_agent_id
      LEFT JOIN authorized_numbers an ON an.id = t.authorized_number_id
      LEFT JOIN agents ag ON ag.id = t.processed_by_id AND t.processed_by_type = 'agent'
      LEFT JOIN admins adm ON adm.id = t.processed_by_id AND t.processed_by_type = 'admin'
      LEFT JOIN semi_admins sa ON sa.id = t.processed_by_id AND t.processed_by_type = 'semi-admin'
      WHERE t.id = $1
    `;

    const result = await db.query(query, [id]);
    return result.rows[0];
  },

  findByTrackingCode: async (code) => {
    const result = await db.query(
      `SELECT * FROM v_transaction_details WHERE tracking_code = $1`,
      [code]
    );
    return result.rows[0];
  },

  findByAgentId: async (agentId, filters = {}, page = 1, limit = 10) => {
  const offset = (page - 1) * limit;

  // Paramètres dynamiques : $1 = agentId, puis filtres optionnels
  const values = [agentId];
  let paramIndex = 2;

  const filterClauses = [];
  if (filters.status) {
    filterClauses.push(`AND t.status = $${paramIndex}`);
    values.push(filters.status);
    paramIndex++;
  }
  if (filters.from_date) {
    filterClauses.push(`AND t.created_at >= $${paramIndex}`);
    values.push(filters.from_date);
    paramIndex++;
  }
  if (filters.to_date) {
    filterClauses.push(`AND t.created_at <= $${paramIndex}`);
    values.push(filters.to_date);
    paramIndex++;
  }

  const filterSQL = filterClauses.join(" ");

  // ── Requête principale ────────────────────────────────────────────────────
  // Multi-redirection (migration 009) : le montant à verser peut être réparti
  // entre plusieurs agents. L'agent voit :
  //   A) les transactions dont il est l'agent d'origine (assigned_agent_id),
  //      avec la répartition (v_transaction_split : reste à payer, parts…) ;
  //   B) celles dont une part lui est confiée (my_part_*) ;
  //   C) ancien modèle : celles qu'il a redirigées entièrement → « Redirigé ».
  const baseQuery = `
    SELECT
      vtd.*,
      (t.assigned_agent_id = $1)            AS is_origin,
      s.parts_count, s.pending_parts, s.accepted_parts, s.paid_parts,
      s.redirected_amount, s.paid_amount, s.origin_paid_amount, s.origin_due_amount,
      mp.id                                 AS my_part_id,
      mp.status                             AS my_part_status,
      mp.redirected_amount                  AS my_part_amount,
      mp.reason                             AS my_part_reason,
      (t.assigned_agent_id <> $1 AND mp.id IS NULL) AS is_redirected_away
    FROM transactions t
    JOIN v_transaction_details vtd ON vtd.id = t.id
    JOIN v_transaction_split s     ON s.transaction_id = t.id

    -- Part confiée à cet agent
    LEFT JOIN LATERAL (
      SELECT r.id, r.status, r.redirected_amount, r.reason
      FROM redirections r
      WHERE r.transaction_id = t.id
        AND r.to_agent_id    = $1
        AND r.status         IN ('pending', 'accepted', 'paid')
      ORDER BY r.created_at DESC
      LIMIT 1
    ) mp ON true

    WHERE (
      t.assigned_agent_id = $1
      OR mp.id IS NOT NULL
      OR EXISTS (SELECT 1 FROM redirections r2 WHERE r2.transaction_id = t.id AND r2.from_agent_id = $1)
    )
    ${filterSQL}
  `;

  const countResult = await db.query(
    `SELECT COUNT(*) AS total FROM (${baseQuery}) sub`,
    values
  );
  const total = parseInt(countResult.rows[0].total, 10);

  const dataResult = await db.query(
    `SELECT * FROM (${baseQuery}) sub
     ORDER BY created_at DESC
     LIMIT $${paramIndex} OFFSET $${paramIndex + 1}`,
    [...values, limit, offset]
  );

  return {
    rows: dataResult.rows,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit),
  };
  },

  findAll: async (filters = {}, page = 1, limit = 10) => {
  const offset = (page - 1) * limit;
  const filterValues = []; // uniquement pour les filtres
  const where = [];
  const param = (value) => {
    filterValues.push(value);
    return `$${filterValues.length}`;
  };

  if (filters.status) where.push(`v.status = ${param(filters.status)}`);

  if (filters.agent_id) {
    // Agent d'origine, ou agent à qui une part est confiée (multi-redirection)
    const p = param(filters.agent_id);
    where.push(`(v.agent_id = ${p} OR EXISTS (
      SELECT 1 FROM redirections r
      WHERE r.transaction_id = v.id AND r.to_agent_id = ${p}
        AND r.status IN ('pending', 'accepted', 'paid')))`);
  }

  if (filters.from_date) where.push(`v.created_at >= ${param(filters.from_date)}`);
  if (filters.to_date) where.push(`v.created_at <= ${param(filters.to_date)}`);

  const whereSQL = where.length ? `WHERE ${where.join(" AND ")}` : "";

  // Requête de comptage avec uniquement les filtres
  const countResult = await db.query(`SELECT COUNT(*) AS total FROM v_transaction_details v ${whereSQL}`, filterValues);
  const total = parseInt(countResult.rows[0].total, 10);

  // Données + répartition du paiement (parts redirigées, reste de l'agent d'origine)
  const n = filterValues.length;
  const dataResult = await db.query(
    `SELECT v.*,
            s.parts_count, s.pending_parts, s.accepted_parts, s.paid_parts,
            s.redirected_amount, s.paid_amount, s.origin_paid_amount, s.origin_due_amount
     FROM v_transaction_details v
     JOIN v_transaction_split s ON s.transaction_id = v.id
     ${whereSQL}
     ORDER BY v.created_at DESC
     LIMIT $${n + 1} OFFSET $${n + 2}`,
    [...filterValues, limit, offset]
  );

  return {
    rows: dataResult.rows,
    total,
    page,
    limit,
    totalPages: Math.ceil(total / limit)
  };
  },

  validateByClient: async (id) => {
    let result;
    try {
      const res = await db.query(
        `SELECT validate_transaction_by_client($1) AS result`,
        [id]
      );
      result = res.rows[0].result;
    } catch (error) {
      const msg = error.message || "";
      if (msg.includes("TRANSACTION_EXPIRED"))
        throw new Error("Transaction expirée ou déjà validée");
      if (msg.includes("TRANSACTION_NOT_FOUND"))
        throw new Error("Transaction introuvable");
      if (msg.includes("LOCK_CONFLICT"))
        throw new Error("Transaction en cours de traitement, réessayez dans quelques secondes");
      throw error;
    }
    return result;
  },

  complete: async (id, actor) => {
    const client = await db.getClient();

    try {
      await client.query("BEGIN");

      const transaction = await client.query(
        `SELECT * FROM transactions WHERE id = $1 AND status = 'validee' FOR UPDATE`,
        [id]
      );

      if (transaction.rows.length === 0) {
        throw new Error("Transaction non disponible pour traitement");
      }

      if (actor.type === "agent") {
        const tx = transaction.rows[0];
        if (tx.assigned_agent_id !== actor.id) {
          throw new Error("Vous n'êtes pas autorisé à traiter cette transaction");
        }
      }

      const result = await client.query(
        `UPDATE transactions
         SET status = 'effectuee',
             processed_by_type = $1,
             processed_by_id = $2,
             completed_at = NOW(),
             updated_at = NOW()
         WHERE id = $3
         RETURNING *`,
        [actor.type, actor.id, id]
      );

      await History.create(
        {
          action_type: "transaction_completed",
          actor_type: actor.type,
          actor_id: actor.id,
          entity_type: "transaction",
          entity_id: id,
          description: `Transaction finalisée par ${actor.type}`,
          metadata: JSON.stringify({ transaction_id: id, actor_type: actor.type }),
        },
        client
      );

      await client.query("COMMIT");
      return result.rows[0];

    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },

  cancel: async (id, actor, reason) => {
    const client = await db.getClient();

    try {
      await client.query("BEGIN");

      const transaction = await client.query(
        `SELECT * FROM transactions WHERE id = $1 AND status IN ('en_attente', 'validee') FOR UPDATE`,
        [id]
      );

      if (transaction.rows.length === 0) {
        throw new Error("Transaction non annulable");
      }

      // Multi-redirection : une part déjà versée au bénéficiaire rend l'annulation impossible
      const paid = await client.query(
        `SELECT 1 FROM transaction_payouts WHERE transaction_id = $1 LIMIT 1`,
        [id]
      );
      if (paid.rows.length > 0) {
        throw new Error("Une partie du montant a déjà été versée au bénéficiaire : la transaction ne peut plus être annulée");
      }

      const result = await client.query(
        `UPDATE transactions
         SET status = 'annulee',
             cancelled_at = NOW(),
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [id]
      );

      // Les parts redirigées pas encore payées tombent avec la transaction
      await client.query(
        `UPDATE redirections
         SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
         WHERE transaction_id = $1 AND status IN ('pending', 'accepted')`,
        [id]
      );

      await History.create(
        {
          action_type: "transaction_cancelled",
          actor_type: actor.type,
          actor_id: actor.id,
          entity_type: "transaction",
          entity_id: id,
          description: `Transaction annulée par ${actor.type}: ${reason || "Pas de raison"}`,
          metadata: JSON.stringify({ transaction_id: id, reason }),
        },
        client
      );

      await client.query("COMMIT");
      return result.rows[0];

    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  },

  expirePending: async () => {
    // UPDATE atomique — pas besoin de transaction explicite pour un seul UPDATE
    const result = await db.query(`
      UPDATE transactions
      SET status = 'expiree',
          updated_at = NOW()
      WHERE status = 'en_attente'
        AND client_validated = false
        AND expires_at IS NOT NULL
        AND expires_at < NOW()
      RETURNING id, tracking_code
    `);

    // Historique en batch — une seule requête au lieu de N appels séquentiels
    if (result.rows.length > 0) {
      const values = result.rows.map((tx, i) => 
        `('transaction_expired', 'system', NULL, 'transaction', ${tx.id}, 
          'Transaction expirée automatiquement', 
          '{"transaction_id": ${tx.id}, "tracking_code": "${tx.tracking_code}"}'::jsonb)`
      ).join(', ');

      await db.query(`
        INSERT INTO history (action_type, actor_type, actor_id, entity_type, entity_id, description, metadata)
        VALUES ${values}
      `).catch(e => console.error('History insert error (non-bloquant):', e.message));
    }

    return result.rows;
  },

  getStats: async () => {
    const query = `
      SELECT 
        COUNT(*) as total_transactions,
        COALESCE(SUM(send_amount), 0) as total_send_amount,
        COALESCE(SUM(receive_amount), 0) as total_receive_amount,
        COUNT(*) FILTER (WHERE status = 'en_attente') as pending_count,
        COUNT(*) FILTER (WHERE status = 'validee') as validated_count,
        COUNT(*) FILTER (WHERE status = 'effectuee') as completed_count,
        COUNT(*) FILTER (WHERE status = 'annulee') as cancelled_count,
        COUNT(*) FILTER (WHERE status = 'expiree') as expired_count
      FROM transactions
    `;
    const result = await db.query(query);
    return result.rows[0];
  },

  // Volumes des transactions effectuées, par devise — jamais additionnés entre devises.
  // Envoyé : devise du pays d'envoi ; reçu : devise du pays de réception.
  // agentId : seulement les transactions de cet agent (sinon toutes).
  getVolumesByCurrency: async (agentId = null) => {
    const params = agentId ? [agentId] : [];
    const where = `t.status = 'effectuee'${agentId ? " AND t.assigned_agent_id = $1" : ""}`;
    const { rows } = await db.query(
      `SELECT 'sent' AS kind, c.code, c.symbol, SUM(t.send_amount) AS amount, COUNT(*) AS count
       FROM transactions t
       JOIN countries co ON co.id = t.from_country_id
       JOIN currencies c ON c.id = co.currency_id
       WHERE ${where}
       GROUP BY c.code, c.symbol
       UNION ALL
       SELECT 'received', c.code, c.symbol, SUM(t.receive_amount), COUNT(*)
       FROM transactions t
       JOIN countries co ON co.id = t.to_country_id
       JOIN currencies c ON c.id = co.currency_id
       WHERE ${where}
       GROUP BY c.code, c.symbol
       ORDER BY 1, 2`,
      params
    );
    const pick = (kind) =>
      rows
        .filter((r) => r.kind === kind)
        .map((r) => ({ code: r.code, symbol: r.symbol, amount: parseFloat(r.amount), count: parseInt(r.count, 10) }));
    return { sent: pick("sent"), received: pick("received") };
  },

  getChartData: async (period, fromDate, toDate) => {
    let groupByExpr, intervalUnit;
    
    switch (period) {
      case 'day':
        groupByExpr = "to_char(created_at, 'YYYY-MM-DD HH24:00:00')";
        intervalUnit = 'hour';
        break;
      case 'week':
        groupByExpr = "to_char(created_at, 'YYYY-MM-DD')";
        intervalUnit = 'day';
        break;
      case 'month':
        groupByExpr = "to_char(created_at, 'YYYY-MM-DD')";
        intervalUnit = 'day';
        break;
      default:
        groupByExpr = "to_char(created_at, 'YYYY-MM-DD')";
        intervalUnit = 'day';
    }

    // Generate series of timestamps from fromDate to toDate
    const query = `
      WITH date_range AS (
        SELECT generate_series(
          $1::timestamp,
          $2::timestamp,
          '1 ${intervalUnit}'::interval
        ) as point
      )
      SELECT 
        to_char(dr.point, 'YYYY-MM-DD HH24:MI:SS') as period,
        COALESCE(COUNT(t.id), 0) as count,
        COALESCE(SUM(t.send_amount), 0) as total_amount
      FROM date_range dr
      LEFT JOIN transactions t ON t.created_at >= dr.point
                              AND t.created_at < dr.point + ('1 ${intervalUnit}'::interval)
      GROUP BY dr.point
      ORDER BY dr.point
    `;
    
    const result = await db.query(query, [fromDate, toDate]);
    return result.rows;
  },

  getRecentTransactions: async (limit = 5) => {
    const query = `
      SELECT * FROM v_transaction_details
      ORDER BY created_at DESC
      LIMIT $1
    `;
    const result = await db.query(query, [limit]);
    return result.rows;
  },

  getTransactionsForExport: async (fromDate, toDate) => {
    const query = `
      SELECT * FROM v_transaction_details
      WHERE created_at BETWEEN $1 AND $2
      ORDER BY created_at DESC
    `;
    const result = await db.query(query, [fromDate, toDate]);
    return result.rows;
  },

  getStatusCounts: async () => {
    const query = `
      SELECT
        COUNT(*) FILTER (WHERE status = 'en_attente') AS pending,
        COUNT(*) FILTER (WHERE status = 'effectuee') AS completed,
        COUNT(*) FILTER (WHERE status = 'annulee') AS cancelled
      FROM transactions
    `;
    const result = await db.query(query);
    return result.rows[0];
  },

  getStatsByAgentId: async (agentId) => {
    const query = `
      SELECT
        COUNT(*) FILTER (WHERE status = 'validee')   AS validated_count,
        COUNT(*) FILTER (WHERE status = 'effectuee') AS completed_count,
        COUNT(*) FILTER (WHERE status = 'annulee')   AS cancelled_count,
        COALESCE(SUM(send_amount) FILTER (WHERE status = 'effectuee'), 0) AS total_send_amount,
        COALESCE(SUM(receive_amount) FILTER (WHERE status = 'effectuee'), 0) AS total_receive_amount
      FROM transactions
      WHERE assigned_agent_id = $1
    `;
    const result = await db.query(query, [agentId]);
    return result.rows[0];
  },

  getSemiAdminCompletedPercentage: async (semiAdminId) => {
    const query = `
      SELECT
        ROUND(
          100.0 * COUNT(*) FILTER (WHERE processed_by_id = $1 AND processed_by_type = 'semi-admin') / 
          NULLIF(COUNT(*) FILTER (WHERE status = 'effectuee'), 0),
          2
        ) AS percentage
      FROM transactions
      WHERE status = 'effectuee'
    `;
    const result = await db.query(query, [semiAdminId]);
    return parseFloat(result.rows[0].percentage) || 0;
  },

  
};

module.exports = Transaction;
