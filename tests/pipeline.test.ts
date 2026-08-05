import test from 'node:test';
import assert from 'node:assert/strict';
import { extractJson, validateScript } from '../src/ollama/script-generator.js';
import {
  WorkflowAdapter, loadMapping, loadWorkflow,
} from '../src/comfyui/workflow-adapter.js';
import {
  buildGlobalPrompt, buildLocalPrompts, buildNegativePrompt,
} from '../src/comfyui/prompt-builder.js';
import type { Asset, SceneScript } from '../src/types.js';

// ── JSON 파싱 ─────────────────────────────

test('코드펜스로 감싼 JSON을 뽑아낸다', () => {
  const raw = '설명입니다\n```json\n{"a":1}\n```\n끝';
  assert.equal(extractJson(raw), '{"a":1}');
});

test('트레일링 콤마를 제거한다', () => {
  assert.equal(extractJson('{"a":1,}'), '{"a":1}');
  assert.doesNotThrow(() => JSON.parse(extractJson('{"a":[1,2,],}')));
});

test('앞뒤 잡담이 있어도 본문만 남긴다', () => {
  const raw = '네, 알겠습니다. {"title":"x","scenes":[]} 이상입니다.';
  assert.equal(extractJson(raw), '{"title":"x","scenes":[]}');
});

// ── 스크립트 검증 ─────────────────────────

const validScript = {
  title: '첫 고백',
  total_duration: 30,
  scenes: [
    {
      scene_id: 1, duration: 15, speaker: 'A',
      dialogue: '나 사실 너 좋아했어.', emotion: 'nervous', action: '바라본다',
      visual_description: 'A young man looks at a woman.', tts_text: '나 사실 너 좋아했어.',
    },
    {
      scene_id: 2, duration: 15, speaker: 'B',
      dialogue: '왜 이제야 말해?', emotion: 'warm', action: '미소짓는다',
      visual_description: 'The woman smiles softly.', tts_text: '왜 이제야 말해?',
    },
  ],
};

test('올바른 스크립트를 통과시킨다', () => {
  const s = validateScript(validScript, 2);
  assert.equal(s.scenes.length, 2);
  assert.equal(s.scenes[1]!.speaker, 'B');
});

test('Scene 개수가 다르면 거부한다', () => {
  assert.throws(() => validateScript(validScript, 3), /Scene이 3개/);
});

test('dialogue가 비면 거부한다', () => {
  const broken = structuredClone(validScript);
  broken.scenes[0]!.dialogue = '';
  assert.throws(() => validateScript(broken, 2), /dialogue/);
});

test('speaker 누락 시 A로 기본값을 준다', () => {
  const noSpeaker = structuredClone(validScript) as Record<string, any>;
  delete noSpeaker.scenes[0].speaker;
  assert.equal(validateScript(noSpeaker, 2).scenes[0]!.speaker, 'A');
});

// ── 워크플로우 ────────────────────────────

test('워크플로우가 API 포맷으로 로드된다', () => {
  const wf = loadWorkflow();
  assert.ok(Object.keys(wf).length > 20);
  assert.equal(wf['180']?.class_type, 'PromptRelayEncode');
  assert.equal(wf['1284']?.class_type, 'LiconMSR');
});

test('매핑이 실제 워크플로우와 일치한다', () => {
  const problems = WorkflowAdapter.validate(loadWorkflow(), loadMapping());
  assert.deepEqual(problems, [], `매핑 불일치: ${problems.join(' / ')}`);
});

test('프레임 수 계산이 워크플로우 수식과 같다', () => {
  // ((round((a * b - 1) / 8)) * 8) + 1
  assert.equal(WorkflowAdapter.frameCount(15, 18), 273);
  assert.equal(WorkflowAdapter.frameCount(5, 18), 89);
  assert.equal(WorkflowAdapter.frameCount(10, 24), 241);
});

test('어댑터가 노드 값을 실제로 바꾼다', () => {
  const a = new WorkflowAdapter(loadWorkflow(), loadMapping());
  const wf = a
    .setPrompt('GLOBAL', 'LOCAL')
    .setSeed(777)
    .setDimensions(576, 1024)
    .setDuration(15, 18)
    .build();

  assert.equal(wf['180']!.inputs!.global_prompt, 'GLOBAL');
  assert.equal(wf['180']!.inputs!.local_prompts, 'LOCAL');
  assert.equal(wf['15']!.inputs!.noise_seed, 777);
  assert.equal(wf['203']!.inputs!.value, 576);
  assert.equal(wf['204']!.inputs!.value, 1024);
});

test('원본 템플릿은 오염되지 않는다', () => {
  const template = loadWorkflow();
  const before = template['203']!.inputs!.value;
  new WorkflowAdapter(template, loadMapping()).setDimensions(1088, 1920);
  assert.equal(template['203']!.inputs!.value, before);
});

test('64의 배수가 아닌 해상도를 거부한다', () => {
  const a = new WorkflowAdapter(loadWorkflow(), loadMapping());
  assert.throws(() => a.setDimensions(1080, 1920), /64의 배수/);
});

test('네이티브 오디오를 끄면 VideoCombine의 audio 링크가 사라진다', () => {
  const a = new WorkflowAdapter(loadWorkflow(), loadMapping());
  assert.ok('audio' in a.build()['1343']!.inputs!);
  const muted = a.muteNativeAudio().build();
  assert.ok(!('audio' in muted['1343']!.inputs!));
  // 오디오 latent 체인은 그대로여야 한다
  assert.equal(muted['22']?.class_type, 'LTXVEmptyLatentAudio');
  assert.ok(muted['23']!.inputs!.audio_latent);
});

// ── 프롬프트 빌더 ─────────────────────────

const asset = (name: string, description: string, meta = {}): Asset => ({
  id: name, kind: 'character', name, description,
  file_path: '', tags: [], meta, created_at: '',
});

const scene: SceneScript = {
  scene_id: 1, duration: 15, speaker: 'B',
  dialogue: '왜 이제야 말해?', emotion: 'warm', action: '미소를 짓는다',
  visual_description: 'The woman smiles softly in a hanok alley.',
  tts_text: '왜 이제야 말해?',
};

const promptInput = {
  scene,
  characterA: asset('남자', 'a young Korean man in a grey coat'),
  characterB: asset('여자', 'a young Korean woman in a blue hanbok'),
  background: asset('한옥골목', 'a quiet Korean hanok alley at dusk'),
  voiceA: null,
  voiceB: asset('여성 부드러움', '', { prompt_descriptor: "a soft young Korean woman's voice" }),
  style: 'cinematic',
  vertical: true,
  continuesFromPrevious: false,
};

test('세로 구도일 때 프레이밍 지시가 들어간다', () => {
  const g = buildGlobalPrompt(promptInput);
  assert.match(g, /Vertical 9:16/);
  assert.match(g, /Do not crop heads/);
  assert.match(g, /hanok alley/);
});

test('speaker B는 figure 2로 지칭된다', () => {
  const l = buildLocalPrompts(promptInput);
  assert.match(l, /blue hanbok \(figure 2\)/);
  assert.match(l, /grey coat \(figure 1\)/);
});

test('대사가 says 형식으로 들어간다', () => {
  assert.match(buildLocalPrompts(promptInput), /says: "왜 이제야 말해\?"/);
});

test('보이스 descriptor가 대사 문장에 붙는다', () => {
  assert.match(buildLocalPrompts(promptInput), /with a soft young Korean woman's voice/);
});

test('문단이 빈 줄로 구분된다', () => {
  const parts = buildLocalPrompts(promptInput).split('\n\n');
  assert.ok(parts.length >= 4, `문단이 ${parts.length}개뿐입니다`);
});

test('이어지는 클립은 연속성 문장으로 시작한다', () => {
  const l = buildLocalPrompts({ ...promptInput, continuesFromPrevious: true });
  assert.match(l, /continues from the previous moment/);
});

test('네거티브 프롬프트에 추가 항목을 붙일 수 있다', () => {
  assert.match(buildNegativePrompt('cartoon'), /third person, cartoon$/);
});
