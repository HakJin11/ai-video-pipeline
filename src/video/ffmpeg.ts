import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

const run = promisify(execFile);

export async function ffmpeg(args: string[]): Promise<string> {
  try {
    const { stderr } = await run(config.ffmpeg, ['-hide_banner', '-y', ...args], {
      maxBuffer: 32 * 1024 * 1024,
    });
    return stderr;
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    throw new Error(`FFmpeg 실패: ${(e.stderr ?? e.message ?? '').slice(-1500)}`);
  }
}

export async function probeDuration(file: string): Promise<number> {
  const { stdout } = await run(config.ffprobe, [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    file,
  ]);
  const d = Number(stdout.trim());
  if (Number.isNaN(d)) throw new Error(`길이를 읽지 못했습니다: ${file}`);
  return d;
}

export async function hasBinary(bin: string): Promise<boolean> {
  try {
    await run(bin, ['-version']);
    return true;
  } catch {
    return false;
  }
}

/**
 * 클립을 최종 규격으로 올린다.
 * 576x1024 → 1080x1920 lanczos 업스케일 + fps 변환.
 * LTX가 18fps로 뽑기 때문에 30fps로 올리려면 프레임 보간이 필요하다.
 */
export async function normalizeClip(
  input: string,
  output: string,
  opts: { width: number; height: number; fps: number; interpolate?: boolean }
): Promise<string> {
  const scale = `scale=${opts.width}:${opts.height}:flags=lanczos`;
  const fpsFilter = opts.interpolate
    ? `minterpolate=fps=${opts.fps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1`
    : `fps=${opts.fps}`;

  await fs.promises.mkdir(path.dirname(output), { recursive: true });
  await ffmpeg([
    '-i', input,
    '-vf', `${scale},${fpsFilter}`,
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
    '-pix_fmt', 'yuv420p',
    '-an',
    output,
  ]);
  return output;
}

/**
 * 영상 길이를 오디오 길이에 맞춘다.
 * 배속 범위를 벗어나면 늘리지 않고 마지막 프레임을 정지시켜 채운다.
 */
export async function syncToAudio(
  videoPath: string,
  audioPath: string,
  output: string,
  opts: { speedMin: number; speedMax: number }
): Promise<{ output: string; method: 'speed' | 'pad' | 'trim'; ratio: number }> {
  const [vDur, aDur] = await Promise.all([probeDuration(videoPath), probeDuration(audioPath)]);
  const ratio = vDur / aDur; // 1보다 크면 영상이 더 길다

  await fs.promises.mkdir(path.dirname(output), { recursive: true });

  // setpts 계수: 영상을 aDur에 맞추려면 aDur/vDur 배로 늘린다
  const ptsFactor = aDur / vDur;

  if (ptsFactor >= opts.speedMin && ptsFactor <= opts.speedMax) {
    await ffmpeg([
      '-i', videoPath,
      '-i', audioPath,
      '-filter_complex', `[0:v]setpts=${ptsFactor.toFixed(4)}*PTS[v]`,
      '-map', '[v]', '-map', '1:a',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
      '-c:a', 'aac', '-b:a', '192k',
      '-shortest',
      output,
    ]);
    return { output, method: 'speed', ratio };
  }

  if (aDur > vDur) {
    // 오디오가 더 길다: 마지막 프레임을 정지시켜 채운다
    await ffmpeg([
      '-i', videoPath,
      '-i', audioPath,
      '-filter_complex', `[0:v]tpad=stop_mode=clone:stop_duration=${(aDur - vDur).toFixed(3)}[v]`,
      '-map', '[v]', '-map', '1:a',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
      '-c:a', 'aac', '-b:a', '192k',
      output,
    ]);
    return { output, method: 'pad', ratio };
  }

  // 영상이 더 길다: 오디오 뒤에 무음을 붙여 영상 길이를 유지한다
  await ffmpeg([
    '-i', videoPath,
    '-i', audioPath,
    '-filter_complex', `[1:a]apad=whole_dur=${vDur.toFixed(3)}[a]`,
    '-map', '0:v', '-map', '[a]',
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k',
    output,
  ]);
  return { output, method: 'trim', ratio };
}

/** 오디오 없는 클립에 무음 트랙을 붙인다. concat 시 스트림 구성을 맞추기 위함. */
export async function addSilentAudio(input: string, output: string): Promise<string> {
  await fs.promises.mkdir(path.dirname(output), { recursive: true });
  await ffmpeg([
    '-i', input,
    '-f', 'lavfi', '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000',
    '-map', '0:v', '-map', '1:a',
    '-c:v', 'copy', '-c:a', 'aac', '-shortest',
    output,
  ]);
  return output;
}

/**
 * 클립들을 이어붙인다.
 * transitionSec가 0이면 하드컷(대화 영상에서는 이쪽이 자연스럽다),
 * 0보다 크면 xfade 크로스페이드를 건다.
 */
export async function concatClips(
  clips: string[],
  output: string,
  opts: { transitionSec: number }
): Promise<string> {
  if (clips.length === 0) throw new Error('합칠 클립이 없습니다');
  await fs.promises.mkdir(path.dirname(output), { recursive: true });

  if (clips.length === 1) {
    await ffmpeg(['-i', clips[0]!, '-c', 'copy', output]);
    return output;
  }

  if (opts.transitionSec <= 0) {
    const listFile = path.join(path.dirname(output), 'concat.txt');
    await fs.promises.writeFile(
      listFile,
      clips.map((c) => `file '${path.resolve(c).replace(/'/g, "'\\''")}'`).join('\n')
    );
    await ffmpeg([
      '-f', 'concat', '-safe', '0', '-i', listFile,
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
      '-c:a', 'aac', '-b:a', '192k',
      output,
    ]);
    return output;
  }

  // xfade는 2개씩 순차 처리한다
  let current = clips[0]!;
  for (let i = 1; i < clips.length; i++) {
    const dur = await probeDuration(current);
    const offset = Math.max(0, dur - opts.transitionSec);
    const next = path.join(path.dirname(output), `_xfade_${i}.mp4`);

    await ffmpeg([
      '-i', current,
      '-i', clips[i]!,
      '-filter_complex',
      `[0:v][1:v]xfade=transition=fade:duration=${opts.transitionSec}:offset=${offset.toFixed(3)}[v];` +
        `[0:a][1:a]acrossfade=d=${opts.transitionSec}[a]`,
      '-map', '[v]', '-map', '[a]',
      '-c:v', 'libx264', '-preset', 'medium', '-crf', '18',
      '-c:a', 'aac', '-b:a', '192k',
      next,
    ]);
    current = next;
  }

  await fs.promises.copyFile(current, output);
  return output;
}

/**
 * 클립의 마지막 프레임을 뽑는다.
 * 다음 클립의 배경 입력으로 넣어 장면 연속성을 만든다.
 */
export async function extractLastFrame(video: string, output: string): Promise<string> {
  await fs.promises.mkdir(path.dirname(output), { recursive: true });
  await ffmpeg(['-sseof', '-0.5', '-i', video, '-vframes', '1', '-q:v', '2', output]);
  return output;
}
