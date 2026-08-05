import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { SCHEMA } from './schema.js';
import type {
  Asset, AssetKind, Job, LogRow, Project, ProjectStatus, SceneRow,
} from '../types.js';

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });

export const db = new Database(config.dbPath);
db.exec(SCHEMA);

// ── Assets ────────────────────────────────────────────

interface AssetRaw {
  id: string; kind: string; name: string; description: string;
  file_path: string; tags: string; meta: string; created_at: string;
}

function hydrate(r: AssetRaw): Asset {
  return {
    ...r,
    kind: r.kind as AssetKind,
    tags: safeParse<string[]>(r.tags, []),
    meta: safeParse<Record<string, unknown>>(r.meta, {}),
  };
}

function safeParse<T>(s: string, fallback: T): T {
  try { return JSON.parse(s) as T; } catch { return fallback; }
}

export const assets = {
  list(kind?: AssetKind): Asset[] {
    const rows = kind
      ? db.prepare('SELECT * FROM assets WHERE kind = ? ORDER BY created_at DESC').all(kind)
      : db.prepare('SELECT * FROM assets ORDER BY kind, created_at DESC').all();
    return (rows as AssetRaw[]).map(hydrate);
  },
  get(id: string): Asset | null {
    const r = db.prepare('SELECT * FROM assets WHERE id = ?').get(id) as AssetRaw | undefined;
    return r ? hydrate(r) : null;
  },
  insert(a: Omit<Asset, 'created_at'>): Asset {
    db.prepare(
      `INSERT INTO assets (id, kind, name, description, file_path, tags, meta)
       VALUES (@id, @kind, @name, @description, @file_path, @tags, @meta)`
    ).run({
      ...a,
      tags: JSON.stringify(a.tags ?? []),
      meta: JSON.stringify(a.meta ?? {}),
    });
    return this.get(a.id)!;
  },
  update(id: string, patch: Partial<Pick<Asset, 'name' | 'description' | 'tags' | 'meta'>>): Asset | null {
    const cur = this.get(id);
    if (!cur) return null;
    db.prepare(
      `UPDATE assets SET name = ?, description = ?, tags = ?, meta = ? WHERE id = ?`
    ).run(
      patch.name ?? cur.name,
      patch.description ?? cur.description,
      JSON.stringify(patch.tags ?? cur.tags),
      JSON.stringify(patch.meta ?? cur.meta),
      id
    );
    return this.get(id);
  },
  remove(id: string): boolean {
    return db.prepare('DELETE FROM assets WHERE id = ?').run(id).changes > 0;
  },
};

// ── Projects ──────────────────────────────────────────

export const projects = {
  create(p: Pick<Project, 'id' | 'keyword' | 'style'> & Partial<Project>): Project {
    db.prepare(
      `INSERT INTO projects
        (id, keyword, style, character_a_id, character_b_id, background_id, voice_a_id, voice_b_id)
       VALUES (@id, @keyword, @style, @character_a_id, @character_b_id, @background_id, @voice_a_id, @voice_b_id)`
    ).run({
      id: p.id,
      keyword: p.keyword,
      style: p.style,
      character_a_id: p.character_a_id ?? null,
      character_b_id: p.character_b_id ?? null,
      background_id: p.background_id ?? null,
      voice_a_id: p.voice_a_id ?? null,
      voice_b_id: p.voice_b_id ?? null,
    });
    return this.get(p.id)!;
  },
  get(id: string): Project | null {
    return (db.prepare('SELECT * FROM projects WHERE id = ?').get(id) as Project) ?? null;
  },
  list(limit = 50): Project[] {
    return db.prepare('SELECT * FROM projects ORDER BY created_at DESC LIMIT ?').all(limit) as Project[];
  },
  setStatus(id: string, status: ProjectStatus, error?: string | null): void {
    db.prepare(
      `UPDATE projects SET status = ?, error = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(status, error ?? null, id);
  },
  setScript(id: string, scriptJson: string): void {
    db.prepare(
      `UPDATE projects SET script_json = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(scriptJson, id);
  },
  setFinalVideo(id: string, p: string): void {
    db.prepare(
      `UPDATE projects SET final_video_path = ?, updated_at = datetime('now') WHERE id = ?`
    ).run(p, id);
  },
};

// ── Scenes ────────────────────────────────────────────

export const scenes = {
  replaceAll(projectId: string, rows: SceneRow[]): void {
    const tx = db.transaction((list: SceneRow[]) => {
      db.prepare('DELETE FROM scenes WHERE project_id = ?').run(projectId);
      const stmt = db.prepare(
        `INSERT INTO scenes
          (id, project_id, scene_number, dialogue, emotion, action,
           global_prompt, local_prompts, duration, video_path, audio_path, status)
         VALUES (@id, @project_id, @scene_number, @dialogue, @emotion, @action,
                 @global_prompt, @local_prompts, @duration, @video_path, @audio_path, @status)`
      );
      for (const r of list) stmt.run(r);
    });
    tx(rows);
  },
  listByProject(projectId: string): SceneRow[] {
    return db
      .prepare('SELECT * FROM scenes WHERE project_id = ? ORDER BY scene_number')
      .all(projectId) as SceneRow[];
  },
  update(id: string, patch: Partial<SceneRow>): void {
    const keys = Object.keys(patch).filter((k) => k !== 'id');
    if (keys.length === 0) return;
    const set = keys.map((k) => `${k} = @${k}`).join(', ');
    db.prepare(`UPDATE scenes SET ${set} WHERE id = @id`).run({ ...patch, id });
  },
};

// ── Jobs ──────────────────────────────────────────────

export const jobs = {
  enqueue(j: Pick<Job, 'id' | 'project_id' | 'type'>): Job {
    db.prepare(
      `INSERT INTO jobs (id, project_id, type) VALUES (@id, @project_id, @type)`
    ).run(j);
    return db.prepare('SELECT * FROM jobs WHERE id = ?').get(j.id) as Job;
  },
  claimNext(): Job | null {
    const tx = db.transaction((): Job | null => {
      const j = db
        .prepare(`SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at LIMIT 1`)
        .get() as Job | undefined;
      if (!j) return null;
      db.prepare(`UPDATE jobs SET status = 'running', attempts = attempts + 1 WHERE id = ?`).run(j.id);
      return { ...j, status: 'running', attempts: j.attempts + 1 };
    });
    return tx();
  },
  finish(id: string, status: 'done' | 'failed' | 'queued', error?: string | null): void {
    db.prepare('UPDATE jobs SET status = ?, error = ? WHERE id = ?').run(status, error ?? null, id);
  },
  get(id: string): Job | null {
    return (db.prepare('SELECT * FROM jobs WHERE id = ?').get(id) as Job) ?? null;
  },
  /** 서버가 죽었다 살아났을 때 running 상태로 멈춘 잡을 되살린다. */
  requeueStale(): number {
    return db.prepare(`UPDATE jobs SET status = 'queued' WHERE status = 'running'`).run().changes;
  },
};

// ── Logs ──────────────────────────────────────────────

export const logs = {
  add(projectId: string, message: string, level: LogRow['level'] = 'info'): void {
    db.prepare('INSERT INTO logs (project_id, level, message) VALUES (?, ?, ?)').run(
      projectId, level, message
    );
  },
  listByProject(projectId: string, limit = 300): LogRow[] {
    return db
      .prepare('SELECT * FROM logs WHERE project_id = ? ORDER BY id DESC LIMIT ?')
      .all(projectId, limit) as LogRow[];
  },
};
