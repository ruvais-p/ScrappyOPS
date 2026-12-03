from django.db import migrations

UP = """
alter table kwd_field_days add column km_corrected integer check (km_corrected >= 0);
alter table kwd_field_days add column km_corrected_by uuid references kwd_profiles(id);
alter table kwd_field_days add column km_corrected_at timestamptz;
alter table kwd_field_days add column km_correction_note text;
"""

DOWN = """
alter table kwd_field_days drop column km_correction_note, drop column km_corrected_at, drop column km_corrected_by, drop column km_corrected;
"""


class Migration(migrations.Migration):
    dependencies = [("kwd", "0015_lsgd_updates")]
    operations = [migrations.RunSQL(UP, reverse_sql=DOWN)]
