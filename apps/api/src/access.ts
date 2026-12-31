import {
  createRemoteJWKSet,
  errors,
  jwtVerify,
  type JWTVerifyGetKey,
} from "jose";

/** Cloudflare Access signs a token for each request it lets through, and sends it in this header. */
export const accessHeader = "cf-access-jwt-assertion";
/** Seconds of clock difference allowed between Cloudflare and this server. */
const clockTolerance = 10;
const hostname =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export interface AccessOptions {
  teamDomain?: string;
  audience?: string;
  /** Where to find the signing keys. The default is the team's Cloudflare endpoint. */
  keys?: JWTVerifyGetKey;
}

/** Reasons are for the log, so they never contain the token or the email. */
export type AccessResult =
  | {
      status: 200;
      email: string;
      /** When this token stops being accepted, in milliseconds since the epoch. */
      expiresAt: number;
    }
  | { status: 401 | 403 | 503; reason: string };

export type AccessVerifier = (
  token: string | string[] | undefined,
) => Promise<AccessResult>;

class KeysUnavailable extends Error {}

function describe(error: unknown) {
  if (!(error instanceof Error)) return "unknown error";
  // A failed fetch keeps its network error code, such as ENOTFOUND, in its cause.
  const { code } = (error.cause ?? {}) as { code?: unknown };
  return typeof code === "string"
    ? `${error.message} (${code})`
    : error.message;
}

export function createAccessVerifier(options: AccessOptions): AccessVerifier {
  // Compose passes variables that aren't set as empty strings.
  const teamDomain = options.teamDomain?.trim().toLowerCase();
  const audience = options.audience?.trim();
  if (!teamDomain || !audience)
    throw new Error("ACCESS_TEAM_DOMAIN and ACCESS_AUD are required");
  if (!hostname.test(teamDomain))
    throw new Error(
      "ACCESS_TEAM_DOMAIN must be a hostname, such as my-team.cloudflareaccess.com",
    );
  const issuer = `https://${teamDomain}`;
  // Caches the keys, and fetches them again when a token uses one it hasn't seen.
  const source =
    options.keys ??
    createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  const keys: JWTVerifyGetKey = async (header, token) => {
    try {
      return await source(header, token);
    } catch (error) {
      // No matching key means a bad token. Anything else, such as a timeout or
      // an unexpected response, means the token couldn't be checked.
      if (
        error instanceof errors.JWKSNoMatchingKey ||
        error instanceof errors.JWKSMultipleMatchingKeys
      )
        throw error;
      throw new KeysUnavailable(describe(error));
    }
  };

  return async (token) => {
    if (typeof token !== "string" || !token)
      return { status: 401, reason: "no token" };
    try {
      const { payload } = await jwtVerify(token, keys, {
        algorithms: ["RS256"],
        issuer,
        audience,
        clockTolerance,
        requiredClaims: ["exp", "iat", "iss", "aud"],
      });
      // Service tokens are valid, but don't belong to a person.
      if (typeof payload.email !== "string" || !payload.email.trim())
        return { status: 403, reason: "no email in the token" };
      return {
        status: 200,
        email: payload.email.trim().toLowerCase(),
        expiresAt: (payload.exp! + clockTolerance) * 1000,
      };
    } catch (error) {
      if (error instanceof errors.JOSEError)
        return {
          status: 401,
          reason:
            error instanceof errors.JWTClaimValidationFailed ||
            error instanceof errors.JWTExpired
              ? `${error.code} (${error.claim})`
              : error.code,
        };
      // KeysUnavailable, or a key that can't be used: the token wasn't judged.
      return { status: 503, reason: describe(error) };
    }
  };
}
