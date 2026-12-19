import type { FastifyInstance } from "fastify";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { createHash, randomUUID } from "node:crypto";
import * as oidc from "openid-client";

const identities = {
  first: {
    email: "demo@example.test",
    name: "Demo user 1",
    subject: "synthetic-demo-user",
    verified: true,
  },
  second: {
    email: "second@example.test",
    name: "Demo user 2",
    subject: "synthetic-demo-user-2",
    verified: true,
  },
  unlisted: {
    email: "unlisted@example.test",
    name: "Unlisted user",
    subject: "synthetic-unlisted",
    verified: true,
  },
  unverified: {
    email: "demo@example.test",
    name: "Unverified user",
    subject: "synthetic-demo-user",
    verified: false,
  },
  changedSubject: {
    email: "demo@example.test",
    name: "Changed subject",
    subject: "synthetic-different-subject",
    verified: true,
  },
};
export const testAllowedEmails = [
  identities.first.email,
  identities.second.email,
];

/** A local synthetic identity provider exercising the actual OIDC code flow. */
export async function registerTestIssuer(app: FastifyInstance, origin: string) {
  const issuer = `${origin}/test-oidc`;
  const clientId = "household-local-test";
  const redirectUri = `${origin}/auth/callback`;
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = {
    ...(await exportJWK(publicKey)),
    kid: "test-key",
    alg: "RS256",
    use: "sig",
  };
  const codes = new Map<
    string,
    {
      challenge: string;
      nonce: string;
      expires: number;
      identity: (typeof identities)[keyof typeof identities];
    }
  >();
  const metadata = {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    jwks_uri: `${issuer}/jwks`,
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    id_token_signing_alg_values_supported: ["RS256"],
  };
  app.get("/test-oidc/jwks", async () => ({ keys: [jwk] }));
  app.get("/test-oidc/authorize", async (request, reply) => {
    const query = request.query as Record<string, string>;
    if (
      query.client_id !== clientId ||
      query.redirect_uri !== redirectUri ||
      query.response_type !== "code" ||
      query.code_challenge_method !== "S256" ||
      !query.code_challenge ||
      !query.nonce ||
      !query.state
    ) {
      return reply.code(400).send({ error: "invalid_request" });
    }
    if (!query.account) {
      const accountLink = (account: "first" | "second") => {
        const params = new URLSearchParams({ ...query, account });
        return `/test-oidc/authorize?${params.toString().replaceAll("&", "&amp;")}`;
      };
      return reply
        .type("text/html")
        .send(
          `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Choose a demo account</title></head><body><main><h1>Choose a demo account</h1><p><a href="${accountLink("first")}">Demo user 1</a></p><p><a href="${accountLink("second")}">Demo user 2</a></p><p><a href="/">Cancel</a></p></main></body></html>`,
        );
    }
    if (!Object.hasOwn(identities, query.account)) {
      return reply.code(400).send({ error: "invalid_request" });
    }
    const identity = identities[query.account as keyof typeof identities];
    const now = Date.now();
    for (const [code, entry] of codes)
      if (entry.expires < now) codes.delete(code);
    const code = randomUUID();
    codes.set(code, {
      challenge: query.code_challenge,
      nonce: query.nonce,
      expires: now + 60_000,
      identity,
    });
    const callback = new URL(redirectUri);
    callback.searchParams.set("code", code);
    callback.searchParams.set("state", query.state);
    return reply.redirect(callback.toString());
  });
  app.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => {
      done(null, Object.fromEntries(new URLSearchParams(String(body))));
    },
  );
  app.post("/test-oidc/token", async (request, reply) => {
    const body = request.body as Record<string, string>;
    const entry = codes.get(body.code);
    codes.delete(body.code);
    if (
      !entry ||
      entry.expires < Date.now() ||
      body.client_id !== clientId ||
      body.redirect_uri !== redirectUri ||
      body.grant_type !== "authorization_code" ||
      !body.code_verifier ||
      createHash("sha256").update(body.code_verifier).digest("base64url") !==
        entry.challenge
    ) {
      return reply.code(400).send({ error: "invalid_grant" });
    }
    const token = await new SignJWT({
      email: entry.identity.email,
      email_verified: entry.identity.verified,
      name: entry.identity.name,
      nonce: entry.nonce,
    })
      .setProtectedHeader({ alg: "RS256", kid: "test-key" })
      .setIssuer(issuer)
      .setAudience(clientId)
      .setSubject(entry.identity.subject)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(privateKey);
    return {
      access_token: randomUUID(),
      token_type: "Bearer",
      id_token: token,
      expires_in: 300,
    };
  });
  const config = new oidc.Configuration(
    metadata,
    clientId,
    { id_token_signed_response_alg: "RS256" },
    oidc.None(),
  );
  oidc.allowInsecureRequests(config);
  oidc.enableNonRepudiationChecks(config);
  // Keep the synthetic provider in-process, including its token and JWKS HTTP endpoints.
  config[oidc.customFetch] = async (url, options) => {
    const target = new URL(url);
    if (!target.href.startsWith(`${issuer}/`))
      throw new Error("Unexpected test issuer URL");
    const result = await app.inject({
      url: target.pathname + target.search,
      method: options?.method === "POST" ? "POST" : "GET",
      headers: Object.fromEntries(new Headers(options?.headers)),
      payload:
        options?.body instanceof URLSearchParams
          ? options.body.toString()
          : String(options?.body ?? ""),
    });
    return new Response(result.body, {
      status: result.statusCode,
      headers: { "content-type": String(result.headers["content-type"]) },
    });
  };
  return config;
}
