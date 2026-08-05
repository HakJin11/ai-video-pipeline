import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

export interface HistoryOutput {
  filename: string;
  subfolder: string;
  type: string;
}

export class ComfyUIClient {
  constructor(
    private readonly baseUrl = config.comfy.baseUrl,
    private readonly timeoutMs = config.comfy.timeoutMs
  ) {}

  async isUp(): Promise<boolean> {
    try {
      const r = await fetch(`${this.baseUrl}/system_stats`, { signal: AbortSignal.timeout(3000) });
      return r.ok;
    } catch {
      return false;
    }
  }

  async systemStats(): Promise<unknown> {
    const r = await fetch(`${this.baseUrl}/system_stats`);
    if (!r.ok) throw new Error(`system_stats 실패: ${r.status}`);
    return r.json();
  }

  /**
   * 로컬 이미지를 ComfyUI input 폴더로 올린다.
   * LoadImage 노드는 파일명 문자열만 받기 때문에 이 단계를 건너뛸 수 없다.
   * @returns ComfyUI가 인식하는 파일명 (subfolder 포함)
   */
  async uploadImage(localPath: string, subfolder = 'pipeline'): Promise<string> {
    if (!fs.existsSync(localPath)) {
      throw new Error(`업로드할 이미지가 없습니다: ${localPath}`);
    }
    const buf = await fs.promises.readFile(localPath);
    const name = path.basename(localPath);

    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(buf)]), name);
    form.append('overwrite', 'true');
    form.append('subfolder', subfolder);

    const res = await fetch(`${this.baseUrl}/upload/image`, { method: 'POST', body: form });
    if (!res.ok) throw new Error(`이미지 업로드 실패 (${res.status}): ${await res.text()}`);

    const data = (await res.json()) as { name: string; subfolder?: string };
    return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
  }

  async queuePrompt(workflow: Record<string, unknown>, clientId: string): Promise<string> {
    const res = await fetch(`${this.baseUrl}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: clientId }),
    });
    if (!res.ok) {
      throw new Error(`워크플로우 큐 등록 실패 (${res.status}): ${await res.text()}`);
    }
    const data = (await res.json()) as { prompt_id?: string; error?: unknown };
    if (!data.prompt_id) throw new Error(`prompt_id를 받지 못했습니다: ${JSON.stringify(data)}`);
    return data.prompt_id;
  }

  async getHistory(promptId: string): Promise<Record<string, any> | null> {
    const res = await fetch(`${this.baseUrl}/history/${promptId}`);
    if (!res.ok) return null;
    const data = (await res.json()) as Record<string, any>;
    return data[promptId] ?? null;
  }

  async queueLength(): Promise<number> {
    try {
      const res = await fetch(`${this.baseUrl}/queue`);
      const d = (await res.json()) as { queue_running?: unknown[]; queue_pending?: unknown[] };
      return (d.queue_running?.length ?? 0) + (d.queue_pending?.length ?? 0);
    } catch {
      return 0;
    }
  }

  /** 완료될 때까지 폴링한다. LTX 15초 클립은 수십 분 걸릴 수 있다. */
  async waitForCompletion(
    promptId: string,
    onProgress?: (msg: string) => void
  ): Promise<Record<string, any>> {
    const started = Date.now();
    let tick = 0;

    while (Date.now() - started < this.timeoutMs) {
      const entry = await this.getHistory(promptId);

      if (entry) {
        const status = entry.status as { completed?: boolean; status_str?: string; messages?: unknown[] } | undefined;
        if (status?.status_str === 'error') {
          throw new Error(`ComfyUI 실행 오류: ${JSON.stringify(status.messages ?? [])}`);
        }
        if (status?.completed || entry.outputs) {
          return entry.outputs as Record<string, any>;
        }
      }

      if (++tick % 12 === 0 && onProgress) {
        const mins = Math.floor((Date.now() - started) / 60000);
        onProgress(`ComfyUI 생성 중... ${mins}분 경과`);
      }
      await sleep(5000);
    }

    throw new Error(
      `ComfyUI 타임아웃 (${Math.round(this.timeoutMs / 60000)}분). ` +
        `COMFYUI_TIMEOUT_MS를 늘리거나 해상도/길이를 줄이세요.`
    );
  }

  /** outputs 객체에서 결과 파일 정보를 찾는다. */
  findOutputFile(
    outputs: Record<string, any>,
    node: string,
    keys: string[]
  ): HistoryOutput | null {
    const nodeOut = outputs[node];
    const candidates = nodeOut ? [nodeOut] : Object.values(outputs);

    for (const out of candidates) {
      if (!out || typeof out !== 'object') continue;
      for (const key of keys) {
        const arr = (out as Record<string, unknown>)[key];
        if (Array.isArray(arr) && arr.length > 0) {
          const first = arr[arr.length - 1] as HistoryOutput;
          if (first?.filename) return first;
        }
      }
    }
    return null;
  }

  async download(file: HistoryOutput, destPath: string): Promise<string> {
    const qs = new URLSearchParams({
      filename: file.filename,
      subfolder: file.subfolder ?? '',
      type: file.type ?? 'output',
    });
    const res = await fetch(`${this.baseUrl}/view?${qs.toString()}`);
    if (!res.ok) throw new Error(`결과 다운로드 실패 (${res.status}): ${file.filename}`);

    await fs.promises.mkdir(path.dirname(destPath), { recursive: true });
    const buf = Buffer.from(await res.arrayBuffer());
    await fs.promises.writeFile(destPath, buf);
    return destPath;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
