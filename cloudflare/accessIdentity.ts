/**
 * Which Access application signs people in to this host: its team's domain,
 * such as `myteam.cloudflareaccess.com`, and the application's audience tag.
 */
export interface AccessApplication {
  teamDomain: string;
  audience: string;
}

/** Where a team publishes the public keys its assertions are signed with. */
const KEYS_PATH = "/cdn-cgi/access/certs";

/** How long the team's keys are trusted before they are read again; Access rotates them, keeping the old ones a while. */
const KEYS_KEPT_MS = 60 * 60 * 1000;

/** How soon after a read an assertion signed with a key not among them reads the keys again: often enough for a rotation, never on every request. */
const KEYS_REREAD_MS = 60 * 1000;

/** How far the host's clock and Access's may disagree, in seconds. */
const CLOCK_SKEW_S = 60;

/** The team's keys as last read, by key id, with the team they are of and when they were read. */
interface TeamKeys {
  issuer: string;
  keys: Map<string, CryptoKey>;
  readAt: number;
}

let teamKeys: TeamKeys | null = null;
/** A read of the team's keys under way, which every request that needs them waits for. */
let readingKeys: Promise<TeamKeys> | null = null;

/** The issuer a team's assertions name: its domain over HTTPS, as given with or without the scheme. */
export function issuerOf(teamDomain: string): string {
  const host = teamDomain.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  return `https://${host}`;
}

/** The bytes a base64url text stands for; null when it is not base64url. */
function base64UrlBytes(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  try {
    return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (character) => character.charCodeAt(0));
  } catch {
    return null;
  }
}

/** The JSON object a base64url part of an assertion holds; null for anything else. */
function jsonPart(text: string): Record<string, unknown> | null {
  const bytes = base64UrlBytes(text);
  if (bytes == null) return null;
  try {
    const value = JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    return typeof value === "object" && value != null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Read the team's signing keys from Access. Throws when they cannot be read. */
async function readKeys(issuer: string): Promise<TeamKeys> {
  const response = await fetch(`${issuer}${KEYS_PATH}`);
  if (!response.ok) throw new Error(`Access answered ${response.status} for the team's signing keys.`);
  const body = (await response.json()) as { keys?: unknown };
  const keys = new Map<string, CryptoKey>();
  for (const jwk of Array.isArray(body.keys) ? (body.keys as (JsonWebKey & { kid?: unknown })[]) : []) {
    if (typeof jwk.kid !== "string" || jwk.kty !== "RSA") continue;
    const { kid, ...material } = jwk;
    keys.set(kid, await crypto.subtle.importKey("jwk", material, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
  }
  if (keys.size === 0) throw new Error("Access gave no signing keys for the team.");
  return { issuer, keys, readAt: Date.now() };
}

/**
 * The team's key with an id: from the keys read last while they are fresh,
 * read again once they are old or, not too soon after the last read, when
 * none has that id. Null for an id the team has no key for.
 */
async function keyOf(issuer: string, kid: string): Promise<CryptoKey | null> {
  const known = teamKeys?.issuer === issuer ? teamKeys : null;
  const age = known == null ? Infinity : Date.now() - known.readAt;
  const held = known?.keys.get(kid) ?? null;
  if (held != null && age < KEYS_KEPT_MS) return held;
  if (held == null && age < KEYS_REREAD_MS) return null;
  readingKeys ??= readKeys(issuer).finally(() => {
    readingKeys = null;
  });
  try {
    teamKeys = await readingKeys;
  } catch (error) {
    // Keys read before still sign in whom they can while Access cannot be reached.
    console.error("Could not read the Access team's signing keys.", error);
    return held;
  }
  return teamKeys.keys.get(kid) ?? null;
}

/**
 * The email of the person an Access assertion signs in, lower-cased; null
 * unless the assertion is signed by the team's key, is for this
 * application, comes from the team, and is in force now.
 */
export async function accessIdentityOf(assertion: string | null, application: AccessApplication): Promise<string | null> {
  const parts = assertion?.split(".");
  if (parts?.length !== 3) return null;
  const [encodedHeader, encodedClaims, encodedSignature] = parts as [string, string, string];
  const header = jsonPart(encodedHeader);
  const claims = jsonPart(encodedClaims);
  const signature = base64UrlBytes(encodedSignature);
  if (header == null || claims == null || signature == null) return null;
  if (header.alg !== "RS256" || typeof header.kid !== "string") return null;

  const issuer = issuerOf(application.teamDomain);
  const key = await keyOf(issuer, header.kid);
  if (key == null) return null;
  const signed = new TextEncoder().encode(`${encodedHeader}.${encodedClaims}`);
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, signature, signed))) return null;

  if (claims.iss !== issuer) return null;
  const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!audiences.includes(application.audience)) return null;
  const now = Date.now() / 1000;
  if (typeof claims.exp !== "number" || claims.exp + CLOCK_SKEW_S <= now) return null;
  if (typeof claims.nbf === "number" && claims.nbf - CLOCK_SKEW_S > now) return null;
  if (typeof claims.email !== "string" || claims.email.length === 0) return null;
  // Email addresses name a person regardless of their capitals.
  return claims.email.toLowerCase();
}
