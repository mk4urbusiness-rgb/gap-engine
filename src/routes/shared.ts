import { z } from "zod";
import { userOf } from "../auth/guard.ts";
import { LlmError } from "../llm/client.ts";
import type { AnswerValue, Question } from "../types.ts";

export class HttpError extends Error {
  constructor(readonly status: number, message: string, readonly details?: unknown) {
    super(message);
  }
}

export type Req = Request & { params: Record<string, string> };

/** Who is acting, from the signed-in session. Never taken from a request header. */
export const actorOf = (req: Request) => {
  const user = userOf(req);
  if (!user) throw new HttpError(401, "Sign in to continue.");
  return user.email;
};

export async function body<S extends z.ZodType>(req: Request, schema: S): Promise<z.infer<S>> {
  const raw = await req.json().catch(() => null);
  const r = schema.safeParse(raw);
  if (!r.success) throw new HttpError(400, "Invalid request body", r.error.issues);
  return r.data;
}

export function handle(fn: (req: Req) => unknown | Promise<unknown>) {
  return async (req: Req) => {
    try {
      const out = await fn(req);
      return out instanceof Response ? out : Response.json(out ?? { ok: true });
    } catch (err) {
      if (err instanceof HttpError) return Response.json({ error: err.message, details: err.details }, { status: err.status });
      if (err instanceof LlmError) return Response.json({ error: err.message }, { status: err.status });
      console.error(err);
      return Response.json({ error: "Internal error" }, { status: 500 });
    }
  };
}

/** Shared by the assessment questionnaire and the ROPA questionnaire. */
export function validateValue(q: Question, value: AnswerValue): AnswerValue {
  if (value === null) return null;
  const allowed = new Set(q.options?.map((o) => o.value));
  if (q.type === "text") {
    if (typeof value !== "string") throw new HttpError(400, "Expected text");
    return value.trim() || null;
  }
  if (q.type === "multi") {
    if (!Array.isArray(value) || value.some((v) => !allowed.has(v))) throw new HttpError(400, "Invalid options");
    const exclusive = (q.options ?? []).filter((o) => o.exclusive).map((o) => o.value);
    if (value.some((v) => exclusive.includes(v)) && value.length > 1) {
      throw new HttpError(400, `"${exclusive.join("/")}" cannot be combined with other options`);
    }
    return value;
  }
  if (typeof value !== "string" || !allowed.has(value)) throw new HttpError(400, "Invalid option");
  return value;
}

export const AnswerBody = z.object({
  value: z.union([z.string(), z.array(z.string()), z.null()]),
  unknown: z.boolean().default(false),
  note: z.string().nullable().default(null),
  assignee: z.string().nullable().default(null),
  provenance: z.enum(["manual", "inferred"]).default("manual"),
});
