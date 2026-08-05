"""
Qwen3-TTS VoiceDesign 서버.

    pip install qwen-tts soundfile
    python scripts/qwen_tts_server.py

VoiceDesign 모델은 화자 프리셋 대신 자연어 묘사(instruct)로 목소리를
그때그때 만든다. Voice Asset의 prompt_descriptor 필드를 그대로 instruct로
쓴다 — 예: "a soft, warm young Korean woman's voice".

기본은 CPU다. ComfyUI(LTX 22B)와 같은 GPU를 쓰면 VRAM이 부족해질 수 있어서다.
GPU로 돌리려면 환경변수로 지정한다:

    set QWEN_TTS_DEVICE=cuda:0   (Windows)
    export QWEN_TTS_DEVICE=cuda:0  (Linux/Mac)

CPU에서는 1.7B 모델이 문장당 수십 초~1분대로 느릴 수 있다. 대신 안전하다.
"""
import io
import os

DEVICE = os.environ.get("QWEN_TTS_DEVICE", "cpu")
MODEL_ID = os.environ.get("QWEN_TTS_MODEL", "Qwen/Qwen3-TTS-12Hz-1.7B-VoiceDesign")

import torch
import soundfile as sf
from flask import Flask, request, send_file
from qwen_tts import Qwen3TTSModel

app = Flask(__name__)

print(f"Qwen3-TTS 로딩 중... device={DEVICE}, model={MODEL_ID}")

_load_kwargs = {"device_map": DEVICE}
if DEVICE.startswith("cuda"):
    _load_kwargs["dtype"] = torch.bfloat16
    # flash-attn이 설치돼 있으면 주석 해제 (GPU 전용, pip install flash-attn 필요)
    # _load_kwargs["attn_implementation"] = "flash_attention_2"
else:
    _load_kwargs["dtype"] = torch.float32

model = Qwen3TTSModel.from_pretrained(MODEL_ID, **_load_kwargs)
print("Qwen3-TTS 준비 완료")


@app.post("/tts")
def tts():
    data = request.get_json(force=True)
    text = (data.get("text") or "").strip()
    instruct = (data.get("instruct") or "").strip()
    language = data.get("language") or "Korean"

    if not text:
        return {"error": "text가 비어 있습니다"}, 400

    wavs, sr = model.generate_voice_design(
        text=text,
        language=language,
        instruct=instruct,
    )

    buf = io.BytesIO()
    sf.write(buf, wavs[0], sr, format="WAV")
    buf.seek(0)
    return send_file(buf, mimetype="audio/wav", download_name="tts.wav")


if __name__ == "__main__":
    app.run(host="127.0.0.1", port=7862)
