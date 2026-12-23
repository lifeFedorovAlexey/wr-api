"""Decision for the hourly safety timer only. Never gate direct publications."""
import datetime as dt
import json
import time
from pathlib import Path


def should_export(status, receipt, now, receipt_time):
    # Keep a daily full refresh for edits outside the import history.
    if dt.datetime.fromtimestamp(now, dt.timezone.utc).hour == 0:
        return True
    if not 0 <= now - receipt_time < 1800 or status.get("ok") is not True:
        return True
    if not 0 <= now - stamp(status["collectedAt"]) <= 90:
        return True
    jobs = {item["job"]: stamp(item["last_success_at"]) for item in status["jobs"]}
    if not {"stats", "patch-notes"} <= jobs.keys() or not receipt.get("release"):
        return True
    return max(jobs.values()) != stamp(receipt["watermark"])


def stamp(value):
    parsed = dt.datetime.fromisoformat(value)
    if not parsed.tzinfo:
        raise ValueError("Missing timezone")
    return parsed.timestamp()


def main():
    try:
        file = Path("/var/lib/wildrift-public-data/published.json")
        modified = file.stat().st_mtime
        receipt = json.loads(file.read_text())
        status = json.loads(Path("/srv/data/wildrift-worker/status.json").read_text())
        if not should_export(status, receipt, time.time(), modified):
            print("Recent publication covers all imports, skipping hourly fallback")
            return 1
    except (OSError, TypeError, KeyError, ValueError, AttributeError, OverflowError):
        print("Publication status unavailable, running full export")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
