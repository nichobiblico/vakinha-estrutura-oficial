const { getSelectusConfig, sendJson, readRawBody, verifyWebhookSignature } = require("../../lib/selectuspay");

module.exports = async function handler(req, res) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { error: "Método não permitido." });
  }

  let bodyResult;
  try {
    bodyResult = await readRawBody(req);
  } catch (err) {
    return sendJson(res, 400, { error: "Payload inválido" });
  }

  const { secretKey } = getSelectusConfig();
  const signature =
    req.headers["x-selectuspay-signature"] ||
    req.headers["x-trackapi-signature"] ||
    "";

  if (secretKey) {
    const valid = verifyWebhookSignature(
      bodyResult.raw || "",
      bodyResult.parsed,
      signature,
      secretKey
    );
    if (!valid) {
      return sendJson(res, 401, { error: "Assinatura inválida" });
    }
  }

  return sendJson(res, 200, { ok: true });
};
