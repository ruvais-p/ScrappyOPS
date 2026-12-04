"""Import map for the staff app's scripts.

The app's modules import each other by plain names (``./core.js``, ``../report.js``). Without help, a browser that cached
yesterday's copy of one module keeps using it after an update, and a page that needs today's version breaks (blank page).
The import map tells the browser to fetch every module as ``name.js?v=<content hash>``, so an update changes the address of
every file that changed and no stale copy can be picked up, whatever the browser cache holds.
"""
import hashlib
import json
from functools import lru_cache
from pathlib import Path

from django.conf import settings
from django.contrib.staticfiles import finders
from django.templatetags.static import static


def _build():
    root = finders.find("kwd/js")
    if not root:
        return "{}"
    root = Path(root)
    imports = {}
    for f in sorted(root.rglob("*.js")):
        rel = f.relative_to(root).as_posix()
        url = static(f"kwd/js/{rel}")
        digest = hashlib.md5(f.read_bytes()).hexdigest()[:10]
        imports[url] = f"{url}?v={digest}"
    # "</" can't appear in these paths, but escape it anyway since this goes inside a <script> tag
    return json.dumps({"imports": imports}, separators=(",", ":")).replace("</", "<\\/")


_cached = lru_cache(maxsize=1)(_build)


def importmap_json():
    """The JSON for <script type="importmap">. Rebuilt on every request while developing; once per process in production."""
    return _build() if settings.DEBUG else _cached()
