-- ===================================================================
-- MIGRATION 010 — Historique des mouvements de soldes
-- ===================================================================
-- À exécuter après 009_multi_redirections.sql. Idempotente.
--
-- balance_movements : une ligne par modification d'un solde, avec le solde
-- avant et après. Elle est remplie par un déclencheur sur balances : aucune
-- modification ne peut y échapper, quel que soit le chemin (fonctions SQL,
-- API admin, requête manuelle).
--
-- Le contexte (type, transaction, part, auteur, libellé) est posé juste avant
-- la modification par set_balance_context() ; il est consommé par le
-- déclencheur. Sans contexte, le mouvement est enregistré en « other ».
--
--   kind       sens   origine
--   tx_in       +     encaissement client crédité à l'agent d'origine
--   tx_out      −     versement au bénéficiaire (part de l'agent d'origine ou part redirigée)
--   credit      +     crédit manuel (admin)
--   debit       −     débit manuel (admin)
--   adjust      ±     solde fixé directement (admin)
--   initial     +     solde initial à la création
--   removed     −     solde supprimé
--   other       ±     modification sans contexte (ex. requête manuelle)
--
-- Reprise du passé : transactions effectuées, parts payées (009) et journal
-- des opérations admin (balance_transactions). Le solde de l'époque n'est pas
-- connu : balance_before / balance_after restent NULL et is_backfill = true.
-- ===================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS balance_movements (
    id              BIGSERIAL PRIMARY KEY,
    balance_id      INTEGER NOT NULL REFERENCES balances(id) ON DELETE CASCADE,
    agent_id        INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    currency_id     INTEGER NOT NULL REFERENCES currencies(id),
    amount          NUMERIC(20, 2) NOT NULL,          -- signé : + entrée, − sortie
    balance_before  NUMERIC(20, 2),                   -- NULL : mouvement repris du passé
    balance_after   NUMERIC(20, 2),
    kind            VARCHAR(20) NOT NULL,
    transaction_id  INTEGER REFERENCES transactions(id) ON DELETE SET NULL,
    redirection_id  INTEGER REFERENCES redirections(id) ON DELETE SET NULL,
    description     TEXT,
    actor_type      VARCHAR(20),
    actor_id        INTEGER,
    is_backfill     BOOLEAN NOT NULL DEFAULT false,
    created_at      TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT valid_movement_kind CHECK (kind IN (
        'tx_in', 'tx_out', 'credit', 'debit', 'adjust', 'initial', 'removed', 'other'))
);

CREATE INDEX IF NOT EXISTS idx_balance_movements_agent_date    ON balance_movements (agent_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_balance_movements_date          ON balance_movements (created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_balance_movements_balance       ON balance_movements (balance_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_balance_movements_transaction   ON balance_movements (transaction_id);

-- ─── Contexte du prochain mouvement (portée : la transaction SQL en cours) ───
--   p_ctx : { kind, transaction_id, redirection_id, description, actor_type, actor_id }
CREATE OR REPLACE FUNCTION set_balance_context(p_ctx JSONB)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM set_config('movecash.balance_ctx', COALESCE(p_ctx, '{}'::JSONB)::TEXT, true);
END;
$$;

-- ─── Déclencheur : chaque modification d'un solde devient un mouvement ─────
CREATE OR REPLACE FUNCTION log_balance_movement()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_raw    TEXT  := current_setting('movecash.balance_ctx', true);
    v_ctx    JSONB := CASE WHEN v_raw IS NULL OR v_raw = '' THEN '{}'::JSONB ELSE v_raw::JSONB END;
    v_kind   TEXT;
    v_amount NUMERIC;
    v_before NUMERIC;
    v_after  NUMERIC;
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.amount = 0 OR NEW.deleted_at IS NOT NULL THEN RETURN NEW; END IF;
        v_kind := COALESCE(v_ctx->>'kind', 'initial');
        v_before := 0;
        v_after  := NEW.amount;
    ELSIF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
        -- Suppression (douce) : le solde disparaît
        IF OLD.amount = 0 THEN RETURN NEW; END IF;
        v_kind := 'removed';
        v_before := OLD.amount;
        v_after  := 0;
    ELSIF NEW.amount IS DISTINCT FROM OLD.amount THEN
        v_kind := COALESCE(v_ctx->>'kind', 'other');
        v_before := OLD.amount;
        v_after  := NEW.amount;
    ELSE
        RETURN NEW;
    END IF;
    v_amount := v_after - v_before;

    INSERT INTO balance_movements (
        balance_id, agent_id, currency_id, amount, balance_before, balance_after, kind,
        transaction_id, redirection_id, description, actor_type, actor_id
    ) VALUES (
        NEW.id, NEW.agent_id, NEW.currency_id, v_amount, v_before, v_after, v_kind,
        NULLIF(v_ctx->>'transaction_id', '')::INT,
        NULLIF(v_ctx->>'redirection_id', '')::INT,
        v_ctx->>'description',
        v_ctx->>'actor_type',
        NULLIF(v_ctx->>'actor_id', '')::INT
    );

    -- Contexte consommé : il ne vaut que pour cette modification
    PERFORM set_config('movecash.balance_ctx', '', true);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_balances_movement ON balances;
CREATE TRIGGER trg_balances_movement
    AFTER INSERT OR UPDATE OF amount, deleted_at ON balances
    FOR EACH ROW EXECUTE FUNCTION log_balance_movement();

-- ===================================================================
-- Fonctions de 009 : même logique, + contexte du mouvement de solde
-- ===================================================================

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

    PERFORM set_balance_context(jsonb_build_object(
        'kind',           'tx_out',
        'transaction_id', v_tx.id,
        'redirection_id', p_redirection_id,
        'description',    CASE WHEN p_redirection_id IS NULL
                               THEN 'Versement au bénéficiaire'
                               ELSE 'Part redirigée versée au bénéficiaire' END
                          || CASE WHEN v_fee > 0 THEN format(' (dont %s de frais d''envoi)', v_fee) ELSE '' END,
        'actor_type',     p_actor_type,
        'actor_id',       p_actor_id
    ));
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

    PERFORM set_balance_context(jsonb_build_object(
        'kind',           'tx_in',
        'transaction_id', v_tx.id,
        'description',    'Encaissement client',
        'actor_type',     p_actor_type,
        'actor_id',       p_actor_id
    ));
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
-- Reprise du passé (une seule fois)
-- ===================================================================
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM balance_movements WHERE is_backfill) THEN
        RETURN;
    END IF;

    -- Solde rattaché : celui de l'agent dans la devise (le plus récent, actif d'abord)
    CREATE TEMP TABLE tmp_moves (
        agent_id INT, currency_id INT, amount NUMERIC, kind TEXT,
        transaction_id INT, redirection_id INT, description TEXT,
        actor_type TEXT, actor_id INT, created_at TIMESTAMP, balance_id INT
    ) ON COMMIT DROP;

    -- a) Opérations manuelles de l'admin (journal balance_transactions)
    INSERT INTO tmp_moves (agent_id, currency_id, amount, kind, description, actor_type, created_at, balance_id)
    SELECT b.agent_id, b.currency_id,
           CASE WHEN bt.type = 'credit' THEN bt.amount ELSE -bt.amount END,
           CASE WHEN bt.description = 'Solde initial'           THEN 'initial'
                WHEN bt.description = 'Solde supprimé'          THEN 'removed'
                WHEN bt.description LIKE 'Ajustement du solde%' THEN 'adjust'
                WHEN bt.type = 'credit'                         THEN 'credit'
                ELSE 'debit' END,
           bt.description, 'admin', COALESCE(bt.created_at, b.created_at), b.id
    FROM balance_transactions bt
    JOIN balances b ON b.id = bt.balance_id;

    -- b) Parts payées depuis la multi-redirection (registre transaction_payouts)
    INSERT INTO tmp_moves (agent_id, currency_id, amount, kind, transaction_id, redirection_id,
                           description, actor_type, actor_id, created_at)
    SELECT p.agent_id, p.currency_id, -p.total_debit_amount, 'tx_out', p.transaction_id, p.redirection_id,
           CASE WHEN p.redirection_id IS NULL THEN 'Versement au bénéficiaire'
                ELSE 'Part redirigée versée au bénéficiaire' END
           || CASE WHEN p.sending_fee_amount > 0
                   THEN format(' (dont %s de frais d''envoi)', p.sending_fee_amount) ELSE '' END,
           p.paid_by_type, p.paid_by_id, p.paid_at
    FROM transaction_payouts p;

    -- c) Transactions effectuées avant la multi-redirection : versement par l'agent assigné
    INSERT INTO tmp_moves (agent_id, currency_id, amount, kind, transaction_id, description,
                           actor_type, actor_id, created_at)
    SELECT t.assigned_agent_id, c.currency_id,
           -COALESCE(t.total_debit_amount, t.receive_amount + COALESCE(t.sending_fee_amount, 0)),
           'tx_out', t.id,
           'Versement au bénéficiaire'
           || CASE WHEN COALESCE(t.sending_fee_amount, 0) > 0
                   THEN format(' (dont %s de frais d''envoi)', t.sending_fee_amount) ELSE '' END,
           t.processed_by_type, t.processed_by_id, COALESCE(t.completed_at, t.updated_at)
    FROM transactions t
    JOIN countries c ON c.id = t.to_country_id
    WHERE t.status = 'effectuee' AND t.assigned_agent_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM transaction_payouts p WHERE p.transaction_id = t.id);

    -- d) Encaissement client crédité à l'agent d'origine. Avant la multi-redirection,
    --    une transaction redirigée créditait l'agent qui l'avait redirigée.
    INSERT INTO tmp_moves (agent_id, currency_id, amount, kind, transaction_id, description,
                           actor_type, actor_id, created_at)
    SELECT COALESCE(
               CASE WHEN EXISTS (SELECT 1 FROM transaction_payouts p WHERE p.transaction_id = t.id)
                    THEN NULL
                    ELSE (SELECT r.from_agent_id FROM redirections r
                          WHERE r.transaction_id = t.id AND r.status IN ('accepted', 'paid')
                            AND r.to_agent_id = t.assigned_agent_id
                          ORDER BY r.processed_at DESC NULLS LAST, r.id DESC LIMIT 1) END,
               t.assigned_agent_id),
           c.currency_id, t.send_amount, 'tx_in', t.id, 'Encaissement client',
           t.processed_by_type, t.processed_by_id, COALESCE(t.completed_at, t.updated_at)
    FROM transactions t
    JOIN countries c ON c.id = t.from_country_id
    WHERE t.status = 'effectuee' AND t.assigned_agent_id IS NOT NULL;

    UPDATE tmp_moves m
    SET balance_id = (SELECT b.id FROM balances b
                      WHERE b.agent_id = m.agent_id AND b.currency_id = m.currency_id
                      ORDER BY (b.deleted_at IS NULL) DESC, b.id DESC LIMIT 1)
    WHERE m.balance_id IS NULL;

    INSERT INTO balance_movements (
        balance_id, agent_id, currency_id, amount, kind, transaction_id, redirection_id,
        description, actor_type, actor_id, is_backfill, created_at
    )
    SELECT balance_id, agent_id, currency_id, amount, kind, transaction_id, redirection_id,
           description, actor_type, actor_id, true, created_at
    FROM tmp_moves
    WHERE balance_id IS NOT NULL AND amount <> 0
    ORDER BY created_at, kind;
END $$;

COMMIT;
