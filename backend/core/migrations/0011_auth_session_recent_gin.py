from django.contrib.postgres.indexes import GinIndex
from django.contrib.postgres.operations import AddIndexConcurrently
from django.db import migrations


class Migration(migrations.Migration):
    atomic = False
    dependencies = [("core", "0010_lead_franchise_optional")]
    operations = [
        AddIndexConcurrently(
            model_name="authsession",
            index=GinIndex(fields=["recent"], opclasses=["jsonb_path_ops"], name="auth_session_recent_gin"),
        ),
    ]
