# AI 숏폼 영상 파이프라인

키워드 하나로 세로 숏폼 영상을 만든다.
Ollama(Gemma)가 대본을 쓰고, ComfyUI의 LTX-2.3 MSR 워크플로우가 인물 두 명이 나오는
클립을 만들고, FFmpeg가 음성과 합쳐 이어붙인다. 전부 로컬에서 돈다.

```
키워드 → Gemma 대본 → 에셋 결합 → 프롬프트 → LTX 클립 x2 → TTS 합성 → 15초 x2 = 30초 MP4
```

---

## 1. 필요한 것

| | 버전 / 비고 |
|---|---|
| Node.js | 20 이상 |
| FFmpeg + FFprobe | PATH에 있어야 함 |
| Ollama | Gemma 3 12B 등 |
| ComfyUI | LTX-2.3 노드팩 + 모델 |
| GPU | VRAM 16GB 이상 (9절 참고) |

---

## 2. 설치

```bash
npm install
cp .env.example .env

npm run db:init    # SQLite 테이블 생성
npm run db:seed    # 기본 보이스 6종 등록
npm run dev        # http://localhost:3000
```

`npm run doctor`로 언제든 환경을 점검할 수 있다.
FFmpeg, Ollama, ComfyUI 연결 상태와 워크플로우 매핑 일치 여부를 한 번에 확인한다.

### Ollama

```bash
ollama pull gemma3:12b
ollama serve
```

`.env`의 `OLLAMA_MODEL`을 실제 설치된 모델명과 맞춘다. `ollama list`로 확인한다.

### ComfyUI

```bash
python main.py
```

필요한 커스텀 노드:

- ComfyUI-LTXVideo
- ComfyUI-KJNodes (`ImageResizeKJv2`, `SimpleCalculatorKJ`, `VAELoaderKJ`)
- ComfyUI-VideoHelperSuite (`VHS_VideoCombine`)
- rgthree-comfy (`Power Lora Loader`)
- Licon MSR 노드팩 (`LiconMSR`)

필요한 모델:

| 종류 | 파일 | 위치 |
|---|---|---|
| Transformer | `ltx-2.3-22b-dev_transformer_only_fp8_scaled.safetensors` | `models/unet` |
| 텍스트 인코더 | `gemma_3_12B_it_fp4_mixed.safetensors` | `models/clip` |
| 텍스트 프로젝션 | `ltx-2.3_text_projection_bf16.safetensors` | `models/clip` |
| 비디오 VAE | `ltx-2.3-22b-dev_video_vae.safetensors` | `models/vae` |
| 오디오 VAE | `ltx-2.3-22b-dev_audio_vae.safetensors` | `models/vae` |
| 업스케일러 | `ltx-2.3-spatial-upscaler-x2-1.1.safetensors` | `models/latent_upscale_models` |
| Distilled LoRA | `ltx-2.3-22b-distilled-lora-384.safetensors` | `models/loras` |

> **RTX 40 시리즈 주의**
> 첨부된 워크플로우 원본은 `int8_convrot` 빌드를 쓴다. 이건 RTX 20xx/30xx의
> INT8 텐서코어를 노린 파일이라 Ada(40xx)에서는 느린 경로를 탄다.
> 40 시리즈면 `fp8_scaled`로 바꾸는 편이 빠르다.

### TTS (선택)

`USE_NATIVE_AUDIO=false`일 때만 필요하다.

```bash
pip install flask torch torchaudio scipy git+https://github.com/suno-ai/bark.git
python scripts/bark_server.py
```

---

## 3. 워크플로우 넣는 법

`workflows/ltx_msr.json`에 ComfyUI 워크플로우를 **API 포맷**으로 넣는다.
ComfyUI 메뉴에서 `Workflow -> Export (API)`로 저장해야 한다.
평소 저장 포맷(`nodes` 배열)은 인식하지 않는다.

워크플로우를 바꾸면 코드가 아니라 `config/workflow-mapping.json`만 고친다.

```json
{
  "fields": {
    "globalPrompt": { "node": "180", "input": "global_prompt" },
    "width":        { "node": "203", "input": "value" }
  }
}
```

`npm run doctor`가 매핑과 실제 워크플로우가 맞는지 검사한다.

### 기본 워크플로우의 구조

| 역할 | 노드 |
|---|---|
| 글로벌/로컬 프롬프트 | `180` PromptRelayEncode |
| 네거티브 | `185` CLIPTextEncode |
| 시드 | `15`, `1342` RandomNoise |
| 길이(초) / FPS | `201`, `197` |
| 가로 / 세로 | `203`, `204` |
| 인물 레퍼런스 1·2 | `1273`, `1267` LoadImage |
| 배경 | `1275` LoadImage |
| 다중 인물 합성 | `1284` LiconMSR |
| 1패스/2패스 전환 | `205` |
| 결과 저장 | `1343` VHS_VideoCombine |

프레임 수는 `195`가 `((round((초 x fps - 1) / 8)) x 8) + 1`로 계산한다.
15초 x 18fps = **273프레임**.

---

## 4. 프롬프트가 만들어지는 방식

`PromptRelayEncode`는 두 종류의 프롬프트를 받는다.

**global_prompt** — 클립 전체의 룩. 조명, 카메라, 프레이밍, 감정 톤.

**local_prompts** — 시간순 구간. 빈 줄로 문단을 나누면 각 문단이 순서대로 재생된다.
MSR로 넣은 인물은 `(figure 1)`, `(figure 2)`로 지칭한다.

```
The scene opens on a young Korean man in a grey coat (figure 1) and
a young Korean woman in a blue hanbok (figure 2) facing each other.

The woman smiles softly in a hanok alley at dusk.

Action: 미소를 짓는다

a young Korean woman in a blue hanbok (figure 2) speaks Korean with a soft
young Korean woman's voice and says: "왜 이제야 말해?"

a young Korean man in a grey coat (figure 1) listens and reacts with a warm expression.
```

`says: "..."` 문장에 맞춰 LTX가 입을 움직인다.

---

## 5. 음성: 두 갈래

`.env`의 `USE_NATIVE_AUDIO` 하나로 전환한다. 보이스 선택 UI는 양쪽에서 똑같이 동작한다.

| | `false` (기본) | `true` |
|---|---|---|
| 음성 출처 | Bark TTS | LTX가 영상과 함께 생성 |
| 워크플로우 | `1343`의 audio 링크 제거 | 그대로 |
| 목소리 지정 | `meta.bark_speaker` | `meta.prompt_descriptor` |
| 립싱크 | **어긋남** | 정확 |
| 목소리 통제 | 정확 | 대략적 |

Voice Asset 하나에 두 필드를 다 넣어두므로 `.env`만 바꿔 A/B 비교할 수 있다.

```json
{
  "bark_speaker": "v2/ko_speaker_3",
  "prompt_descriptor": "a soft, warm young Korean woman's voice"
}
```

> 오디오 latent 체인(`22` -> `23`)은 트랜스포머의 입력 규격이라 끊을 수 없다.
> `muteNativeAudio()`는 `VHS_VideoCombine`의 audio 링크만 지운다.
> ComfyUI는 출력에 연결되지 않은 노드를 실행하지 않으므로 오디오 디코드 비용은 사라진다.

---

## 6. 에셋 추가

웹 UI의 **에셋** 탭에서 이미지를 올린다.

- **인물** — 얼굴이 크게 나온 정면 사진. 설명은 영어로. 프롬프트에 그대로 들어간다.
- **배경** — 장소 사진. 첫 클립의 배경 입력이 된다.
- **보이스** — `npm run db:seed`로 6종이 들어간다. 더 넣으려면 `src/database/seed.ts`를 수정한다.

설명 예시:

```
a young Korean woman in her twenties, long straight black hair,
pale blue hanbok, calm expression
```

---

## 7. 클립 연속성

두 클립을 자연스럽게 잇기 위해 파이프라인이 자동으로 하는 일:

1. 인물 레퍼런스(`1273`, `1267`)는 두 클립 모두 **동일 파일**을 쓴다 -> 얼굴 유지
2. 클립 1의 마지막 프레임을 뽑아 클립 2의 **배경 입력**으로 넣는다 -> 장면 유지
3. 클립 2의 `local_prompts`는 연속성 문장으로 시작한다
4. 기본 전환은 하드컷 (`TRANSITION_SEC=0`). 대화 영상에서는 크로스페이드보다 자연스럽다

---

## 8. 해상도

LTX는 낮은 해상도로 생성하고 FFmpeg가 업스케일한다.

```
576 x 1024  (9:16, 64의 배수)  ->  lanczos  ->  1080 x 1920
18 fps                          ->  보간     ->  30 fps
```

1080x1920 직접 생성은 16GB에서 불가능하다. 어텐션 토큰이 4.5배로 늘어난다.
`GEN_WIDTH`/`GEN_HEIGHT`는 **반드시 64의 배수**여야 한다.
워크플로우의 `ImageResizeKJv2`가 `divisible_by: 64`라 아니면 값이 조용히 바뀐다.
설정 로더가 시작 시 이걸 검사하고 에러를 낸다.

---

## 9. VRAM

16GB에서 가장 흔한 실패 원인은 모델 3개가 동시에 올라가는 것이다.

| 모델 | 크기 |
|---|---|
| LTX 22B 트랜스포머 | ~21GB |
| Gemma 3 12B 텍스트 인코더 | ~7GB |
| Ollama Gemma 12B | ~7GB |

파이프라인이 대응하는 방식:

- 대본 생성 직후 `keep_alive: 0`으로 Ollama를 내린다 (`OLLAMA_UNLOAD_AFTER_USE=true`)
- 워커는 항상 1개다. 클립을 병렬 생성하지 않는다
- Bark 서버는 기본적으로 CPU에서 돈다 (`SUNO_OFFLOAD_CPU=True`)

ComfyUI 실행 전에 설정할 것:

```bash
set PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True      # Windows
export PYTORCH_CUDA_ALLOC_CONF=expandable_segments:True   # Linux
```

**처음 돌릴 때는 짧게 시작한다.** `.env`에서:

```env
CLIP_DURATION_SEC=5
CLIP_COUNT=1
```

성공하면 10초 -> 15초 -> 2클립 순으로 올린다.
15초 클립은 16GB에서 15~30분 걸린다. 30초 영상이면 30분~1시간이다.

---

## 10. 영상 생성 순서

1. 키워드 입력, 인물 A·B와 배경 선택
2. **대본 만들기** -> Gemma가 장면 2개짜리 JSON을 만든다
3. 대사를 직접 고칠 수 있다 -> **수정 저장**
4. **영상 만들기** -> 큐에 들어간다
5. 진행 상황은 파이프라인 표시로 확인. 창을 닫아도 상태는 DB에 남는다
6. 완료되면 미리보기와 내려받기가 나타난다

---

## 11. API

```
GET    /api/health
GET    /api/assets?kind=character
POST   /api/assets                        multipart: kind, name, description, file
PATCH  /api/assets/:id
DELETE /api/assets/:id

GET    /api/projects
POST   /api/projects
GET    /api/projects/:id
GET    /api/projects/:id/status
POST   /api/projects/:id/generate-script
PUT    /api/projects/:id/script
POST   /api/projects/:id/generate
```

---

## 12. 테스트

```bash
npm test
```

ComfyUI나 Ollama 없이 돈다. 21개 테스트가 다음을 검증한다.

- LLM 출력에서 JSON 추출 (코드펜스, 잡담, 트레일링 콤마)
- 스크립트 스키마 검증
- 워크플로우 로드와 매핑 일치
- 프레임 수 계산이 워크플로우 수식과 동일한지
- 어댑터가 노드 값을 실제로 바꾸는지, 원본 템플릿을 오염시키지 않는지
- 64 배수 아닌 해상도 거부
- 네이티브 오디오 차단 시 latent 체인이 남아 있는지
- 프롬프트 빌더의 figure 지칭, 대사 형식, 문단 구분

ComfyUI 통합 테스트는 포함하지 않았다. `npm run doctor`로 대신한다.

---

## 13. 문제 해결

**`워크플로우가 UI 저장 포맷입니다`**
ComfyUI에서 `Export (API)`로 다시 저장한다.

**`매핑에 'xxx' 항목이 없습니다` / `노드 xxx가 없습니다`**
워크플로우를 바꿨는데 매핑을 안 고쳤다. `npm run doctor`가 어긋난 항목을 짚어준다.

**`해상도는 64의 배수여야 합니다`**
`GEN_WIDTH`/`GEN_HEIGHT`를 조정한다. 세로 9:16이면 576x1024, 640x1136, 704x1248.

**ComfyUI에서 OOM**
길이부터 줄인다(`CLIP_DURATION_SEC=5`). 그다음 해상도. `SINGLE_PASS=true` 확인.
Ollama가 살아 있는지 `nvidia-smi`로 본다.

**`ComfyUI 타임아웃`**
`COMFYUI_TIMEOUT_MS`를 늘린다. 기본 40분이다.

**`결과 파일을 찾지 못했습니다`**
`config/workflow-mapping.json`의 `result.node`가 실제 출력 노드인지 확인한다.
`VHS_VideoCombine`은 `gifs` 키에 결과를 넣는다.

**Bark TTS가 느리거나 실패**
`SUNO_USE_SMALL_MODELS=True`로 돌린다. 한국어 품질이 아쉬우면
`src/tts/tts-provider.ts`에 다른 Provider를 추가한다. 인터페이스만 맞추면 된다.

**대본 JSON 파싱 실패**
자동으로 3번 재시도하며 온도를 낮추고 프롬프트를 더 엄격하게 바꾼다.
계속 실패하면 모델을 바꿔본다. 작은 모델은 JSON 준수를 잘 못한다.

**클립 2의 인물이 다른 사람처럼 보임**
세로 프레임에서 인물 두 명을 잡으면 얼굴이 작아져서 생긴다.
한 명씩 클로즈업으로 번갈아 잡는 구성이 더 안정적이다.

---

## 14. 구조

```
src/
  config.ts                 .env 로드 + 검증
  types.ts                  공용 타입과 Provider 인터페이스
  logger.ts                 프로젝트별 로그 (DB + 콘솔)
  doctor.ts                 환경 점검 CLI

  database/                 SQLite 스키마와 리포지토리
  ollama/                   대본 생성 (JSON 복구·재시도 포함)
  comfyui/
    client.ts               업로드 / 큐 / 폴링 / 다운로드
    workflow-adapter.ts     노드 매핑 기반 워크플로우 패치
    prompt-builder.ts       global/local 프롬프트 조립
    video-provider.ts       재시도 포함 클립 생성
  tts/                      Bark Provider
  video/ffmpeg.ts           업스케일 / 오디오 싱크 / 합치기
  pipeline/
    video-pipeline.ts       전체 흐름
    job-queue.ts            DB 기반 단일 워커
  server/index.ts           Express API

public/                     웹 UI (빌드 없음)
workflows/ltx_msr.json      ComfyUI 워크플로우 (API 포맷)
config/workflow-mapping.json 노드 매핑
```

Provider는 전부 인터페이스로 분리되어 있다.
`ScriptProvider`, `TTSProvider`, `VideoProvider`, `ImageGenerationProvider`, `LipSyncProvider`.
다른 모델이나 서비스로 갈아탈 때 해당 클래스만 추가하면 된다.
