const crypto = require("crypto");

const DEFAULT_BASE_URL = "https://selectuspay.com.br/api";

function getSelectusConfig() {
  return {
    baseUrl: (process.env.SELECTUSPAY_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ""),
    apiKey: process.env.SELECTUSPAY_API_KEY || "",
    secretKey: process.env.SELECTUSPAY_SECRET_KEY || ""
  };
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(payload));
}

function readRawBody(req, maxBytes = 1024 * 1024) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "string") {
      return Promise.resolve({ raw: req.body, parsed: req.body ? JSON.parse(req.body) : {} });
    }
    if (Buffer.isBuffer(req.body)) {
      const raw = req.body.toString("utf8");
      return Promise.resolve({ raw, parsed: raw ? JSON.parse(raw) : {} });
    }
    if (typeof req.body === "object") {
      return Promise.resolve({ raw: JSON.stringify(req.body), parsed: req.body });
    }
  }

  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("BODY_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({ raw: "", parsed: {} });
      try {
        resolve({ raw, parsed: JSON.parse(raw) });
      } catch (err) {
        reject(new Error("INVALID_JSON"));
      }
    });
    req.on("error", reject);
  });
}

function generateValidCpfDigits() {
  const n = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  if (n.every((d) => d === n[0])) n[0] = (n[0] + 1) % 10;
  let sum1 = 0;
  for (let i = 0; i < 9; i++) sum1 += n[i] * (10 - i);
  const d1 = (sum1 * 10) % 11 >= 10 ? 0 : (sum1 * 10) % 11;
  n.push(d1);
  let sum2 = 0;
  for (let i = 0; i < 10; i++) sum2 += n[i] * (11 - i);
  const d2 = (sum2 * 10) % 11 >= 10 ? 0 : (sum2 * 10) % 11;
  n.push(d2);
  return n.join("");
}

function generateDefaultDonor() {
  const firstNames = ["Ana", "Carlos", "Fernanda", "Lucas", "Isabela", "Pedro", "Mariana", "João", "Camila", "Rafael", "Juliana", "Gustavo", "Patrícia", "Bruno", "Larissa"];
  const lastNames = ["Silva", "Santos", "Oliveira", "Souza", "Pereira", "Costa", "Rodrigues", "Almeida", "Nascimento", "Lima", "Araújo", "Fernandes", "Ribeiro", "Carvalho"];
  const domains = ["gmail.com", "hotmail.com", "outlook.com", "yahoo.com.br"];
  const ddds = [11, 21, 31, 41, 51, 61, 71, 81, 85, 19, 27, 48];
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
  const first = pick(firstNames);
  const last = pick(lastNames);
  const normalize = (s) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const suffix = Math.floor(100 + Math.random() * 899);
  const ddd = pick(ddds);
  const phoneRest = `9${Math.floor(10000000 + Math.random() * 89999999)}`;
  return {
    name: `${first} ${last}`,
    email: `${normalize(first)}.${normalize(last)}${suffix}@${pick(domains)}`,
    document: generateValidCpfDigits(),
    phone: `55${ddd}${phoneRest}`
  };
}

function buildSelectusPaymentPayload(body) {
  const amountCents = Number(body.amount);
  if (!Number.isInteger(amountCents) || amountCents < 1000) {
    return { error: { status: 400, message: "O valor mínimo para contribuição é R$ 10,00." } };
  }

  const fallbackDonor = generateDefaultDonor();
  const customer = body.customer && typeof body.customer === "object" ? body.customer : {};
  const cleanDoc = String(customer.document || "").replace(/\D/g, "");
  const cleanPhone = String(customer.phone || "").replace(/\D/g, "");
  const finalName = String(customer.name || "").trim() || fallbackDonor.name;
  const finalEmail = String(customer.email || "").trim() || fallbackDonor.email;
  const finalDoc = cleanDoc.length === 11 ? cleanDoc : fallbackDonor.document;
  const finalPhone = cleanPhone
    ? (cleanPhone.startsWith("55") ? cleanPhone : `55${cleanPhone}`)
    : fallbackDonor.phone;

  const payload = {
    amount: amountCents,
    payment_method: "pix",
    customer: {
      name: finalName,
      email: finalEmail,
      document: finalDoc,
      phone: finalPhone
    },
    items: [
      {
        title: String(body.title || "Doação - Campanha Ajude o Kauê"),
        unit_price: amountCents,
        quantity: 1
      }
    ]
  };

  const trackingFields = [
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_content",
    "utm_term",
    "placement",
    "fbc",
    "fbp",
    "ttclid"
  ];
  for (const field of trackingFields) {
    if (body[field]) {
      payload[field] = String(body[field]);
    }
  }

  return { payload, amountCents };
}

function verifyWebhookSignature(rawBody, parsedBody, signature, secretKey) {
  if (!secretKey || !signature) return false;
  const cleanSig = String(signature).replace(/^sha256=/i, "").trim();
  const candidates = [rawBody, JSON.stringify(parsedBody)];
  return candidates.some((candidate) => {
    const hash = crypto.createHmac("sha256", secretKey).update(candidate).digest("hex");
    if (hash.length !== cleanSig.length) return false;
    return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(cleanSig));
  });
}

async function createSelectusPayment(body) {
  const { baseUrl, apiKey } = getSelectusConfig();
  if (!apiKey) {
    return {
      status: 500,
      data: { success: false, message: "SELECTUSPAY_API_KEY não configurada no servidor." }
    };
  }

  const built = buildSelectusPaymentPayload(body);
  if (built.error) {
    return { status: built.error.status, data: { success: false, message: built.error.message } };
  }

  const upstreamRes = await fetch(`${baseUrl}/v1/create-payment`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify(built.payload)
  });

  const data = await upstreamRes.json().catch(() => ({}));
  if (!upstreamRes.ok) {
    return {
      status: upstreamRes.status,
      data: {
        success: false,
        message: (data.error && data.error.message) || data.message || "Erro ao gerar cobrança PIX na SelectusPay.",
        error: data.error || null
      }
    };
  }

  return { status: 201, data, amountCents: built.amountCents };
}

async function fetchSelectusPaymentStatus(transactionId) {
  const { baseUrl, apiKey } = getSelectusConfig();
  if (!apiKey) return null;

  try {
    const upstreamRes = await fetch(`${baseUrl}/v1/payment/${encodeURIComponent(transactionId)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${apiKey}` }
    });
    if (!upstreamRes.ok) return null;
    const data = await upstreamRes.json().catch(() => null);
    return data && data.status ? data : null;
  } catch (_) {
    return null;
  }
}

module.exports = {
  getSelectusConfig,
  sendJson,
  readRawBody,
  verifyWebhookSignature,
  createSelectusPayment,
  fetchSelectusPaymentStatus
};
