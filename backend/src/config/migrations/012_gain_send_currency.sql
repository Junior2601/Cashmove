-- ===================================================================
-- MIGRATION 012 — Commission de l'agent : en devise d'ENVOI (règle rétablie)
-- ===================================================================
-- À exécuter après 011_strong_currency_rate.sql. Idempotente.
--
-- Règle : gain = montant envoyé × commission %, dans la devise envoyée (celle
-- que l'agent d'origine a encaissée).
--
-- La production appliquait cette règle, mais db.sql contenait une autre version
-- (montant reçu, devise reçue). La migration 009, écrite d'après db.sql, l'a
-- remplacée : depuis, les gains étaient enregistrés dans la devise reçue.
--
--   1. complete_transaction_if_paid : seule la commission change (cf. 010)
--   2. gains enregistrés depuis 009 : recalculés ; anciennes valeurs gardées
--      dans gains_corrections
--   3. bénéfice figé de ces transactions : commission et net recalculés au taux
--      interne enregistré à l'époque (le reste ne bouge pas)
-- Les gains antérieurs à 009 (sans ligne dans transaction_payouts) ne sont pas touchés.
-- ===================================================================

BEGIN;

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

    -- Commission → agent d'origine : % du montant ENVOYÉ, dans la devise d'ENVOI
    -- (celle que l'agent a encaissée). Ex. XAF → RUB, 5 500 XAF à 1 % : 55 XAF.
    v_gain := ROUND((v_tx.send_amount * v_tx.commission_applied) / 100, 2);
    INSERT INTO gains (transaction_id, agent_id, currency_id, gain_amount, commission_percent_applied, created_at)
    VALUES (v_tx.id, v_tx.assigned_agent_id, v_from_cur, v_gain, v_tx.commission_applied, NOW());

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
            'gain_currency',    v_from_code,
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
            'amount', v_gain, 'currency', v_from_code, 'currency_symbol', v_from_symbol,
            'agent_id', v_tx.assigned_agent_id, 'commission_rate', v_tx.commission_applied
        )
    );
END;
$$;

-- ─── Correction des gains enregistrés depuis la migration 009 ──────────────
CREATE TABLE IF NOT EXISTS gains_corrections (
    gain_id          INTEGER PRIMARY KEY REFERENCES gains(id) ON DELETE CASCADE,
    old_currency_id  INTEGER NOT NULL REFERENCES currencies(id),
    old_amount       NUMERIC(20, 2) NOT NULL,
    new_currency_id  INTEGER NOT NULL REFERENCES currencies(id),
    new_amount       NUMERIC(20, 2) NOT NULL,
    corrected_at     TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Aucun gain ne doit être ajouté entre le relevé et la correction
LOCK TABLE gains IN SHARE ROW EXCLUSIVE MODE;

INSERT INTO gains_corrections (gain_id, old_currency_id, old_amount, new_currency_id, new_amount)
SELECT g.id, g.currency_id, g.gain_amount, cf.currency_id,
       ROUND(t.send_amount * g.commission_percent_applied / 100, 2)
FROM gains g
JOIN transactions t ON t.id = g.transaction_id
JOIN countries cf   ON cf.id = t.from_country_id
WHERE EXISTS (SELECT 1 FROM transaction_payouts p WHERE p.transaction_id = t.id)
  AND (g.currency_id <> cf.currency_id
       OR g.gain_amount <> ROUND(t.send_amount * g.commission_percent_applied / 100, 2))
ON CONFLICT (gain_id) DO NOTHING;

WITH fixed AS (
    UPDATE gains g
    SET currency_id = x.new_currency_id, gain_amount = x.new_amount
    FROM gains_corrections x
    WHERE x.gain_id = g.id
      AND g.currency_id = x.old_currency_id AND g.gain_amount = x.old_amount
      AND (x.old_currency_id, x.old_amount) IS DISTINCT FROM (x.new_currency_id, x.new_amount)
    RETURNING g.transaction_id, g.gain_amount
), profits AS (
    UPDATE transaction_profits p
    SET commission_rub = COALESCE(ROUND(f.gain_amount / NULLIF(p.from_internal_rate, 0), 2), 0),
        net_profit_rub = p.gross_margin_rub - COALESCE(ROUND(f.gain_amount / NULLIF(p.from_internal_rate, 0), 2), 0)
    FROM fixed f
    WHERE p.transaction_id = f.transaction_id
    RETURNING 1
)
INSERT INTO history (action_type, actor_type, entity_type, description, metadata)
SELECT 'gains_corrected', 'system', 'gain',
       format('Commissions corrigées : %s gain(s) remis en devise d''envoi', COUNT(*)),
       jsonb_build_object('migration', '012', 'gains', COUNT(*), 'profits', (SELECT COUNT(*) FROM profits))
FROM fixed
HAVING COUNT(*) > 0;

COMMIT;
