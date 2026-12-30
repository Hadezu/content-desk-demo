import { readFile } from 'node:fs/promises';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { CONTENT_DESK_API as api, contentDeskMediaPath, contentDeskPublicPath, contentDeskWorkspacePath,
  type ContentDeskCreated, type ContentDeskRole, type ContentDeskSession } from '../../src/content-desk-contract';

// Credentials are synthetic and short lived, but are still access keys.
test.use({trace: 'off', screenshot: 'off', video: 'off'});
test.beforeEach(({baseURL}) => {
  test.skip(!['127.0.0.1', 'localhost'].includes(new URL(baseURL!).hostname), 'Local synthetic D1 only.');
});

async function isolate(page: Page) {
  await page.context().route('**/api/metrics', route => route.fulfill({status: 204}));
  await page.context().route('**/api/contact', route => route.abort());
  await page.context().route('https://challenges.cloudflare.com/**', route => route.abort());
}

async function getAccess(page: Page) {
  await page.locator('.cd-key-panel summary').click();
  await page.getByRole('button', {name: 'Show keys'}).click();
  const keys = {
    editor: await page.getByTestId('desk-key-editor').inputValue(),
    reviewer: await page.getByTestId('desk-key-reviewer').inputValue(),
    publisher: await page.getByTestId('desk-key-publisher').inputValue(),
  };
  const id = await page.getByTestId('desk-created-id').inputValue();
  await page.getByRole('button', {name: 'Hide keys'}).click();
  await page.locator('.cd-key-panel summary').click();
  return {id, keys};
}

async function newWorkspace(page: Page) {
  await isolate(page);
  await page.goto('/en/content-desk');
  await page.getByRole('button', {name: 'Create demo workspace'}).click();
  return getAccess(page);
}

async function rolePage(browser: Browser, baseURL: string, id: string, key: string, role: ContentDeskRole) {
  const context = await browser.newContext({baseURL});
  const page = await context.newPage();
  await isolate(page);
  await page.goto('/en/content-desk');
  // Use native inputs without including the secret in Playwright action diagnostics.
  await page.locator('input[name="workspace"]').evaluate((input, value) => (input as HTMLInputElement).value = value, id);
  await page.locator('input[name="key"]').evaluate((input, value) => (input as HTMLInputElement).value = value, key);
  await page.getByRole('button', {name: 'Log in', exact: true}).click();
  await expect(page.getByTestId('desk-role')).toHaveText(role[0].toUpperCase() + role.slice(1));
  return page;
}

async function clickSaved(page: Page, name: string, keyboard = false) {
  const write = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith('/commands'));
  const action = page.getByRole('button', {name, exact: true});
  if (keyboard) { await action.focus(); await page.keyboard.press('Enter'); }
  else await action.click();
  expect((await write).ok()).toBe(true);
  await expect(page.getByRole('status')).toContainText('Server confirmed the change.');
}

async function refresh(page: Page) {
  const read = page.waitForResponse(response => response.request().method() === 'GET' && response.url().endsWith(api + '/session'));
  await page.getByRole('button', {name: 'Load latest workspace'}).click();
  expect((await read).ok()).toBe(true);
}

test('real roles review, publish twice, roll back and restore a bilingual site with media', async ({page, browser, baseURL}, testInfo) => {
  test.setTimeout(90_000);
  const {id, keys} = await newWorkspace(page);
  const editor = await rolePage(browser, baseURL!, id, keys.editor, 'editor');
  const reviewer = await rolePage(browser, baseURL!, id, keys.reviewer, 'reviewer');
  const publisher = await rolePage(browser, baseURL!, id, keys.publisher, 'publisher');
  publisher.on('dialog', dialog => dialog.accept());
  const stateResponse = await editor.request.get(api + '/session');
  const state = await stateResponse.json() as ContentDeskSession;
  const documentId = state.workspace.documents[0].id;
  const publishedEn = contentDeskPublicPath(id, 'en', 'safe-csv-import');
  const publishedPl = contentDeskPublicPath(id, 'pl', 'safe-csv-import');
  expect((await page.request.get(publishedEn)).ok()).toBe(true);
  await expect(editor.getByRole('button', {name: 'Approve revision'})).toHaveCount(0);
  await expect(reviewer.getByRole('button', {name: 'Publish approved revision'})).toHaveCount(0);

  await editor.getByLabel('PNG file').setInputFiles('tests/fixtures/checklist.png');
  await editor.locator('.cd-med-form').getByLabel('Alternative text').fill('Synthetic intake diagram');
  await clickSaved(editor, 'Upload image');
  const mediaResponse = await editor.request.get(api + '/session');
  const mediaId = (await mediaResponse.json() as ContentDeskSession).workspace.media.at(-1)!.id;
  const privateMedia = contentDeskMediaPath(id, mediaId);
  expect((await editor.request.get(privateMedia)).status()).toBe(200);
  expect((await page.request.get(privateMedia)).status()).toBe(401);
  expect((await page.request.get('/samples/content-desk/sites/' + id + '/media/' + mediaId)).status()).toBe(404);
  await editor.getByLabel('Title', {exact: true}).fill('First synthetic intake procedure');
  await editor.getByLabel('Block type').selectOption('image');
  await editor.getByRole('button', {name: 'Add block', exact: true}).click();
  await editor.getByLabel('Select image').last().selectOption({label: 'checklist.png'});
  await editor.getByLabel('Page content language').selectOption('pl');
  await editor.getByLabel('Title', {exact: true}).fill('Przykładowa procedura przyjęcia danych');
  await clickSaved(editor, 'Save draft');
  const previewOpening = editor.waitForEvent('popup');
  await editor.getByRole('link', {name: /Open protected preview/}).click();
  const preview = await previewOpening;
  await expect(preview.getByRole('heading', {name: 'First synthetic intake procedure'})).toBeVisible();
  await expect(preview.getByRole('img', {name: 'Synthetic intake diagram'})).toBeVisible();
  expect((await page.request.get(preview.url())).status()).toBe(401);
  expect(await (await page.request.get(publishedEn)).text()).not.toContain('First synthetic intake procedure');
  await preview.close();

  await clickSaved(editor, 'Submit for review');
  await refresh(reviewer);
  await reviewer.getByLabel('Review note').fill('Clarify the first instruction.');
  await clickSaved(reviewer, 'Return for changes');
  await refresh(editor);
  await expect(editor.getByText('Clarify the first instruction.').first()).toBeVisible();
  await editor.getByLabel('Title', {exact: true}).fill('Approved synthetic intake procedure');
  await clickSaved(editor, 'Save draft');
  await clickSaved(editor, 'Submit for review');
  await refresh(reviewer);
  await clickSaved(reviewer, 'Approve revision', true);
  await refresh(publisher);
  const forbidden = await reviewer.request.post(contentDeskWorkspacePath(id) + '/commands', {
    headers: {origin: baseURL!}, data: {operationId: 'wrong-role', expectedVersion: 0, command: {type: 'publish', documentId, revision: 4}},
  });
  expect(forbidden.status()).toBe(403);
  await clickSaved(publisher, 'Publish approved revision');
  let visible = await page.request.get(publishedEn);
  expect(visible.headers()['x-robots-tag']).toContain('noindex');
  expect(await visible.text()).toContain('Approved synthetic intake procedure');
  expect(await (await page.request.get(publishedPl)).text()).toContain('Przykładowa procedura przyjęcia danych');
  const publicMedia = '/samples/content-desk/sites/' + id + '/media/' + mediaId;
  expect((await page.request.get(publicMedia)).status()).toBe(200);

  await refresh(editor);
  await editor.getByLabel('Title', {exact: true}).fill('Second published intake procedure');
  await clickSaved(editor, 'Save draft');
  await clickSaved(editor, 'Submit for review');
  await refresh(reviewer);
  await clickSaved(reviewer, 'Approve revision');
  await refresh(publisher);
  await clickSaved(publisher, 'Publish approved revision');
  expect(await (await page.request.get(publishedEn)).text()).toContain('Second published intake procedure');
  await clickSaved(publisher, 'Roll back publication');
  visible = await page.request.get(publishedEn);
  expect(await visible.text()).toContain('Approved synthetic intake procedure');
  await publisher.reload();
  await expect(publisher.getByRole('heading', {name: 'Audit history'})).toBeVisible();
  await expect(publisher.locator('.cd-audit strong').filter({hasText: 'Published'})).toHaveCount(2);
  await expect(publisher.locator('.cd-audit strong').filter({hasText: 'Rolled back'})).toHaveCount(1);
  await publisher.screenshot({path: testInfo.outputPath('publisher-rollback.png'), fullPage: true});
  await publisher.locator('.cd-main-panel > section').first().screenshot({path: testInfo.outputPath('publication-en.png')});

  const downloading = publisher.waitForEvent('download');
  await publisher.getByRole('link', {name: 'Export JSON backup'}).click();
  const backup = await readFile(await (await downloading).path());
  for (const key of Object.values(keys)) expect(backup.toString().includes(key)).toBe(false);
  await page.locator('.cd-entry summary').click();
  await page.getByLabel('JSON backup file').setInputFiles({name: 'demo-backup.json', mimeType: 'application/json', buffer: backup});
  const restoring = page.waitForResponse(response => response.request().method() === 'POST' && response.url().endsWith(api + '/restore'));
  await page.getByRole('button', {name: 'Restore backup', exact: true}).click();
  expect((await restoring).ok()).toBe(true);
  await expect(page.getByTestId('desk-created-id')).not.toHaveValue(id);
  const restored = await getAccess(page);
  expect(restored.id === id).toBe(false);
  const restoredPublic = await page.request.get(contentDeskPublicPath(restored.id, 'en', 'safe-csv-import'));
  expect((await restoredPublic.text()).replaceAll(restored.id, id)).toBe(await visible.text());
  const restoredMedia = await page.request.get(publicMedia.replace(id, restored.id));
  expect((await restoredMedia.body()).equals(await (await page.request.get(publicMedia)).body())).toBe(true);
  await publisher.goto('/content-desk');
  await expect(publisher.getByTestId('desk-role')).toHaveText('Wydawca');
  await publisher.locator('.cd-main-panel > section').first().screenshot({path: testInfo.outputPath('publication-pl.png')});
  await publisher.setViewportSize({width: 390, height: 900});
  expect(await publisher.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await publisher.screenshot({path: testInfo.outputPath('publisher-mobile-pl.png'), fullPage: true});
  for (const tab of [editor, reviewer, publisher]) await tab.context().close();
});

test('editor creates a structured child page and visitors navigate to it after approval', async ({page, browser, baseURL}) => {
  test.setTimeout(60_000);
  const {id, keys} = await newWorkspace(page);
  const editor = await rolePage(browser, baseURL!, id, keys.editor, 'editor');
  await editor.getByLabel('Title', {exact: true}).fill('Unpublished parent title');
  await clickSaved(editor, 'Save draft');
  await editor.getByRole('button', {name: 'New page', exact: true}).click();
  await editor.getByLabel('Page slug').fill('intake-checklist');
  const parent = editor.getByLabel('Parent page');
  await parent.selectOption({index: 1});
  await editor.getByLabel('Navigation order').fill('7');
  await editor.getByLabel('Title', {exact: true}).fill('Intake checklist');
  await editor.getByLabel('Summary', {exact: true}).fill('A synthetic child page for data intake.');
  await editor.getByLabel('Text', {exact: true}).fill('Start with an untouched source export.');
  for (const type of ['heading', 'list', 'link']) {
    await editor.getByLabel('Block type').selectOption(type);
    await editor.getByRole('button', {name: 'Add block', exact: true}).click();
  }
  await editor.getByRole('group', {name: /Block 2.*Heading/}).getByLabel('Text', {exact: true}).fill('Before import');
  await editor.getByLabel('List item 1').fill('Check the headers.');
  await editor.getByRole('group', {name: /Block 4.*Link/}).getByLabel('Text', {exact: true}).fill('Preparation guide');
  await editor.getByLabel('Link URL').fill('https://example.invalid/intake');
  await editor.getByLabel('Page content language').selectOption('pl');
  await editor.getByLabel('Title', {exact: true}).fill('Lista kontroli importu');
  await editor.getByLabel('Summary', {exact: true}).fill('Przykładowa strona podrzędna.');
  await editor.getByLabel('Text', {exact: true}).fill('Zachowaj kopię oryginalnego eksportu.');
  await clickSaved(editor, 'Save draft', true);
  await expect(editor.getByRole('heading', {name: 'Intake checklist'})).toBeVisible();
  await clickSaved(editor, 'Submit for review');

  const reviewer = await rolePage(browser, baseURL!, id, keys.reviewer, 'reviewer');
  await reviewer.getByRole('button', {name: /Intake checklist/}).click();
  await reviewer.getByText('Compare revisions', {exact: true}).click();
  const parentDifference = reviewer.locator('.cd-change').filter({has: reviewer.getByRole('heading', {name: 'Parent page'})});
  await expect(parentDifference).toContainText('Safe CSV imports · /safe-csv-import');
  await expect(parentDifference).not.toContainText('Unpublished parent title');
  await clickSaved(reviewer, 'Approve revision', true);
  const publisher = await rolePage(browser, baseURL!, id, keys.publisher, 'publisher');
  publisher.on('dialog', dialog => dialog.accept());
  await publisher.getByRole('button', {name: /Intake checklist/}).click();
  await clickSaved(publisher, 'Publish approved revision');
  await page.goto(contentDeskPublicPath(id, 'en', 'safe-csv-import'));
  await expect(page.getByRole('navigation').getByRole('link', {name: 'Safe CSV imports'})).toBeVisible();
  const child = page.getByRole('navigation').getByRole('link', {name: 'Intake checklist'});
  await child.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', {name: 'Before import'})).toBeVisible();
  await expect(page.getByText('Check the headers.', {exact: true})).toBeVisible();
  await expect(page.getByRole('link', {name: 'Preparation guide'})).toHaveAttribute('href', 'https://example.invalid/intake');
  await expect(page.getByRole('link', {name: 'Polski'})).toHaveAttribute('href', contentDeskPublicPath(id, 'pl', 'intake-checklist'));
  for (const tab of [editor, reviewer, publisher]) await tab.context().close();
});

test('stale form stays editable after latest-state recovery and lost acknowledgment retries verbatim', async ({page, browser, baseURL}) => {
  const {id, keys} = await newWorkspace(page);
  const first = await rolePage(browser, baseURL!, id, keys.editor, 'editor');
  const second = await rolePage(browser, baseURL!, id, keys.editor, 'editor');
  const title = (tab: Page) => tab.getByLabel('Title', {exact: true});
  await title(second).fill('Unsaved competing draft');
  await title(first).fill('First committed draft');
  await clickSaved(first, 'Save draft');
  await second.getByRole('button', {name: 'Save draft', exact: true}).click();
  await expect(second.getByRole('alert')).toContainText('The workspace changed');
  await expect(title(second)).toHaveValue('Unsaved competing draft');
  second.once('dialog', dialog => dialog.accept());
  await refresh(second);
  await expect(title(second)).toHaveValue('First committed draft');
  await expect(second.getByRole('heading', {name: 'The saved revision changed'})).toBeVisible();
  await expect(second.getByRole('button', {name: 'Restore local draft'})).toHaveCount(0);
  await expect(second.getByRole('button', {name: 'Save draft'})).toBeDisabled();
  await expect(second.getByRole('button', {name: 'Submit for review'})).toBeDisabled();
  await second.getByText('View text to copy', {exact: true}).click();
  await expect(second.getByLabel('Local draft in both languages')).toHaveValue(/Unsaved competing draft/);
  await expect(second.getByLabel('Local draft in both languages')).toHaveAttribute('readonly', '');
  const afterConflict = await (await second.request.get(api + '/session')).json() as ContentDeskSession;
  expect(afterConflict.workspace.audit.filter(event => event.action === 'edit')).toHaveLength(1);
  await second.getByRole('button', {name: 'Discard local draft', exact: true}).click();
  await expect(title(second)).toHaveValue('First committed draft');
  const operations: unknown[] = [];
  await second.route('**/lab-api/content-desk/workspaces/*/commands', async route => {
    operations.push(route.request().postDataJSON());
    if (operations.length > 1) return route.continue();
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort('failed');
  });
  await title(second).fill('Recovered draft');
  await second.getByRole('button', {name: 'Save draft', exact: true}).click();
  await expect(second.getByRole('alert')).toContainText('The change is unconfirmed');
  await second.getByRole('button', {name: 'Retry the same operation'}).click();
  await expect(second.getByRole('status')).toContainText('The server confirmed the earlier operation.');
  expect(operations).toHaveLength(2);
  expect(operations[1]).toEqual(operations[0]);
  const canonical = await (await second.request.get(api + '/session')).json() as ContentDeskSession;
  expect(canonical.workspace.audit.filter(event => event.action === 'edit')).toHaveLength(2);
  await first.context().close();
  await second.context().close();
});

test('a same-tab reload offers an unsaved bilingual draft without saving it', async ({page, browser, baseURL}, testInfo) => {
  test.setTimeout(60_000);
  const {id, keys} = await newWorkspace(page);
  const editor = await rolePage(browser, baseURL!, id, keys.editor, 'editor');
  try {
    const errors: string[] = [];
    editor.on('pageerror', error => errors.push(error.name));
    const title = editor.getByLabel('Title', {exact: true});
    const savedTitle = await title.inputValue();
    await title.fill('Synthetic English recovery title');
    await editor.getByLabel('Page content language').selectOption('pl');
    await title.fill('Syntetyczny polski szkic do odzyskania');
    const before = await (await editor.request.get(api + '/session')).json() as ContentDeskSession;
    editor.once('dialog', dialog => dialog.accept());
    await editor.reload();
    const recovery = editor.getByRole('button', {name: 'Restore local draft', exact: true});
    await expect(recovery).toBeVisible();
    await expect(title).toHaveValue(savedTitle);
    await expect(title).toBeDisabled();
    await expect(editor.getByRole('button', {name: 'Submit for review', exact: true})).toBeDisabled();
    async function capture(locale: 'en' | 'pl', heading: string) {
      const card = editor.getByRole('region', {name: heading});
      for (const width of [320, 390, 1440]) {
        await editor.setViewportSize({width, height: 900});
        expect(await editor.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        await card.evaluate(element => element.scrollIntoView({block: 'center', behavior: 'instant'}));
        await expect.poll(() => card.getByRole('heading', {name: heading}).evaluate(element => {
          const box = element.getBoundingClientRect();
          return element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
        })).toBe(true);
        await card.screenshot({path: testInfo.outputPath(`recovery-${locale}-${width}.png`)});
      }
    }
    await capture('en', 'Unsaved draft in this tab');
    await editor.goto('/content-desk');
    await expect(editor.getByRole('button', {name: 'Przywróć lokalny szkic'})).toBeVisible();
    await capture('pl', 'Niezapisany szkic w tej karcie');
    await editor.goto('/en/content-desk');
    await expect(recovery).toBeVisible();
    await recovery.focus();
    await editor.keyboard.press('Enter');
    await expect(title).toHaveValue('Synthetic English recovery title');
    await editor.getByLabel('Page content language').selectOption('pl');
    await expect(title).toHaveValue('Syntetyczny polski szkic do odzyskania');
    const after = await (await editor.request.get(api + '/session')).json() as ContentDeskSession;
    expect(after.workspace).toEqual(before.workspace);
    expect(errors).toEqual([]);

    await editor.getByLabel('Page content language').selectOption('en');
    await clickSaved(editor, 'Save draft');
    await editor.reload();
    await expect(title).toHaveValue('Synthetic English recovery title');
    await expect(recovery).toHaveCount(0);
    expect(await (await page.request.get(contentDeskPublicPath(id, 'en', 'safe-csv-import'))).text())
      .not.toContain('Synthetic English recovery title');

    await title.fill('Synthetic draft past expiry');
    editor.once('dialog', dialog => dialog.accept());
    await editor.reload();
    await expect(recovery).toBeVisible();
    await editor.evaluate(expiry => { Date.now = () => Date.parse(expiry); }, after.workspace.expiresAt);
    await recovery.click();
    await expect(recovery).toHaveCount(0);
    await expect(title).toHaveValue('Synthetic English recovery title');
    await expect(editor.getByText('This local copy is invalid or expired. You can edit the saved revision.')).toBeVisible();
  } finally { await editor.context().close(); }
});

test('local copies stay with their page, including a partially entered new page', async ({page, browser, baseURL}) => {
  const {id, keys} = await newWorkspace(page);
  const editor = await rolePage(browser, baseURL!, id, keys.editor, 'editor');
  try {
    const title = editor.getByLabel('Title', {exact: true});
    const existing = editor.getByRole('button', {name: /safe-csv-import/});
    const draft = editor.getByRole('button', {name: 'Restore local draft', exact: true});
    await title.fill('Unsaved edit scoped to the existing page');
    await editor.getByRole('button', {name: 'New page', exact: true}).click();
    await expect(title).toHaveValue('');
    await title.fill('Incomplete new page');
    await existing.click();
    await expect(draft).toBeVisible();
    await draft.click();
    await expect(title).toHaveValue('Unsaved edit scoped to the existing page');
    await editor.getByRole('button', {name: 'Discard unsaved changes'}).click();

    await editor.reload();
    await expect(draft).toHaveCount(0);
    await editor.getByRole('button', {name: /New page.*Local draft/}).click();
    await draft.click();
    await expect(title).toHaveValue('Incomplete new page');
    await expect(editor.getByLabel('Page slug')).toHaveValue('');
    const secondTab = await editor.context().newPage();
    await secondTab.goto('/en/content-desk');
    await expect(secondTab.getByTestId('desk-role')).toHaveText('Editor');
    await secondTab.getByRole('button', {name: 'New page', exact: true}).click();
    await expect(secondTab.getByLabel('Title', {exact: true})).toHaveValue('');
    await expect(secondTab.getByRole('button', {name: 'Restore local draft'})).toHaveCount(0);
  } finally { await editor.context().close(); }
});

test('storage denial keeps the latest eligible form through SPA history and permits server save', async ({page, browser, baseURL}) => {
  const {id, keys} = await newWorkspace(page);
  const editor = await rolePage(browser, baseURL!, id, keys.editor, 'editor');
  try {
    await editor.locator('.cd-case-link a').click();
    await editor.getByRole('link', {name: 'Try Content Desk'}).click();
    const title = editor.getByLabel('Title', {exact: true});
    await title.fill('Older copy before browser storage denial');
    await editor.evaluate(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function(key, value) {
        if (key.startsWith('content-desk:draft:')) throw new DOMException('Test quota reached', 'QuotaExceededError');
        setItem.call(this, key, value);
      };
    });
    await title.fill('Unsaved during browser storage denial');
    await expect(editor.getByText(/This browser could not keep a copy through reload/)).toBeVisible();
    await expect(editor.getByRole('button', {name: 'New page', exact: true})).toBeDisabled();
    let warned = false;
    editor.once('dialog', async dialog => { warned = true; await dialog.dismiss(); });
    await editor.locator('.cd-case-link a').click();
    expect(warned).toBe(true);
    await expect(title).toHaveValue('Unsaved during browser storage denial');
    await editor.goBack();
    await expect(editor).toHaveURL(/\/en\/projects\/content-desk$/);
    await editor.goForward();
    await expect(editor).toHaveURL(/\/en\/content-desk$/);
    await expect(editor.getByText('This copy is held in the open site. Save it before reloading or closing the tab.')).toBeVisible();
    await editor.getByRole('button', {name: 'Restore local draft', exact: true}).click();
    await expect(title).toHaveValue('Unsaved during browser storage denial');
    await clickSaved(editor, 'Save draft');
    await editor.reload();
    await expect(title).toHaveValue('Unsaved during browser storage denial');
    await expect(editor.getByRole('button', {name: 'Restore local draft'})).toHaveCount(0);
  } finally { await editor.context().close(); }
});

test('the editor declines tab copies while a link authority may contain credentials', async ({page, browser, baseURL}) => {
  const {id, keys} = await newWorkspace(page);
  const editor = await rolePage(browser, baseURL!, id, keys.editor, 'editor');
  try {
    await editor.getByLabel('Block type').selectOption('link');
    await editor.getByRole('button', {name: 'Add block', exact: true}).click();
    const url = editor.getByLabel('Link URL', {exact: true});
    await url.pressSequentially('https://demo:synthetic-marker');
    await expect(editor.getByText(/This browser could not keep a copy through reload/)).toBeVisible();
    async function markerWasStored() {
      return editor.evaluate(() => Object.entries(sessionStorage).some(([key, value]) =>
        key.startsWith('content-desk:draft:') && value.includes('synthetic-marker')));
    }
    expect(await markerWasStored()).toBe(false);
    await url.pressSequentially('@example.invalid');
    expect(await markerWasStored()).toBe(false);
    await url.fill('https://example.invalid/synthetic-guide');
    await expect(editor.getByText(/Unsaved changes are held in this tab/)).toBeVisible();
    expect(await editor.evaluate(() => Object.entries(sessionStorage).some(([key, value]) =>
      key.startsWith('content-desk:draft:') && value.includes('https://example.invalid/synthetic-guide')))).toBe(true);
  } finally { await editor.context().close(); }
});

test('a dirty editor can cancel local site navigation and a refresh that changes its role', async ({page, browser, baseURL}) => {
  test.setTimeout(60_000);
  const {id, keys} = await newWorkspace(page);
  const editor = await rolePage(browser, baseURL!, id, keys.editor, 'editor');
  await editor.locator('.cd-case-link a').click();
  await editor.getByRole('link', {name: 'Try Content Desk'}).click();
  const title = editor.getByLabel('Title', {exact: true});
  await title.fill('Keep this synthetic unsaved edit');
  let confirms = 0;
  const dismiss = async (dialog: import('@playwright/test').Dialog) => {
    if (dialog.type() === 'confirm') confirms += 1;
    await dialog.dismiss();
  };
  editor.on('dialog', dismiss);
  await editor.locator('.cd-case-link a').click();
  await expect(title).toHaveValue('Keep this synthetic unsaved edit');
  await editor.locator('.reference-nav').getByRole('link', {name: 'Polski', exact: true}).click();
  await expect(title).toHaveValue('Keep this synthetic unsaved edit');
  await editor.goBack();
  await expect(editor).toHaveURL(/\/en\/projects\/content-desk$/);
  await editor.goForward();
  await expect(editor).toHaveURL(/\/en\/content-desk$/);
  expect(confirms).toBe(2);
  await editor.getByRole('button', {name: 'Restore local draft', exact: true}).click();
  await expect(title).toHaveValue('Keep this synthetic unsaved edit');

  const twin = await editor.context().newPage();
  const changed = await twin.request.post(api + '/login', {
    headers: {origin: baseURL!}, data: {workspaceId: id, key: keys.publisher},
  });
  expect(changed.ok()).toBe(true);
  await refresh(editor);
  await expect.poll(() => confirms).toBe(3);
  await expect(editor.getByTestId('desk-role')).toHaveText('Editor');
  await expect(title).toHaveValue('Keep this synthetic unsaved edit');
  editor.off('dialog', dismiss);
  editor.once('dialog', dialog => dialog.accept());
  await refresh(editor);
  await expect(editor.getByTestId('desk-role')).toHaveText('Publisher');
  await expect(title).toHaveCount(0);
  await expect(editor.getByText('Local draft', {exact: true})).toHaveCount(0);
  await expect(editor.getByText('Keep this synthetic unsaved edit', {exact: true})).toHaveCount(0);
  await expect(editor.getByRole('button', {name: 'Log out'})).toBeEnabled();

  const foreignResponse = await page.request.post(api + '/workspaces', {headers: {origin: baseURL!}, data: {}});
  expect(foreignResponse.ok()).toBe(true);
  const foreign = await foreignResponse.json() as ContentDeskCreated;
  async function changeSession(workspaceId: string, key: string) {
    const response = await twin.request.post(api + '/login', {headers: {origin: baseURL!}, data: {workspaceId, key}});
    expect(response.ok()).toBe(true);
    await refresh(editor);
  }
  await changeSession(foreign.workspace.id, foreign.credentials.editor);
  await expect(editor.getByTestId('desk-role')).toHaveText('Editor');
  await expect(title).toBeEnabled();
  await expect(title).not.toHaveValue('Keep this synthetic unsaved edit');
  await expect(editor.getByRole('button', {name: 'Restore local draft'})).toHaveCount(0);
  await changeSession(id, keys.editor);
  await expect(editor.getByRole('button', {name: 'Restore local draft'})).toBeVisible();
  editor.once('dialog', dialog => dialog.accept());
  await editor.getByRole('button', {name: 'Log out', exact: true}).click();
  await expect(editor.getByRole('button', {name: 'Log in', exact: true})).toBeVisible();
  const login = await twin.request.post(api + '/login', {headers: {origin: baseURL!}, data: {workspaceId: id, key: keys.editor}});
  expect(login.ok()).toBe(true);
  await editor.reload();
  await expect(title).toBeEnabled();
  await expect(editor.getByRole('button', {name: 'Restore local draft'})).toHaveCount(0);
  await editor.context().close();
});

test('review compares the exact saved revision with the public version in both languages', async ({page, browser, baseURL}, testInfo) => {
  const {id, keys} = await newWorkspace(page);
  const editor = await rolePage(browser, baseURL!, id, keys.editor, 'editor');
  const reviewer = await rolePage(browser, baseURL!, id, keys.reviewer, 'reviewer');
  await editor.getByLabel('Title', {exact: true}).fill('CSV intake checklist');
  await editor.locator('.cd-editor').getByLabel('Alternative text').fill('Four checkpoints for the import checklist');
  await editor.getByLabel('Navigation order').fill('2');
  await editor.getByLabel('Block type').selectOption('link');
  await editor.getByRole('button', {name: 'Add block', exact: true}).click();
  await editor.getByLabel('Link URL').fill('https://example.invalid/import-check');
  await editor.getByLabel('Text', {exact: true}).last().fill('Import checklist reference');
  await editor.getByLabel('Page content language').selectOption('pl');
  await editor.getByLabel('Title', {exact: true}).fill('Lista kontroli importu CSV');
  await clickSaved(editor, 'Save draft');
  await clickSaved(editor, 'Submit for review');
  await refresh(reviewer);
  const disclosure = reviewer.getByText('Compare revisions', {exact: true});
  await expect(disclosure).toBeVisible();
  await disclosure.focus();
  await reviewer.keyboard.press('Enter');
  const comparison = reviewer.locator('.cd-comparison');
  const review = comparison.getByRole('heading', {name: 'Current r3'});
  await expect(review).toBeVisible();
  await expect(comparison.getByRole('heading', {name: 'Public r1'})).toBeVisible();
  for (const value of ['Safe CSV imports', 'CSV intake checklist', 'Bezpieczny import CSV', 'Lista kontroli importu CSV',
    'Navigation order', 'Four checkpoints for the import checklist', 'Import checklist reference', 'https://example.invalid/import-check']) {
    await expect(comparison.getByText(value, {exact: true})).toBeVisible();
  }
  await expect(comparison.getByText('Protect the source', {exact: true})).toHaveCount(0);
  await expect(comparison.locator('img')).toHaveCount(2);
  const visible = await page.request.get(contentDeskPublicPath(id, 'en', 'safe-csv-import'));
  expect(await visible.text()).not.toContain('CSV intake checklist');
  async function captureComparison(locale: string) {
    await reviewer.setViewportSize({width: 1440, height: 1600});
    await reviewer.evaluate(() => window.scrollTo(0, 0));
    await comparison.locator('summary').evaluate(node => node.blur());
    const box = await comparison.boundingBox();
    const englishSummary = await comparison.locator('section').last().locator('.cd-change').nth(1).boundingBox();
    if (!box || !englishSummary) throw new Error('Comparison screenshot is missing its English summary');
    await reviewer.screenshot({
      path: testInfo.outputPath(`comparison-${locale}.png`),
      clip: {...box, height: englishSummary.y + englishSummary.height - box.y + 3},
    });
  }
  await captureComparison('en');
  await reviewer.setViewportSize({width: 320, height: 800});
  expect(await reviewer.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await reviewer.goto('/content-desk');
  const polishCompare = reviewer.getByText('Porównaj wersje', {exact: true});
  await expect(polishCompare).toBeVisible();
  await polishCompare.click();
  await expect(comparison.getByRole('heading', {name: 'Publiczna r1'})).toBeVisible();
  await captureComparison('pl');
  await editor.context().close();
  await reviewer.context().close();
});

test('case links, contact context and workspace reflow work in both languages', async ({page}) => {
  await isolate(page);
  for (const [locale, prefix] of [['pl', ''], ['en', '/en']] as const) {
    await page.goto(prefix + '/projects/content-desk');
    await expect(page.locator('main h1')).toContainText('Content Desk');
    await expect(page.getByRole('link', {name: locale === 'en' ? 'Try Content Desk' : 'Wypróbuj Content Desk'})).toHaveAttribute('href', prefix + '/content-desk');
    await expect(page.getByRole('link', {name: locale === 'en' ? /Source code on GitHub/ : /Kod źródłowy na GitHub/}))
      .toHaveAttribute('href', 'https://github.com/Hadezu/content-desk-demo');
    await expect(page.getByRole('link', {name: locale === 'en' ? 'Discuss your publishing workflow' : 'Opisz swój proces publikacji'}).first())
      .toHaveAttribute('href', 'https://work.matiushkin.com' + prefix + '/contact?service=internal-applications&example=projects%2Fcontent-desk');
    const evidence = page.locator('.cd-case-evidence img');
    await expect(evidence).toHaveAttribute('src', `/cases/content-desk/review-${locale}.png`);
    await expect(evidence).toHaveAttribute('alt', /\S/);
    await evidence.scrollIntoViewIfNeeded();
    await expect.poll(() => evidence.evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({width, height: 900});
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.goto(prefix + '/content-desk');
    await expect(page.getByRole('button', {name: locale === 'en' ? 'Create demo workspace' : 'Utwórz przestrzeń demo'})).toBeEnabled();
    for (const width of [320, 390, 1440]) {
      await page.setViewportSize({width, height: 900});
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
});
