import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import type { Asset, TTSProvider, VoiceMeta } from '../types.js';

const run = promisify(execFile);

/**
 * Windows 내장 SAPI 음성 합성 (System.Speech).
 *
 * 완전 무료, 완전 무제한, 인터넷 불필요. Gemini/Bark의 대안으로
 * 할당량이나 서버 없이 파이프라인을 계속 테스트할 때 쓴다.
 *
 * PowerShell 스크립트(scripts/windows_tts.ps1)를 자식 프로세스로 실행한다.
 * 텍스트는 인자로 직접 넘기지 않고 임시 UTF-8 파일로 주고받는다 —
 * 한국어 텍스트를 커맨드라인 인자로 넘기면 콘솔 코드페이지 때문에
 * 깨지는 경우가 있어서다.
 *
 * 이 컴퓨터에는 한국어 음성이 "Microsoft Heami Desktop" 하나만 설치돼
 * 있을 수 있다. 그 경우 모든 보이스가 같은 목소리로 나오고, meta의
 * windows_rate 값(-10~10)으로 속도만 다르게 줘서 최소한의 구분을 준다.
 * 더 다양한 목소리가 필요하면 설정 > 시간 및 언어 > 음성에서
 * 추가로 설치할 수 있다.
 */
export class WindowsTTSProvider implements TTSProvider {
  readonly name = 'windows';

  private readonly scriptPath = path.resolve(config.root, 'scripts/windows_tts.ps1');

  async generate(text: string, voice: Asset, outPath: string): Promise<string> {
    const meta = (voice.meta ?? {}) as VoiceMeta;
    const voiceName = meta.windows_voice ?? 'Microsoft Heami Desktop';
    const rate = meta.windows_rate ?? 0;

    const tmpText = path.join(os.tmpdir(), `tts_${randomUUID()}.txt`);
    await fs.promises.writeFile(tmpText, text, 'utf8');

    try {
      await run(
        'powershell',
        [
          '-NoProfile',
          '-ExecutionPolicy', 'Bypass',
          '-File', this.scriptPath,
          '-TextFile', tmpText,
          '-VoiceName', voiceName,
          '-OutFile', outPath,
          '-Rate', String(rate),
        ],
        { timeout: 60_000 }
      );
    } catch (err) {
      const e = err as { stderr?: string; message?: string };
      throw new Error(`Windows TTS 실패: ${(e.stderr ?? e.message ?? '').trim()}`);
    } finally {
      await fs.promises.unlink(tmpText).catch(() => {});
    }

    if (!fs.existsSync(outPath)) {
      throw new Error('Windows TTS가 오디오 파일을 만들지 못했습니다');
    }
    return outPath;
  }
}
