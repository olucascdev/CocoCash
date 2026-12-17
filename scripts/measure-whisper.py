#!/usr/bin/env python3
"""Measure N simultaneous requests against a private Whisper endpoint."""
import concurrent.futures
import os
import statistics
import sys
import time
import urllib.request
import uuid


url = os.environ.get("WHISPER_MEASURE_URL", "")
path = os.environ.get("WHISPER_MEASURE_WAV", "")
n = int(os.environ.get("WHISPER_MEASURE_N", "1"))
if not url or not path or not 1 <= n <= 32:
    raise SystemExit("set WHISPER_MEASURE_URL, WHISPER_MEASURE_WAV and WHISPER_MEASURE_N=1..32")
audio = open(path, "rb").read()
boundary = uuid.uuid4().hex
body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"language\"\r\n\r\npt\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"response_format\"\r\n\r\njson\r\n"
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.wav\"\r\nContent-Type: audio/wav\r\n\r\n").encode() + audio + f"\r\n--{boundary}--\r\n".encode()


def send(_):
    start = time.monotonic()
    try:
        req = urllib.request.Request(url, body, {"Content-Type": f"multipart/form-data; boundary={boundary}"})
        with urllib.request.urlopen(req, timeout=120) as response:
            response.read()
            return response.status, time.monotonic() - start
    except Exception as exc:
        return str(exc), time.monotonic() - start


with concurrent.futures.ThreadPoolExecutor(max_workers=n) as pool:
    results = list(pool.map(send, range(n)))
durations = [duration for _, duration in results]
print(f"requests={n} statuses={[status for status, _ in results]} min={min(durations):.2f}s median={statistics.median(durations):.2f}s max={max(durations):.2f}s")
if any(status != 200 for status, _ in results):
    raise SystemExit(1)
