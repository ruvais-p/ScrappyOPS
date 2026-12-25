"""Invoice collections. Amounts crossing the provider boundary are integer paise."""
import base64
import hashlib
import hmac
import json
import logging
import os
import re
from decimal import Decimal, InvalidOperation
from types import SimpleNamespace
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import UUID

from django.db import transaction
from django.http import HttpResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_POST

from core.services.common import ApiError, fetch, fetch_one
from kwd.scope import HO, TC

log = logging.getLogger(__name__)
TABLE = "kwd_razorpay_payment_requests"
PATH = {"link": "payment_links", "qr": "payments/qr_codes"}
COLLECTOR_ROLE = {"tc": TC, "fr": HO}
OPEN = "('creating','pending','closing','needs_review')"


def provider(path, data=None):
    key = os.environ["RAZORPAY_KEY_ID"] + ":" + os.environ["RAZORPAY_KEY_SECRET"]
    headers = {"Authorization": "Basic " + base64.b64encode(key.encode()).decode(), "Content-Type": "application/json"}
    request = Request("https://api.razorpay.com/v1/" + path, headers=headers,
                      data=json.dumps(data).encode() if data is not None else None)
    with urlopen(request, timeout=8) as response:
        return json.load(response)


def invoice(ctx, kind, sale):
    if kind not in COLLECTOR_ROLE or ctx.role != COLLECTOR_ROLE[kind]:
        raise ApiError("Collection access denied", status=403)
    row = fetch_one(f"select * from kwd_{kind}_sales where id=%s for update", [sale])
    if not row or (kind == "tc" and row["telecaller_id"] != ctx.uid):
        raise ApiError("Invoice not found", status=404)
    return row


def history(ctx, args):
    kind, sale = args.get("kind"), args.get("sale")
    invoice(ctx, kind, sale)
    return fetch(f"""select id,channel,amount,currency,status,created_at,expires_at,
                    case when status='pending' and expires_at>now() then share_url end as share_url
                    from {TABLE} where {kind}_sale=%s order by created_at desc""", [sale])


def create(ctx, args):
    kind, sale, channel = args.get("kind"), args.get("sale"), args.get("channel")
    bill = invoice(ctx, kind, sale)
    if channel not in PATH or not bill["invoice_no"] or bill["status"] != "active":
        raise ApiError("Select a collection channel and an active, issued invoice")
    try:
        amount = Decimal(str(args.get("amount")))
    except InvalidOperation:
        raise ApiError("Enter a valid amount")
    if not amount.is_finite() or not 0 < amount <= bill["total"] - bill["amount_received"] or amount != amount.quantize(Decimal(".01")):
        raise ApiError("Enter a positive amount in whole paise within the balance due")
    existing = fetch_one(f"select id from {TABLE} where {kind}_sale=%s and status in {OPEN}", [sale])
    if existing:
        return existing["id"]
    if not all(os.getenv(name) for name in ("RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET")):
        raise ApiError("Razorpay collections are not configured", status=503)
    row = fetch_one(f"""insert into {TABLE} ({kind}_sale,issued_by,channel,amount,expires_at)
                        values (%s,%s,%s,%s,now() + %s::interval) returning *""",
                    [sale, ctx.uid, channel, int(amount * 100), "2 hours" if channel == "qr" else "1 day"])
    transaction.on_commit(lambda: issue(row), robust=True)
    return row["id"]


def set_status(key, status):
    fetch_one(f"update {TABLE} set status=%s,updated_at=now() where id=%s returning id", [status, key])


def issue(row):
    ref = str(row["id"])
    data = {"notes": {"scrappy_request": ref}}
    expiry = int(row["expires_at"].timestamp())
    if row["channel"] == "link":
        data.update(amount=row["amount"], currency="INR", reference_id=ref, accept_partial=False, expire_by=expiry)
    else:
        data.update(type="upi_qr", usage="single_use", fixed_amount=True, payment_amount=row["amount"], close_by=expiry)
    try:
        entity = provider(PATH[row["channel"]], data)
    except HTTPError as exc:
        if exc.code in (400, 401, 403, 422):
            fetch_one(f"update {TABLE} set status='failed', updated_at=now() where id=%s and status in ('creating','closing') and resource_id is null returning id", [ref])
        return
    except (OSError, ValueError):
        log.warning("Razorpay issuance outcome unknown for %s", ref)
        return
    bound = bind(row["id"], entity)
    if bound and bound["status"] == "closing":
        close(bound)


def bind(key, entity):
    row = fetch_one(f"""update {TABLE} set resource_id=%s, share_url=coalesce(%s,share_url),
        expires_at=coalesce(to_timestamp(%s),expires_at),
        status=case when status='creating' then 'pending' else status end,updated_at=now()
        where id=%s and (resource_id is null or resource_id=%s) returning *""",
        [entity["id"], entity.get("short_url") or entity.get("image_url"), entity.get("close_by") or entity.get("expire_by"), key, entity["id"]])
    return row


def close(row):
    if not row["resource_id"]:
        return
    suffix = "cancel" if row["channel"] == "link" else "close"
    try:
        provider(f"{PATH[row['channel']]}/{row['resource_id']}/{suffix}", {})
    except (OSError, ValueError):
        log.warning("Razorpay closure pending for %s", row["id"])
        return
    fetch_one(f"update {TABLE} set status='cancelled', updated_at=now() where id=%s and status='closing' returning id", [row["id"]])


def balance_changed(kind, sale):
    row = fetch_one(f"""update {TABLE} r set status='closing',updated_at=now() from kwd_{kind}_sales s
        where s.id=%s and r.{kind}_sale=s.id and r.status in ('creating','pending')
        and (s.status='cancelled' or r.amount>(s.total-s.amount_received)*100) returning r.*""", [sale])
    if row:
        transaction.on_commit(lambda: close(row), robust=True)


EVENTS = {"payment_link.paid": "link", "payment_link.expired": "link", "payment_link.cancelled": "link",
          "qr_code.created": "qr", "qr_code.credited": "qr", "qr_code.closed": "qr"}


@transaction.atomic
def process(event, payload):
    channel = EVENTS.get(event)
    if not channel:
        return
    entity = payload[event.split(".")[0]]["entity"]
    ref = entity.get("reference_id") or (entity.get("notes") or {}).get("scrappy_request")
    resource = entity["id"]
    prefix = "plink_" if channel == "link" else "qr_"
    if not resource.startswith(prefix):
        raise ValueError("Unexpected resource type")
    try:
        key = str(UUID(str(ref)))
    except ValueError:
        key = None
    row = fetch_one(f"""select * from {TABLE} where channel=%s and
        (resource_id=%s or (resource_id is null and id=%s))""", [channel, resource, key])
    if not row:
        return
    kind = "tc" if row["tc_sale"] else "fr"
    sale = row[kind + "_sale"]
    bill = fetch_one(f"select * from kwd_{kind}_sales where id=%s for update", [sale])
    row = bind(row["id"], entity)
    if not row:
        return
    if event == "qr_code.closed" and (entity.get("close_reason") == "paid" or entity.get("payments_count_received")):
        return  # The separate credit event identifies the captured payment.
    if event.endswith((".expired", ".cancelled", ".closed")):
        if row["status"] in ("creating", "pending", "closing"):
            expired = event.endswith(".expired") or entity.get("close_reason") in ("on_expiry", "expired")
            if entity.get("closed_at") and entity.get("close_by"):
                expired |= int(entity["closed_at"]) >= int(entity["close_by"])
            set_status(row["id"], "expired" if expired else "cancelled")
        return
    if event == "qr_code.created":
        if row["status"] == "closing":
            transaction.on_commit(lambda: close(row), robust=True)
        return
    payment = payload["payment"]["entity"]
    if payment.get("status") != "captured":
        if not re.fullmatch(r"pay_[A-Za-z0-9]+", payment["id"]):
            raise ValueError("Invalid payment ID")
        payment = provider("payments/" + payment["id"])
    if payment["status"] != "captured":
        raise ValueError("Awaiting capture")
    capture = fetch_one("""insert into kwd_razorpay_captures(payment_id,request_id,amount,currency,method)
        values (%s,%s,%s,%s,%s) on conflict do nothing returning payment_id""",
        [payment["id"], row["id"], payment["amount"], payment["currency"], payment["method"]])
    if not capture:
        return
    amount = Decimal(payment["amount"]) / 100
    if (payment["amount"] != row["amount"] or payment["currency"] != "INR" or bill["status"] != "active"
            or amount > bill["total"] - bill["amount_received"] or row["status"] in ("paid", "needs_review")):
        set_status(row["id"], "needs_review")
        return
    from kwd.rules import franchise, telecaller
    rules = telecaller if kind == "tc" else franchise
    actor = SimpleNamespace(uid=row["issued_by"], role=COLLECTOR_ROLE[kind])
    method = {"netbanking": "bank_transfer", "upi": "upi", "card": "card"}.get(payment["method"], "other")
    set_status(row["id"], "paid")
    receipt = rules.receive_payment(actor, sale, amount, method, payment["id"])
    fetch_one("update kwd_razorpay_captures set receipt_id=%s where payment_id=%s returning receipt_id", [receipt, payment["id"]])


@csrf_exempt
@require_POST
def webhook(request):
    secret = os.getenv("RAZORPAY_WEBHOOK_SECRET")
    if not secret:
        return HttpResponse(status=503)
    expected = hmac.new(secret.encode(), request.body, hashlib.sha256).hexdigest()
    signature = request.headers.get("X-Razorpay-Signature", "")
    if not hmac.compare_digest(expected.encode(), signature.encode()):
        return HttpResponse(status=403)
    try:
        message = json.loads(request.body)
        process(message["event"], message["payload"])
    except (KeyError, TypeError, ValueError):
        return HttpResponse(status=400)
    return HttpResponse(status=204)
