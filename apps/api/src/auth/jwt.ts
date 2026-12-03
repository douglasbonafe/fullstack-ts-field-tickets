import { SignJWT, jwtVerify } from "jose";
import type { RequestHandler } from "express";
import type { User } from "@ft/shared";
import { AppError } from "../http/errors.js";

declare module "express-serve-static-core" {
  interface Request {
    user?: User;
  }
}

const ISSUER = "field-tickets";
const TTL = "8h";

export interface TokenService {
  sign(user: User): Promise<string>;
  verify(token: string): Promise<User>;
}

export function createTokenService(secret: string): TokenService {
  const key = new TextEncoder().encode(secret);
  return {
    sign: (user) =>
      new SignJWT({ email: user.email, name: user.name })
        .setProtectedHeader({ alg: "HS256" })
        .setSubject(String(user.id))
        .setIssuer(ISSUER)
        .setIssuedAt()
        .setExpirationTime(TTL)
        .sign(key),
    async verify(token) {
      const { payload } = await jwtVerify(token, key, { issuer: ISSUER, algorithms: ["HS256"] });
      if (typeof payload.sub !== "string" || typeof payload.email !== "string" || typeof payload.name !== "string") {
        throw new Error("malformed token payload");
      }
      return { id: Number(payload.sub), email: payload.email, name: payload.name };
    },
  };
}

/** Requires `Authorization: Bearer <jwt>`; sets `req.user`. */
export function requireAuth(tokens: TokenService): RequestHandler {
  return async (req, _res, next) => {
    const header = req.header("authorization") ?? "";
    const match = /^Bearer\s+(.+)$/i.exec(header);
    if (!match?.[1]) throw new AppError(401, "UNAUTHORIZED", "Missing bearer token");
    try {
      req.user = await tokens.verify(match[1]);
    } catch {
      throw new AppError(401, "UNAUTHORIZED", "Invalid or expired token");
    }
    next();
  };
}

export function currentUser(req: { user?: User }): User {
  if (!req.user) throw new AppError(401, "UNAUTHORIZED", "Not authenticated");
  return req.user;
}
