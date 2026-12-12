import { createServer } from "node:http";
import { timingSafeEqual } from "node:crypto";
import apiClient from "@hcengineering/api-client";

const { connect } = apiClient;

const expectedSecret = process.env.MCP_AUTH_TOKEN || "";
const hulyUrl = process.env.HULY_URL || "";

function authorized(value) {
  const supplied = String(value || "").replace(/^Bearer\s+/i, "");
  const expected = expectedSecret;
  return Boolean(expected && supplied.length === expected.length && timingSafeEqual(Buffer.from(supplied), Buffer.from(expected)));
}

const server = createServer(async (request, response) => {
  if (request.method === "GET" && request.url === "/health") {
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ status: "ok" }));
    return;
  }
  if (request.method !== "POST" || request.url !== "/verify-account") {
    response.writeHead(404).end();
    return;
  }
  if (!authorized(request.headers.authorization)) {
    response.writeHead(401).end();
    return;
  }

  try {
    let raw = "";
    for await (const chunk of request) {
      raw += chunk;
      if (raw.length > 12000) throw new Error("Request too large");
    }
    const body = JSON.parse(raw);
    const token = String(body.token || "").trim();
    const workspace = String(body.workspace || "").trim();
    if (!token || !workspace || !hulyUrl) {
      response.writeHead(400).end(JSON.stringify({ error: "Missing Huly credentials" }));
      return;
    }

    const client = await connect(hulyUrl, { token, workspace });
    try {
      const account = await client.getAccount();
      const socialId = account.fullSocialIds?.find((item) => item._id === account.primarySocialId);
      const identity = typeof socialId?.value === "string" ? socialId.value : "";
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ account_id: account.uuid, identity }));
    } finally {
      await client.close();
    }
  } catch (error) {
    const status = /token|auth|account|workspace/i.test(String(error?.message || error)) ? 401 : 502;
    response.writeHead(status, { "Content-Type": "application/json" });
    response.end(JSON.stringify({ error: "Huly account verification failed" }));
  }
});

server.listen(3003, "0.0.0.0");
