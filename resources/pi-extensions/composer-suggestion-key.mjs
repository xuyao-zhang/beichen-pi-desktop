import { createHmac } from "node:crypto";

export function tagForSession(secret, sessionId) {
  if (typeof secret !== "string" || !/^[a-f0-9]{64}$/.test(secret) ||
      typeof sessionId !== "string" || !/^[a-zA-Z0-9_.-]{1,128}$/.test(sessionId)) return undefined;
  return createHmac("sha256", Buffer.from(secret, "hex")).update("beichen-composer-v1\0" + sessionId).digest("hex").slice(0, 32);
}
