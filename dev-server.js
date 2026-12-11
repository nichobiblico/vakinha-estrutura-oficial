const http = require("http");
const fs = require("fs");
const path = require("path");
const {
  getSelectusConfig,
  sendJson,
  readRawBody,
  verifyWebhookSignature,
  createSelectusPayment,
  fetchSelectusPaymentStatus
} = require("./lib/selectuspay");

function loadEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const lines = fs.readFileSync(envPath, "utf8").split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = value;
    }
  }
}

const ROOT_DIR = __dirname;
loadEnvFile(path.join(ROOT_DIR, ".env"));

const PORT = Number(process.env.PORT) || 3000;
const transactionStore = new Map();

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".mp4": "video/mp4",
  ".webp": "image/webp",
  ".woff2": "font/woff2"
};

async function handleCreatePayment(req, res) {
  let bodyResult;
  try {
    bodyResult = await readRawBody(req);
  } catch (err) {
    return sendJson(res, 400, { success: false, message: "Corpo JSON inválido." });
  }

  try {
    const result = await createSelectusPayment(bodyResult.parsed || {});
    if (result.status === 201 && result.data && result.data.id) {
      transactionStore.set(result.data.id, {
        id: result.data.id,
        status: result.data.status || "pending",
        amount: result.data.amount || result.amountCents,
        created_at: result.data.created_at || new Date().toISOString(),
        paid_at: result.data.paid_at || null
      });
    }
    return sendJson(res, result.status, result.data);
  } catch (err) {
    return sendJson(res, 502, {
      success: false,
      message: "Falha de comunicação com a API da SelectusPay."
    });
  }
}

async function handleCheckStatus(req, res, transactionId) {
  const localTx = transactionStore.get(transactionId);
  if (localTx && localTx.status && localTx.status !== "pending") {
    return sendJson(res, 200, localTx);
  }

  const upstream = await fetchSelectusPaymentStatus(transactionId);
  if (upstream) {
    const updated = { ...(localTx || {}), ...upstream };
    transactionStore.set(transactionId, updated);
    return sendJson(res, 200, updated);
  }

  if (localTx) {
    return sendJson(res, 200, localTx);
  }

  return sendJson(res, 404, { success: false, message: "Transação não encontrada." });
}

async function handleWebhook(req, res) {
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

  const body = bodyResult.parsed || {};
  const txId = body.transaction_id || body.id;
  if (txId) {
    const prev = transactionStore.get(txId) || {};
    let nextStatus = body.status || prev.status || "pending";
    if (body.event === "payment.approved") nextStatus = "approved";
    if (body.event === "payment.expired") nextStatus = "expired";
    if (body.event === "payment.refunded") nextStatus = "refunded";

    transactionStore.set(txId, {
      ...prev,
      id: txId,
      status: nextStatus,
      paid_at: body.paid_at || prev.paid_at || null,
      updated_at: new Date().toISOString()
    });
  }

  return sendJson(res, 200, { ok: true });
}

function serveStaticFile(req, res, urlPath) {
  const safePath = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const resolved = path.resolve(ROOT_DIR, safePath);
  const basename = path.basename(resolved);

  if (
    !resolved.startsWith(ROOT_DIR) ||
    basename.startsWith(".env") ||
    basename === "dev-server.js" ||
    resolved.startsWith(path.join(ROOT_DIR, "lib")) ||
    resolved.startsWith(path.join(ROOT_DIR, "api"))
  ) {
    res.writeHead(403);
    return res.end("Forbidden");
  }

  fs.readFile(resolved, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return res.end("Not found");
    }
    const ext = path.extname(resolved).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const reqUrl = (req.url || "/").split("?")[0];
  let decodedPath = "/";
  try {
    decodedPath = decodeURIComponent(reqUrl);
  } catch (_) {
    res.writeHead(400);
    return res.end("Bad Request");
  }

  if (req.method === "POST" && decodedPath === "/api/pix/create") {
    return handleCreatePayment(req, res);
  }

  if (req.method === "GET" && decodedPath.startsWith("/api/pix/status/")) {
    const txId = decodedPath.slice("/api/pix/status/".length).trim();
    if (!txId) return sendJson(res, 400, { success: false, message: "ID ausente." });
    return handleCheckStatus(req, res, txId);
  }

  if (req.method === "POST" && decodedPath === "/api/webhook/selectuspay") {
    return handleWebhook(req, res);
  }

  if (req.method === "GET" || req.method === "HEAD") {
    return serveStaticFile(req, res, decodedPath);
  }

  sendJson(res, 405, { success: false, message: "Método não permitido." });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`Servidor rodando em http://localhost:${PORT}`);
});
