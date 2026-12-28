/**
 * Timeline mounted on a fake /api/timeline: the load (empty data, a load
 * error, one page of years), the open range, the taps, the keys, the wheel,
 * the drag and the short form's spinner panel.
 */

import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import { setupDOM, fire } from './helpers/dom.ts';
import { jsonResponse } from './helpers/fetch.ts';
import { mount as mountTimeline, Timeline } from '../src/plugins/timeline/index.ts';
import type { TimelineProps, TimelineRange } from '../src/plugins/timeline/index.ts';

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r)); };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const last = <T>(a: T[]): T | undefined => a[a.length - 1];

const pills = (years: number[]) => years.map((year) => ({ slug: String(year), name: String(year), year, is_decade: false, post_count: 2 }));

describe('Timeline mounted', () => {
  let dom: ReturnType<typeof setupDOM>;
  let fetched: string[];
  let reply: () => { ok: boolean; status: number; body: unknown };
  let ranges: TimelineRange[];
  let comp: Timeline | null;
  let host: HTMLElement;
  let errors: unknown[][];
  const savedFetch = globalThis.fetch;
  const savedError = console.error;

  beforeEach(() => {
    dom = setupDOM();
    fetched = [];
    ranges = [];
    errors = [];
    comp = null;
    console.error = (...args: unknown[]) => { errors.push(args); };
    reply = () => ({ ok: true, status: 200, body: { pills: pills([2020, 2021, 2022, 2023, 2024]) } });
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      fetched.push(String(input));
      return jsonResponse(reply());
    }) as typeof fetch;
  });

  afterEach(() => {
    if (comp && !comp._unmounted) comp.unmount();
    console.error = savedError;
    globalThis.fetch = savedFetch;
    dom.cleanup();
  });

  const start = async (props: TimelineProps = {}, wrapClass = '') => {
    const outer = dom.document.createElement('div');
    if (wrapClass) outer.className = wrapClass;
    host = dom.document.createElement('div');
    outer.appendChild(host);
    dom.body.appendChild(outer);
    comp = mountTimeline(host, { mode: 'filter', onRangeChange: (r) => ranges.push(r), ...props });
    await settle();
    return comp;
  };
  const pillYears = () => [...host.querySelectorAll<HTMLElement>('.timeline-pill-btn')].map((b) => b.dataset.year || b.textContent?.trim());
  const activeYear = () => host.querySelector<HTMLElement>('.timeline-pill-btn.is-active')?.dataset.year;
  const pill = (y: number) => host.querySelector(`.timeline-pill-btn[data-year="${y}"]`) as HTMLElement;
  const strip = () => host.querySelector('.timeline-strip') as HTMLElement;

  test('it asks for the context tag and renders the collapsed pill', async () => {
    let rendered = 0;
    dom.body.addEventListener('timeline:render', () => { rendered++; });
    await start({ context: 'fern' });
    assert.strictEqual(fetched.length, 1);
    assert.strictEqual(new URL(fetched[0], 'http://x').searchParams.get('context'), 'fern');
    assert.deepStrictEqual(pillYears(), ['All years']);
    assert.ok(host.querySelector('.timeline-container.is-collapsed'));
    assert.ok(rendered >= 1);
    assert.deepStrictEqual(ranges, []);
  });

  test('no years: the timeline removes itself', async () => {
    reply = () => ({ ok: true, status: 200, body: { pills: [] } });
    await start();
    assert.ok(comp?._unmounted);
    assert.strictEqual(host.innerHTML, '');
  });

  test('a 404 removes the timeline without a log; another error logs it', async () => {
    reply = () => ({ ok: false, status: 404, body: { error: 'off' } });
    await start();
    assert.ok(comp?._unmounted);
    assert.strictEqual(errors.length, 0);
    reply = () => ({ ok: false, status: 500, body: { error: 'boom' } });
    await start();
    assert.ok(comp?._unmounted);
    assert.strictEqual(errors.length, 1);
    assert.match(String(errors[0][0]), /Timeline fetch failed/);
  });

  test('an initial year opens expanded and reports it, unless quiet', async () => {
    await start({ initialYear: '2022' });
    assert.deepStrictEqual(pillYears(), ['2021', '2022', '2023']);
    assert.strictEqual(activeYear(), '2022');
    assert.deepStrictEqual(ranges, [{ from: 2022, to: 2022, source: 'pill', isFullExtent: false }]);
    comp?.unmount();
    ranges = [];
    await start({ initialYear: '2021', quiet: true });
    assert.strictEqual(activeYear(), '2021');
    assert.deepStrictEqual(ranges, []);
  });

  test('a year with no posts is ignored; a range over all years stays collapsed', async () => {
    await start({ initialYear: '1999' });
    assert.deepStrictEqual(pillYears(), ['All years']);
    comp?.unmount();
    await start({ initialRange: { from: 2000, to: 2030 } });
    assert.deepStrictEqual(pillYears(), ['All years']);
    comp?.unmount();
    await start({ initialRange: { from: 2021, to: 2022 } });
    assert.deepStrictEqual(last(ranges), { from: 2021, to: 2022, source: 'pill', isFullExtent: false });
  });

  test('a keyboard click on "All years" expands; Escape collapses and reports all years', async () => {
    await start();
    fire(host.querySelector('[data-action="expand"]') as HTMLElement, 'click', { detail: 0 });
    assert.ok(host.querySelector('.timeline-container.is-expanded'));
    const y = Number(activeYear());
    assert.deepStrictEqual(last(ranges), { from: y, to: y, source: 'pill', isFullExtent: false });
    fire(strip(), 'keydown', { key: 'Escape' });
    assert.deepStrictEqual(pillYears(), ['All years']);
    assert.deepStrictEqual(last(ranges), { from: 2020, to: 2024, source: 'pill', isFullExtent: true });
  });

  test('ArrowLeft and ArrowRight move one year; a keyboard click picks a year', async () => {
    await start({ initialYear: '2022' });
    const left = fire(strip(), 'keydown', { key: 'ArrowLeft' });
    assert.ok(left.defaultPrevented);
    assert.strictEqual(activeYear(), '2021');
    fire(strip(), 'keydown', { key: 'ArrowRight' });
    fire(strip(), 'keydown', { key: 'ArrowRight' });
    assert.strictEqual(activeYear(), '2023');
    fire(pill(2024), 'click', { detail: 0 });
    assert.strictEqual(activeYear(), '2024');
    // The same year again reports nothing.
    const n = ranges.length;
    fire(pill(2024), 'click', { detail: 0 });
    assert.strictEqual(ranges.length, n);
  });

  test('a pointer tap picks its year after the double-tap wait; a double tap collapses', async () => {
    Timeline.DOUBLE_TAP_MS = 20;
    try {
      await start({ initialYear: '2022' });
      fire(pill(2023), 'click', { detail: 1 });
      assert.strictEqual(activeYear(), '2022', 'the tap waits');
      await wait(40);
      assert.strictEqual(activeYear(), '2023');
      fire(pill(2023), 'click', { detail: 1 });
      fire(pill(2023), 'click', { detail: 2 });
      assert.deepStrictEqual(pillYears(), ['All years']);
      // A single tap on "All years" does nothing; a double tap expands.
      fire(host.querySelector('[data-action="expand"]') as HTMLElement, 'click', { detail: 1 });
      await wait(40);
      assert.deepStrictEqual(pillYears(), ['All years']);
      const all = host.querySelector('[data-action="expand"]') as HTMLElement;
      fire(all, 'click', { detail: 1 });
      fire(all, 'click', { detail: 2 });
      assert.ok(host.querySelector('.timeline-container.is-expanded'));
      assert.strictEqual(activeYear(), '2023', 'expand goes back to the last year picked');
    } finally {
      Timeline.DOUBLE_TAP_MS = 300;
    }
  });

  test('the wheel previews one year per step and commits after a pause', async () => {
    Timeline.WHEEL_COMMIT_MS = 10;
    try {
      await start({ initialYear: '2022' });
      const n = ranges.length;
      const ev = fire(strip(), 'wheel', { deltaX: 0, deltaY: -30 });
      assert.ok(ev.defaultPrevented);
      fire(strip(), 'wheel', { deltaX: -40, deltaY: 0 });
      assert.strictEqual(activeYear(), '2021', 'the preview shows the earlier year');
      assert.strictEqual(ranges.length, n, 'the preview reports nothing');
      await wait(30);
      assert.deepStrictEqual(last(ranges), { from: 2021, to: 2021, source: 'pill', isFullExtent: false });
    } finally {
      Timeline.WHEEL_COMMIT_MS = 250;
    }
  });

  test('a horizontal drag previews years and commits on release; its click is not a tap', async () => {
    await start({ initialYear: '2022' });
    const n = ranges.length;
    // A right-button mouse press starts nothing.
    fire(strip(), 'pointerdown', { pointerId: 1, pointerType: 'mouse', button: 2, clientX: 100, clientY: 0 });
    assert.strictEqual(comp?._drag, null);
    fire(strip(), 'pointerdown', { pointerId: 1, pointerType: 'touch', button: 0, clientX: 100, clientY: 0 });
    fire(dom.window, 'pointermove', { pointerId: 2, clientX: 300, clientY: 0 });
    fire(dom.window, 'pointermove', { pointerId: 1, clientX: 110, clientY: 0 });
    assert.strictEqual(activeYear(), '2022', 'under the step width nothing moves');
    fire(dom.window, 'pointermove', { pointerId: 1, clientX: 60, clientY: 0 });
    assert.strictEqual(activeYear(), '2023', 'a drag left shows the later year');
    assert.strictEqual(ranges.length, n);
    fire(dom.window, 'pointerup', { pointerId: 1 });
    assert.deepStrictEqual(last(ranges), { from: 2023, to: 2023, source: 'pill', isFullExtent: false });
    const click = fire(pill(2024), 'click', { detail: 1 });
    assert.strictEqual(activeYear(), '2023', 'the click that ends a slide is eaten');
    assert.ok(click);
    // A press and release with no move is not a slide.
    fire(strip(), 'pointerdown', { pointerId: 3, pointerType: 'touch', button: 0, clientX: 100, clientY: 0 });
    fire(dom.window, 'pointercancel', { pointerId: 3 });
    assert.strictEqual(comp?._drag, null);
    assert.strictEqual(comp?._slid, false);
  });

  test('the short form: a tap opens the spinner panel; keys preview, Enter confirms', async () => {
    await start({ initialYear: '2022' }, 'fold-timeline');
    fire(pill(2022), 'click', { detail: 1 });
    assert.ok(host.querySelector('.timeline-spinner'), 'the panel opens');
    const years = [...host.querySelectorAll<HTMLElement>('.timeline-spinner-year')].map((b) => b.dataset.year);
    assert.deepStrictEqual(years, ['2021', '2022', '2023']);
    const n = ranges.length;
    fire(strip(), 'keydown', { key: 'ArrowUp' });
    assert.strictEqual(host.querySelector<HTMLElement>('.timeline-spinner-year.is-active')?.dataset.year, '2021');
    fire(strip(), 'keydown', { key: 'ArrowDown' });
    fire(strip(), 'keydown', { key: 'ArrowDown' });
    assert.strictEqual(host.querySelector<HTMLElement>('.timeline-spinner-year.is-active')?.dataset.year, '2023');
    assert.strictEqual(ranges.length, n);
    // Another key is not handled.
    assert.ok(!fire(strip(), 'keydown', { key: 'x' }).defaultPrevented);
    fire(strip(), 'keydown', { key: 'Enter' });
    assert.strictEqual(host.querySelector('.timeline-spinner'), null);
    assert.deepStrictEqual(last(ranges), { from: 2023, to: 2023, source: 'pill', isFullExtent: false });
  });

  test('the short form: Escape, a second tap and an outside press close the panel without a change', async () => {
    await start({ initialYear: '2022', quiet: true }, 'fold-timeline');
    const open = () => fire(pill(Number(activeYear())), 'click', { detail: 0 });
    open();
    fire(strip(), 'keydown', { key: 'ArrowUp' });
    fire(strip(), 'keydown', { key: 'Escape' });
    assert.strictEqual(host.querySelector('.timeline-spinner'), null);
    assert.strictEqual(activeYear(), '2022');

    open();
    fire(pill(2022), 'click', { detail: 0 });
    assert.strictEqual(host.querySelector('.timeline-spinner'), null);

    open();
    fire(dom.body, 'pointerdown', {});
    assert.strictEqual(host.querySelector('.timeline-spinner'), null);
    assert.deepStrictEqual(ranges, []);
  });

  test('the short form: a double tap on the pill collapses the timeline', async () => {
    await start({ initialYear: '2022' }, 'fold-timeline');
    fire(pill(2022), 'click', { detail: 1 });
    fire(pill(2022), 'click', { detail: 2 });
    assert.strictEqual(host.querySelector('.timeline-spinner'), null);
    assert.deepStrictEqual(pillYears(), ['All years']);
  });

  test('the spinner panel: a vertical drag and the wheel move the preview; a tap confirms', async () => {
    await start({ initialYear: '2023' }, 'fold-timeline');
    fire(pill(2023), 'click', { detail: 1 });
    const panel = () => host.querySelector('.timeline-spinner') as HTMLElement;
    const shown = () => host.querySelector<HTMLElement>('.timeline-spinner-year.is-active')?.dataset.year;
    // The strip does not start a slide while the panel is open.
    fire(strip(), 'pointerdown', { pointerId: 9, pointerType: 'touch', button: 0, clientX: 0, clientY: 0 });
    assert.strictEqual(comp?._drag, null);
    fire(panel(), 'pointerdown', { pointerId: 4, pointerType: 'touch', button: 0, clientX: 0, clientY: 100 });
    fire(dom.window, 'pointermove', { pointerId: 4, clientX: 0, clientY: 110 });
    assert.strictEqual(shown(), '2023');
    fire(dom.window, 'pointermove', { pointerId: 4, clientX: 0, clientY: 140 });
    assert.strictEqual(shown(), '2022', 'a drag down shows the earlier year');
    fire(dom.window, 'pointerup', { pointerId: 4 });
    assert.ok(panel(), 'the panel keeps the preview until a confirm');
    fire(panel(), 'wheel', { deltaY: 30 });
    assert.strictEqual(shown(), '2022');
    fire(panel(), 'wheel', { deltaY: 40 });
    assert.strictEqual(shown(), '2023');
    // A tap on a neighbour previews it; a tap on the shown one confirms. The
    // flag that eats the click at the end of a slide clears on the next tick.
    await wait(0);
    fire(host.querySelector('.timeline-spinner-year[data-year="2022"]') as HTMLElement, 'click', { detail: 1 });
    assert.strictEqual(shown(), '2022');
    fire(host.querySelector('.timeline-spinner-year[data-year="2022"]') as HTMLElement, 'click', { detail: 1 });
    assert.strictEqual(panel(), null);
    assert.deepStrictEqual(last(ranges), { from: 2022, to: 2022, source: 'pill', isFullExtent: false });
  });

  test('setScope moves without a report; before the load it sets the open range', async () => {
    reply = () => ({ ok: true, status: 200, body: { pills: pills([2020, 2021, 2022]) } });
    const outer = dom.document.createElement('div');
    host = dom.document.createElement('div');
    outer.appendChild(host);
    dom.body.appendChild(outer);
    comp = new Timeline(host, { mode: 'filter', onRangeChange: (r) => ranges.push(r) });
    comp.mount();
    comp.setScope({ from: 2021, to: 2021 });
    await settle();
    assert.strictEqual(activeYear(), '2021');
    ranges = [];
    comp.setScope({ from: 2022, to: 2022 });
    assert.strictEqual(activeYear(), '2022');
    comp.setScope({ from: 2022, to: 2022 });
    comp.setScope({ from: 2019, to: 2030 });
    assert.deepStrictEqual(pillYears(), ['All years']);
    comp.setScope(null);
    comp.setCount(12);
    assert.strictEqual(comp.props.total, 12);
    assert.deepStrictEqual(ranges, []);
    // A collapse with no scope does nothing.
    comp.collapse();
    assert.deepStrictEqual(ranges, []);
  });

  test('the active pill is scrolled to the middle of a clipped strip', async () => {
    await start({ initialYear: '2022' });
    const s = strip();
    Object.defineProperty(s, 'scrollWidth', { configurable: true, value: 300 });
    Object.defineProperty(s, 'clientWidth', { configurable: true, value: 100 });
    Object.defineProperty(s, 'offsetLeft', { configurable: true, value: 0 });
    const active = host.querySelector('.timeline-pill-btn.is-active') as HTMLElement;
    Object.defineProperty(active, 'offsetLeft', { configurable: true, value: 150 });
    Object.defineProperty(active, 'offsetWidth', { configurable: true, value: 40 });
    comp?._scrollActiveIntoView();
    assert.strictEqual(s.scrollLeft, 120);
  });

  test('unmount removes the listeners and the pending timers', async () => {
    await start({ initialYear: '2022' });
    fire(pill(2023), 'click', { detail: 1 });
    fire(strip(), 'wheel', { deltaY: 70 });
    fire(strip(), 'pointerdown', { pointerId: 5, pointerType: 'touch', button: 0, clientX: 0, clientY: 0 });
    assert.ok(comp?._tapTimer);
    comp?.unmount();
    assert.strictEqual(comp?._tapTimer, null);
    assert.strictEqual(comp?._wheelTimer, null);
    assert.strictEqual(comp?._drag, null);
    const n = ranges.length;
    await wait(350);
    assert.strictEqual(ranges.length, n);
  });
});
