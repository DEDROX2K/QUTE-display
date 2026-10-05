"""Streams a 10-band graphic-EQ spectrum of the system's audio OUTPUT
(whatever is currently playing, from any app) as one JSON line per frame
on stdout, for server.js to broadcast over the existing SSE bridge.

Captures via WASAPI loopback on the default output device, so it reacts
to anything coming out of the speakers -- a local file playing in any
player, a Chrome tab, etc. -- with no per-app integration needed.
"""
import json
import sys
import time

import numpy as np
import pyaudiowpatch as pyaudio

CHUNK = 2048
BAND_CENTERS = [31.5, 63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
FLOOR_DB = -20.0
CEIL_DB = 40.0


def band_edges(centers):
    edges = []
    for i, center in enumerate(centers):
        lo = (centers[i - 1] * center) ** 0.5 if i > 0 else center / (2 ** 0.5)
        hi = (centers[i + 1] * center) ** 0.5 if i < len(centers) - 1 else center * (2 ** 0.5)
        edges.append((lo, hi))
    return edges


def get_loopback_device(p):
    wasapi_info = p.get_host_api_info_by_type(pyaudio.paWASAPI)
    default_speakers = p.get_device_info_by_index(wasapi_info["defaultOutputDevice"])
    if default_speakers.get("isLoopbackDevice"):
        return default_speakers
    for loopback in p.get_loopback_device_info_generator():
        if default_speakers["name"] in loopback["name"]:
            return loopback
    raise RuntimeError("No loopback device found for default output")


def run():
    p = pyaudio.PyAudio()
    device = get_loopback_device(p)
    rate = int(device["defaultSampleRate"])
    # WASAPI loopback devices often report the physical channel count (e.g.
    # 8 for a surround-capable output) but only actually open in stereo.
    channels = min(2, int(device["maxInputChannels"]))
    edges = band_edges(BAND_CENTERS)
    freqs = np.fft.rfftfreq(CHUNK, d=1.0 / rate)
    bin_masks = [(freqs >= lo) & (freqs < hi) for lo, hi in edges]
    window = np.hanning(CHUNK)

    stream = p.open(
        format=pyaudio.paFloat32,
        channels=channels,
        rate=rate,
        input=True,
        input_device_index=device["index"],
        frames_per_buffer=CHUNK,
    )

    last_emit = 0.0
    try:
        while True:
            now = time.monotonic()
            if now - last_emit < 0.033:
                time.sleep(0.005)
                continue
            last_emit = now

            # WASAPI loopback delivers nothing at all -- not even silence --
            # while the output device is idle (nothing actually playing), so
            # a plain blocking stream.read() would hang indefinitely across
            # a pause. Only read once a full chunk is actually available;
            # otherwise emit a silent frame instead of blocking.
            if stream.get_read_available() >= CHUNK:
                data = stream.read(CHUNK, exception_on_overflow=False)
                samples = np.frombuffer(data, dtype=np.float32).reshape(-1, channels)
                mono = samples.mean(axis=1)
                spectrum = np.abs(np.fft.rfft(mono * window))
                bands = []
                for mask in bin_masks:
                    magnitude = spectrum[mask].mean() if mask.any() else 0.0
                    db = 20 * np.log10(magnitude + 1e-7)
                    level = (db - FLOOR_DB) / (CEIL_DB - FLOOR_DB)
                    bands.append(round(float(min(1.0, max(0.0, level))), 4))
            else:
                bands = [0.0] * len(BAND_CENTERS)

            sys.stdout.write(json.dumps({"type": "spectrum", "bands": bands}) + "\n")
            sys.stdout.flush()
    finally:
        stream.stop_stream()
        stream.close()
        p.terminate()


if __name__ == "__main__":
    while True:
        try:
            run()
        except Exception as exc:
            sys.stderr.write(f"spectrum.py error: {exc}\n")
            sys.stderr.flush()
            time.sleep(2)
