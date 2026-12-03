"""Head Office can delete what was added by mistake; anything with recorded work stays."""
from core.models import User
from core.services.common import fetch_one
from kwd.rules.util import ist_today
from kwd.tests.base import KwdCase, Person


class DeleteTests(KwdCase):
    def setUp(self):
        super().setUp()
        self.make_world()

    def gone(self, who, table, row_id, select="id"):
        return who.q(table, "delete", filters=[["eq", "id", row_id]], select=select)["data"]

    # ------------------------------------------------------------------ logins
    def test_an_unused_staff_login_is_deleted(self):
        new = self.ho.fn("admin-users", action="create", email="oops@k.test", password="longenough1", full_name="Oops Person",
                         profile={"role": "tso", "manager_id": str(self.zm_id), "district_ids": [self.ekm]})
        self.zm.fails("Only Head Office", self.zm.fn, "admin-users", action="delete", id=new["id"])
        self.ho.fn("admin-users", action="delete", id=new["id"])
        self.assertFalse(User.objects.filter(pk=new["id"]).exists())
        self.assertIsNone(fetch_one("select id from kwd_profiles where id = %(u)s", {"u": new["id"]}))
        self.assertIsNotNone(fetch_one("select id from kwd_audit_log where action = 'DELETE_LOGIN' and row_id = %(u)s", {"u": new["id"]}))

    def test_a_login_with_work_or_a_team_stays(self):
        self.start_day(self.tso)
        self.ho.fails("work recorded", self.ho.fn, "admin-users", action="delete", id=str(self.tso_id))
        self.assertTrue(User.objects.filter(pk=self.tso_id).exists())
        self.ho.fails("TSOs report to", self.ho.fn, "admin-users", action="delete", id=str(self.zm_id))
        self.ho.fails("your own login", self.ho.fn, "admin-users", action="delete", id=str(self.ho_id))

    def test_franchisee_login(self):
        self.ho.fn("admin-users", action="delete", id=str(self.fr_user2))                                   # no leads, sales or stock
        self.assertIsNone(fetch_one("select id from kwd_fr_franchises where id = %(f)s", {"f": self.fr2_id}))
        p = self.ho.select("fr_products", "id", order=[["sort", True]], limit=1)[0]
        self.ho.insert("fr_stock_moves", {"franchise_id": self.fr_id, "product_id": p["id"], "qty": 3, "kind": "received"})
        self.ho.fails("work recorded", self.ho.fn, "admin-users", action="delete", id=str(self.fr_user))

    # ------------------------------------------------------------------ leads, meetings
    def test_telecalling_lead(self):
        tc_id = self.person_row("tc@k.test", "Tara Caller", "telecaller")
        tc = Person(self.client, "tc@k.test")
        a = self.ho.insert("tc_leads", {"kind": "sales", "customer_name": "Hotel One", "assigned_to": str(tc_id)}, select="id", single=True)
        b = self.ho.insert("tc_leads", {"kind": "sales", "customer_name": "Hotel Two", "assigned_to": str(tc_id)}, select="id", single=True)
        self.assertEqual(self.gone(tc, "tc_leads", a["id"]), [])                                             # only Head Office deletes
        self.assertEqual(len(self.gone(self.ho, "tc_leads", a["id"])), 1)
        tc.update("tc_leads", {"status": "contacted", "temperature": "warm"}, [["eq", "id", b["id"]]])
        self.ho.fails("already been called", self.gone, self.ho, "tc_leads", b["id"])

    def test_franchise_lead(self):
        a = self.ho.insert("fr_leads", {"franchise_id": self.fr_id, "customer_name": "Green Residency", "customer_type": "private"}, select="id", single=True)
        b = self.ho.insert("fr_leads", {"franchise_id": self.fr_id, "customer_name": "Blue Residency", "customer_type": "private"}, select="id", single=True)
        self.assertEqual(self.gone(self.fr, "fr_leads", a["id"]), [])
        self.assertEqual(len(self.gone(self.ho, "fr_leads", a["id"])), 1)
        self.fr.update("fr_leads", {"status": "contacted", "fr_note": "Called them"}, [["eq", "id", b["id"]]])
        self.ho.fails("already worked on", self.gone, self.ho, "fr_leads", b["id"])

    def test_meetings(self):
        m = self.ho.insert("fr_meetings", {"scheduled_at": "2026-12-10T10:00:00Z", "meeting_type": "B2B", "description": "Hotel chain"}, select="id", single=True)
        n = self.ho.insert("fr_meetings", {"scheduled_at": "2026-12-11T10:00:00Z", "meeting_type": "B2G", "description": "Panchayat"}, select="id", single=True)
        self.assertEqual(len(self.gone(self.ho, "fr_meetings", m["id"])), 1)
        self.ho.update("fr_meetings", {"status": "completed"}, [["eq", "id", n["id"]]])
        self.ho.fails("complete", self.gone, self.ho, "fr_meetings", n["id"])

    # ------------------------------------------------------------------ stock, products, categories
    def test_stock_entries(self):
        p = self.ho.select("fr_products", "id", order=[["sort", True]], limit=1)[0]["id"]
        rec = self.ho.insert("fr_stock_moves", {"franchise_id": self.fr_id, "product_id": p, "qty": 5, "kind": "received"}, select="id", single=True)
        dmg = self.fr.insert("fr_stock_moves", {"product_id": p, "qty": 3, "kind": "damaged", "note": "Cracked lid"}, select="id", single=True)
        self.assertEqual(self.gone(self.fr, "fr_stock_moves", dmg["id"]), [])                                # only Head Office deletes
        self.ho.fails("below zero", self.gone, self.ho, "fr_stock_moves", rec["id"])                         # 2 on hand, the entry added 5
        self.gone(self.ho, "fr_stock_moves", dmg["id"])
        self.gone(self.ho, "fr_stock_moves", rec["id"])
        self.assertEqual(self.ho.select("fr_stock_moves", "id"), [])
        h = self.ho.insert("tc_stock_moves", {"product_id": p, "qty": 4, "kind": "received"}, select="id", single=True)
        self.assertEqual(len(self.gone(self.ho, "tc_stock_moves", h["id"])), 1)

    def test_products_and_categories(self):
        cat = self.ho.insert("fr_product_categories", {"name": "Solar dryer"}, select="*", single=True)
        prod = self.ho.insert("fr_products", {"code": "SD-1", "name": "Solar Dryer One", "category": cat["key"], "hsn_sac": "8419", "gst_percent": 12},
                              select="id", single=True)
        self.ho.fails("1 product is in", self.ho.q, "fr_product_categories", "delete", filters=[["eq", "key", cat["key"]]])
        self.ho.insert("fr_stock_moves", {"franchise_id": self.fr_id, "product_id": prod["id"], "qty": 1, "kind": "received"})
        self.ho.fails("in stock records", self.gone, self.ho, "fr_products", prod["id"])
        self.ho.q("fr_stock_moves", "delete", filters=[["eq", "product_id", prod["id"]]])
        self.assertEqual(len(self.gone(self.ho, "fr_products", prod["id"])), 1)
        self.ho.q("fr_product_categories", "delete", filters=[["eq", "key", cat["key"]]])
        self.assertEqual(self.ho.select("fr_product_categories", "key", [["eq", "key", cat["key"]]]), [])

    # ------------------------------------------------------------------ field: plans, calls, contacts
    def test_planned_visits(self):
        t = self.zm.insert("tasks", {"lsgd_id": self.lsgd, "assigned_to": str(self.tso_id), "planned_date": str(ist_today()), "purpose": "Intro"}, select="id", single=True)
        u = self.zm.insert("tasks", {"lsgd_id": self.lsgd_noloc, "assigned_to": str(self.tso_id), "planned_date": str(ist_today()), "purpose": "Intro"}, select="id", single=True)
        self.visit(self.tso)                                                                                 # ticks the plan for self.lsgd
        self.zm.fails("was done", self.gone, self.zm, "tasks", t["id"])
        self.assertEqual(len(self.gone(self.zm, "tasks", u["id"])), 1)

    def test_a_call_record_and_the_verification_it_gave(self):
        v = self.visit(self.tso)
        c = self.contact(self.tso)
        self.tso.insert("visit_contacts", {"visit_id": v["id"], "contact_id": c["id"]})
        call = self.zm.insert("verification_calls", {"contact_id": c["id"], "visit_id": v["id"], "outcome": "confirmed"}, select="id", single=True)
        self.zm.update("contacts", {"verified_at": "2026-01-01T00:00:00Z"}, [["eq", "id", c["id"]]])
        self.assertEqual(self.gone(self.zm2, "verification_calls", call["id"]), [])                          # not the caller, not Head Office
        self.gone(self.zm, "verification_calls", call["id"])
        self.assertIsNone(self.zm.select("contacts", "verified_at", [["eq", "id", c["id"]]])[0]["verified_at"])

    def test_contacts(self):
        mistake = self.contact(self.tso, name="Wrong Person", phone="9446000001")
        other = self.contact(self.zm, name="Someone Else", phone="9446000002")
        self.assertEqual(self.gone(self.tso, "contacts", other["id"]), [])                                    # a TSO deletes only their own
        self.assertEqual(len(self.gone(self.tso, "contacts", mistake["id"])), 1)
        met = self.contact(self.tso, name="Met Person", phone="9446000003")
        v = self.visit(self.tso)
        self.tso.insert("visit_contacts", {"visit_id": v["id"], "contact_id": met["id"]})
        self.ho.fails("met on a visit", self.gone, self.ho, "contacts", met["id"])
