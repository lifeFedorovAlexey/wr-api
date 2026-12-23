import subprocess
import unittest
from pathlib import Path


class ScheduleInstallerTest(unittest.TestCase):
    def test_summary_neither_holds_update_lock_nor_opens_pager(self):
        script = Path(__file__).with_name("install-schedules.sh").read_text()
        subprocess.run(["bash", "-n"], input=script, text=True, check=True)
        tail = script.split("trap - ERR\n", 1)[1]
        setup = """
set -eu
exec 9</dev/null
systemctl() {
  [[ ! -e /proc/$$/fd/9 ]] || exit 2
  [[ "$*" == "--no-pager list-timers wildrift-scraper.timer public-data-export.timer" ]] || exit 3
  echo checked
}
"""
        result = subprocess.run(["bash", "-c", setup + tail], capture_output=True, text=True, check=True)
        self.assertIn("checked", result.stdout)
