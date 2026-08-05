import type { ScriptInput } from '../types.js';

export function buildScriptPrompt(input: ScriptInput, stricter = false): string {
  const total = input.clipCount * input.clipDurationSec;
  const strictNote = stricter
    ? `
이전 응답이 올바른 JSON이 아니었다. 이번에는 설명, 인사말, 마크다운 코드펜스 없이
오직 JSON 객체 하나만 출력하라. 첫 글자는 { 이고 마지막 글자는 } 여야 한다.
`
    : '';

  return `너는 숏폼 영상 전문 시나리오 작가다.
${strictNote}
입력된 키워드를 바탕으로 짧고 감정이 분명한 이야기를 만든다.

전체 영상 길이는 약 ${total}초다.
이야기를 정확히 ${input.clipCount}개의 Scene으로 나눈다.
각 Scene은 약 ${input.clipDurationSec}초다.

등장인물은 두 명뿐이다.
- A: ${input.characterA}
- B: ${input.characterB}

배경: ${input.background}
분위기/스타일: ${input.style}
키워드: ${input.keyword}

규칙:
1. 대사는 실제 사람이 말할 법한 자연스러운 한국어여야 한다.
2. 한 Scene의 대사는 ${input.clipDurationSec}초 안에 말할 수 있는 길이여야 한다.
   한국어는 초당 약 4~5음절이므로 Scene당 최대 60음절을 넘기지 않는다.
3. visual_description은 영어로 쓴다. 영상 생성 모델에 그대로 들어간다.
4. dialogue, narration, action은 한국어로 쓴다.
5. speaker는 "A" 또는 "B" 중 하나다.
6. Scene들이 이어졌을 때 하나의 이야기로 읽혀야 한다.
7. 카메라 지시, 조명, 배경 변화는 visual_description에만 쓴다.

아래 스키마의 JSON만 출력한다. 다른 텍스트는 절대 출력하지 않는다.

{
  "title": "제목",
  "total_duration": ${total},
  "scenes": [
    {
      "scene_id": 1,
      "duration": ${input.clipDurationSec},
      "speaker": "A",
      "dialogue": "한국어 대사",
      "narration": "한국어 나레이션 또는 빈 문자열",
      "emotion": "nervous",
      "action": "한국어로 쓴 인물의 동작",
      "visual_description": "English visual description for the video model",
      "tts_text": "한국어 대사와 동일"
    }
  ]
}`;
}
