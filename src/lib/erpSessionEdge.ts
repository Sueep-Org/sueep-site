/**
 * HS256 JWT verify for Edge middleware (no jose — avoids CompressionStream in Edge).
 * Tokens are created by the same secret in `erpSession.ts` using jose (Node route handlers).
 */

import type { ErpRole, ErpSessionPayload } from "./erpSession";

function base64UrlToBytes(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + pad;
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

async function hmacSha256(secret: string, data: string): Promise<ArrayBuffer> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  return crypto.subtle.sign("HMAC", key, enc.encode(data));
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let x = 0;
  for (let i = 0; i < a.length; i++) x |= a[i] ^ b[i];
  return x === 0;
}

const VALID_ROLES = ["ADMIN", "PROJECT_MANAGER", "BUSINESS_MANAGER", "SALES", "SUPERVISOR", "ESTIMATION", "EMPLOYEE"] as const;

export type ErpJwtRejectionReason =
  | "session_secret_unavailable"
  | "token_malformed"
  | "signature_invalid"
  | "verifier_runtime_error"
  | "session_expired"
  | "invalid_role"
  | "session_claims_invalid";

export type ErpJwtVerificationResult =
  | { session: ErpSessionPayload; rejectionReason: null }
  | { session: null; rejectionReason: ErpJwtRejectionReason };

export async function verifyErpJwtEdgeWithReason(
  token: string,
  secret: string,
): Promise<ErpJwtVerificationResult> {
  if (!secret || secret.length < 16) {
    return { session: null, rejectionReason: "session_secret_unavailable" };
  }

  const parts = token.split(".");
  if (parts.length !== 3) return { session: null, rejectionReason: "token_malformed" };
  const [h, p, s] = parts;
  const data = `${h}.${p}`;
  let sigBytes: Uint8Array;
  let expected: ArrayBuffer;
  try {
    sigBytes = base64UrlToBytes(s);
  } catch {
    return { session: null, rejectionReason: "token_malformed" };
  }
  try {
    expected = await hmacSha256(secret, data);
  } catch {
    return { session: null, rejectionReason: "verifier_runtime_error" };
  }
  if (!timingSafeEqual(sigBytes, new Uint8Array(expected))) {
    return { session: null, rejectionReason: "signature_invalid" };
  }

  let payload: { exp?: number; uid?: string; email?: string; role?: string };
  try {
    const json = new TextDecoder().decode(base64UrlToBytes(p));
    payload = JSON.parse(json) as typeof payload;
  } catch {
    return { session: null, rejectionReason: "token_malformed" };
  }
  const exp = payload.exp;
  if (typeof exp !== "number") return { session: null, rejectionReason: "session_claims_invalid" };
  if (exp * 1000 <= Date.now()) return { session: null, rejectionReason: "session_expired" };

  // Tokens issued before roles were added: force re-login
  if (!payload.role || !(VALID_ROLES as readonly string[]).includes(payload.role)) {
    return { session: null, rejectionReason: "invalid_role" };
  }
  if (!payload.uid || !payload.email) return { session: null, rejectionReason: "session_claims_invalid" };

  return {
    session: {
      uid: payload.uid,
      email: payload.email,
      role: payload.role as ErpRole,
    },
    rejectionReason: null,
  };
}

export async function verifyErpJwtEdge(token: string, secret: string): Promise<ErpSessionPayload | null> {
  const result = await verifyErpJwtEdgeWithReason(token, secret);
  return result.session;
}
