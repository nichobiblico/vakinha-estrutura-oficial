const { sendJson, fetchSelectusPaymentStatus } = require("../../../lib/selectuspay");

module.exports = async function handler(req, res) {
  if (req.method !== "GET") {
    return sendJson(res, 405, { success: false, message: "Método não permitido." });
  }

  const txId = (req.query && req.query.id) || (req.url || "").split("?")[0].split("/").pop();
  if (!txId) {
    return sendJson(res, 400, { success: false, message: "ID da transação ausente." });
  }

  const upstream = await fetchSelectusPaymentStatus(String(txId).trim());
  if (upstream) {
    return sendJson(res, 200, upstream);
  }

  return sendJson(res, 200, { id: String(txId).trim(), status: "pending" });
};
