import io
import os

os.environ.setdefault("SUNO_OFFLOAD_CPU", "True")
os.environ.setdefault("SUNO_USE_SMALL_MODELS", "True")

import torch

_original_torch_load = torch.load


def _patched_torch_load(*args, **kwargs):
    kwargs.setdefault("weights_only", False)
    return _original_torch_load(*args, **kwargs)


torch.load = _patched_torch_load

import numpy as np
import scipy.io.wavfile
from flask import Flask, request, send_file
from bark import SAMPLE_RATE, generate_audio, preload_models

app = Flask(__name__)
preload_models()


@app.post("/tts")
def tts():
    data = request.get_json(force=True)
    text = (data.get("text") or "").strip()
    speaker = data.get("speaker") or "v2/ko_speaker_0"
    if not text:
        return {"error": "text가 비어 있습니다"}, 400

    audio = generate_audio(text, history_prompt=speaker)

    buf = io.BytesIO()
    scipy.io.wavfile.write(buf, SAMPLE_RATE, (audio * 32767).astype(np.int16))
    buf.seek(0)
    return send_file(buf, mimetype="audio/wav", download_name="tts.wav")


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=7861)
