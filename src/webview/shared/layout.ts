/**
 * Measures the real rendered height of a row by mounting a hidden probe with
 * the row's class. This resolves em/calc CSS values, so virtual-list spacing
 * always matches the actual layout even when the editor font size changes.
 */
export function measureHeight(className: string, parent: HTMLElement, fallback: number): number {
  const probe = document.createElement('div');
  probe.className = className;
  probe.style.visibility = 'hidden';
  probe.style.position = 'absolute';
  probe.style.pointerEvents = 'none';
  parent.append(probe);
  const height = probe.getBoundingClientRect().height;
  probe.remove();
  return height > 0 ? Math.ceil(height) : fallback;
}
