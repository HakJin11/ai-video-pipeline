import { randomUUID } from 'node:crypto';
import { assets } from './database.js';
import type { VoiceMeta } from '../types.js';

/**
 * Voice Asset 기본값.
 *
 * 각 보이스는 두 경로를 모두 지원한다.
 *  - bark_speaker: TTS로 직접 합성할 때 쓰는 화자 프리셋
 *  - prompt_descriptor: LTX 네이티브 오디오를 쓸 때 local_prompts에 삽입할 묘사
 * USE_NATIVE_AUDIO 값만 바꾸면 같은 보이스 선택 UI로 두 경로를 오갈 수 있다.
 */
const VOICES: { name: string; description: string; meta: VoiceMeta }[] = [
  {
    name: '여성 · 부드러움',
    description: '차분하고 따뜻한 20대 여성 목소리',
    meta: {
      bark_speaker: 'v2/ko_speaker_3',
      gemini_voice: 'Aoede',
      windows_voice: 'Microsoft Heami Desktop',
      windows_rate: -1,
      prompt_descriptor: "a soft, warm young Korean woman's voice",
      gender: 'female',
      language: 'ko',
    },
  },
  {
    name: '여성 · 또렷함',
    description: '발음이 분명하고 밝은 20대 여성 목소리',
    meta: {
      bark_speaker: 'v2/ko_speaker_0',
      gemini_voice: 'Erinome',
      windows_voice: 'Microsoft Heami Desktop',
      windows_rate: 1,
      prompt_descriptor: "a clear, bright young Korean woman's voice",
      gender: 'female',
      language: 'ko',
    },
  },
  {
    name: '남성 · 낮음',
    description: '낮고 안정적인 30대 남성 목소리',
    meta: {
      bark_speaker: 'v2/ko_speaker_1',
      gemini_voice: 'Charon',
      // 이 컴퓨터에는 한국어 남성 음성이 설치돼 있지 않다.
      // Heami로 대체하고 속도를 낮춰 최소한의 구분만 준다.
      // 진짜 남성 음성이 필요하면 설정 > 시간 및 언어 > 음성에서 추가 설치한다.
      windows_voice: 'Microsoft Heami Desktop',
      windows_rate: -4,
      prompt_descriptor: "a low, steady Korean man's voice",
      gender: 'male',
      language: 'ko',
    },
  },
  {
    name: '남성 · 젊음',
    description: '가볍고 빠른 20대 남성 목소리',
    meta: {
      bark_speaker: 'v2/ko_speaker_4',
      gemini_voice: 'Puck',
      windows_voice: 'Microsoft Heami Desktop',
      windows_rate: 3,
      prompt_descriptor: "a light, youthful Korean man's voice",
      gender: 'male',
      language: 'ko',
    },
  },
  {
    name: '아이',
    description: '초등학생 또래의 밝은 목소리',
    meta: {
      bark_speaker: 'v2/ko_speaker_2',
      gemini_voice: 'Leda',
      windows_voice: 'Microsoft Heami Desktop',
      windows_rate: 5,
      prompt_descriptor: "a bright Korean child's voice",
      gender: 'child',
      language: 'ko',
    },
  },
  {
    name: '로봇',
    description: '기계적이고 평탄한 합성 목소리',
    meta: {
      bark_speaker: 'v2/ko_speaker_5',
      gemini_voice: 'Orus',
      windows_voice: 'Microsoft Heami Desktop',
      windows_rate: -8,
      prompt_descriptor: 'a flat, synthetic robotic voice',
      gender: 'robot',
      language: 'ko',
    },
  },
];

const existingByName = new Map(assets.list('voice').map((a) => [a.name, a]));
let added = 0;
let updated = 0;

for (const v of VOICES) {
  const existing = existingByName.get(v.name);
  if (existing) {
    assets.update(existing.id, { description: v.description, meta: v.meta as Record<string, unknown> });
    updated++;
    continue;
  }
  assets.insert({
    id: randomUUID(),
    kind: 'voice',
    name: v.name,
    description: v.description,
    file_path: '',
    tags: ['ko', v.meta.gender ?? 'other'],
    meta: v.meta as Record<string, unknown>,
  });
  added++;
}

console.log(`보이스 ${added}개 추가, ${updated}개 갱신`);
console.log('캐릭터와 배경 이미지는 웹 UI의 Assets 탭에서 올리세요.');
