// Public Supabase project settings only. Never put a service_role key in this file.
// These settings are public; server-side policies must enforce access.
window.SUBSNAP_CONFIG = Object.freeze({
  supabaseUrl: 'https://ycsfrzzhszaununuimbf.supabase.co',
  supabaseAnonKey: 'sb_publishable_M4q8yx3uOThi6Cno5fWDAQ_qm7TsU1_',
  // Intentionally locked: local recovery code is not deployed or integration-tested.
  // Keep false until the backend migration/functions and payment setup are reviewed and verified.
  checkoutEnabled: false
});
