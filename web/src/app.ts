/** 应用入口：hash 路由、导航折叠、主题切换。 */
import { accountsPage } from './pages/accounts';
import { overviewPage } from './pages/overview';
import { rulesPage } from './pages/rules';
import { runsPage } from './pages/runs';
import { settingsPage } from './pages/settings';
import { startRouter, type RouteTable } from './router';

const pages: RouteTable = {
  overview: overviewPage,
  accounts: accountsPage,
  rules: rulesPage,
  runs: runsPage,
  settings: settingsPage,
};

const root = document.getElementById('app');
if (root) startRouter(root, pages, 'overview');

// ---------- 手机端导航折叠 ----------

const nav = document.getElementById('nav');
const navToggle = document.getElementById('nav-toggle');
navToggle?.addEventListener('click', () => {
  const open = nav?.classList.toggle('open') ?? false;
  navToggle.setAttribute('aria-expanded', String(open));
});
nav?.addEventListener('click', (e) => {
  if (e.target instanceof Element && e.target.closest('a')) {
    nav.classList.remove('open');
    navToggle?.setAttribute('aria-expanded', 'false');
  }
});

// ---------- 深浅色切换：无偏好时跟随系统 ----------

const THEME_KEY = 'sci-theme';
const media = window.matchMedia('(prefers-color-scheme: dark)');
const themeBtn = document.getElementById('theme-toggle');

const SUN =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>';
const MOON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';

function storedTheme(): 'light' | 'dark' | null {
  try {
    const v = localStorage.getItem(THEME_KEY);
    return v === 'light' || v === 'dark' ? v : null;
  } catch {
    return null;
  }
}

function effectiveTheme(): 'light' | 'dark' {
  return storedTheme() ?? (media.matches ? 'dark' : 'light');
}

function applyTheme() {
  const t = effectiveTheme();
  document.documentElement.dataset.theme = t;
  if (themeBtn) {
    themeBtn.innerHTML = t === 'dark' ? SUN : MOON;
    themeBtn.title = t === 'dark' ? '切换到浅色' : '切换到深色';
  }
}

themeBtn?.addEventListener('click', () => {
  const next = effectiveTheme() === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    /* 隐私模式下忽略 */
  }
  applyTheme();
});
media.addEventListener('change', () => {
  if (storedTheme() === null) applyTheme();
});
applyTheme();

