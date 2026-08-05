import { config } from '../config.js';

interface GenerateResponse {
  response?: string;
  error?: string;
}

export class OllamaClient {
  constructor(
    private readonly baseUrl = config.ollama.baseUrl,
    private readonly model = config.ollama.model
  ) {}

  async isUp(): Promise<boolean> {
    try {
      const r = await fetch(`${this.baseUrl}/api/tags`, { signal: AbortSignal.timeout(3000) });
      return r.ok;
    } catch {
      return false;
    }
  }

  async listModels(): Promise<string[]> {
    const r = await fetch(`${this.baseUrl}/api/tags`);
    if (!r.ok) throw new Error(`Ollama /api/tags 실패: ${r.status}`);
    const data = (await r.json()) as { models?: { name: string }[] };
    return (data.models ?? []).map((m) => m.name);
  }

  /**
   * format='json'을 쓰면 Ollama가 문법적으로 올바른 JSON을 강제한다.
   * 그래도 내용이 스키마에 맞는다는 보장은 없으므로 호출부에서 검증한다.
   */
  async generate(prompt: string, opts: { json?: boolean; temperature?: number } = {}): Promise<string> {
    const body = {
      model: this.model,
      prompt,
      stream: false,
      ...(opts.json ? { format: 'json' } : {}),
      options: { temperature: opts.temperature ?? 0.8 },
    };

    const res = await fetch(`${this.baseUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(180_000),
    });

    if (!res.ok) {
      throw new Error(`Ollama 요청 실패 (${res.status}): ${await res.text()}`);
    }
    const data = (await res.json()) as GenerateResponse;
    if (data.error) throw new Error(`Ollama 오류: ${data.error}`);
    if (!data.response) throw new Error('Ollama 응답이 비어 있습니다');
    return data.response;
  }

  /**
   * 모델을 VRAM에서 즉시 내린다.
   * 16GB GPU에서는 ComfyUI 실행 전에 반드시 호출해야 한다.
   * Gemma 12B(~7GB) + LTX 22B(~21GB)가 동시에 올라가면 무조건 터진다.
   */
  async unload(): Promise<void> {
    try {
      await fetch(`${this.baseUrl}/api/generate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: this.model, keep_alive: 0 }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      // 언로드 실패는 치명적이지 않다. ComfyUI 쪽에서 OOM으로 드러난다.
    }
  }
}
