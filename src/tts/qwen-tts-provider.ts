import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import type { Asset, TTSProvider, VoiceMeta } from '../types.js';

/**
 * Qwen3-TTS의 VoiceDesign 모델을 HTTP로 호출한다.
 * scripts/qwen_tts_server.py 를 먼저 띄워야 한다.
 *
 * 고정된 화자 프리셋 대신 자연어 묘사로 목소리를 그때그때 만드는 모델이라,
 * Voice Asset의 meta.prompt_descriptor를 그대로 instruct로 재사용한다.
 * 별도 화자 매핑을 추가로 관리할 필요가 없다.
 */
export class QwenTTSProvider implements TTSProvider {
  readonly name = 'qwen';

  constructor(
    private readonly endpoint = config.tts.qwenEndpoint,
    private readonly language = config.tts.qwenLanguage
  ) {}

  async generate(text: string, voice: Asset, outPath: string): Promise<string> {
    const meta = (voice.meta ?? {}) as VoiceMeta;
    const instruct = meta.prompt_descriptor ?? '';

    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, instruct, language: this.language }),
      // CPU 모드에서는 1.7B 모델이 느릴 수 있어 넉넉히 잡는다
      signal: AbortSignal.timeout(180_000),
    });

    if (!res.ok) {
      throw new Error(`Qwen3-TTS 실패 (${res.status}): ${await res.text()}`);
    }

    await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength < 1024) throw new Error('Qwen3-TTS가 빈 오디오를 반환했습니다');
    await fs.promises.writeFile(outPath, buf);
    return outPath;
  }
}
