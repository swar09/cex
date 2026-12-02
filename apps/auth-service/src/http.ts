import type { ErrorResponse } from "@cex/contracts";
import { z } from "zod";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: ErrorResponse,
  ) {
    super(body.message);
  }
}

export function fail(status: number, code: string, message: string): never {
  throw new HttpError(status, { code, message });
}

export function reply<T>(status: number, body: T): Response {
  return Response.json(body, { status });
}

function describe(error: z.ZodError): string {
  return error.issues.map((i) => `${i.path.join(".") || "request"}: ${i.message}`).join("; ");
}

export async function parseBody<S extends z.ZodTypeAny>(req: Request, schema: S): Promise<z.infer<S>> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    fail(400, "INVALID_JSON", "Request body must be valid JSON.");
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    fail(400, "VALIDATION_ERROR", describe(result.error));
  }
  return result.data;
}

export function parseHeaders<S extends z.ZodRawShape>(req: Request, shape: S): z.infer<z.ZodObject<S>> {
  const raw: Record<string, string | null> = {};
  for (const name of Object.keys(shape)) {
    raw[name] = req.headers.get(name);
  }
  const result = z.object(shape).safeParse(raw);
  if (!result.success) {
    fail(401, "UNAUTHORIZED", "Missing or invalid identity headers.");
  }
  return result.data;
}
