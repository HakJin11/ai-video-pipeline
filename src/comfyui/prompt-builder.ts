import type { Asset, SceneScript, VoiceMeta } from '../types.js';

export const DEFAULT_NEGATIVE =
  'blurry, oversaturated, pixelated, low resolution, grainy, distorted, noise, ' +
  'compression artifacts, jpeg artifacts, glitches, watermark, text, logo, signature, ' +
  'copyright, subtitles, distorted sound, saturated sound, loud, extra limbs, ' +
  'face swap, identity mismatch, deformed hands, duplicated face, third person';

export interface ClipPromptInput {
  scene: SceneScript;
  characterA: Asset;
  characterB: Asset;
  background: Asset;
  voiceA: Asset | null;
  voiceB: Asset | null;
  style: string;
  /** 세로 프레임에서는 인물 구도를 명시해야 얼굴이 뭉개지지 않는다. */
  vertical: boolean;
  /** 앞 클립에서 이어지는 경우 연속성 문장을 넣는다. */
  continuesFromPrevious: boolean;
}

const STYLE_PRESETS: Record<string, string> = {
  cinematic:
    'Cinematic short film look. Moody directional lighting with soft falloff. ' +
    'Shallow depth of field. Fine film grain. Realistic skin texture.',
  documentary:
    'Naturalistic documentary look. Available light. Handheld camera with subtle drift. ' +
    'Neutral color grade.',
  anime:
    'Stylized 2D animation look. Clean line art, cel shading, expressive faces.',
  warm:
    'Warm golden-hour lighting. Soft haze. Gentle contrast. Intimate framing.',
};

/**
 * PromptRelayEncode의 global_prompt.
 * 클립 전체에 걸리는 룩/톤/카메라를 기술한다. 대사는 여기에 넣지 않는다.
 */
export function buildGlobalPrompt(input: ClipPromptInput): string {
  const { scene, background, style, vertical } = input;
  const stylePreset = STYLE_PRESETS[style] ?? STYLE_PRESETS.cinematic!;

  const framing = vertical
    ? 'Vertical 9:16 framing. Medium shot, upper body, two people facing each other. ' +
      'Keep both faces large enough to read expression. Do not crop heads.'
    : 'Horizontal framing. Medium shot with both subjects in frame.';

  return [
    stylePreset,
    `Setting: ${background.description || background.name}.`,
    framing,
    `Emotional tone: ${scene.emotion}.`,
    'Natural facial expression and subtle body movement.',
    'Accurate mouth movement while speaking Korean.',
    'No exaggerated facial animation. Consistent character identity throughout.',
    'High-quality textures, realistic skin, natural hair movement.',
  ].join(' ');
}

/**
 * PromptRelayEncode의 local_prompts.
 *
 * 이 워크플로우의 규칙:
 *  - 문단은 빈 줄(\n\n)로 구분되고, 각 문단이 시간순 구간이 된다.
 *  - MSR로 넣은 레퍼런스는 (figure 1), (figure 2)로 지칭한다.
 *    figure 1 = LoadImage 1273, figure 2 = LoadImage 1267
 *  - 대사는 `says: "..."` 형식으로 쓴다. LTX가 이 문장에 맞춰 입을 움직인다.
 */
export function buildLocalPrompts(input: ClipPromptInput): string {
  const { scene, characterA, characterB, voiceA, voiceB, continuesFromPrevious } = input;

  const isA = scene.speaker !== 'B';
  const speakerAsset = isA ? characterA : characterB;
  const listenerAsset = isA ? characterB : characterA;
  const figure = isA ? 'figure 1' : 'figure 2';
  const listenerFigure = isA ? 'figure 2' : 'figure 1';
  const voice = isA ? voiceA : voiceB;

  const voiceMeta = (voice?.meta ?? {}) as VoiceMeta;
  const voiceLine = voiceMeta.prompt_descriptor
    ? ` with ${voiceMeta.prompt_descriptor}`
    : '';

  const paragraphs: string[] = [];

  paragraphs.push(
    continuesFromPrevious
      ? `The shot continues from the previous moment, same location and same lighting. ` +
        `${describe(speakerAsset)} (${figure}) and ${describe(listenerAsset)} (${listenerFigure}) are still facing each other.`
      : `The scene opens on ${describe(speakerAsset)} (${figure}) and ` +
        `${describe(listenerAsset)} (${listenerFigure}) facing each other.`
  );

  paragraphs.push(scene.visual_description);

  if (scene.action.trim()) {
    paragraphs.push(`Action: ${scene.action}`);
  }

  paragraphs.push(
    `${describe(speakerAsset)} (${figure}) speaks Korean${voiceLine} and says: "${scene.dialogue}"`
  );

  paragraphs.push(
    `${describe(listenerAsset)} (${listenerFigure}) listens and reacts with a ${scene.emotion} expression.`
  );

  return paragraphs.join('\n\n');
}

function describe(a: Asset): string {
  return a.description?.trim() ? a.description.trim() : a.name;
}

export function buildNegativePrompt(extra?: string): string {
  return extra?.trim() ? `${DEFAULT_NEGATIVE}, ${extra.trim()}` : DEFAULT_NEGATIVE;
}
