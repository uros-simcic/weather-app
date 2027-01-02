from datetime import datetime, timedelta, timezone
from io import BytesIO
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import MagicMock, patch

from PIL import Image
import requests

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pipeline"))
import fetch_hail as hail
import fetch_obs

NOW = datetime(2027, 1, 2, 13, 7, tzinfo=timezone.utc)


def png(alpha=0, size=(800, 600), mode="RGBA"):
    buf = BytesIO()
    Image.new(mode, size, (255, 0, 0, alpha) if mode == "RGBA" else 0).save(buf, "PNG")
    return buf.getvalue()


def response(*chunks, status=200, **headers):
    resp = MagicMock(status_code=status, headers=headers)
    resp.__enter__.return_value = resp
    resp.iter_content.return_value = iter(chunks)
    return resp


class HailTests(unittest.TestCase):
    def test_streamed_png_and_bucket_time(self):
        for alpha, status in [(0, "none"), (1, "low"), (40, "medium"), (130, "high")]:
            data = png(alpha)
            resp = response(data[:20], data[20:])
            with patch("requests.get", side_effect=[response(status=404), resp]) as get:
                self.assertEqual(hail.fetch_latest_inca(NOW),
                                 {"status": status, "observed_at": "2027-01-02T13:00:00+00:00"})
                self.assertTrue(get.call_args.args[0].endswith("20270102-1300+0000.png"))
                self.assertTrue(get.call_args.kwargs["stream"])
                self.assertFalse(get.call_args.kwargs["allow_redirects"])
                self.assertEqual(get.call_args.kwargs["timeout"], (3, 8))
                resp.__exit__.assert_called_once()

    def test_rejects_bad_images_before_conversion(self):
        data = png()
        for resp in [response(b"bad"), response(data[:-1]), response(data[:-15] + b"bad" + data[-12:]),
                     response(png(size=(2049, 1))), response(png(size=(1, 2049))),
                     response(png(mode="RGB")), response(data, **{"Content-Encoding": "gzip"}),
                     response(data, **{"Content-Length": str(hail.MAX_BYTES + 1)}),
                     response(data, **{"Content-Length": str(len(data) + 1)}),
                     response(bytes(hail.MAX_BYTES), b"x")]:
            with patch("requests.get", return_value=resp), patch.object(Image.Image, "convert") as convert:
                self.assertIsNone(hail.fetch_latest_inca(NOW))
                convert.assert_not_called()
                resp.__exit__.assert_called_once()

    def test_slow_stream_and_read_timeouts(self):
        with patch("requests.get", return_value=response(png())), \
                patch.object(hail, "monotonic", side_effect=[0, 1, 122]):
            self.assertIsNone(hail.fetch_latest_inca(NOW))
        resp = response()
        resp.iter_content.side_effect = requests.Timeout()
        with patch("requests.get", return_value=resp) as get:
            self.assertIsNone(hail.fetch_latest_inca(NOW))
            self.assertEqual(get.call_count, 3)

    def test_unknown_expired_and_older_results(self):
        def reading(age):
            return {"status": "high", "observed_at": (NOW - timedelta(minutes=age)).isoformat()}

        self.assertEqual(hail.recent_hail(NOW, reading(10), reading(60)), reading(10))
        self.assertEqual(hail.recent_hail(NOW, reading(60)), reading(60))
        for value in [reading(61), reading(-1), {"status": "none"}, {}, None, [],
                      dict(reading(0), status="bad"), dict(reading(0), observed_at="2027-01-02")]:
            self.assertEqual(hail.recent_hail(NOW, value), {"status": "unavailable"})

    def test_both_jobs_preserve_hail_and_station_times_independently(self):
        with tempfile.TemporaryDirectory() as tmp, \
                patch.object(fetch_obs, "SITE_DIR", tmp), \
                patch.object(fetch_obs, "NOW_PATH", tmp + "/now.json"), \
                patch.object(hail, "NOW_PATH", tmp + "/now.json"), \
                patch.object(fetch_obs, "current_hour_icon_uv", return_value=("cloud", 0)), \
                patch.object(hail, "datetime", wraps=datetime) as clock:
            clock.now.return_value = NOW
            path = Path(hail.NOW_PATH)
            local = datetime(2027, 1, 2, 14, 7)
            report = {"temperature_2m": 0, "relative_humidity_2m": 75}
            fetch_obs.write_now_json(local, report, ["BILJE"], observed_at=local)
            initial = json.loads(path.read_text())
            self.assertEqual(initial["hail"], {"status": "unavailable"})
            with patch("requests.get", return_value=response(png(130))):
                hail.main()
            expected = {"status": "high", "observed_at": "2027-01-02T13:05:00+00:00"}
            self.assertEqual(json.loads(path.read_text()), dict(initial, hail=expected))
            with patch("requests.get", return_value=response(b"broken")):
                hail.main()
            self.assertEqual(json.loads(path.read_text())["hail"], expected)
            later = local + timedelta(minutes=15)
            fetch_obs.write_now_json(later, report, ["BILJE"], observed_at=later)
            fresh = json.loads(path.read_text())
            self.assertEqual(fresh["hail"], expected)
            self.assertNotEqual(fresh["observed_at"], initial["observed_at"])
            fetch_obs.write_now_json(local + timedelta(hours=1), {}, [])
            self.assertEqual(json.loads(path.read_text()), dict(fresh, hail={"status": "unavailable"}))


if __name__ == "__main__":
    unittest.main()
