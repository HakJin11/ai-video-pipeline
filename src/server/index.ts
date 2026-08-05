import express from 'express';
import multer from 'multer';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from '../config.js';
import { assets, jobs, logs, projects, scenes } from '../database/database.js';
import { enqueue, startWorker } from '../pipeline/job-queue.js';
import { WorkflowAdapter, loadMapping, loadWorkflow } from '../comfyui/workflow-adapter.js';
import { ComfyUIClient } from '../comfyui/client.js';
import { OllamaClient } from '../ollama/client.js';
import { hasBinary } from '../video/ffmpeg.js';
import type { AssetKind } from '../types.js';

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static(path.resolve(config.root, 'public')));
app.use('/files/assets', express.static(config.assetDir));
app.use('/files/output', express.static(config.out.dir));

const upload = multer({
  storage: multer.diskStorage({
    destination(req, _file, cb) {
      const kind = (req.body.kind as string) ?? 'props';
      const dir = path.join(config.assetDir, `${kind}s`);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename(_req, file, cb) {
      cb(null, `${Date.now()}_${file.originalname.replace(/[^\w.\-]/g, '_')}`);
    },
  }),
  limits: { fileSize: 25 * 1024 * 1024 },
});

function wrap(fn: (req: express.Request, res: express.Response) => Promise<unknown>) {
  return (req: express.Request, res: express.Response) => {
    fn(req, res).catch((err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(msg);
      if (!res.headersSent) res.status(500).json({ error: msg });
    });
  };
}

// ── 상태 점검 ─────────────────────────────────────────

app.get('/api/health', wrap(async (_req, res) => {
  const comfy = new ComfyUIClient();
  const ollama = new OllamaClient();
  const [comfyUp, ollamaUp, ffmpegOk] = await Promise.all([
    comfy.isUp(), ollama.isUp(), hasBinary(config.ffmpeg),
  ]);

  let workflowProblems: string[] = ['워크플로우를 읽지 못했습니다'];
  try {
    workflowProblems = WorkflowAdapter.validate(loadWorkflow(), loadMapping());
  } catch (e) {
    workflowProblems = [String(e)];
  }

  res.json({
    comfyui: comfyUp, ollama: ollamaUp, ffmpeg: ffmpegOk,
    workflow: { ok: workflowProblems.length === 0, problems: workflowProblems },
    gen: config.gen,
    out: config.out,
    nativeAudio: config.tts.useNativeAudio,
    frames: WorkflowAdapter.frameCount(config.gen.clipDurationSec, config.gen.fps),
  });
}));

// ── Assets ────────────────────────────────────────────

app.get('/api/assets', wrap(async (req, res) => {
  const kind = req.query.kind as AssetKind | undefined;
  res.json(assets.list(kind));
}));

app.post('/api/assets', upload.single('file'), wrap(async (req, res) => {
  const { kind, name, description, tags, meta } = req.body as Record<string, string>;
  if (!kind || !name) return res.status(400).json({ error: 'kind와 name은 필수입니다' });

  const isVoice = kind === 'voice';
  if (!isVoice && !req.file) {
    return res.status(400).json({ error: '이미지 파일이 필요합니다' });
  }

  const asset = assets.insert({
    id: randomUUID(),
    kind: kind as AssetKind,
    name,
    description: description ?? '',
    file_path: req.file ? path.relative(config.root, req.file.path) : '',
    tags: tags ? (JSON.parse(tags) as string[]) : [],
    meta: meta ? (JSON.parse(meta) as Record<string, unknown>) : {},
  });
  res.json(asset);
}));

app.patch('/api/assets/:id', wrap(async (req, res) => {
  const updated = assets.update(req.params.id!, req.body);
  if (!updated) return res.status(404).json({ error: '에셋을 찾을 수 없습니다' });
  res.json(updated);
}));

app.delete('/api/assets/:id', wrap(async (req, res) => {
  res.json({ deleted: assets.remove(req.params.id!) });
}));

// ── Projects ──────────────────────────────────────────

app.get('/api/projects', wrap(async (_req, res) => res.json(projects.list())));

app.post('/api/projects', wrap(async (req, res) => {
  const b = req.body as Record<string, string>;
  if (!b.keyword) return res.status(400).json({ error: '키워드를 입력하세요' });

  const p = projects.create({
    id: randomUUID(),
    keyword: b.keyword,
    style: b.style ?? 'cinematic',
    character_a_id: b.character_a_id ?? null,
    character_b_id: b.character_b_id ?? null,
    background_id: b.background_id ?? null,
    voice_a_id: b.voice_a_id ?? null,
    voice_b_id: b.voice_b_id ?? null,
  });
  res.json(p);
}));

app.get('/api/projects/:id', wrap(async (req, res) => {
  const p = projects.get(req.params.id!);
  if (!p) return res.status(404).json({ error: '프로젝트를 찾을 수 없습니다' });
  res.json({
    project: p,
    scenes: scenes.listByProject(p.id),
    script: p.script_json ? JSON.parse(p.script_json) : null,
  });
}));

app.get('/api/projects/:id/status', wrap(async (req, res) => {
  const p = projects.get(req.params.id!);
  if (!p) return res.status(404).json({ error: '프로젝트를 찾을 수 없습니다' });
  res.json({
    status: p.status,
    error: p.error,
    scenes: scenes.listByProject(p.id).map((s) => ({
      n: s.scene_number, status: s.status, video: !!s.video_path, audio: !!s.audio_path,
    })),
    logs: logs.listByProject(p.id, 60),
    final: p.final_video_path
      ? `/files/output/${path.relative(config.out.dir, p.final_video_path).split(path.sep).join('/')}`
      : null,
  });
}));

app.post('/api/projects/:id/generate-script', wrap(async (req, res) => {
  const p = projects.get(req.params.id!);
  if (!p) return res.status(404).json({ error: '프로젝트를 찾을 수 없습니다' });
  res.json(enqueue(p.id, 'generate_script'));
}));

/** 사용자가 UI에서 대본을 고친 경우 저장한다. */
app.put('/api/projects/:id/script', wrap(async (req, res) => {
  const p = projects.get(req.params.id!);
  if (!p) return res.status(404).json({ error: '프로젝트를 찾을 수 없습니다' });

  const rows = req.body as { id: string; dialogue: string }[];
  for (const r of rows) scenes.update(r.id, { dialogue: r.dialogue });
  res.json(scenes.listByProject(p.id));
}));

app.post('/api/projects/:id/generate', wrap(async (req, res) => {
  const p = projects.get(req.params.id!);
  if (!p) return res.status(404).json({ error: '프로젝트를 찾을 수 없습니다' });
  if (!p.script_json) return res.status(400).json({ error: '먼저 대본을 생성하세요' });
  res.json(enqueue(p.id, 'generate_video'));
}));

app.get('/api/jobs/:id', wrap(async (req, res) => {
  const j = jobs.get(req.params.id!);
  if (!j) return res.status(404).json({ error: '잡을 찾을 수 없습니다' });
  res.json(j);
}));

// ── 시작 ──────────────────────────────────────────────

fs.mkdirSync(config.out.dir, { recursive: true });

try {
  const problems = WorkflowAdapter.validate(loadWorkflow(), loadMapping());
  if (problems.length > 0) {
    console.warn('워크플로우 매핑 경고:');
    for (const p of problems) console.warn(`  - ${p}`);
  } else {
    console.log('워크플로우 매핑 검증 통과');
  }
} catch (e) {
  console.warn(`워크플로우를 읽지 못했습니다: ${String(e)}`);
}

startWorker();

app.listen(config.port, () => {
  const frames = WorkflowAdapter.frameCount(config.gen.clipDurationSec, config.gen.fps);
  console.log(`http://localhost:${config.port} 에서 실행 중`);
  console.log(
    `생성 규격: ${config.gen.width}x${config.gen.height} @ ${config.gen.fps}fps, ` +
      `${config.gen.clipDurationSec}초 × ${config.gen.clipCount}클립 (${frames}프레임/클립)`
  );
  console.log(
    `출력 규격: ${config.out.width}x${config.out.height} @ ${config.out.fps}fps, ` +
      `네이티브 오디오 ${config.tts.useNativeAudio ? '사용' : '미사용'}`
  );
});
