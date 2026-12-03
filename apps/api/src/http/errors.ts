import type { ErrorRequestHandler, RequestHandler } from "express";
import { ZodError } from "zod";
import type { ApiErrorBody, ErrorCode } from "@ft/shared";
import type { Logger } from "../logger.js";

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const notFound = (what: string) => new AppError(404, "NOT_FOUND", `${what} not found`);

function body(code: ErrorCode, message: string, details?: unknown): ApiErrorBody {
  return { error: details === undefined ? { code, message } : { code, message, details } };
}

export const notFoundRoute: RequestHandler = (req, res) => {
  res.status(404).json(body("NOT_FOUND", `No route for ${req.method} ${req.path}`));
};

/** Maps every thrown error to the single `{ error: { code, message, details? } }` shape. */
export function errorHandler(logger: Logger): ErrorRequestHandler {
  return (err: unknown, req, res, _next) => {
    if (err instanceof AppError) {
      res.status(err.status).json(body(err.code, err.message, err.details));
      return;
    }
    if (err instanceof ZodError) {
      const details = err.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
      res.status(400).json(body("VALIDATION_ERROR", "Request validation failed", details));
      return;
    }
    if (typeof err === "object" && err !== null && (err as { type?: string }).type === "entity.parse.failed") {
      res.status(400).json(body("INVALID_JSON", "Request body is not valid JSON"));
      return;
    }
    logger.error("unhandled_error", {
      path: req.path,
      error: err instanceof Error ? err.stack : String(err),
    });
    res.status(500).json(body("INTERNAL", "Internal server error"));
  };
}
