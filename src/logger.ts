import { logs } from './database/database.js';

type Level = 'info' | 'warn' | 'error';

function stamp(): string {
  return new Date().toTimeString().slice(0, 8);
}

/** 프로젝트별 로그. DB와 콘솔에 동시에 남긴다. */
export function projectLogger(projectId: string) {
  const write = (level: Level, msg: string) => {
    logs.add(projectId, msg, level);
    const tag = level === 'error' ? 'ERR ' : level === 'warn' ? 'WARN' : 'INFO';
    console.log(`[${stamp()}] ${tag} ${projectId.slice(0, 8)} ${msg}`);
  };
  return {
    info: (m: string) => write('info', m),
    warn: (m: string) => write('warn', m),
    error: (m: string) => write('error', m),
  };
}

export type ProjectLogger = ReturnType<typeof projectLogger>;
