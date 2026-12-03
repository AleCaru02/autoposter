import json
import sys
import wave
from pathlib import Path

assets = Path(sys.argv[1]).resolve()
sys.path.insert(0, str(assets / "libs"))

import espeakng_loader
import numpy as np
import onnxruntime as rt
from kokoro_onnx import Kokoro
from kokoro_onnx.config import EspeakConfig

output = Path(sys.argv[2])
lines = json.load(sys.stdin)
options = rt.SessionOptions()
options.intra_op_num_threads = 4
options.inter_op_num_threads = 1
session = rt.InferenceSession(str(assets / "kokoro-v1.0.int8.onnx"), sess_options=options, providers=["CPUExecutionProvider"])
voice = Kokoro.from_session(
    session,
    str(assets / "voices-v1.0.bin"),
    espeak_config=EspeakConfig(
        lib_path=espeakng_loader.get_library_path(),
        data_path=espeakng_loader.get_data_path(),
    ),
)

rate = 24_000
before = round(0.12 * rate)
after = round(0.13 * rate)
segments = []
ranges = []
position = 0

for line in lines:
    phones = voice.tokenizer.phonemize(line, "it")
    phones = phones.replace("ɪ", "i").replace("ʊ", "u").replace("puˈɔi", "pwˈɔj")
    audio, sample_rate = voice.create(phones, voice="if_sara", lang="it", speed=1, is_phonemes=True)
    audible = np.flatnonzero(np.abs(audio) > 0.008)
    if sample_rate != rate or not len(audible):
        raise RuntimeError("La voce locale non ha prodotto audio valido")
    trimmed = audio[max(0, audible[0] - 400):min(len(audio), audible[-1] + 900)]
    segments.append(np.pad(trimmed, (before, after)))
    ranges.append({
        "start": (position + before) / rate,
        "end": (position + before + len(trimmed)) / rate,
        "sceneEnd": (position + len(segments[-1])) / rate,
    })
    position += len(segments[-1])

with wave.open(str(output), "wb") as track:
    track.setnchannels(1)
    track.setsampwidth(2)
    track.setframerate(rate)
    track.writeframes((np.clip(np.concatenate(segments), -0.999, 0.999) * 32767).astype("<i2").tobytes())

output.with_suffix(".json").write_text(json.dumps(ranges), encoding="utf-8")
