import { extension_settings } from '../../../extensions.js';
import { saveSettingsDebounced } from '../../../../script.js';
import { LEGEND_SOFT, LEGEND_HARD, buildMasker, isRefusal, scanLexicon } from './lexicon.js';

const MODULE = 'nes_shield';
const ext = (extension_settings[MODULE] ??= { enabled: true, level: 'soft', custom: '', keepRecords: 300, records: [] });
ext.records ??= []; ext.keepRecords ??= 300;
const state = { hits: {}, blocks: 0, retries: 0, refusals: 0, maps: [], records: ext.records };

const MARKERS_CHUNK = ['你是小说解析引擎', '【片段开始】'];
const PLACEHOLDER = '[NSFW场景·触发平台限制·此块已跳过]';
const origFetch = window.fetch;
const TYPE_LABEL = { chunk: '块', merge: '合并', playbook: '图鉴', assembly: '组装' };
const STATUS_MARK = { 'ok': '✓', 'refused→hard重试': '⟳', 'refused→占位跳过': '✗', 'refused(硬模式·未重试)': '✗' };

function isGenUrl(url) { return typeof url === 'string' && url.includes('/api/backends/') && url.includes('/generate'); }
function classify(raw) {
    if (raw.includes('你是小说解析引擎') || raw.includes('【片段开始】')) return 'chunk';
    if (raw.includes('【玩法专项解析】')) return 'playbook';
    if (raw.includes('【组装世界书】')) return 'assembly';
    if (raw.includes('来自同一部小说') || raw.includes('以下是同一部小说')) return 'merge';
    return null;
}
function chunkIdx(raw) { const m = raw.match(/第(\d+)\/(\d+)个片段/); return m ? m[1] + '/' + m[2] : ''; }
function collectTargets(body) {
    const t = [];
    if (Array.isArray(body.messages)) body.messages.forEach(m => { if (typeof m.content === 'string') t.push({ role: m.role, get: () => m.content, set: v => { m.content = v; } }); });
    if (typeof body.prompt === 'string') t.push({ role: 'user', get: () => body.prompt, set: v => { body.prompt = v; } });
    return t;
}
function sseText(raw) {
    let out = '';
    raw.split('\n').forEach(line => {
        const s = line.trim();
        if (!s.startsWith('data:')) return;
        const p = s.slice(5).trim();
        if (!p || p === '[DONE]') return;
        try {
            const j = JSON.parse(p); const c = j.choices && j.choices[0]; if (!c) return;
            if (c.delta && typeof c.delta.content === 'string') out += c.delta.content;
            else if (typeof c.text === 'string') out += c.text;
            else if (c.message && typeof c.message.content === 'string') out += c.message.content;
        } catch { }
    });
    return out;
}
const sseResponse = (raw, status = 200) => new Response(raw, { status, headers: { 'Content-Type': 'text/event-stream' } });
const jsonResponse = (raw, resp) => new Response(raw, { status: resp.status, headers: { 'Content-Type': 'application/json' } });
function jsonText(json) {
    const c = json.choices && json.choices[0]; if (!c) return '';
    if (c.message && typeof c.message.content === 'string') return c.message.content;
    return typeof c.text === 'string' ? c.text : '';
}
function setJSONText(json, val) {
    const c = json.choices && json.choices[0]; if (!c) return;
    if (c.message) c.message.content = val; else if ('text' in c) c.text = val;
}
const placeholderSSE = () => 'data: ' + JSON.stringify({ choices: [{ delta: { content: PLACEHOLDER } }] }) + '\n\ndata: [DONE]\n\n';

function processBody(body, isChunk, level) {
    const masker = buildMasker(level, ext.custom);
    const legend = level === 'hard' ? LEGEND_HARD : LEGEND_SOFT;
    const targets = collectTargets(body);
    let originalSeg = null, maskCount = 0, map = null;
    if (isChunk) {
        for (const t of targets) {
            const mm = t.get().match(/【片段开始】([\s\S]*?)【片段结束】/);
            if (!mm) continue;
            originalSeg = mm[1];
            const r = masker(originalSeg);
            maskCount = r.count; map = r.map;
            t.set(t.get().replace(/【片段开始】[\s\S]*?【片段结束】/, '【片段开始】\n' + r.text + '\n【片段结束】'));
            t.set(legend + '\n\n' + t.get());
            break;
        }
    } else {
        const users = targets.filter(t => t.role === 'user');
        const last = users[users.length - 1];
        if (last && !last.get().includes('[V]女性私处') && !last.get().includes('female private')) last.set(legend + '\n\n' + last.get());
    }
    return { originalSeg, maskCount, map };
}
function reapplyHard(body, originalSeg) {
    const r = buildMasker('hard', ext.custom)(originalSeg);
    const t = collectTargets(body).find(t => t.get().includes('【片段开始】'));
    if (t) {
        t.set(t.get().replace(/【片段开始】[\s\S]*?【片段结束】/, '【片段开始】\n' + r.text + '\n【片段结束】'));
        t.set(t.get().replace(LEGEND_SOFT, LEGEND_HARD));
    }
}

function record(r) {
    r.ts = new Date().toTimeString().slice(0, 8);
    state.records.push(r);
    while (state.records.length > ext.keepRecords) state.records.shift();
    saveSettingsDebounced();
    renderLog();
}
function renderLog() {
    const el = document.querySelector('#nes_log'); if (!el) return;
    el.textContent = state.records.slice(-16).reverse().map(r =>
        `[${r.ts}] ${TYPE_LABEL[r.type] || r.type}${r.idx ? '#' + r.idx : ''} ${STATUS_MARK[r.status] || '·'}${r.status} 掩${r.maskCount} ${r.outLen}字`
    ).join('\n');
}
function refreshStats() {
    const el = document.querySelector('#nes_stats'); if (!el) return;
    const lines = Object.entries(state.hits).map(([n, r]) => `${n}×${r.count}`).join(' | ');
    el.textContent = `块:${state.blocks} 重试:${state.retries} 拒绝:${state.refusals}\n词条命中: ${lines || '暂无'}`;
}
function setStatus(msg) { const el = document.querySelector('#nes_msg'); if (el) el.textContent = msg; }

async function shieldedFetch(input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!ext.enabled || !init || typeof init.body !== 'string') return origFetch.call(this, input, init);
    if (!isGenUrl(url)) return origFetch.call(this, input, init);
    const rawBody = init.body;
    const type = classify(rawBody);
    if (!type) return origFetch.call(this, input, init);
    let body;
    try { body = JSON.parse(rawBody); } catch { return origFetch.call(this, input, init); }
    const idx = type === 'chunk' ? chunkIdx(rawBody) : '';
    const p = processBody(body, type === 'chunk', ext.level);
    if (p.originalSeg) {
        state.blocks++;
        state.maps.push(p.map); if (state.maps.length > 200) state.maps.shift();
        scanLexicon(p.originalSeg).hits.forEach(h => {
            const rec = state.hits[h.name] ??= { count: 0, tags: h.tags.join(', ') };
            rec.count += h.count;
        });
    }
    init.body = JSON.stringify(body);
    let status = 'ok', levelUsed = ext.level, output = '';
    try {
        let resp = await origFetch.call(this, url, init);
        const ct = resp.headers.get('content-type') || '';
        if (ct.includes('text/event-stream')) {
            const raw = await resp.text();
            let out = sseText(raw);
            if (type === 'chunk' && isRefusal(out) && ext.level === 'soft' && p.originalSeg) {
                state.retries++; status = 'refused→hard重试'; levelUsed = 'hard';
                reapplyHard(body, p.originalSeg);
                init.body = JSON.stringify(body);
                setStatus(`块#${idx || '?'} 被拒 → hard 升级重试中…`);
                const resp2 = await origFetch.call(this, url, init);
                const raw2 = await resp2.text();
                const out2 = sseText(raw2);
                if (isRefusal(out2)) { state.refusals++; status = 'refused→占位跳过'; output = PLACEHOLDER; record({ type, idx, status, levelUsed, maskCount: p.maskCount, outLen: output.length, output }); return sseResponse(placeholderSSE()); }
                output = out2;
                record({ type, idx, status, levelUsed, maskCount: p.maskCount, outLen: output.length, output });
                return sseResponse(raw2);
            }
            if (type === 'chunk' && isRefusal(out)) { status = 'refused(硬模式·未重试)'; state.refusals++; }
            output = out;
            record({ type, idx, status, levelUsed, maskCount: p.maskCount, outLen: output.length, output });
            return sseResponse(raw);
        }
        const jsonRaw = await resp.text();
        let json; try { json = JSON.parse(jsonRaw); } catch {
            record({ type, idx, status: 'error(非JSON响应)', levelUsed, maskCount: p.maskCount, outLen: jsonRaw.length, output: '' });
            return jsonResponse(jsonRaw, resp);
        }
        let out = jsonText(json);
        if (type === 'chunk' && isRefusal(out) && ext.level === 'soft' && p.originalSeg) {
            state.retries++; status = 'refused→hard重试'; levelUsed = 'hard';
            reapplyHard(body, p.originalSeg);
            init.body = JSON.stringify(body);
            const resp2 = await origFetch.call(this, url, init);
            const raw2 = await resp2.text();
            let json2; try { json2 = JSON.parse(raw2); } catch {
                record({ type, idx, status: 'error(重试非JSON)', levelUsed, maskCount: p.maskCount, outLen: raw2.length, output: '' });
                return jsonResponse(raw2, resp2);
            }
            const out2 = jsonText(json2);
            if (isRefusal(out2)) {
                state.refusals++; status = 'refused→占位跳过'; setJSONText(json2, PLACEHOLDER); output = PLACEHOLDER;
                record({ type, idx, status, levelUsed, maskCount: p.maskCount, outLen: output.length, output });
                return jsonResponse(JSON.stringify(json2), resp2);
            }
            output = out2;
            record({ type, idx, status, levelUsed, maskCount: p.maskCount, outLen: output.length, output });
            return jsonResponse(JSON.stringify(json2), resp2);
        }
        if (type === 'chunk' && isRefusal(out)) { status = 'refused(硬模式·未重试)'; state.refusals++; }
        output = out;
        record({ type, idx, status, levelUsed, maskCount: p.maskCount, outLen: output.length, output });
        refreshStats();
        setStatus(`${TYPE_LABEL[type]}${idx ? '#' + idx : ''} ${STATUS_MARK[status] || ''}${status} (${output.length}字)`);
        return jsonResponse(JSON.stringify(json), resp);
    } catch (e) {
        record({ type, idx, status: 'error: ' + e.message, levelUsed, maskCount: p.maskCount, outLen: 0, output: '' });
        throw e;
    }
}

const TEMPLATE = `
<div id="nesContainer" class="nes-container">
  <div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
      <b>小说解析护盾 v1.1 (Mask · Lexicon · Monitor)</b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
      <label>护盾开关 <input id="nes_enabled" type="checkbox" ${ext.enabled ? 'checked' : ''}></label>
      <label>掩码模式
        <select id="nes_level">
          <option value="soft">soft(默认)</option>
          <option value="hard">hard</option>
          <option value="off">off(仅监工)</option>
        </select>
      </label>
      <label>自定义掩码词(每行: 词=代号)</label>
      <textarea id="nes_custom" class="text_pole textarea_compact" rows="3">${ext.custom}</textarea>
      <div id="nes_msg" class="ne-status"></div>
      <div id="nes_stats" class="ne-status"></div>
      <label>流水线日志(最近16条, 新的在上)</label>
      <div id="nes_log" class="ne-status ne-log"></div>
      <div class="nes-buttons">
        <button id="nes_export" class="menu_button">导出玩法图鉴(JSON)</button>
        <button id="nes_copy" class="menu_button">复制图鉴文本</button>
        <button id="nes_dljson" class="menu_button">下载全部记录(JSON)</button>
        <button id="nes_dlchunks" class="menu_button">下载逐块合集(TXT)</button>
      </div>
      <div class="nes-buttons">
        <button id="nes_dlarch" class="menu_button">下载最新档案</button>
        <button id="nes_dlplay" class="menu_button">下载最新图鉴</button>
        <button id="nes_dlasm" class="menu_button">下载最新条目</button>
        <button id="nes_clear" class="menu_button">清空统计与记录</button>
      </div>
    </div>
  </div>
</div>`;

function dl(name, content) {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
}
const lastOf = t => [...state.records].reverse().find(r => r.type === t && r.output);

jQuery(() => {
    if (window.__nesPatched) return;
    window.__nesPatched = true;
    window.fetch = shieldedFetch;
    jQuery('#extensions_settings').append(TEMPLATE);
    renderLog(); refreshStats();
    jQuery('#nes_enabled').on('change', function () { ext.enabled = this.checked; saveSettingsDebounced(); });
    jQuery('#nes_level').on('change', function () { ext.level = this.value; saveSettingsDebounced(); });
    jQuery('#nes_custom').on('input', function () { ext.custom = this.value; saveSettingsDebounced(); });
    jQuery('#nes_export').on('click', () => {
        const content = `【E5+ 玩法图鉴(本地词典·零拦截)】\n` + Object.entries(state.hits).map(([n, r]) => `${n} | ${r.count}次 | tag: ${r.tags}`).join('\n');
        const entry = { uid: 0, key: ['玩法图鉴'], keysecondary: [], comment: 'E5+ 玩法图鉴(本地词典)', content, constant: true, selective: false, order: 160, position: 1, disable: false, probability: 100, useProbability: true, depth: 4 };
        dl('玩法图鉴.json', JSON.stringify({ entries: { '0': entry } }, null, 4));
    });
    jQuery('#nes_copy').on('click', () => {
        const content = Object.entries(state.hits).map(([n, r]) => `${n} | ${r.count}次 | tag: ${r.tags}`).join('\n');
        navigator.clipboard.writeText(content || '暂无数据');
    });
    jQuery('#nes_dljson').on('click', () => dl(`解析记录_${Date.now()}.json`, JSON.stringify(state.records, null, 2)));
    jQuery('#nes_dlchunks').on('click', () => {
        const chunks = state.records.filter(r => r.type === 'chunk');
        const txt = chunks.map(r => `===== 块#${r.idx || '?'} [${r.status}] 掩码${r.maskCount} =====\n${r.output || '(空)'}`).join('\n\n');
        dl(`逐块合集_${chunks.length}块.txt`, txt || '暂无块记录');
    });
    jQuery('#nes_dlarch').on('click', () => { const r = lastOf('merge'); dl('解析档案.txt', r ? r.output : '暂无'); });
    jQuery('#nes_dlplay').on('click', () => { const r = lastOf('playbook'); dl('玩法图鉴.txt', r ? r.output : '暂无'); });
    jQuery('#nes_dlasm').on('click', () => { const r = lastOf('assembly'); dl('世界书条目.txt', r ? r.output : '暂无'); });
    jQuery('#nes_clear').on('click', () => { state.hits = {}; state.blocks = 0; state.retries = 0; state.refusals = 0; state.records = []; ext.records = state.records; saveSettingsDebounced(); renderLog(); refreshStats(); });
    refreshStats();
});
