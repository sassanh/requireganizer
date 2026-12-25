import type { Env } from "cloudflare/env";

/** How long a link to a file lasts, in seconds. */
const LINK_LASTS = 5 * 60;

/** R2 signs for no region, which its S3 interface calls this. */
const REGION = "auto";

const ALGORITHM = "AWS4-HMAC-SHA256";

const encoder = new TextEncoder();
const hexOf = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** A part of a path or a query as a signature reads it: every character but letters, digits and "-_.~" as its percent code. */
const encoded = (part: string): string => encodeURIComponent(part).replace(/[!'()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);

async function signed(key: ArrayBuffer | Uint8Array<ArrayBuffer>, text: string): Promise<ArrayBuffer> {
  return crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), encoder.encode(text));
}

/**
 * A link anyone downloads a file of the bucket with for `LINK_LASTS`
 * seconds, signed as AWS Signature Version 4 signs a query; null for a
 * deployment that was given no key to sign with. The bucket's S3 address
 * answers it, which stands outside the sign-in in front of the Worker.
 */
export async function bucketLink(env: Env, key: string, now = new Date()): Promise<string | null> {
  const { FILES_S3_URL: address, FILES_ACCESS_KEY_ID: keyId, FILES_SECRET_ACCESS_KEY: secret } = env;
  if (!address || !keyId || !secret) return null;
  const { origin, host, pathname } = new URL(address);
  const path = [pathname.replace(/\/+$/, ""), ...key.split("/").map(encoded)].join("/");
  const time = now.toISOString().replace(/[-:]|\.\d+/g, "");
  const day = time.slice(0, 8);
  const scope = [day, REGION, "s3", "aws4_request"];
  // The query's names in the order the signature reads them.
  const query = Object.entries({
    "X-Amz-Algorithm": ALGORITHM,
    "X-Amz-Credential": [keyId, ...scope].join("/"),
    "X-Amz-Date": time,
    "X-Amz-Expires": String(LINK_LASTS),
    "X-Amz-SignedHeaders": "host",
  })
    .map(([name, value]) => `${name}=${encoded(value)}`)
    .join("&");
  const request = ["GET", path, query, `host:${host}`, "", "host", "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = [ALGORITHM, time, scope.join("/"), hexOf(await crypto.subtle.digest("SHA-256", encoder.encode(request)))].join("\n");
  let signingKey: ArrayBuffer | Uint8Array<ArrayBuffer> = encoder.encode(`AWS4${secret}`);
  for (const part of scope) signingKey = await signed(signingKey, part);
  return `${origin}${path}?${query}&X-Amz-Signature=${hexOf(await signed(signingKey, toSign))}`;
}
