// routes/wrapped.routes.js — « Mon année MoveCash » (récap annuel des agents)
//   GET /wrapped/me?year=2026            l'agent connecté
//   GET /wrapped/agents?year=2026        personnel : liste des agents
//   GET /wrapped/agents/:id?year=2026    personnel : récap d'un agent
const router = require("express").Router();
const { verifyToken, authorizeRoles } = require("../middlewares/auth.middleware");
const service = require("../services/wrapped.service");

const handle = (action) => async (req, res) => {
  try {
    res.json({ success: true, data: await action(req) });
  } catch (err) {
    if (!err.status) console.error("❌ wrapped:", err.message);
    res.status(err.status || 500).json({ success: false, message: err.status ? err.message : "Récap indisponible" });
  }
};

router.get("/me", verifyToken, authorizeRoles("agent"), handle((req) => service.getAgentWrapped(req.user.id, req.query.year)));
router.get("/agents", verifyToken, authorizeRoles("admin", "semi-admin"), handle((req) => service.listAgentsWrapped(req.query.year)));
router.get("/agents/:id", verifyToken, authorizeRoles("admin", "semi-admin"), handle((req) => service.getAgentWrapped(req.params.id, req.query.year)));

module.exports = router;
