// scripts/seed-local-demo.js — données de démonstration pour tester en LOCAL
//
//   npm run db:seed-demo
//
// Ajoute à la base locale (sans rien effacer) :
//   • 8 agents (mot de passe : MoveCash2026!), dont une agente NON validée
//     (« traitement désactivé ») pour tester les restrictions
//   • leurs numéros agréés et leurs soldes
//   • ~26 transactions réparties sur les 10 derniers jours, passées par les vraies
//     fonctions métier (création, validation, multi-redirection, paiement des
//     parts, finalisation) : effectuées, réparties, annulée, expirée, et des
//     transactions en cours aujourd'hui pour tester à la main.
//
// Refuse de s'exécuter si DATABASE_URL ne pointe pas vers localhost, ou si les
// agents de démonstration existent déjà. Tout est fait dans une seule transaction.
const path = require("path");
require("dotenv").config({ path: path.join(__dirname, "..", ".env"), quiet: true });
const { Client } = require("pg");
const bcrypt = require("bcrypt");

const STAFF_PASSWORD = "MoveCash2026!";
const url = process.env.DATABASE_URL || "";
if (!/@(localhost|127\.0\.0\.1)(:\d+)?\//.test(url)) {
  console.error("❌ DATABASE_URL ne pointe pas vers localhost : refus (données de démonstration).");
  process.exit(1);
}

const AGENTS = [
  // clé, nom, e-mail, pays, validé ?
  ["dmitri",  "Dmitri (Russie)",          "dmitri@movecash.local",  "RUS", true],
  ["olga",    "Olga (Russie)",            "olga@movecash.local",    "RUS", true],
  ["kouassi", "Kouassi (Côte d'Ivoire)",  "kouassi@movecash.local", "CIV", true],
  ["awa",     "Awa (Côte d'Ivoire)",      "awa@movecash.local",     "CIV", true],
  ["yao",     "Yao (Côte d'Ivoire)",      "yao@movecash.local",     "CIV", true],
  ["fatou",   "Fatou (Côte d'Ivoire)",    "fatou@movecash.local",   "CIV", false],
  ["mbarga",  "Mbarga (Cameroun)",        "mbarga@movecash.local",  "CMR", true],
  ["ngono",   "Ngono (Cameroun)",         "ngono@movecash.local",   "CMR", true],
];

// Numéros agréés : là où les clients paient l'agent
const NUMBERS = [
  ["dmitri",  "RUS", "Sberbank",     "+7 925 410 22 18"],
  ["dmitri",  "RUS", "Tinkoff",      "+7 925 410 22 19"],
  ["olga",    "RUS", "Sberbank",     "+7 903 771 45 02"],
  ["olga",    "RUS", "Tinkoff",      "+7 903 771 45 03"],
  ["kouassi", "CIV", "Orange Money", "07 48 22 10 31"],
  ["awa",     "CIV", "Wave",         "05 66 31 90 12"],
  ["yao",     "CIV", "MTN Money",    "05 74 18 63 20"],
  ["mbarga",  "CMR", "MTN Money",    "6 77 41 20 18"],
  ["mbarga",  "CMR", "Orange Money", "6 99 12 08 44"],
  ["ngono",   "CMR", "MTN Money",    "6 70 53 81 27"],
];

// Soldes de départ (montant 0 = solde ouvert, à créditer)
const BALANCES = [
  ["dmitri",  "RUB", 0], ["dmitri", "XOF", 3000000], ["dmitri", "XAF", 3000000],
  ["olga",    "RUB", 0], ["olga",   "XOF", 2000000], ["olga",   "XAF", 2000000],
  ["kouassi", "XOF", 1500000], ["kouassi", "RUB", 150000],
  ["awa",     "XOF", 800000],  ["awa",     "RUB", 100000],
  ["yao",     "XOF", 1000000],
  ["fatou",   "XOF", 400000],
  ["mbarga",  "XAF", 1500000], ["mbarga",  "RUB", 120000],
  ["ngono",   "XAF", 900000],
];

const run = async () => {
  const c = new Client({ connectionString: url, ssl: false });
  await c.connect();
  const q = async (sql, params) => (await c.query(sql, params)).rows;
  const one = async (sql, params) => (await q(sql, params))[0];

  try {
    await c.query("BEGIN");
    await c.query("SET LOCAL timezone = 'Africa/Nairobi'");
    await c.query("SET LOCAL client_min_messages = warning");

    if (await one(`SELECT 1 FROM agents WHERE email = 'dmitri@movecash.local'`)) {
      throw new Error("les données de démonstration sont déjà présentes (agent dmitri@movecash.local).");
    }
    if (!(await one(`SELECT to_regclass('public.balance_movements') AS t`)).t) {
      throw new Error("migrations 009 et 010 nécessaires : lancez d'abord npm run db:migrate.");
    }

    // ── Références ──────────────────────────────────────────────────────────
    const adminId = (await one(`SELECT id FROM admins ORDER BY id LIMIT 1`))?.id;
    if (!adminId) throw new Error("aucun admin en base (npm run db:reset-local -- --yes ?)");
    const country = Object.fromEntries((await q(`SELECT code, id FROM countries`)).map((r) => [r.code, r.id]));
    const method = {};
    for (const r of await q(`SELECT c.code, pm.method, pm.id FROM payment_methods pm JOIN countries c ON c.id = pm.country_id`)) {
      (method[r.code] ||= {})[r.method] = r.id;
    }
    for (const [cc, m] of [["RUS", "Sberbank"], ["RUS", "Tinkoff"], ["CIV", "Orange Money"], ["CIV", "Wave"], ["CMR", "MTN Money"], ["CMR", "Orange Money"]]) {
      if (!method[cc]?.[m]) throw new Error(`moyen de paiement manquant : ${m} (${cc})`);
    }
    const A = {
      ivan: (await one(`SELECT id FROM agents WHERE email = 'agent.ru@movecash.local'`))?.id,
      aminata: (await one(`SELECT id FROM agents WHERE email = 'agent.ci@movecash.local'`))?.id,
    };
    if (!A.ivan || !A.aminata) throw new Error("agents de base absents (agent.ru / agent.ci) : npm run db:reset-local -- --yes ?");

    // ── Datation : chaque étape est datée dans le passé ─────────────────────
    const TRACKED = {
      balance_movements: "created_at", transaction_payouts: "paid_at", gains: "created_at",
      history: "created_at", transaction_events: "created_at", balance_transactions: "created_at",
    };
    const marks = {};
    const mark = async () => {
      for (const t of Object.keys(TRACKED)) marks[t] = (await one(`SELECT COALESCE(MAX(id), 0) AS m FROM ${t}`)).m;
    };
    // Lignes créées depuis la dernière marque → datées à `at`
    const stamp = async (at) => {
      for (const [t, col] of Object.entries(TRACKED)) await q(`UPDATE ${t} SET ${col} = $1 WHERE id > $2`, [at, marks[t]]);
      await mark();
    };
    const day = async (daysAgo, hhmm) => (await one(`SELECT ((CURRENT_DATE - $1::int) + $2::time)::text AS t`, [daysAgo, hhmm])).t;
    const ago = async (minutes) => (await one(`SELECT (LOCALTIMESTAMP - make_interval(mins => $1))::text AS t`, [minutes])).t;
    const plus = async (at, minutes) => (await one(`SELECT ($1::timestamp + make_interval(mins => $2))::text AS t`, [at, minutes])).t;

    const dateTx = async (txId, created, done) => {
      await q(
        `UPDATE transactions SET
           created_at   = $2,
           updated_at   = $3,
           expires_at   = CASE WHEN expires_at IS NULL THEN NULL
                               WHEN status = 'en_attente' THEN LOCALTIMESTAMP + INTERVAL '7 days'
                               ELSE $2::timestamp + INTERVAL '5 minutes' END,
           completed_at = CASE WHEN status = 'effectuee' THEN $3::timestamp END,
           cancelled_at = CASE WHEN status = 'annulee'   THEN $3::timestamp END
         WHERE id = $1`,
        [txId, created, done]
      );
      await q(
        `UPDATE redirections SET
           created_at   = $2::timestamp + INTERVAL '10 minutes',
           updated_at   = $3,
           processed_at = CASE WHEN processed_at IS NOT NULL THEN $3::timestamp END,
           paid_at      = CASE WHEN paid_at      IS NOT NULL THEN $3::timestamp END,
           cancelled_at = CASE WHEN cancelled_at IS NOT NULL THEN $3::timestamp END
         WHERE transaction_id = $1`,
        [txId, created, done]
      );
      await stamp(done);
    };

    await mark();
    const start = await day(10, "08:30");

    // ── Agents, numéros, soldes ─────────────────────────────────────────────
    const hash = await bcrypt.hash(STAFF_PASSWORD, 10);
    for (const [key, name, email, cc, validated] of AGENTS) {
      A[key] = (await one(
        `INSERT INTO agents (name, email, password, country_id, can_process, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $6) RETURNING id`,
        [name, email, hash, country[cc], validated, start]
      )).id;
    }
    for (const [key, cc, m, number] of NUMBERS) {
      await q(
        `INSERT INTO authorized_numbers (agent_id, country_id, payment_method_id, number, label)
         VALUES ($1, $2, $3, $4, $5)`,
        [A[key], country[cc], method[cc][m], number, `${m} ${AGENTS.find((a) => a[0] === key)[1].split(" ")[0]}`]
      );
    }
    for (const [key, code, amount] of BALANCES) {
      if (amount > 0) {
        await q(`SELECT set_balance_context($1::jsonb)`, [
          JSON.stringify({ kind: "initial", description: "Solde initial", actor_type: "admin", actor_id: adminId }),
        ]);
      }
      const { id } = await one(
        `INSERT INTO balances (agent_id, currency_id, amount, created_at)
         VALUES ($1, (SELECT id FROM currencies WHERE code = $2), $3, $4) RETURNING id`,
        [A[key], code, amount, start]
      );
      if (amount > 0) {
        await q(`INSERT INTO balance_transactions (balance_id, amount, type, description) VALUES ($1, $2, 'credit', 'Solde initial')`, [id, amount]);
      }
    }
    await stamp(start);

    // ── Opérations de l'admin (comme l'API : contexte, journal, historique) ──
    const adminMove = async (key, code, amount, description, at) => {
      const b = await one(
        `SELECT b.id, b.amount FROM balances b JOIN currencies c ON c.id = b.currency_id
         WHERE b.agent_id = $1 AND c.code = $2 AND b.deleted_at IS NULL`,
        [A[key], code]
      );
      const type = amount > 0 ? "credit" : "debit";
      await q(`SELECT set_balance_context($1::jsonb)`, [
        JSON.stringify({ kind: type, description, actor_type: "admin", actor_id: adminId }),
      ]);
      await q(`UPDATE balances SET amount = amount + $1, last_updated = LOCALTIMESTAMP WHERE id = $2`, [amount, b.id]);
      await q(`INSERT INTO balance_transactions (balance_id, amount, type, description) VALUES ($1, $2, $3, $4)`, [b.id, Math.abs(amount), type, description]);
      await q(
        `INSERT INTO history (action_type, actor_type, actor_id, entity_type, entity_id, description, metadata)
         VALUES ($1, 'admin', $2, 'balance', $3, $4, $5)`,
        [type, adminId, b.id, description, JSON.stringify({
          amount: Math.abs(amount), currency_code: code, old_amount: b.amount, new_amount: Number(b.amount) + amount,
        })]
      );
      await stamp(at);
    };

    // ── Transactions ────────────────────────────────────────────────────────
    const ruPhone = (n) => `+7 916 ${String(200 + n).padStart(3, "0")} ${String(10 + n).padStart(2, "0")} ${String(40 + n).padStart(2, "0")}`;
    const ciPhone = (n) => `07 ${String(40 + n).padStart(2, "0")} ${String(11 + n).padStart(2, "0")} 22 ${String(30 + n).padStart(2, "0")}`;
    const cmPhone = (n) => `6 7${n % 10} ${String(20 + n).padStart(2, "0")} 45 ${String(10 + n).padStart(2, "0")}`;
    const phoneOf = (cc, n) => (cc === "RUS" ? ruPhone(n) : cc === "CIV" ? ciPhone(n) : cmPhone(n));
    let n = 0;

    // Transaction saisie par un agent (déjà validée)
    const agentTx = async (key, from, to, sm, rm, amount) => {
      n += 1;
      return (await one(
        `SELECT create_agent_transaction($1, $2, $3, $4, $5, $6, $7, $8) AS r`,
        [A[key], country[from], country[to], phoneOf(from, n), phoneOf(to, n), method[from][sm], method[to][rm], amount]
      )).r.transaction;
    };
    // Transaction d'un client (en attente de paiement) ; agent choisi par la plateforme
    const clientTx = async (from, to, sm, rm, amount) => {
      n += 1;
      const r = (await one(
        `SELECT create_transaction($1, $2, $3, $4, $5, $6, $7) AS r`,
        [country[from], country[to], phoneOf(from, n), phoneOf(to, n), method[from][sm], method[to][rm], amount]
      )).r;
      return { ...r.transaction, agent_id: r.agent.id };
    };
    const validate = (tx) => q(`SELECT validate_transaction_by_client($1)`, [tx.id]);
    const split = async (tx, parts, reason) =>
      (await one(`SELECT create_redirection($1, $2::jsonb, $3, $4, 'admin') AS r`, [
        tx.id,
        JSON.stringify(parts.map(([key, amount]) => (amount ? { to_agent_id: A[key], amount } : { to_agent_id: A[key] }))),
        reason,
        adminId,
      ])).r.parts.map((p) => p.redirection.id);
    const accept = (rid, key) => q(`SELECT accept_redirection($1, $2, 'agent')`, [rid, A[key]]);
    const reject = (rid, key) => q(`SELECT reject_redirection($1, $2, 'agent')`, [rid, A[key]]);
    const payPart = (rid, key) => q(`SELECT pay_redirection($1, $2, 'agent')`, [rid, A[key]]);
    const finalizeBy = (tx, key) => q(`SELECT finalize_transaction($1, 'agent', $2)`, [tx.id, A[key]]);
    const finalizeById = (tx, agentId) => q(`SELECT finalize_transaction($1, 'agent', $2)`, [tx.id, agentId]);
    const finalizeAdmin = (tx) => q(`SELECT finalize_transaction($1, 'admin', $2)`, [tx.id, adminId]);
    const cancel = async (tx, reason) => {
      await q(`UPDATE transactions SET status = 'annulee', cancelled_at = LOCALTIMESTAMP WHERE id = $1`, [tx.id]);
      await q(`UPDATE redirections SET status = 'cancelled', cancelled_at = LOCALTIMESTAMP WHERE transaction_id = $1 AND status IN ('pending', 'accepted')`, [tx.id]);
      await q(
        `INSERT INTO history (action_type, actor_type, actor_id, entity_type, entity_id, description, metadata)
         VALUES ('transaction_cancelled', 'admin', $1, 'transaction', $2, $3, $4)`,
        [adminId, tx.id, `Transaction annulée par admin: ${reason}`, JSON.stringify({ transaction_id: tx.id, reason })]
      );
    };
    const expire = (tx) => q(`UPDATE transactions SET status = 'expiree' WHERE id = $1`, [tx.id]);

    const summary = [];
    const log = (label, tx) => summary.push(`${tx.tracking_code}  ${label}`);
    let tx, parts;

    // J-10 : approvisionnement d'Aminata (son solde XOF était à 0)
    await adminMove("aminata", "XOF", 800000, "Approvisionnement Orange Money", await day(10, "09:00"));

    // J-9
    tx = await agentTx("ivan", "RUS", "CIV", "Sberbank", "Orange Money", 15000);
    await finalizeBy(tx, "ivan");
    await dateTx(tx.id, await day(9, "09:12"), await day(9, "09:40")); log("effectuée par Ivan", tx);

    tx = await agentTx("dmitri", "RUS", "CMR", "Tinkoff", "MTN Money", 20000);
    await finalizeBy(tx, "dmitri");
    await dateTx(tx.id, await day(9, "14:05"), await day(9, "14:31")); log("effectuée par Dmitri", tx);

    // J-8 : répartie entre Kouassi, Awa et Olga
    tx = await agentTx("olga", "RUS", "CIV", "Tinkoff", "Wave", 30000);
    parts = await split(tx, [["kouassi", 100000], ["awa", 80000]], "Montant trop élevé pour un seul agent");
    await accept(parts[0], "kouassi"); await accept(parts[1], "awa");
    await payPart(parts[0], "kouassi"); await payPart(parts[1], "awa");
    await finalizeBy(tx, "olga");
    await dateTx(tx.id, await day(8, "10:02"), await day(8, "11:15")); log("répartie : Kouassi + Awa + Olga, effectuée", tx);

    tx = await clientTx("RUS", "CIV", "Sberbank", "Orange Money", 8000);
    await validate(tx); await finalizeAdmin(tx);
    await dateTx(tx.id, await day(8, "16:20"), await day(8, "16:48")); log("client, effectuée par l'admin", tx);

    // J-7
    tx = await agentTx("ivan", "RUS", "CMR", "Sberbank", "MTN Money", 12000);
    await finalizeBy(tx, "ivan");
    await dateTx(tx.id, await day(7, "08:45"), await day(7, "09:10")); log("effectuée par Ivan", tx);

    tx = await agentTx("kouassi", "CIV", "RUS", "Orange Money", "Sberbank", 150000);
    await finalizeBy(tx, "kouassi");
    await dateTx(tx.id, await day(7, "12:30"), await day(7, "12:52")); log("Côte d'Ivoire → Russie, effectuée par Kouassi", tx);

    // J-6 : entièrement confiée à Yao
    tx = await agentTx("dmitri", "RUS", "CIV", "Tinkoff", "Orange Money", 50000);
    parts = await split(tx, [["yao"]], "Dmitri n'a pas de liquidité Orange Money");
    await accept(parts[0], "yao"); await payPart(parts[0], "yao");
    await dateTx(tx.id, await day(6, "11:00"), await day(6, "11:47")); log("entièrement redirigée vers Yao, effectuée", tx);

    tx = await clientTx("RUS", "CMR", "Tinkoff", "MTN Money", 5000);
    await validate(tx); await cancel(tx, "Demande du client");
    await dateTx(tx.id, await day(6, "15:10"), await day(6, "15:30")); log("client, annulée", tx);

    // J-5
    tx = await agentTx("olga", "RUS", "CIV", "Sberbank", "Wave", 25000);
    await finalizeBy(tx, "olga");
    await dateTx(tx.id, await day(5, "09:30"), await day(5, "10:05")); log("effectuée par Olga", tx);

    tx = await clientTx("RUS", "CIV", "Sberbank", "Wave", 6000);
    await expire(tx);
    await dateTx(tx.id, await day(5, "13:00"), await day(5, "13:05")); log("client, expirée (jamais payée)", tx);

    await adminMove("awa", "XOF", 300000, "Approvisionnement Wave", await day(5, "17:00"));

    // J-4 : répartie, Kouassi refuse → Ivan paie le reste
    tx = await agentTx("ivan", "RUS", "CIV", "Tinkoff", "Orange Money", 40000);
    parts = await split(tx, [["aminata", 150000], ["kouassi", 100000]], "Répartition des liquidités");
    await accept(parts[0], "aminata"); await payPart(parts[0], "aminata");
    await reject(parts[1], "kouassi");
    await finalizeBy(tx, "ivan");
    await dateTx(tx.id, await day(4, "10:15"), await day(4, "12:02")); log("répartie, Kouassi refuse, Ivan paie le reste", tx);

    tx = await agentTx("mbarga", "CMR", "RUS", "MTN Money", "Tinkoff", 200000);
    await finalizeBy(tx, "mbarga");
    await dateTx(tx.id, await day(4, "15:40"), await day(4, "16:00")); log("Cameroun → Russie, effectuée par Mbarga", tx);

    // J-3 : tout redirigé vers Mbarga et Ngono, la 2e part clôture
    tx = await agentTx("dmitri", "RUS", "CMR", "Sberbank", "MTN Money", 35000);
    parts = await split(tx, [["mbarga", 120000], ["ngono"]], "Dmitri sans liquidité MTN");
    await accept(parts[0], "mbarga"); await accept(parts[1], "ngono");
    await payPart(parts[0], "mbarga"); await payPart(parts[1], "ngono");
    await dateTx(tx.id, await day(3, "09:05"), await day(3, "10:20")); log("répartie Mbarga + Ngono, effectuée", tx);

    tx = await agentTx("awa", "CIV", "RUS", "Wave", "Sberbank", 80000);
    await finalizeBy(tx, "awa");
    await dateTx(tx.id, await day(3, "14:10"), await day(3, "14:25")); log("Côte d'Ivoire → Russie, effectuée par Awa", tx);

    // J-2
    tx = await agentTx("olga", "RUS", "CIV", "Tinkoff", "Orange Money", 18000);
    await finalizeAdmin(tx);
    await dateTx(tx.id, await day(2, "11:30"), await day(2, "11:58")); log("effectuée par l'admin", tx);

    await adminMove("yao", "XOF", -50000, "Retrait espèces", await day(2, "18:00"));

    // J-1
    tx = await agentTx("ivan", "RUS", "CIV", "Sberbank", "Orange Money", 22000);
    await finalizeBy(tx, "ivan");
    await dateTx(tx.id, await day(1, "10:00"), await day(1, "10:25")); log("effectuée par Ivan", tx);

    tx = await clientTx("RUS", "CMR", "Sberbank", "Orange Money", 9000);
    await validate(tx); await finalizeById(tx, tx.agent_id);
    await dateTx(tx.id, await day(1, "16:30"), await day(1, "16:55")); log("client, effectuée par son agent", tx);

    // Aujourd'hui : transactions en cours, à traiter à la main
    tx = await agentTx("ivan", "RUS", "CIV", "Tinkoff", "Orange Money", 60000);
    parts = await split(tx, [["aminata", 200000], ["fatou", 100000]], "Gros montant");
    await accept(parts[1], "fatou");
    await dateTx(tx.id, await ago(90), await ago(80));
    log("EN COURS : part d'Aminata en attente, part de Fatou acceptée (Fatou non validée → « J'ai payé » grisé), reste à Ivan", tx);

    tx = await agentTx("dmitri", "RUS", "CIV", "Sberbank", "Wave", 20000);
    await split(tx, [["kouassi"]], "Dmitri indisponible");
    await dateTx(tx.id, await ago(60), await ago(55)); log("EN COURS : entièrement confiée à Kouassi, en attente de sa réponse", tx);

    tx = await agentTx("olga", "RUS", "CMR", "Tinkoff", "MTN Money", 15000);
    parts = await split(tx, [["ngono", 50000]], "Répartition");
    await accept(parts[0], "ngono");
    await dateTx(tx.id, await ago(45), await ago(40)); log("EN COURS : part de Ngono acceptée (à payer), reste à Olga", tx);

    tx = await agentTx("ivan", "RUS", "CIV", "Sberbank", "Orange Money", 10000);
    await dateTx(tx.id, await ago(30), await ago(30)); log("EN COURS : validée, sans redirection (à effectuer ou rediriger)", tx);

    tx = await agentTx("mbarga", "CMR", "RUS", "Orange Money", "Sberbank", 100000);
    await dateTx(tx.id, await ago(25), await ago(25)); log("EN COURS : Cameroun → Russie, validée (Mbarga)", tx);

    tx = await clientTx("RUS", "CMR", "Sberbank", "MTN Money", 12000);
    await validate(tx);
    await dateTx(tx.id, await ago(20), await ago(18)); log("EN COURS : client a payé, à effectuer", tx);

    tx = await clientTx("RUS", "CIV", "Tinkoff", "Orange Money", 7000);
    await dateTx(tx.id, await ago(10), await ago(10)); log("EN ATTENTE : client pas encore payé (expire dans 7 jours)", tx);

    await c.query("COMMIT");

    const counts = await one(
      `SELECT (SELECT COUNT(*) FROM agents WHERE deleted_at IS NULL)::INT AS agents,
              (SELECT COUNT(*) FROM transactions)::INT AS transactions,
              (SELECT COUNT(*) FROM balance_movements)::INT AS movements`
    );
    console.log(`\n✅ Données de démonstration ajoutées : ${counts.agents} agents, ${counts.transactions} transactions, ${counts.movements} mouvements de soldes.\n`);
    console.log(`Agents ajoutés (mot de passe : ${STAFF_PASSWORD}) — http://localhost:5173/login`);
    for (const [, name, email, , validated] of AGENTS) console.log(`   ${email.padEnd(26)} ${name}${validated ? "" : "  ← NON validée"}`);
    console.log("\nTransactions :");
    for (const line of summary) console.log(`   ${line}`);
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    console.error(`❌ ${err.message}\n   Rien n'a été modifié.`);
    process.exitCode = 1;
  } finally {
    await c.end();
  }
};

run();
