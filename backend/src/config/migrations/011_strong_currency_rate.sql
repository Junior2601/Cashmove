-- ===================================================================
-- MIGRATION 011 — Taux interne des devises plus fortes que le rouble (USD…)
-- ===================================================================
-- À exécuter après 010_balance_movements.sql. Idempotente.
--
-- Avant : 1 RUB = (taux client RUB→devise + 0,20) devise, pour toutes les devises.
--   XOF / XAF : 6,90 + 0,20 = 7,10              → correct
--   USD       : 0,0125 + 0,20 = 0,2125          → 1 000 $ valaient 4 705,88 ₽ (faux)
--
-- Maintenant, l'écart de 0,20 s'applique à la cotation « naturelle » :
--   • devise plus faible que le rouble (XOF, XAF…) : inchangé
--       1 RUB = (taux RUB→devise + 0,20) devise
--   • devise plus forte que le rouble (USD, EUR…) :
--       1 devise = (taux devise→RUB + 0,20) RUB          ex. 1 $ = 80 + 0,20 = 80,20 ₽
--     (sans taux devise→RUB actif : 1 / taux RUB→devise, + 0,20)
-- Une devise est « plus forte » si son taux RUB→devise est < 1 (ou, à défaut,
-- si son taux devise→RUB est > 1).
--
-- Les valeurs déjà figées avec l'ancien taux sont recalculées pour ces devises :
-- lignes des instantanés de soldes (balance_snapshots) et bénéfices des
-- transactions effectuées (transaction_profits), aux taux actuels.
-- ===================================================================

BEGIN;

-- Taux client actifs avec le rouble (NULL s'il n'y en a pas)
CREATE OR REPLACE FUNCTION rate_from_rub(p_currency_id INT)   -- 1 RUB = x devise
RETURNS NUMERIC
LANGUAGE sql STABLE
AS $$
    SELECT r.rate FROM rates r
    JOIN currencies rub ON rub.id = r.from_currency_id AND rub.code = 'RUB'
    WHERE r.to_currency_id = p_currency_id AND r.is_active AND r.deleted_at IS NULL
    LIMIT 1
$$;

CREATE OR REPLACE FUNCTION rate_to_rub(p_currency_id INT)     -- 1 devise = x RUB
RETURNS NUMERIC
LANGUAGE sql STABLE
AS $$
    SELECT r.rate FROM rates r
    JOIN currencies rub ON rub.id = r.to_currency_id AND rub.code = 'RUB'
    WHERE r.from_currency_id = p_currency_id AND r.is_active AND r.deleted_at IS NULL
    LIMIT 1
$$;

-- Devise plus forte que le rouble (USD, EUR…) ?
CREATE OR REPLACE FUNCTION is_strong_currency(p_currency_id INT)
RETURNS BOOLEAN
LANGUAGE sql STABLE
AS $$
    SELECT CASE
             WHEN (SELECT code FROM currencies WHERE id = p_currency_id) IS DISTINCT FROM 'RUB'
             THEN COALESCE(rate_from_rub(p_currency_id) < 1, rate_to_rub(p_currency_id) > 1, false)
             ELSE false
           END
$$;

-- Valeur interne d'une unité de la devise, en RUB
CREATE OR REPLACE FUNCTION rub_per_unit(p_currency_id INT)
RETURNS NUMERIC
LANGUAGE sql STABLE
AS $$
    SELECT CASE
             WHEN c.code = 'RUB' THEN 1::NUMERIC
             WHEN is_strong_currency(c.id)
               THEN COALESCE(rate_to_rub(c.id), 1 / NULLIF(rate_from_rub(c.id), 0)) + profit_spread()
             ELSE 1 / NULLIF(rate_from_rub(c.id) + profit_spread(), 0)
           END
    FROM currencies c
    WHERE c.id = p_currency_id
$$;

-- Taux interne : 1 RUB = x devise (NULL si la devise n'a pas de taux avec le rouble)
CREATE OR REPLACE FUNCTION internal_rate_from_rub(p_currency_id INT)
RETURNS NUMERIC
LANGUAGE sql STABLE
AS $$
    SELECT CASE
             WHEN c.code = 'RUB' THEN 1::NUMERIC
             WHEN is_strong_currency(c.id) THEN 1 / NULLIF(rub_per_unit(c.id), 0)
             ELSE rate_from_rub(c.id) + profit_spread()       -- inchangé (XOF, XAF…)
           END
    FROM currencies c
    WHERE c.id = p_currency_id
$$;

-- Valeur en RUB d'un montant (NULL si la devise n'a pas de taux avec le rouble)
CREATE OR REPLACE FUNCTION rub_value(p_amount NUMERIC, p_currency_id INT)
RETURNS NUMERIC
LANGUAGE sql STABLE
AS $$
    SELECT ROUND(
             CASE WHEN is_strong_currency(p_currency_id)
                  THEN p_amount * rub_per_unit(p_currency_id)
                  ELSE p_amount / NULLIF(internal_rate_from_rub(p_currency_id), 0)   -- inchangé
             END, 2)
$$;

-- ─── Instantanés de soldes : lignes en devise forte revalorisées ───────────
UPDATE balance_snapshots s
SET detail    = x.detail,
    total_rub = s.total_rub + x.delta
FROM (
    SELECT s2.id,
           jsonb_agg(
             CASE WHEN v.fix THEN t.e || jsonb_build_object('amount_rub', v.new_rub) ELSE t.e END
             ORDER BY t.ord
           ) AS detail,
           SUM(CASE WHEN v.fix THEN v.new_rub - COALESCE((t.e->>'amount_rub')::NUMERIC, 0) ELSE 0 END) AS delta
    FROM balance_snapshots s2
    CROSS JOIN LATERAL jsonb_array_elements(s2.detail) WITH ORDINALITY AS t(e, ord)
    LEFT JOIN currencies c ON c.code = t.e->>'currency'
    CROSS JOIN LATERAL (
        SELECT rub_value((t.e->>'amount')::NUMERIC, c.id) AS new_rub
    ) n
    CROSS JOIN LATERAL (
        SELECT COALESCE(is_strong_currency(c.id), false) AND n.new_rub IS NOT NULL AS fix, n.new_rub
    ) v
    WHERE jsonb_typeof(s2.detail) = 'array'
    GROUP BY s2.id
) x
WHERE x.id = s.id AND x.delta <> 0;

-- ─── Bénéfices figés des transactions en devise forte ─────────────────────
DO $$
DECLARE r RECORD;
BEGIN
    FOR r IN
        SELECT t.id
        FROM transactions t
        JOIN countries cf ON cf.id = t.from_country_id
        JOIN countries ct ON ct.id = t.to_country_id
        WHERE t.status = 'effectuee'
          AND (is_strong_currency(cf.currency_id) OR is_strong_currency(ct.currency_id))
    LOOP
        PERFORM compute_transaction_profit(r.id);
    END LOOP;
END $$;

COMMIT;
