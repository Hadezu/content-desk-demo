export function guardDeskNavigation(message: string) {
  const path = window.location.pathname;
  const beforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();

  function click(event: MouseEvent) {
    if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[data-discover][href]') : null;
    if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self')) return;
    const target = new URL(link.href);
    if (target.origin !== window.location.origin || target.pathname === path || window.confirm(message)) return;
    event.preventDefault();
    event.stopPropagation();
  }

  window.addEventListener('beforeunload', beforeUnload);
  document.addEventListener('click', click, true);
  return () => {
    window.removeEventListener('beforeunload', beforeUnload);
    document.removeEventListener('click', click, true);
  };
}
