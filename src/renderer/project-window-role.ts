export const projectWindowId = typeof window === 'undefined'
  ? null
  : new URLSearchParams(window.location.search).get('projectWindow');
