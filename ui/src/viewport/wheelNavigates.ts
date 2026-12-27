/** A wheel navigates the view when it lands on the canvas or inside an SVG overlay of the viewport's host. */
export function wheelNavigates(target: EventTarget | null, canvas: EventTarget, host: { parentElement?: Element | null; contains: (n: Node) => boolean }): boolean {
  if (target === canvas) return true;
  const node = target as Element | null;
  const svg = typeof node?.closest === 'function' ? node.closest('svg') : null;
  return !!svg && (host.contains(svg) ||
    // Grips sit beside the canvas host. Do not steal wheel events over other controls.
    (!!host.parentElement && svg.parentElement === host.parentElement && svg.classList.contains('grip-overlay')));
}
