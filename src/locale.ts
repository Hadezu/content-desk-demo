import { useLocation } from 'react-router-dom';

type Locale = 'en' | 'pl';

export function useLocale(): Locale {
  return /^\/en(?:\/|$)/.test(useLocation().pathname) ? 'en' : 'pl';
}

export function localizedPath(path: string, locale: Locale) {
  const local = (locale === 'en' ? '/en' : '') + (path === '/' && locale === 'en' ? '' : path);
  return path.startsWith('/services/') ? 'https://work.matiushkin.com' + local : local;
}
