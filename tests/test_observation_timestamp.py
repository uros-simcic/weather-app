from datetime import datetime
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pipeline"))
import fetch_obs
import fetch_hail
import requests


class ObservationTimestampTests(unittest.TestCase):
    def test_actual_observation_time_is_separate_from_publication_in_both_seasons(self):
        with tempfile.TemporaryDirectory() as tmp, \
                patch.object(fetch_obs, "SITE_DIR", tmp), \
                patch.object(fetch_obs, "NOW_PATH", str(Path(tmp) / "now.json")), \
                patch.object(fetch_obs, "current_hour_icon_uv", return_value=("cloud", 0)):
            for month, offset in [(7, "+02:00"), (11, "+01:00")]:
                with self.subTest(month=month):
                    fetch_obs.write_now_json(datetime(2026, month, 12, 14, 7),
                                             {"temperature_2m": 14}, ["NOVA_GORICA"],
                                             observed_at=datetime(2026, month, 12, 14))
                    data = json.loads(Path(fetch_obs.NOW_PATH).read_text())
                    self.assertEqual(data["observed_at"], f"2026-{month:02d}-12T14:00:00{offset}")
                    self.assertEqual(data["measured_at"], f"2026-{month:02d}-12T14:07:00{offset}")
                    self.assertEqual(data["source"], "stations")
            fetch_obs.write_now_json(datetime(2026, 11, 12, 14), {}, [],
                                     observed_at=datetime(2026, 11, 12, 13))
            data = json.loads(Path(fetch_obs.NOW_PATH).read_text())
            self.assertIsNone(data["observed_at"])
            self.assertEqual(data["source"], "model_fallback")

    def test_outage_retains_only_recent_complete_station_output(self):
        with tempfile.TemporaryDirectory() as tmp, \
                patch.object(fetch_obs, "SITE_DIR", tmp), \
                patch.object(fetch_obs, "NOW_PATH", str(Path(tmp) / "now.json")), \
                patch.object(fetch_obs, "current_hour_icon_uv", return_value=("cloud", 0)):
            path = Path(fetch_obs.NOW_PATH)
            report = {"temperature_2m": 0, "relative_humidity_2m": 75}
            observed = datetime(2026, 12, 27, 21)
            fetch_obs.write_now_json(datetime(2026, 12, 27, 21, 11), report,
                                     ["BILJE"], observed_at=observed)
            original = path.read_bytes()
            fetch_obs.write_now_json(datetime(2026, 12, 27, 21, 54), {}, [])
            self.assertEqual(path.read_bytes(), original)
            fetch_obs.write_now_json(datetime(2026, 12, 27, 22, 1), {}, [])
            self.assertEqual(json.loads(path.read_text())["source"], "model_fallback")
            path.write_text("invalid")
            fetch_obs.write_now_json(datetime(2026, 12, 27, 22, 2), {}, [])
            self.assertIsNone(json.loads(path.read_text())["observed_at"])
            fetch_obs.write_now_json(datetime(2026, 12, 27, 22, 11), report,
                                     ["BILJE"], observed_at=datetime(2026, 12, 27, 22))
            self.assertEqual(json.loads(path.read_text())["observed_at"], "2026-12-27T22:00:00+01:00")

    def test_transport_failures_are_bounded_but_not_found_keeps_searching(self):
        when = datetime(2026, 12, 27, 21, 54)
        for fetch, empty, attempts in ((fetch_obs.fetch_arso_stations, {}, 12),
                                       (fetch_hail.fetch_latest_inca, None, 48)):
            with self.subTest(fetch=fetch.__name__):
                with patch("requests.get", side_effect=requests.Timeout()) as get:
                    self.assertEqual(fetch(when), empty)
                    self.assertEqual(get.call_count, 3)
                with patch("requests.get") as get:
                    get.return_value.status_code = 404
                    self.assertEqual(fetch(when), empty)
                    self.assertEqual(get.call_count, attempts)


if __name__ == "__main__":
    unittest.main()
