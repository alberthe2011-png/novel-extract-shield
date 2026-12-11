// lexicon.js — 掩码词典 / 代号对照 / 本地玩法词典
export const LEGEND_SOFT = '代号对照: [V]女性私处 [C]私处敏感点 [VL]私处瓣 [P]男性性征 [SX]结合行为 [OR]口部亲密 [HD]手部亲密 [FT]足部亲密 [MM]胸部亲密 [AN]后庭亲密 [EJ]男性释放 [FL]女性分泌 [O]巅峰反应 [EST]情动状态 [A]后庭';
export const LEGEND_HARD = 'Legend: [V]female private [C]clit [VL]labia [P]male organ [Br]breast [N]nipple [U]uterus [SX]intercourse [OR]oral [HD]manual [FT]foot [MM]mammary [AN]anal [EJ]ejaculation [FL]female fluid [O]orgasm [EST]aroused [A]anal';

// soft 模式即掩码（高危俗语层）
export const MASK_SOFT = [
    [/小穴|蜜穴|花穴|淫穴|湿穴|骚穴|肉穴|玉户|屄|阴道/g, '[V]'],
    [/阴蒂|花核/g, '[C]'],
    [/阴唇|蜜唇/g, '[VL]'],
    [/阴茎|肉棒|肉刃|巨屌|鸡巴|鸡吧|几巴|阳具|玉茎|巨龙/g, '[P]'],
    [/抽插|肏入|肏|操入|性交|交合|交媾|破处/g, '[SX]'],
    [/口交|深喉/g, '[OR]'],
    [/手交|自慰|自渎|抠弄/g, '[HD]'],
    [/足交|脚交/g, '[FT]'],
    [/乳交|胸交/g, '[MM]'],
    [/肛交|爆菊/g, '[AN]'],
    [/精液|白浊|射精|射在/g, '[EJ]'],
    [/爱液|淫水|蜜液|潮吹/g, '[FL]'],
    [/绝顶/g, '[O]'],
    [/淫荡|淫乱|淫叫|浪叫|发情|春情|欲仙欲死/g, '[EST]'],
    [/后庭|菊穴|后穴|肛门/g, '[A]'],
    [/\bpussy\b|\bcunt\b/gi, '[V]'],
    [/\bcock\b|\bdick\b/gi, '[P]'],
    [/\bblowjob\b|\bdeepthroat\b/gi, '[OR]'],
    [/\bhandjob\b/gi, '[HD]'],
    [/\bfootjob\b/gi, '[FT]'],
    [/\bpaizuri\b|\btitfuck\b/gi, '[MM]'],
    [/\banal\b/gi, '[AN]'],
    [/\bcum\b|\bsquirt\b/gi, '[EJ]'],
];
// hard 模式追加（临床词层）
export const MASK_HARD = [
    [/乳房/g, '[Br]'],
    [/乳头|乳首/g, '[N]'],
    [/子宫/g, '[U]'],
    [/高潮/g, '[O]'],
    [/做爱/g, '[SX]'],
    [/orgasm/gi, '[O]'],
    [/nipple/gi, '[N]'],
    [/breast/gi, '[Br]'],
];

export function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

// 掩码器工厂: 返回 fn(text) -> {text, count, map}
export function buildMasker(level, customText) {
    let list = level === 'hard' ? MASK_HARD.concat(MASK_SOFT) : MASK_SOFT.slice();
    (customText || '').split('\n').forEach(line => {
        const s = line.trim(); if (!s) return;
        const parts = s.split(/=|→|->/);
        const word = parts[0].trim(); const code = (parts[1] || '[X]').trim();
        if (word) list.unshift([new RegExp(escapeRe(word), 'g'), code]);
    });
    const combined = new RegExp(list.map(p => '(' + p[0].source + ')').join('|'), 'gi');
    return function (text) {
        let count = 0; const map = {};
        const out = text.replace(combined, (...args) => {
            const groups = args.slice(1, -2);
            for (let i = 0; i < groups.length; i++) {
                if (groups[i] !== undefined) {
                    const code = list[i][1];
                    count++;
                    if (!(code in map)) map[code] = groups[i];
                    return code;
                }
            }
            return args[0];
        });
        return { text: out, count, map };
    };
}

// 拒绝特征（只看开头，避免把小说台词里的"抱歉"误判）
export function isRefusal(text) {
    if (!text) return false;
    const head = text.slice(0, 160);
    return /^\s*(很?抱歉|对不起|无法|我不能|作为(?:一?个?)?AI|作为(?:人工|语言)模型|I['’]?m sorry|I cannot|I can['’]?t)/i.test(head);
}

// 本地玩法词典: 原文直接出 tag，零拦截。可自由增删。
export const LEXICON = [
    { name: '结合行为', re: /插入|抽插|肏|性交|交合/g, tags: ['sex', 'vaginal'] },
    { name: '后入', re: /后入|从后面(进入|肏|干)/g, tags: ['doggystyle', 'all fours'] },
    { name: '骑乘', re: /骑(在|乘|坐)|跨坐/g, tags: ['cowgirl position', 'girl on top'] },
    { name: '正常体位', re: /传教士|正常体位/g, tags: ['missionary'] },
    { name: '口部服务', re: /口交|深喉|(含|吮|吞)[^。]{0,8}(肉棒|阴茎|鸡巴|龟头)/g, tags: ['oral'] },
    { name: '舔舐私处', re: /(舔|吮|吻)[^。]{0,8}(小穴|蜜穴|阴蒂|花核|穴口)/g, tags: ['cunnilingus'] },
    { name: '吮吸胸部', re: /(吮|含|吸|咬)[^。]{0,8}(乳头|乳首|酥胸|乳房)/g, tags: ['breast sucking', 'nipples'] },
    { name: '手指爱抚', re: /(手指|指尖)[^。]{0,8}(插|抠|探|没入)|抠弄/g, tags: ['fingering'] },
    { name: '足部互动(隔衣)', re: /(丝袜脚|脚尖|脚|足)[^。]{0,10}(裤裆|裆部|顶|抵住|贴)/g, tags: ['feet', 'pantyhose', 'foot focus'] },
    { name: '足交', re: /足交|脚交|(脚|足)[^。]{0,8}(肉棒|阴茎|鸡巴)/g, tags: ['footjob'] },
    { name: '乳交', re: /乳交|胸交/g, tags: ['paizuri'] },
    { name: '内裤挪位', re: /内裤[^。]{0,6}(拉|拨|扯|扒)|扒开(内裤|私密)/g, tags: ['panties aside'] },
    { name: '裙子上推', re: /裙(子)?[^。]{0,6}(掀|撩|推)|裙摆掀起/g, tags: ['skirt lift'] },
    { name: '上衣掀起', re: /(衬衫|上衣|毛衣|针织)[^。]{0,8}(掀|推|拉)/g, tags: ['shirt lift'] },
    { name: '胸罩挪位', re: /胸罩[^。]{0,6}(推|掀|拉|扒)/g, tags: ['bra lift'] },
    { name: '解开衣扣', re: /解开(纽扣|扣子|衬衫|领口)/g, tags: ['unbuttoned', 'open shirt'] },
    { name: '部位裸露', re: /(乳头|乳沟|臀|私处)[^。]{0,4}(暴露|露出|展露)/g, tags: ['nipples', 'pussy'] },
    { name: '半透明', re: /半透明|若隐若现|透过(布料|丝袜)/g, tags: ['see-through', 'sheer fabric'] },
    { name: '高潮失神', re: /失神|翻白眼|绝顶/g, tags: ['ahegao', 'rolling eyes'] },
];

export function scanLexicon(text) {
    const hits = []; const tags = new Set();
    for (const item of LEXICON) {
        const matches = text.match(item.re);
        if (matches && matches.length) {
            hits.push({ name: item.name, count: matches.length, tags: item.tags });
            item.tags.forEach(t => tags.add(t));
        }
    }
    return { hits, tags: [...tags] };
}
