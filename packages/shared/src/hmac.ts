import { createHmac, timingSafeEqual } from "node:crypto";

export function signRequestBody(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

export function verifyRequestSignature(
  body: string,
  signature: string,
  secret: string,
): boolean {
  const expected = Buffer.from(signRequestBody(body, secret), "utf8");
  const received = Buffer.from(signature, "utf8");

  if (expected.length !== received.length) {
    return false;
  }

  return timingSafeEqual(expected, received);
}
