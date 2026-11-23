/** Minimal DOM helpers for the extension pages (no framework, see AGENTS.md). */

type Attrs = Record<string, string | boolean | number | undefined | null>;
type Child = Node | string | null | undefined | false;

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (name === 'class') node.className = String(value);
    else if (name === 'text') node.textContent = String(value);
    else node.setAttribute(name, value === true ? '' : String(value));
  }
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    node.append(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

export function megabytes(bytes: number): string {
  const value = Math.max(0, bytes) / 1_000_000;
  return `${value >= 99.5 ? Math.round(value) : Math.round(value * 10) / 10} MB`;
}

/** Opens a URL in a new tab (extension pages may also open chrome:// pages this way). */
export function openTab(url: string): void {
  try {
    void chrome.tabs.create({ url });
  } catch {
    window.open(url, '_blank', 'noopener');
  }
}
