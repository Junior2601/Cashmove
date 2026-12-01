const service = require("../services/redirection.service");

const actorOf = (req) => ({ id: req.user.id, type: req.user.role });

// Exécute une action du service et renvoie { success, data } ou { success: false, message }
const handle = (action) => async (req, res) => {
  try {
    const data = await action(req);
    res.json({ success: true, data, message: data?.message });
  } catch (err) {
    res.status(err.status || 400).json({ success: false, message: err.message });
  }
};

// Créer une ou plusieurs parts : { transaction_id, reason, parts: [{ to_agent_id, amount }] }
const createRedirection = handle((req) => service.createRedirectionService(req.body, actorOf(req)));

const acceptRedirection = handle((req) => service.acceptRedirectionService(req.params.id, actorOf(req)));

const rejectRedirection = handle((req) => service.rejectRedirectionService(req.params.id, actorOf(req)));

// Retirer une part pas encore payée (admin, semi-admin, agent d'origine)
const cancelRedirection = handle((req) => service.cancelRedirectionService(req.params.id, actorOf(req)));

// « J'ai payé ma part » (agent payeur, ou admin / semi-admin pour lui)
const payRedirection = handle((req) => service.payRedirectionService(req.params.id, actorOf(req)));

// ?status=pending|accepted|paid|rejected|cancelled
const getMyRedirections = handle((req) => service.getAgentRedirectionsService(req.user.id, req.query.status || null));

// Répartition du paiement d'une transaction (agent d'origine, agents payeurs, personnel)
const getTransactionSplit = handle((req) => service.getTransactionSplitService(req.params.transactionId, actorOf(req)));

module.exports = {
  createRedirection,
  acceptRedirection,
  rejectRedirection,
  cancelRedirection,
  payRedirection,
  getMyRedirections,
  getTransactionSplit,
};
