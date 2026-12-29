import { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import ContentDeskPage, { ContentDeskProjectPage } from './ContentDeskPage';
import { localizedPath, useLocale } from './locale';
import './reference.css';

function Reference() {
  const locale = useLocale();
  const { pathname } = useLocation();
  const page = pathname.includes('/projects') ? '/projects/content-desk' : '/content-desk';
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  return <>
    <nav className="reference-nav" aria-label={locale === 'en' ? 'Language' : 'Język'}>
      <Link to={localizedPath(page, 'pl')} hrefLang="pl" aria-current={locale === 'pl' ? 'page' : undefined}>Polski</Link>
      <Link to={localizedPath(page, 'en')} hrefLang="en" aria-current={locale === 'en' ? 'page' : undefined}>English</Link>
    </nav>
    <Routes>
      <Route path="/content-desk" element={<ContentDeskPage/>}/>
      <Route path="/en/content-desk" element={<ContentDeskPage/>}/>
      <Route path="/projects/content-desk" element={<ContentDeskProjectPage/>}/>
      <Route path="/en/projects/content-desk" element={<ContentDeskProjectPage/>}/>
      <Route path="*" element={<Navigate to={localizedPath(page, locale)} replace/>}/>
    </Routes>
  </>;
}

createRoot(document.getElementById('root')!).render(<BrowserRouter><Reference/></BrowserRouter>);
