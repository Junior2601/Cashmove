const router = require("express").Router();

const controller = require("../controllers/redirection.controller");
const {
  verifyToken,
  authorizeRoles,
} = require("../middlewares/auth.middleware");

// créer une ou plusieurs parts
router.post(
  "/",
  verifyToken,
  authorizeRoles("admin", "semi-admin", "agent"),
  controller.createRedirection
);

// mes parts reçues (agent connecté)
router.get(
  "/mine",
  verifyToken,
  authorizeRoles("agent"),
  controller.getMyRedirections
);

// répartition du paiement d'une transaction
router.get(
  "/transaction/:transactionId",
  verifyToken,
  authorizeRoles("admin", "semi-admin", "agent"),
  controller.getTransactionSplit
);

// accepter
router.put(
  "/:id/accept",
  verifyToken,
  authorizeRoles("agent", "admin", "semi-admin"),
  controller.acceptRedirection
);

// refuser
router.put(
  "/:id/reject",
  verifyToken,
  authorizeRoles("agent"),
  controller.rejectRedirection
);

// « j'ai payé ma part »
router.put(
  "/:id/pay",
  verifyToken,
  authorizeRoles("agent", "admin", "semi-admin"),
  controller.payRedirection
);

// retirer une part pas encore payée
router.put(
  "/:id/cancel",
  verifyToken,
  authorizeRoles("admin", "semi-admin", "agent"),
  controller.cancelRedirection
);

module.exports = router;
