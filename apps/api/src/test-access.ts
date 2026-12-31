import type { FastifyInstance } from "fastify";
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from "jose";
import { accessHeader, createAccessVerifier } from "./access.js";

const accounts = {
  first: { label: "Demo user 1", email: "demo@example.test" },
  second: { label: "Demo user 2", email: "second@example.test" },
  service: { label: "Sign-in without an email address", email: undefined },
};
const cookieName = "CF_Authorization";
const cookieAttributes = "Path=/; HttpOnly; SameSite=Lax";
const loginPath = "/test-access/login";

/**
 * Stands in for Cloudflare Access on localhost: a sign-in page, the header that
 * the proxy adds to each request, and the sign-out address. Its tokens are really
 * signed, with a key that lasts until the process stops, and the returned
 * verifier is the one used in deployment.
 */
export async function registerTestAccess(app: FastifyInstance) {
  const teamDomain = "test-access.localhost";
  const audience = "household-local-test";
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const jwk = {
    ...(await exportJWK(publicKey)),
    kid: "test-key",
    alg: "RS256",
  };
  const verify = createAccessVerifier({
    teamDomain,
    audience,
    keys: createLocalJWKSet({ keys: [jwk] }),
  });

  app.addHook("onRequest", async (request, reply) => {
    // Like the real proxy, replace whatever the client sent in the header.
    delete request.headers[accessHeader];
    const token = request.headers.cookie
      ?.split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${cookieName}=`))
      ?.slice(cookieName.length + 1);
    if (token) request.headers[accessHeader] = token;
    // Access asks people to sign in before the page loads.
    if (
      request.method === "GET" &&
      request.url.split("?")[0] === "/" &&
      (await verify(token)).status === 401
    )
      return reply.header("Cache-Control", "no-store").redirect(loginPath);
  });

  app.get<{ Querystring: { account?: string; lifetime?: string } }>(
    loginPath,
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");
      const { account, lifetime = "86400" } = request.query;
      if (account === undefined)
        return reply.type("text/html").send(
          `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Choose a demo account</title></head><body><main><h1>Choose a demo account</h1>${Object.entries(
            accounts,
          )
            .map(
              ([id, { label }]) =>
                `<p><a href="${loginPath}?account=${id}">${label}</a></p>`,
            )
            .join("")}</main></body></html>`,
        );
      // lifetime is the token's, in seconds, for trying out an expired sign-in.
      if (!Object.hasOwn(accounts, account) || !/^-?\d{1,6}$/.test(lifetime))
        return reply.code(400).send({ error: "Unknown demo account" });
      const { email } = accounts[account as keyof typeof accounts];
      const now = Math.floor(Date.now() / 1000);
      const token = await new SignJWT(email ? { email } : {})
        .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
        .setIssuer(`https://${teamDomain}`)
        .setAudience(audience)
        .setIssuedAt(now)
        .setExpirationTime(now + Number(lifetime))
        .sign(privateKey);
      return reply
        .header("Set-Cookie", `${cookieName}=${token}; ${cookieAttributes}`)
        .redirect("/");
    },
  );
  app.get("/cdn-cgi/access/logout", async (_request, reply) =>
    reply
      .header("Cache-Control", "no-store")
      .header("Set-Cookie", `${cookieName}=; Max-Age=0; ${cookieAttributes}`)
      .redirect("/"),
  );
  return verify;
}
