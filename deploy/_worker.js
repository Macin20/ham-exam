// 业余无线电操作证书备考工作台 · Cloudflare Pages Advanced Mode Worker
// env.DB = D1 绑定；env.ACCESS_CODE = Pages Secret；env.ASSETS = Pages 静态资源绑定
// 冻结契约：03-技术方案.md §3.3 建表 / §4 接口 API-001~005 / §5.2 合并算法（含 v1.1.1 补正）

const SERVICE_VERSION = '1.0';
const SUPPORTED_SCHEMA_VERSION = '1.2';
const BANK_IDS = new Set(['A', 'B', 'C']);
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_EVENTS = 200;
const MAX_BODY_BYTES = 256 * 1024;

const ERRORS = {
  1001: [401, '口令不正确，请重试'],
  1002: [401, '登录已过期，请重新输入口令'],
  1003: [400, '请求参数错误'],
  1004: [429, '操作过于频繁，请稍后再试'],
  1005: [500, '服务暂时不可用，请稍后重试'],
  1006: [413, '数据过大，请分批同步'],
  1007: [409, '数据版本不兼容'],
};

const TABLES = {
  answer_records: {
    pk: 'record_id', kind: 'append',
    cols: ['record_id', 'bank_id', 'question_id', 'chosen', 'is_correct', 'mode', 'answered_at', 'duration_ms', 'device_id', 'created_at'],
    required: ['question_id', 'chosen', 'answered_at', 'created_at'],
    defaults: { is_correct: 0, mode: 'drill', duration_ms: null },
  },
  mock_exams: {
    pk: 'exam_id', kind: 'append',
    cols: ['exam_id', 'bank_id', 'started_at', 'finished_at', 'question_count', 'correct_count', 'score', 'duration_ms', 'extra', 'device_id', 'created_at', 'updated_at', 'deleted'],
    required: ['started_at', 'finished_at', 'correct_count', 'score', 'duration_ms'],
    defaults: { question_count: 60, extra: {}, deleted: 0 },
  },
  wrong_pool: {
    pk: 'question_id', kind: 'mutable', counters: ['wrong_count'],
    cols: ['question_id', 'bank_id', 'wrong_count', 'last_wrong_at', 'correct_streak', 'status', 'added_at', 'extra', 'updated_at', 'device_id', 'deleted'],
    required: ['wrong_count', 'correct_streak', 'status', 'added_at', 'updated_at'],
    defaults: { last_wrong_at: null, extra: {}, deleted: 0 },
  },
  checkins: {
    pk: 'checkin_date', kind: 'mutable', counters: ['questions_done', 'correct_count', 'duration_ms'],
    cols: ['checkin_date', 'bank_id', 'questions_done', 'correct_count', 'duration_ms', 'checked_at', 'extra', 'updated_at', 'device_id', 'deleted'],
    required: ['checked_at', 'updated_at'],
    defaults: { bank_id: 'B', questions_done: 0, correct_count: 0, duration_ms: 0, extra: {}, deleted: 0 },
  },
  learning_state: {
    pk: 'bank_id', kind: 'mutable',
    cols: ['bank_id', 'total_answered', 'total_correct', 'checkin_total_days', 'streak_days', 'plan_week', 'chapter_progress', 'last_sync_at', 'updated_at', 'device_id'],
    required: ['updated_at'],
    defaults: { total_answered: 0, total_correct: 0, checkin_total_days: 0, streak_days: 0, plan_week: 1, chapter_progress: {}, last_sync_at: null },
  },
};

class ApiError extends Error {
  constructor(code) { super(String(code)); this.code = code; }
}

function now() { return new Date().toISOString(); }

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

function ok(data) { return json({ ok: true, data, error: null, server_now: now() }); }

function fail(code) {
  const [status, message] = ERRORS[code];
  return json({ ok: false, data: null, error: { code, message }, server_now: now() }, status);
}

function isSupportedSchema(v) {
  return v === undefined || v === null || v === SUPPORTED_SCHEMA_VERSION;
}

// 限定 ID 的 bank 前缀与 bank_id 必须一致，否则 A/B 同号题会互相覆盖
function checkBank(entity, cfg, key, ev) {
  const d = ev.data;
  if (ev.op === 'put') {
    const bank = entity === 'checkins' && d.bank_id === undefined ? 'B' : d.bank_id;
    if (!BANK_IDS.has(bank)) throw new ApiError(1003);
    if ((entity === 'answer_records' || entity === 'wrong_pool') &&
        (typeof d.question_id !== 'string' || !d.question_id.startsWith(bank + ':'))) {
      throw new ApiError(1003);
    }
  } else {
    if (entity === 'wrong_pool' || cfg.pk === 'bank_id') {
      const prefix = String(key).split(':')[0];
      if (!BANK_IDS.has(prefix)) throw new ApiError(1003);
      if (d.bank_id !== undefined && d.bank_id !== prefix) throw new ApiError(1003);
    }
    if (d.bank_id !== undefined && !BANK_IDS.has(d.bank_id)) throw new ApiError(1003);
  }
  if (cfg.pk === 'bank_id' && !BANK_IDS.has(String(key))) throw new ApiError(1003);
}

// 恒时比较：长度相同时逐字符异或，避免按位置提前返回泄露签名前缀
function timingSafeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(payload, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return Array.from(new Uint8Array(sig)).map(b => b.toString(16).padStart(2, '0')).join('');
}

async function verifyToken(token, secret) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [expStr, deviceId, sig] = parts;
  const expMs = Number(expStr);
  if (!Number.isSafeInteger(expMs) || Date.now() > expMs || !/^[0-9a-fA-F]{6,64}$/.test(deviceId)) return null;
  const expected = await hmacHex(expStr + '.' + deviceId, String(secret));
  return timingSafeEqual(sig, expected) ? { deviceId, expMs } : null;
}

async function readJson(request, maxBytes = MAX_BODY_BYTES) {
  const text = await request.text();
  if (new TextEncoder().encode(text).length > maxBytes) throw new ApiError(1006);
  try { return JSON.parse(text); } catch { throw new ApiError(1003); }
}

function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v); }

function fromDb(table, row) {
  const out = { ...row };
  if ('extra' in out) {
    try { out.extra = typeof out.extra === 'string' ? JSON.parse(out.extra) : (out.extra || {}); } catch { out.extra = {}; }
  }
  if ('chapter_progress' in out) {
    try { out.chapter_progress = typeof out.chapter_progress === 'string' ? JSON.parse(out.chapter_progress) : (out.chapter_progress || {}); } catch { out.chapter_progress = {}; }
  }
  return out;
}

function toDbVal(col, v) {
  if (col === 'extra' || col === 'chapter_progress') {
    return v && typeof v === 'object' ? JSON.stringify(v) : (v ?? '{}');
  }
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  return v;
}

function normalizeRow(table, data, key, deviceId, cfg) {
  if (!isPlainObject(data)) throw new ApiError(1003);
  const row = { ...data };
  row[cfg.pk] = key;
  if (row.device_id === undefined || row.device_id === null) row.device_id = deviceId;
  for (const [c, d] of Object.entries(cfg.defaults)) {
    if (row[c] === undefined) row[c] = d && typeof d === 'object' ? { ...d } : d;
  }
  for (const c of cfg.required) {
    if (row[c] === undefined || row[c] === null || row[c] === '') throw new ApiError(1003);
  }
  return row;
}

function stmt(env, table, row, cfg, mode) {
  const cols = cfg.cols;
  const marks = cols.map(() => '?').join(',');
  const vals = cols.map(c => toDbVal(c, row[c]));
  let sql;
  if (mode === 'ignore') {
    sql = `INSERT OR IGNORE INTO ${table} (${cols.join(',')}) VALUES (${marks})`;
  } else if (mode === 'replace') {
    sql = `INSERT OR REPLACE INTO ${table} (${cols.join(',')}) VALUES (${marks})`;
  } else {
    const sets = cols.filter(c => c !== cfg.pk).map(c => `${c}=excluded.${c}`).join(',');
    sql = `INSERT INTO ${table} (${cols.join(',')}) VALUES (${marks}) ON CONFLICT(${cfg.pk}) DO UPDATE SET ${sets}`;
  }
  return env.DB.prepare(sql).bind(...vals);
}

function metaStmt(env, deviceId, exportedAt, replace) {
  if (replace) {
    return env.DB.prepare(
      'INSERT INTO sync_meta (id,schema_version,device_id,exported_at,created_at) VALUES (1,?,?,?,?) ' +
      'ON CONFLICT(id) DO UPDATE SET schema_version=excluded.schema_version,device_id=excluded.device_id,exported_at=excluded.exported_at'
    ).bind(SUPPORTED_SCHEMA_VERSION, deviceId, exportedAt || now(), now());
  }
  // 普通同步只更新版本与设备，exported_at 仅在导入导出时写
  return env.DB.prepare(
    'INSERT INTO sync_meta (id,schema_version,device_id,exported_at,created_at) VALUES (1,?,?,NULL,?) ' +
    'ON CONFLICT(id) DO UPDATE SET schema_version=excluded.schema_version,device_id=excluded.device_id'
  ).bind(SUPPORTED_SCHEMA_VERSION, deviceId, now());
}

function isNewer(a, b) {
  const au = a.updated_at || '', bu = b.updated_at || '';
  return au > bu || (au === bu && String(a.device_id || '') > String(b.device_id || ''));
}

function wouldChange(table, cur, inc) {
  if (!cur) return true;
  if (isNewer(inc, cur)) return true;
  for (const c of TABLES[table].counters || []) {
    if (Number(inc[c] || 0) > Number(cur[c] || 0)) return true;
  }
  if (table === 'wrong_pool' && String(inc.added_at || '') < String(cur.added_at || '')) return true;
  return false;
}

function mergeRow(table, local, incoming, cfg) {
  const out = { ...local };
  for (const c of cfg.counters || []) out[c] = Math.max(Number(local[c] || 0), Number(incoming[c] || 0));
  if (table === 'wrong_pool') {
    out.added_at = String(local.added_at || '') < String(incoming.added_at || '') ? local.added_at : incoming.added_at;
  }
  const winner = isNewer(incoming, local) ? incoming : local;
  for (const c of cfg.cols) {
    if (c === cfg.pk || (cfg.counters || []).includes(c) || c === 'added_at') continue;
    if (c in winner) out[c] = winner[c];
  }
  out.updated_at = winner.updated_at;
  out.device_id = winner.device_id;
  return out;
}

function validateEventShapes(events) {
  if (!Array.isArray(events)) throw new ApiError(1003);
  for (const e of events) {
    if (!isPlainObject(e) || !TABLES[e.entity] || (e.op !== 'put' && e.op !== 'delete') || !isPlainObject(e.data)) {
      throw new ApiError(1003);
    }
  }
}

// 所有事件先按 §5.2 在 JS 侧合并出终态，再把写语句一次性提交 batch：
// D1 单线程，batch 计 1 次查询；JS 合并保证与客户端同一算法、可精确算 applied/skipped
async function applyEvents(env, deviceId, events) {
  const used = [...new Set(events.map(e => e.entity))];
  const pre = used.length ? await env.DB.batch(used.map(t => env.DB.prepare(`SELECT * FROM ${t}`))) : [];
  const current = {};
  used.forEach((t, i) => {
    const pk = TABLES[t].pk;
    current[t] = new Map((pre[i].results || []).map(r => [String(r[pk]), fromDb(t, r)]));
  });

  const writes = [];
  let applied = 0, skipped = 0;

  for (const ev of events) {
    const cfg = TABLES[ev.entity];
    const key = String(ev.data[cfg.pk] ?? ev.key ?? '');
    checkBank(ev.entity, cfg, key, ev);
    const map = current[ev.entity];

    if (ev.op === 'delete') {
      const cur = map.get(key);
      if (!cfg.cols.includes('deleted') || !cur || cur.deleted === 1) { skipped++; continue; }
      const updAt = typeof ev.data.updated_at === 'string' ? ev.data.updated_at : now();
      const dev = ev.data.device_id || deviceId;
      if (!isNewer({ updated_at: updAt, device_id: dev }, cur)) { skipped++; continue; }
      const tomb = { ...cur, deleted: 1, updated_at: updAt, device_id: dev };
      writes.push(stmt(env, ev.entity, tomb, cfg, 'upsert'));
      map.set(key, tomb);
      applied++;
      continue;
    }

    const row = normalizeRow(ev.entity, ev.data, key, deviceId, cfg);
    if (cfg.kind === 'append') {
      if (map.has(key)) { skipped++; continue; }
      writes.push(stmt(env, ev.entity, row, cfg, 'ignore'));
      map.set(key, row);
      applied++;
      continue;
    }

    const cur = map.get(key);
    if (!wouldChange(ev.entity, cur, row)) { skipped++; continue; }
    const merged = cur ? mergeRow(ev.entity, cur, row, cfg) : row;
    writes.push(stmt(env, ev.entity, merged, cfg, 'upsert'));
    map.set(key, merged);
    applied++;
  }

  writes.push(metaStmt(env, deviceId, null, false));
  await env.DB.batch(writes);
  return { applied, skipped };
}

async function readState(env) {
  const res = await env.DB.batch([
    env.DB.prepare('SELECT * FROM answer_records'),
    env.DB.prepare('SELECT * FROM wrong_pool'),
    env.DB.prepare('SELECT * FROM checkins'),
    env.DB.prepare('SELECT * FROM mock_exams'),
    env.DB.prepare('SELECT * FROM learning_state'),
    env.DB.prepare('SELECT * FROM sync_meta WHERE id=1'),
  ]);
  const rows = res.map(r => r.results || []);
  const meta = rows[5][0] || null;
  return {
    schema_version: meta ? meta.schema_version : SUPPORTED_SCHEMA_VERSION,
    answer_records: rows[0].map(r => fromDb('answer_records', r)),
    wrong_pool: rows[1].map(r => fromDb('wrong_pool', r)),
    checkins: rows[2].map(r => fromDb('checkins', r)),
    mock_exams: rows[3].map(r => fromDb('mock_exams', r)),
    learning_state: Object.fromEntries(rows[4].map(r => {
      const row = fromDb('learning_state', r);
      return [row.bank_id, row];
    })),
    sync_meta: meta,
  };
}

function guardState(state) {
  if (state.sync_meta && !isSupportedSchema(state.sync_meta.schema_version)) throw new ApiError(1007);
  return state;
}

async function apiHealth(env) {
  await env.DB.batch([env.DB.prepare('SELECT 1')]);
  return ok({ status: 'ok', service: 'hamexam', version: SERVICE_VERSION });
}

async function apiAuth(request, env) {
  const body = await readJson(request);
  if (!isPlainObject(body) || typeof body.password !== 'string') throw new ApiError(1003);
  const deviceId = (request.headers.get('X-Device-Id') || '').trim();
  if (!/^[0-9a-fA-F]{6,64}$/.test(deviceId)) throw new ApiError(1003);
  if (typeof env.ACCESS_CODE !== 'string' || !env.ACCESS_CODE) throw new ApiError(1005);
  if (!timingSafeEqual(body.password, env.ACCESS_CODE)) throw new ApiError(1001);
  const expMs = Date.now() + TOKEN_TTL_MS;
  const payload = expMs + '.' + deviceId;
  const token = payload + '.' + await hmacHex(payload, env.ACCESS_CODE);
  return ok({ token, expiresAt: new Date(expMs).toISOString() });
}

async function apiSync(request, env) {
  const body = await readJson(request);
  if (!isPlainObject(body) || typeof body.device_id !== 'string' || !body.device_id) throw new ApiError(1003);
  if (!isSupportedSchema(body.schema_version)) throw new ApiError(1007);
  validateEventShapes(body.events);
  if (body.events.length > MAX_EVENTS) throw new ApiError(1006);
  const { applied, skipped } = await applyEvents(env, body.device_id, body.events);
  return ok({ applied, skipped, state: guardState(await readState(env)) });
}

async function apiImport(request, env) {
  const body = await readJson(request, 8 * 1024 * 1024);
  if (!isPlainObject(body) || typeof body.device_id !== 'string' || !body.device_id) throw new ApiError(1003);
  if (body.mode !== 'merge' && body.mode !== 'overwrite') throw new ApiError(1003);
  const data = body.data;
  if (!isPlainObject(data)) throw new ApiError(1003);
  if (!isSupportedSchema(data.schema_version)) throw new ApiError(1007);

  // v1.2 导出里 learning_state 是按 bank_id 索引的对象映射，导入时展开为行数组
  const rowsOf = (t, raw) => {
    if (raw === undefined || raw === null) return [];
    if (t !== 'learning_state') return raw;
    if (Array.isArray(raw)) return raw;
    if (!isPlainObject(raw)) throw new ApiError(1003);
    const keys = Object.keys(raw);
    if (keys.length && keys.every(k => BANK_IDS.has(k) && isPlainObject(raw[k]))) {
      return keys.map(k => ({ ...raw[k], bank_id: raw[k].bank_id || k }));
    }
    return [raw];
  };

  const entities = ['answer_records', 'wrong_pool', 'checkins', 'mock_exams', 'learning_state'];
  const byEntity = {};
  const events = [];
  for (const t of entities) {
    const arr = rowsOf(t, data[t]);
    if (!Array.isArray(arr)) throw new ApiError(1003);
    byEntity[t] = arr;
    for (const row of arr) {
      if (!isPlainObject(row)) throw new ApiError(1003);
      events.push({ entity: t, key: row[TABLES[t].pk], op: 'put', data: row });
    }
  }
  validateEventShapes(events);

  if (body.mode === 'merge') {
    const { applied, skipped } = await applyEvents(env, body.device_id, events);
    return ok({ added: applied, skipped, state: guardState(await readState(env)) });
  }

  // overwrite：同 batch 内先清空 6 表再逐条写入，任一步失败整体回滚
  const writes = ['answer_records', 'wrong_pool', 'checkins', 'mock_exams', 'learning_state', 'sync_meta']
    .map(t => env.DB.prepare(`DELETE FROM ${t}`));
  for (const t of entities) {
    for (const row of byEntity[t]) {
      const cfg = TABLES[t];
      const key = String(row[cfg.pk] ?? '');
      checkBank(t, cfg, key, { entity: t, key, op: 'put', data: row });
      writes.push(stmt(env, t, normalizeRow(t, row, key, body.device_id, cfg), cfg, 'replace'));
    }
  }
  writes.push(metaStmt(env, body.device_id, data.exported_at, true));
  await env.DB.batch(writes);
  return ok({ added: events.length, skipped: 0, state: guardState(await readState(env)) });
}

async function handleApi(request, env, url) {
  const p = url.pathname, m = request.method;
  try {
    if (m === 'GET' && p === '/api/health') return await apiHealth(env);
    if (m === 'POST' && p === '/api/auth') return await apiAuth(request, env);

    const auth = request.headers.get('Authorization') || '';
    const mm = /^Bearer\s+(\S+)$/i.exec(auth);
    if (!mm || !(await verifyToken(mm[1], env.ACCESS_CODE))) throw new ApiError(1002);

    if (m === 'GET' && p === '/api/state') return ok(guardState(await readState(env)));
    if (m === 'POST' && p === '/api/sync') return await apiSync(request, env);
    if (m === 'POST' && p === '/api/import') return await apiImport(request, env);
    throw new ApiError(1003);
  } catch (e) {
    return fail(e instanceof ApiError ? e.code : 1005);
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return handleApi(request, env, url);
    // 非 API 请求必须交给 Pages 的 ASSETS 绑定，漏掉这条首页与题库全部 500
    return env.ASSETS.fetch(request);
  }
};
