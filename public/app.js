const $ = (id) => document.getElementById(id);
const api = async (url, opts) => {
  const res = await fetch(url, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `요청 실패 (${res.status})`);
  return data;
};

let projectId = null;
let poll = null;

// 파이프라인 단계. 서버 status 값을 순서로 늘어놓은 것.
const STAGES = [
  { key: 'SCRIPT',  name: '대본',        match: ['SCRIPT_GENERATING'], doneAt: ['SCRIPT_READY'] },
  { key: 'TTS',     name: '음성',        match: ['TTS_GENERATING'],    doneAt: ['TTS_READY'] },
  { key: 'CLIP',    name: '영상 생성',   match: ['CLIP_GENERATING'],   doneAt: ['CLIP_READY'] },
  { key: 'MERGE',   name: '합성',        match: ['MERGING'],           doneAt: ['COMPLETED'] },
];
const ORDER = [
  'PENDING', 'SCRIPT_GENERATING', 'SCRIPT_READY', 'ASSETS_SELECTED',
  'TTS_GENERATING', 'TTS_READY', 'CLIP_GENERATING', 'CLIP_READY',
  'MERGING', 'COMPLETED',
];
const stageStarted = {};

function renderChain(status) {
  const idx = ORDER.indexOf(status);
  $('chain').innerHTML = STAGES.map((s) => {
    const liveIdx = ORDER.indexOf(s.match[0]);
    const doneIdx = ORDER.indexOf(s.doneAt[0]);
    let cls = '';
    if (status === 'FAILED' && stageStarted[s.key] && !stageStarted[s.key + ':done']) cls = 'is-fail';
    else if (idx >= doneIdx && doneIdx !== -1) { cls = 'is-done'; stageStarted[s.key + ':done'] = true; }
    else if (idx === liveIdx) { cls = 'is-live'; stageStarted[s.key] ??= Date.now(); }

    let time = '';
    if (stageStarted[s.key]) {
      const secs = Math.floor((Date.now() - stageStarted[s.key]) / 1000);
      time = `${String(Math.floor(secs / 60)).padStart(2, '0')}:${String(secs % 60).padStart(2, '0')}`;
    }
    return `<li class="stage ${cls}">
      <span class="stage-name">${s.name}</span>
      <span class="stage-time">${time}</span>
    </li>`;
  }).join('');
}

function writeLog(entries) {
  const el = $('log');
  if (!entries || entries.length === 0) return;
  el.innerHTML = entries
    .slice()
    .reverse()
    .map((l) => {
      const t = (l.created_at || '').slice(11, 19);
      const cls = l.level === 'error' ? ' class="err"' : '';
      return `<div${cls}>${t}  ${escapeHtml(l.message)}</div>`;
    })
    .join('');
  el.scrollTop = el.scrollHeight;
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// ── 상태 폴링 ─────────────────────────────

function startPolling() {
  if (poll) clearInterval(poll);
  poll = setInterval(tick, 2000);
  tick();
}

async function tick() {
  if (!projectId) return;
  try {
    const s = await api(`/api/projects/${projectId}/status`);
    renderChain(s.status);
    writeLog(s.logs);

    if (s.status === 'SCRIPT_READY' && $('script').hidden) await loadScript();

    if (s.final) {
      $('result').hidden = false;
      $('player').src = s.final;
      $('btn-download').href = s.final;
      $('btn-download').download = `shortform_${projectId.slice(0, 8)}.mp4`;
    }
    if (s.status === 'COMPLETED' || s.status === 'FAILED') {
      clearInterval(poll);
      poll = null;
      $('btn-script').disabled = false;
      $('btn-video').disabled = false;
    }
  } catch (err) {
    console.error(err);
  }
}

// ── 대본 ──────────────────────────────────

async function loadScript() {
  const d = await api(`/api/projects/${projectId}`);
  if (!d.script) return;
  $('script').hidden = false;
  $('script-title').textContent = d.script.title;
  $('script-scenes').innerHTML = d.scenes
    .map(
      (s) => `<div class="scene">
        <div class="scene-meta">
          <span>장면 ${s.scene_number}</span>
          <span>${s.duration}초</span>
          <span>${escapeHtml(s.emotion)}</span>
        </div>
        <textarea data-id="${s.id}" rows="2">${escapeHtml(s.dialogue)}</textarea>
      </div>`
    )
    .join('');
  $('video-hint').textContent =
    '영상 생성은 클립당 15~30분 걸립니다. 창을 닫아도 진행 상황은 유지됩니다.';
}

// ── 에셋 ──────────────────────────────────

let assetCache = [];

async function loadAssets() {
  assetCache = await api('/api/assets');

  const fill = (id, kind, allowEmpty) => {
    const list = assetCache.filter((a) => a.kind === kind);
    $(id).innerHTML =
      (allowEmpty ? '<option value="">선택 안 함</option>' : '') +
      list.map((a) => `<option value="${a.id}">${escapeHtml(a.name)}</option>`).join('');
    if (list.length === 0 && !allowEmpty) {
      $(id).innerHTML = '<option value="">에셋 탭에서 먼저 추가하세요</option>';
    }
  };

  fill('charA', 'character', false);
  fill('charB', 'character', false);
  fill('background', 'background', false);
  fill('voiceA', 'voice', true);
  fill('voiceB', 'voice', true);

  const visual = assetCache.filter((a) => a.kind !== 'voice');
  $('asset-list').innerHTML = visual.length
    ? visual
        .map(
          (a) => `<div class="card">
            <img src="/files/assets/${a.file_path.replace(/^assets[\\/]/, '')}" alt="${escapeHtml(a.name)}" loading="lazy">
            <div class="card-body">
              <div class="card-kind">${a.kind}</div>
              <div class="card-name">${escapeHtml(a.name)}</div>
              <button data-del="${a.id}">삭제</button>
            </div>
          </div>`
        )
        .join('')
    : '<p class="empty">아직 에셋이 없습니다. 왼쪽에서 인물과 배경 이미지를 추가하세요.</p>';
}

// ── 이벤트 ────────────────────────────────

document.querySelectorAll('.tab').forEach((t) => {
  t.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((x) => x.classList.remove('is-on'));
    t.classList.add('is-on');
    $('view-make').hidden = t.dataset.view !== 'make';
    $('view-assets').hidden = t.dataset.view !== 'assets';
  });
});

$('btn-script').addEventListener('click', async () => {
  const keyword = $('keyword').value.trim();
  if (!keyword) return alert('키워드를 입력하세요');
  if (!$('charA').value || !$('charB').value || !$('background').value) {
    return alert('인물 두 명과 배경을 먼저 선택하세요');
  }

  $('btn-script').disabled = true;
  Object.keys(stageStarted).forEach((k) => delete stageStarted[k]);

  try {
    const p = await api('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        keyword,
        style: $('style').value,
        character_a_id: $('charA').value,
        character_b_id: $('charB').value,
        background_id: $('background').value,
        voice_a_id: $('voiceA').value || null,
        voice_b_id: $('voiceB').value || null,
      }),
    });
    projectId = p.id;
    $('script').hidden = true;
    $('result').hidden = true;
    await api(`/api/projects/${projectId}/generate-script`, { method: 'POST' });
    startPolling();
  } catch (err) {
    alert(err.message);
    $('btn-script').disabled = false;
  }
});

$('btn-save-script').addEventListener('click', async () => {
  const rows = [...document.querySelectorAll('.scene textarea')].map((t) => ({
    id: t.dataset.id,
    dialogue: t.value,
  }));
  await api(`/api/projects/${projectId}/script`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(rows),
  });
  $('btn-save-script').textContent = '저장됨';
  setTimeout(() => ($('btn-save-script').textContent = '수정 저장'), 1500);
});

$('btn-video').addEventListener('click', async () => {
  $('btn-video').disabled = true;
  try {
    await api(`/api/projects/${projectId}/generate`, { method: 'POST' });
    startPolling();
  } catch (err) {
    alert(err.message);
    $('btn-video').disabled = false;
  }
});

$('btn-add-asset').addEventListener('click', async () => {
  const file = $('a-file').files[0];
  if (!$('a-name').value.trim()) return alert('이름을 입력하세요');
  if (!file) return alert('이미지를 선택하세요');

  const fd = new FormData();
  fd.append('kind', $('a-kind').value);
  fd.append('name', $('a-name').value.trim());
  fd.append('description', $('a-desc').value.trim());
  fd.append('file', file);

  $('btn-add-asset').disabled = true;
  try {
    await api('/api/assets', { method: 'POST', body: fd });
    $('asset-msg').textContent = '추가했습니다.';
    $('a-name').value = '';
    $('a-desc').value = '';
    $('a-file').value = '';
    await loadAssets();
  } catch (err) {
    $('asset-msg').textContent = err.message;
  } finally {
    $('btn-add-asset').disabled = false;
  }
});

$('asset-list').addEventListener('click', async (e) => {
  const id = e.target.dataset?.del;
  if (!id) return;
  if (!confirm('이 에셋을 삭제할까요?')) return;
  await api(`/api/assets/${id}`, { method: 'DELETE' });
  await loadAssets();
});

// ── 초기화 ────────────────────────────────

(async function init() {
  renderChain('PENDING');
  await loadAssets();

  try {
    const h = await api('/api/health');
    const mark = (ok, label) => (ok ? `<b>${label}</b>` : `<span class="off">${label}</span>`);
    $('health').innerHTML = [
      mark(h.comfyui, 'ComfyUI'),
      mark(h.ollama, 'Ollama'),
      mark(h.ffmpeg, 'FFmpeg'),
      mark(h.workflow.ok, '워크플로우'),
      `${h.gen.width}×${h.gen.height} · ${h.frames}프레임 · ${h.gen.clipCount}클립`,
    ].join(' &nbsp;·&nbsp; ');

    if (!h.workflow.ok) console.warn('워크플로우 매핑 문제:', h.workflow.problems);
  } catch {
    $('health').textContent = '서버에 연결할 수 없습니다';
  }
})();
