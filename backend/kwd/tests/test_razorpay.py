import hashlib
import hmac
import json
import os
from unittest.mock import patch

from core.services.common import fetch_one
from kwd.tests.base import KwdCase, Person


@patch.dict(os.environ, RAZORPAY_KEY_ID="test", RAZORPAY_KEY_SECRET="test", RAZORPAY_WEBHOOK_SECRET="webhook")
class CollectionTests(KwdCase):
    def setUp(self):
        super().setUp()
        self.make_world()
        self.tc_id = self.person_row("tc@k.test", "Caller", "telecaller")
        self.tc = Person(self.client, "tc@k.test")
        self.sales = {}
        for kind, column, owner in (("tc", "telecaller_id", self.tc_id), ("fr", "franchise_id", self.fr_id)):
            self.sales[kind] = str(fetch_one(f"""insert into kwd_{kind}_sales
                ({column},customer_name,customer_type,sale_date,total,invoice_no)
                values (%s,'Customer','B2C',current_date,100,'INV-1') returning id""", [owner])["id"])

    def args(self, kind):
        return dict(kind=kind, sale=self.sales[kind], amount="30.50", channel="qr" if kind == "tc" else "link")

    def issue(self, kind, fail=False):
        user = self.tc if kind == "tc" else self.ho
        self.entity = {"id": "qr_Test" if kind == "tc" else "plink_Test",
                       "image_url" if kind == "tc" else "short_url": "https://rzp.io/example"}
        with patch("kwd.razorpay.provider", return_value=self.entity, side_effect=TimeoutError() if fail else None) as api:
            with self.captureOnCommitCallbacks(execute=True):
                ref = user.rpc("razorpay_create", **self.args(kind))
            path, body = api.call_args.args
            self.assertEqual(body["notes"]["scrappy_request"], ref)
            if kind == "tc":
                self.assertEqual(path, "payments/qr_codes")
                self.assertEqual((body["type"], body["usage"], body["fixed_amount"], body["payment_amount"]),
                                 ("upi_qr", "single_use", True, 3050))
            else:
                self.assertEqual(path, "payment_links")
                self.assertEqual((body["reference_id"], body["amount"], body["accept_partial"]), (ref, 3050, False))
            self.assertEqual(user.rpc("razorpay_create", **self.args(kind)), ref)
            self.assertEqual(api.call_count, 1)
        self.entity["notes"] = {"scrappy_request": ref}

    def notify(self, kind, amount=3050, valid=True):
        resource = "qr_code" if kind == "tc" else "payment_link"
        payment = dict(id="pay_" + kind, status="captured", currency="INR", amount=amount, method="upi")
        body = json.dumps({"event": resource + (".credited" if kind == "tc" else ".paid"),
                           "payload": {resource: {"entity": self.entity}, "payment": {"entity": payment}}}).encode()
        signature = hmac.new(b"webhook", body, hashlib.sha256).hexdigest()
        return self.client.post("/kwd/api/razorpay/webhook", data=body, content_type="application/json",
                                HTTP_X_RAZORPAY_SIGNATURE=signature if valid else "invalid").status_code

    def test_posting_and_redelivery(self):
        for kind, user in (("fr", self.ho), ("tc", self.tc)):
            self.issue(kind)
            self.assertEqual(self.notify(kind, valid=False), 403)
            for _ in range(2):
                self.assertEqual(self.notify(kind), 204)
            history = user.rpc("razorpay_history", kind=kind, sale=self.sales[kind])
            self.assertEqual(history[0]["status"], "paid")
            receipts = user.select(kind + "_payment_receipts", "*")
            self.assertEqual(len(receipts), 1)
            self.assertEqual(float(receipts[0]["amount"]), 30.5)
            self.assertEqual(float(user.select(kind + "_sales", "amount_received")[0]["amount_received"]), 30.5)

    def test_unknown_creation_and_mismatched_capture(self):
        self.issue("tc", fail=True)
        self.assertEqual(self.notify("tc", amount=3000), 204)
        self.assertEqual(self.tc.rpc("razorpay_history", **self.args("tc"))[0]["status"], "needs_review")
        self.assertFalse(self.tc.select("tc_payment_receipts", "*"))

    def test_collection_scope_and_amount(self):
        args = self.args("tc")
        self.ho.fails("access denied", self.ho.rpc, "razorpay_create", **args)
        self.fr.fails("access denied", self.fr.rpc, "razorpay_history", **self.args("fr"))
        self.person_row("other@k.test", "Other", "telecaller")
        other = Person(self.client, "other@k.test")
        other.fails("not found", other.rpc, "razorpay_history", **args)
        for amount in ("0", "-1", "101", "NaN", "0.001"):
            self.tc.fails("amount", self.tc.rpc, "razorpay_create", **{**args, "amount": amount})

    def test_capture_after_cancel(self):
        self.issue("fr")
        with patch("kwd.razorpay.provider") as cancel, self.captureOnCommitCallbacks(execute=True):
            self.ho.rpc("fr_cancel_sale", p_sale=self.sales["fr"], p_reason="Customer cancelled")
        cancel.assert_called_once()
        self.assertEqual(self.notify("fr"), 204)
        self.assertEqual(self.ho.rpc("razorpay_history", **self.args("fr"))[0]["status"], "needs_review")
        self.assertFalse(self.ho.select("fr_payment_receipts", "*"))

    def test_franchise_balance_edit_closes_request(self):
        self.issue("fr")
        with patch("kwd.razorpay.provider") as cancel, self.captureOnCommitCallbacks(execute=True):
            self.fr.update("fr_sales", {"amount_received": 95}, [["eq", "id", self.sales["fr"]]])
        cancel.assert_called_once_with("payment_links/plink_Test/cancel", {})
        self.assertEqual(self.ho.rpc("razorpay_history", **self.args("fr"))[0]["status"], "cancelled")

    def test_reconcile_link_after_timeout(self):
        from kwd.management.commands.reconcile_razorpay import reconcile
        self.issue("fr", fail=True)
        row = fetch_one("select * from kwd_razorpay_payment_requests")
        entity = {**self.entity, "reference_id": str(row["id"]), "status": "paid",
                  "payments": [{"payment_id": "pay_Test"}]}
        payment = dict(id="pay_Test", status="captured", currency="INR", amount=3050, method="card")
        with patch("kwd.razorpay.provider", side_effect=[{"payment_links": [entity]}, payment]):
            reconcile(row)
        self.assertEqual(self.ho.rpc("razorpay_history", **self.args("fr"))[0]["status"], "paid")
