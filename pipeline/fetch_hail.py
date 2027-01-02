"""Pixel-sample ARSO's INCA hail-probability raster at Brda's coordinates.

No per-town hail page exists (verified in Step 0) — only a whole-Slovenia PNG
where probability is alpha-encoded on a fixed red channel (verified by pixel
histogram: near-uniform (255,0,0,*), alpha varying). The alpha->status
threshold below is inferred, not documented by ARSO — flagged as such.
"""
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from io import BytesIO
from time import monotonic

import requests
from PIL import Image

sys.path.insert(0, os.path.dirname(__file__))
from config import HAIL_INCA_BBOX, HAIL_INCA_URL_TEMPLATE, LAT, LON
from safe_write import write_json

SITE_DIR = os.path.join(os.path.dirname(__file__), "..", "docs")
NOW_PATH = os.path.join(SITE_DIR, "now.json")

# Inferred from the alpha histogram; no ARSO documentation found for exact cuts.
ALPHA_LOW, ALPHA_MEDIUM = 40, 130
MAX_BYTES = 4 * 1024 * 1024
MAX_SIDE = 2048  # ARSO normally serves 800 x 600
MAX_AGE = timedelta(hours=1)


def latlon_to_px(lat, lon, size):
    min_lon, min_lat, max_lon, max_lat = HAIL_INCA_BBOX
    xf = (lon - min_lon) / (max_lon - min_lon)
    yf = 1 - (lat - min_lat) / (max_lat - min_lat)
    return int(xf * size[0]), int(yf * size[1])


def read_png(resp, deadline):
    if resp.headers.get("Content-Encoding", "identity").lower() != "identity":
        raise ValueError("unexpected content encoding")
    length = int(resp.headers.get("Content-Length", 0))
    if not 0 <= length <= MAX_BYTES:
        raise ValueError("invalid image length")
    data = bytearray()
    for chunk in resp.iter_content(16384):
        if monotonic() >= deadline or len(data) + len(chunk) > MAX_BYTES:
            raise ValueError("image download exceeded limits")
        data.extend(chunk)
    if (length and len(data) != length) or not data.endswith(b"\x00\x00\x00\x00IEND\xaeB`\x82"):
        raise ValueError("incomplete PNG")

    with Image.open(BytesIO(data), formats=["PNG"]) as image:
        if max(image.size) > MAX_SIDE or image.is_animated:
            raise ValueError("unexpected raster dimensions or animation")
        if "A" not in image.getbands() and "transparency" not in image.info:
            raise ValueError("missing probability channel")
        image.verify()
    # verify() consumes the file. Decode only after the header and CRC checks.
    with Image.open(BytesIO(data), formats=["PNG"]) as image:
        px = latlon_to_px(LAT, LON, image.size)
        return status_from_alpha(image.convert("RGBA").getpixel(px)[3])


def fetch_latest_inca(now_dt):
    """The +0000 filenames use UTC. Keep all 48 five-minute probes."""
    base = now_dt.replace(second=0, microsecond=0) - timedelta(minutes=now_dt.minute % 5)
    deadline = monotonic() + 120
    transport_failures = 0
    for steps_back in range(48):
        if monotonic() >= deadline:
            break
        bucket = base - timedelta(minutes=5 * steps_back)
        url = HAIL_INCA_URL_TEMPLATE.format(timestamp=bucket.strftime("%Y%m%d-%H%M"))
        try:
            with requests.get(url, stream=True, timeout=(3, 8), allow_redirects=False,
                              headers={"Accept-Encoding": "identity"}) as resp:
                if resp.status_code == 200:
                    return {"status": read_png(resp, deadline), "observed_at": bucket.isoformat()}
                transport_failures = 0
        except requests.RequestException:
            transport_failures += 1
            if transport_failures >= 3:
                print("ARSO hail: three consecutive connection failures", file=sys.stderr)
                break
        except Exception as exc:
            print(f"ARSO hail: rejected image ({type(exc).__name__})", file=sys.stderr)
            break
    return None


def status_from_alpha(alpha):
    if alpha == 0:
        return "none"
    if alpha < ALPHA_LOW:
        return "low"
    if alpha < ALPHA_MEDIUM:
        return "medium"
    return "high"


def recent_hail(now, *readings):
    """Never refresh the timestamp when carrying a reading across jobs."""
    best = {"status": "unavailable"}
    newest = now - MAX_AGE
    for reading in readings:
        if not isinstance(reading, dict) or reading.get("status") not in ("none", "low", "medium", "high"):
            continue
        try:
            observed = datetime.fromisoformat(reading["observed_at"])
            if newest <= observed <= now:
                newest = observed
                best = {"status": reading["status"], "observed_at": observed.isoformat()}
        except (KeyError, TypeError, ValueError, OverflowError):
            continue
    return best


def read_now(path):
    try:
        with open(path) as handle:
            payload = json.load(handle)
        return payload if isinstance(payload, dict) else {}
    except (OSError, ValueError, RecursionError):
        return {}


def main():
    reading = fetch_latest_inca(datetime.now(timezone.utc))
    payload = read_now(NOW_PATH)
    if not payload:
        print("ARSO hail: no observation file to update", file=sys.stderr)
        return
    hail = recent_hail(datetime.now(timezone.utc), payload.get("hail"), reading)
    if payload.get("hail") != hail:
        payload["hail"] = hail
        write_json(NOW_PATH, payload, indent=2)
    print("hail status:", hail["status"])


if __name__ == "__main__":
    main()
