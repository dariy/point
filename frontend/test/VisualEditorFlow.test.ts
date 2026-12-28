/**
 * VisualEditor, mounted on a linkedom document with a fake fetch. The editor
 * owns no list: it sends each structural change through onChange, and the
 * host (PostEditPage) gives the new list back with setProps. The host here
 * does the same, so each test sees the list the user would see.
 *
 * Covered: insert of a text and a media block, delete of a block, a drag
 * that moves a block, the text edits, serialize, the inline rename, the
 * lightbox, and the EXIF panel (save, re-extract, add and remove rows).
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { setupDOM, click, fire, must } from './helpers/dom.ts';
import { routeFetch, fail, settleAll, type Route } from './helpers/routeFetch.ts';
import { spy } from './helpers/mock.ts';
import { getToast, setToast } from '../src/store.ts';
import { VisualEditor } from '../src/components/light/VisualEditor.ts';
import type { EditorNode } from '../src/utils/postNodes.ts';
import type { Media } from '../src/api/media.ts';

/** The last entry of a list; fails the test when the list is empty. */
const last = <T>(list: T[]): T => must(list[list.length - 1], 'a last entry');

const IMG = '/2026/02/photo.jpg';
const MEDIA = { id: 7, width: 800, height: 600, metadata: { Camera: 'X100', ISO: 200 } } as unknown as Media;

const toast = () => getToast() as { message?: string; type?: string } | null;

describe('VisualEditor (mounted)', () => {
  let dom: ReturnType<typeof setupDOM>;
  let net: ReturnType<typeof routeFetch>;
  let root: HTMLElement;
  let ve: VisualEditor;
  let changes: EditorNode[][];
  let proto: { getBoundingClientRect?: unknown };
  let savedRect: unknown;
  let inputProto: { select?: unknown };
  let savedSelect: unknown;

  function mount(nodes: EditorNode[], extra: Partial<VisualEditor['props']> = {}, over: Record<string, Route> = {}) {
    net = routeFetch(over);
    changes = [];
    ve = new VisualEditor(root, {
      nodes,
      mediaByPath: { [IMG]: MEDIA },
      // The host: keep the new list and render it.
      onChange: next => { changes.push(next); ve.setProps({ nodes: next }); },
      ...extra,
    });
    ve.mount();
  }
  const cards = () => [...root.querySelectorAll<HTMLElement>('.ve-card')];
  const kinds = () => cards().map(c => (c.classList.contains('ve-card--text') ? 'text' : 'image'));

  beforeEach(() => {
    dom = setupDOM();
    setToast(null);
    root = document.createElement('div');
    document.body.appendChild(root);
    // Each card is 100 px high, in index order: the drop slot is clientY / 100.
    proto = Object.getPrototypeOf(document.createElement('div'));
    savedRect = proto.getBoundingClientRect;
    proto.getBoundingClientRect = function (this: HTMLElement) {
      const i = Number(this.dataset?.index ?? 0);
      return { top: i * 100, height: 100, bottom: i * 100 + 100, left: 0, right: 0, width: 0 } as DOMRect;
    };
    // linkedom inputs have no select(); the rename selects the base name.
    inputProto = Object.getPrototypeOf(document.createElement('input'));
    savedSelect = inputProto.select;
    inputProto.select = () => {};
  });
  afterEach(() => {
    proto.getBoundingClientRect = savedRect;
    inputProto.select = savedSelect;
    ve?.unmount();
    net?.restore();
    setToast(null);
    dom.cleanup();
  });

  test('an empty document shows the hint and one insert zone', () => {
    mount([]);
    assert.match(root.textContent ?? '', /No content yet/);
    assert.equal(root.querySelectorAll('.ve-insert-zone').length, 1);
  });

  test('+ Text inserts an empty text block at the zone and focuses it', () => {
    mount([{ type: 'image', path: IMG }]);
    const zones = root.querySelectorAll<HTMLElement>('.ve-insert-zone');
    click(must(zones[1].querySelector<HTMLElement>('.ve-insert-text')));
    assert.deepEqual(last(changes), [{ type: 'image', path: IMG }, { type: 'text', text: '' }]);
    assert.deepEqual(kinds(), ['image', 'text']);
    click(must(root.querySelector<HTMLElement>('.ve-insert-zone .ve-insert-text')));
    assert.deepEqual(kinds(), ['text', 'image', 'text'], 'the first zone inserts before the first block');
  });

  test('+ Media asks the host for media at the zone index', () => {
    const onAddMedia = spy<[number]>();
    mount([{ type: 'text', text: 'a' }], { onAddMedia });
    const zones = root.querySelectorAll<HTMLElement>('.ve-insert-zone');
    click(must(zones[1].querySelector<HTMLElement>('.ve-insert-media')));
    assert.deepEqual(onAddMedia.calls, [[1]]);
    assert.equal(changes.length, 0, 'the list does not change until the media is picked');
  });

  test('the remove button deletes its block; a delete and an insert give the old list back', () => {
    mount([{ type: 'text', text: 'one' }, { type: 'image', path: IMG }, { type: 'text', text: 'two' }]);
    click(must(cards()[1].querySelector<HTMLElement>('.ve-remove')));
    assert.deepEqual(kinds(), ['text', 'text']);
    assert.deepEqual(last(changes).map(n => n.text), ['one', 'two']);
    click(must(cards()[0].querySelector<HTMLElement>('.ve-remove')));
    assert.deepEqual(last(changes), [{ type: 'text', text: 'two' }]);
    click(must(root.querySelector<HTMLElement>('.ve-insert-zone .ve-insert-text')));
    const ta = must(root.querySelector<HTMLTextAreaElement>('.ve-text-area'));
    ta.value = 'one';
    fire(ta, 'input');
    assert.deepEqual(ve.props.nodes?.map(n => n.text), ['one', 'two'], 'the text is back in its place');
  });

  test('a drag from the handle moves a block to the drop slot', () => {
    mount([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }, { type: 'image', path: IMG }]);
    const list = must(root.querySelector<HTMLElement>('#ve-list'));
    fire(list, 'dragover', { clientY: 10 });
    assert.ok(list.querySelector('.ve-drop-indicator') === null, 'no drag: no indicator');

    const first = cards()[0];
    fire(must(first.querySelector('.ve-handle-dots')), 'mousedown');
    assert.equal(first.getAttribute('draggable'), 'true');
    const dt = { effectAllowed: '', dropEffect: '' };
    fire(first, 'dragstart', { dataTransfer: dt });
    assert.ok(first.classList.contains('dragging'));
    assert.equal(dt.effectAllowed, 'move');

    fire(list, 'dragover', { clientY: 10, dataTransfer: dt });
    assert.ok(must(list.querySelector('.ve-drop-indicator')).nextElementSibling === cards()[0], 'slot 0: before the first card');
    fire(list, 'dragover', { clientY: 999, dataTransfer: dt });
    assert.ok(must(list.querySelector('.ve-drop-indicator')).previousElementSibling === cards()[2], 'past the end: after the last card');
    fire(list, 'dragover', { clientY: 120, dataTransfer: dt });
    assert.ok(must(list.querySelector('.ve-drop-indicator')).nextElementSibling === cards()[1]);
    assert.equal(dt.dropEffect, 'move');
    fire(list, 'dragleave', { relatedTarget: document.body });
    assert.ok(list.querySelector('.ve-drop-indicator') === null, 'leaving the list removes the indicator');

    fire(list, 'drop', { clientY: 160 });
    assert.deepEqual(last(changes).map(n => n.text ?? n.path), ['b', 'a', IMG]);
    assert.deepEqual(kinds(), ['text', 'text', 'image']);
  });

  test('a drag that does not start on the handle does nothing; dragend clears the state', () => {
    mount([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]);
    const list = must(root.querySelector<HTMLElement>('#ve-list'));
    fire(must(cards()[0].querySelector('.ve-text-area')), 'mousedown');
    fire(cards()[0], 'dragstart', {});
    fire(list, 'drop', { clientY: 999 });
    assert.equal(changes.length, 0);

    fire(must(cards()[1].querySelector('.ve-handle')), 'mousedown');
    fire(cards()[1], 'dragstart', {});
    fire(list, 'dragend');
    assert.ok(!cards()[1].classList.contains('dragging'));
    assert.equal(cards()[1].getAttribute('draggable'), null);
    fire(list, 'drop', { clientY: 0 });
    assert.equal(changes.length, 0, 'after dragend a drop moves nothing');
  });

  test('text and block-class edits go into the nodes; serialize reads them', () => {
    const onInput = spy();
    const nodes: EditorNode[] = [{ type: 'text', text: 'hi' }, { type: 'image', path: IMG }, { type: 'text', text: 'end' }];
    mount(nodes, { onInput });
    const ta = must(cards()[0].querySelector<HTMLTextAreaElement>('.ve-text-area'));
    ta.value = 'hello';
    fire(ta, 'input');
    const cls = must(cards()[2].querySelector<HTMLInputElement>('.ve-block-class'));
    cls.value = 'wide';
    fire(cls, 'input');
    assert.equal(nodes[0].text, 'hello');
    assert.equal(nodes[2].blockClass, 'wide');
    assert.equal(onInput.calls.length, 2);
    assert.equal(ve.serializeNodes(), `hello\n---\n${IMG}\n:::{.wide}\nend\n:::\n---`);
  });

  test('a click on the path renames the file; Enter sends the clean name', async () => {
    let reject: (e: Error) => void = () => {};
    const onRename = spy<[string, string], Promise<void>>(() => new Promise<void>((_r, j) => { reject = j; }));
    mount([{ type: 'image', path: IMG }], { onRename });
    click(must(root.querySelector<HTMLElement>('.ve-path')));
    const input = must(root.querySelector<HTMLInputElement>('.ve-rename-input'));
    assert.equal(input.value, 'photo');
    assert.equal(must(root.querySelector('.ve-rename-prefix')).textContent, '/2026/02/');
    assert.equal(must(root.querySelector('.ve-rename-ext')).textContent, '.jpg');
    input.value = 'new <name>!';
    fire(input, 'keydown', { key: 'Enter' });
    assert.deepEqual(onRename.calls, [[IMG, 'new name.jpg']]);
    assert.ok(input.disabled, 'the field waits for the rename');
    fire(input, 'blur');
    reject(new Error('taken'));
    await settleAll();
    assert.equal(input.disabled, false, 'a failed rename gives the field back');
    fire(input, 'keydown', { key: 'Escape' });
    assert.ok(root.querySelector('.ve-path'), 'Escape puts the path back');
  });

  test('the rename cancels for the same name, an empty name, no handler, and a blur', async () => {
    mount([{ type: 'image', path: IMG }]);
    const start = () => { click(must(root.querySelector<HTMLElement>('.ve-path'))); return must(root.querySelector<HTMLInputElement>('.ve-rename-input')); };
    let input = start();
    fire(input, 'keydown', { key: 'Enter' });
    assert.ok(root.querySelector('.ve-path'), 'the same name: cancel');
    input = start();
    input.value = '***';
    fire(input, 'keydown', { key: 'Enter' });
    assert.ok(root.querySelector('.ve-path'), 'nothing left after the clean-up: cancel');
    input = start();
    input.value = 'other';
    fire(input, 'keydown', { key: 'Enter' });
    assert.ok(root.querySelector('.ve-path'), 'no rename handler: cancel');
    input = start();
    fire(input, 'blur');
    await new Promise(r => setTimeout(r, 170));
    assert.ok(root.querySelector('.ve-path'), 'a blur cancels');
  });

  test('a click on the thumbnail opens the full image; a click or Escape closes it', () => {
    mount([{ type: 'image', path: IMG }]);
    const thumb = must(root.querySelector<HTMLElement>('.ve-thumb'));
    click(thumb);
    const box = must(document.querySelector<HTMLElement>('.ve-lightbox'));
    assert.equal(must(box.querySelector('img')).getAttribute('src'), IMG);
    click(box);
    assert.ok(document.querySelector('.ve-lightbox') === null);
    click(thumb);
    fire(document, 'keydown', { key: 'Escape' });
    assert.ok(document.querySelector('.ve-lightbox') === null);
  });

  test('the EXIF panel: toggle, add and remove rows, save sends the rows', async () => {
    mount([{ type: 'image', path: IMG }], {}, { 'PATCH /api/media/7': () => ({ id: 7 }) });
    const panel = must(root.querySelector<HTMLElement>('.ve-exif-panel'));
    assert.ok(panel.hidden);
    click(must(root.querySelector<HTMLElement>('.ve-exif-toggle')));
    assert.equal(panel.hidden, false);
    const rows = () => [...panel.querySelectorAll('.exif-rows tr')];
    assert.equal(rows().length, 2);
    click(must(rows()[1].querySelector<HTMLElement>('.exif-delete-btn')));
    click(must(panel.querySelector<HTMLElement>('.ve-exif-add-btn')));
    click(must(panel.querySelector<HTMLElement>('.ve-exif-add-btn')));
    const added = rows()[1];
    must(added.querySelector<HTMLInputElement>('.exif-key')).value = ' Lens ';
    must(added.querySelector<HTMLInputElement>('.exif-val')).value = ' 23mm ';
    click(must(rows()[2].querySelector<HTMLElement>('.exif-delete-btn')));
    assert.equal(rows().length, 2);
    click(must(panel.querySelector<HTMLElement>('.ve-exif-save-btn')));
    await settleAll();
    assert.deepEqual(net.sent('PATCH', '/api/media/7')[0].body, { metadata: { Camera: 'X100', Lens: '23mm' } });
    assert.deepEqual(toast(), { message: 'EXIF saved.', type: 'success' });
  });

  test('a refused EXIF save shows the server message', async () => {
    mount([{ type: 'image', path: IMG }], {}, { 'PATCH /api/media/7': () => fail(422, 'bad key') });
    click(must(root.querySelector<HTMLElement>('.ve-exif-save-btn')));
    await settleAll();
    assert.deepEqual(toast(), { message: 'bad key', type: 'error' });
  });

  test('Re-extract asks, replaces the rows with the file EXIF, and a cancel does nothing', async () => {
    let meta: Record<string, unknown> = { Make: 'Fuji' };
    mount([{ type: 'image', path: IMG }], {}, { 'POST /api/media/7/reextract': () => ({ id: 7, metadata: meta }) });
    const panel = must(root.querySelector<HTMLElement>('.ve-exif-panel'));
    const btn = must(panel.querySelector<HTMLElement>('.ve-exif-reextract-btn'));
    click(btn);
    click(must(document.querySelector<HTMLElement>('#confirm-cancel-btn')));
    assert.equal(net.sent('POST', '/api/media/7/reextract').length, 0);

    click(btn);
    click(must(document.querySelector<HTMLElement>('#confirm-ok-btn')));
    await settleAll();
    const keys = [...panel.querySelectorAll<HTMLInputElement>('.exif-rows .exif-key')].map(i => i.value);
    assert.deepEqual(keys, ['Make']);
    assert.deepEqual(toast(), { message: 'EXIF re-extracted.', type: 'success' });
    click(must(panel.querySelector<HTMLElement>('.exif-rows .exif-delete-btn')));
    assert.equal(panel.querySelectorAll('.exif-rows tr').length, 0);

    meta = {};
    click(btn);
    click(must(document.querySelector<HTMLElement>('#confirm-ok-btn')));
    await settleAll();
    assert.deepEqual(toast(), { message: 'No EXIF data found in this file.', type: 'success' });
  });

  test('a refused re-extract shows the server message', async () => {
    mount([{ type: 'image', path: IMG }], {}, { 'POST /api/media/7/reextract': () => fail(500, 'exiftool missing') });
    click(must(root.querySelector<HTMLElement>('.ve-exif-reextract-btn')));
    click(must(document.querySelector<HTMLElement>('#confirm-ok-btn')));
    await settleAll();
    assert.deepEqual(toast(), { message: 'exiftool missing', type: 'error' });
  });
});
