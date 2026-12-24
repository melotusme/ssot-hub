"""Offline checks. Tests never contact GitHub, SSH or real device directories."""

import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import manager as m


class DistributionTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.target = {"alias": "local", "label": "Test", "platform": "mac"}
        self.current = {
            "files": {},
            "running": False,
            "free": 1024**3,
            "installed": "1.0.0",
        }
        self.release = ("2.0.0", {}, {})
        self.sources = {
            "Packs/test/pet.json": (None, "x", 3),
            "Styles/plain/test/0.png": (None, "y", 50),
        }
        self.config = self.root / "config.json"

    def test_route_rejects_commands_duplicate_hosts_and_local_jump(self):
        for extra in (
            {"jump": "-option"},
            {"alias": "a b"},
            {"alias": "LOCAL"},
            {"jump": "unused"},
        ):
            self.config.write_text(json.dumps({"targets": [{**self.target, **extra}]}))
            with self.assertRaises(m.Problem):
                m.load(self.config)
        self.config.write_text(json.dumps({"targets": [self.target, self.target]}))
        with self.assertRaises(m.Problem):
            m.load(self.config)

    def test_only_complete_approved_sources(self):
        folder = self.root / "packs" / "test"
        folder.mkdir(parents=True)
        styles = self.root / "styles"
        styles.mkdir()
        cfg = {
            "packs": folder.parent,
            "styles": styles,
            "ids": ["test"],
            "required": [],
        }
        (folder / "pet.json").write_text('{"id":"test"}')
        (folder / "spritesheet.webp").write_bytes(b"RIFF0000WEBP")
        for i in range(24):
            (folder / f"{i}.png").write_bytes(b"\x89PNG\r\n\x1a\nIEND\xaeB\x60\x82")
        self.assertEqual(len(m.collect(cfg)), 26)
        stray = folder / "extra.txt"
        stray.write_text("ignore me")
        with self.assertRaises(m.Problem):
            m.collect(cfg)
        stray.unlink()
        (folder / "0.png").unlink()
        with self.assertRaises(m.Problem):
            m.collect(cfg)
        (folder / "0.png").symlink_to("1.png")
        with self.assertRaises(m.Problem):
            m.collect(cfg)

    def test_no_program_downgrade_and_missing_only(self):
        self.current.update(
            installed="3.0.0", files={"Packs/test/pet.json": "x", "other": "z"}
        )
        with patch.object(m, "peer", return_value=self.current):
            row, _ = m.inspect(self.target, self.sources, self.release, {})
            self.assertFalse(row["program"])
            self.assertEqual((row["packs"], row["stylesBytes"]), (0, 50))
            with self.assertRaisesRegex(m.Problem, "downgrade"):
                m.install(
                    {},
                    self.target,
                    self.sources,
                    self.release,
                    {},
                    {"token": row["token"], "program": True},
                )

    def test_changed_state_and_space_block_before_transfer(self):
        with patch.object(m, "peer", return_value=self.current) as peer:
            row, _ = m.inspect(self.target, self.sources, self.release, {})
            change = {
                "token": row["token"],
                "program": False,
                "packs": True,
                "styles": True,
            }
            for mutation, error in [
                ({"running": True}, "stale"),
                ({"running": False, "free": 0}, "space"),
                ({"files": {"Packs/test/pet.json": "different"}}, "stale"),
            ]:
                self.current.update(mutation)
                with self.assertRaisesRegex(m.Problem, error):
                    m.install({}, self.target, self.sources, self.release, {}, change)
            self.assertTrue(
                all("mode" not in call.args[1] for call in peer.call_args_list)
            )

    def test_only_fixed_program_endpoints(self):
        with patch.object(m, "run") as run:
            with self.assertRaises(m.Problem):
                m.fetch({}, self.root, "1.0.0", {}, "changes.zip")
            run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
