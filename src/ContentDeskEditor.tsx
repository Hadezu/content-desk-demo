import { useEffect, useState, type FormEvent } from 'react';
import {
  CONTENT_DESK_LIMITS as limits, type ContentDeskBlock, type ContentDeskContent,
  type ContentDeskDocument, type ContentDeskLocale, type ContentDeskMedia,
} from './content-desk-contract';
import type { DeskCopy } from './content-desk-copy';
import { deskDraftExpiry, discardDeskDraft, readDeskDraft, writeDeskDraft, type DeskDraftScope } from './content-desk-drafts';

export type DeskEditorDraftState = {key: string; phase: 'clean' | 'pending' | 'stored' | 'unprotected'};

export function deskHead(document: ContentDeskDocument, revision = document.currentRevision) {
  return document.revisions.find(item => item.revision === revision);
}

export function emptyDeskPage(): ContentDeskContent {
  const translation = () => ({title: '', summary: '', blocks: [{type: 'paragraph' as const, text: ''}]});
  return {slug: '', parentId: null, order: 0, translations: {pl: translation(), en: translation()}};
}

function freshBlock(type: ContentDeskBlock['type']): ContentDeskBlock {
  switch (type) {
    case 'heading': case 'paragraph': return {type, text: ''};
    case 'list': return {type, items: ['']};
    case 'link': return {type, text: '', href: ''};
    case 'image': return {type, mediaId: '', alt: ''};
  }
}

type Props = {
  c: DeskCopy; initial: ContentDeskContent; locale: ContentDeskLocale; locked: boolean;
  documentId?: string; documents: ContentDeskDocument[]; media: ContentDeskMedia[];
  draftKey: string; scope: DeskDraftScope; onDraftState: (state: DeskEditorDraftState) => void;
  canSave?: boolean; onSave: (content: ContentDeskContent) => void;
};

export function ContentDeskEditor({
  c, initial, locale, locked, documentId, documents, media, draftKey, scope, onDraftState, canSave = true, onSave,
}: Props) {
  const [language, setLanguage] = useState(locale);
  const [value, setValue] = useState(initial);
  const [type, setType] = useState<ContentDeskBlock['type']>('paragraph');
  const [incompleteForm, setIncompleteForm] = useState(false);
  const [recovery, setRecovery] = useState(() => readDeskDraft(scope));
  const [storageIssue, setStorageIssue] = useState(false);
  const [copyVisible, setCopyVisible] = useState(false);
  const current = value.translations[language];
  const pending = recovery.kind === 'matching' || recovery.kind === 'stale' ? recovery.draft : undefined;
  const dirty = JSON.stringify(value) !== JSON.stringify(initial);
  const phase = pending ? 'pending' : dirty ? storageIssue ? 'unprotected' : 'stored' : 'clean';
  const formLocked = locked || Boolean(pending);
  useEffect(() => onDraftState({key: draftKey, phase}), [draftKey, phase, onDraftState]);

  useEffect(() => {
    if (!pending) return;
    const timer = window.setTimeout(
      () => setRecovery(readDeskDraft(scope)), Math.max(0, deskDraftExpiry(pending) - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [scope, pending]);

  function update(next: ContentDeskContent) {
    setValue(next);
    setIncompleteForm(false);
    const reset = JSON.stringify(next) === JSON.stringify(initial);
    const stored = reset ? discardDeskDraft(scope) : writeDeskDraft(scope, next) === 'storage';
    setStorageIssue(!stored);
    setRecovery(reset && !stored ? readDeskDraft(scope) : {kind: 'empty'});
  }
  function focusFields() {
    requestAnimationFrame(() => document.getElementById('desk-content-fields')?.focus());
  }
  function resolveDraft(restore: boolean) {
    if (restore) {
      const currentCopy = readDeskDraft(scope);
      if (currentCopy.kind !== 'matching') {
        setRecovery(currentCopy);
        return;
      }
      setValue(currentCopy.draft.content);
      setStorageIssue(currentCopy.location === 'memory');
    } else if (!discardDeskDraft(scope)) {
      setRecovery(readDeskDraft(scope));
      setStorageIssue(true);
      return;
    } else {
      setStorageIssue(false);
    }
    setRecovery({kind: 'empty'});
    focusFields();
  }
  function toggleCopy() {
    const currentCopy = readDeskDraft(scope);
    setRecovery(currentCopy);
    setCopyVisible(currentCopy.kind === 'stale' && !copyVisible);
  }
  function translate(next: typeof current) {
    update({...value, translations: {...value.translations, [language]: next}});
  }
  function block(index: number, next: ContentDeskBlock) {
    translate({...current, blocks: current.blocks.map((item, position) => position === index ? next : item)});
  }
  function move(index: number, direction: -1 | 1) {
    const blocks = [...current.blocks];
    [blocks[index], blocks[index + direction]] = [blocks[index + direction], blocks[index]];
    translate({...current, blocks});
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (formLocked || !canSave || !dirty) return;
    const incomplete = (['pl', 'en'] as const).find(lang => {
      const {title, summary, blocks} = value.translations[lang];
      return !title.trim() || !summary.trim() || blocks.some(item => {
        if (item.type === 'list') return item.items.some(row => !row.trim());
        if (item.type === 'image') return !item.mediaId || !item.alt.trim();
        return !item.text.trim() || (item.type === 'link' && !item.href.trim());
      });
    });
    if (incomplete) {
      setIncompleteForm(true);
      setLanguage(incomplete);
      focusFields();
      return;
    }
    onSave(value);
  }
  return <form className="cd-editor" onSubmit={submit}>
    {pending && <section className="cd-local-draft" aria-labelledby="desk-local-draft-title">
      <h3 id="desk-local-draft-title">{recovery.kind === 'stale' ? c.localDraft.stale : c.localDraft.available}</h3>
      <p>{recovery.kind === 'stale' ? c.localDraft.newer : c.localDraft.availableDetail}</p>
      {(recovery.kind === 'matching' || recovery.kind === 'stale') && recovery.location === 'memory' &&
        <p className="cd-form-error">{c.localDraft.memory}</p>}
      {recovery.kind === 'stale' && copyVisible &&
        <label>{c.localDraft.content}<textarea readOnly rows={8} spellCheck={false}
          value={JSON.stringify(pending.content, null, 2)}/></label>
      }
      <div className="cd-actions">
        {recovery.kind === 'matching' &&
          <button type="button" className="cd-primary" disabled={locked} onClick={() => resolveDraft(true)}>{c.localDraft.restore}</button>}
        {recovery.kind === 'stale' &&
          <button type="button" aria-expanded={copyVisible} onClick={toggleCopy}>{c.localDraft.view}</button>}
        <button type="button" disabled={locked} onClick={() => resolveDraft(false)}>{c.localDraft.discard}</button>
      </div>
    </section>}
    {recovery.kind === 'invalid' && <p className="cd-form-error">{c.localDraft.invalid}</p>}
    {storageIssue && <p className="cd-form-error" aria-live="polite">
      {dirty ? c.localDraft.unprotected : c.localDraft.couldNotClear}
    </p>}
    <fieldset disabled={formLocked}>
      <legend>{c.pages}</legend>
      <div className="cd-fields cd-fields--navigation">
        <label>{c.slug}<input required maxLength={limits.slugCharacters} pattern="[a-z0-9]+(?:-[a-z0-9]+)*"
          value={value.slug} onChange={event => update({...value, slug: event.target.value})}/></label>
        <label>{c.parent}<select value={value.parentId ?? ''} onChange={event => update({...value, parentId: event.target.value || null})}>
          <option value="">{c.root}</option>
          {documents.filter(item => item.id !== documentId).map(item =>
            <option key={item.id} value={item.id}>{deskHead(item)?.content.translations[locale].title}</option>)}
        </select></label>
        <label>{c.order}<input type="number" min={0} max={limits.navigationOrder} required value={value.order}
          onChange={event => update({...value, order: Number(event.target.value)})}/></label>
      </div>
    </fieldset>
    <fieldset disabled={formLocked} id="desk-content-fields" tabIndex={-1}>
      <legend>{c.contentLanguage}</legend>
      <label className="cd-language"><select aria-label={c.contentLanguage} value={language}
        onChange={event => setLanguage(event.target.value === 'pl' ? 'pl' : 'en')}>
        <option value="pl" lang="pl">Polski</option>
        <option value="en" lang="en">English</option>
      </select></label>
      <div className="cd-fields">
        <label>{c.title}<input required value={current.title} maxLength={limits.titleCharacters}
          onChange={event => translate({...current, title: event.target.value})}/></label>
        <label>{c.summary}<textarea required rows={2} value={current.summary} maxLength={limits.summaryCharacters}
          onChange={event => translate({...current, summary: event.target.value})}/></label>
      </div>
      <ol className="cd-blocks">{current.blocks.map((item, index) => <li key={index}>
        <fieldset>
          <legend>{c.block} {index + 1} · {c.types[item.type]}</legend>
          {(item.type === 'heading' || item.type === 'paragraph' || item.type === 'link') &&
            <label>{c.text}<textarea required rows={item.type === 'paragraph' ? 3 : 1} value={item.text}
              maxLength={item.type === 'heading' ? limits.headingCharacters : item.type === 'link' ? limits.linkTextCharacters : limits.paragraphCharacters}
              onChange={event => block(index, {...item, text: event.target.value})}/></label>}
          {item.type === 'link' && <label>{c.href}<input required maxLength={limits.linkUrlCharacters} value={item.href}
            placeholder="/… · https://…" onChange={event => block(index, {...item, href: event.target.value})}/></label>}
          {item.type === 'image' && <>
            <label>{c.image}<select required value={item.mediaId} onChange={event => {
              const asset = media.find(candidate => candidate.id === event.target.value);
              block(index, {type: 'image', mediaId: event.target.value, alt: item.alt || asset?.alt || ''});
            }}>
              <option value="">{c.choose}</option>
              {media.map(asset => <option key={asset.id} value={asset.id}>{asset.filename}</option>)}
            </select></label>
            <label>{c.alt}<input required maxLength={limits.altCharacters} value={item.alt}
              onChange={event => block(index, {...item, alt: event.target.value})}/></label>
          </>}
          {item.type === 'list' && <>
            {item.items.map((row, rowIndex) => <div className="cd-list-item" key={rowIndex}>
              <label>{c.item} {rowIndex + 1}<input required value={row} maxLength={limits.listItemCharacters}
                onChange={event => block(index, {...item, items: item.items.map((entry, i) => rowIndex === i ? event.target.value : entry)})}/></label>
              <button type="button" disabled={item.items.length === 1} onClick={() =>
                block(index, {...item, items: item.items.filter((_, i) => rowIndex !== i)})}>{c.remove}</button>
            </div>)}
            <button type="button" disabled={item.items.length === limits.listItems} onClick={() =>
              block(index, {...item, items: [...item.items, '']})}>{c.addItem}</button>
          </>}
          <div className="cd-actions">
            <button type="button" disabled={index === 0} onClick={() => move(index, -1)}>{c.earlier}</button>
            <button type="button" disabled={index === current.blocks.length - 1} onClick={() => move(index, 1)}>{c.later}</button>
            <button type="button" disabled={current.blocks.length === 1} onClick={() =>
              translate({...current, blocks: current.blocks.filter((_, i) => i !== index)})}>{c.remove}</button>
          </div>
        </fieldset>
      </li>)}</ol>
      <div className="cd-actions">
        <label>{c.blockType}<select value={type} onChange={event => setType(event.target.value as ContentDeskBlock['type'])}>
          {Object.entries(c.types).map(([name, text]) => <option key={name} value={name}>{text}</option>)}
        </select></label>
        <button type="button" disabled={current.blocks.length >= limits.blocksPerLocale}
          onClick={() => translate({...current, blocks: [...current.blocks, freshBlock(type)]})}>{c.add}</button>
      </div>
    </fieldset>
    {incompleteForm && <p className="cd-form-error" role="alert">{c.completeLanguages}</p>}
    <div className="cd-actions">
      <button className="cd-primary" type="submit" disabled={formLocked || !canSave || !dirty}>{c.save}</button>
      <button type="button" disabled={formLocked || !dirty} onClick={() => update(initial)}>{c.discard}</button>
    </div>
  </form>;
}
