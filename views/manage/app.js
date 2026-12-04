// 文枢管理视图：配置草稿、预设编辑、调试台与运行记录。
// 已保存配置与草稿分开存放；所有写入以后端返回为准。
import { hydrate } from './icons.js';
import {
  $, $$, busy, button, chip, closeSheet, confirmAction, countUp, el, fieldError, iconButton,
  openSheet, reducedMotion, segments, sheetOpen, switchControl, toast, withTopline,
} from './ui.js';

const bridge = window.AstrBotPluginView;
const clone = (value) => structuredClone(value);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const state = {
  saved: null,
  draft: null,
  revision: '',
  resources: { providers: [], personas: [], knowledge_bases: [] },
  records: [],
  recordsLoaded: false,
  view: 'presets',
  selected: null, // 草稿中的预设对象
  recordId: '',
  test: { running: false, jobId: '', stages: [], result: null, error: '', mode: '' },
};

// ── 字段定义：与 _conf_schema.json 的 options / labels 一致 ──
const ENUMS = {
  search_mode: [['required', '必须搜索'], ['auto', '模型按需'], ['off', '关闭搜索']],
  search_source: [['host', '继承当前会话的宿主配置'], ['independent', '文枢独立配置']],
  search_provider: [['tavily', 'Tavily'], ['bocha', '博查 Bocha'], ['brave', 'Brave'], ['firecrawl', 'Firecrawl'],
    ['baidu_ai_search', '百度 AI 搜索'], ['exa', 'Exa'], ['anysearch', 'AnySearch'], ['deepseek', 'DeepSeek Search'], ['serpapi', 'SerpApi（Google）']],
  failure_policy: [['stop', '提示失败并结束'], ['grounded', '使用可靠资料降级'], ['passthrough', '交回普通聊天']],
  persona_mode: [['current', '继承当前人格'], ['specified', '使用指定人格'], ['none', '不加载人格']],
  group_scope: [['wake', '跟随宿主唤醒规则'], ['all', '监听所有群消息']],
  mode: [['generate', '检索并生成'], ['direct', '直接发送固定文案'], ['detect_only', '判定意图后发送固定文案']],
};
const independent = (cfg) => cfg.search_source === 'independent';
const FIELDS = {
  enabled: { label: '启用文枢', type: 'switch', help: '关闭后所有预设都不触发，普通聊天不受影响。' },
  detect_provider: { label: '意图检测模型', type: 'provider', help: '只接收当前消息、近期历史和候选预设的意图说明，返回简短 JSON。' },
  generate_provider: { label: '检索与写作模型', type: 'provider', help: '拟定检索词并撰写正文；支持工具调用时可在写作中补充检索。' },
  search_mode: { label: '联网搜索模式', type: 'select', help: '必须搜索：程序先检索再写作；模型按需：模型自主调用；关闭：不提供搜索工具。' },
  search_source: { label: '搜索配置来源', type: 'select', help: '继承时沿用会话有效配置中的搜索开关、服务商与凭证；独立时使用下方服务商与 API Key。' },
  search_provider: { label: '搜索服务商', type: 'select', show: independent },
  search_api_key: { label: '搜索 API Key', type: 'password', show: independent, help: '只用于当前服务商的搜索请求，不发送给模型；切换服务商时请填写对应凭证。' },
  persona_mode: { label: '写作人格', type: 'select', help: '人格只约束身份与口吻，篇幅和结构以预设为准。' },
  persona_id: { label: '指定人格', type: 'persona', show: (cfg) => cfg.persona_mode === 'specified' },
  kb_ids: { label: '知识库', type: 'kb', help: '不选表示不检索知识库；导入与索引仍在 AstrBot 知识库页面。' },
  group_scope: { label: '群聊检测范围', type: 'select', help: '监听所有群消息时，每条命中规则的消息都可能调用检测模型。' },
  include_history: { label: '携带历史消息', type: 'switch', help: '同时控制检测与写作模型；关闭后不读取近期聊天，调试台手工历史也不发送。' },
  history_messages: { label: '历史消息条数', type: 'number', min: 0, max: 50, unit: '条', show: (cfg) => cfg.include_history, help: '消息不足时只携带实际可用条数。' },
  history_chars: { label: '历史字符上限', type: 'number', min: 0, max: 30000, unit: '字', show: (cfg) => cfg.include_history },
  failure_policy: { label: '失败策略', type: 'select', help: '交回普通聊天可能调用主模型；已发送受理回执时改为提示失败。' },
  ack_text: { label: '受理回执', type: 'text', max: 200, placeholder: '留空关闭，例如：收到，正在查资料撰写…', help: '检索生成预设确认匹配后先发送这句话，再开始检索与撰写。' },
  max_concurrency: { label: '全局并发上限', type: 'number', min: 1, max: 16, unit: '个', help: '超出时新请求提示繁忙，不排队。' },
  max_tool_calls: { label: '每任务工具调用上限', type: 'number', min: 1, max: 30, unit: '次', help: '按实际调用次数计算，含程序预检索。' },
  task_timeout: { label: '任务总时限', type: 'number', min: 15, max: 600, unit: '秒', help: '超时按失败策略处理。' },
  record_limit: { label: '摘要保留条数', type: 'number', min: 0, max: 1000, unit: '条', help: '0 表示不保留新摘要；摘要不含聊天与正文。' },
};
const GROUPS = [
  { id: 'model', title: '模型', keys: ['enabled', 'detect_provider', 'generate_provider'] },
  { id: 'search', title: '联网搜索', keys: ['search_mode', 'search_source', 'search_provider', 'search_api_key'] },
  { id: 'persona', title: '人格与知识库', keys: ['persona_mode', 'persona_id', 'kb_ids'] },
  { id: 'history', title: '触发与历史', keys: ['group_scope', 'include_history', 'history_messages', 'history_chars'] },
  { id: 'limits', title: '反馈与限额', keys: ['failure_policy', 'ack_text', 'max_concurrency', 'max_tool_calls', 'task_timeout', 'record_limit'] },
];
const OVERRIDES = ['detect_provider', 'generate_provider', 'search_mode', 'search_source', 'failure_policy', 'persona_mode', 'persona_id', 'kb_ids', 'group_scope'];
const PRESET_LABELS = {
  id: 'ID', name: '名称', description: '说明', enabled: '启用', detect_intent: '意图判定', priority: '优先级', mode: '执行模式',
  reply: '固定文案', keywords: '关键词', patterns: '正则', intent: '意图说明', retrieval_hint: '检索范围', prompt: '生成要求',
  example: '范文', opening: '固定开头', paragraphs: '段落数', overrides: '覆盖',
};
const STATUS = {
  success: ['成功', 'ok'], degraded: ['降级完成', 'warn'], failed: ['失败', 'bad'], passthrough: ['交回普通聊天', 'plain'],
  no_match: ['意图不匹配', 'plain'], send_unknown: ['发送结果未知', 'warn'], cancelled: ['已取消', 'plain'], matched: ['意图匹配', 'ok'],
};
const requiresDetection = (preset) => preset.mode !== 'direct' && preset.detect_intent !== false;
const optionsFor = (key) => {
  if (ENUMS[key]) return ENUMS[key];
  if (key.endsWith('_provider')) return [['', '请选择模型'], ...state.resources.providers.map((p) => [p.id, p.model ? `${p.id} · ${p.model}` : p.id])];
  if (key === 'persona_id') return [['', '请选择人格'], ...state.resources.personas.map((p) => [p.id, p.name])];
  return null;
};
function display(key, value) {
  if (key === 'search_api_key') return value ? '已填写' : '未填写';
  if (key === 'kb_ids') {
    if (!value?.length) return '不检索知识库';
    const names = new Map(state.resources.knowledge_bases.map((kb) => [kb.id, kb.name]));
    return value.map((id) => names.get(id) || id).join('、');
  }
  if (typeof value === 'boolean') return value ? '开启' : '关闭';
  const option = optionsFor(key)?.find(([id]) => id === value);
  if (option) return option[0] === '' ? '未选择' : option[1];
  if (value === '' || value === undefined) return '未设置';
  return `${value}${FIELDS[key]?.unit || ''}`;
}

// ── 草稿与差异 ──
function diffs() {
  if (!state.draft) return [];
  const out = [];
  for (const key of Object.keys(FIELDS)) {
    if (!same(state.saved[key], state.draft[key])) {
      out.push({ scope: 'global', key, name: FIELDS[key].label, from: display(key, state.saved[key]), to: display(key, state.draft[key]) });
    }
  }
  const saved = new Map(state.saved.presets.map((p) => [p.id, p]));
  const ids = new Set(state.draft.presets.map((p) => p.id));
  for (const preset of state.draft.presets) {
    const old = saved.get(preset.id);
    if (!old) out.push({ scope: 'presets', name: `新增预设「${preset.name}」`, to: preset.enabled ? '启用' : '未启用' });
    else if (!same(old, preset)) {
      const fields = Object.keys(PRESET_LABELS).filter((key) => !same(old[key], preset[key])).map((key) => PRESET_LABELS[key]);
      out.push({ scope: 'presets', name: `预设「${preset.name}」`, to: fields.join('、') || '字段' });
    }
  }
  for (const preset of state.saved.presets) {
    if (!ids.has(preset.id)) out.push({ scope: 'presets', name: `删除预设「${preset.name}」`, from: preset.name });
  }
  const order = (list) => list.map((p) => p.id).filter((id) => saved.has(id) && ids.has(id)).join();
  if (order(state.saved.presets) !== order(state.draft.presets)) out.push({ scope: 'presets', name: '预设顺序', to: '已调整' });
  return out;
}
const isModified = (preset) => {
  const old = state.saved.presets.find((p) => p.id === preset.id);
  return !old || !same(old, preset);
};

/** 草稿变化后的轻量刷新：徽标、悬浮胶囊、差异列表与“已修改”标记，不重建表单。 */
function refreshDirty() {
  const list = diffs();
  for (const scope of ['presets', 'global']) {
    const badge = $(`#island [data-view="${scope}"] .badge`);
    const count = list.filter((item) => item.scope === scope).length;
    badge.hidden = !count;
    badge.textContent = String(count);
  }
  const pill = $('#fab-pill');
  const dirty = list.length > 0;
  if (dirty !== !pill.hidden) {
    pill.hidden = !dirty;
    $('#fab').hidden = dirty;
    if (dirty) { closeMenu(); requestAnimationFrame(() => pill.classList.add('on')); } else pill.classList.remove('on');
  }
  $('#dirty-count').textContent = `${list.length} 项未保存`;
  if (!dirty) $('#save-error').hidden = true;
  for (const row of $$('#global-form .form-row[data-key]')) {
    row.classList.toggle('changed', !same(state.saved[row.dataset.key], state.draft[row.dataset.key]));
  }
  for (const anchor of $$('#anchors [data-group]')) {
    const group = GROUPS.find((g) => g.id === anchor.dataset.group);
    anchor.querySelector('.mod').hidden = !group.keys.some((key) => !same(state.saved[key], state.draft[key]));
  }
  for (const row of $$('#preset-list [data-uid]')) {
    const preset = state.draft.presets.find((p) => uid(p) === row.dataset.uid);
    if (preset) row.querySelector('.modified').hidden = !isModified(preset);
  }
  renderDiffSide(list);
}

const uids = new WeakMap();
let uidSeed = 0;
function uid(preset) {
  if (!uids.has(preset)) uids.set(preset, `p${++uidSeed}`);
  return uids.get(preset);
}

// ── 通用表单控件 ──
function control(key, value, onChange, meta = FIELDS[key] || {}) {
  const type = meta.type || (optionsFor(key) ? 'select' : 'text');
  if (type === 'switch') return switchControl(value, meta.label, onChange);
  if (type === 'kb') return kbControl(value, onChange);
  if (['select', 'provider', 'persona'].includes(type)) {
    const select = el('select', { class: 'input', 'aria-label': meta.label });
    const options = [...optionsFor(key)];
    if (value && !options.some(([id]) => id === value)) options.push([value, `${value}（当前不可用）`]);
    for (const [id, name] of options) select.append(el('option', { value: id, text: name, selected: id === value }));
    select.addEventListener('change', () => onChange(select.value));
    return select;
  }
  if (type === 'number') {
    const input = el('input', { class: 'input num', type: 'number', min: meta.min, max: meta.max, step: 1, value, 'aria-label': meta.label });
    const wrapRow = el('div', { class: 'seg-input' });
    const bar = () => segments(24, Math.round((Math.max(0, Number(input.value) - meta.min) / (meta.max - meta.min)) * 24));
    let segBar = bar();
    input.addEventListener('input', () => {
      const number = Number(input.value);
      if (!Number.isInteger(number) || number < meta.min || number > meta.max) {
        fieldError(input, `请输入 ${meta.min}～${meta.max} 的整数`);
      }
      onChange(input.value === '' ? input.value : number);
      const next = bar(); segBar.replaceWith(next); segBar = next;
    });
    wrapRow.append(el('div', { class: 'num-row' }, input, el('span', { class: 'muted', text: meta.unit || '' })), segBar);
    return wrapRow;
  }
  const input = el('input', {
    class: 'input', type: type === 'password' ? 'password' : 'text', value: value ?? '', maxlength: meta.max,
    placeholder: meta.placeholder, autocomplete: 'off', 'aria-label': meta.label,
  });
  input.addEventListener('input', () => onChange(input.value));
  return input;
}
function kbControl(value, onChange) {
  const box = el('div', { class: 'checklist', role: 'group', 'aria-label': '知识库' });
  const selected = new Set(value);
  const options = [...state.resources.knowledge_bases.map((kb) => [kb.id, kb.name])];
  for (const id of value) if (!options.some(([known]) => known === id)) options.push([id, `${id}（当前不可用）`]);
  if (!options.length) box.append(el('p', { class: 'help', text: '未发现知识库。可在 AstrBot 知识库页面创建后点“刷新模型与人格”。' }));
  for (const [id, name] of options) {
    const input = el('input', { type: 'checkbox', checked: selected.has(id) });
    input.addEventListener('change', () => {
      if (input.checked) selected.add(id); else selected.delete(id);
      onChange(options.map(([key]) => key).filter((key) => selected.has(key)));
    });
    box.append(el('label', { class: 'check' }, input, el('span', { text: name })));
  }
  return box;
}
function field(label, input, help) {
  const wrap = el('div', { class: 'field' }, el('span', { class: 'field-label', text: label }), input);
  if (help) wrap.append(el('p', { class: 'help', text: help }));
  return wrap;
}
function area(label, value, onInput, { rows = 4, help = '', mono = false, placeholder = '' } = {}) {
  const input = el('textarea', { class: `input${mono ? ' mono-input' : ''}`, rows, placeholder, 'aria-label': label });
  input.value = value;
  input.addEventListener('input', () => onInput(input.value));
  return field(label, input, help);
}
function flash(row) {
  if (reducedMotion() || !row) return;
  row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
  setTimeout(() => row.classList.remove('flash'), 320);
}

// ── 悬浮岛与模块切换 ──
function movePill(instant = false) {
  const active = $('#island button.on');
  const pill = $('#island .pill');
  if (!active) return;
  if (instant) pill.style.transition = 'none';
  pill.style.width = `${active.offsetWidth}px`;
  pill.style.transform = `translateX(${active.offsetLeft}px)`;
  if (instant) requestAnimationFrame(() => { pill.style.transition = ''; });
}
function showView(view) {
  state.view = view;
  for (const tab of $$('#island button')) {
    const on = tab.dataset.view === view;
    tab.classList.toggle('on', on);
    if (on) tab.setAttribute('aria-current', 'page'); else tab.removeAttribute('aria-current');
  }
  for (const section of $$('.view')) section.classList.toggle('on', section.id === `view-${view}`);
  movePill();
  if (view === 'global') renderGlobal();
  if (view === 'test') { renderTestSide(); updateTestHints(); }
  if (view === 'records' && !state.recordsLoaded) loadRecords();
}
for (const tab of $$('#island button')) tab.addEventListener('click', () => showView(tab.dataset.view));
window.addEventListener('resize', () => movePill(true));

function setWide(name, wide) {
  const layout = $(`[data-layout="${name}"]`);
  layout.classList.toggle('wide', wide && innerWidth > 1100);
}
const isWide = (name) => $(`[data-layout="${name}"]`).classList.contains('wide');
function sideHead(name, { label, expandable, onFull }) {
  const head = el('div', { class: 'side-head' }, label ? chip(label) : null, el('span', { class: 'grow' }));
  if (expandable && innerWidth > 1100) {
    const wide = isWide(name);
    head.append(iconButton(wide ? '收窄面板' : '加宽面板', wide ? 'right' : 'left', () => {
      setWide(name, !wide);
      rerenderSide(name);
    }));
    head.lastChild.setAttribute('aria-pressed', String(wide));
  }
  if (onFull) head.append(iconButton('全屏查看', 'maximize', onFull));
  return head;
}
function rerenderSide(name) {
  if (name === 'presets') renderPresetSide();
  if (name === 'test') renderTestSide();
  if (name === 'records') renderRecordSide();
}
function animateSide(node) {
  node.classList.remove('swap'); void node.offsetWidth; node.classList.add('swap');
}

// ── 预设列表 ──
function renderList() {
  const query = $('#filter').value.trim().toLowerCase();
  const list = $('#preset-list');
  const rows = state.draft.presets.filter((p) => `${p.name} ${p.id} ${p.description}`.toLowerCase().includes(query));
  const enabled = state.draft.presets.filter((p) => p.enabled).length;
  $('#preset-count').textContent = `${state.draft.presets.length} 份预设 · ${enabled} 份启用`;
  list.replaceChildren();
  if (!state.draft.presets.length) {
    list.append(el('div', { class: 'empty' }, el('strong', { text: '还没有预设' }),
      el('p', { text: '新建一份预设，或载入示例后按需修改。示例默认不启用。' }),
      el('div', { class: 'empty-actions' }, button('载入示例', loadExamples, 'btn-ghost', 'download'), button('新建预设', addPreset, 'btn-primary', 'plus'))));
    return;
  }
  if (!rows.length) { list.append(el('div', { class: 'empty' }, el('p', { text: '没有符合条件的预设，换个关键词试试。' }))); return; }
  rows.forEach((preset, index) => {
    const selected = preset === state.selected;
    const rules = preset.keywords.length + preset.patterns.length;
    const row = el('div', { class: `row${selected ? ' sel' : ''}`, role: 'listitem', dataset: { uid: uid(preset) } });
    row.style.setProperty('--k', Math.min(index, 12));
    const main = el('button', { type: 'button', class: 'row-main', 'aria-pressed': String(selected) },
      el('span', { class: 'row-title' }, el('strong', { text: preset.name || '未命名预设' }), el('span', { class: 'chip warn modified', text: '已修改', hidden: !isModified(preset) })),
      el('span', { class: 'row-sub', text: preset.description || '尚未填写说明' }),
      el('span', { class: 'row-meta' },
        chip(display('mode', preset.mode || 'generate')),
        el('span', { class: 'col-opt', text: rules ? `${rules} 条规则` : '无触发规则' }),
        el('span', { class: 'col-opt', text: `优先级 ${preset.priority}` })));
    main.addEventListener('click', () => selectPreset(preset));
    const toggle = switchControl(preset.enabled, `启用预设「${preset.name}」`, (value) => setEnabled(preset, value));
    toggle.dataset.enable = uid(preset);
    row.append(main, toggle);
    list.append(row);
  });
}
function setEnabled(preset, value) {
  preset.enabled = value;
  for (const node of $$(`[data-enable="${uid(preset)}"]`)) node.set(value);
  $('#preset-count').textContent = `${state.draft.presets.length} 份预设 · ${state.draft.presets.filter((p) => p.enabled).length} 份启用`;
  refreshDirty();
}
function selectPreset(preset) {
  state.selected = preset;
  for (const row of $$('#preset-list .row')) {
    const on = row.dataset.uid === uid(preset);
    row.classList.toggle('sel', on);
    row.querySelector('.row-main').setAttribute('aria-pressed', String(on));
  }
  renderPresetSide();
}
function newId() {
  const used = new Set(state.draft.presets.map((p) => p.id));
  let id;
  do id = `preset-${Math.random().toString(16).slice(2, 8)}`; while (used.has(id));
  return id;
}
function addPreset() {
  const preset = {
    __template_key: 'preset', id: newId(), name: '新预设', description: '', enabled: false, detect_intent: true, priority: 0,
    mode: 'generate', reply: '', keywords: [], patterns: [], intent: '', retrieval_hint: '', prompt: '', example: '',
    opening: '', paragraphs: 0, overrides: {},
  };
  state.draft.presets.push(preset);
  showView('presets');
  state.selected = preset;
  renderList(); renderPresetSide(); refreshDirty();
  $('#preset-side input')?.focus();
}
async function loadExamples(event) {
  const trigger = event?.currentTarget?.classList?.contains('btn') ? event.currentTarget : $('#examples');
  const examples = await busy(trigger, '读取中', () => bridge.apiGet('examples')).catch((error) => { toast(error.message, { tone: 'bad' }); });
  if (!examples) return;
  const notes = (examples.notes || []).join('\n');
  if (!await confirmAction(`载入 ${examples.presets.length} 份示例`, `${notes}\n\n示例以未启用状态加入草稿，已有预设不会被覆盖。`, `加入 ${examples.presets.length} 份示例`)) return;
  for (const example of examples.presets) {
    const preset = clone(example);
    preset.id = newId();
    preset.enabled = false;
    state.draft.presets.push(preset);
  }
  showView('presets');
  state.selected = state.draft.presets.at(-1);
  renderList(); renderPresetSide(); refreshDirty();
  toast(`已加入 ${examples.presets.length} 份示例，保存后生效`);
}
function movePreset(preset, delta) {
  const list = state.draft.presets;
  const index = list.indexOf(preset);
  const target = index + delta;
  if (target < 0 || target >= list.length) return;
  [list[index], list[target]] = [list[target], list[index]];
  renderList(); refreshDirty();
}
function removePreset(preset) {
  const list = state.draft.presets;
  const index = list.indexOf(preset);
  const row = $(`#preset-list [data-uid="${uid(preset)}"]`);
  const finish = () => {
    list.splice(list.indexOf(preset), 1);
    if (state.selected === preset) { state.selected = null; setWide('presets', false); }
    renderList(); renderPresetSide(); refreshDirty();
    toast(`已从草稿删除「${preset.name}」`, {
      undo: () => {
        list.splice(Math.min(index, list.length), 0, preset);
        state.selected = preset;
        renderList(); renderPresetSide(); refreshDirty();
      },
    });
  };
  if (row && !reducedMotion()) { row.classList.add('leaving'); setTimeout(finish, 200); } else finish();
}
function duplicatePreset(preset) {
  const copy = clone(preset);
  copy.id = newId();
  copy.name = `${preset.name} · 副本`;
  copy.enabled = false;
  state.draft.presets.splice(state.draft.presets.indexOf(preset) + 1, 0, copy);
  state.selected = copy;
  renderList(); renderPresetSide(); refreshDirty();
  toast('已复制为未启用的副本');
}

// ── 预设详情（右侧卡片 / 全屏） ──
function renderPresetSide() {
  const side = $('#preset-side');
  side.replaceChildren();
  const preset = state.selected;
  if (!preset || !state.draft.presets.includes(preset)) {
    state.selected = null;
    setWide('presets', false);
    side.append(presetOverview());
  } else {
    side.append(sideHead('presets', {
      label: preset.id,
      expandable: true,
      onFull: () => openSheet(`编辑预设 · ${preset.name}`, (body) => body.append(presetEditor(preset, true)), renderPresetSide),
    }), presetEditor(preset, false));
  }
  hydrate(side);
  animateSide(side);
}
function presetOverview() {
  const presets = state.draft.presets;
  const count = (fn) => presets.filter(fn).length;
  return el('div', { class: 'side-body' },
    el('h3', { text: '预设概览' }),
    el('p', { class: 'muted', text: '点击列表中的预设进行编辑。生成要求和范文较长时，可加宽或全屏编辑。' }),
    el('dl', { class: 'kv' },
      el('dt', { text: '已启用' }), el('dd', { text: `${count((p) => p.enabled)} / ${presets.length} 份` }),
      el('dt', { text: '检索生成' }), el('dd', { text: `${count((p) => p.mode === 'generate')} 份` }),
      el('dt', { text: '固定文案' }), el('dd', { text: `${count((p) => p.mode !== 'generate')} 份` }),
      el('dt', { text: '检测模型' }), el('dd', { text: display('detect_provider', state.draft.detect_provider) }),
      el('dt', { text: '写作模型' }), el('dd', { text: display('generate_provider', state.draft.generate_provider) })),
    el('div', { class: 'divider' }),
    el('p', { class: 'help', text: '同一预设内关键词与正则任一命中即成为候选；多个候选只做一次意图检测，按优先级和列表顺序选出一份。' }));
}
function presetEditor(preset, full) {
  const root = el('div', { class: `editor${full ? ' editor-full' : ''}` });
  const rerender = () => {
    if (!full) return renderPresetSide();
    const body = $('#sheet-body');
    body.replaceChildren(presetEditor(preset, true));
    hydrate(body);
  };
  const changed = () => refreshDirty();
  const lines = (value) => value.split('\n').map((line) => line.trim()).filter(Boolean);
  const updateRow = () => { renderList(); changed(); };

  const nameInput = el('input', { class: 'input', value: preset.name, maxlength: 200, 'aria-label': '预设名称' });
  nameInput.addEventListener('input', () => { preset.name = nameInput.value; updateRow(); });
  const idInput = el('input', { class: 'input mono-input', value: preset.id, maxlength: 80, 'aria-label': '稳定 ID' });
  idInput.addEventListener('input', () => {
    const value = idInput.value.trim();
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(value)) return fieldError(idInput, '只能使用字母、数字、下划线或连字符');
    if (state.draft.presets.some((p) => p !== preset && p.id === value)) return fieldError(idInput, '该 ID 已被其他预设使用');
    fieldError(idInput, '');
    preset.id = value;
    updateRow();
  });
  const enabled = switchControl(preset.enabled, '启用这份预设', (value) => setEnabled(preset, value));
  enabled.dataset.enable = uid(preset);
  const priority = el('input', { class: 'input num', type: 'number', step: 1, value: preset.priority, 'aria-label': '优先级' });
  priority.addEventListener('input', () => {
    const value = Number(priority.value);
    if (!Number.isInteger(value)) return fieldError(priority, '优先级必须是整数');
    preset.priority = value;
    updateRow();
  });
  const mode = control('mode', preset.mode || 'generate', (value) => { preset.mode = value; updateRow(); rerender(); }, { label: '执行模式', type: 'select' });

  const basic = el('section', { class: 'editor-section' },
    el('h4', { text: '基本信息' }),
    el('div', { class: 'grid-2' }, field('预设名称', nameInput), field('稳定 ID', idInput, '用于识别预设，名称可随时修改。')),
    el('div', { class: 'grid-2' }, field('执行模式', mode), field('优先级', priority, '越大越优先，同级按列表顺序。')),
    el('div', { class: 'switch-field' }, el('span', { text: '启用这份预设' }), enabled),
    area('说明', preset.description, (value) => { preset.description = value; updateRow(); }, { rows: 2 }));

  const detects = requiresDetection(preset);
  const detectSwitch = switchControl(detects, '意图判定', (value) => { preset.detect_intent = value; changed(); rerender(); });
  if (preset.mode === 'direct') detectSwitch.disabled = true;
  const trigger = el('section', { class: 'editor-section' },
    el('h4', { text: '触发与意图' }),
    area('关键词（每行一个）', preset.keywords.join('\n'), (value) => { preset.keywords = lines(value); updateRow(); },
      { rows: 2, help: '同一预设内关键词与正则任一命中即进入候选。' }),
    area('正则表达式（每行一条）', preset.patterns.join('\n'), (value) => { preset.patterns = lines(value); updateRow(); },
      { rows: 3, mono: true, help: '直接输入实际正则，不自动去转义；单条匹配预算 15 ms。' }),
    el('div', { class: 'switch-field' }, el('span', { text: '意图判定' }), detectSwitch),
    el('p', { class: 'help', text: preset.mode === 'direct' ? '直接发送模式始终跳过意图判定。' : '关闭后不调用检测模型，规则命中即进入下一步；原有意图说明保留。' }));
  if (detects) {
    trigger.append(area('意图判定说明', preset.intent, (value) => { preset.intent = value; changed(); },
      { rows: 4, help: '只发给检测模型：写清何时执行、何时不执行。' }));
  }

  let writing;
  if ((preset.mode || 'generate') === 'generate') {
    const opening = el('input', { class: 'input', value: preset.opening, 'aria-label': '固定开头' });
    opening.addEventListener('input', () => { preset.opening = opening.value; changed(); });
    const paragraphs = el('input', { class: 'input num', type: 'number', min: 0, max: 30, step: 1, value: preset.paragraphs, 'aria-label': '正文段落数' });
    paragraphs.addEventListener('input', () => {
      const value = Number(paragraphs.value);
      if (!Number.isInteger(value) || value < 0 || value > 30) return fieldError(paragraphs, '请输入 0～30 的整数');
      preset.paragraphs = value; changed();
    });
    writing = el('section', { class: 'editor-section' },
      el('h4', { text: '写作要求' }),
      area('检索范围与消歧约束', preset.retrieval_hint || '', (value) => { preset.retrieval_hint = value; changed(); },
        { rows: 3, help: '写明对象所属项目、别名与排除范围，例如：滔博指英雄联盟 LPL 的 TES，排除运动零售公司。' }),
      area('生成要求', preset.prompt, (value) => { preset.prompt = value; changed(); }, { rows: full ? 14 : 8 }),
      area('完整范文', preset.example, (value) => { preset.example = value; changed(); },
        { rows: full ? 18 : 10, help: '范文只决定文风与结构，事实另行检索核实。' }),
      el('div', { class: 'grid-2' }, field('固定开头', opening, '留空不检查。'), field('正文段落数', paragraphs, '0 不检查；按空行计段。')));
  } else {
    writing = el('section', { class: 'editor-section' },
      el('h4', { text: '固定文案' }),
      area('固定文案（原样发送）', preset.reply || '', (value) => { preset.reply = value; changed(); },
        { rows: full ? 16 : 10, help: '不搜索、不调用生成模型、不替换变量，最多 30000 字。切换模式会保留原有生成要求与范文。' }));
  }

  const overrideBox = el('section', { class: 'editor-section' },
    el('h4', { text: '单独设置' }),
    el('p', { class: 'help', text: '未开启的项目继承全局设置；开启知识库但不选择任何库表示明确关闭。' }));
  const available = preset.mode === 'direct' ? ['failure_policy', 'group_scope']
    : preset.mode === 'detect_only' ? ['detect_provider', 'failure_policy', 'group_scope'] : OVERRIDES;
  for (const key of available.filter((k) => k !== 'detect_provider' || detects)) {
    const on = Object.hasOwn(preset.overrides, key);
    const row = el('div', { class: `override${on ? ' on' : ''}` });
    const toggle = switchControl(on, `单独设置${FIELDS[key].label}`, (value) => {
      if (value) preset.overrides[key] = clone(state.draft[key]); else delete preset.overrides[key];
      changed(); rerender();
    });
    row.append(el('div', { class: 'switch-field' }, el('span', { text: FIELDS[key].label }), toggle));
    if (on) row.append(control(key, preset.overrides[key], (value) => { preset.overrides[key] = value; changed(); }));
    else row.append(el('p', { class: 'help', text: `继承：${display(key, state.draft[key])}` }));
    overrideBox.append(row);
  }

  const index = state.draft.presets.indexOf(preset);
  const actions = el('div', { class: 'editor-actions' },
    button('复制', () => duplicatePreset(preset), 'btn-ghost btn-sm', 'copy'),
    button('上移', () => movePreset(preset, -1), 'btn-ghost btn-sm', 'up'),
    button('下移', () => movePreset(preset, 1), 'btn-ghost btn-sm', 'down'),
    el('span', { class: 'grow' }),
    button('删除预设', () => { if (full) closeSheet(); removePreset(preset); }, 'btn-danger btn-sm', 'trash'));
  actions.children[1].disabled = index <= 0;
  actions.children[2].disabled = index >= state.draft.presets.length - 1;

  if (full) root.append(el('div', { class: 'editor-col' }, basic, trigger, overrideBox, actions), el('div', { class: 'editor-col' }, writing));
  else root.append(basic, trigger, writing, overrideBox, actions);
  return root;
}

// ── 全局设置 ──
function renderGlobal() {
  const anchors = $('#anchors');
  anchors.replaceChildren(...GROUPS.map((group) => {
    const link = el('a', { href: `#group-${group.id}`, dataset: { group: group.id } }, el('span', { text: group.title }), el('span', { class: 'mod', hidden: true }));
    link.addEventListener('click', (event) => {
      event.preventDefault();
      $(`#group-${group.id}`).scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'start' });
      for (const node of $$('a', anchors)) node.classList.toggle('on', node === link);
    });
    return link;
  }));
  anchors.firstChild.classList.add('on');
  const form = $('#global-form');
  form.replaceChildren();
  for (const group of GROUPS) {
    const section = el('section', { class: 'form-group', id: `group-${group.id}` }, el('h3', { text: group.title }));
    for (const key of group.keys) {
      const meta = FIELDS[key];
      if (meta.show && !meta.show(state.draft)) continue;
      const input = control(key, state.draft[key], (value) => {
        state.draft[key] = value;
        flash(row);
        refreshDirty();
        if (['search_source', 'persona_mode', 'include_history'].includes(key)) { renderGlobal(); updateTestHints(); }
      });
      const row = el('div', { class: 'form-row', dataset: { key } },
        el('div', { class: 'lbl' }, el('strong', { text: meta.label })),
        el('div', { class: 'ctl' }, input, meta.help ? el('p', { class: 'help', text: meta.help }) : null));
      section.append(row);
    }
    form.append(section);
  }
  refreshDirty();
}
function renderDiffSide(list = diffs()) {
  const side = $('#diff-side');
  if (!side) return;
  side.replaceChildren();
  if (!list.length) {
    side.append(el('div', { class: 'side-body' },
      el('h3', { text: '没有未保存的改动' }),
      el('p', { class: 'muted', text: '修改任意设置或预设后，这里列出全部改动；用右下角按钮保存或放弃。聊天始终使用已保存的配置。' }),
      el('dl', { class: 'kv' },
        el('dt', { text: '可用模型' }), el('dd', { text: `${state.resources.providers.length} 个` }),
        el('dt', { text: '人格' }), el('dd', { text: `${state.resources.personas.length} 个` }),
        el('dt', { text: '知识库' }), el('dd', { text: `${state.resources.knowledge_bases.length} 个` }))));
    return;
  }
  const items = el('ul', { class: 'diff' });
  for (const item of list) {
    const li = el('li', {}, el('span', { class: 'name', text: item.name }));
    if (item.from) li.append(el('span', { class: 'from', text: item.from }));
    if (item.to) li.append(el('span', { class: 'to', text: item.to }));
    items.append(li);
  }
  side.append(el('div', { class: 'side-body' }, el('h3', { text: `${list.length} 项未保存` }), items));
}

// ── 保存与放弃 ──
async function save() {
  const node = $('#save');
  if (node.disabled) return;
  const error = $('#save-error');
  error.hidden = true;
  node.disabled = true;
  const original = [...node.childNodes];
  node.replaceChildren(el('span', { class: 'spin', 'aria-hidden': 'true' }), document.createTextNode('保存中'));
  try {
    const result = await withTopline(() => bridge.apiPost('settings', { config: clone(state.draft), revision: state.revision }));
    node.replaceChildren(document.createTextNode('已保存'));
    $('#fab-pill').classList.add('done');
    await new Promise((resolve) => setTimeout(resolve, 600));
    applyConfig(result);
    toast('配置已保存，后续任务使用新配置');
  } catch (err) {
    const reason = err.message || '保存失败，请稍后重试';
    error.textContent = reason.includes('草稿') ? reason : `${reason}；草稿已保留。`;
    error.hidden = false;
  } finally {
    node.replaceChildren(...original);
    node.disabled = false;
    $('#fab-pill').classList.remove('done');
  }
}
function applyConfig(result) {
  const selectedId = state.selected?.id;
  state.saved = clone(result.config);
  state.draft = clone(result.config);
  state.revision = result.revision;
  state.selected = state.draft.presets.find((p) => p.id === selectedId) || null;
  renderAll();
}
async function discard() {
  const count = diffs().length;
  if (!await confirmAction('放弃修改', `将丢弃 ${count} 项未保存的改动，恢复到最近保存的配置。`, `放弃 ${count} 项改动`, { danger: true })) return;
  applyConfig({ config: state.saved, revision: state.revision });
  toast('已恢复到最近保存的配置');
}
$('#save').addEventListener('click', save);
$('#discard').addEventListener('click', discard);

// ── 调试台 ──
function updateTestHints() {
  if (!state.draft) return;
  const on = state.draft.include_history !== false;
  $('#test-history').disabled = !on;
  $('#history-hint').textContent = on
    ? `最多 ${state.draft.history_messages} 条，格式：[{"sender":"用户ID","text":"消息"}]。不会读取真实聊天。`
    : '“携带历史消息”已关闭：这里的内容保留，但不会发送给模型。';
  if (!$('#test-umo').value.trim() || independent(state.draft)) {
    $('#test-profile').textContent = independent(state.draft)
      ? `默认搜索：文枢独立配置 · ${display('search_provider', state.draft.search_provider)}（预设可覆盖来源）`
      : '默认搜索：继承宿主；填写实际会话标识后显示该会话的搜索配置。';
  }
}
function testButtons(disabled) {
  for (const node of $$('[data-test]')) node.disabled = disabled;
}
async function runTest(mode, trigger) {
  if (state.test.running) return;
  const message = $('#test-message');
  if (!message.value.trim()) return fieldError(message, '请输入要模拟的用户消息');
  let history = [];
  if (state.draft.include_history !== false) {
    try {
      history = JSON.parse($('#test-history').value || '[]');
      if (!Array.isArray(history)) throw new Error();
    } catch {
      return fieldError($('#test-history'), '历史需为 JSON 数组，例如 [{"sender":"10001","text":"你好"}]');
    }
  }
  const paid = mode !== 'rules' && state.draft.presets.some((p) => p.enabled && (requiresDetection(p) || (mode === 'full' && p.mode === 'generate')));
  if (paid && !await confirmAction('确认模型调用费用', '将按当前草稿调用检测模型；完整试运行还可能调用写作模型与搜索服务。结果只在本页显示，不发送聊天。',
    mode === 'full' ? '开始完整试运行' : '开始检测意图')) return;
  const payload = {
    config: clone(state.draft), message: message.value, mode, confirm_cost: mode !== 'rules',
    is_group: $('#test-group').getAttribute('aria-checked') === 'true', awake: $('#test-awake').getAttribute('aria-checked') === 'true',
    sender: $('#test-sender').value, umo: $('#test-umo').value.trim(), history,
  };
  state.test = { running: true, jobId: '', stages: [], result: null, error: '', mode };
  testButtons(true);
  renderTestSide();
  const labels = { rules: '检查中', detect: '检测中', full: '运行中' };
  trigger.disabled = false;
  await busy(trigger, labels[mode], async () => {
    try {
      let result = await bridge.apiPost('test', payload);
      if (result.job_id) {
        state.test.jobId = result.job_id;
        renderTestSide();
        result = await pollJob(result.job_id);
      }
      state.test.result = result;
    } catch (error) {
      state.test.error = error.message || '试运行失败';
    }
  });
  state.test.running = false;
  testButtons(false);
  renderTestSide();
  if (state.test.error) toast(state.test.error, { tone: 'bad' });
  else toast(mode === 'rules' ? '规则检查完成' : '试运行完成，未保存配置、未发送聊天');
}
async function pollJob(id) {
  for (;;) {
    const job = await bridge.apiGet('test-result', { id });
    state.test.stages = job.stages || [];
    if (job.status === 'done') return job.result;
    if (job.status === 'failed' || job.status === 'cancelled') throw new Error(job.error || '试运行失败');
    renderTestStages();
    await new Promise((resolve) => setTimeout(resolve, 800));
  }
}
async function cancelTest(node) {
  if (!state.test.jobId) return;
  await busy(node, '取消中', () => bridge.apiPost('test-cancel', { id: state.test.jobId })).catch((error) => toast(error.message, { tone: 'bad' }));
}
function timeline(stages, running) {
  const list = el('ul', { class: 'timeline' });
  stages.forEach((stage, index) => {
    const failed = /失败|无效|未取得|未授权|不可用|没有可用/.test(stage);
    const now = running && index === stages.length - 1;
    list.append(el('li', { class: failed ? 'bad' : now ? 'now' : 'ok', text: stage }));
  });
  if (running && !stages.length) list.append(el('li', { class: 'now', text: '等待任务开始' }));
  return list;
}
function renderTestStages() {
  const holder = $('#test-side .stages');
  if (holder) holder.replaceChildren(timeline(state.test.stages, true));
}
function renderTestSide() {
  const side = $('#test-side');
  side.replaceChildren();
  const { running, result, error, mode } = state.test;
  const body = result?.body || '';
  const expandable = body.length > 600 || (result?.sources?.length || 0) > 3;
  if (!running && !result && !error) {
    setWide('test', false);
    side.append(el('div', { class: 'side-body' },
      el('h3', { text: '尚未执行' }),
      el('dl', { class: 'kv kv-wide' },
        el('dt', { text: '检查规则' }), el('dd', { text: '只匹配关键词与正则，不调用模型。' }),
        el('dt', { text: '检测意图' }), el('dd', { text: '调用检测模型，确认会选中哪份预设。' }),
        el('dt', { text: '完整试运行' }), el('dd', { text: '走完检索与写作，正文只在本页预览。' }))));
    return;
  }
  side.append(sideHead('test', {
    label: running ? '运行中' : '当前草稿',
    expandable: !running && expandable,
    onFull: !running && body ? () => openSheet('试运行结果', (sheet) => sheet.append(testResult(true))) : null,
  }));
  if (running) {
    const content = el('div', { class: 'side-body' }, el('h3', { text: mode === 'rules' ? '正在检查规则' : '正在执行' }),
      el('p', { class: 'muted', text: mode === 'full' ? '完整任务可能需要数分钟，可以离开本模块继续编辑。' : '请稍候。' }),
      el('div', { class: 'stages' }, timeline(state.test.stages, true)));
    if (state.test.jobId) {
      const cancel = button('取消试运行', (event) => cancelTest(event.currentTarget), 'btn-ghost btn-sm', 'stop');
      content.append(el('p', { class: 'help', text: '已发出的模型或搜索请求可能仍会计费。' }), cancel);
    }
    side.append(content);
  } else if (error) {
    side.append(el('div', { class: 'side-body' }, el('h3', { text: '试运行未完成' }), el('p', { class: 'error-text', text: error }),
      state.test.stages.length ? timeline(state.test.stages, false) : null));
  } else side.append(testResult(false));
  hydrate(side);
  animateSide(side);
}
function testResult(full) {
  const result = state.test.result;
  const status = result.status ? STATUS[result.status] || [result.status, 'plain'] : ['规则检查完成', 'plain'];
  const usage = result.usage ? formatUsage(result.usage, result.usage_complete) : '';
  const meta = el('dl', { class: 'kv' },
    el('dt', { text: '结果' }), el('dd', {}, chip(status[0], status[1])),
    el('dt', { text: '候选' }), el('dd', { text: result.candidates.map((p) => p.name).join('、') || '无规则命中' }));
  if (result.selected) meta.append(el('dt', { text: '选中' }), el('dd', { text: result.selected }));
  if (result.detect_provider) meta.append(el('dt', { text: '检测' }), el('dd', { text: result.detect_provider }));
  if (result.generate_provider) meta.append(el('dt', { text: '写作' }), el('dd', { text: result.generate_provider }));
  if (result.tool_calls !== undefined) meta.append(el('dt', { text: '工具调用' }), el('dd', { text: `${result.tool_calls} 次` }));
  if (usage) meta.append(el('dt', { text: '用量' }), el('dd', { text: usage }));
  const sources = el('div', { class: 'sources' });
  for (const source of result.sources || []) {
    let url;
    try { url = new URL(source.url); } catch { continue; }
    if (!['http:', 'https:'].includes(url.protocol)) continue;
    sources.append(el('a', { href: url.href, target: '_blank', rel: 'noopener noreferrer', text: source.title || url.hostname }));
  }
  const text = el('div', { class: 'body-text' });
  if (result.body) {
    text.append(el('pre', { class: 'output', text: result.body }),
      button('复制正文', async (event) => {
        await busy(event.currentTarget, '复制中', () => navigator.clipboard.writeText(result.body)).then(() => toast('正文已复制'), () => toast('复制失败，请手动选择文本', { tone: 'bad' }));
      }, 'btn-tonal btn-sm', 'copy'));
  } else if (result.decision) {
    text.append(el('p', { class: 'muted', text: result.decision.status === 'matched' ? `意图匹配${result.decision.topic ? `，主题：${result.decision.topic}` : ''}。` : '意图不匹配，聊天中会交回普通流程。' }));
  }
  const stages = result.stages?.length ? el('details', {}, el('summary', { text: `执行阶段 · ${result.stages.length} 步` }), timeline(result.stages, false)) : null;
  const sourceBlock = sources.childElementCount ? el('div', {}, el('p', { class: 'field-label', text: `来源 · ${sources.childElementCount} 个` }), sources) : null;
  if (full || isWide('test')) {
    return el('div', { class: 'side-body wide-cols' }, el('div', {}, meta, stages, sourceBlock), text);
  }
  return el('div', { class: 'side-body' }, meta, el('div', { class: 'divider' }), text, sourceBlock, stages);
}
function formatUsage(usage, complete) {
  const input = (usage.input_other || 0) + (usage.input_cached || 0);
  const cached = usage.input_cached ? `（缓存 ${usage.input_cached}）` : '';
  return `输入 ${input}${cached} · 输出 ${usage.output || 0} tokens${complete ? '' : '，部分调用未返回用量'}`;
}
for (const node of $$('[data-test]')) node.addEventListener('click', () => runTest(node.dataset.test, node));
for (const id of ['#test-group', '#test-awake']) {
  $(id).addEventListener('click', (event) => {
    const node = event.currentTarget;
    const next = node.getAttribute('aria-checked') !== 'true';
    node.setAttribute('aria-checked', String(next));
    node.classList.toggle('on', next);
  });
}
$('#test-umo').addEventListener('change', async () => {
  const umo = $('#test-umo').value.trim();
  if (!umo || independent(state.draft)) return updateTestHints();
  try {
    const result = await withTopline(() => bridge.apiGet('resources', { umo }));
    const search = result.search;
    $('#test-profile').textContent = `会话配置：${search.profile_id} · 搜索服务：${search.provider} · ${search.enabled ? '已启用（凭证与权限在运行时检查）' : '未启用'}`;
  } catch (error) {
    fieldError($('#test-umo'), error.message || '无法读取该会话的配置');
  }
});

// ── 运行记录 ──
async function loadRecords(trigger) {
  const work = async () => {
    try {
      state.records = (await bridge.apiGet('records')).items;
      state.recordsLoaded = true;
    } catch (error) {
      toast(`记录读取失败：${error.message}`, { tone: 'bad' });
    }
    renderRecords();
  };
  if (trigger) await busy(trigger, '刷新中', work); else await withTopline(work);
}
function filteredRecords() {
  const query = $('#record-filter').value.trim().toLowerCase();
  const status = $('#record-status').value;
  const source = $('#record-source').value;
  return state.records.filter((row) => (!status || row.status === status)
    && (!source || (source === 'test') === Boolean(row.test))
    && `${row.preset_name} ${row.preset_id}`.toLowerCase().includes(query));
}
function renderStats() {
  const rows = state.records;
  const done = rows.filter((r) => ['success', 'degraded'].includes(r.status)).length;
  const failed = rows.filter((r) => ['failed', 'send_unknown'].includes(r.status)).length;
  const avg = rows.length ? rows.reduce((sum, r) => sum + (r.duration_ms || 0), 0) / rows.length / 1000 : 0;
  const limit = state.saved?.record_limit || 0;
  const stat = (label, value, unit, format, bar) => {
    const number = el('span', { text: '0' });
    countUp(number, value, format);
    return el('div', { class: 'stat' }, el('div', { class: 'label', text: label }),
      el('div', { class: 'value' }, number, el('small', { text: unit })), bar || null);
  };
  $('#stats').replaceChildren(
    stat('已保留摘要', rows.length, limit ? `/ ${limit} 条` : '条', undefined, limit ? segments(20, Math.round((rows.length / limit) * 20), rows.length >= limit ? 'warn' : '') : null),
    stat('成功完成', done, '次', undefined, rows.length ? segments(20, Math.round((done / rows.length) * 20), 'ok') : null),
    stat('失败', failed, '次', undefined, rows.length ? segments(20, Math.round((failed / rows.length) * 20), 'danger') : null),
    stat('平均耗时', avg, '秒', (value) => value.toFixed(1)),
  );
}
function renderRecords() {
  renderStats();
  const list = $('#record-list');
  list.replaceChildren();
  const rows = filteredRecords();
  if (!state.records.length) list.append(el('div', { class: 'empty' }, el('p', { text: state.recordsLoaded ? '还没有运行记录。命中预设的聊天请求和页面试运行会留下摘要。' : '记录读取失败，可点击“刷新记录”重试。' })));
  else if (!rows.length) list.append(el('div', { class: 'empty' }, el('p', { text: '没有符合筛选条件的记录。' })));
  rows.forEach((row, index) => {
    const [label, tone] = STATUS[row.status] || [row.status, 'plain'];
    const item = el('button', { type: 'button', class: `row record-row${row.id === state.recordId ? ' sel' : ''}`, role: 'listitem', 'aria-pressed': String(row.id === state.recordId) },
      el('span', { class: 'row-title' }, el('strong', { text: row.preset_name || '意图检测' })),
      el('span', { class: 'row-meta' }, el('span', { class: 'mono', text: new Date(row.time).toLocaleString() }),
        el('span', { class: 'col-opt', text: row.test ? '页面试运行' : '聊天请求' }),
        el('span', { class: 'col-opt mono', text: `${(row.duration_ms / 1000).toFixed(1)} 秒` })),
      chip(label, tone));
    item.style.setProperty('--k', Math.min(index, 12));
    item.addEventListener('click', () => {
      state.recordId = row.id;
      for (const node of $$('#record-list .row')) { node.classList.toggle('sel', node === item); node.setAttribute('aria-pressed', String(node === item)); }
      renderRecordSide();
    });
    list.append(item);
  });
  renderRecordSide();
}
function renderRecordSide() {
  const side = $('#record-side');
  side.replaceChildren();
  const row = state.records.find((r) => r.id === state.recordId);
  if (!row) {
    side.append(el('div', { class: 'side-body' }, el('h3', { text: '记录说明' }),
      el('p', { class: 'muted', text: '点击一条记录查看详情。摘要只含耗时、模型、调用次数与失败原因，不含聊天内容、检索资料和正文。' }),
      el('p', { class: 'help', text: '“工具 0 次”且提示没有可用联网搜索工具，表示请求未获得搜索工具，而不是搜索服务调用失败。' })));
  } else {
    const [label, tone] = STATUS[row.status] || [row.status, 'plain'];
    side.append(sideHead('records', { label: row.test ? '页面试运行' : '聊天请求' }),
      el('div', { class: 'side-body' },
        el('h3', { text: row.preset_name || '意图检测' }),
        el('dl', { class: 'kv' },
          el('dt', { text: '结果' }), el('dd', {}, chip(label, tone)),
          el('dt', { text: '时间' }), el('dd', { class: 'mono', text: new Date(row.time).toLocaleString() }),
          el('dt', { text: '耗时' }), el('dd', { text: `${(row.duration_ms / 1000).toFixed(1)} 秒` }),
          el('dt', { text: '预设 ID' }), el('dd', { class: 'mono', text: row.preset_id || '—' }),
          el('dt', { text: '检测' }), el('dd', { text: row.detect_provider || '—' }),
          el('dt', { text: '写作' }), el('dd', { text: row.generate_provider || '—' }),
          el('dt', { text: '工具调用' }), el('dd', { text: `${row.tool_calls} 次，搜索成功 ${row.search_successes} 次，知识库 ${row.kb_successes ?? 0} 次` }),
          el('dt', { text: '用量' }), el('dd', { text: row.usage ? formatUsage(row.usage, row.usage_complete) : '供应商未返回' })),
        row.reason ? el('div', {}, el('div', { class: 'divider' }), el('p', { class: 'field-label', text: '原因' }), el('p', { class: 'error-text', text: row.reason })) : null));
  }
  hydrate(side);
  animateSide(side);
}
const recordStatus = $('#record-status');
recordStatus.append(el('option', { value: '', text: '全部结果' }));
for (const key of ['success', 'degraded', 'failed', 'passthrough', 'no_match', 'send_unknown', 'cancelled']) recordStatus.append(el('option', { value: key, text: STATUS[key][0] }));
for (const id of ['#record-filter', '#record-status', '#record-source']) $(id).addEventListener(id === '#record-filter' ? 'input' : 'change', renderRecords);
$('#load-records').addEventListener('click', (event) => loadRecords(event.currentTarget));

// ── 悬浮按钮快捷菜单 ──
const MENU = [
  ['新建预设', 'plus', () => addPreset()],
  ['载入示例', 'download', () => loadExamples()],
  ['刷新模型与人格', 'refresh', () => refreshResources()],
  ['重新读取配置', 'history', () => reload()],
];
function openMenu() {
  const menu = $('#fab-menu');
  menu.replaceChildren(...MENU.map(([label, iconName, action], index) => {
    const item = el('button', { type: 'button', role: 'menuitem', 'data-i': iconName, text: label, tabindex: '-1' });
    item.style.setProperty('--k', MENU.length - index);
    item.addEventListener('click', () => { closeMenu(); action(); });
    return item;
  }));
  menu.hidden = false;
  requestAnimationFrame(() => menu.classList.add('on'));
  $('#fab').setAttribute('aria-expanded', 'true');
  menu.firstChild.focus();
}
function closeMenu(focus = false) {
  const menu = $('#fab-menu');
  if (menu.hidden) return;
  menu.classList.remove('on');
  $('#fab').setAttribute('aria-expanded', 'false');
  setTimeout(() => { if (!menu.classList.contains('on')) menu.hidden = true; }, reducedMotion() ? 0 : 200);
  if (focus) $('#fab').focus();
}
$('#fab').addEventListener('click', () => ($('#fab').getAttribute('aria-expanded') === 'true' ? closeMenu() : openMenu()));
$('#fab-menu').addEventListener('keydown', (event) => {
  const items = $$('#fab-menu [role="menuitem"]');
  const index = items.indexOf(document.activeElement);
  if (event.key === 'Escape') { event.preventDefault(); closeMenu(true); }
  if (event.key === 'Tab') closeMenu(true);
  if (['ArrowDown', 'ArrowUp'].includes(event.key)) {
    event.preventDefault();
    items[(index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
  }
});
document.addEventListener('click', (event) => { if (!event.target.closest('.fab-wrap')) closeMenu(); });
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && sheetOpen()) closeSheet(); });

// ── 加载 ──
function renderAll() {
  renderList();
  renderPresetSide();
  if (state.view === 'global') renderGlobal();
  updateTestHints();
  refreshDirty();
  const count = state.draft.presets.filter((p) => p.enabled).length;
  $('#conn-dot').className = 'dot';
  $('#conn-text').textContent = state.draft.enabled ? `已连接 · ${count} 份预设启用` : '已连接 · 文枢总开关已关闭';
}
async function load() {
  const [settings, resources] = await Promise.all([bridge.apiGet('settings'), bridge.apiGet('resources')]);
  state.resources = resources;
  applyConfig(settings);
}
async function reload() {
  const count = diffs().length;
  if (count && !await confirmAction('重新读取配置', `当前有 ${count} 项未保存的改动，重新读取会丢弃它们。`, `丢弃 ${count} 项并重新读取`, { danger: true })) return;
  try {
    await withTopline(load);
    toast('已读取最新保存的配置');
  } catch (error) {
    toast(`读取失败：${error.message}`, { tone: 'bad' });
  }
}
async function refreshResources(trigger) {
  const work = async () => {
    state.resources = await bridge.apiGet('resources');
    renderPresetSide();
    if (state.view === 'global') renderGlobal(); else renderDiffSide();
    const count = state.resources.providers.length;
    if (count) toast(`已刷新：${count} 个模型、${state.resources.personas.length} 个人格，草稿保留`);
    else toast('未发现已加载的对话模型，请先在 AstrBot 配置并启用模型', { tone: 'bad' });
  };
  try {
    if (trigger) await busy(trigger, '刷新中', work); else await withTopline(work);
  } catch (error) {
    toast(`刷新失败：${error.message}`, { tone: 'bad' });
  }
}
$('#add').addEventListener('click', addPreset);
$('#examples').addEventListener('click', loadExamples);
$('#filter').addEventListener('input', renderList);
$('#reload').addEventListener('click', reload);
$('#refresh-resources').addEventListener('click', (event) => refreshResources(event.currentTarget));
window.addEventListener('beforeunload', (event) => {
  if (state.draft && diffs().length) { event.preventDefault(); event.returnValue = ''; }
});

hydrate();
movePill(true);
if (!bridge) {
  $('#conn-dot').className = 'dot bad';
  $('#conn-text').textContent = '请从 AstrBot 插件详情中的“插件可视化视图”打开本页';
  for (const node of $$('button, input, select, textarea')) node.disabled = true;
} else {
  try {
    await withTopline(async () => { await bridge.ready(); await load(); });
  } catch (error) {
    $('#conn-dot').className = 'dot bad';
    $('#conn-text').textContent = `连接失败：${error.message || '请刷新后重试'}`;
  } finally {
    $('main').setAttribute('aria-busy', 'false');
  }
}
