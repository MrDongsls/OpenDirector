"""Transient progress for a file-producing FFmpeg operation."""
import os
import subprocess
import threading
from time import time_ns
from typing import Required, TypedDict


class MediaProgress(TypedDict, total=False):
    reportedAt: Required[int]
    advancedAt: int
    processedMs: int
    totalMs: int
    frame: int


class FFmpegProgress:
    def __init__(self, total_ms: int | None):
        self.total_ms = total_ms
        self.latest: MediaProgress | None = None

    def consume(self, stream):
        values = {}
        for line in stream:
            key, _, value = line.strip().partition(b'=')
            if key in (b'out_time_us', b'frame') and value.isdigit() and len(value) <= 16:
                values[key] = int(value)
            if key != b'progress' or value not in (b'continue', b'end'):
                continue
            now = time_ns() // 1_000_000
            sample: MediaProgress = {'reportedAt': now}
            previous = self.latest or {}
            if 'advancedAt' in previous:
                sample['advancedAt'] = previous['advancedAt']
            if self.total_ms and self.total_ms > 0:
                sample['totalMs'] = self.total_ms
            if b'out_time_us' in values or 'processedMs' in previous:
                sample['processedMs'] = max(values.get(b'out_time_us', 0) // 1000, previous.get('processedMs', 0))
            if b'frame' in values or 'frame' in previous:
                sample['frame'] = max(values.get(b'frame', 0), previous.get('frame', 0))
            if (sample.get('processedMs', 0) > previous.get('processedMs', 0)
                    or sample.get('frame', 0) > previous.get('frame', 0)):
                sample['advancedAt'] = now
            self.latest = sample
            values.clear()

    def run(self, arguments, timeout):
        read_fd, write_fd = os.pipe()
        with os.fdopen(read_fd, 'rb') as reports, os.fdopen(write_fd, 'wb') as sink:
            reader = threading.Thread(target=self.consume, args=(reports,))
            reader.start()
            try:
                return subprocess.run([arguments[0], '-progress', 'pipe:1', '-nostats', *arguments[1:]],
                                      stdin=subprocess.DEVNULL, stdout=sink, stderr=subprocess.PIPE, timeout=timeout)
            finally:
                sink.close()
                reader.join()
