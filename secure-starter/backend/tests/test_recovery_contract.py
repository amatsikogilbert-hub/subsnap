"""Static regression checks for critical recovery invariants.

These are deliberately source-level checks because no local Supabase/Postgres or
Deno runtime is bundled with this starter. They are not substitutes for live
provider and multi-session database integration tests.
"""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]
SQL = (ROOT / "supabase/migrations/202612300001_subsnap_secure_starter.sql").read_text()
CHECKOUT = (ROOT / "supabase/functions/create-checkout/index.ts").read_text()
IPN = (ROOT / "supabase/functions/pesapal-ipn/index.ts").read_text()


class CheckoutRecoveryTests(unittest.TestCase):
    def test_open_checkout_unique_per_user_and_retries_keep_reference(self):
        self.assertIn("payment_orders_one_open_per_user", SQL)
        self.assertIn("where status in ('initiating', 'pending', 'review')", SQL)
        self.assertIn("where user_id = p_user_id and idempotency_key = p_idempotency_key", SQL)
        self.assertIn("retryable', v_order.status = 'initiating'", SQL)
        self.assertIn("idempotency_key", CHECKOUT)
        self.assertIn("id: row.merchant_reference", CHECKOUT)

    def test_ambiguous_checkout_never_marks_failed_or_rotates_order(self):
        self.assertNotIn("fail_checkout", SQL)
        self.assertNotIn("fail_checkout", CHECKOUT)
        self.assertIn("leave the order initiating", CHECKOUT)
        self.assertIn("Retry with the same idempotency key", CHECKOUT)
        self.assertIn("Never rotate IDs", CHECKOUT)
        self.assertIn("do not create a new payment request", CHECKOUT)

    def test_same_key_concurrent_insert_is_retried_not_conflicted(self):
        exception_body = SQL.split("exception when unique_violation then", 1)[1].split("end;", 1)[0]
        same_key_lookup = exception_body.find("idempotency_key = p_idempotency_key")
        open_order_lookup = exception_body.find("status in ('initiating', 'pending', 'review')")
        self.assertGreaterEqual(same_key_lookup, 0)
        self.assertGreater(open_order_lookup, same_key_lookup)
        self.assertIn("retryable', v_order.status = 'initiating'", exception_body)

    def test_attach_is_idempotent_but_rejects_different_result(self):
        self.assertIn("v_order.status = 'pending'", SQL)
        self.assertIn("v_order.tracking_id = p_tracking_id", SQL)
        self.assertIn("v_order.checkout_url = p_checkout_url", SQL)
        self.assertIn("Provider result conflicts with stored order", SQL)

    def test_ipn_race_is_not_acknowledged_before_order_is_stored(self):
        self.assertIn("if (lookupError || !savedOrder", IPN)
        self.assertIn("return notificationReply(event, 500);", IPN)
        self.assertLess(IPN.find("if (lookupError || !savedOrder"), IPN.find("GetTransactionStatus"))
        self.assertIn("provider.order_tracking_id !== event.trackingId", IPN)

    def test_entitlement_recalculation_is_serialized_per_account(self):
        ledger = SQL.split("create or replace function public.record_payment_status(", 1)[1]
        lock_at = ledger.find("from private.account_access as a")
        status_change_at = ledger.find("if p_status_code = 1 then")
        recalc_at = ledger.find("Replay all non-reversed successful purchases chronologically")
        self.assertGreaterEqual(lock_at, 0)
        self.assertGreater(status_change_at, lock_at)
        self.assertGreater(recalc_at, status_change_at)
        self.assertIn("for update;", ledger[lock_at:status_change_at])

    def test_unapproved_period_is_documented(self):
        readme = (ROOT / "README.md").read_text()
        self.assertIn("provisional, unapproved assumption", readme)
        self.assertIn("confirm whether “monthly” means 30 days or a calendar month", readme)


if __name__ == "__main__":
    unittest.main(verbosity=2)
