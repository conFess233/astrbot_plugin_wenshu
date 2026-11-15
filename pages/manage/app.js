const $ = (selector) => document.querySelector(selector);
const bridge = window.AstrBotPluginPage;
const state = { saved: null, draft: null, revision: '', selected: '', resources: {}, records: [], busy: 0, body: '' };
const clone = (value) => structuredClone(value);
const enums = {
  mode: [['generate','检索并生成文案'],['direct','直接发送固定文案（不判定）'],['detect_only','固定文案（可选意图判定）']],
  search_mode: [['required','必须搜索'],['auto','模型按需'],['off','关闭搜索']],
  search_source: [['host','继承当前会话的宿主搜索配置'],['independent','文枢独立搜索配置']],
  search_provider: [['tavily','Tavily'],['bocha','博查 Bocha'],['brave','Brave'],['firecrawl','Firecrawl'],['baidu_ai_search','百度 AI 搜索'],['exa','Exa'],['anysearch','AnySearch'],['deepseek','DeepSeek Search']],
  failure_policy: [['stop','提示失败并结束'],['grounded','已有可靠资料降级'],['passthrough','交回普通聊天（可能调用主模型）']],
  persona_mode: [['current','继承当前人格'],['specified','使用指定人格'],['none','不加载人格']],
  group_scope: [['wake','跟随宿主唤醒规则'],['all','监听所有群消息']],
};
const labels = { enabled:'启用文枢', detect_provider:'意图检测模型', generate_provider:'搜索与文案生成模型',
  search_mode:'联网搜索模式', search_source:'搜索配置来源', failure_policy:'失败策略', persona_mode:'写作人格', persona_id:'指定人格',
  kb_ids:'知识库', group_scope:'群聊检测范围', max_concurrency:'全局并发上限', include_history:'携带历史消息', history_messages:'携带历史消息条数',
  history_chars:'只读历史最大字符数', max_tool_calls:'每任务工具调用上限', task_timeout:'任务总时限（秒）', record_limit:'摘要保留条数' };
const numeric = { max_concurrency:[1,16], history_messages:[0,50], history_chars:[0,30000], max_tool_calls:[1,30], task_timeout:[15,600], record_limit:[0,1000] };
const overrides = ['detect_provider','generate_provider','persona_mode','persona_id','kb_ids','search_mode','search_source','failure_policy','group_scope'];
const statusLabels = { success:'成功', degraded:'降级完成', failed:'失败', passthrough:'交回普通聊天', no_match:'不匹配', needs_topic:'缺少主题', send_unknown:'发送结果未知' };
const requiresDetection = (preset) => preset.mode !== 'direct' && preset.detect_intent !== false;
const systemMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let openedPicker = null;
let pickerId = 0;
function motionEnabled() {
  return document.documentElement.dataset.motion === 'on' || (document.documentElement.dataset.motion !== 'off' && !systemMotion.matches);
}
function applyMotion() {
  document.documentElement.dataset.motion = $('#motion').value;
  $('#motion-state').textContent = motionEnabled() ? '已开启' : '已关闭';
  $('#motion').title = motionEnabled() ? '当前动效已开启' : '当前动效已关闭，可选择「开启」预览';
  if (!motionEnabled()) document.getAnimations().forEach((animation) => animation.cancel());
}
try { $('#motion').value = localStorage.getItem('wenshu-motion') || 'system'; } catch { /* 存储不可用时仍可在本页切换。 */ }
if (!$('#motion').value) $('#motion').value = 'system';
applyMotion();
$('#motion').addEventListener('change', () => {
  applyMotion();
  try { localStorage.setItem('wenshu-motion',$('#motion').value); } catch { /* 不影响表单操作。 */ }
  if (motionEnabled()) $('.panel:not([hidden])').animate([{opacity:.3,transform:'translateY(12px)'},{opacity:1,transform:'translateY(0)'}],{duration:360,easing:'ease-out'});
});
systemMotion.addEventListener('change',applyMotion);

function positionPicker() {
  if (!openedPicker?.menu.isConnected) return;
  const {trigger,menu} = openedPicker;
  const rect = trigger.getBoundingClientRect();
  const gap = 6, padding = 8;
  const below = innerHeight - rect.bottom - gap - padding;
  const above = rect.top - gap - padding;
  const up = below < 180 && above > below;
  const height = Math.max(60,Math.min(280,up ? above : below));
  const width = Math.min(Math.max(rect.width,220),innerWidth - padding * 2);
  menu.style.width = `${width}px`; menu.style.maxHeight = `${height}px`;
  menu.style.left = `${Math.max(padding,Math.min(rect.left,innerWidth - width - padding))}px`;
  menu.style.top = `${up ? Math.max(padding,rect.top - gap - Math.min(menu.scrollHeight,height)) : rect.bottom + gap}px`;
}
window.addEventListener('resize',positionPicker);
document.addEventListener('scroll',positionPicker,true);
function enhanceSelect(input, name) {
  const wrapper = el('div',undefined,'picker');
  const trigger = el('button',undefined,'picker-trigger'); trigger.type = 'button';
  trigger.setAttribute('role','combobox'); trigger.setAttribute('aria-label',name);
  trigger.setAttribute('aria-haspopup','listbox'); trigger.setAttribute('aria-expanded','false');
  const menu = el('div',undefined,'picker-menu'); menu.popover = 'auto';
  menu.id = `picker-${++pickerId}`; menu.setAttribute('role','listbox'); menu.setAttribute('aria-label',name);
  if (input.multiple) menu.setAttribute('aria-multiselectable','true');
  trigger.setAttribute('aria-controls',menu.id);
  input.classList.add('native-select'); input.tabIndex = -1; input.setAttribute('aria-hidden','true');
  input.before(wrapper); wrapper.append(input,trigger,menu);
  const sync = () => {
    trigger.textContent = [...input.selectedOptions].map((option) => option.textContent).join('、') || '未选择';
    trigger.title = trigger.textContent;
    for (const option of menu.children) option.setAttribute('aria-selected',String([...input.selectedOptions].some((item) => item.value === option.dataset.value)));
  };
  for (const option of input.options) {
    const item = el('button',option.textContent,'picker-option'); item.type = 'button';
    item.dataset.value = option.value; item.setAttribute('role','option'); item.tabIndex = -1;
    item.addEventListener('click',() => {
      if (input.multiple) option.selected = !option.selected; else input.value = option.value;
      if (!input.multiple) { menu.hidePopover(); trigger.focus(); }
      input.dispatchEvent(new Event('change',{bubbles:true})); sync();
    });
    menu.append(item);
  }
  if (!input.options.length) menu.append(el('p','暂无可选项目','picker-empty'));
  input.addEventListener('change',sync);
  const open = (last = false) => {
    if (trigger.disabled) return;
    menu.showPopover(); openedPicker = {trigger,menu}; positionPicker();
    const options = [...menu.querySelectorAll('[role="option"]')];
    (last ? options.at(-1) : options.find((option) => option.getAttribute('aria-selected') === 'true') || options[0])?.focus();
  };
  trigger.addEventListener('click',() => menu.matches(':popover-open') ? menu.hidePopover() : open());
  trigger.addEventListener('keydown',(event) => {
    if (['ArrowDown','ArrowUp'].includes(event.key)) { event.preventDefault(); open(event.key === 'ArrowUp'); }
  });
  menu.addEventListener('keydown',(event) => {
    const options = [...menu.querySelectorAll('[role="option"]')], index = options.indexOf(document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); menu.hidePopover(); trigger.focus(); }
    else if (event.key === 'Tab') { menu.hidePopover(); trigger.focus(); }
    else if (['ArrowDown','ArrowUp','Home','End'].includes(event.key)) {
      event.preventDefault();
      const target = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length;
      options[target]?.focus();
    }
  });
  menu.addEventListener('toggle',() => {
    trigger.setAttribute('aria-expanded',String(menu.matches(':popover-open')));
    if (!menu.matches(':popover-open') && openedPicker?.menu === menu) openedPicker = null;
  });
  sync();
  return wrapper;
}

function el(tag, content, className) {
  const node = document.createElement(tag);
  if (content !== undefined) node.textContent = content;
  if (className) node.className = className;
  return node;
}
function notify(message = '', error = false) {
  $('#status').textContent = message;
  $('#status').classList.toggle('error', error);
}
function dirty() { return state.draft && JSON.stringify(state.draft) !== JSON.stringify(state.saved); }
function changed() { $('#save-bar').hidden = !dirty(); }
function confirmAction(title, body, action = '确认') {
  const dialog = $('#confirm-dialog');
  const previous = document.activeElement;
  $('#confirm-title').textContent = title;
  $('#confirm-body').textContent = body;
  $('#confirm-ok').textContent = action;
  dialog.returnValue = 'cancel';
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => {
    previous?.focus(); resolve(dialog.returnValue === 'ok');
  }, { once:true }));
}
async function task(work) {
  state.busy++;
  document.body.classList.add('is-busy');
  $('.shell').setAttribute('aria-busy','true');
  const previousDisabled = new Map([...document.querySelectorAll('button,input,select,textarea')].map((node) => [node,node.disabled]));
  for (const node of previousDisabled.keys()) node.disabled = true;
  try { return await work(); }
  catch (error) { notify(error.message || '操作失败，请重试。', true); }
  finally {
    state.busy--;
    document.body.classList.toggle('is-busy',state.busy > 0);
    $('.shell').setAttribute('aria-busy',String(state.busy > 0));
    for (const [node,disabled] of previousDisabled) node.disabled = disabled;
    $('#copy').disabled = !state.body;
    if (state.draft && !state.busy) updateHistoryControls();
    changed();
  }
}
function listOptions(key) {
  if (enums[key]) return enums[key];
  if (key.endsWith('_provider')) return [['',state.resources.providers?.length ? '请选择已配置的模型供应商' : '未发现可用模型，请先在 AstrBot 配置并启用供应商'], ...(state.resources.providers || []).map((p) => [p.id, `${p.id}${p.model ? ' · ' + p.model : ''}`])];
  if (key === 'persona_id') return [['',state.resources.personas?.length ? '请选择已配置的人格' : '未发现人格，请先在 AstrBot 创建'], ...(state.resources.personas || []).map((p) => [p.id,p.name])];
  if (key === 'kb_ids') return (state.resources.knowledge_bases || []).map((k) => [k.id,k.name]);
  return null;
}
function toggleButton(checked, label, update) {
  const node = el('button', undefined, 'toggle-button');
  node.type = 'button'; node.setAttribute('role','switch');
  node.setAttribute('aria-label',label);
  const track = el('span', undefined, 'toggle-track'); track.setAttribute('aria-hidden','true');
  track.append(el('span', undefined, 'toggle-thumb'));
  node.append(track,el('span',undefined,'toggle-state'));
  setToggle(node,checked);
  node.addEventListener('click', () => {
    const next = node.getAttribute('aria-checked') !== 'true';
    setToggle(node,next); update(next); changed();
  });
  return node;
}
function setToggle(node, checked) {
  node.setAttribute('aria-checked',String(checked));
  node.querySelector('.toggle-state').textContent = checked ? '已启用' : '未启用';
}
function presetToggle(p) {
  const node = toggleButton(p.enabled,`启用预设「${p.name}」`,(value) => {
    p.enabled = value;
    for (const toggle of document.querySelectorAll('[data-preset-toggle]')) {
      if (toggle.dataset.presetToggle === p.id) setToggle(toggle,value);
    }
  });
  node.dataset.presetToggle = p.id;
  return node;
}
function presetEnabledField(p) {
  const wrapper = el('div',undefined,'field-label');
  const toggle = presetToggle(p); toggle.dataset.field = 'enabled';
  wrapper.append(el('span','启用这份预设'),toggle);
  return wrapper;
}
function field(key, value, update, labelText = labels[key], help = '') {
  if (typeof value === 'boolean') {
    const wrapper = el('div',undefined,'field-label');
    const input = toggleButton(value,labelText,update); input.dataset.field = key;
    wrapper.append(el('span',labelText),input);
    if (help) wrapper.append(el('small',help));
    return wrapper;
  }
  const label = el('label', labelText);
  let input;
  const options = typeof value === 'boolean' ? null : listOptions(key);
  if (options) {
    input = el('select');
    if (key === 'kb_ids') input.multiple = true;
    const existing = new Set(options.map(([id]) => id));
    const values = Array.isArray(value) ? value : [value];
    for (const missing of values.filter((v) => v && !existing.has(v))) options.push([missing, `${missing}（当前不可用）`]);
    for (const [id,name] of options) {
      const option = el('option', name); option.value = id;
      option.selected = values.includes(id); input.append(option);
    }
    input.addEventListener('change', () => { update(input.multiple ? [...input.selectedOptions].map((o) => o.value) : input.value); changed(); });
  } else {
    input = el('input'); input.type = key === 'search_api_key' ? 'password' : typeof value === 'boolean' ? 'checkbox' : numeric[key] ? 'number' : 'text';
    if (key === 'search_api_key') input.autocomplete = 'off';
    if (numeric[key]) [input.min,input.max] = numeric[key];
    if (input.type === 'checkbox') input.checked = value; else input.value = value;
    input.addEventListener('input', () => { update(input.type === 'checkbox' ? input.checked : input.type === 'number' ? Number(input.value) : input.value); changed(); });
  }
  input.dataset.field = key;
  label.append(input);
  if (options) enhanceSelect(input,labelText);
  if (['detect_provider','generate_provider'].includes(key)) label.append(el('small','读取 AstrBot 已加载的对话模型，显示供应商 ID 与模型名称。新增或启用供应商后，可在全局设置刷新列表。'));
  if (help) label.append(el('small', help));
  return label;
}
function area(title, value, update, { rows=5, help='', mono=false } = {}) {
  const label = el('label', title);
  const input = el('textarea'); input.value = value; input.rows = rows;
  if (rows >= 9) input.classList.add('large');
  if (mono) input.style.fontFamily = 'Consolas,monospace';
  input.addEventListener('input', () => { update(input.value); changed(); });
  label.append(input); if (help) label.append(el('small', help)); return label;
}
function button(label, action, style = 'secondary') {
  const node = el('button', label, style); node.type = 'button'; node.addEventListener('click', action); return node;
}
function current() { return state.draft.presets.find((p) => p.id === state.selected); }
function renderList() {
  const list = $('#preset-list'); list.replaceChildren();
  const query = $('#filter').value.trim().toLowerCase();
  const rows = state.draft.presets.filter((p) => `${p.name} ${p.description}`.toLowerCase().includes(query));
  if (!rows.length) list.append(el('div', query ? '没有符合条件的预设。' : '书架还是空的，新建或载入示例吧。', 'empty'));
  for (const p of rows) {
    const node = el('article', undefined, `preset-item${p.id === state.selected ? ' active' : ''}`);
    const select = el('button',undefined,'preset-select'); select.type = 'button';
    select.append(el('strong',p.name),el('p',p.description || '尚未填写说明'),
      el('small',`优先级 ${p.priority} · ${p.keywords.length + p.patterns.length} 条规则`),
      el('span',displayValue('mode',p.mode || 'generate'),'badge'));
    select.setAttribute('aria-pressed',String(p.id === state.selected));
    select.addEventListener('click', () => { state.selected = p.id; renderList(); renderEditor(); });
    const toggle = presetToggle(p); toggle.classList.add('compact');
    node.append(select,toggle);
    list.append(node);
  }
}
function renderGlobal() {
  const box = $('#global-fields'); box.replaceChildren();
  for (const key of Object.keys(labels)) {
    if (key === 'search_source') continue;
    if (['history_messages','history_chars'].includes(key) && state.draft.include_history === false) continue;
    const help = key === 'failure_policy' ? '交回普通聊天可能调用主模型；可靠资料降级仍要求资料足够。'
      : key === 'kb_ids' ? '可多选；空列表关闭知识库检索。资料导入仍在宿主管理。'
      : key === 'search_mode' ? '必须搜索：程序先执行检索再生成，不依赖模型主动调用；模型按需：模型自主决定；关闭：不提供搜索工具。'
      : key === 'include_history' ? '同时控制检测和生成模型。关闭后不读取近期聊天，也不发送调试台填写的历史。'
      : key === 'history_messages' ? '携带最近 0～50 条可用消息；0 表示不携带，开启后还受字符数上限约束。'
      : key === 'record_limit' ? '0 表示不保留记录；仅保存摘要，不保存完整正文。' : '';
    box.append(field(key, state.draft[key], (v) => { state.draft[key] = v; if (key === 'include_history') { renderGlobal(); updateHistoryControls(); } }, labels[key], help));
  }
  const search = el('div',undefined,'editor-section wide form-grid');
  search.append(el('h3','独立联网搜索配置','wide'));
  search.append(field('search_source',state.draft.search_source || 'host',(value) => { state.draft.search_source = value; renderGlobal(); updateSearchHint(); }));
  if (state.draft.search_source === 'independent') {
    search.append(field('search_provider',state.draft.search_provider || 'tavily',(value) => { state.draft.search_provider = value; updateSearchHint(); },'搜索服务商'));
    search.append(field('search_api_key',state.draft.search_api_key || '',(value) => { state.draft.search_api_key = value; },'搜索 API Key','仅用于当前服务商的搜索请求，保存到宿主管理的插件配置；切换服务商时请填写对应凭证。'));
    search.append(el('p','独立搜索使用文枢自己的配置，无需开启人格搜索工具。人格仍决定写作口吻。','hint'));
  } else search.append(el('p','继承会话的有效搜索配置及人格工具权限。切换为独立配置后可填写自己的服务商和 API Key。','hint'));
  box.append(search);
}
function updateSearchHint() {
  $('#test-profile').textContent = state.draft?.search_source === 'independent' ? `默认搜索来源：文枢独立配置 · ${displayValue('search_provider',state.draft.search_provider)}（预设可覆盖来源）` : '默认搜索来源：继承宿主；随填写的实际会话读取，预设可覆盖来源。';
}
function updateHistoryControls() {
  $('#test-history').disabled = state.draft?.include_history === false;
  $('#history-hint').textContent = state.draft?.include_history === false ? '携带历史已关闭：下方内容保留，但不会发送给任何模型。' : `最多携带 ${state.draft?.history_messages ?? 12} 条手工历史，格式：[{"sender":"用户ID","text":"消息"}]；不会读取真实聊天。`;
}
function renderEditor() {
  const box = $('#editor'); box.replaceChildren();
  if (motionEnabled()) {
    box.getAnimations().forEach((animation) => animation.cancel());
    box.animate([{opacity:0,transform:'translateY(8px)'},{opacity:1,transform:'translateY(0)'}],{duration:240,easing:'cubic-bezier(.2,.8,.2,1)'});
  }
  const p = current();
  if (!p) { box.append(el('div', '选择一份预设，或从新建开始。', 'empty')); return; }
  const header = el('div', undefined, 'editor-heading');
  header.append(el('h2', '编辑预设'));
  const actions = el('div', undefined, 'actions');
  actions.append(button('复制', () => { const duplicate = clone(p); duplicate.id = crypto.randomUUID(); duplicate.name += ' · 副本'; duplicate.enabled = false; state.draft.presets.push(duplicate); state.selected = duplicate.id; renderList(); renderEditor(); changed(); }),
    button('上移', () => movePreset(-1)), button('下移', () => movePreset(1)),
    button('删除', async () => { if (await confirmAction('删除预设', `将从草稿删除「${p.name}」，保存后生效。`, '删除')) { state.draft.presets = state.draft.presets.filter((x) => x !== p); state.selected = ''; renderList(); renderEditor(); changed(); } }, 'danger'));
  header.append(actions); box.append(header);
  const basic = el('div', undefined, 'form-grid');
  basic.append(field('name', p.name, (v) => { p.name = v; renderList(); $('#editor [data-field="enabled"]').setAttribute('aria-label',`启用预设「${p.name}」`); }, '预设名称'), field('id', p.id, (v) => { p.id = v; state.selected = v; renderList(); $('#editor [data-field="enabled"]').dataset.presetToggle = v; }, '稳定 ID'),
    presetEnabledField(p));
  numeric.priority = [-100000,100000];
  basic.append(field('priority', p.priority, (v) => { p.priority = v; renderList(); }, '优先级（越大越优先）'));
  basic.append(field('mode',p.mode || 'generate',(value) => { p.mode = value; renderList(); renderEditor(); },'执行模式'));
  box.append(basic, area('说明', p.description, (v) => { p.description = v; renderList(); }, {rows:2}));
  const trigger = el('div', undefined, 'editor-section'); trigger.append(el('h3','01 / 触发与意图'));
  const lines = (v) => v.split('\n').filter((line) => line.trim());
  trigger.append(area('关键词 · 每行一个', p.keywords.join('\n'), (v) => { p.keywords = lines(v); }, {rows:2,help:requiresDetection(p) ? '关键词或正则任一命中即进入候选，再由检测模型判断意图。' : '任一规则命中后跳过意图判定，按执行模式生成或发送文案。'}),
    area('正则表达式 · 每行一条', p.patterns.join('\n'), (v) => { p.patterns = lines(v); }, {rows:3,mono:true,help:'直接输入实际正则，不自动去转义；单条匹配超时将提示失败。'}));
  const detection = field('detect_intent',requiresDetection(p),(value) => { p.detect_intent = value; renderEditor(); },'意图判定',p.mode === 'direct' ? '直接发送模式始终跳过意图判定。' : '关闭后不调用检测模型，规则命中即进入生成或固定文案发送阶段；原有意图说明保留。');
  if (p.mode === 'direct') detection.querySelector('button').disabled = true;
  trigger.append(detection);
  if (requiresDetection(p)) trigger.append(area('意图判定说明', p.intent, (v) => { p.intent = v; }, {rows:4,help:'描述何时执行、何时不执行。固定文案模式不要求补充主题，也不调用生成模型。'}));
  box.append(trigger);
  if ((p.mode || 'generate') === 'generate') {
    const writing = el('div', undefined, 'editor-section'); writing.append(el('h3','02 / 写作要求与完整范文'));
    writing.append(area('检索范围与消歧约束',p.retrieval_hint || '',(value) => { p.retrieval_hint = value; },{rows:3,help:'明确对象所属项目、作品、别名和排除范围。例如：滔博指英雄联盟 LPL 的 TES，排除运动零售公司和王者荣耀 TES.A。不会改写原有范文。'}));
    writing.append(area('生成要求', p.prompt, (v) => { p.prompt = v; }, {rows:9}), area('完整范文', p.example, (v) => { p.example = v; }, {rows:12,help:'完整保存原文；范文决定风格，事实须另行核实。'}));
    const format = el('div', undefined, 'form-grid'); numeric.paragraphs = [0,30];
    format.append(field('opening', p.opening, (v) => { p.opening = v; }, '固定开头（留空不检查）'), field('paragraphs', p.paragraphs, (v) => { p.paragraphs = v; }, '正文段落数（0 不检查）'));
    writing.append(format); box.append(writing);
  } else {
    const writing = el('div',undefined,'editor-section');
    writing.append(el('h3','02 / 固定文案'),area('固定文案（原样发送）',p.reply || '',(value) => { p.reply = value; },
      {rows:12,help:'不搜索、不检索知识库、不调用生成模型，不替换变量。切换模式保留原有提示词和范文。'}));
    box.append(writing);
  }
  const overrideBox = el('div', undefined, 'editor-section'); overrideBox.append(el('h3','03 / 模型与行为覆盖'), el('p','未勾选时继承全局设置；空知识库覆盖表示关闭检索。'));
  const availableOverrides = p.mode === 'direct' ? ['failure_policy','group_scope'] : p.mode === 'detect_only' ? ['detect_provider','failure_policy','group_scope'] : overrides;
  for (const key of availableOverrides.filter((key) => key !== 'detect_provider' || requiresDetection(p))) {
    const row = el('div', undefined, 'override-row'); const enabled = Object.hasOwn(p.overrides,key);
    row.append(field('override_'+key, enabled, (checked) => { if (checked) p.overrides[key] = clone(state.draft[key]); else delete p.overrides[key]; renderEditor(); }, `单独设置${labels[key]}`));
    if (enabled) row.append(field(key, p.overrides[key], (v) => { p.overrides[key] = v; }));
    else row.append(el('div', '继承：' + displayValue(key,state.draft[key]), 'effective'));
    overrideBox.append(row);
  }
  box.append(overrideBox);
}
function displayValue(key,value) {
  if (Array.isArray(value)) return value.length ? value.join('、') : '不检索知识库';
  return listOptions(key)?.find(([id]) => id === value)?.[1] || value || '尚未设置';
}
function movePreset(delta) {
  const index = state.draft.presets.indexOf(current()), target = index + delta;
  if (target < 0 || target >= state.draft.presets.length) return;
  [state.draft.presets[index],state.draft.presets[target]] = [state.draft.presets[target],state.draft.presets[index]];
  renderList(); renderEditor(); changed();
}
function renderRecords() {
  const list = $('#record-list'); list.replaceChildren();
  const query = $('#record-filter').value.toLowerCase(), wanted = $('#record-status').value;
  const rows = state.records.filter((r) => (!wanted || r.status === wanted) && `${r.preset_name} ${r.preset_id}`.toLowerCase().includes(query));
  if (!rows.length) list.append(el('div','没有符合条件的运行摘要。','card empty'));
  for (const row of rows) {
    const node = el('article',undefined,'card record'); const detail = el('div',undefined,'record-detail');
    detail.append(el('strong',row.preset_name || '意图检测'),el('div', `${new Date(row.time).toLocaleString()} · ${row.test ? '页面试运行' : '聊天请求'} · ${row.duration_ms} ms`, 'record-meta'),
      el('div', `检测 ${row.detect_provider || '—'} / 生成 ${row.generate_provider || '—'} · 工具 ${row.tool_calls} 次 · 搜索成功 ${row.search_successes} 次`, 'record-meta'));
    if (row.usage) detail.append(el('div', `Tokens：${JSON.stringify(row.usage)}${row.usage_complete ? '' : '（部分调用未返回用量）'}`, 'record-meta'));
    else detail.append(el('div','用量不可用','record-meta'));
    if (row.reason) detail.append(el('p',row.reason));
    node.append(detail,el('span',statusLabels[row.status] || row.status,'badge')); list.append(node);
  }
}
async function load() {
  const [settings,resources] = await Promise.all([bridge.apiGet('settings'),bridge.apiGet('resources')]);
  state.saved = clone(settings.config); state.draft = clone(settings.config); state.revision = settings.revision; state.resources = resources;
  if (!state.draft.presets.some((p) => p.id === state.selected)) state.selected = state.draft.presets[0]?.id || '';
  renderList(); renderGlobal(); renderEditor(); updateSearchHint(); updateHistoryControls(); changed(); notify('已连接 · 仅在命中预设时独立调用模型');
}
async function runTest(mode) {
  if (mode !== 'rules' && state.draft.presets.some((p) => p.enabled && (requiresDetection(p) || (mode === 'full' && p.mode === 'generate'))) && !await confirmAction('确认模型调用费用', '本次按当前草稿的执行模式与意图判定开关运行。关闭判定不调用检测模型；检索生成仍可能产生生成和检索费用。结果仅在页面预览，不发送聊天。', '开始测试')) return;
  await task(async () => {
    $('#test-progress').textContent = mode === 'rules' ? '正在检查规则…' : '正在执行，请稍候；完整任务可能需要数分钟。';
    try {
      let history = []; if (state.draft.include_history !== false) { try { history = JSON.parse($('#test-history').value); } catch { throw new Error('历史 JSON 无法解析'); } }
      let result = await bridge.apiPost('test', { config:clone(state.draft), message:$('#test-message').value, mode, confirm_cost:mode !== 'rules',
        is_group:$('#test-group').checked, awake:$('#test-awake').checked, sender:$('#test-sender').value, umo:$('#test-umo').value, history });
      if (result.job_id) {
        const id = result.job_id;
        while (true) {
          const job = await bridge.apiGet('test-result', {id});
          if (job.status === 'done') { result = job.result; break; }
          if (job.status === 'failed') throw new Error(job.error || '试运行失败');
          await new Promise((resolve) => setTimeout(resolve,750));
        }
      }
      state.body = result.body || ''; $('#test-output').textContent = state.body || JSON.stringify(result.decision || result.candidates,null,2);
      $('#test-meta').textContent = `候选：${result.candidates.map((p) => p.name).join('、') || '无'} · ${result.status ? statusLabels[result.status] || result.status : '规则检查完成'}${result.detect_provider ? ' · 检测：' + result.detect_provider : ''}${result.generate_provider ? ' · 生成：' + result.generate_provider : ''} · 手工历史 / 当前草稿`;
      $('#test-sources').replaceChildren();
      for (const source of result.sources || []) { const link = el('a',source.title || source.url); const url = new URL(source.url); if (!['http:','https:'].includes(url.protocol)) continue; link.href = url.href; link.target = '_blank'; link.rel = 'noopener noreferrer'; $('#test-sources').append(link); }
      notify('试运行完成，未保存配置、未发送聊天。');
    } finally { $('#test-progress').textContent = ''; }
  });
}

$('#add').addEventListener('click', () => {
  const p = {__template_key:'preset',id:crypto.randomUUID(),name:'新预设',description:'',enabled:false,detect_intent:true,priority:0,mode:'generate',reply:'',keywords:[],patterns:[],intent:'',retrieval_hint:'',prompt:'',example:'',opening:'',paragraphs:0,overrides:{}};
  state.draft.presets.push(p); state.selected = p.id; renderList(); renderEditor(); changed();
});
$('#examples').addEventListener('click', async () => {
  const examples = await task(() => bridge.apiGet('examples'));
  if (!examples || !await confirmAction(`载入 ${examples.presets.length} 份示例`, examples.notes.join('\n') + '\n\n示例作为未启用草稿加入，原有预设不会被覆盖。', '加入草稿')) return;
  for (const example of examples.presets) { const p = clone(example); p.id = crypto.randomUUID(); state.draft.presets.push(p); }
  state.selected = state.draft.presets.at(-1).id; renderList(); renderEditor(); changed();
});
$('#filter').addEventListener('input', renderList);
$('#record-filter').addEventListener('input',renderRecords); $('#record-status').addEventListener('change',renderRecords);
$('#save').addEventListener('click', () => task(async () => {
  const result = await bridge.apiPost('settings',{config:clone(state.draft),revision:state.revision});
  state.saved = clone(result.config); state.draft = clone(result.config); state.revision = result.revision;
  renderList(); renderGlobal(); renderEditor(); updateSearchHint(); updateHistoryControls(); notify('配置已保存，后续任务使用新配置。');
}));
$('#discard').addEventListener('click', async () => { if (await confirmAction('放弃修改','恢复到上次加载或保存的配置，未保存内容将被丢弃。','放弃修改')) { state.draft = clone(state.saved); renderList(); renderGlobal(); renderEditor(); updateSearchHint(); updateHistoryControls(); changed(); } });
$('#refresh').addEventListener('click', async () => { if (dirty() && !await confirmAction('重新加载','当前草稿尚未保存，继续将丢弃草稿并读取宿主最新配置。','重新加载')) return; await task(load); });
$('#refresh-providers').addEventListener('click', () => task(async () => {
  state.resources = await bridge.apiGet('resources');
  renderGlobal(); renderEditor();
  const count = state.resources.providers?.length || 0;
  notify(count ? `已刷新 ${count} 个模型供应商与 ${state.resources.personas?.length || 0} 个人格，未保存的草稿已保留。` : '未发现已加载的对话模型。请在 AstrBot 配置并启用模型供应商后重试。',!count);
}));
$('#load-records').addEventListener('click', () => task(async () => { state.records = (await bridge.apiGet('records')).items; renderRecords(); }));
for (const tab of document.querySelectorAll('[data-tab]')) tab.addEventListener('click', async () => {
  document.querySelectorAll('.panel').forEach((p) => { p.hidden = p.id !== tab.dataset.tab; });
  document.querySelectorAll('.tab').forEach((b) => { b.classList.toggle('active',b === tab); b.setAttribute('aria-selected',String(b === tab)); });
  if (tab.dataset.tab === 'global') renderGlobal();
  if (tab.dataset.tab === 'presets') renderEditor();
  if (tab.dataset.tab === 'test') updateHistoryControls();
  if (tab.dataset.tab === 'records') await task(async () => { state.records = (await bridge.apiGet('records')).items; renderRecords(); });
});
for (const node of document.querySelectorAll('[data-test]')) node.addEventListener('click', () => runTest(node.dataset.test));
$('#copy').addEventListener('click', () => task(async () => { await navigator.clipboard.writeText(state.body); notify('正文已复制。'); }));
window.addEventListener('beforeunload',(event) => { if (dirty()) { event.preventDefault(); event.returnValue = ''; } });
enhanceSelect($('#motion'),'界面动效');
enhanceSelect($('#record-status'),'运行结果');
if (!bridge) { notify('请从 AstrBot 插件详情中的 Plugin Pages 打开文枢管理页面。',true); document.querySelectorAll('button').forEach((b) => { b.disabled = true; }); }
else { await task(async () => { await bridge.ready(); await load(); }); }

$('#test-umo').addEventListener('change', () => task(async () => {
  if (state.draft.search_source === 'independent' || !$('#test-umo').value.trim()) { updateSearchHint(); return; }
  const result = await bridge.apiGet('resources', {umo:$('#test-umo').value.trim()});
  const search = result.search;
  $('#test-profile').textContent = `有效配置：${search.profile_id} · 搜索服务：${search.provider} · ${search.enabled ? '已启用（权限与凭证由运行时检查）' : '未启用'}`;
}));
