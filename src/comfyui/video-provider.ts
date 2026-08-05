import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { ComfyUIClient, sleep } from './client.js';
import { WorkflowAdapter, loadMapping, loadWorkflow, type WorkflowJson, type WorkflowMapping } from './workflow-adapter.js';
import type { ClipRequest, VideoProvider } from '../types.js';

export class ComfyUILTXProvider implements VideoProvider {
  readonly name = 'comfyui-ltx-msr';
  private readonly clientId = randomUUID();

  constructor(
    private readonly client = new ComfyUIClient(),
    private readonly template: WorkflowJson = loadWorkflow(),
    private readonly mapping: WorkflowMapping = loadMapping(),
    private readonly maxRetries = config.comfy.maxRetries
  ) {}

  /** 로컬 에셋 이미지를 ComfyUI로 올리고 파일명을 돌려준다. */
  async uploadImages(paths: { ref1: string; ref2: string; background: string }) {
    const [ref1, ref2, background] = await Promise.all([
      this.client.uploadImage(paths.ref1),
      this.client.uploadImage(paths.ref2),
      this.client.uploadImage(paths.background),
    ]);
    return { ref1, ref2, background };
  }

  async generateClip(req: ClipRequest, onProgress?: (m: string) => void): Promise<string> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      try {
        const adapter = new WorkflowAdapter(this.template, this.mapping);
        const workflow = adapter.apply(
          // 재시도할 때 시드를 바꿔야 같은 실패를 반복하지 않는다
          attempt === 1 ? req : { ...req, seed: req.seed + attempt * 1000 },
          config.tts.useNativeAudio
        );

        const frames = WorkflowAdapter.frameCount(req.durationSec, req.fps);
        onProgress?.(
          `클립 ${req.clipIndex + 1} 큐 등록 (${req.width}x${req.height}, ${frames}프레임, 시도 ${attempt}/${this.maxRetries})`
        );

        const promptId = await this.client.queuePrompt(workflow, this.clientId);
        const outputs = await this.client.waitForCompletion(promptId, onProgress);

        const file = this.client.findOutputFile(
          outputs,
          this.mapping.result.node,
          this.mapping.result.keys
        );
        if (!file) {
          throw new Error(
            `결과 파일을 찾지 못했습니다. outputs 키: ${Object.keys(outputs).join(', ')}`
          );
        }

        const dest = path.join(config.out.dir, req.outputPrefix, `clip_${req.clipIndex + 1}_raw.mp4`);
        await this.client.download(file, dest);
        onProgress?.(`클립 ${req.clipIndex + 1} 완료: ${path.basename(dest)}`);
        return dest;
      } catch (err) {
        lastError = err;
        onProgress?.(`클립 ${req.clipIndex + 1} 실패 (${attempt}/${this.maxRetries}): ${String(err)}`);
        if (attempt < this.maxRetries) await sleep(5000);
      }
    }

    throw new Error(`클립 ${req.clipIndex + 1} 생성 실패: ${String(lastError)}`);
  }
}
