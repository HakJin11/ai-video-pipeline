import { config } from './config.js';
import { ComfyUIClient } from './comfyui/client.js';
import { OllamaClient } from './ollama/client.js';
import { WorkflowAdapter, loadMapping, loadWorkflow } from './comfyui/workflow-adapter.js';
import { hasBinary } from './video/ffmpeg.js';

const ok = (s: string) => `  OK    ${s}`;
const bad = (s: string) => `  FAIL  ${s}`;
const warn = (s: string) => `  WARN  ${s}`;

console.log('\n환경 점검\n');

// FFmpeg
console.log('FFmpeg');
console.log((await hasBinary(config.ffmpeg)) ? ok(config.ffmpeg) : bad(`${config.ffmpeg} 를 실행할 수 없습니다`));
console.log((await hasBinary(config.ffprobe)) ? ok(config.ffprobe) : bad(`${config.ffprobe} 를 실행할 수 없습니다`));

// Ollama
console.log('\nOllama');
const ollama = new OllamaClient();
if (await ollama.isUp()) {
  console.log(ok(config.ollama.baseUrl));
  const models = await ollama.listModels();
  console.log(
    models.includes(config.ollama.model)
      ? ok(`모델 ${config.ollama.model}`)
      : bad(`모델 ${config.ollama.model} 없음. 설치된 모델: ${models.join(', ') || '(없음)'}`)
  );
} else {
  console.log(bad(`${config.ollama.baseUrl} 에 연결할 수 없습니다`));
}

// ComfyUI
console.log('\nComfyUI');
const comfy = new ComfyUIClient();
if (await comfy.isUp()) {
  console.log(ok(config.comfy.baseUrl));
  try {
    const stats = (await comfy.systemStats()) as {
      devices?: { name?: string; vram_total?: number }[];
    };
    const dev = stats.devices?.[0];
    if (dev?.vram_total) {
      const gb = dev.vram_total / 1024 ** 3;
      console.log(ok(`${dev.name ?? 'GPU'} — VRAM ${gb.toFixed(1)}GB`));
      if (gb < 20) {
        console.log(warn('VRAM 20GB 미만: 22B 트랜스포머는 CPU 오프로딩으로 동작합니다. 느립니다.'));
      }
    }
  } catch { /* 통계는 선택적이다 */ }
} else {
  console.log(bad(`${config.comfy.baseUrl} 에 연결할 수 없습니다`));
}

// 워크플로우
console.log('\n워크플로우');
try {
  const wf = loadWorkflow();
  const mapping = loadMapping();
  console.log(ok(`${config.comfy.workflowFile} (노드 ${Object.keys(wf).length}개)`));

  const problems = WorkflowAdapter.validate(wf, mapping);
  if (problems.length === 0) console.log(ok('매핑 전부 일치'));
  else for (const p of problems) console.log(bad(p));

  // 모델 파일 확인
  const unet = mapping.modelNodes?.unet;
  if (unet) {
    const name = String(wf[unet.node]?.inputs?.[unet.input] ?? '');
    console.log(ok(`모델: ${name}`));
    if (name.includes('int8_convrot')) {
      console.log(warn('int8_convrot는 RTX 20xx/30xx용입니다. Ada(40xx)라면 fp8_scaled가 빠릅니다.'));
    }
  }
} catch (e) {
  console.log(bad(String(e)));
}

// 생성 규격
console.log('\n생성 규격');
const frames = WorkflowAdapter.frameCount(config.gen.clipDurationSec, config.gen.fps);
console.log(ok(`${config.gen.width}x${config.gen.height} @ ${config.gen.fps}fps`));
console.log(ok(`클립당 ${config.gen.clipDurationSec}초 = ${frames}프레임, 총 ${config.gen.clipCount}클립`));
console.log(ok(`출력 ${config.out.width}x${config.out.height} @ ${config.out.fps}fps`));
if (frames > 200) {
  console.log(warn(`${frames}프레임은 16GB GPU에 부담이 큽니다. 5초(약 90프레임)부터 시작해 보세요.`));
}
console.log(
  config.tts.useNativeAudio
    ? ok('네이티브 오디오 사용 (TTS 생략)')
    : ok('TTS 사용 (네이티브 오디오 출력 차단)')
);
console.log('');
