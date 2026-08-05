import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { GeminiTTSProvider } from './gemini-tts-provider.js';
import { WindowsTTSProvider } from './windows-tts-provider.js';
import type { Asset, TTSProvider, VoiceMeta } from '../types.js';

/**
 * Bark를 HTTP 엔드포인트로 호출한다.
 * scripts/bark_server.py 를 띄워두면 된다 (README 참고).
 *
 * Voice Asset의 meta.bark_speaker 가 화자 프리셋이 된다.
 * 사전 생성해둔 목소리를 DB에서 고르는 구조이므로 여기서는
 * "어떤 화자로" 읽을지만 정하고 음성 자체는 매번 합성한다.
 */
export class BarkTTSProvider implements TTSProvider {
  readonly name = 'bark';

  constructor(private readonly endpoint = config.tts.barkEndpoint) {}

  async generate(text: string, voice: Asset, outPath: string): Promise<string> {
    const meta = (voice.meta ?? {}) as VoiceMeta;
    const speaker = meta.bark_speaker ?? 'v2/ko_speaker_0';

    const res = await fetch(this.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, speaker, language: meta.language ?? 'ko' }),
      signal: AbortSignal.timeout(300_000),
    });

    if (!res.ok) {
      throw new Error(`Bark TTS 실패 (${res.status}): ${await res.text()}`);
    }

    await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.byteLength < 1024) throw new Error('Bark가 빈 오디오를 반환했습니다');
    await fs.promises.writeFile(outPath, buf);
    return outPath;
  }
}

/**
 * TTS를 쓰지 않는 경로.
 * USE_NATIVE_AUDIO=true 일 때 LTX가 만든 음성을 그대로 쓴다.
 */
export class NoopTTSProvider implements TTSProvider {
  readonly name = 'none';
  async generate(): Promise<string> {
    throw new Error('TTS_PROVIDER=none 입니다. USE_NATIVE_AUDIO=true로 두거나 provider를 설정하세요.');
  }
}

export function createTTSProvider(): TTSProvider {
  switch (config.tts.provider) {
    case 'bark':
      return new BarkTTSProvider();
    case 'gemini':
      return new GeminiTTSProvider();
    case 'windows':
      return new WindowsTTSProvider();
    case 'none':
      return new NoopTTSProvider();
    default:
      throw new Error(`알 수 없는 TTS_PROVIDER: ${config.tts.provider}`);
  }
}
