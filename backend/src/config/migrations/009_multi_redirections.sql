-- ===================================================================
-- MIGRATION 009 — Multi-redirection : plusieurs agents paient une transaction
-- ===================================================================
-- À exécuter après 008_agent_any_country.sql. Idempotente.
--
-- Avant : une redirection confiait TOUTE la transaction à un autre agent
--         (assigned_agent_id changeait à l'acceptation).
-- Maintenant : le montant à verser au bénéficiaire (receive_amount) peut être
-- réparti en plusieurs parts, chacune payée par un agent différent.
--
--   • L'agent d'origine (assigned_agent_id) ne change plus : c'est lui que le
--     client a payé. Il est crédité de send_amount et touche la commission,
--     comme avant.
--   • Une redirection = une part (redirected_amount) confiée à un autre agent :
--       pending → accepted → paid
--       pending → rejected        (refusée par l'agent)
--       pending/accepted → cancelled (retirée par l'admin ou l'agent d'origine)
--     Une part refusée ou retirée revient à l'agent d'origine.
--   • L'agent d'origine paie le reste : receive_amount − parts actives.
--   • Chaque agent confirme SA part : son solde est débité à ce moment
--     (part + frais d'envoi au prorata ; la dernière part solde les frais au
--     centime près). La transaction passe « effectuee » quand tout est payé.
--   • L'admin / semi-admin peut tout effectuer d'un coup (parts acceptées +
--     reste de l'agent d'origine), une fois qu'aucune part n'est en attente.
--   • Registre : transaction_payouts, une ligne par part payée.
--
-- Remplace create_redirection (nouvelle signature : parts JSONB),
-- accept_redirection, reject_redirection et finalize_transaction de db.sql.
-- ===================================================================

BEGIN;

-- ─── 1. Redirections : nouveaux statuts ─────────────────────────────────────
ALTER TABLE redirections DROP CONSTRAINT IF EXISTS valid_redirection_status;
ALTER TABLE redirections ADD CONSTRAINT valid_redirection_status
    CHECK (status IN ('pending', 'accepted', 'rejected', 'paid', 'cancelled'));

ALTER TABLE redirections ADD COLUMN IF NOT EXISTS paid_at      TIMESTAMP DEFAULT NULL;
ALTER TABLE redirections ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMP DEFAULT NULL;

CREATE INDEX IF NOT EXISTS idx_redirections_transaction ON redirections (transaction_id);

-- ─── 2. Registre des paiements au bénéficiaire ──────────────────────────────
CREATE TABLE IF NOT EXISTS transaction_payouts (
    id                  SERIAL PRIMARY KEY,
    transaction_id      INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    agent_id            INTEGER NOT NULL REFERENCES agents(id),
    redirection_id      INTEGER REFERENCES redirections(id),   -- NULL : part de l'agent d'origine
    currency_id         INTEGER NOT NULL REFERENCES currencies(id),
    amount              NUMERIC(20, 2) NOT NULL,               -- versé au bénéficiaire
    sending_fee_amount  NUMERIC(20, 2) NOT NULL DEFAULT 0,     -- frais d'envoi opérateur
    total_debit_amount  NUMERIC(20, 2) NOT NULL,               -- débité du solde de l'agent
    paid_by_type        VARCHAR(20) NOT NULL,
    paid_by_id          INTEGER DEFAULT NULL,
    paid_at             TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT positive_payout    CHECK (amount > 0),
    CONSTRAINT valid_payout_actor CHECK (paid_by_type IN ('admin', 'semi-admin', 'agent'))
);

CREATE INDEX IF NOT EXISTS idx_transaction_payouts_tx    ON transaction_payouts (transaction_id);
CREATE INDEX IF NOT EXISTS idx_transaction_payouts_agent ON transaction_payouts (agent_id, paid_at DESC);

-- ─── 3. Reprise des redirections de l'ancien modèle ─────────────────────────
DO $$
DECLARE
    t        RECORD;
    r        RECORD;
    v_origin INT;
    v_keep   INT;
    v_total  NUMERIC;
    v_agents INT[];
BEGIN
    -- a) Redirections en attente sur une transaction qui n'est plus à traiter : caduques
    UPDATE redirections rd SET status = 'cancelled', cancelled_at = NOW()
    FROM transactions tx
    WHERE tx.id = rd.transaction_id AND rd.status = 'pending' AND tx.status <> 'validee';

    -- b) Transactions annulées / expirées / échouées : les parts acceptées tombent
    UPDATE redirections rd SET status = 'cancelled', cancelled_at = NOW()
    FROM transactions tx
    WHERE tx.id = rd.transaction_id AND rd.status = 'accepted'
      AND tx.status IN ('annulee', 'expiree', 'echouee');

    -- c) Transactions effectuées : la redirection acceptée vers l'agent qui a payé devient « payée »
    UPDATE redirections rd SET status = 'paid', paid_at = COALESCE(tx.completed_at, rd.processed_at)
    FROM transactions tx
    WHERE tx.id = rd.transaction_id AND tx.status = 'effectuee'
      AND rd.status = 'accepted' AND rd.to_agent_id = tx.assigned_agent_id;

    -- d) Transactions à traiter que l'ancien modèle a réassignées à l'agent payeur :
    --    elles reviennent à l'agent d'origine ; la dernière redirection acceptée
    --    devient une part de 100 % ; les autres (chaînes A→B→C) sont annulées.
    FOR t IN
        SELECT tx.id, tx.assigned_agent_id, tx.receive_amount
        FROM transactions tx
        WHERE tx.status = 'validee'
          AND EXISTS (SELECT 1 FROM redirections rd
                      WHERE rd.transaction_id = tx.id AND rd.status = 'accepted'
                        AND rd.to_agent_id = tx.assigned_agent_id)
    LOOP
        SELECT rd.from_agent_id INTO v_origin
        FROM redirections rd
        WHERE rd.transaction_id = t.id AND rd.status = 'accepted'
        ORDER BY COALESCE(rd.processed_at, rd.created_at), rd.id
        LIMIT 1;

        SELECT rd.id INTO v_keep
        FROM redirections rd
        WHERE rd.transaction_id = t.id AND rd.status = 'accepted'
          AND rd.to_agent_id = t.assigned_agent_id
        ORDER BY COALESCE(rd.processed_at, rd.created_at) DESC, rd.id DESC
        LIMIT 1;

        UPDATE redirections SET status = 'cancelled', cancelled_at = NOW()
        WHERE transaction_id = t.id AND status IN ('pending', 'accepted')
          AND (id <> v_keep OR t.assigned_agent_id = v_origin);

        IF t.assigned_agent_id <> v_origin THEN
            UPDATE redirections
            SET from_agent_id = v_origin, redirected_amount = t.receive_amount
            WHERE id = v_keep;
        END IF;

        UPDATE transactions SET assigned_agent_id = v_origin WHERE id = t.id;
    END LOOP;

    -- e) Transactions à traiter : parts incohérentes (autre agent d'origine, ou vers
    --    l'agent d'origine lui-même) annulées…
    UPDATE redirections rd SET status = 'cancelled', cancelled_at = NOW()
    FROM transactions tx
    WHERE tx.id = rd.transaction_id AND tx.status = 'validee'
      AND rd.status IN ('pending', 'accepted')
      AND (rd.from_agent_id <> tx.assigned_agent_id OR rd.to_agent_id = tx.assigned_agent_id);

    -- … puis une seule part par agent, et jamais plus que le montant à verser
    --    (les parts acceptées d'abord, puis les plus récentes)
    FOR t IN
        SELECT tx.id, tx.receive_amount
        FROM transactions tx
        WHERE tx.status = 'validee'
          AND EXISTS (SELECT 1 FROM redirections rd
                      WHERE rd.transaction_id = tx.id AND rd.status IN ('pending', 'accepted'))
    LOOP
        v_total  := 0;
        v_agents := '{}';
        FOR r IN
            SELECT id, to_agent_id, redirected_amount
            FROM redirections
            WHERE transaction_id = t.id AND status IN ('pending', 'accepted')
            ORDER BY (status = 'accepted') DESC, created_at DESC, id DESC
        LOOP
            IF r.to_agent_id = ANY(v_agents) OR v_total + r.redirected_amount > t.receive_amount THEN
                UPDATE redirections SET status = 'cancelled', cancelled_at = NOW() WHERE id = r.id;
            ELSE
                v_total  := v_total + r.redirected_amount;
                v_agents := v_agents || r.to_agent_id;
            END IF;
        END LOOP;
    END LOOP;
END $$;

-- ─── 4. Répartition d'une transaction (lecture) ─────────────────────────────
--   redirected_amount  : parts actives confiées à d'autres agents (en attente, acceptées, payées)
--   paid_amount        : déjà versé au bénéficiaire, toutes parts confondues
--   origin_due_amount  : ce qu'il reste à payer à l'agent d'origine
-- (n'a de sens que pour une transaction « validee »)
CREATE OR REPLACE VIEW v_transaction_split AS
SELECT
    t.id                                   AS transaction_id,
    COALESCE(r.parts_count, 0)::INT        AS parts_count,
    COALESCE(r.pending_count, 0)::INT      AS pending_parts,
    COALESCE(r.accepted_count, 0)::INT     AS accepted_parts,
    COALESCE(r.paid_count, 0)::INT         AS paid_parts,
    COALESCE(r.active_amount, 0)           AS redirected_amount,
    COALESCE(p.paid_amount, 0)             AS paid_amount,
    COALESCE(p.origin_paid, 0)             AS origin_paid_amount,
    GREATEST(t.receive_amount - COALESCE(r.active_amount, 0) - COALESCE(p.origin_paid, 0), 0)
                                           AS origin_due_amount
FROM transactions t
LEFT JOIN LATERAL (
    SELECT COUNT(*)                                   AS parts_count,
           COUNT(*) FILTER (WHERE status = 'pending')  AS pending_count,
           COUNT(*) FILTER (WHERE status = 'accepted') AS accepted_count,
           COUNT(*) FILTER (WHERE status = 'paid')     AS paid_count,
           SUM(redirected_amount)                      AS active_amount
    FROM redirections
    WHERE transaction_id = t.id AND status IN ('pending', 'accepted', 'paid')
) r ON true
LEFT JOIN LATERAL (
    SELECT SUM(amount)                                       AS paid_amount,
           SUM(amount) FILTER (WHERE redirection_id IS NULL) AS origin_paid
    FROM transaction_payouts
    WHERE transaction_id = t.id
) p ON true;

-- ─── 5. Temps réel : toute évolution d'une part est diffusée ────────────────
CREATE OR REPLACE FUNCTION notify_redirection_changed()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM pg_notify('movecash_events', json_build_object(
        'kind',           'redirection',
        'redirection_id', NEW.id,
        'transaction_id', NEW.transaction_id,
        'from_agent_id',  NEW.from_agent_id,
        'to_agent_id',    NEW.to_agent_id,
        'status',         NEW.status
    )::TEXT);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_redirections_notify ON redirections;
CREATE TRIGGER trg_redirections_notify
    AFTER INSERT OR UPDATE OF status ON redirections
    FOR EACH ROW EXECUTE FUNCTION notify_redirection_changed();

-- ===================================================================
-- 6. Fonctions internes : payer une part, clôturer la transaction
--    (l'appelant a déjà verrouillé la ligne transactions)
-- ===================================================================

-- Débite l'agent payeur de sa part (+ frais d'envoi au prorata) et l'inscrit au registre
CREATE OR REPLACE FUNCTION pay_transaction_part(
    p_transaction_id INT,
    p_agent_id       INT,
    p_amount         NUMERIC,
    p_redirection_id INT,      -- NULL : part de l'agent d'origine
    p_actor_type     TEXT,
    p_actor_id       INT
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_tx          transactions%ROWTYPE;
    v_agent       agents%ROWTYPE;
    v_currency    INT;
    v_code        TEXT;
    v_bal         balances%ROWTYPE;
    v_paid_before NUMERIC;
    v_fee_before  NUMERIC;
    v_total_fee   NUMERIC;
    v_fee         NUMERIC;
    v_debit       NUMERIC;
BEGIN
    SELECT * INTO v_tx FROM transactions WHERE id = p_transaction_id;

    SELECT * INTO v_agent FROM agents WHERE id = p_agent_id AND deleted_at IS NULL;
    IF NOT FOUND OR NOT v_agent.is_active THEN
        RAISE EXCEPTION 'AGENT_INACTIVE: Agent payeur inactif ou introuvable';
    END IF;

    -- Un agent ne paie que pour lui-même : il doit avoir le droit de traiter
    IF p_actor_type = 'agent' AND NOT v_agent.can_process THEN
        RAISE EXCEPTION 'AGENT_CANNOT_PROCESS: Agent non autorisé à traiter';
    END IF;

    SELECT cur.id, cur.code INTO v_currency, v_code
    FROM countries c JOIN currencies cur ON cur.id = c.currency_id
    WHERE c.id = v_tx.to_country_id;
    IF v_currency IS NULL THEN RAISE EXCEPTION 'CURRENCIES_NOT_FOUND'; END IF;

    SELECT * INTO v_bal FROM balances
    WHERE agent_id = p_agent_id AND currency_id = v_currency AND deleted_at IS NULL
    FOR UPDATE NOWAIT;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'BALANCE_NOT_FOUND_RECV: % n''a pas de solde en %', v_agent.name, v_code;
    END IF;

    SELECT COALESCE(SUM(amount), 0), COALESCE(SUM(sending_fee_amount), 0)
      INTO v_paid_before, v_fee_before
      FROM transaction_payouts WHERE transaction_id = v_tx.id;

    p_amount := ROUND(p_amount, 2);
    IF p_amount <= 0 OR v_paid_before + p_amount > v_tx.receive_amount THEN
        RAISE EXCEPTION 'AMOUNT_EXCEEDS_REMAINING: Montant à payer incohérent (déjà versé % sur % %)',
            v_paid_before, v_tx.receive_amount, v_code;
    END IF;

    -- Frais d'envoi au prorata ; la dernière part solde le total exact de la transaction
    v_total_fee := COALESCE(v_tx.sending_fee_amount, 0);
    IF v_paid_before + p_amount = v_tx.receive_amount THEN
        v_fee := GREATEST(v_total_fee - v_fee_before, 0);
    ELSE
        v_fee := ROUND(v_total_fee * p_amount / v_tx.receive_amount, 2);
    END IF;
    v_debit := p_amount + v_fee;

    IF v_bal.amount < v_debit THEN
        RAISE EXCEPTION 'INSUFFICIENT_FUNDS: % — disponible %, requis % % (dont % de frais d''envoi)',
            v_agent.name, v_bal.amount, v_debit, v_code, v_fee;
    END IF;

    UPDATE balances SET amount = amount - v_debit, last_updated = NOW() WHERE id = v_bal.id;

    INSERT INTO transaction_payouts (
        transaction_id, agent_id, redirection_id, currency_id,
        amount, sending_fee_amount, total_debit_amount, paid_by_type, paid_by_id
    ) VALUES (
        v_tx.id, p_agent_id, p_redirection_id, v_currency,
        p_amount, v_fee, v_debit, p_actor_type, p_actor_id
    );

    IF p_redirection_id IS NOT NULL THEN
        UPDATE redirections
        SET status = 'paid', paid_at = NOW(),
            processed_at = COALESCE(processed_at, NOW()), updated_at = NOW()
        WHERE id = p_redirection_id;
    END IF;

    INSERT INTO history (action_type, actor_type, actor_id, entity_type, entity_id, description, metadata)
    VALUES (
        'transaction_part_paid', p_actor_type, p_actor_id, 'transaction', v_tx.id,
        format('Part de %s %s payée par %s (%s)', p_amount, v_code, v_agent.name, v_tx.tracking_code),
        jsonb_build_object(
            'transaction_id', v_tx.id,
            'redirection_id', p_redirection_id,
            'agent_id',       p_agent_id,
            'agent_name',     v_agent.name,
            'amount',         p_amount,
            'sending_fee',    v_fee,
            'total_debit',    v_debit,
            'currency',       v_code,
            'balance_before', v_bal.amount,
            'balance_after',  v_bal.amount - v_debit
        )
    );

    RETURN jsonb_build_object(
        'agent_id',       p_agent_id,
        'agent_name',     v_agent.name,
        'redirection_id', p_redirection_id,
        'amount',         p_amount,
        'sending_fee',    v_fee,
        'debited',        v_debit,
        'currency',       v_code,
        'balance_before', v_bal.amount,
        'balance_after',  v_bal.amount - v_debit
    );
END;
$$;

-- Tout est versé au bénéficiaire ? → crédit de l'agent d'origine, commission, « effectuee »
CREATE OR REPLACE FUNCTION complete_transaction_if_paid(
    p_transaction_id INT,
    p_actor_type     TEXT,
    p_actor_id       INT
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_tx          transactions%ROWTYPE;
    v_paid        NUMERIC;
    v_fees        NUMERIC;
    v_payers      INT[];
    v_from_cur    INT;
    v_from_code   TEXT;
    v_from_symbol TEXT;
    v_to_cur      INT;
    v_to_code     TEXT;
    v_to_symbol   TEXT;
    v_send_bal    balances%ROWTYPE;
    v_gain        NUMERIC;
    v_split       BOOLEAN;
BEGIN
    SELECT * INTO v_tx FROM transactions WHERE id = p_transaction_id;

    SELECT COALESCE(SUM(amount), 0), COALESCE(SUM(sending_fee_amount), 0),
           COALESCE(ARRAY_AGG(DISTINCT agent_id), '{}')
      INTO v_paid, v_fees, v_payers
      FROM transaction_payouts WHERE transaction_id = v_tx.id;

    IF v_paid < v_tx.receive_amount THEN
        RETURN jsonb_build_object(
            'completed',        false,
            'paid_amount',      v_paid,
            'remaining_amount', v_tx.receive_amount - v_paid
        );
    END IF;

    SELECT cf.id, cf.code, cf.symbol, ct.id, ct.code, ct.symbol
      INTO v_from_cur, v_from_code, v_from_symbol, v_to_cur, v_to_code, v_to_symbol
    FROM countries c_from
    JOIN countries  c_to ON c_to.id = v_tx.to_country_id
    JOIN currencies cf   ON cf.id   = c_from.currency_id
    JOIN currencies ct   ON ct.id   = c_to.currency_id
    WHERE c_from.id = v_tx.from_country_id;
    IF v_from_cur IS NULL THEN RAISE EXCEPTION 'CURRENCIES_NOT_FOUND'; END IF;

    -- L'agent d'origine a encaissé le client : son solde de la devise d'envoi est crédité
    SELECT * INTO v_send_bal FROM balances
    WHERE agent_id = v_tx.assigned_agent_id AND currency_id = v_from_cur AND deleted_at IS NULL
    FOR UPDATE NOWAIT;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'BALANCE_NOT_FOUND_SEND: % (agent d''origine) n''a pas de solde en %',
            (SELECT name FROM agents WHERE id = v_tx.assigned_agent_id), v_from_code;
    END IF;

    UPDATE balances SET amount = amount + v_tx.send_amount, last_updated = NOW() WHERE id = v_send_bal.id;

    -- Commission → agent d'origine (inchangé)
    v_gain := ROUND((v_tx.receive_amount * v_tx.commission_applied) / 100, 2);
    INSERT INTO gains (transaction_id, agent_id, currency_id, gain_amount, commission_percent_applied, created_at)
    VALUES (v_tx.id, v_tx.assigned_agent_id, v_to_cur, v_gain, v_tx.commission_applied, NOW());

    UPDATE transactions
    SET status            = 'effectuee',
        processed_by_type = p_actor_type,
        processed_by_id   = p_actor_id,
        completed_at      = NOW(),
        updated_at        = NOW()
    WHERE id = v_tx.id;

    v_split := v_payers <> ARRAY[v_tx.assigned_agent_id];

    INSERT INTO history (action_type, actor_type, actor_id, entity_type, entity_id, description, metadata)
    VALUES (
        'transaction_completed', p_actor_type, p_actor_id, 'transaction', v_tx.id,
        CASE WHEN v_split
             THEN format('Transaction finalisée par %s (payée par %s agent(s))', p_actor_type, cardinality(v_payers))
             ELSE 'Transaction finalisée par ' || p_actor_type END,
        jsonb_build_object(
            'transaction_id',   v_tx.id,
            'actor_type',       p_actor_type,
            'gain',             v_gain,
            'gain_currency',    v_to_code,
            'is_redirected',    v_split,
            'origin_agent_id',  v_tx.assigned_agent_id,
            'payout_agent_ids', to_jsonb(v_payers),
            'sending_fee',      v_fees,
            'total_debit',      v_tx.receive_amount + v_fees
        )
    );

    RETURN jsonb_build_object(
        'completed',       true,
        'is_redirected',   v_split,
        'origin_agent_id', v_tx.assigned_agent_id,
        'send_currency', jsonb_build_object(
            'code', v_from_code, 'symbol', v_from_symbol, 'agent_id', v_tx.assigned_agent_id,
            'before', v_send_bal.amount, 'credited', v_tx.send_amount,
            'after', v_send_bal.amount + v_tx.send_amount
        ),
        'gain', jsonb_build_object(
            'amount', v_gain, 'currency', v_to_code, 'currency_symbol', v_to_symbol,
            'agent_id', v_tx.assigned_agent_id, 'commission_rate', v_tx.commission_applied
        )
    );
END;
$$;

-- ===================================================================
-- 7. Fonctions appelées par l'application
-- ===================================================================

-- Ancienne signature (un seul agent, toute la transaction)
DROP FUNCTION IF EXISTS create_redirection(INT, INT, TEXT, INT, TEXT);

-- Crée une ou plusieurs parts.
--   p_parts : [{"to_agent_id": 4, "amount": 60000}, …]
--             amount absent = tout ce qui reste à répartir
CREATE OR REPLACE FUNCTION create_redirection(
    p_transaction_id INT,
    p_parts          JSONB,
    p_reason         TEXT,
    p_actor_id       INT,
    p_actor_type     TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_tx        transactions%ROWTYPE;
    v_available NUMERIC;
    v_code      TEXT;
    v_part      JSONB;
    v_agent_id  INT;
    v_amount    NUMERIC;
    v_total     NUMERIC := 0;
    v_seen      INT[]   := '{}';
    v_target    agents%ROWTYPE;
    v_redir     redirections%ROWTYPE;
    v_created   JSONB   := '[]'::JSONB;
BEGIN
    SELECT * INTO v_tx FROM transactions WHERE id = p_transaction_id FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'TRANSACTION_NOT_FOUND: Transaction introuvable'; END IF;

    IF v_tx.status <> 'validee' THEN
        RAISE EXCEPTION 'TRANSACTION_NOT_REDIRECTABLE: Transaction non redirigeable (statut : %)', v_tx.status;
    END IF;

    IF p_actor_type = 'agent' AND p_actor_id IS DISTINCT FROM v_tx.assigned_agent_id THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Non autorisé à rediriger cette transaction';
    END IF;

    IF p_parts IS NULL OR jsonb_typeof(p_parts) <> 'array' OR jsonb_array_length(p_parts) = 0 THEN
        RAISE EXCEPTION 'INVALID_PARTS: Indiquez au moins un agent et un montant';
    END IF;

    SELECT origin_due_amount INTO v_available FROM v_transaction_split WHERE transaction_id = v_tx.id;
    SELECT cur.code INTO v_code
    FROM countries c JOIN currencies cur ON cur.id = c.currency_id
    WHERE c.id = v_tx.to_country_id;

    IF v_available <= 0 THEN
        RAISE EXCEPTION 'AMOUNT_EXCEEDS_REMAINING: Tout le montant est déjà réparti ou payé';
    END IF;

    FOR v_part IN SELECT value FROM jsonb_array_elements(p_parts) LOOP
        v_agent_id := NULLIF(v_part->>'to_agent_id', '')::INT;
        IF v_agent_id IS NULL THEN
            RAISE EXCEPTION 'INVALID_PARTS: Agent destinataire manquant';
        END IF;

        v_amount := ROUND(COALESCE(NULLIF(v_part->>'amount', '')::NUMERIC, v_available - v_total), 2);
        IF v_amount IS NULL OR v_amount <= 0 THEN
            RAISE EXCEPTION 'INVALID_PARTS: Montant invalide pour une part';
        END IF;

        IF v_agent_id = v_tx.assigned_agent_id THEN
            RAISE EXCEPTION 'SAME_AGENT: L''agent d''origine paie déjà le reste : choisissez un autre agent';
        END IF;

        SELECT * INTO v_target FROM agents
        WHERE id = v_agent_id AND is_active = true AND deleted_at IS NULL;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'AGENT_NOT_FOUND: Agent destinataire invalide ou inactif';
        END IF;

        IF v_agent_id = ANY(v_seen) OR EXISTS (
            SELECT 1 FROM redirections
            WHERE transaction_id = v_tx.id AND to_agent_id = v_agent_id
              AND status IN ('pending', 'accepted', 'paid')
        ) THEN
            RAISE EXCEPTION 'DUPLICATE_AGENT: % a déjà une part sur cette transaction', v_target.name;
        END IF;

        v_total := v_total + v_amount;
        IF v_total > v_available THEN
            RAISE EXCEPTION 'AMOUNT_EXCEEDS_REMAINING: Montant trop élevé : il reste % % à répartir',
                v_available, v_code;
        END IF;
        v_seen := v_seen || v_agent_id;

        INSERT INTO redirections (transaction_id, from_agent_id, to_agent_id, redirected_amount, reason)
        VALUES (v_tx.id, v_tx.assigned_agent_id, v_agent_id, v_amount, p_reason)
        RETURNING * INTO v_redir;

        INSERT INTO history (action_type, actor_type, actor_id, entity_type, entity_id, description, metadata)
        VALUES (
            'redirection_created', p_actor_type, p_actor_id, 'redirection', v_redir.id,
            format('Part de %s %s de la transaction %s confiée à %s',
                   v_amount, v_code, v_tx.tracking_code, v_target.name),
            jsonb_build_object(
                'transaction_id', v_tx.id,
                'from_agent',     v_tx.assigned_agent_id,
                'to_agent',       v_agent_id,
                'to_agent_name',  v_target.name,
                'amount',         v_amount,
                'currency',       v_code,
                'reason',         p_reason
            )
        );

        v_created := v_created || jsonb_build_object(
            'redirection',  row_to_json(v_redir)::JSONB,
            'target_agent', jsonb_build_object('id', v_target.id, 'name', v_target.name, 'email', v_target.email)
        );
    END LOOP;

    RETURN jsonb_build_object(
        'transaction_id',    v_tx.id,
        'tracking_code',     v_tx.tracking_code,
        'send_amount',       v_tx.send_amount,
        'receive_amount',    v_tx.receive_amount,
        'currency',          v_code,
        'from_agent_id',     v_tx.assigned_agent_id,
        'parts',             v_created,
        'origin_due_amount', v_available - v_total
    );

EXCEPTION
    WHEN lock_not_available THEN
        RAISE EXCEPTION 'LOCK_CONFLICT: Transaction déjà en cours de traitement, réessayez dans quelques secondes';
END;
$$;

-- Accepter une part : l'agent s'engage à la payer (la transaction n'est plus réassignée)
CREATE OR REPLACE FUNCTION accept_redirection(
    p_redirection_id INT,
    p_actor_id       INT,
    p_actor_type     TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_tx_id INT;
    v_tx    transactions%ROWTYPE;
    v_redir redirections%ROWTYPE;
BEGIN
    SELECT transaction_id INTO v_tx_id FROM redirections WHERE id = p_redirection_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'REDIRECTION_NOT_FOUND: Redirection introuvable'; END IF;

    SELECT * INTO v_tx FROM transactions WHERE id = v_tx_id FOR UPDATE NOWAIT;
    SELECT * INTO v_redir FROM redirections WHERE id = p_redirection_id FOR UPDATE NOWAIT;

    IF v_redir.status <> 'pending' THEN
        RAISE EXCEPTION 'REDIRECTION_ALREADY_PROCESSED: Cette redirection a déjà été traitée';
    END IF;

    IF p_actor_type = 'agent' AND p_actor_id <> v_redir.to_agent_id THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Non autorisé à accepter cette redirection';
    END IF;

    IF v_tx.status <> 'validee' THEN
        RAISE EXCEPTION 'TRANSACTION_NOT_REDIRECTABLE: La transaction n''est plus à traiter (statut : %)', v_tx.status;
    END IF;

    UPDATE redirections
    SET status = 'accepted', processed_at = NOW(), updated_at = NOW()
    WHERE id = p_redirection_id;

    INSERT INTO history (action_type, actor_type, actor_id, entity_type, entity_id, description, metadata)
    VALUES (
        'redirection_accepted', p_actor_type, p_actor_id, 'redirection', p_redirection_id,
        format('Part de %s acceptée par l''agent %s (%s)', v_redir.redirected_amount, v_redir.to_agent_id, v_tx.tracking_code),
        jsonb_build_object('redirection_id', p_redirection_id, 'transaction_id', v_tx.id,
                           'amount', v_redir.redirected_amount)
    );

    RETURN jsonb_build_object(
        'success',        true,
        'message',        'Redirection acceptée : payez votre part puis confirmez le paiement',
        'transaction_id', v_tx.id,
        'redirection_id', p_redirection_id,
        'amount',         v_redir.redirected_amount
    );

EXCEPTION
    WHEN lock_not_available THEN
        RAISE EXCEPTION 'LOCK_CONFLICT: Redirection déjà en cours de traitement, réessayez';
END;
$$;

-- Refuser une part : elle revient à l'agent d'origine
CREATE OR REPLACE FUNCTION reject_redirection(
    p_redirection_id INT,
    p_actor_id       INT,
    p_actor_type     TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_tx_id INT;
    v_tx    transactions%ROWTYPE;
    v_redir redirections%ROWTYPE;
BEGIN
    SELECT transaction_id INTO v_tx_id FROM redirections WHERE id = p_redirection_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'REDIRECTION_NOT_FOUND: Redirection introuvable'; END IF;

    SELECT * INTO v_tx FROM transactions WHERE id = v_tx_id FOR UPDATE NOWAIT;
    SELECT * INTO v_redir FROM redirections WHERE id = p_redirection_id FOR UPDATE NOWAIT;

    IF v_redir.status <> 'pending' THEN
        RAISE EXCEPTION 'REDIRECTION_ALREADY_PROCESSED: Cette redirection a déjà été traitée';
    END IF;

    IF p_actor_type = 'agent' AND p_actor_id <> v_redir.to_agent_id THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Non autorisé à refuser cette redirection';
    END IF;

    UPDATE redirections
    SET status = 'rejected', processed_at = NOW(), updated_at = NOW()
    WHERE id = p_redirection_id;

    INSERT INTO history (action_type, actor_type, actor_id, entity_type, entity_id, description, metadata)
    VALUES (
        'redirection_rejected', p_actor_type, p_actor_id, 'redirection', p_redirection_id,
        format('Part de %s refusée par l''agent %s (%s)', v_redir.redirected_amount, v_redir.to_agent_id, v_tx.tracking_code),
        jsonb_build_object('redirection_id', p_redirection_id, 'transaction_id', v_tx.id,
                           'amount', v_redir.redirected_amount)
    );

    RETURN jsonb_build_object(
        'success',        true,
        'message',        'Redirection refusée',
        'transaction_id', v_tx.id,
        'tracking_code',  v_tx.tracking_code,
        'from_agent_id',  v_redir.from_agent_id,
        'to_agent_id',    v_redir.to_agent_id,
        'to_agent_name',  (SELECT name FROM agents WHERE id = v_redir.to_agent_id),
        'amount',         v_redir.redirected_amount,
        'currency',       (SELECT cur.code FROM countries c JOIN currencies cur ON cur.id = c.currency_id
                           WHERE c.id = v_tx.to_country_id)
    );

EXCEPTION
    WHEN lock_not_available THEN
        RAISE EXCEPTION 'LOCK_CONFLICT: Redirection déjà en cours de traitement, réessayez';
END;
$$;

-- Retirer une part pas encore payée (admin, semi-admin ou agent d'origine)
CREATE OR REPLACE FUNCTION cancel_redirection(
    p_redirection_id INT,
    p_actor_id       INT,
    p_actor_type     TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_tx_id INT;
    v_tx    transactions%ROWTYPE;
    v_redir redirections%ROWTYPE;
BEGIN
    SELECT transaction_id INTO v_tx_id FROM redirections WHERE id = p_redirection_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'REDIRECTION_NOT_FOUND: Redirection introuvable'; END IF;

    SELECT * INTO v_tx FROM transactions WHERE id = v_tx_id FOR UPDATE NOWAIT;
    SELECT * INTO v_redir FROM redirections WHERE id = p_redirection_id FOR UPDATE NOWAIT;

    IF p_actor_type = 'agent' AND p_actor_id IS DISTINCT FROM v_tx.assigned_agent_id THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Seul l''agent d''origine ou un administrateur peut retirer une part';
    END IF;

    IF v_redir.status = 'paid' THEN
        RAISE EXCEPTION 'REDIRECTION_ALREADY_PROCESSED: Cette part est déjà payée : impossible de la retirer';
    END IF;
    IF v_redir.status NOT IN ('pending', 'accepted') THEN
        RAISE EXCEPTION 'REDIRECTION_ALREADY_PROCESSED: Cette redirection a déjà été traitée';
    END IF;

    UPDATE redirections
    SET status = 'cancelled', cancelled_at = NOW(), updated_at = NOW()
    WHERE id = p_redirection_id;

    INSERT INTO history (action_type, actor_type, actor_id, entity_type, entity_id, description, metadata)
    VALUES (
        'redirection_cancelled', p_actor_type, p_actor_id, 'redirection', p_redirection_id,
        format('Part de %s retirée à l''agent %s (%s)', v_redir.redirected_amount, v_redir.to_agent_id, v_tx.tracking_code),
        jsonb_build_object('redirection_id', p_redirection_id, 'transaction_id', v_tx.id,
                           'to_agent', v_redir.to_agent_id, 'amount', v_redir.redirected_amount)
    );

    RETURN jsonb_build_object(
        'success',        true,
        'message',        'Part retirée : elle revient à l''agent d''origine',
        'transaction_id', v_tx.id,
        'tracking_code',  v_tx.tracking_code,
        'from_agent_id',  v_redir.from_agent_id,
        'to_agent_id',    v_redir.to_agent_id,
        'amount',         v_redir.redirected_amount,
        'currency',       (SELECT cur.code FROM countries c JOIN currencies cur ON cur.id = c.currency_id
                           WHERE c.id = v_tx.to_country_id)
    );

EXCEPTION
    WHEN lock_not_available THEN
        RAISE EXCEPTION 'LOCK_CONFLICT: Transaction déjà en cours de traitement, réessayez';
END;
$$;

-- « J'ai payé ma part » : l'agent payeur (ou un administrateur pour lui)
CREATE OR REPLACE FUNCTION pay_redirection(
    p_redirection_id INT,
    p_actor_id       INT,
    p_actor_type     TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_tx_id   INT;
    v_tx      transactions%ROWTYPE;
    v_redir   redirections%ROWTYPE;
    v_payment JSONB;
    v_result  JSONB;
BEGIN
    SELECT transaction_id INTO v_tx_id FROM redirections WHERE id = p_redirection_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'REDIRECTION_NOT_FOUND: Redirection introuvable'; END IF;

    SELECT * INTO v_tx FROM transactions WHERE id = v_tx_id FOR UPDATE NOWAIT;
    SELECT * INTO v_redir FROM redirections WHERE id = p_redirection_id FOR UPDATE NOWAIT;

    IF p_actor_type = 'agent' AND p_actor_id <> v_redir.to_agent_id THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Cette part n''est pas la vôtre';
    END IF;

    IF v_redir.status = 'paid' THEN
        RAISE EXCEPTION 'REDIRECTION_ALREADY_PROCESSED: Cette part est déjà payée';
    END IF;
    IF v_redir.status = 'pending' THEN
        RAISE EXCEPTION 'REDIRECTION_NOT_ACCEPTED: Acceptez d''abord cette redirection';
    END IF;
    IF v_redir.status <> 'accepted' THEN
        RAISE EXCEPTION 'REDIRECTION_ALREADY_PROCESSED: Cette redirection n''est plus active';
    END IF;

    IF v_tx.status <> 'validee' THEN
        RAISE EXCEPTION 'TRANSACTION_NOT_REDIRECTABLE: La transaction n''est plus à traiter (statut : %)', v_tx.status;
    END IF;

    v_payment := pay_transaction_part(v_tx.id, v_redir.to_agent_id, v_redir.redirected_amount,
                                      v_redir.id, p_actor_type, p_actor_id);
    v_result  := complete_transaction_if_paid(v_tx.id, p_actor_type, p_actor_id);

    RETURN v_result || jsonb_build_object(
        'success',        true,
        'message',        CASE WHEN (v_result->>'completed')::BOOLEAN
                               THEN 'Part payée : tout est versé, la transaction est effectuée'
                               ELSE 'Part payée' END,
        'transaction_id', v_tx.id,
        'tracking_code',  v_tx.tracking_code,
        'payment',        v_payment
    );

EXCEPTION
    WHEN lock_not_available THEN
        RAISE EXCEPTION 'LOCK_CONFLICT: Transaction ou solde déjà en cours de traitement, réessayez';
END;
$$;

-- « Effectuer » une transaction
--   agent d'origine : paie le reste qui lui revient ; la transaction est
--                     effectuée si toutes les parts redirigées sont payées
--   admin / semi-admin : paie tout ce qui reste (parts acceptées + reste de
--                     l'agent d'origine) — aucune part ne doit être en attente
CREATE OR REPLACE FUNCTION finalize_transaction(
    p_transaction_id INT,
    p_actor_type     TEXT,   -- 'admin' | 'semi-admin' | 'agent'
    p_actor_id       INT
)
RETURNS JSONB
LANGUAGE plpgsql
AS $$
DECLARE
    v_tx       transactions%ROWTYPE;
    v_split    v_transaction_split%ROWTYPE;
    v_redir    redirections%ROWTYPE;
    v_payments JSONB := '[]'::JSONB;
    v_result   JSONB;
BEGIN
    SELECT * INTO v_tx FROM transactions WHERE id = p_transaction_id FOR UPDATE NOWAIT;
    IF NOT FOUND THEN RAISE EXCEPTION 'TRANSACTION_NOT_FOUND'; END IF;

    IF v_tx.status <> 'validee' THEN
        RAISE EXCEPTION 'TRANSACTION_NOT_VALIDATED: status=%', v_tx.status;
    END IF;

    IF p_actor_type = 'agent' AND v_tx.assigned_agent_id IS DISTINCT FROM p_actor_id THEN
        RAISE EXCEPTION 'AGENT_NOT_AUTHORIZED';
    END IF;

    SELECT * INTO v_split FROM v_transaction_split WHERE transaction_id = v_tx.id;

    IF p_actor_type <> 'agent' THEN
        IF v_split.pending_parts > 0 THEN
            RAISE EXCEPTION 'REDIRECTIONS_PENDING: % part(s) attendent encore la réponse de l''agent : faites-les accepter ou retirez-les d''abord',
                v_split.pending_parts;
        END IF;

        FOR v_redir IN
            SELECT * FROM redirections
            WHERE transaction_id = v_tx.id AND status = 'accepted'
            ORDER BY id
        LOOP
            v_payments := v_payments || pay_transaction_part(
                v_tx.id, v_redir.to_agent_id, v_redir.redirected_amount, v_redir.id, p_actor_type, p_actor_id);
        END LOOP;
    END IF;

    IF v_split.origin_due_amount > 0 THEN
        v_payments := v_payments || pay_transaction_part(
            v_tx.id, v_tx.assigned_agent_id, v_split.origin_due_amount, NULL, p_actor_type, p_actor_id);
    ELSIF p_actor_type = 'agent' THEN
        RAISE EXCEPTION 'NOTHING_TO_PAY: Votre part est déjà payée ou tout a été redirigé : la transaction attend le paiement des autres agents';
    END IF;

    v_result := complete_transaction_if_paid(v_tx.id, p_actor_type, p_actor_id);

    RETURN v_result || jsonb_build_object(
        'success',        true,
        'transaction_id', v_tx.id,
        'payments',       v_payments
    );

EXCEPTION
    WHEN lock_not_available THEN
        RAISE EXCEPTION 'LOCK_CONFLICT: Transaction ou ressource déjà en cours de traitement, réessayez';
END;
$$;

COMMIT;
