from pathlib import Path
import runpy
import unittest


class ArchiveProtectionTest(unittest.TestCase):
    def test_only_complete_guide_archives_are_local(self):
        module = runpy.run_path(str(Path(__file__).with_name("cutover-database.py")))
        archive = {"legacy_cn_builds", "legacy_cn_matchups", "legacy_cn_dictionaries"}
        expected = archive | {"guide_variants", "champion_guides"}
        self.assertEqual(module["local_guide_tables"](expected | {"news", "other_cn_builds"}), expected)
