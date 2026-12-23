import datetime as dt
import unittest
from export_guard import should_export


class ExportGuardTest(unittest.TestCase):
    def test_only_skip_for_recent_confirmed_receipt(self):
        now = dt.datetime(2026, 12, 23, 17, 35, tzinfo=dt.timezone.utc)
        t = now.timestamp()
        marker = (now - dt.timedelta(minutes=18)).isoformat()
        status = dict(ok=True, collectedAt=now.isoformat(), jobs=[
            dict(job="stats", last_success_at=marker),
            dict(job="patch-notes", last_success_at=marker)])
        receipt = dict(release="one", watermark=marker)
        self.assertFalse(should_export(status, receipt, t, t-700))
        self.assertTrue(should_export(status, receipt, t, t-1900))
        self.assertTrue(should_export(status, receipt, t+100, t))
        self.assertTrue(should_export(dict(status, ok=False), receipt, t, t))
        self.assertTrue(should_export(dict(status, jobs=[]), receipt, t, t))
        midnight = now.replace(hour=0)
        self.assertTrue(should_export(dict(status, collectedAt=midnight.isoformat()),
                                      receipt, midnight.timestamp(), midnight.timestamp()))
        status["jobs"][1]["last_success_at"] = now.isoformat()
        self.assertTrue(should_export(status, receipt, t, t))
