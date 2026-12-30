import type { ReactNode } from 'react';
import {
  contentDeskMediaPath,
  type ContentDeskBlock,
  type ContentDeskLocale,
  type ContentDeskRevision,
  type ContentDeskWorkspace,
} from './content-desk-contract';
import type { DeskCopy } from './content-desk-copy';

type Props = {
  c: DeskCopy;
  locale: ContentDeskLocale;
  workspace: ContentDeskWorkspace;
  revision: ContentDeskRevision;
  publication?: ContentDeskRevision;
};

function blockValue(block: ContentDeskBlock, c: DeskCopy, workspace: ContentDeskWorkspace, interfaceLanguage: ContentDeskLocale) {
  let content: ReactNode;
  switch (block.type) {
    case 'heading':
    case 'paragraph':
      content = block.text;
      break;
    case 'list':
      content = <ul>{block.items.map((item, index) => <li key={index}>{item}</li>)}</ul>;
      break;
    case 'link':
      content = <><span>{block.text}</span><code>{block.href}</code></>;
      break;
    case 'image': {
      const image = workspace.media.find(asset => asset.id === block.mediaId);
      content = <>{image && <>
        <img src={contentDeskMediaPath(workspace.id, image.id)} alt="" width={image.width} height={image.height} loading="lazy"/>
        <span>{image.filename}</span>
      </>}
        <span lang={interfaceLanguage}>{c.alt}</span><span>{block.alt}</span>
      </>;
      break;
    }
  }
  return <><small lang={interfaceLanguage}>{c.types[block.type]}</small>{content}</>;
}

function Change({c, label, before, after, language}: {
  c: DeskCopy; label: string; before?: ReactNode; after?: ReactNode; language?: ContentDeskLocale;
}) {
  return <div className="cd-change">
    <h5>{label}</h5>
    <dl className="cd-compare-columns">
      <div><dt>{c.comparison.public}</dt><dd lang={language}>{before ?? '—'}</dd></div>
      <div><dt>{c.comparison.current}</dt><dd lang={language}>{after ?? '—'}</dd></div>
    </dl>
  </div>;
}

export default function ContentDeskComparison({c, locale, workspace, revision, publication}: Props) {
  if (publication?.revision === revision.revision) return null;
  const before = publication?.content;
  const after = revision.content;
  function parentLabel(id: string | null) {
    if (id === null) return c.root;
    const parent = workspace.documents.find(item => item.id === id);
    if (!parent) return;
    const number = parent.publishedRevision ?? parent.currentRevision;
    const content = parent.revisions.find(item => item.revision === number)?.content;
    if (!content) return;
    const label = `${content.translations[locale].title} · /${content.slug}`;
    return parent.publishedRevision === null ? `${label} (${c.unpublished})` : label;
  }
  const navigation = [
    {label: c.slug, from: before?.slug, to: after.slug, changed: before?.slug !== after.slug},
    {label: c.parent, from: before && parentLabel(before.parentId), to: parentLabel(after.parentId),
      changed: before?.parentId !== after.parentId},
    {label: c.order, from: before?.order, to: after.order, changed: before?.order !== after.order},
  ].filter(item => item.changed);
  const languages = (['pl', 'en'] as const).map(language => {
    const previous = before?.translations[language];
    const current = after.translations[language];
    const fields = (['title', 'summary'] as const).filter(field => previous?.[field] !== current[field]);
    // Positions carry reading order in the published document, including moved blocks.
    const positions = Array.from({length: Math.max(previous?.blocks.length ?? 0, current.blocks.length)}, (_, index) => index)
      .filter(index => JSON.stringify(previous?.blocks[index]) !== JSON.stringify(current.blocks[index]));
    return {language, previous, current, fields, positions};
  }).filter(group => group.fields.length || group.positions.length);

  return <details className="cd-comparison">
    <summary>{c.comparison.open}</summary>
    <p>{c.comparison.description}</p>
    <div className="cd-compare-columns cd-compare-headings">
      <h3>{publication ? c.comparison.public + ' r' + publication.revision : c.unpublished}</h3>
      <h3>{c.comparison.current} r{revision.revision}</h3>
    </div>
    {!navigation.length && !languages.length && <p>{c.comparison.same}</p>}
    {navigation.length > 0 && <section>
      <h4>{c.comparison.navigation}</h4>
      {navigation.map(field => <Change key={field.label} c={c} label={field.label} before={field.from} after={field.to}/>)}
    </section>}
    {languages.map(({language, previous, current, fields, positions}) => <section key={language}>
      <h4 lang={language}>{language === 'pl' ? 'Polski' : 'English'}</h4>
      {fields.map(field => <Change key={field} c={c} language={language} label={c[field]} before={previous?.[field]} after={current[field]}/>)}
      {positions.map(index => {
        const oldBlock = previous?.blocks[index];
        const newBlock = current.blocks[index];
        return <Change key={index} c={c} language={language} label={c.block + ' ' + (index + 1)}
          before={oldBlock && blockValue(oldBlock, c, workspace, locale)} after={newBlock && blockValue(newBlock, c, workspace, locale)}/>;
      })}
    </section>)}
  </details>;
}
