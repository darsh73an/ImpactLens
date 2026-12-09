import { generateKeyPairSync, sign } from "node:crypto";

import { createSessionVerifier } from "../../src/authentication.js";

export const issuer = "https://impactlens-fixture.accounts.dev";
const party = "http://127.0.0.1:3000";
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
export const verify = createSessionVerifier(
  `pk_test_${Buffer.from("impactlens-fixture.accounts.dev$").toString("base64")}`,
  "sk_test_fixture",
  issuer,
  publicKey.export({ type: "spki", format: "pem" }).toString(),
);

export function token(claims: Record<string, unknown> = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const content = `${encode({ alg: "RS256", kid: "fixture", typ: "JWT", cat: "cl_B7d4PD111AAA" })}.${encode(
    {
      iss: issuer,
      azp: party,
      sub: "user_fixture",
      sid: "sess_fixture",
      iat: now - 5,
      nbf: now - 5,
      exp: now + 45,
      ...claims,
    },
  )}`;
  return `Bearer ${content}.${sign("RSA-SHA256", Buffer.from(content), privateKey).toString("base64url")}`;
}
