const { sendJson, readRawBody, createSelectusPayment } = require("../../lib/selectuspay");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { success: false, message: "Método não permitido." });
  }

  let bodyResult;
  try {
    bodyResult = await readRawBody(req);
  } catch (err) {
    return sendJson(res, 400, { success: false, message: "Corpo JSON inválido." });
  }

  try {
    const result = await createSelectusPayment(bodyResult.parsed || {});
    return sendJson(res, result.status, result.data);
  } catch (err) {
    return sendJson(res, 502, {
      success: false,
      message: "Falha de comunicação com a API da SelectusPay."
    });
  }
};
