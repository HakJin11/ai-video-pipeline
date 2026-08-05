export type AssetKind =
  | 'character'
  | 'background'
  | 'animal'
  | 'robot'
  | 'prop'
  | 'voice';

export interface Asset {
  id: string;
  kind: AssetKind;
  name: string;
  description: string;
  file_path: string;
  tags: string[];
  meta: Record<string, unknown>;
  created_at: string;
}

/** Voice Asset은 meta에 아래 필드를 갖는다. */
export interface VoiceMeta {
  /** Bark speaker preset id. TTS_PROVIDER=bark일 때 사용. */
  bark_speaker?: string;
  /** Gemini TTS의 prebuilt voice 이름 (예: "Aoede", "Charon"). TTS_PROVIDER=gemini일 때 사용. */
  gemini_voice?: string;
  /** Windows SAPI 설치된 음성 이름 (예: "Microsoft Heami Desktop"). TTS_PROVIDER=windows일 때 사용. */
  windows_voice?: string;
  /** Windows TTS 속도 -10~10. 목소리가 하나뿐일 때 최소한의 구분을 준다. */
  windows_rate?: number;
  /** LTX local_prompts에 삽입할 목소리 묘사. 네이티브 오디오 경로 및 Gemini 프롬프트에서 사용. */
  prompt_descriptor?: string;
  gender?: 'male' | 'female' | 'child' | 'robot' | 'other';
  language?: string;
}

export interface SceneScript {
  scene_id: number;
  duration: number;
  narration?: string;
  dialogue: string;
  speaker?: 'A' | 'B' | 'narrator';
  emotion: string;
  action: string;
  visual_description: string;
  tts_text: string;
}

export interface Script {
  title: string;
  total_duration: number;
  scenes: SceneScript[];
}

export type ProjectStatus =
  | 'PENDING'
  | 'SCRIPT_GENERATING'
  | 'SCRIPT_READY'
  | 'ASSETS_SELECTED'
  | 'TTS_GENERATING'
  | 'TTS_READY'
  | 'CLIP_GENERATING'
  | 'CLIP_READY'
  | 'MERGING'
  | 'COMPLETED'
  | 'FAILED';

export interface Project {
  id: string;
  keyword: string;
  style: string;
  status: ProjectStatus;
  character_a_id: string | null;
  character_b_id: string | null;
  background_id: string | null;
  voice_a_id: string | null;
  voice_b_id: string | null;
  script_json: string | null;
  final_video_path: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface SceneRow {
  id: string;
  project_id: string;
  scene_number: number;
  dialogue: string;
  emotion: string;
  action: string;
  global_prompt: string;
  local_prompts: string;
  duration: number;
  video_path: string | null;
  audio_path: string | null;
  status: string;
}

export interface LogRow {
  id: number;
  project_id: string;
  level: 'info' | 'warn' | 'error';
  message: string;
  created_at: string;
}

export interface Job {
  id: string;
  project_id: string;
  type: 'generate_script' | 'generate_video';
  status: 'queued' | 'running' | 'done' | 'failed';
  attempts: number;
  error: string | null;
  created_at: string;
}

/** 하나의 클립을 만들기 위해 필요한 모든 것. */
export interface ClipRequest {
  clipIndex: number;
  globalPrompt: string;
  localPrompts: string;
  negativePrompt: string;
  seed: number;
  durationSec: number;
  fps: number;
  width: number;
  height: number;
  singlePass: boolean;
  /** ComfyUI input 폴더 기준 파일명 */
  refImage1: string;
  refImage2: string;
  background: string;
  outputPrefix: string;
}

// ── Provider 인터페이스 ────────────────────────────────

export interface ScriptInput {
  keyword: string;
  characterA: string;
  characterB: string;
  background: string;
  style: string;
  clipCount: number;
  clipDurationSec: number;
}

export interface ScriptProvider {
  generateScript(input: ScriptInput): Promise<Script>;
}

export interface TTSProvider {
  readonly name: string;
  generate(text: string, voice: Asset, outPath: string): Promise<string>;
}

export interface VideoProvider {
  readonly name: string;
  generateClip(req: ClipRequest, onProgress?: (msg: string) => void): Promise<string>;
}

export interface ImageGenerationProvider {
  readonly name: string;
  generateImage(prompt: string, outPath: string): Promise<string>;
}

export interface LipSyncProvider {
  process(videoPath: string, audioPath: string): Promise<string>;
}
