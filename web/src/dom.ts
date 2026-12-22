/**
 * 极简 DOM 构造函数（无框架）。
 *
 *   h('div', { class: 'x', onClick: fn }, childNode, '文本', [嵌套数组], null)
 *
 * - 所有动态文本都通过 createTextNode 写入，天然避免 XSS（null / undefined / false 会被忽略）；
 * - `onXxx` 属性绑定事件；`value`/`checked`/`disabled` 等按 DOM 属性赋值（在子节点挂好之后，<select> 可直接设 value）；
 * - 其余属性按 setAttribute 设置，布尔 true 写成空属性、false/undefined/null 忽略。
 */

export type Child = Node | string | number | null | undefined | false | readonly Child[];
export type Attrs = Record<string, unknown>;

const PROPS = new Set([
  'value',
  'checked',
  'disabled',
  'selected',
  'readOnly',
  'indeterminate',
  'open',
  'multiple',
  'required',
  'hidden',
  'maxLength',
]);

function appendChildren(el: Node, children: readonly Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) {
      appendChildren(el, c);
    } else {
      el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    }
  }
}

function applyAttrs(el: Element, attrs: Attrs): void {
  for (const key of Object.keys(attrs)) {
    const v = attrs[key];
    if (v === undefined || v === null) continue;
    if (key === 'class' || key === 'className') {
      el.className = String(v);
    } else if (key === 'dataset') {
      Object.assign((el as HTMLElement).dataset, v as Record<string, string>);
    } else if (key === 'style') {
      Object.assign((el as HTMLElement).style, v as Partial<CSSStyleDeclaration>);
    } else if (key === 'text') {
      el.textContent = String(v);
    } else if (key.startsWith('on') && key.length > 2 && typeof v === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), v as EventListener);
    } else if (PROPS.has(key)) {
      (el as unknown as Record<string, unknown>)[key] = v;
    } else if (typeof v === 'boolean') {
      if (v) el.setAttribute(key, '');
    } else {
      el.setAttribute(key, String(v));
    }
  }
}

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  appendChildren(el, children);
  if (attrs) applyAttrs(el, attrs);
  return el;
}
