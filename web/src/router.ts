/** hash 路由：#/overview、#/accounts、#/rules、#/push、#/runs、#/settings。 */
import { h } from './dom';
import { errorMessage } from './ui';

export type Cleanup = () => void;

/** 页面模块：mount 渲染到容器，返回可选的清理函数（定时器、监听等）。 */
export interface Page {
  mount(root: HTMLElement): Cleanup | void;
}

export type RouteTable = Record<string, Page>;

export function currentRoute(pages: RouteTable, defaultRoute: string): string {
  const m = /^#\/([a-zA-Z0-9_-]*)/.exec(location.hash);
  const name = m?.[1] ?? '';
  return Object.prototype.hasOwnProperty.call(pages, name) ? name : defaultRoute;
}

export function startRouter(root: HTMLElement, pages: RouteTable, defaultRoute: string): void {
  let cleanup: Cleanup | undefined;

  const highlight = (name: string) => {
    document.querySelectorAll<HTMLElement>('nav a[data-route]').forEach((a) => {
      if (a.dataset.route === name) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  };

  const render = () => {
    const name = currentRoute(pages, defaultRoute);
    if (location.hash !== `#/${name}`) history.replaceState(null, '', `#/${name}`);
    highlight(name);
    if (cleanup) {
      try {
        cleanup();
      } catch (e) {
        console.warn('页面清理失败', e);
      }
      cleanup = undefined;
    }
    root.replaceChildren();
    try {
      const page = pages[name];
      if (!page) throw new Error(`未知路由：${name}`);
      cleanup = page.mount(root) ?? undefined;
    } catch (e) {
      console.error(e);
      root.append(
        h(
          'div',
          { class: 'card' },
          h('h2', null, '页面渲染失败'),
          h('pre', { class: 'mono' }, errorMessage(e)),
          h('div', { class: 'card-actions' }, h('button', { class: 'btn', onClick: () => location.reload() }, '重新加载')),
        ),
      );
    }
    window.scrollTo(0, 0);
  };

  window.addEventListener('hashchange', render);
  render();
}
