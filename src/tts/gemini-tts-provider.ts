import fs from 'node:fs';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { config } from '../config.js';
import type { Asset, TTSProvider, VoiceMeta } from '../types.js';

/**
 * Google AI Studio (Gemini API)의 TTS 모델을 쓴다.
 *
 * Voice Asset의 meta.gemini_voice 가 화자 프리셋이 된다
 * (예: "Aoede", "Charon", "Puck", "Leda", "Erinome", "Orus").
 * 전체 화자 목록: https://aistudio.google.com/generate-speech 의
 * "Model settings → Voice" 목록에서 확인 가능.
 *
 * 응답이 스트리밍으로 온다. 각 청크의 inlineData는 WAV 헤더가 없는
 * raw PCM(대개 24kHz, 16bit, mono)이라 직접 WAV 헤더를 씌워야
 * 다른 도구(ffmpeg 등)가 정상적으로 읽는다.
 */
export class GeminiTTSProvider implements TTSProvider {
  readonly name = 'gemini';
  private readonly client: GoogleGenAI;

  constructor(
    apiKey = config.tts.geminiApiKey,
    private readonly model = config.tts.geminiModel
  ) {
    if (!apiKey) {
      throw new Error(
        'GEMINI_API_KEY가 설정되지 않았습니다. .env에 키를 넣으세요. ' +
          'https://aistudio.google.com/api-keys 에서 발급받을 수 있습니다.'
      );
    }
    this.client = new GoogleGenAI({ apiKey });
  }

  async generate(text: string, voice: Asset, outPath: string): Promise<string> {
    const meta = (voice.meta ?? {}) as VoiceMeta;
    const voiceName = meta.gemini_voice ?? 'Aoede';

    const response = await this.client.models.generateContentStream({
      model: this.model,
      config: {
        temperature: 1,
        responseModalities: ['audio'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
        },
      },
      contents: [
        {
          role: 'user',
          parts: [{ text: buildTtsPrompt(text, meta) }],
        },
      ],
    });

    const chunks: Buffer[] = [];
    let mimeType = 'audio/L16;rate=24000';

    for await (const chunk of response) {
      const part = chunk.candidates?.[0]?.content?.parts?.[0];
      if (!part?.inlineData?.data) continue;
      mimeType = part.inlineData.mimeType ?? mimeType;
      chunks.push(Buffer.from(part.inlineData.data, 'base64'));
    }

    if (chunks.length === 0) {
      throw new Error('Gemini TTS가 오디오를 반환하지 않았습니다');
    }

    const raw = Buffer.concat(chunks);
    const wav = wrapAsWav(raw, mimeType);

    await fs.promises.mkdir(path.dirname(outPath), { recursive: true });
    await fs.promises.writeFile(outPath, wav);
    return outPath;
  }
}

/**
 * 감정/톤을 함께 지시하고 싶으면 프롬프트에 지시문을 섞는다.
 * meta.prompt_descriptor가 있으면 화자 묘사로 활용한다.
 */
function buildTtsPrompt(text: string, meta: VoiceMeta): string {
  const descriptor = meta.prompt_descriptor ? ` Voice character: ${meta.prompt_descriptor}.` : '';
  return `Say the following in natural Korean.${descriptor}\n\n${text}`;
}

interface WavOptions {
  numChannels: number;
  sampleRate: number;
  bitsPerSample: number;
}

function parseMimeType(mimeType: string): WavOptions {
  const [fileType, ...params] = mimeType.split(';').map((s) => s.trim());
  const format = fileType?.split('/')[1];

  const options: Partial<WavOptions> = { numChannels: 1, sampleRate: 24000, bitsPerSample: 16 };

  if (format?.startsWith('L')) {
    const bits = parseInt(format.slice(1), 10);
    if (!Number.isNaN(bits)) options.bitsPerSample = bits;
  }
  for (const param of params) {
    const [key, value] = param.split('=').map((s) => s.trim());
    if (key === 'rate' && value) options.sampleRate = parseInt(value, 10);
  }
  return options as WavOptions;
}

function wrapAsWav(raw: Buffer, mimeType: string): Buffer {
  const { numChannels, sampleRate, bitsPerSample } = parseMimeType(mimeType);
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + raw.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(raw.length, 40);

  return Buffer.concat([header, raw]);
}
