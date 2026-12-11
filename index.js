import { extension_settings } from '../../../extensions.js';
import { saveSettingsDebounced } from '../../../../script.js';
import { LEGEND_SOFT, LEGEND_HARD, buildMasker, isRefusal, scanLexicon } from './lexicon.js';

const MODULE = 'nes_shield';
const ext = (extension_settings[MODULE] ??= { enabled: true, level: 'soft', custom: '' });
const state = { hits: {}, blocks: 0, retries: 0, refusals: 0, maps: [] };

const MARKERS_CHUNK = ['你是小说解析引擎', '【片段开始】'];
const MARKERS_CTX = ['【玩法专项解析】', '【组装世界书】', '以下是同一部小说', '来自同一部小说'];
const PLACEHOLDER = '[NSFW场景·触发平台限制·此块已跳过]';
const origFetch = window.fetch;

function isGenUrl(url) { return typeof url === 'string' && url.includes('/api/backends/') && url.includes('/generate'); }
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
        } catch { /* 非JSON行忽略 */ }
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
const placeholderSSE = () => 'data: ' + JSON.stringify({ choices: [{ delta: { content: PLACEHOLDER } }] }) + '\n\ndata: [DONE]\n\n';

async function shieldedFetch(input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!ext.enabled || !init || typeof init.body !== 'string') return origFetch.call(this, input, init);
    if (!isGenUrl(url)) return origFetch.call(this, input, init);
    const rawBody = init.body;
    const isChunk = MARKERS_CHUNK.some(m => rawBody.includes(m));
    const isCtx = MARKERS_CTX.some(m => rawBody.includes(m));
    if (!isChunk && !isCtx) return origFetch.call(this, input, init);
    let body;
    try { body = JSON.parse(rawBody); } catch { return origFetch.call(this, input, init); }
    const p = processBody(body, isChunk, ext.level);
    if (p.originalSeg) {
        state.blocks++;
        state.maps.push(p.map); if (state.maps.length > 200) state.maps.shift();
        scanLexicon(p.originalSeg).hits.forEach(h => {
            const rec = state.hits[h.name] ??= { count: 0, tags: h.tags.join(', ') };
            rec.count += h.count;
        });
        setStatus(`#${state.blocks} 掩码${p.maskCount}处 (${ext.level})`);
    }
    init.body = JSON.stringify(body);
    let resp = await origFetch.call(this, url, init);
    const ct = resp.headers.get('content-type') || '';
    if (ct.includes('text/event-stream')) {
        const raw = await resp.text();
        const out = sseText(raw);
        if (isChunk && isRefusal(out) && ext.level === 'soft' && p.originalSeg) {
            state.retries++;
            reapplyHard(body, p.originalSeg);
            init.body = JSON.stringify(body);
            setStatus('块被拒 → hard 升级重试中…');
            const resp2 = await origFetch.call(this, url, init);
            const raw2 = await resp2.text();
            if (isRefusal(sseText(raw2))) { state.refusals++; setStatus('hard 仍被拒 → 已占位跳过'); return sseResponse(placeholderSSE()); }
            return sseResponse(raw2);
        }
        return sseResponse(raw);
    }
    const jsonRaw = await resp.text();
    let json; try { json = JSON.parse(jsonRaw); } catch { return jsonResponse(jsonRaw, resp); }
    const out = jsonText(json);
    if (isChunk && isRefusal(out) && ext.level === 'soft' && p.originalSeg) {
        state.retries++;
        reapplyHard(body, p.originalSeg);
        init.body = JSON.stringify(body);
        const resp2 = await origFetch.call(this, url, init);
        const raw2 = await resp2.text();
        let json2; try { json2 = JSON.parse(raw2); } catch { return jsonResponse(raw2, resp2); }
        if (isRefusal(jsonText(json2))) { state.refusals++; setJSONText(json2, PLACEHOLDER); }
        return jsonResponse(JSON.stringify(json2), resp2);
    }
    return jsonResponse(JSON.stringify(json), resp);
}

const TEMPLATE = `
<div id="nesContainer" class="nes-container">
  <div class="inline-drawer">
    <div class="inline-drawer-toggle inline-drawer-header">
      <b>小说解析护盾 (Mask & Lexicon)</b>
      <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
    </div>
    <div class="inline-drawer-content">
      <label>护盾开关 <input id="nes_enabled" type="checkbox" ${ext.enabled ? 'checked' : ''}></label>
      <label>掩码模式
        <select id="nes_level">
          <option value="soft">soft(默认)</option>
          <option value="hard">hard(全部临床词也掩)</option>
          <option value="off">off(仅旁听统计)</option>
        </select>
      </label>
      <label>自定义掩码词(每行一条: 词=代号)</label>
      <textarea id="nes_custom" class="text_pole textarea_compact" rows="3">${ext.custom}</textarea>
      <div class="nes-buttons">
        <button id="nes_export" class="menu_button">导出玩法图鉴(JSON)</button>
        <button id="nes_copy" class="menu_button">复制图鉴文本</button>
        <button id="nes_clear" class="menu_button">清空统计</button>
      </div>
      <div id="nes_stats" class="ne-status">统计就绪</div>
    </div>
  </div>
</div>`;

function setStatus(msg) { jQuery('#nes_stats').text(msg); }
function statsText() {
    const lines = Object.entries(state.hits).map(([n, r]) => `${n}×${r.count}`).join(' | ');
    return `块:${state.blocks} 重试:${state.retries} 拒绝:${state.refusals}\n词条命中: ${lines || '暂无'}`;
}
function refreshStats() { setStatus(statsText()); saveSettingsDebounced(); }

jQuery(() => {
    if (window.__nesPatched) return;
    window.__nesPatched = true;
    window.fetch = shieldedFetch;
    jQuery('#extensions_settings').append(TEMPLATE);
    jQuery('#nes_enabled').on('change', function () { ext.enabled = this.checked; saveSettingsDebounced(); });
    jQuery('#nes_level').on('change', function () { ext.level = this.value; saveSettingsDebounced(); });
    jQuery('#nes_custom').on('input', function () { ext.custom = this.value; saveSettingsDebounced(); });
    jQuery('#nes_export').on('click', () => {
        const content = `【E5+ 玩法图鉴(本地词典·零拦截)】\n` + Object.entries(state.hits).map(([n, r]) => `${n} | ${r.count}次 | tag: ${r.tags}`).join('\n');
        const entry = { uid: 0, key: ['玩法图鉴'], keysecondary: [], comment: 'E5+ 玩法图鉴(本地词典)', content, constant: true, selective: false, order: 160, position: 1, disable: false, probability: 100, useProbability: true, depth: 4 };
        const blob = new Blob([JSON.stringify({ entries: { '0': entry } }, null, 4)], { type: 'application/json' });
        const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = '玩法图鉴.json'; a.click();
    });
    jQuery('#nes_copy').on('click', () => {
        const content = Object.entries(state.hits).map(([n, r]) => `${n} | ${r.count}次 | tag: ${r.tags}`).join('\n');
        navigator.clipboard.writeText(content || '暂无数据');
    });
    jQuery('#nes_clear').on('click', () => { state.hits = {}; state.blocks = 0; state.retries = 0; state.refusals = 0; refreshStats(); });
    refreshStats();
});
