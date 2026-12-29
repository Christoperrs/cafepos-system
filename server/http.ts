import { ZodError, type ZodType } from "zod";

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Response {
  return Response.json(data, {
    status,
    headers: {
      "cache-control": "no-store",
      ...extraHeaders,
    },
  });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof AppError) {
    return jsonResponse(
      {
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
      },
      err.status
    );
  }

  if (err instanceof ZodError) {
    return jsonResponse(
      {
        error: {
          code: "VALIDATION_ERROR",
          message: "Invalid request payload",
          details: err.issues.map((i) => ({
            path: i.path.join("."),
            message: i.message,
          })),
        },
      },
      400
    );
  }

  // Postgres error handling (23505 unique violation, 23503 foreign key violation)
  const pgErr = err as { code?: string; detail?: string; message?: string };
  if (pgErr?.code === "23505") {
    return jsonResponse(
      {
        error: {
          code: "CONFLICT",
          message: pgErr.detail ?? "Resource already exists",
        },
      },
      409
    );
  }
  if (pgErr?.code === "23503") {
    return jsonResponse(
      {
        error: {
          code: "REFERENCE_CONFLICT",
          message: pgErr.detail ?? "Referenced resource is in use or missing",
        },
      },
      409
    );
  }

  console.error("Unhandled API error:", err);
  return jsonResponse(
    {
      error: {
        code: "INTERNAL_ERROR",
        message: "An unexpected server error occurred",
      },
    },
    500
  );
}

export async function parseJsonBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new AppError(400, "INVALID_JSON", "Request body must be valid JSON");
  }
  return schema.parse(raw);
}

export function getSearchParams(req: Request): URLSearchParams {
  return new URL(req.url).searchParams;
}

export function getPathSegments(req: Request, prefix: string): string[] {
  const pathname = new URL(req.url).pathname;
  const trimmed = pathname.startsWith(prefix)
    ? pathname.slice(prefix.length)
    : pathname;
  return trimmed.split("/").filter(Boolean);
}
