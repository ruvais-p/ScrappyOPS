"""HTTP side of the staff app: one data endpoint the pages post their queries to, the few named actions, photo storage, and the
two helpers (manage logins, resolve a map link). Logins are the same tokens as the rest of the system."""
import json
import logging

from django.db import DataError, IntegrityError, transaction
from django.http import FileResponse, Http404, HttpResponse, JsonResponse
from django.views.decorators.csrf import csrf_exempt

from core import auth
from core.api.views import Encoder
from core.models import ImmutableError
from core.services.common import ApiError, fetch_one
from kwd import functions, history, invoice_pdf, razorpay, storage
from kwd.engine import run_query
from kwd.rules import RULES, days, franchise, telecaller
from kwd.scope import HO, KCtx, ZM

log = logging.getLogger("kwd.api")


def jr(data, status=200):
    r = HttpResponse(json.dumps(data, cls=Encoder, separators=(",", ":")), status=status, content_type="application/json")
    r["Cache-Control"] = "no-store"
    return r


def err(message, status=400, code="P0001", details=None, hint=None):
    return jr({"error": {"message": message, "code": code, "details": details, "hint": hint}}, status)


def caller(request):
    c = auth.context_from_request(request)
    return KCtx(c.uid, c.session_id)


def body_of(request):
    try:
        return json.loads(request.body or b"{}")
    except ValueError:
        raise ApiError("The request body is not valid JSON.", code="PGRST102")


def guarded(view):
    """Common wrapper: sign-in check, one database transaction per request, and plain-language errors."""
    @csrf_exempt
    def wrapped(request, *a, **k):
        try:
            ctx = caller(request)
        except auth.AuthError as e:
            return err(e.body.get("message") or e.body.get("error_description") or "Please log in again.", e.status, str(e.body.get("code", "401")))
        try:
            if not ctx.session_valid():
                raise ApiError("You were logged out because this account was opened on another device.", code="PGRST301", status=401)
            with transaction.atomic():
                return view(request, ctx, *a, **k)
        except ApiError as e:
            return err(e.message, e.status, e.code, e.details, e.hint)
        except ImmutableError as e:
            return err(str(e))
        except IntegrityError as e:
            text = str(e)
            log.warning("kwd write refused by the database: %s", text)
            if "duplicate key" in text or "unique" in text.lower():
                name = text.split('"')[1] if '"' in text else "key"
                return err(f'duplicate key value violates unique constraint "{name}"', 409, "23505")
            return err("That change is not allowed. Check the values and try again.", 400, "23000")
        except DataError as e:
            log.warning("kwd bad value: %s", e)
            return err("One of the values is not valid.", 400, "22000")
        except Exception:
            log.exception("kwd request failed")
            return err("Something went wrong on the server. Try again.", 500, "XX000")
    return wrapped


@csrf_exempt
def session_status(request):
    """Is this login still the person's newest one? Polled by the page; never raises. valid is null when it cannot tell
    (for example the access token just expired), so the page does not sign anyone out by mistake."""
    try:
        c = auth.context_from_request(request, required=False)
    except auth.AuthError:
        return jr({"valid": None})
    if c is None:
        return jr({"valid": None})
    return jr({"valid": c.session_valid()})


@guarded
def query(request, ctx):
    if request.method != "POST":
        return err("Use POST", 405)
    return jr(run_query(ctx, body_of(request)))


ACTIONS = {
    "razorpay_create": razorpay.create,
    "razorpay_history": razorpay.history,
    "pay_month": lambda ctx, a: days.pay_month(ctx, a.get("p_tso"), a.get("p_month"), a.get("p_ref"), a.get("p_note")),
    "flag_day": lambda ctx, a: days.flag_day(ctx, a.get("p_day"), a.get("p_flag"), a.get("p_reason")),
    "lsgd_history": lambda ctx, a: history.lsgd_history(ctx, a.get("p_lsgd")),
    "lsgds_history": lambda ctx, a: history.lsgds_history(ctx, a.get("p_lsgds")),
    "correct_km": lambda ctx, a: days.correct_km(ctx, a.get("p_day"), a.get("p_km"), a.get("p_reason")),
    "fr_record_sale": lambda ctx, a: franchise.record_sale(ctx, **{k: v for k, v in a.items()}),
    "fr_cancel_sale": lambda ctx, a: franchise.cancel_sale(ctx, a.get("p_sale"), a.get("p_reason")),
    "fr_receive_payment": lambda ctx, a: franchise.receive_payment(ctx, a.get("p_sale"), a.get("p_amount"), a.get("p_method"), a.get("p_reference")),
    "tc_record_sale": lambda ctx, a: telecaller.record_sale(ctx, **{k: v for k, v in a.items()}),
    "tc_cancel_sale": lambda ctx, a: telecaller.cancel_sale(ctx, a.get("p_sale"), a.get("p_reason")),
    "tc_receive_payment": lambda ctx, a: telecaller.receive_payment(ctx, a.get("p_sale"), a.get("p_amount"), a.get("p_method"), a.get("p_reference")),
}


@guarded
def rpc(request, ctx, fn):
    if request.method != "POST":
        return err("Use POST", 405)
    if fn not in ACTIONS:
        return err(f"Could not find the function public.{fn} in the schema cache", 404, "PGRST202")
    ctx.need_active()
    return jr({"data": ACTIONS[fn](ctx, body_of(request))})


@guarded
def function(request, ctx, name):
    if request.method != "POST":
        return err("Use POST", 405)
    ctx.need_active()
    body = body_of(request)
    if name == "admin-users":
        return jr(functions.admin_users(ctx, body))
    if name == "resolve-map-link":
        return jr(functions.resolve_map_link(body))
    return err("Unknown function", 404)


# ---------------------------------------------------------------------------------------------- photos
MAX_PHOTO = 8 * 1024 * 1024


@guarded
def storage_upload(request, ctx):
    """POST raw image bytes with ?path=<user id>/<file name>. A person can add files only under their own folder."""
    if request.method != "POST":
        return err("Use POST", 405)
    ctx.need_active()
    path = request.GET.get("path", "")
    if not storage.valid_name(path) or path.split("/")[0] != str(ctx.uid):
        raise ApiError('new row violates row-level security policy for table "objects"', status=403, code="42501")
    data = request.body
    if not data or len(data) > MAX_PHOTO:
        raise ApiError("The photo is empty or too large (limit 8 MB).")
    try:
        storage.save(path, data)
    except FileExistsError:
        raise ApiError("The resource already exists", status=409, code="Duplicate")
    except ValueError:
        raise ApiError("Upload a valid JPEG, PNG, or WebP photo under 8 MB.")
    return jr({"path": path})


@guarded
def storage_sign(request, ctx):
    if request.method != "POST":
        return err("Use POST", 405)
    ctx.need_active()
    b = body_of(request)
    path = b.get("path", "")
    if not storage.valid_name(path):
        raise ApiError("Object not found", status=404)
    owner = path.split("/", 1)[0]
    if owner != str(ctx.uid) and ctx.role != HO:
        # A zonal manager may inspect evidence from their own team, not photos
        # uploaded by staff in another zone or by other roles.
        managed = ctx.role == ZM and fetch_one(
            "select 1 from kwd_profiles where id = %(owner)s and role = 'tso' "
            "and manager_id = %(manager)s and is_active",
            {"owner": owner, "manager": ctx.uid},
        )
        if not managed:
            raise ApiError("Object not found", status=404)
    if not storage.exists(path):
        raise ApiError("Object not found", status=404)
    seconds = min(int(b.get("expiresIn") or 3600), 86400 * 7)
    return jr({"signedUrl": f"/kwd/api/storage/object?token={storage.sign(path, seconds)}"})


def storage_object(request):
    """The link a signed address points to. It works for the time it was made for, for whoever holds it."""
    try:
        path = storage.unsign(request.GET.get("token", ""), 86400 * 7)
    except Exception:
        raise Http404()
    if not storage.exists(path):
        raise Http404()
    resp = FileResponse(open(storage.file_of(path), "rb"), content_type="image/jpeg")
    resp["Cache-Control"] = "private, max-age=300"
    resp["X-Content-Type-Options"] = "nosniff"
    resp["Content-Security-Policy"] = "default-src 'none'; sandbox"
    resp["Content-Disposition"] = 'inline; filename="photo.jpg"'
    return resp


# ---------------------------------------------------------------------------------------------- invoices
@guarded
def sale_invoice_pdf(request, ctx, sale_id):
    """The tax invoice of one sale as a PDF file. Whoever may see the sale may download its invoice: a franchise sale (its
    franchisee and Head Office) or a telecaller's own bill (that telecaller and Head Office)."""
    if request.method != "GET":
        return err("Use GET", 405)
    ctx.need_active()
    sale = run_query(ctx, {"table": "fr_sales", "op": "select", "select": "*", "filters": [["eq", "id", str(sale_id)]], "order": [], "maybe": True}).get("data")
    items_table = "kwd_fr_sale_items"
    if not sale:
        sale = run_query(ctx, {"table": "tc_sales", "op": "select", "select": "*", "filters": [["eq", "id", str(sale_id)]], "order": [], "maybe": True}).get("data")
        items_table = "kwd_tc_sale_items"
    if not sale:
        raise ApiError("Invoice not found", status=404)
    items, seller, district = invoice_pdf.gather(sale, items_table)
    resp = HttpResponse(invoice_pdf.build(sale, items, seller, district), content_type="application/pdf")
    resp["Content-Disposition"] = f'attachment; filename="{invoice_pdf.file_name(sale)}"'
    resp["Cache-Control"] = "no-store"
    resp["X-Content-Type-Options"] = "nosniff"
    return resp
