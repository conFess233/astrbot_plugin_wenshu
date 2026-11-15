// 通用界面部件：只处理 DOM 与反馈，不持有业务状态。用户文本一律经 textContent 写入。
import { hydrate, icon } from './icons.js';

export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** 创建元素；props 中 text 走 textContent，其余为属性或 dataset。 */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'text') node.textContent = value;
    else if (key === 'class') node.className = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value === true) node.setAttribute(key, '');
    else node.setAttribute(key, value);
  }
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  if (props['data-i']) node.insertAdjacentHTML('afterbegin', icon(props['data-i']));
  return node;
}

export function button(text, onClick, style = 'btn-ghost', iconName) {
  return el('button', { type: 'button', class: `btn ${style}`, text, 'data-i': iconName, onclick: onClick });
}
export function iconButton(label, iconName, onClick) {
  return el('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, 'data-i': iconName, onclick: onClick });
}

/** 开关；返回按钮本身，set(value) 用于外部同步。 */
export function switchControl(checked, label, onChange) {
  const node = el('button', { type: 'button', class: 'switch', role: 'switch', 'aria-label': label });
  node.set = (value) => {
    node.classList.toggle('on', value);
    node.setAttribute('aria-checked', String(value));
  };
  node.set(Boolean(checked));
  node.addEventListener('click', () => {
    const next = node.getAttribute('aria-checked') !== 'true';
    node.set(next);
    onChange(next);
  });
  return node;
}

export function chip(text, tone = 'plain') {
  return el('span', { class: `chip ${tone}`, text });
}

// ── 页面级加载：顶部 2px 进度线，按计数管理重叠请求 ──
let pending = 0;
export async function withTopline(work) {
  pending += 1;
  $('#topline').classList.add('on');
  try {
    return await work();
  } finally {
    pending -= 1;
    if (!pending) $('#topline').classList.remove('on');
  }
}

/** 按钮内转圈与进行时文案；仅禁用该按钮，结束后恢复原内容。 */
export async function busy(node, label, work) {
  if (node.disabled) return undefined;
  const original = [...node.childNodes];
  node.disabled = true;
  node.setAttribute('aria-busy', 'true');
  node.replaceChildren(el('span', { class: 'spin', 'aria-hidden': 'true' }), document.createTextNode(label));
  try {
    return await withTopline(work);
  } finally {
    node.replaceChildren(...original);
    node.disabled = false;
    node.removeAttribute('aria-busy');
  }
}

// ── 通知：出现在悬浮按钮上方；可撤销通知 5 秒，普通约 2.6 秒 ──
export function toast(message, { tone = 'ok', undo } = {}) {
  const box = $('#toasts');
  const node = el('div', { class: 'toast', role: tone === 'bad' ? 'alert' : 'status' });
  node.insertAdjacentHTML('afterbegin', `<span class="${tone}">${icon(tone === 'bad' ? 'info' : 'check')}</span>`);
  node.append(el('span', { text: message }));
  let timer;
  const close = () => {
    clearTimeout(timer);
    if (reducedMotion()) return node.remove();
    node.classList.add('out');
    node.addEventListener('animationend', () => node.remove(), { once: true });
  };
  if (undo) {
    node.append(
      el('button', { type: 'button', text: '撤销', onclick: () => { undo(); close(); } }),
      el('span', { class: 'timer', 'aria-hidden': 'true' }),
    );
  }
  box.append(node);
  timer = setTimeout(close, undo ? 5000 : tone === 'bad' ? 4200 : 2600);
  return close;
}

// ── 确认对话框：确认按钮写出具体结果，关闭后焦点回到触发处 ──
export function confirmAction(title, body, action, { danger = false } = {}) {
  const dialog = $('#confirm');
  const previous = document.activeElement;
  $('#confirm-title').textContent = title;
  $('#confirm-body').textContent = body;
  const ok = $('#confirm-ok');
  ok.textContent = action;
  ok.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
  dialog.showModal();
  dialog.querySelector('button[value="cancel"]').focus();
  // 直接按按钮与 Esc 结算，不依赖 close 事件的派发时机。
  return new Promise((resolve) => {
    const finish = (confirmed) => {
      dialog.removeEventListener('click', onClick);
      dialog.removeEventListener('cancel', onCancel);
      if (dialog.open) dialog.close();
      previous?.focus?.();
      resolve(confirmed);
    };
    const onClick = (event) => {
      const choice = event.target.closest('button[value]');
      if (!choice) return;
      event.preventDefault();
      finish(choice.value === 'ok');
    };
    const onCancel = (event) => {
      event.preventDefault();
      finish(false);
    };
    dialog.addEventListener('click', onClick);
    dialog.addEventListener('cancel', onCancel);
  });
}

// ── 全屏面板：遮罩之上，Esc / 关闭 / 点遮罩退出，焦点回到触发按钮 ──
let sheetReturn = null;
let sheetClose = null;
export function openSheet(title, render, onClose) {
  sheetReturn = document.activeElement;
  sheetClose = onClose;
  $('#sheet-title').textContent = title;
  const body = $('#sheet-body');
  body.replaceChildren();
  render(body);
  hydrate(body);
  const sheet = $('#sheet');
  sheet.hidden = false;
  requestAnimationFrame(() => {
    $('#scrim').classList.add('on');
    sheet.classList.add('on');
  });
  $('#sheet-close').focus();
}
export function closeSheet() {
  const sheet = $('#sheet');
  if (sheet.hidden) return;
  $('#scrim').classList.remove('on');
  sheet.classList.remove('on');
  const done = () => { sheet.hidden = true; $('#sheet-body').replaceChildren(); };
  if (reducedMotion()) done(); else setTimeout(done, 320);
  const callback = sheetClose;
  sheetClose = null;
  const label = sheetReturn?.getAttribute?.('aria-label');
  callback?.();
  // 关闭回调可能重建了触发按钮，按同名按钮找回焦点位置。
  const target = sheetReturn?.isConnected ? sheetReturn : label && document.querySelector(`[aria-label="${CSS.escape(label)}"]`);
  target?.focus?.();
}
export function sheetOpen() {
  return !$('#sheet').hidden;
}
$('#sheet-close').addEventListener('click', closeSheet);
$('#scrim').addEventListener('click', closeSheet);

/** 输入错误：边框变危险色并轻晃一次，同时在旁边写出原因。 */
export function fieldError(input, message) {
  const holder = input.closest('.field, .form-row') || input.parentElement;
  holder.querySelector('.field-error')?.remove();
  input.classList.remove('err');
  if (!message) return;
  void input.offsetWidth;
  input.classList.add('err');
  input.setAttribute('aria-invalid', 'true');
  const note = el('p', { class: 'field-error', text: message });
  input.after(note);
  input.addEventListener('input', () => { input.classList.remove('err'); input.removeAttribute('aria-invalid'); note.remove(); }, { once: true });
}

/** 数字缓动递增到目标值（约 0.5 秒）。 */
export function countUp(node, to, format = (value) => String(Math.round(value))) {
  if (reducedMotion()) { node.textContent = format(to); return; }
  const start = performance.now();
  const step = (now) => {
    const progress = Math.min(1, (now - start) / 520);
    node.textContent = format(to * (1 - (1 - progress) ** 3));
    if (progress < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** 分段刻度进度条：total 段中填充 on 段，逐段出现。 */
export function segments(total, on, tone = '') {
  const bar = el('div', { class: `seg ${tone}`, 'aria-hidden': 'true' });
  for (let index = 0; index < total; index += 1) {
    const item = el('i');
    item.style.setProperty('--k', index);
    bar.append(item);
  }
  requestAnimationFrame(() => requestAnimationFrame(() => {
    [...bar.children].forEach((item, index) => item.classList.toggle('on', index < on));
  }));
  return bar;
}
