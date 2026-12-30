import {
  getAdminClient,
  jsonResponse,
  pesapalRequest,
  pesapalToken,
} from "../_shared/common.ts";

function notificationReply(
  event: { type: string; trackingId: string; merchantReference: string },
  status: 200 | 500,
) {
  return new Response(JSON.stringify({
    orderNotificationType: event.type,
    orderTrackingId: event.trackingId,
    orderMerchantReference: event.merchantReference,
    status,
  }), {
    status: status === 200 ? 200 : 500,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

Deno.serve(async (req: Request) => {
  if (req.method !== "GET") return jsonResponse({ error: "Method not allowed" }, 405);

  const query = new URL(req.url).searchParams;
  const event = {
    type: query.get("OrderNotificationType") ?? "",
    trackingId: query.get("OrderTrackingId") ?? "",
    merchantReference: query.get("OrderMerchantReference") ?? "",
  };
  if (!event.trackingId || event.trackingId.length > 200 ||
      !event.merchantReference || event.merchantReference.length > 100 ||
      event.type !== "IPNCHANGE") {
    return notificationReply(event, 500);
  }

  try {
    const admin = getAdminClient();
    const { data: savedOrder, error: lookupError } = await admin.rpc("lookup_ipn_order", {
      p_tracking_id: event.trackingId,
      p_merchant_reference: event.merchantReference,
    });
    if (lookupError || !savedOrder || typeof savedOrder !== "object") {
      return notificationReply(event, 500);
    }

    // Pesapal's IPN is a notification, not proof of payment. Re-query its API
    // with server-held credentials and only pass the matching status to SQL.
    const token = await pesapalToken();
    const provider = await pesapalRequest(
      `/api/Transactions/GetTransactionStatus?orderTrackingId=${encodeURIComponent(event.trackingId)}`,
      token,
      { method: "GET" },
    );
    if (String(provider.status) !== "200" || provider.error != null ||
        provider.order_tracking_id !== event.trackingId ||
        provider.merchant_reference !== event.merchantReference) {
      return notificationReply(event, 500);
    }

    const statusCode = Number(provider.status_code);
    if (![0, 1, 2, 3].includes(statusCode)) return notificationReply(event, 500);
    const amount = typeof provider.amount === "number" || typeof provider.amount === "string"
      ? Number(provider.amount)
      : null;
    if (statusCode === 1 && (amount === null || !Number.isFinite(amount))) {
      return notificationReply(event, 500);
    }

    const { data: recorded, error: recordError } = await admin.rpc("record_payment_status", {
      p_tracking_id: event.trackingId,
      p_merchant_reference: event.merchantReference,
      p_status_code: statusCode,
      p_amount: amount,
      p_currency: typeof provider.currency === "string" ? provider.currency : null,
      p_confirmation_code: typeof provider.confirmation_code === "string"
        ? provider.confirmation_code
        : null,
    });
    if (recordError || !recorded || typeof recorded !== "object") {
      return notificationReply(event, 500);
    }
    const result = recorded as Record<string, unknown>;
    if (result.processed !== true) return notificationReply(event, 500);
    return notificationReply(event, 200);
  } catch {
    // No user/provider secrets, payment details, or raw payloads are logged.
    return notificationReply(event, 500);
  }
});
