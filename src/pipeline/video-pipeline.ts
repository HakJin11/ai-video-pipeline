import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { assets, projects, scenes as sceneRepo } from '../database/database.js';
import { projectLogger } from '../logger.js';
import { OllamaClient } from '../ollama/client.js';
import { OllamaScriptProvider } from '../ollama/script-generator.js';
import { ComfyUILTXProvider } from '../comfyui/video-provider.js';
import {
  buildGlobalPrompt, buildLocalPrompts, buildNegativePrompt,
} from '../comfyui/prompt-builder.js';
import { createTTSProvider } from '../tts/tts-provider.js';
import {
  addSilentAudio, concatClips, extractLastFrame, normalizeClip, syncToAudio,
} from '../video/ffmpeg.js';
import type { Asset, Script, SceneRow } from '../types.js';

function need(id: string | null, label: string): Asset {
  if (!id) throw new Error(`${label}이(가) 선택되지 않았습니다`);
  const a = assets.get(id);
  if (!a) throw new Error(`${label} 에셋을 찾을 수 없습니다: ${id}`);
  return a;
}

/** 1단계: 대본 생성. Ollama만 쓴다. */
export async function generateScript(projectId: string): Promise<Script> {
  const log = projectLogger(projectId);
  const p = projects.get(projectId);
  if (!p) throw new Error(`프로젝트를 찾을 수 없습니다: ${projectId}`);

  projects.setStatus(projectId, 'SCRIPT_GENERATING');
  log.info(`대본 생성 시작 (키워드: ${p.keyword})`);

  const charA = need(p.character_a_id, '캐릭터 A');
  const charB = need(p.character_b_id, '캐릭터 B');
  const bg = need(p.background_id, '배경');

  const provider = new OllamaScriptProvider();
  const script = await provider.generateScript({
    keyword: p.keyword,
    characterA: charA.description || charA.name,
    characterB: charB.description || charB.name,
    background: bg.description || bg.name,
    style: p.style,
    clipCount: config.gen.clipCount,
    clipDurationSec: config.gen.clipDurationSec,
  });

  projects.setScript(projectId, JSON.stringify(script));

  const voiceA = p.voice_a_id ? assets.get(p.voice_a_id) : null;
  const voiceB = p.voice_b_id ? assets.get(p.voice_b_id) : null;

  const rows: SceneRow[] = script.scenes.map((s, i) => {
    const promptInput = {
      scene: s,
      characterA: charA,
      characterB: charB,
      background: bg,
      voiceA,
      voiceB,
      style: p.style,
      vertical: config.gen.height > config.gen.width,
      continuesFromPrevious: i > 0,
    };
    return {
      id: randomUUID(),
      project_id: projectId,
      scene_number: i + 1,
      dialogue: s.dialogue,
      emotion: s.emotion,
      action: s.action,
      global_prompt: buildGlobalPrompt(promptInput),
      local_prompts: buildLocalPrompts(promptInput),
      duration: s.duration || config.gen.clipDurationSec,
      video_path: null,
      audio_path: null,
      status: 'PENDING',
    };
  });

  sceneRepo.replaceAll(projectId, rows);
  projects.setStatus(projectId, 'SCRIPT_READY');
  log.info(`대본 생성 완료: "${script.title}" (Scene ${rows.length}개)`);

  if (config.ollama.unloadAfterUse) {
    await new OllamaClient().unload();
    log.info('Ollama 모델을 VRAM에서 내렸습니다');
  }
  return script;
}

/** 2단계: 영상 생성 전체. TTS → ComfyUI → FFmpeg. */
export async function generateVideo(projectId: string): Promise<string> {
  const log = projectLogger(projectId);
  const p = projects.get(projectId);
  if (!p) throw new Error(`프로젝트를 찾을 수 없습니다: ${projectId}`);

  const rows = sceneRepo.listByProject(projectId);
  if (rows.length === 0) throw new Error('대본이 없습니다. 먼저 대본을 생성하세요.');

  const charA = need(p.character_a_id, '캐릭터 A');
  const charB = need(p.character_b_id, '캐릭터 B');
  const bg = need(p.background_id, '배경');

  const workDir = path.join(config.out.dir, projectId);
  await fs.promises.mkdir(workDir, { recursive: true });

  // ── TTS ────────────────────────────────────────────
  const audioPaths: (string | null)[] = [];

  if (!config.tts.useNativeAudio) {
    projects.setStatus(projectId, 'TTS_GENERATING');
    const tts = createTTSProvider();
    const script = JSON.parse(p.script_json ?? '{"scenes":[]}') as Script;

    for (const [i, row] of rows.entries()) {
      const scene = script.scenes[i];
      const speaker = scene?.speaker ?? 'A';
      const voiceId = speaker === 'B' ? p.voice_b_id : p.voice_a_id;
      const voice = need(voiceId, `보이스 ${speaker}`);

      const out = path.join(workDir, `scene_${i + 1}.wav`);
      log.info(`TTS 생성 ${i + 1}/${rows.length} (${voice.name})`);
      await tts.generate(scene?.tts_text ?? row.dialogue, voice, out);
      sceneRepo.update(row.id, { audio_path: out });
      audioPaths.push(out);
    }
    projects.setStatus(projectId, 'TTS_READY');
  } else {
    log.info('네이티브 오디오 모드: TTS를 건너뜁니다');
    rows.forEach(() => audioPaths.push(null));
  }

  // ── ComfyUI 클립 생성 ──────────────────────────────
  projects.setStatus(projectId, 'CLIP_GENERATING');
  const video = new ComfyUILTXProvider();

  // 캐릭터/배경 이미지를 ComfyUI input 폴더로 올린다
  const uploaded = await video.uploadImages({
    ref1: path.resolve(charA.file_path),
    ref2: path.resolve(charB.file_path),
    background: path.resolve(bg.file_path),
  });
  log.info(`레퍼런스 이미지 업로드 완료 (${uploaded.ref1}, ${uploaded.ref2})`);

  const rawClips: string[] = [];
  let backgroundForNext = uploaded.background;

  for (const [i, row] of rows.entries()) {
    const clip = await video.generateClip(
      {
        clipIndex: i,
        globalPrompt: row.global_prompt,
        localPrompts: row.local_prompts,
        negativePrompt: buildNegativePrompt(),
        seed: Math.floor(Math.random() * 2 ** 31),
        durationSec: config.gen.clipDurationSec,
        fps: config.gen.fps,
        width: config.gen.width,
        height: config.gen.height,
        singlePass: config.gen.singlePass,
        refImage1: uploaded.ref1,
        refImage2: uploaded.ref2,
        background: backgroundForNext,
        outputPrefix: projectId,
      },
      (m) => log.info(m)
    );

    sceneRepo.update(row.id, { video_path: clip, status: 'READY' });
    rawClips.push(clip);

    // 다음 클립의 배경을 이 클립의 마지막 프레임으로 교체해 장면을 잇는다
    if (i < rows.length - 1) {
      const frame = await extractLastFrame(clip, path.join(workDir, `lastframe_${i + 1}.png`));
      backgroundForNext = await video['client'].uploadImage(frame);
      log.info(`클립 ${i + 2}의 배경을 클립 ${i + 1}의 마지막 프레임으로 설정했습니다`);
    }
  }
  projects.setStatus(projectId, 'CLIP_READY');

  // ── 후처리 & 합성 ──────────────────────────────────
  projects.setStatus(projectId, 'MERGING');
  const finalClips: string[] = [];

  for (const [i, raw] of rawClips.entries()) {
    const scaled = path.join(workDir, `clip_${i + 1}_scaled.mp4`);
    await normalizeClip(raw, scaled, {
      width: config.out.width,
      height: config.out.height,
      fps: config.out.fps,
      interpolate: config.out.fps > config.gen.fps,
    });
    log.info(`클립 ${i + 1} 업스케일 완료 (${config.out.width}x${config.out.height})`);

    const audio = audioPaths[i];
    const withAudio = path.join(workDir, `clip_${i + 1}_final.mp4`);

    if (audio) {
      const r = await syncToAudio(scaled, audio, withAudio, {
        speedMin: config.out.speedMin,
        speedMax: config.out.speedMax,
      });
      log.info(`클립 ${i + 1} 오디오 동기화 (${r.method}, 비율 ${r.ratio.toFixed(2)})`);
    } else {
      await addSilentAudio(scaled, withAudio);
    }
    finalClips.push(withAudio);
  }

  const finalPath = path.join(workDir, 'final.mp4');
  await concatClips(finalClips, finalPath, { transitionSec: config.out.transitionSec });

  projects.setFinalVideo(projectId, finalPath);
  projects.setStatus(projectId, 'COMPLETED');
  log.info(`최종 영상 완성: ${finalPath}`);
  return finalPath;
}
