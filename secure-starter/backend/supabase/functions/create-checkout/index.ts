import {
  configuredCallbackUrl,
  getAdminClient,
  getIpnNotificationId,
  isAllowedCheckoutUrl,
  isUuid,
  jsonResponse,
  pesapalRequest,
  pesapalToken,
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
      return jsonResponse({ error: "A verified email is required for checkout" }, 403, origin);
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
    const { data: order, error: beginError } = await admin.rpc("begin_checkout", {
      p_user_id: user.id,
      p_idempotency_key: idempotencyKey,
    });
    if (beginError || !order || typeof order !== "object") {
      return jsonResponse({ error: "Checkout could not be started" }, 503, origin);
    }
    const row = order as Record<string, unknown>;
    const orderId = typeof row.order_id === "string" ? row.order_id : null;
    if (!orderId || typeof row.merchant_reference !== "string") {
      return jsonResponse({ error: "Checkout could not be started" }, 503, origin);
    }

    if (row.status === "pending" && typeof row.checkout_url === "string" &&
        typeof row.tracking_id === "string" && isAllowedCheckoutUrl(row.checkout_url)) {
      return jsonResponse({
        order_reference: row.merchant_reference,
        redirect_url: row.checkout_url,
        amount: 20000,
        currency: "UGX",
        access_period_days: 30,
      }, 200, origin);
    }
    if (row.retryable !== true || row.status !== "initiating") {
      return jsonResponse({
        error: row.conflict === true
          ? "A different checkout is still unresolved. Retry its original request; do not start another payment."
          : "This checkout cannot be retried. Contact support before starting another payment.",
      }, 409, origin);
    }

    // On a timeout or lost response, the DB row remains initiating. Re-submit
    // exactly the same persisted merchant_reference. Pesapal documents repeated
    // order IDs return the existing order/tracking ID, not a second order.
    const token = await pesapalToken();
    const submit = await pesapalRequest("/api/Transactions/SubmitOrderRequest", token, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: row.merchant_reference,
        currency: "UGX",
        amount: 20000,
        description: "SubSnap subscription access",
        callback_url: configuredCallbackUrl(),
        notification_id: getIpnNotificationId(),
        billing_address: {
          email_address: user.email,
          country_code: "UG",
        },
      }),
    });

    if (String(submit.status) !== "200" || submit.error != null ||
        typeof submit.order_tracking_id !== "string" ||
        !isAllowedCheckoutUrl(submit.redirect_url)) {
      // Provider errors/timeouts can be ambiguous: leave the order initiating so
      // the same key/reference can safely be submitted again. Never rotate IDs.
      return jsonResponse({
        error: "Checkout result could not be confirmed. Retry with the same idempotency key; do not create a new payment request.",
      }, 502, origin);
    }

    const { error: attachError } = await admin.rpc("attach_checkout_result", {
      p_order_id: orderId,
      p_user_id: user.id,
      p_tracking_id: submit.order_tracking_id,
      p_checkout_url: submit.redirect_url,
    });
    if (attachError) {
      // Do not grant access. The provider order may need operator reconciliation.
      return jsonResponse({ error: "Checkout could not be safely recorded; no access was granted" }, 503, origin);
    }

    return jsonResponse({
      order_reference: row.merchant_reference,
      redirect_url: submit.redirect_url,
      amount: 20000,
      currency: "UGX",
      access_period_days: 30,
    }, 200, origin);
  } catch (error) {
    // Keep any persisted initiating order unchanged on every ambiguous exception;
    // the same idempotency key will recover it through Pesapal's order ID.
    const unauthorized = error instanceof Error && error.message === "Unauthorized";
    return jsonResponse({ error: unauthorized ? "Unauthorized" : "Checkout could not be completed" }, unauthorized ? 401 : 502, origin);
  }
});
