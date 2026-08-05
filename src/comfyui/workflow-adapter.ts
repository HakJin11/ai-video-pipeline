import fs from 'node:fs';
import { config } from '../config.js';
import type { ClipRequest } from '../types.js';

export interface FieldMap { node: string; input: string }

export interface WorkflowMapping {
  name: string;
  fields: Record<string, FieldMap>;
  audio?: { outputNode: string; outputInput: string };
  result: { node: string; keys: string[] };
  modelNodes?: Record<string, FieldMap>;
}

export type WorkflowJson = Record<string, { class_type?: string; inputs?: Record<string, unknown>; _meta?: unknown }>;

export function loadWorkflow(file = config.comfy.workflowFile): WorkflowJson {
  if (!fs.existsSync(file)) {
    throw new Error(`워크플로우 파일이 없습니다: ${file}`);
  }
  const raw = JSON.parse(fs.readFileSync(file, 'utf-8')) as unknown;
  if (typeof raw !== 'object' || raw === null) {
    throw new Error('워크플로우 JSON 형식이 올바르지 않습니다');
  }
  const wf = raw as WorkflowJson;

  // UI 저장 포맷(nodes 배열)이면 API 포맷이 아니다.
  if ('nodes' in wf && Array.isArray((wf as Record<string, unknown>).nodes)) {
    throw new Error(
      '워크플로우가 UI 저장 포맷입니다. ComfyUI에서 "Export (API)"로 다시 저장하세요.'
    );
  }
  return wf;
}

export function loadMapping(file = config.comfy.mappingFile): WorkflowMapping {
  if (!fs.existsSync(file)) throw new Error(`매핑 파일이 없습니다: ${file}`);
  return JSON.parse(fs.readFileSync(file, 'utf-8')) as WorkflowMapping;
}

/**
 * 워크플로우 JSON을 클립 요청에 맞게 고쳐 쓴다.
 * 원본은 건드리지 않고 매번 깊은 복사본을 만든다.
 */
export class WorkflowAdapter {
  private wf: WorkflowJson;

  constructor(
    template: WorkflowJson,
    private readonly mapping: WorkflowMapping
  ) {
    this.wf = structuredClone(template);
  }

  static from(
    templateFile?: string,
    mappingFile?: string
  ): { template: WorkflowJson; mapping: WorkflowMapping } {
    return { template: loadWorkflow(templateFile), mapping: loadMapping(mappingFile) };
  }

  private setField(field: string, value: unknown): this {
    const m = this.mapping.fields[field];
    if (!m) throw new Error(`매핑에 '${field}' 항목이 없습니다 (${config.comfy.mappingFile})`);

    const node = this.wf[m.node];
    if (!node) {
      throw new Error(
        `워크플로우에 노드 ${m.node}가 없습니다. '${field}' 매핑을 확인하세요.`
      );
    }
    node.inputs ??= {};
    if (!(m.input in node.inputs)) {
      throw new Error(
        `노드 ${m.node}(${node.class_type})에 입력 '${m.input}'이 없습니다. ` +
          `가능한 입력: ${Object.keys(node.inputs).join(', ')}`
      );
    }
    node.inputs[m.input] = value;
    return this;
  }

  setPrompt(global: string, local: string): this {
    return this.setField('globalPrompt', global).setField('localPrompts', local);
  }
  setNegativePrompt(text: string): this {
    return this.setField('negativePrompt', text);
  }
  setSeed(seed: number): this {
    this.setField('seed', seed);
    // 2패스 워크플로우면 두 번째 시드도 맞춘다. 없으면 조용히 넘어간다.
    if (this.mapping.fields.seedPass2) this.setField('seedPass2', seed + 1);
    return this;
  }
  setDimensions(width: number, height: number): this {
    if (width % 64 !== 0 || height % 64 !== 0) {
      throw new Error(`해상도는 64의 배수여야 합니다: ${width}x${height}`);
    }
    return this.setField('width', width).setField('height', height);
  }
  setDuration(sec: number, fps: number): this {
    return this.setField('durationSec', sec).setField('fps', fps);
  }
  setSinglePass(v: boolean): this {
    return this.setField('singlePass', v);
  }
  setReferenceImages(ref1: string, ref2: string, background: string): this {
    return this.setField('refImage1', ref1)
      .setField('refImage2', ref2)
      .setField('background', background);
  }
  setOutputPrefix(prefix: string): this {
    return this.setField('outputPrefix', prefix);
  }

  /**
   * 네이티브 오디오 출력을 끊는다.
   * 오디오 latent 체인(EmptyLatentAudio → ConcatAVLatent)은 트랜스포머 입력
   * 규격이라 그대로 두고, VideoCombine의 audio 링크만 제거한다.
   * ComfyUI는 출력에 연결되지 않은 노드를 실행하지 않으므로
   * 오디오 VAE 디코드 비용도 함께 사라진다.
   */
  muteNativeAudio(): this {
    const a = this.mapping.audio;
    if (!a) return this;
    const node = this.wf[a.outputNode];
    if (node?.inputs && a.outputInput in node.inputs) {
      delete node.inputs[a.outputInput];
    }
    return this;
  }

  /** 실제 생성될 프레임 수. 워크플로우의 SimpleCalculatorKJ 식과 동일. */
  static frameCount(sec: number, fps: number): number {
    return Math.round((sec * fps - 1) / 8) * 8 + 1;
  }

  apply(req: ClipRequest, useNativeAudio: boolean): WorkflowJson {
    this.setPrompt(req.globalPrompt, req.localPrompts)
      .setNegativePrompt(req.negativePrompt)
      .setSeed(req.seed)
      .setDimensions(req.width, req.height)
      .setDuration(req.durationSec, req.fps)
      .setSinglePass(req.singlePass)
      .setReferenceImages(req.refImage1, req.refImage2, req.background)
      .setOutputPrefix(req.outputPrefix);

    if (!useNativeAudio) this.muteNativeAudio();
    return this.build();
  }

  build(): WorkflowJson {
    return this.wf;
  }

  /** 매핑이 실제 워크플로우와 맞는지 검사한다. 서버 시작 시 호출. */
  static validate(wf: WorkflowJson, mapping: WorkflowMapping): string[] {
    const problems: string[] = [];
    for (const [field, m] of Object.entries(mapping.fields)) {
      const node = wf[m.node];
      if (!node) {
        problems.push(`${field}: 노드 ${m.node} 없음`);
        continue;
      }
      if (!node.inputs || !(m.input in node.inputs)) {
        problems.push(
          `${field}: 노드 ${m.node}(${node.class_type ?? '?'})에 입력 '${m.input}' 없음`
        );
      }
    }
    if (!wf[mapping.result.node]) {
      problems.push(`result: 노드 ${mapping.result.node} 없음`);
    }
    return problems;
  }
}
