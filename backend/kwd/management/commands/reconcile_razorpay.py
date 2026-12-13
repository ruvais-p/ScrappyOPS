"""Recover invoice collections from merchant API state after a missed response or webhook."""
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from core.services.common import fetch, fetch_one
from kwd import razorpay as rp


def pages(path):
    offset = 0
    while True:
        separator = "&" if "?" in path else "?"
        items = rp.provider(f"{path}{separator}count=100&skip={offset}")["items"]
        yield from items
        if len(items) < 100:
            break
        offset += len(items)


def reconcile(row):
    channel = row["channel"]
    path = rp.PATH[channel]
    key = str(row["id"])
    if row["resource_id"]:
        entity = rp.provider(f"{path}/{row['resource_id']}")
    elif channel == "link":
        candidates = rp.provider(f"{path}?reference_id={key}")["payment_links"]
        entity = next((r for r in candidates if r.get("reference_id") == key), None)
    else:
        since = int(row["created_at"].timestamp()) - 60
        entity = next((r for r in pages(f"{path}?from={since}")
                       if (r.get("notes") or {}).get("scrappy_request") == key), None)
    if not entity:
        if timezone.now() > row["expires_at"]:
            fetch_one(f"""update {rp.TABLE} set status='expired',updated_at=now()
                where id=%s and resource_id is null and status in ('creating','closing') returning id""", [key])
        return
    current = rp.bind(key, entity)
    if not current:
        raise ValueError("Provider resource changed")
    kind = "payment_link" if channel == "link" else "qr_code"
    payload = {kind: {"entity": entity}}
    if channel == "link":
        payments = (rp.provider("payments/" + p["payment_id"]) for p in entity.get("payments") or [])
    else:
        payments = pages(f"{path}/{entity['id']}/payments") if entity.get("payments_count_received") else ()
    for payment in payments:
        if payment["status"] == "captured":
            payload["payment"] = {"entity": payment}
            rp.process(kind + (".paid" if channel == "link" else ".credited"), payload)
    if entity["status"] in ("expired", "cancelled", "closed"):
        rp.process(kind + "." + entity["status"], payload)
    elif current["status"] == "closing" and entity["status"] in ("active", "created"):
        rp.close(current)


class Command(BaseCommand):
    help = "Refresh unresolved Razorpay invoice collections from the configured merchant account."

    def handle(self, **options):
        failures = 0
        for row in fetch(f"""select * from {rp.TABLE} where status in ('creating','closing','pending')
                          and created_at < now() - interval '1 minute' order by created_at"""):
            try:
                reconcile(row)
            except (KeyError, ValueError, OSError) as exc:
                self.stderr.write(f"{row['id']}: {type(exc).__name__}")
                failures += 1
        if failures:
            raise CommandError(f"{failures} collections could not be refreshed")
