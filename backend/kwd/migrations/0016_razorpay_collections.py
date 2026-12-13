from django.db import migrations

SQL = """
create table kwd_razorpay_payment_requests (
    id uuid primary key default gen_random_uuid(),
    tc_sale uuid references kwd_tc_sales(id),
    fr_sale uuid references kwd_fr_sales(id),
    check (num_nonnulls(tc_sale, fr_sale) = 1),
    issued_by uuid not null references kwd_profiles(id),
    channel text not null check (channel in ('link','qr')),
    amount bigint not null check (amount > 0),
    currency text not null default 'INR' check (currency = 'INR'),
    status text not null default 'creating' check (status in
        ('creating','pending','closing','paid','expired','cancelled','failed','needs_review')),
    resource_id text unique,
    share_url text,
    expires_at timestamptz not null default now() + interval '1 day',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);
create unique index kwd_razorpay_active_tc on kwd_razorpay_payment_requests(tc_sale)
    where status in ('creating','pending','closing');
create unique index kwd_razorpay_active_fr on kwd_razorpay_payment_requests(fr_sale)
    where status in ('creating','pending','closing');
create table kwd_razorpay_captures (
    payment_id text primary key,
    request_id uuid not null references kwd_razorpay_payment_requests(id),
    amount bigint not null,
    currency text not null,
    method text not null,
    receipt_id uuid,
    created_at timestamptz not null default now()
);
"""


class Migration(migrations.Migration):
    dependencies = [("kwd", "0015_lsgd_updates")]
    operations = [migrations.RunSQL(SQL, "drop table kwd_razorpay_captures, kwd_razorpay_payment_requests;")]
