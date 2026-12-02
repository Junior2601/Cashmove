const db = require("../config/db");
const BalanceModel = require("../models/balance.model");
const BalanceMovementModel = require("../models/balanceMovement.model");
const AgentModel = require("../models/agent.model");
const CurrencyModel = require("../models/currency.model");
const History = require("../models/history.model");

// Tout mouvement manuel d'un solde est journalisé : le calcul du bénéfice
// (profit_days, migration 006) l'exclut. Sans ce journal, un approvisionnement
// de l'admin était compté comme un bénéfice.
const logMovement = (client, balanceId, amount, type, description) =>
  client.query(
    `INSERT INTO balance_transactions (balance_id, amount, type, description, created_at)
     VALUES ($1, $2, $3, $4, CURRENT_TIMESTAMP)`,
    [balanceId, amount, type, description]
  );

// Historique des soldes (migration 010) : le déclencheur sur balances enregistre
// chaque modification dans balance_movements ; on lui donne ici son contexte
// (type, libellé, auteur), à poser juste avant la modification.
const setMovementContext = (client, kind, description, userRole, userId) =>
  client.query(`SELECT set_balance_context($1::jsonb)`, [
    JSON.stringify({ kind, description, actor_type: userRole, actor_id: userId || null }),
  ]);

class BalanceService {
  // CREATE - sans transaction (vérifications + insertion unique)
  static async createBalance(data, userRole, userId) {
    // Seul admin peut créer une balance explicitement
    if (userRole !== "admin") throw new Error("Accès refusé");

    const { agent_id, currency_id, amount } = data;

    const agent = await AgentModel.findById(agent_id);
    if (!agent) throw new Error("Agent non trouvé");

    const currency = await CurrencyModel.findById(currency_id);
    if (!currency) throw new Error("Devise non trouvée");

    const existing = await BalanceModel.hasBalance(agent_id, currency_id);
    if (existing) throw new Error("Une balance existe déjà pour cet agent avec cette devise");

    const initial = Number(amount ?? 0);
    const client = await db.getClient();
    try {
      await client.query("BEGIN");
      await setMovementContext(client, "initial", "Solde initial", userRole, userId);
      const created = await BalanceModel.create({ agent_id, currency_id, amount: initial }, client);
      if (initial > 0) await logMovement(client, created.id, initial, "credit", "Solde initial");
      await client.query("COMMIT");
      return created;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  // READ - selon rôle
  static async getAllBalances(userRole, userId) {
    if (userRole === "admin") {
      return await BalanceModel.findAllForAdmin();
    }
    if (userRole === "semi-admin") {
      return await BalanceModel.findAllForSemiAdmin();
    }
    if (userRole === "agent") {
      return await BalanceModel.findByAgent(userId);
    }
    throw new Error("Rôle non autorisé");
  }

  static async getBalanceById(id, userRole, userId) {
    const balance = await BalanceModel.findById(id);
    if (!balance) throw new Error("Balance non trouvée");

    if (userRole === "admin" || userRole === "semi-admin") {
      return balance;
    }
    if (userRole === "agent") {
      if (balance.agent_id !== userId) {
        throw new Error("Vous ne pouvez voir que vos propres balances");
      }
      return balance;
    }
    throw new Error("Accès non autorisé");
  }

  static async getBalancesByAgent(agentId, userRole, userId) {
    const agent = await AgentModel.findById(agentId);
    if (!agent) throw new Error("Agent non trouvé");

    if (userRole === "admin" || userRole === "semi-admin") {
      return await BalanceModel.findByAgent(agentId);
    }
    if (userRole === "agent") {
      if (parseInt(agentId) !== userId) {
        throw new Error("Vous ne pouvez voir que vos propres balances");
      }
      return await BalanceModel.findByAgent(agentId);
    }
    throw new Error("Accès non autorisé");
  }

  static async getTotalBalanceByAgent(agentId, userRole, userId) {
    const agent = await AgentModel.findById(agentId);
    if (!agent) throw new Error("Agent non trouvé");

    if (userRole === "admin" || userRole === "semi-admin") {
      const total = await BalanceModel.getTotalBalanceByAgent(agentId);
      return { agent_id: parseInt(agentId), agent_name: agent.name, total_balance: total };
    }
    if (userRole === "agent") {
      if (parseInt(agentId) !== userId) {
        throw new Error("Vous ne pouvez voir que vos propres balances");
      }
      const total = await BalanceModel.getTotalBalanceByAgent(agentId);
      return { agent_id: parseInt(agentId), agent_name: agent.name, total_balance: total };
    }
    throw new Error("Accès non autorisé");
  }

  static async getBalancesByCurrency(currencyId, userRole) {
    if (userRole !== "admin") throw new Error("Accès refusé");
    const currency = await CurrencyModel.findById(currencyId);
    if (!currency) throw new Error("Devise non trouvée");
    return await BalanceModel.getBalancesByCurrency(currencyId);
  }

  // HISTORIQUE DES MOUVEMENTS (migration 010)
  //   agent              → uniquement ses propres soldes (agent_id imposé)
  //   admin / semi-admin → tous les agents, filtre agent_id facultatif
  static async getMovements(query, userRole, userId) {
    if (!["admin", "semi-admin", "agent"].includes(userRole)) throw new Error("Accès refusé");

    const int = (v) => {
      const n = Number.parseInt(v, 10);
      return Number.isInteger(n) && n > 0 ? n : null;
    };
    const date = (v) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

    const filters = {
      agent_id: userRole === "agent" ? userId : int(query.agent_id),
      currency_id: int(query.currency_id),
      balance_id: int(query.balance_id),
      type: BalanceMovementModel.TYPE_FILTERS[query.type] ? query.type : null,
      search: typeof query.search === "string" ? query.search.trim().slice(0, 40) || null : null,
      from: date(query.from),
      to: date(query.to),
    };
    const page = Math.max(1, int(query.page) || 1);
    const limit = Math.min(100, int(query.limit) || 30);

    const [{ rows, total, summary }, balances] = await Promise.all([
      BalanceMovementModel.list(filters, page, limit),
      BalanceMovementModel.currentBalances(filters),
    ]);

    return {
      rows,
      summary,
      balances,
      scope: filters.agent_id ? "agent" : "all",
      pagination: { page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)) },
    };
  }

  // UPDATE (direct amount) - avec transaction
  static async updateBalanceAmount(id, amount, userRole, userId) {
    if (userRole !== "admin") throw new Error("Accès refusé");
    if (amount < 0) throw new Error("Le montant ne peut pas être négatif");

    const client = await db.getClient();
    try {
      await client.query("BEGIN");
      const balance = await BalanceModel.findById(id, client);
      if (!balance) throw new Error("Balance non trouvée");
      await setMovementContext(client, "adjust", `Solde fixé à ${amount}`, userRole, userId);
      const updated = await BalanceModel.updateAmount(id, amount, client);
      const diff = Number(updated.amount) - Number(balance.amount);
      if (diff !== 0) {
        await logMovement(client, id, Math.abs(diff), diff > 0 ? "credit" : "debit", `Ajustement du solde à ${amount}`);
      }

      await History.create(
        {
          action_type: "update",
          actor_type: userRole,
          actor_id: userId || null,
          entity_type: "balance",
          entity_id: id,
          description: `Solde ajusté à ${amount}`,
          metadata: {
            amount,
            currency_code: balance.currency_code,
            agent_name: balance.agent_name,
            old_amount: balance.amount,
            new_amount: updated.amount,
          },
        },
        client
      );

      await client.query("COMMIT");
      return updated;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  // CREDIT - avec transaction et historique
  static async creditBalance(id, amount, description, userRole, userId) {
    if (userRole !== "admin") throw new Error("Accès refusé");
    if (!amount || amount <= 0) throw new Error("Montant valide requis pour le crédit");

    const client = await db.getClient();
    try {
      await client.query("BEGIN");
      const balance = await BalanceModel.findById(id, client);
      if (!balance) throw new Error("Balance non trouvée");

      await setMovementContext(client, "credit", description || "Crédit manuel", userRole, userId);
      const updated = await BalanceModel.atomicAddAmount(id, amount, client);

      // Historique unifié
      await History.create(
        {
          action_type: "credit",
          actor_type: userRole,
          actor_id: userId || null,
          entity_type: "balance",
          entity_id: id,
          description: description || `Crédit de ${amount}`,
          metadata: {
            amount,
            currency_code: balance.currency_code,
            agent_name: balance.agent_name,
            old_amount: balance.amount,
            new_amount: updated.amount,
          },
        },
        client
      );

      await logMovement(client, id, amount, "credit", description || `Crédit de ${amount}`);
      await client.query("COMMIT");
      return updated;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  // DEBIT - avec transaction et vérification de solde
  static async debitBalance(id, amount, description, userRole, userId) {
    if (userRole !== "admin") throw new Error("Accès refusé");
    if (!amount || amount <= 0) throw new Error("Montant valide requis pour le débit");

    const client = await db.getClient();
    try {
      await client.query("BEGIN");
      const balance = await BalanceModel.findById(id, client);
      if (!balance) throw new Error("Balance non trouvée");

      const currentAmount = await BalanceModel.getAmountForUpdate(id, client);
      if (currentAmount < amount) {
        throw new Error(`Solde insuffisant. Solde actuel: ${currentAmount}, débit demandé: ${amount}`);
      }
      await setMovementContext(client, "debit", description || "Débit manuel", userRole, userId);
      const updated = await BalanceModel.atomicAddAmount(id, -amount, client);

      // Historique unifié
      await History.create(
        {
          action_type: "debit",
          actor_type: userRole,
          actor_id: userId || null,
          entity_type: "balance",
          entity_id: id,
          description: description || `Débit de ${amount}`,
          metadata: {
            amount,
            currency_code: balance.currency_code,
            agent_name: balance.agent_name,
            old_amount: currentAmount,
            new_amount: updated.amount,
          },
        },
        client
      );

      await logMovement(client, id, amount, "debit", description || `Débit de ${amount}`);
      await client.query("COMMIT");
      return updated;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  // SOFT DELETE - avec transaction
  static async softDeleteBalance(id, userRole, userId) {
    if (userRole !== "admin") throw new Error("Accès refusé");
    const client = await db.getClient();
    try {
      await client.query("BEGIN");
      const balance = await BalanceModel.findById(id, client);
      if (!balance) throw new Error("Balance non trouvée");
      await setMovementContext(client, "removed", "Solde supprimé", userRole, userId);
      const deleted = await BalanceModel.softDelete(id, client);
      if (Number(balance.amount) > 0) {
        await logMovement(client, id, Number(balance.amount), "debit", "Solde supprimé");
      }

      await History.create(
        {
          action_type: "delete",
          actor_type: userRole,
          actor_id: userId || null,
          entity_type: "balance",
          entity_id: id,
          description: `Balance supprimée (${balance.agent_name} / ${balance.currency_code})`,
          metadata: {
            currency_code: balance.currency_code,
            agent_name: balance.agent_name,
            amount: balance.amount,
          },
        },
        client
      );

      await client.query("COMMIT");
      return deleted;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  // HARD DELETE - avec transaction
  static async hardDeleteBalance(id, userRole) {
    if (userRole !== "admin") throw new Error("Accès refusé");
    const client = await db.getClient();
    try {
      await client.query("BEGIN");
      const balance = await BalanceModel.findById(id, client);
      if (!balance) throw new Error("Balance non trouvée");
      await BalanceModel.hardDelete(id, client);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
}

module.exports = BalanceService;
