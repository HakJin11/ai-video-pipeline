import 'dotenv/config';
import path from 'node:path';

const root = process.cwd();

function str(key: string, fallback: string): string {
  const v = process.env[key];
  return v === undefined || v === '' ? fallback : v;
}
function num(key: string, fallback: number): number {
  const v = process.env[key];
  if (v === undefined || v === '') return fallback;
  const n = Number(v);
  if (Number.isNaN(n)) throw new Error(`${key} 값이 숫자가 아닙니다: ${v}`);
  return n;
}
function bool(key: string, fallback: boolean): boolean {
  const v = process.env[key];
  if (v === undefined || v === '') return fallback;
  return v === 'true' || v === '1';
}

/** LTX latent 규격상 가로/세로는 64의 배수여야 한다. */
function assertDiv64(label: string, value: number): number {
  if (value % 64 !== 0) {
    throw new Error(
      `${label}=${value} 는 64의 배수가 아닙니다. ` +
        `워크플로우의 ImageResizeKJv2가 divisible_by=64 이므로 값이 조용히 바뀝니다. ` +
        `가까운 값: ${Math.round(value / 64) * 64}`
    );
  }
  return value;
}

export const config = {
  port: num('PORT', 3000),
  root,

  ollama: {
    baseUrl: str('OLLAMA_BASE_URL', 'http://localhost:11434'),
    model: str('OLLAMA_MODEL', 'gemma3:12b'),
    unloadAfterUse: bool('OLLAMA_UNLOAD_AFTER_USE', true),
  },

  comfy: {
    baseUrl: str('COMFYUI_BASE_URL', 'http://127.0.0.1:8188'),
    timeoutMs: num('COMFYUI_TIMEOUT_MS', 2_400_000),
    maxRetries: num('COMFYUI_MAX_RETRIES', 3),
    workflowFile: path.resolve(root, str('WORKFLOW_FILE', 'workflows/ltx_msr.json')),
    mappingFile: path.resolve(root, str('WORKFLOW_MAPPING', 'config/workflow-mapping.json')),
  },

  gen: {
    width: assertDiv64('GEN_WIDTH', num('GEN_WIDTH', 576)),
    height: assertDiv64('GEN_HEIGHT', num('GEN_HEIGHT', 1024)),
    fps: num('GEN_FPS', 18),
    clipDurationSec: num('CLIP_DURATION_SEC', 15),
    clipCount: num('CLIP_COUNT', 2),
    singlePass: bool('SINGLE_PASS', true),
  },

  out: {
    width: num('OUT_WIDTH', 1080),
    height: num('OUT_HEIGHT', 1920),
    fps: num('OUT_FPS', 30),
    transitionSec: num('TRANSITION_SEC', 0),
    speedMin: num('SPEED_ADJUST_MIN', 0.85),
    speedMax: num('SPEED_ADJUST_MAX', 1.15),
    dir: path.resolve(root, str('OUTPUT_DIR', 'output')),
  },

  tts: {
    provider: str('TTS_PROVIDER', 'bark'),
    barkEndpoint: str('BARK_ENDPOINT', 'http://127.0.0.1:7861/tts'),
    geminiApiKey: str('GEMINI_API_KEY', ''),
    geminiModel: str('GEMINI_TTS_MODEL', 'gemini-3.1-flash-tts-preview'),
    useNativeAudio: bool('USE_NATIVE_AUDIO', false),
  },

  image: {
    provider: str('IMAGE_PROVIDER', 'none'),
    openaiKey: str('OPENAI_API_KEY', ''),
  },

  dbPath: path.resolve(root, str('DATABASE_PATH', 'data/pipeline.db')),
  assetDir: path.resolve(root, str('ASSET_DIR', 'assets')),
  ffmpeg: str('FFMPEG_PATH', 'ffmpeg'),
  ffprobe: str('FFPROBE_PATH', 'ffprobe'),
};

export type Config = typeof config;
