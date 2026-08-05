import { OllamaClient } from './client.js';
import { buildScriptPrompt } from './prompt.js';
import type { Script, ScriptInput, ScriptProvider, SceneScript } from '../types.js';

/**
 * LLM 출력에서 JSON 본문만 뽑아낸다.
 * 코드펜스, 앞뒤 설명문, 트레일링 콤마를 흔히 붙여서 내보낸다.
 */
export function extractJson(raw: string): string {
  let s = raw.trim();

  // ```json ... ``` 제거
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence?.[1]) s = fence[1].trim();

  // 가장 바깥 중괄호 구간만 남긴다
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start !== -1 && end !== -1 && end > start) s = s.slice(start, end + 1);

  // 트레일링 콤마 제거
  s = s.replace(/,(\s*[}\]])/g, '$1');
  return s;
}

export function validateScript(obj: unknown, expectedScenes: number): Script {
  if (typeof obj !== 'object' || obj === null) throw new Error('스크립트가 객체가 아닙니다');
  const o = obj as Record<string, unknown>;

  if (!Array.isArray(o.scenes)) throw new Error('scenes 배열이 없습니다');
  if (o.scenes.length !== expectedScenes) {
    throw new Error(`Scene이 ${expectedScenes}개여야 하는데 ${o.scenes.length}개입니다`);
  }

  const scenes: SceneScript[] = o.scenes.map((s, i) => {
    if (typeof s !== 'object' || s === null) throw new Error(`Scene ${i + 1}이 객체가 아닙니다`);
    const r = s as Record<string, unknown>;
    const dialogue = String(r.dialogue ?? '').trim();
    if (!dialogue) throw new Error(`Scene ${i + 1}에 dialogue가 없습니다`);
    const visual = String(r.visual_description ?? '').trim();
    if (!visual) throw new Error(`Scene ${i + 1}에 visual_description이 없습니다`);

    const speakerRaw = String(r.speaker ?? 'A').toUpperCase();
    const speaker: SceneScript['speaker'] =
      speakerRaw === 'B' ? 'B' : speakerRaw === 'NARRATOR' ? 'narrator' : 'A';

    return {
      scene_id: Number(r.scene_id ?? i + 1),
      duration: Number(r.duration ?? 0),
      narration: String(r.narration ?? ''),
      dialogue,
      speaker,
      emotion: String(r.emotion ?? 'neutral'),
      action: String(r.action ?? ''),
      visual_description: visual,
      tts_text: String(r.tts_text ?? dialogue),
    };
  });

  return {
    title: String(o.title ?? '무제'),
    total_duration: Number(o.total_duration ?? 0),
    scenes,
  };
}

export class OllamaScriptProvider implements ScriptProvider {
  constructor(
    private readonly client = new OllamaClient(),
    private readonly maxRetries = 3
  ) {}

  async generateScript(input: ScriptInput): Promise<Script> {
    let lastError: unknown;

    for (let attempt = 0; attempt < this.maxRetries; attempt++) {
      const prompt = buildScriptPrompt(input, attempt > 0);
      try {
        const raw = await this.client.generate(prompt, {
          json: true,
          temperature: attempt === 0 ? 0.85 : 0.4, // 재시도할수록 보수적으로
        });
        const parsed: unknown = JSON.parse(extractJson(raw));
        return validateScript(parsed, input.clipCount);
      } catch (err) {
        lastError = err;
      }
    }

    throw new Error(
      `대본 생성을 ${this.maxRetries}번 시도했지만 실패했습니다: ${String(lastError)}`
    );
  }
}
