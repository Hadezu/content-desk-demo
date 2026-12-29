// Standalone adapter for the public portfolio's contextual enquiry link.
export function inquiryHref(pathname: string, _search: string, locale: 'en' | 'pl') {
  const url = new URL(locale === 'en' ? '/en/contact' : '/contact', 'https://work.matiushkin.com');
  url.searchParams.set('service', 'internal-applications');
  url.searchParams.set('example', pathname.replace(/^\/(?:en\/)?/, ''));
  return url.href;
}
