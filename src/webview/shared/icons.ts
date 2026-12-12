/**
 * IntelliJ Platform icons are served from `resources/icons` through a webview
 * URI base passed by the host as `data-icon-base` on <body>. Each icon has a
 * light and a `_dark` variant; the active VS Code theme class decides.
 */
let iconBase = '';
const DARK_THEME_CLASSES = ['vscode-dark', 'vscode-high-contrast'];

function isDarkTheme(): boolean {
  return DARK_THEME_CLASSES.some((name) => document.body.classList.contains(name));
}

export function initIcons(): void {
  iconBase = document.body.dataset['iconBase'] ?? '';
  new MutationObserver(() => {
    for (const img of document.querySelectorAll<HTMLImageElement>('img.icon')) updateIcon(img);
  }).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  hydrateIcons();
}

export function icon(name: string): HTMLImageElement {
  const img = document.createElement('img');
  img.className = 'icon';
  img.alt = '';
  img.setAttribute('aria-hidden', 'true');
  img.dataset['icon'] = name;
  updateIcon(img);
  return img;
}

export function hydrateIcons(): void {
  for (const element of document.querySelectorAll<HTMLElement>('[data-icon-name]')) {
    if (element.querySelector(':scope > img.icon')) continue;
    element.prepend(icon(element.dataset['iconName'] as string));
  }
}

function updateIcon(img: HTMLImageElement): void {
  const name = img.dataset['icon'];
  if (!name) return;
  img.src = `${iconBase}/${name}${isDarkTheme() ? '_dark' : ''}.svg`;
}
