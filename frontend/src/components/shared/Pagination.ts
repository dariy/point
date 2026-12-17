/**
 * Pagination component.
 */

import { Component } from '../Component.ts';
import { html } from '../../utils/helpers.ts';

export interface PaginationProps {
  /** Current page. */
  page: number;
  /** Last page. */
  pages?: number;
  /**
   * First page — 1 normally. The home feed lowers it to 0 or below for the
   * owner, where the non-positive pages hold the scheduled queue (see
   * pages/public/HomePage.ts).
   */
  minPage?: number;
  /** Total items. */
  total?: number;
  /**
   * Show the item count as a tooltip instead of a label (for tight housings
   * like the footer's centre slot), and add a hidden "page/pages" count that
   * CSS can show in place of the page numbers.
   */
  compact?: boolean;
  /** Called with the page navigated to. */
  onPage?: (page: number) => void;
}

type PageItem = number | '…';

export class Pagination extends Component<PaginationProps> {
  render() {
    const { page, pages, total, compact } = this.props;
    const minPage = this._minPage();
    if (!pages || pages - minPage < 1) return html``;

    const items = this._buildItems(page, pages, minPage);

    const buttons = items.map((item) => {
      if (item === '…') {
        return html`<span class="page-ellipsis" aria-hidden="true">…</span>`;
      }
      const classes = ['page-btn'];
      if (item === page) classes.push('active');
      // A scheduled page is not part of the published site; mark it so the
      // paginator reads as two halves rather than one odd run of numbers.
      if (item < 1) classes.push('page-scheduled');
      const current = item === page ? html` aria-current="page"` : '';
      return html`<button class="${classes.join(' ')}"${current} data-action="page" data-page="${item}" type="button">${item}</button>`;
    });

    const prevDisabled = page <= minPage ? html` disabled` : '';
    const nextDisabled = page >= pages ? html` disabled` : '';

    const info = compact
      ? ''
      : html`<span class="page-info" aria-live="polite">${total} items</span>`;
    const title = compact ? html` title="${total} items"` : '';
    // Compact housings also get a short "page/pages" count. CSS hides it by
    // default (common/pagination.css); the narrow atlas footer line shows it
    // in place of the page numbers, so the line keeps its buttons in sight
    // (css/public/footer.css).
    const count = compact
      ? html`<span class="page-count" aria-label="Page ${page} of ${pages}">${page}/${pages}</span>`
      : '';

    return html`
      <nav class="pagination"${title} aria-label="Page navigation">
        <button class="page-btn page-prev" data-action="page" data-page="${page - 1}" type="button"${prevDisabled} aria-label="Previous page">&#8592;</button>
        <span class="page-numbers">${buttons}</span>
        ${count}
        <button class="page-btn page-next" data-action="page" data-page="${page + 1}" type="button"${nextDisabled} aria-label="Next page">&#8594;</button>
        ${info}
      </nav>`;
  }

  /**
   * Every button in here is a page jump, and the whole strip is rebuilt on each
   * render — so it is bound once, at the container, rather than button by
   * button on every pass. The bounds check stays: prev/next at either end are
   * `disabled` in the markup, and a disabled control is the one case where the
   * attribute, not the handler, is what stops the navigation.
   */
  actions = {
    page(this: Pagination, _e: Event, el: HTMLButtonElement) {
      if (el.disabled) return;
      const p = parseInt(el.dataset.page ?? '', 10);
      const { pages, onPage } = this.props;
      if (p >= this._minPage() && pages !== undefined && p <= pages && onPage) {
        onPage(p);
      }
    },
  };

  /** First reachable page — 1 unless a caller opened the feed to the left. */
  _minPage() {
    const m = this.props.minPage;
    return m !== undefined && Number.isInteger(m) && m < 1 ? m : 1;
  }

  /**
   * Build a compact page number array with ellipsis gaps.
   * e.g. [1, '…', 4, 5, 6, '…', 10]
   */
  _buildItems(page: number, pages: number, minPage = 1): PageItem[] {
    const span = pages - minPage + 1;
    if (span <= 7) {
      return Array.from({ length: span }, (_, i) => minPage + i);
    }
    const items: PageItem[] = [];
    const addRange = (from: number, to: number) => {
      for (let i = from; i <= to; i++) items.push(i);
    };
    items.push(minPage);
    if (page > minPage + 2) items.push('…');
    addRange(Math.max(minPage + 1, page - 1), Math.min(pages - 1, page + 1));
    if (page < pages - 2) items.push('…');
    items.push(pages);
    return items;
  }
}
