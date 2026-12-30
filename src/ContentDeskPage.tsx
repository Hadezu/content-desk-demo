import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { inquiryHref } from './BuyerJourney';
import { localizedPath, useLocale } from './locale';
import ContentDeskComparison from './ContentDeskComparison';
import { ContentDeskEditor, deskHead, emptyDeskPage, type DeskEditorDraftState } from './ContentDeskEditor';
import { deskCopy, contentDeskPath, contentDeskProjectPath, type DeskCopy } from './content-desk-copy';
import { DeskRequestError, deskRequest, readDemoPng } from './content-desk-client';
import { guardDeskNavigation } from './content-desk-navigation';
import { discardDeskDraft, discardWorkspaceDeskDrafts, hasDeskDraftInMemory, readDeskDraft, type DeskDraftScope } from './content-desk-drafts';
import {
  CONTENT_DESK_API as api, CONTENT_DESK_LIMITS as limits, CONTENT_DESK_ROLES as roles,
  contentDeskMediaPath, contentDeskPreviewPath, contentDeskPublicPath, contentDeskWorkspacePath,
  type ContentDeskBackup, type ContentDeskCommand, type ContentDeskCommandResult, type ContentDeskCreated,
  type ContentDeskDocument, type ContentDeskLocale, type ContentDeskMutation, type ContentDeskSession,
} from './content-desk-contract';
import './content-desk.css';

type Status = {message: string; detail?: string; error?: boolean; conflict?: boolean; clearSession?: boolean};
const hiddenKeys = '••••••••••••';
const editorSelections = new Map<string, string>();
const inTabMutations = new Map<string, ContentDeskMutation>();

function failure(c: DeskCopy, error: unknown): Status {
  if (!(error instanceof DeskRequestError)) return {message: c.failure, error: true};
  if (error.code === 'session_changed') return {message: c.sessionChanged, error: true, clearSession: true};
  if (error.status === 409) return {message: c.conflict, error: true, conflict: true};
  if ([401, 403, 404].includes(error.status)) return {message: c.denied, error: true};
  const invalid = error.status === 422 || error.status === 400 || error.status === 413;
  return {message: invalid ? c.invalid : c.failure, detail: invalid ? error.message : undefined, error: true};
}

function DeskBreadcrumb({project = false}: {project?: boolean}) {
  const locale = useLocale();
  const english = locale === 'en';
  return <nav className="commercial-breadcrumbs" aria-label={english ? 'Breadcrumb' : 'Ścieżka nawigacji'}>
    <Link to={localizedPath('/', locale)}>{english ? 'Home' : 'Strona główna'}</Link><span aria-hidden="true">/</span>
    <Link to={localizedPath(project ? '/projects' : contentDeskProjectPath, locale)}>
      {project ? english ? 'Projects' : 'Realizacje' : deskCopy[locale].name}
    </Link><span aria-hidden="true">/</span>
    <span aria-current="page">{project ? deskCopy[locale].name : deskCopy[locale].workspaceTitle}</span>
  </nav>;
}

export function ContentDeskProjectPage() {
  const locale = useLocale();
  const c = deskCopy[locale].case;
  const demo = localizedPath(contentDeskPath, locale);
  const contact = inquiryHref(localizedPath(contentDeskProjectPath, locale), '', locale);
  return <main className="cd-page cd-case"><div className="shell">
    <DeskBreadcrumb project/>
    <header className="cd-heading">
      <p className="cd-kicker">{c.status} · Content Desk</p>
      <h1>{c.title}</h1><p>{c.summary}</p>
      <div className="cd-actions">
        <Link className="cd-button cd-primary" to={demo}>{c.run}</Link>
        <Link className="cd-button" to={contact}>{c.contact}</Link>
        <a className="cd-button" href="https://github.com/Hadezu/content-desk-demo">{c.source} ↗</a>
      </div>
    </header>
    <figure className="cd-case-evidence">
      <a href={`/cases/content-desk/review-${locale}.png`} target="_blank" rel="noopener">
        <img src={`/cases/content-desk/review-${locale}.png`} width={826} height={814} loading="lazy" decoding="async" alt={c.reviewAlt}/>
      </a>
      <figcaption>{c.reviewCaption}</figcaption>
    </figure>
    <section className="cd-panel cd-journey">
      <h2>{c.walk}</h2><ol>{c.steps.map(([title, detail]) => <li key={title}><h3>{title}</h3><p>{detail}</p></li>)}</ol>
    </section>
    <div className="cd-case-grid">
      <section><h2>{c.scopeTitle}</h2><p>{c.scope}</p></section>
      <section><h2>{c.limitTitle}</h2><p>{c.limits}</p></section>
    </div>
    <section className="cd-case-close">
      <h2>{c.close}</h2>
      <div className="cd-actions">
        <Link className="cd-button cd-primary" to={contact}>{c.contact}</Link>
        <Link className="cd-button" to={localizedPath('/services/internal-applications', locale)}>{c.service} →</Link>
      </div>
    </section>
  </div></main>;
}

function AccessKeys({c, created, locked, onLogin, onNotice}: {
  c: DeskCopy; created: ContentDeskCreated; locked: boolean;
  onLogin: (workspace: string, key: string) => void; onNotice: (status: Status) => void;
}) {
  const [revealed, setRevealed] = useState(false);
  async function copy(value: string) {
    try { await navigator.clipboard.writeText(value); onNotice({message: c.copied}); }
    catch { onNotice({message: c.failure, error: true}); }
  }
  return <details className="cd-panel cd-key-panel">
    <summary>{c.access}</summary>
    <p>{c.accessHelp}</p>
    <div className="cd-field-actions">
      <label>{c.workspace}<input readOnly value={created.workspace.id} data-testid="desk-created-id"/></label>
      <button type="button" onClick={() => void copy(created.workspace.id)}>{c.copy}</button>
    </div>
    <button type="button" onClick={() => setRevealed(value => !value)}>{revealed ? c.hide : c.reveal}</button>
    {roles.map(role => <div className="cd-field-actions" key={role}>
      <label>{c.roles[role]}<input readOnly value={revealed ? created.credentials[role] : hiddenKeys} autoComplete="off"
        data-testid={'desk-key-' + role} type={revealed ? 'text' : 'password'}/></label>
      <button type="button" onClick={() => void copy(created.credentials[role])}>{c.copy}</button>
      <button type="button" disabled={locked} onClick={() => {
        setRevealed(false);
        onLogin(created.workspace.id, created.credentials[role]);
      }}>{c.enter} {c.roles[role]}</button>
    </div>)}
  </details>;
}

function WorkflowActions({c, current, role, locked, onCommand}: {
  c: DeskCopy; current: ContentDeskDocument; role: ContentDeskSession['role']; locked: boolean;
  onCommand: (command: ContentDeskCommand) => void;
}) {
  const ids = {documentId: current.id, revision: current.currentRevision};
  const previous = current.publishedRevisions.filter(revision => revision !== current.publishedRevision);
  const [target, setTarget] = useState('');
  const rollbackRevision = previous.includes(Number(target)) ? Number(target) : previous.at(-1);
  return <>
    {role === 'editor' && current.status === 'draft' &&
      <button className="cd-primary" type="button" disabled={locked} onClick={() => onCommand({type: 'submit', ...ids})}>{c.submit}</button>}
    {role === 'editor' && ['in_review', 'approved'].includes(current.status) &&
      <button type="button" disabled={locked} onClick={() => onCommand({type: 'withdraw', ...ids})}>{c.withdraw}</button>}
    {role === 'reviewer' && current.status === 'in_review' && <>
      <button className="cd-primary" type="button" disabled={locked} onClick={() => onCommand({type: 'approve', ...ids})}>{c.approve}</button>
      <form className="cd-field-actions" onSubmit={event => {
        event.preventDefault();
        const note = String(new FormData(event.currentTarget).get('note')).trim();
        if (note) onCommand({type: 'reject', ...ids, note});
      }}>
        <label>{c.reviewNote}<textarea name="note" rows={2} maxLength={limits.reviewNoteCharacters} required disabled={locked}/></label>
        <button type="submit" disabled={locked}>{c.reject}</button>
      </form>
    </>}
    {role === 'publisher' && current.status === 'approved' &&
      <button className="cd-primary" type="button" disabled={locked} onClick={() => {
        if (window.confirm(c.publishConfirm)) onCommand({type: 'publish', ...ids});
      }}>{c.publish}</button>}
    {role === 'publisher' && rollbackRevision !== undefined &&
      <div className="cd-field-actions">
        <label>{c.selectPrevious}<select disabled={locked} value={rollbackRevision} onChange={event => setTarget(event.target.value)}>
          {previous.map(revision => <option key={revision} value={revision}>r{revision}</option>)}
        </select></label>
        <button type="button" disabled={locked} onClick={() => {
          if (window.confirm(c.rollbackConfirm)) onCommand({type: 'rollback', documentId: current.id, revision: rollbackRevision});
        }}>{c.rollback}</button>
      </div>}
  </>;
}

function MediaLibrary({c, session, locked, onUpload}: {
  c: DeskCopy; session: ContentDeskSession; locked: boolean; onUpload: (file: File, alt: string) => Promise<boolean>;
}) {
  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const file = data.get('file');
    const alt = String(data.get('alt')).trim();
    if (file instanceof File && alt && await onUpload(file, alt)) form.reset();
  }
  return <section className="cd-panel" aria-labelledby="desk-media">
    <h2 id="desk-media">{c.media}</h2><p>{c.mediaHelp}</p>
    {session.workspace.media.length ? <ul className="cd-media-list">{session.workspace.media.map(asset => <li key={asset.id}>
      <img src={contentDeskMediaPath(session.workspace.id, asset.id)} alt={asset.alt} width={asset.width} height={asset.height} loading="lazy"/>
      <span>{asset.filename}</span>
    </li>)}</ul> : <p>{c.noMedia}</p>}
    {session.role === 'editor' && <form className="cd-med-form" onSubmit={upload}>
      <label>{c.png}<input name="file" type="file" accept=".png,image/png" required disabled={locked}/></label>
      <label>{c.alt}<input name="alt" required maxLength={limits.altCharacters} disabled={locked}/></label>
      <button type="submit" disabled={locked || session.workspace.media.length >= limits.media}>{c.upload}</button>
    </form>}
  </section>;
}

export default function ContentDeskPage() {
  const locale = useLocale();
  const {key: locationKey} = useLocation();
  const c = deskCopy[locale];
  const [session, setSession] = useState<ContentDeskSession>();
  const [created, setCreated] = useState<ContentDeskCreated>();
  const [selected, setSelected] = useState('');
  const [draftState, setDraftState] = useState<DeskEditorDraftState>();
  const [initial, setInitial] = useState(true);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<Status>();
  const [retry, setRetry] = useState<{id: string; mutation: ContentDeskMutation}>();
  const inFlight = useRef(false);
  const alive = useRef(false);
  const workspace = session?.workspace;
  const current = workspace?.documents.find(item => item.id === selected);
  const revision = current && deskHead(current);
  const editorWorkspace = session?.role === 'editor' ? workspace : undefined;
  const scopeFor = (documentId: string, revision: number): DeskDraftScope | undefined =>
    editorWorkspace && {workspaceId: editorWorkspace.id, expiresAt: editorWorkspace.expiresAt, documentId, revision};
  const scope = selected ? scopeFor(selected, revision?.revision ?? 0) : undefined;
  const draftKey = scope ? scope.workspaceId + '/' + scope.documentId + '/' + scope.revision : '';
  const phase = draftState?.key === draftKey ? draftState.phase : 'clean';
  const dirty = phase === 'stored' || phase === 'unprotected';
  const hasDraft = (documentId: string, revision: number) => {
    const candidate = scopeFor(documentId, revision);
    const kind = candidate && readDeskDraft(candidate).kind;
    return kind === 'matching' || kind === 'stale';
  };
  const hasNewDraft = hasDraft('new', 0);
  const hasMemoryDraft = editorWorkspace && hasDeskDraftInMemory(editorWorkspace.id);
  const publication = current && current.publishedRevision !== null ? deskHead(current, current.publishedRevision) : undefined;
  const endpoint = workspace ? contentDeskWorkspacePath(workspace.id) : '';
  const locked = initial || busy || Boolean(retry);
  const commandLocked = locked || Boolean(status?.conflict);
  const date = new Intl.DateTimeFormat(locale, {dateStyle: 'medium', timeStyle: 'short'});

  function apply(next: ContentDeskSession) {
    setSession(next);
    setSelected(id => {
      const candidate = id || (next.role === 'editor' ? editorSelections.get(next.workspace.id) : undefined);
      return (candidate === 'new' && next.role === 'editor') || next.workspace.documents.some(item => item.id === candidate)
        ? candidate ?? '' : next.workspace.documents[0]?.id ?? '';
    });
  }

  useEffect(() => {
    alive.current = true;
    const controller = new AbortController();
    deskRequest<ContentDeskSession>(api + '/session', undefined, AbortSignal.any([controller.signal, AbortSignal.timeout(12000)]))
      .then(result => {
        if (controller.signal.aborted) return;
        apply(result);
        const mutation = inTabMutations.get(result.workspace.id + '/' + result.role);
        if (mutation) {
          setRetry({id: result.workspace.id, mutation});
          setStatus({message: c.uncertain, error: true});
        }
      })
      .catch(error => {
        if (!controller.signal.aborted && !(error instanceof DeskRequestError && error.status === 401)) setStatus(failure(c, error));
      }).finally(() => { if (!controller.signal.aborted) setInitial(false); });
    return () => { alive.current = false; controller.abort(); };
  }, []);

  useEffect(() => {
    if (dirty || hasMemoryDraft || retry || busy) return guardDeskNavigation(c.leaveWorkspace);
  }, [dirty, hasMemoryDraft, retry, busy, locationKey, c.leaveWorkspace]);

  useEffect(() => {
    if (workspace && session?.role === 'editor' && selected) editorSelections.set(workspace.id, selected);
  }, [workspace, session, selected]);

  async function act(work: () => Promise<void>, onError?: (error: unknown) => void) {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    setStatus(undefined);
    try { await work(); return true; }
    catch (error) {
      if (alive.current) onError ? onError(error) : setStatus(failure(c, error));
      return false;
    } finally {
      inFlight.current = false;
      if (alive.current) setBusy(false);
    }
  }
  function create(backup?: ContentDeskBackup) {
    void act(async () => {
      const result = await deskRequest<ContentDeskCreated>(api + (backup ? '/restore' : '/workspaces'), backup ? {backup} : {});
      if (!alive.current) return;
      setCreated(result);
      setStatus({message: c.created});
    });
  }
  function login(workspaceId: string, key: string) {
    void act(async () => {
      const result = await deskRequest<ContentDeskSession>(api + '/login', {workspaceId: workspaceId.trim(), key: key.trim()});
      if (alive.current) { setDraftState(undefined); setRetry(undefined); apply(result); }
    });
  }
  function logout() {
    if (editorWorkspace && (hasNewDraft || editorWorkspace.documents.some(item => hasDraft(item.id, item.currentRevision)))
      && !window.confirm(c.localDraft.logout)) return;
    void act(async () => {
      await deskRequest(api + '/logout', {});
      const cleared = !editorWorkspace || discardWorkspaceDeskDrafts(editorWorkspace.id);
      if (alive.current) {
        setSession(undefined); setSelected(''); setDraftState(undefined);
        setStatus(cleared ? {message: c.loggedOut} : {message: c.localDraft.couldNotClear, error: true});
      }
    });
  }
  function refresh() {
    const previousStatus = status;
    void act(async () => {
      const next = await deskRequest<ContentDeskSession>(api + '/session');
      if (!alive.current) return;
      const head = next.workspace.documents.find(item => item.id === current?.id);
      const sessionChanged = next.workspace.id !== session?.workspace.id || next.role !== session?.role;
      const replacesDraft = sessionChanged || head?.currentRevision !== current?.currentRevision;
      if (dirty && replacesDraft && !window.confirm(phase === 'stored' ? c.refreshKeep : c.refreshDiscard)) {
        setStatus(previousStatus);
        return;
      }
      if (replacesDraft) setDraftState(undefined);
      if (sessionChanged) setSelected(next.workspace.documents[0]?.id ?? '');
      apply(next);
    });
  }
  function send(id: string, mutation: ContentDeskMutation) {
    const key = id + '/' + session?.role;
    const uncertain = (error: unknown) =>
      !(error instanceof DeskRequestError) || error.status >= 500 || error.status === 408 || error.status === 429;
    return act(async () => {
      const command = mutation.command;
      inTabMutations.set(key, mutation);
      const result = await deskRequest<ContentDeskCommandResult>(contentDeskWorkspacePath(id) + '/commands', mutation)
        .catch(error => {
          if (!uncertain(error)) inTabMutations.delete(key);
          throw error;
        });
      inTabMutations.delete(key);
      if (command.type === 'edit' || command.type === 'create_document') {
        const savedScope = scopeFor(command.type === 'edit' ? command.documentId : 'new', command.type === 'edit' ? command.revision : 0);
        if (savedScope && savedScope.workspaceId === id) {
          const local = readDeskDraft(savedScope);
          if (local.kind === 'matching') discardDeskDraft(savedScope);
        }
      }
      if (!alive.current) return;
      setRetry(undefined);
      apply(result);
      if (command.type === 'edit' || command.type === 'create_document') setDraftState(undefined);
      if (command.type === 'create_document') {
        const added = result.workspace.documents.find(item => deskHead(item)?.content.slug === command.content.slug);
        if (added) setSelected(added.id);
      }
      setStatus({message: result.replayed ? c.replayed : c.saved});
    }, error => {
      if (uncertain(error)) {
        setRetry({id, mutation}); setStatus({message: c.uncertain, error: true});
      } else {
        setRetry(undefined); setStatus(failure(c, error));
      }
    });
  }
  function submit(command: ContentDeskCommand) {
    return workspace ? send(workspace.id, {operationId: crypto.randomUUID(), expectedVersion: workspace.version, command}) : Promise.resolve(false);
  }
  async function upload(file: File, alt: string) {
    const data = await readDemoPng(file).catch(error => { setStatus(failure(c, error)); return undefined; });
    return data ? submit({type: 'upload_media', filename: file.name, alt, data}) : false;
  }
  async function restore(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const file = new FormData(event.currentTarget).get('backup');
    if (!(file instanceof File) || file.size > limits.workspaceBytes * 2) { setStatus({message: c.invalid, error: true}); return; }
    try {
      const backup = JSON.parse(await file.text()) as ContentDeskBackup;
      if (!backup || typeof backup !== 'object') throw new Error();
      create(backup);
    } catch { setStatus({message: c.invalid, error: true}); }
  }

  return <main className="cd-page"><div className="shell">
    <DeskBreadcrumb/>
    <header className="cd-heading"><p className="cd-kicker">{c.name} · DEMO</p><h1>{c.workspaceTitle}</h1>
      <p>{c.intro}</p><p className="cd-note">{c.demo}</p></header>
    <div className="cd-feedback" aria-live="polite">
      {initial && <p role="status">{c.loading}</p>}
      {busy && <p role="status">{c.working}</p>}
      {status && <p role={status.error ? 'alert' : 'status'}>{status.message}{status.detail && <> <span lang="en">{status.detail}</span></>}</p>}
      {retry && <button type="button" disabled={busy} onClick={() => void send(retry.id, retry.mutation)}>{c.retry}</button>}
      {status?.clearSession && !session && <button type="button" disabled={busy} onClick={logout}>{c.logout}</button>}
      {status?.conflict && session && <p>{c.refreshHint}</p>}
    </div>
    {!initial && !session && <div className="cd-entry">
      <section className="cd-panel"><h2>{c.create}</h2><button className="cd-primary" type="button" disabled={locked} onClick={() => create()}>{c.create}</button>
        <details><summary>{c.restore}</summary><form className="cd-med-form" onSubmit={event => void restore(event)}>
          <label>{c.backupFile}<input type="file" name="backup" accept=".json,application/json" required disabled={locked}/></label>
          <button type="submit" disabled={locked}>{c.restore}</button>
        </form></details>
      </section>
      <section className="cd-panel"><h2>{c.loginTitle}</h2>
        <form className="cd-med-form" onSubmit={event => {
          event.preventDefault();
          const form = event.currentTarget;
          const data = new FormData(form);
          login(String(data.get('workspace')), String(data.get('key')));
          form.reset();
        }}>
          <label>{c.workspace}<input name="workspace" required autoComplete="off" maxLength={80}/></label>
          <label>{c.key}<input name="key" type="password" required autoComplete="off" maxLength={200}/></label>
          <button className="cd-primary" type="submit" disabled={locked}>{c.login}</button>
        </form>
      </section>
    </div>}
    {created && <AccessKeys key={created.workspace.id + (session?.role ?? '')} c={c} created={created}
      locked={locked || dirty} onLogin={login} onNotice={setStatus}/>}
    {session && workspace && <>
      <div className="cd-toolbar">
        <div><strong data-testid="desk-role">{c.roles[session.role]}</strong>
          <span>{c.version} {workspace.version} · {c.expires} <time dateTime={workspace.expiresAt}>{date.format(new Date(workspace.expiresAt))}</time></span></div>
        <div className="cd-actions">
          <button type="button" disabled={locked} onClick={refresh}>{c.refresh}</button>
          {session.role === 'publisher' && <a className="cd-button" href={endpoint + '/backup'} download>{c.backup}</a>}
          <button type="button" disabled={locked || dirty} onClick={logout}>{c.logout}</button>
        </div>
      </div>
      {phase === 'stored' && <p className="cd-note" aria-live="polite">{c.localDraft.active}</p>}
      <div className="cd-workspace" key={workspace.id}>
        <aside className="cd-panel cd-page-list"><h2>{c.pages}</h2>
          <ul>{workspace.documents.map(item => <li key={item.id}>
            <button type="button" aria-pressed={selected === item.id} disabled={locked || phase === 'unprotected'}
              onClick={() => setSelected(item.id)}>
              <span>{deskHead(item)?.content.translations[locale].title}</span>
              <small>{deskHead(item)?.content.slug} · {c.states[item.status]}</small>
              {hasDraft(item.id, item.currentRevision) && <small className="cd-draft-badge">{c.localDraft.badge}</small>}
            </button>
          </li>)}</ul>
          {session.role === 'editor' && <button type="button" disabled={commandLocked || phase === 'unprotected' ||
              (workspace.documents.length >= limits.documents && !hasNewDraft)}
            onClick={() => setSelected('new')}>{c.newPage}{hasNewDraft && <small className="cd-draft-badge">{c.localDraft.badge}</small>}</button>}
        </aside>
        <div className="cd-main-panel">
          {selected === 'new' && scope ?
            <section className="cd-panel"><h2>{c.newPage}</h2>
              {workspace.documents.length >= limits.documents && <p>{c.localDraft.pageLimit}</p>}
              <ContentDeskEditor key={draftKey} draftKey={draftKey} scope={scope} c={c} initial={emptyDeskPage()} locale={locale}
                locked={commandLocked} canSave={workspace.documents.length < limits.documents}
                documents={workspace.documents} media={workspace.media} onDraftState={setDraftState}
                onSave={content => void submit({type: 'create_document', content})}/>
            </section> : current && revision && <section className="cd-panel">
              <header className="cd-document-head"><div><p className="cd-state">{c.states[current.status]}</p>
                <h2>{revision.content.translations[locale].title}</h2>
                <p>{c.revision} r{revision.revision} · {c.published} {publication ? 'r' + publication.revision : c.unpublished}</p></div>
              </header>
              <div className="cd-actions cd-document-links">
                <a className="cd-button" href={contentDeskPreviewPath(workspace.id, current.id, revision.revision, locale)} target="_blank" rel="noopener">{c.preview} ↗</a>
                {publication && <a className="cd-button" href={contentDeskPublicPath(workspace.id, locale, publication.content.slug)} target="_blank" rel="noopener">{c.public} ↗</a>}
              </div>
              <ContentDeskComparison key={current.id} c={c} locale={locale} workspace={workspace} revision={revision} publication={publication}/>
              {current.reviewNote && <div className="cd-note"><strong>{c.reviewNote}</strong><p>{current.reviewNote}</p></div>}
              <WorkflowActions key={current.id + '/' + current.currentRevision + '/' + current.status}
                c={c} current={current} role={session.role}
                locked={commandLocked || phase !== 'clean' || hasDraft(current.id, revision.revision)}
                onCommand={command => void submit(command)}/>
              {scope && <ContentDeskEditor key={draftKey} draftKey={draftKey} scope={scope}
                c={c} initial={revision.content} locale={locale} documentId={current.id} locked={commandLocked}
                documents={workspace.documents} media={workspace.media} onDraftState={setDraftState}
                onSave={content => void submit({type: 'edit', documentId: current.id, revision: revision.revision, content})}/>}
            </section>}
          <MediaLibrary c={c} session={session} locked={commandLocked} onUpload={upload}/>
        </div>
      </div>
      <section className="cd-panel cd-audit" aria-labelledby="desk-audit">
        <h2 id="desk-audit">{c.audit}</h2>
        <ol>{[...workspace.audit].reverse().map((entry, index) => <li key={index}>
          <div><strong>{c.actions[entry.action]}{entry.revision ? ' · r' + entry.revision : ''}</strong>
            <span>{c.roles[entry.actor]} · {entry.source === 'imported' ? c.imported : c.server}</span>
            {entry.note && <p>{entry.note}</p>}</div>
          <time dateTime={entry.at}>{date.format(new Date(entry.at))}</time>
        </li>)}</ol>
      </section>
    </>}
    <p className="cd-case-link"><Link to={localizedPath(contentDeskProjectPath, locale)}>{c.case.title} →</Link></p>
  </div></main>;
}
