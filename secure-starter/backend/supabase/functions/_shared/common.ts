import { createClient, type SupabaseClient, type User } from "npm:@supabase/supabase-js@2";

export const corsHeaders = (origin: string | null) => {
  const allowed = Deno.env.get("SUBSNAP_APP_ORIGIN");
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Vary": "Origin",
  };
  if (allowed && origin === allowed) headers["Access-Control-Allow-Origin"] = allowed;
  return headers;
};

export function jsonResponse(body: unknown, status = 200, origin: string | null = null) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders(origin),
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export function preflight(req: Request): Response | null {
  if (req.method !== "OPTIONS") return null;
  return new Response(null, { status: 204, headers: corsHeaders(req.headers.get("origin")) });
}

function env(name: string): string {
  const value = Deno.env.get(name)?.trim();
  if (!value) throw new Error(`Missing server configuration: ${name}`);
  return value;
}

export function getAdminClient(): SupabaseClient {
  return createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function requireUser(req: Request): Promise<User> {
  const authorization = req.headers.get("authorization") ?? "";
  const match = authorization.match(/^Bearer\s+([^\s]+)$/i);
  if (!match) throw new Error("Unauthorized");
  const url = env("SUPABASE_URL");
  const anonKey = env("SUPABASE_ANON_KEY");
  const userClient = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${match[1]}` } },
  });
  const { data, error } = await userClient.auth.getUser(match[1]);
  if (error || !data.user) throw new Error("Unauthorized");
  return data.user;
}

export function pesapalBase(): string {
  const environment = env("PESAPAL_ENV");
  if (environment === "sandbox") return "https://cybqa.pesapal.com/pesapalv3";
  if (environment === "live") return "https://pay.pesapal.com/v3";
  throw new Error("PESAPAL_ENV must be sandbox or live");
}

async function fetchJson(url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error("Pesapal request failed");
  const value: unknown = await response.json();
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid Pesapal response");
  }
  return value as Record<string, unknown>;
}

export async function pesapalToken(): Promise<string> {
  const base = pesapalBase();
  const body = await fetchJson(`${base}/api/Auth/RequestToken`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({
      consumer_key: env("PESAPAL_CONSUMER_KEY"),
      consumer_secret: env("PESAPAL_CONSUMER_SECRET"),
    }),
  });
  if (String(body.status) !== "200" || typeof body.token !== "string" || !body.token) {
    throw new Error("Pesapal authentication failed");
  }
  return body.token;
}

export async function pesapalRequest(path: string, token: string, init: RequestInit = {}) {
  const base = pesapalBase();
  return await fetchJson(`${base}${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
}

export function isAllowedCheckoutUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > 2000) return false;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" &&
      ["cybqa.pesapal.com", "pay.pesapal.com"].includes(url.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function configuredCallbackUrl(): string {
  const raw = env("SUBSNAP_CALLBACK_URL");
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("Callback URL must use HTTPS");
  return raw;
}

export function getIpnNotificationId(): string {
  const id = env("PESAPAL_NOTIFICATION_ID");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Invalid Pesapal notification ID");
  return id;
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}
