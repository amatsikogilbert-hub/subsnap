import {
  getAdminClient,
  isUuid,
  jsonResponse,
  preflight,
  requireUser,
} from "../_shared/common.ts";

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin");
  const options = preflight(req);
  if (options) return options;
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405, origin);

  const configuredOrigin = Deno.env.get("SUBSNAP_APP_ORIGIN");
  if (!configuredOrigin || (origin && origin !== configuredOrigin)) {
    return jsonResponse({ error: "Origin not allowed" }, 403, origin);
  }

  try {
    const user = await requireUser(req);
    if (!user.email || !user.email_confirmed_at) {
      return jsonResponse({ error: "A verified email is required for checkout recovery" }, 403, origin);
    }
    const requestBody: unknown = await req.json();
    if (!requestBody || typeof requestBody !== "object" || Array.isArray(requestBody)) {
      return jsonResponse({ error: "Invalid request" }, 400, origin);
    }
    const idempotencyKey = (requestBody as Record<string, unknown>).idempotency_key;
    if (!isUuid(idempotencyKey)) {
      return jsonResponse({ error: "idempotency_key must be a UUID" }, 400, origin);
    }

    const admin = getAdminClient();
    const { data, error } = await admin.rpc("recover_checkout", {
      p_user_id: user.id,
      p_idempotency_key: idempotencyKey,
    });
    if (error || !data || typeof data !== "object" || Array.isArray(data)) {
      return jsonResponse({ error: "Checkout status could not be recovered" }, 503, origin);
    }
    const row = data as Record<string, unknown>;
    if (row.found === false) {
      return jsonResponse({ order_status: "not_found", terminal: false, verified: false }, 200, origin);
    }

    const knownStatuses = new Set(["initiating", "pending", "review", "completed", "failed", "reversed"]);
    if (row.found !== true || typeof row.status !== "string" || !knownStatuses.has(row.status)) {
      return jsonResponse({ error: "Checkout status could not be safely interpreted" }, 503, origin);
    }
    const failedAndVerified = row.status === "failed" && row.verified_terminal_failure === true;
    if (row.status === "failed" && !failedAndVerified) {
      return jsonResponse({ error: "Checkout failure is not verified" }, 503, origin);
    }

    const result: Record<string, unknown> = {
      order_status: row.status,
      terminal: ["completed", "failed", "reversed"].includes(row.status),
      verified: ["completed", "reversed"].includes(row.status) || failedAndVerified,
    };
    if (row.status === "pending") {
      if (typeof row.checkout_url !== "string" || typeof row.tracking_id !== "string") {
        return jsonResponse({ error: "Pending checkout is missing its stored provider result" }, 503, origin);
      }
      result.redirect_url = row.checkout_url;
      result.amount = 20000;
      result.currency = "UGX";
      result.access_period_days = 30;
    }
    return jsonResponse(result, 200, origin);
  } catch (error) {
    const unauthorized = error instanceof Error && error.message === "Unauthorized";
    return jsonResponse({ error: unauthorized ? "Unauthorized" : "Checkout status could not be recovered" }, unauthorized ? 401 : 503, origin);
  }
});
