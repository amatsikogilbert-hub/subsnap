# Unfinished secure access starter

Not deployed or production-ready. Checkout is disabled. This branch includes a complete backup split into base64 parts in `backup/`; the loose files may be incomplete. No credentials are included.

To reconstruct in a trusted development environment: concatenate the numbered files in order, base64-decode to a zip archive, and unzip. SHA-256 of zip: 68442da5c2ae9bab1033c20b97ca2d6f04d931f6b07d3357e83c434606acb5b5

Do not enable checkout or deploy without implementing authoritative cross-device checkout recovery, auditing the SQL and security, testing live Supabase and Pesapal sandbox, and confirming the billing term.
