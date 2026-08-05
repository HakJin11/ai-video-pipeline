import { randomUUID } from 'node:crypto';
import { jobs, projects } from '../database/database.js';
import { projectLogger } from '../logger.js';
import { generateScript, generateVideo } from './video-pipeline.js';
import type { Job } from '../types.js';

/**
 * DB 기반 단일 워커 큐.
 *
 * GPU가 한 장뿐이라 동시 실행은 무조건 OOM이다. 워커는 항상 1개여야 한다.
 * 나중에 Redis/BullMQ로 갈아탈 때 이 파일만 교체하면 되도록
 * enqueue / start 두 함수만 밖으로 노출한다.
 */

let running = false;
let stopped = false;

export function enqueue(projectId: string, type: Job['type']): Job {
  return jobs.enqueue({ id: randomUUID(), project_id: projectId, type });
}

async function handle(job: Job): Promise<void> {
  const log = projectLogger(job.project_id);
  switch (job.type) {
    case 'generate_script':
      await generateScript(job.project_id);
      break;
    case 'generate_video':
      await generateVideo(job.project_id);
      break;
    default:
      log.warn(`알 수 없는 잡 타입: ${job.type}`);
  }
}

async function loop(): Promise<void> {
  while (!stopped) {
    const job = jobs.claimNext();
    if (!job) {
      await new Promise((r) => setTimeout(r, 1500));
      continue;
    }

    const log = projectLogger(job.project_id);
    log.info(`잡 시작: ${job.type} (시도 ${job.attempts})`);

    try {
      await handle(job);
      jobs.finish(job.id, 'done');
      log.info(`잡 완료: ${job.type}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.error(`잡 실패: ${job.type} — ${msg}`);
      jobs.finish(job.id, 'failed', msg);
      projects.setStatus(job.project_id, 'FAILED', msg);
    }
  }
  running = false;
}

export function startWorker(): void {
  if (running) return;
  running = true;
  stopped = false;

  const revived = jobs.requeueStale();
  if (revived > 0) console.log(`중단된 잡 ${revived}개를 다시 큐에 넣었습니다`);

  void loop();
}

export function stopWorker(): void {
  stopped = true;
}
