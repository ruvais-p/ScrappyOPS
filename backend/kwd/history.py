"""The change history of one LSGD, from the audit log.

Every add, edit and delete on an LSGD, its contacts, deal, follow-ups, status updates and visits is in kwd_audit_log with
the old and new values. Only Head Office can read that log directly, so this returns the part about one LSGD to anyone
who can see that LSGD (its ZM, its TSOs, Head Office), trimmed to the fields that mean something to a person.
"""
from uuid import UUID

from core.services.common import ApiError, fetch
from kwd.scope import Params, Scope

# per table: the fields shown in the history (GPS, photo paths and internal ids stay out)
FIELDS = {
    "lsgds": ("name", "type", "district_id", "assigned_tso", "office_lat", "office_lng"),
    "contacts": ("name", "designation", "phone", "email", "is_decision_maker", "verified_at"),
    "opportunities": ("financial_year", "stage", "expected_units", "probability", "expected_close", "plan_project_no", "work_order_no", "lost_reason"),
    "followups": ("due_on", "mode", "notes", "contact_id", "assigned_to", "done_at", "done_note"),
    "lsgd_updates": ("happened_on", "mode", "contact_ids", "discussion", "outcome", "interest_level"),
    "visits": ("check_in_at", "discussion", "outcome", "interest_level", "next_followup_on", "details_at", "zm_status", "zm_remark", "ho_remark", "ho_signed_at"),
}
CHILDREN = tuple(t for t in FIELDS if t != "lsgds")


def _pick(table, data):
    return {k: data.get(k) for k in FIELDS[table] if data and k in data}


MAX_LSGDS = 3000


def _visible(ctx, ids):
    """The ids among `ids` that this person may see."""
    P = Params(ctx)
    s = Scope(ctx, P)
    ph = P.add(ids)
    return [str(r["id"]) for r in fetch(f"select _x.id from kwd_lsgds _x where _x.id = any({ph}::uuid[]) and {s.can_see_lsgd('_x.id')}", P.values)]


def _uuids(raw):
    out = []
    for x in raw if isinstance(raw, list) else [raw]:
        try:
            out.append(str(UUID(str(x))))
        except (TypeError, ValueError):
            pass
    return out


def lsgd_history(ctx, p_lsgd):
    """One LSGD's history, newest first."""
    if ctx.role is None:
        raise ApiError("Sign in again.")
    lids = _visible(ctx, _uuids(p_lsgd)[:1])
    if not lids:
        raise ApiError("LSGD not found.")
    return _history(lids, 500)


def lsgds_history(ctx, p_lsgds):
    """The history of many LSGDs at once (for the Excel report). LSGDs the person can't see are left out."""
    if ctx.role is None:
        raise ApiError("Sign in again.")
    if not isinstance(p_lsgds, list) or len(p_lsgds) > MAX_LSGDS:
        raise ApiError(f"Pick up to {MAX_LSGDS} LSGDs.")
    lids = _visible(ctx, _uuids(p_lsgds))
    return _history(lids, 50000) if lids else {"entries": [], "names": {}, "districts": {}}


def _history(lids, limit):
    rows = fetch(
        "select a.id, a.table_name, a.row_id, a.action, a.old_data, a.new_data, a.at, a.actor, p.full_name as actor_name, p.role as actor_role, "
        "       case when a.table_name = 'lsgds' then a.row_id::text else coalesce(a.new_data->>'lsgd_id', a.old_data->>'lsgd_id') end as lsgd_id "
        "from kwd_audit_log a left join kwd_profiles p on p.id = a.actor "
        "where (a.table_name = 'lsgds' and a.row_id::text = any(%(l)s)) "
        "   or (a.table_name = any(%(t)s) and coalesce(a.new_data->>'lsgd_id', a.old_data->>'lsgd_id') = any(%(l)s)) "
        "order by a.at desc, a.id desc limit %(n)s",
        {"l": lids, "t": list(CHILDREN), "n": limit})

    out, people, contacts, districts = [], set(), set(), set()
    for r in rows:
        t, old, new = r["table_name"], r["old_data"] or {}, r["new_data"] or {}
        if r["action"] == "UPDATE":
            before, after = _pick(t, old), _pick(t, new)
            changed = [k for k in FIELDS[t] if before.get(k) != after.get(k)]
            if not changed:
                continue                     # e.g. only a timestamp moved
            entry = {"before": {k: before.get(k) for k in changed}, "after": {k: after.get(k) for k in changed},
                     "label": _pick(t, new)}
        elif r["action"] == "DELETE":
            entry = {"before": _pick(t, old), "after": None, "label": _pick(t, old)}
        else:
            entry = {"before": None, "after": _pick(t, new), "label": _pick(t, new)}
        entry.update({"id": r["id"], "lsgd_id": r["lsgd_id"], "table": t, "action": r["action"], "row_id": r["row_id"], "at": r["at"],
                      "actor": r["actor"], "actor_name": r["actor_name"], "actor_role": r["actor_role"]})
        for d in (old, new):
            for k in ("assigned_tso", "assigned_to"):
                if d.get(k):
                    people.add(d[k])
            if d.get("contact_id"):
                contacts.add(d["contact_id"])
            for c in d.get("contact_ids") or []:
                contacts.add(c)
            if d.get("district_id") is not None:
                districts.add(d["district_id"])
        out.append(entry)

    names = {}
    if people:
        names.update({str(x["id"]): x["full_name"] for x in fetch("select id, full_name from kwd_profiles where id::text = any(%(i)s)", {"i": list(people)})})
    if contacts:
        names.update({str(x["id"]): x["name"] for x in fetch("select id, name from kwd_contacts where id::text = any(%(i)s)", {"i": list(contacts)})})
        # a deleted contact is no longer in the table: take its name from its own audit entries
        for x in out:
            if x["table"] == "contacts" and x["row_id"] and str(x["row_id"]) not in names and x["label"].get("name"):
                names[str(x["row_id"])] = x["label"]["name"]
    dnames = {}
    if districts:
        dnames = {str(x["id"]): x["name"] for x in fetch("select id, name from kwd_districts where id = any(%(i)s)", {"i": [int(d) for d in districts]})}
    return {"entries": out, "names": names, "districts": dnames}
