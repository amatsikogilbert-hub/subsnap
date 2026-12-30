// Public Supabase project settings only. Never put a service_role key in this file.
// Replace both placeholders before hosting this static frontend.
window.SUBSNAP_CONFIG = Object.freeze({
  supabaseUrl: 'https://YOUR-PROJECT-REF.supabase.co',
  supabaseAnonKey: 'YOUR_PUBLIC_ANON_KEY',
  // Intentionally locked: backend currently lacks the terminal-order recovery response the frontend needs.
  // Do not enable until create-checkout returns an authoritative, user-scoped failed/finalized status.
  checkoutEnabled: false
});
