/**
 * TagsInput, mounted on a linkedom document with a fake fetch: the keyboard
 * paths (arrows, Enter, comma, Tab, Backspace, Escape), the Android input
 * paths, the suggestion list, and the "create a tag" popover with its parent
 * search and its failure.
 */
import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import { setupDOM, click, fire, must } from './helpers/dom.ts';
import { routeFetch, fail, settleAll, type Route } from './helpers/routeFetch.ts';
import { spy } from './helpers/mock.ts';
import { TagsInput } from '../src/components/light/TagsInput.ts';

/** The last entry of a list; fails the test when the list is empty. */
const last = <T>(list: T[]): T => must(list[list.length - 1], 'a last entry');

const TAGS = [
  { id: 1, name: 'travel', name_path: 'travel' },
  { id: 2, name: 'trains', name_path: 'travel / trains' },
  { id: 3, name: 'trees', name_path: 'nature / trees' },
];

/** Past the 200 ms debounce of the suggestion fetch. */
const debounce = async () => { await new Promise(r => setTimeout(r, 220)); await settleAll(); };

function key(el: EventTarget, k: string) {
  return fire(el, 'keydown', { key: k });
}

describe('TagsInput (mounted)', () => {
  let dom: ReturnType<typeof setupDOM>;
  let net: ReturnType<typeof routeFetch>;
  let root: HTMLElement;
  let ti: TagsInput;
  let onChange: ReturnType<typeof spy<[string[]]>>;

  function mount(tags: string[] = [], over: Record<string, Route> = {}) {
    net = routeFetch({ 'GET /api/tags': () => ({ tags: TAGS }), ...over });
    onChange = spy<[string[]]>();
    ti = new TagsInput(root, { tags, onChange });
    ti.mount();
  }
  const input = () => must(root.querySelector<HTMLInputElement>('.tag-text-field'), 'text field');
  const box = () => must(root.querySelector<HTMLElement>('.tags-suggestions'), 'suggestions');
  const items = () => [...box().querySelectorAll<HTMLElement>('.suggestion-item')];
  async function typeQuery(q: string) {
    input().value = q;
    fire(input(), 'input');
    await debounce();
  }

  let proto: { scrollIntoView?: unknown };
  let savedScroll: unknown;
  beforeEach(() => {
    dom = setupDOM();
    // linkedom has no MouseEvent and no scrollIntoView. The keyboard paths use
    // both; setupDOM's cleanup puts the old MouseEvent global back.
    if (!globalThis.MouseEvent) globalThis.MouseEvent = window.Event as unknown as typeof MouseEvent;
    proto = Object.getPrototypeOf(document.createElement('div'));
    savedScroll = proto.scrollIntoView;
    proto.scrollIntoView = () => {};
    root = document.createElement('div');
    document.body.appendChild(root);
  });
  afterEach(() => {
    proto.scrollIntoView = savedScroll;
    ti?.unmount();
    net?.restore();
    dom.cleanup();
  });

  test('typing lists the matches by path, without the tags it has, plus a create item', async () => {
    mount(['trees']);
    await typeQuery('TR');
    assert.ok(box().classList.contains('show'));
    assert.deepEqual(items().map(i => i.textContent), ['travel', 'travel / trains', '＋ Create "TR"…']);
    assert.equal(net.sent('GET', '/api/tags').length, 1);
    await typeQuery('tra');
    assert.equal(net.sent('GET', '/api/tags').length, 1, 'the tag list loads one time');
  });

  test('an exact match has no create item', async () => {
    mount();
    await typeQuery('travel');
    assert.deepEqual(items().map(i => i.textContent), ['travel']);
  });

  test('ArrowDown and ArrowUp move the selection and wrap; Enter adds the selected tag', async () => {
    mount();
    await typeQuery('tr');
    const field = input();
    key(field, 'ArrowDown');
    assert.ok(items()[0].classList.contains('selected'));
    key(field, 'ArrowDown');
    assert.ok(items()[1].classList.contains('selected'));
    assert.ok(!items()[0].classList.contains('selected'), 'one item is selected at a time');
    key(field, 'ArrowUp');
    key(field, 'ArrowUp');
    assert.equal(ti.state.selectedIndex, items().length - 1, 'up from the first item wraps to the last');
    key(field, 'ArrowDown');
    assert.equal(ti.state.selectedIndex, 0, 'down from the last item wraps to the first');
    key(field, 'Enter');
    assert.deepEqual(ti.getTags(), ['travel']);
    assert.deepEqual(last(onChange.calls), [['travel']]);
    assert.ok(!box().classList.contains('show'));
  });

  test('arrows do nothing while the list is closed', () => {
    mount();
    const ev = key(input(), 'ArrowDown');
    assert.equal(ev.defaultPrevented, false);
    assert.equal(ti.state.selectedIndex, -1);
  });

  test('Tab takes the first suggestion; Tab with no list moves on', async () => {
    mount();
    const plainTab = key(input(), 'Tab');
    assert.equal(plainTab.defaultPrevented, false);
    await typeQuery('tre');
    const ev = key(input(), 'Tab');
    assert.ok(ev.defaultPrevented);
    assert.deepEqual(ti.getTags(), ['trees']);
  });

  test('Enter and comma add the typed text; a duplicate is not added', () => {
    mount(['one']);
    input().value = 'two,';
    key(input(), ',');
    input().value = 'one';
    key(input(), 'Enter');
    assert.deepEqual(ti.getTags(), ['one', 'two']);
    assert.equal(onChange.calls.length, 1);
  });

  test('a comma typed in the text adds the part before it and searches the rest', async () => {
    mount();
    input().value = 'alpha,tre';
    fire(input(), 'input');
    assert.deepEqual(ti.getTags(), ['alpha']);
    assert.equal(ti.state.input, 'tre');
    await debounce();
    assert.deepEqual(items().map(i => i.textContent), ['nature / trees', '＋ Create "tre"…']);
    input().value = 'beta,';
    fire(input(), 'input');
    assert.deepEqual(ti.getTags(), ['alpha', 'beta']);
    assert.ok(!box().classList.contains('show'), 'nothing after the comma: the list closes');
  });

  test('an Android line break adds the tag', () => {
    mount();
    input().value = 'gamma\n';
    fire(input(), 'input', { inputType: 'insertLineBreak' });
    assert.deepEqual(ti.getTags(), ['gamma']);
  });

  test('an empty input closes the list', async () => {
    mount();
    await typeQuery('tr');
    input().value = '  ';
    fire(input(), 'input');
    assert.ok(!box().classList.contains('show'));
  });

  test('Backspace in an empty field removes the last tag; Escape closes the list', async () => {
    mount(['a', 'b']);
    key(input(), 'Backspace');
    assert.deepEqual(ti.getTags(), ['a']);
    assert.deepEqual(last(onChange.calls), [['a']]);
    await typeQuery('tr');
    key(input(), 'Escape');
    assert.ok(!box().classList.contains('show'));
  });

  test('blur closes the list after a delay', async () => {
    mount();
    await typeQuery('tr');
    fire(input(), 'blur');
    assert.ok(box().classList.contains('show'), 'the list stays for a click to land');
    await new Promise(r => setTimeout(r, 220));
    assert.ok(!box().classList.contains('show'));
  });

  test('a failed tag list closes the suggestions', async () => {
    mount([], { 'GET /api/tags': () => fail(500, 'down') });
    await typeQuery('tr');
    assert.ok(!box().classList.contains('show'));
  });

  test('a click on a chip opens its family popover; the remove button does not', async () => {
    mount(['travel']);
    await typeQuery('tre');
    const chip = must(root.querySelector<HTMLElement>('.tag-chip'));
    click(must(chip.querySelector<HTMLElement>('.tag-remove')));
    assert.deepEqual(ti.getTags(), []);
    assert.ok(document.querySelector('.tfp-overlay') === null, 'the remove button opens no popover');
    ti.setState({ tags: ['travel'] });
    click(must(root.querySelector<HTMLElement>('.tag-chip')));
    await settleAll();
    assert.ok(document.querySelector('.tfp-overlay .tfp-container'), 'the family popover opens');
    document.querySelector('.tfp-overlay')?.remove();
  });

  test('Create opens the popover; a parent search picks a parent; Create sends both', async () => {
    mount([], { 'POST /api/tags': () => ({ id: 9, name: 'tram' }) });
    await typeQuery('tram');
    const create = must(items().find(i => i.classList.contains('suggestion-create')));
    fire(create, 'mousedown');
    const pop = must(box().querySelector<HTMLElement>('.tag-create-popover'));
    assert.equal(must(pop.querySelector<HTMLInputElement>('.new-tag-name')).value, 'tram');

    const parent = must(pop.querySelector<HTMLInputElement>('.new-tag-parent'));
    const parents = must(pop.querySelector<HTMLElement>('.parent-suggestions'));
    parent.value = 'zzz';
    fire(parent, 'input');
    await debounce();
    assert.ok(!parents.classList.contains('show'), 'no match: no parent list');
    parent.value = 'trav';
    fire(parent, 'input');
    await debounce();
    assert.ok(parents.classList.contains('show'));
    fire(must(parents.querySelector<HTMLElement>('.suggestion-item')), 'mousedown');
    assert.equal(parent.value, 'travel');

    click(must(pop.querySelector<HTMLElement>('.btn-create')));
    await settleAll();
    assert.deepEqual(net.sent('POST', '/api/tags')[0].body, { name: 'tram', parent_ids: [1] });
    assert.deepEqual(ti.getTags(), ['tram']);
    assert.equal(ti._allTags.length, 0, 'the tag list loads again on the next search');
  });

  test('the popover: a cleared parent sends no parent, Enter creates, Escape and Cancel close', async () => {
    mount([], { 'POST /api/tags': () => ({ id: 9, name: 'x' }) });
    ti._allTags = TAGS.map(t => ({ ...t })) as unknown as TagsInput['_allTags'];
    ti._showCreateTagPopover('first');
    let pop = must(box().querySelector<HTMLElement>('.tag-create-popover'));
    const parent = must(pop.querySelector<HTMLInputElement>('.new-tag-parent'));
    parent.value = '';
    fire(parent, 'input');
    key(pop, 'Enter');
    await settleAll();
    assert.deepEqual(net.sent('POST', '/api/tags')[0].body, { name: 'first' });

    ti._showCreateTagPopover('second');
    pop = must(box().querySelector<HTMLElement>('.tag-create-popover'));
    key(pop, 'Escape');
    assert.ok(!box().classList.contains('show'));
    assert.equal(ti.state.isPopoverOpen, false);

    ti._showCreateTagPopover('third');
    pop = must(box().querySelector<HTMLElement>('.tag-create-popover'));
    must(pop.querySelector<HTMLInputElement>('.new-tag-name')).value = '  ';
    click(must(pop.querySelector<HTMLElement>('.btn-create')));
    click(must(pop.querySelector<HTMLElement>('.btn-cancel')));
    assert.ok(!box().classList.contains('show'));
    assert.equal(net.sent('POST', '/api/tags').length, 1, 'an empty name sends nothing');
  });

  test('a refused create alerts and adds no tag', async () => {
    mount([], { 'POST /api/tags': () => fail(409, 'exists') });
    const alerts = spy<[string]>();
    const savedAlert = globalThis.alert;
    const savedError = console.error;
    globalThis.alert = alerts;
    console.error = () => {};
    try {
      await typeQuery('dup');
      fire(must(items()[0]), 'mousedown');
      click(must(box().querySelector<HTMLElement>('.btn-create')));
      await settleAll();
    } finally {
      globalThis.alert = savedAlert;
      console.error = savedError;
    }
    assert.deepEqual(alerts.calls, [['Failed to create tag. It may already exist.']]);
    assert.deepEqual(ti.getTags(), []);
  });

  test('the list drops up when the field is near the bottom of the window', async () => {
    mount();
    Object.assign(window, { innerHeight: 600 });
    input().getBoundingClientRect = () => ({ top: 500, bottom: 520 } as DOMRect);
    await typeQuery('tr');
    assert.ok(box().classList.contains('drop-up'));
  });
});
