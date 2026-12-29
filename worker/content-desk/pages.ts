import {
  contentDeskMediaPath,
  contentDeskPreviewPath,
  contentDeskPublicMediaPath,
  contentDeskPublicPath,
  type ContentDeskBlock,
  type ContentDeskDocument,
  type ContentDeskLocale,
  type ContentDeskRevision,
} from '../../src/content-desk-contract';
import { escapeHtml as escape } from '../native/report-html';
import { blocksReference, selectedRevision, type StoredWorkspace } from './workspace';

const pageStyles = `
  :root{font:16px/1.6 system-ui,sans-serif;color:#142720;background:#f1f5ee}
  *{box-sizing:border-box}body{margin:0}a{color:#16564a}a:focus-visible{outline:2px solid #22665b;outline-offset:3px}
  .bar,main,footer{max-width:70rem;margin:auto;padding:1.5rem clamp(1rem,5vw,4rem)}
  .bar{display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:1rem}
  nav ul{padding-left:1.35rem;margin:.25rem 0}nav [aria-current=page]{font-weight:750}
  article{background:#fff;border:1px solid #becec3;border-radius:.9rem;padding:clamp(1.25rem,5vw,4rem)}
  h1{font-size:clamp(2rem,6vw,4rem);line-height:1.08;margin:.2rem 0 1rem;overflow-wrap:anywhere}
  h2{line-height:1.2}.summary{color:#354e44;max-width:45ch;font-size:1.15rem}
  .badge{color:#2e6050;font-size:.92rem;font-weight:700;margin-bottom:.3rem}
  img{max-width:100%;height:auto;border-radius:.4rem}footer{color:#354e44}
`;

const copy = {
  en: {
    navigation: 'Published pages', switchLanguage: 'Polski', demo: 'Content Desk · Synthetic demo',
    preview: 'Protected preview', public: 'Published page',
    expiry: 'Demonstration workspace and content expire after 24 hours.',
  },
  pl: {
    navigation: 'Opublikowane strony', switchLanguage: 'English', demo: 'Content Desk · Dane syntetyczne',
    preview: 'Chroniony podgląd', public: 'Opublikowana strona',
    expiry: 'Przestrzeń demonstracyjna i jej treści wygasają po 24 godzinach.',
  },
};

function livePages(state: StoredWorkspace) {
  return state.documents.flatMap(document => {
    const revision = selectedRevision(document, document.publishedRevision);
    return revision ? [{ document, revision }] : [];
  }).sort((left, right) => left.revision.content.order - right.revision.content.order ||
    left.revision.content.slug.localeCompare(right.revision.content.slug));
}

export function publishedPage(state: StoredWorkspace, slug: string) {
  return livePages(state).find(item => item.revision.content.slug === slug);
}

export function isPublicMedia(state: StoredWorkspace, mediaId: string) {
  return livePages(state).some(({ revision }) => blocksReference(revision.content, mediaId));
}

function navigation(state: StoredWorkspace, locale: ContentDeskLocale, current: string) {
  const pages = livePages(state);
  function tree(parent: string | null): string {
    const children = pages.filter(item => item.revision.content.parentId === parent);
    if (!children.length) return '';
    return '<ul>' + children.map(({ document, revision }) => {
      const { slug, translations } = revision.content;
      const href = contentDeskPublicPath(state.id, locale, slug);
      return `<li><a href="${escape(href)}"${current === document.id ? ' aria-current="page"' : ''}>${escape(translations[locale].title)}</a>${tree(document.id)}</li>`;
    }).join('') + '</ul>';
  }
  return `<nav aria-label="${copy[locale].navigation}">${tree(null)}</nav>`;
}

function renderBlock(state: StoredWorkspace, block: ContentDeskBlock, preview: boolean) {
  switch (block.type) {
    case 'heading':
      return '<h2>' + escape(block.text) + '</h2>';
    case 'paragraph':
      return '<p>' + escape(block.text) + '</p>';
    case 'list':
      return '<ul>' + block.items.map(item => '<li>' + escape(item) + '</li>').join('') + '</ul>';
    case 'link':
      return `<p><a href="${escape(block.href)}">${escape(block.text)}</a></p>`;
    case 'image': {
      const media = state.media.find(item => item.id === block.mediaId)!;
      const href = preview ? contentDeskMediaPath(state.id, media.id) : contentDeskPublicMediaPath(state.id, media.id);
      return `<figure><img src="${escape(href)}" alt="${escape(block.alt)}" width="${media.width}" height="${media.height}"></figure>`;
    }
  }
}

export function documentHtml(state: StoredWorkspace, document: ContentDeskDocument, revision: ContentDeskRevision, locale: ContentDeskLocale, preview = false) {
  const { title, summary, blocks } = revision.content.translations[locale];
  const other = locale === 'en' ? 'pl' : 'en';
  const languagePath = preview ? contentDeskPreviewPath(state.id, document.id, revision.revision, other) :
    contentDeskPublicPath(state.id, other, revision.content.slug);
  const labels = copy[locale];
  return `<!doctype html>
<html lang="${locale}">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><meta name="description" content="${escape(summary)}">
<title>${escape(title)} · Content Desk</title><style>${pageStyles}</style></head>
<body>
<header class="bar"><div><strong>${labels.demo}</strong>${navigation(state, locale, preview ? '' : document.id)}</div>
<a href="${escape(languagePath)}" hreflang="${other}" lang="${other}">${labels.switchLanguage}</a></header>
<main><article><p class="badge">${preview ? labels.preview : labels.public}</p><h1>${escape(title)}</h1>
<p class="summary">${escape(summary)}</p>${blocks.map(block => renderBlock(state, block, preview)).join('')}</article></main>
<footer>${labels.expiry}</footer>
</body></html>`;
}
