/**
 * ImmersiveSheetViewer — alternate immersive overlay (the "sheet" mode).
 *
 * Shows the photo exactly like the classic immersive viewer (it extends
 * MediaViewer and reuses all of its carousel / zoom / cross-post machinery),
 * but replaces the overlay with a swipe-up detail sheet:
 *
 *   - Closed state: just the photo, with a small "swipe up" hint and a floating
 *     back / share bar.
 *   - Open state: the photo (and the sheet beneath it) slide up far enough to
 *     reveal the full sheet — breadcrumb, title, excerpt, tags, the map of the
 *     post's place, EXIF (inline, no extra click), action buttons and footer.
 *
 * The map is not a second map. The sheet has an empty slot (only for a post
 * with its own geo-tag, and only with `tags-atlas` on), and the atlas ocean
 * shows its one map through it (`presentAtlasOcean` with a window). The ocean
 * puts its map container in the slot, so the map moves with the slot when the
 * sheet drags, slides and scrolls, with no call. The viewer presents the
 * window again only for a new box or slot (a resize, a rotation, a new post);
 * the ocean is `hidden` again when the sheet closes or the viewer goes.
 *
 * The gesture is a snap: it only ever rests fully open or fully closed, never
 * mid-way. Swipe up opens, swipe down collapses (or, when already closed,
 * dismisses the viewer).
 *
 * The open sheet stops under the chrome cluster, and its content scrolls. In
 * the scroller, a drag down with the scroll at the top drags the sheet; all
 * other drags scroll the content (_wireSheetScroll).
 *
 * Prev/next keeps the sheet state. An open sheet stays open on the next post,
 * with no slide, at the top of its scroll, and the window frames the next
 * post's geo-tag. The state is in each post's history entry (`sheetKept`,
 * atlasFromPost.ts), so Back and Forward show each entry as the reader left it.
 *
 * Touch input in landscape (the same test as the map layer's side split,
 * atlasLayerLayout.ts::onAtlasSide) uses the side layout. The sheet is a
 * panel at the right, with two states:
 *
 *   - Shut: the photo fills the screen. The panel is off the screen on the
 *     right, and a "Details" tab shows at the right edge.
 *   - Open: the panel slides in from the right over the photo (CSS, in
 *     SHEET_ANIM_MS). In the same time the photo stage shrinks to the area
 *     left of the panel. The panel scrolls.
 *
 * The tab, a swipe up on the photo or ArrowUp opens the panel. The grip (a bar
 * on the left edge of the panel), a tap on the photo, a swipe down on the
 * photo or Escape shuts it. A swipe down on the full-screen photo dismisses.
 * A swipe left or right on the photo steps, with the panel open or shut. The
 * panel has no drag, and a touch in it starts no swipe. The viewer keeps one
 * sheet state for both orientations: a rotation changes the layout with no
 * reload and keeps an open sheet open and a shut sheet shut.
 *
 * Selected via the `immersive_overlay_mode` site setting (classic | sheet);
 * the classic MediaViewer is left untouched.
 */

import type { MediaViewerProps } from '../../components/shared/MediaViewer.ts';
import { MediaViewer } from '../../components/shared/MediaViewer.ts';
import type { PostStub } from '../../api/posts.ts';
import { html, setHTML, linkify, raw, sharePost, navigate } from '../../utils/helpers.ts';
import { getNavTags, getSettings, getTheme, getUser, setTheme } from '../../store.ts';
import { pluginHost } from '../../core/pluginHost.ts';
import { ViewContext } from '../../utils/viewContext.ts';
import { renderTagLink, buildTagIndex, parseTagUrl, postGeoTag } from '../../utils/tagLinks.ts';
import { atlasPresentation, collapseAtlasOcean, expandAtlasOcean, presentAtlasOcean } from '../tags-atlas/atlasOcean.ts';
import type { AtlasWindow } from '../tags-atlas/atlasOcean.ts';
import { fromPostState, sheetKeptOf, sheetKeptState, sheetReturnOf, sheetReturnState } from '../tags-atlas/atlasFromPost.ts';
import { markAtlasOpen, takeAtlasReturn } from '../../utils/atlasReturn.ts';
import { searchWithState, searchWithView } from '../tags-atlas/atlasLayerState.ts';
import { onAtlasSide } from '../tags-atlas/atlasLayerLayout.ts';
import { setupTagFlyout } from '../../utils/tagFlyout.ts';
import { exifVisible, buildExifMap, metadataForSrc, curatedExifRows } from '../../utils/exif.ts';
import { SHARE_SVG, EDIT_SVG, RSS_SVG, SUN_SVG, MOON_SVG, CHEVRON_SVG } from '../../utils/icons.ts';
import { immersiveNavTargets } from '../../utils/immersiveNav.ts';
import { renderCopyright } from '../../utils/copyright.ts';
const SHEET_ANIM_MS = 340;
const SHEET_ANIM = `transform ${SHEET_ANIM_MS / 1000}s cubic-bezier(0.22, 0.61, 0.36, 1)`;
/** The map zoom in the sheet's slot: a town and its streets. */
const SHEET_MAP_ZOOM = 10;
/** The full map's zoom after a tap on the slot: the place and the places near it. */
const FULL_MAP_ZOOM = 6;
export class ImmersiveSheetViewer extends MediaViewer {
  _sheetOpen: boolean;
  _sheetHeight: number;
  _currentOffset: number;
  _sheetDrag: boolean;
  _wrapper: HTMLElement | null = null;
  _sheetExifMeta: ReturnType<typeof metadataForSrc>[] | null = null;
  _sheetFlyoutCleanup: (() => void) | null = null;
  _sheetCommentsComps: { unmount?: () => void }[] | null = null;
  _onResize: (() => void) | null = null;
  /** Stop the frames that measure the sheet again after a resize. */
  _resizeSettleStop: (() => void) | null = null;
  _sheetObserver: ResizeObserver | null = null;
  _swipeAxis: 'v' | 'h' | null = null;
  /** The current touch started in the map slot: the swipe leaves the sheet alone. */
  _swipeInMap = false;
  /**
   * The owner of the current touch in the open sheet's scroller, set on the
   * first move (_wireSheetScroll). 'sheet': a drag down with the scroll at the
   * top, so the sheet follows the finger and the scroller does not scroll.
   * 'scroll': all other drags, so the scroller scrolls and the sheet stays.
   * null: no decision yet, or the touch is not in the scroller.
   */
  _touchOwner: 'sheet' | 'scroll' | null = null;
  /** The current touch started in the open sheet's scroller (bottom layout). */
  _touchInScroll = false;
  _touchStartX = 0;
  _touchStartY = 0;
  /** The ocean shows through this viewer's slot. */
  _mapShown = false;
  /** Stop the frame loop that keeps the window on the slot during a sheet slide. */
  _mapFollowStop: (() => void) | null = null;
  /** A tap opened the full map: the ocean is not this viewer's now. */
  _mapLeaving = false;
  /** The way back from the full map: the ocean shrinks into the slot (collapse). */
  _mapReturning = false;
  /** The history entry was read for a return (once per viewer). */
  _returnChecked = false;
  /** Touch landscape: the sheet is a panel that slides in from the right. */
  _side = false;
  /** Stop the side watcher (onAtlasSide). */
  _sideStop: (() => void) | null = null;
  constructor(container: HTMLElement, props: MediaViewerProps = {}) {
    super(container, props);
    this._sheetOpen = false; // current snap state
    this._sheetHeight = 0; // px the stage travels when fully open
    this._currentOffset = 0; // px currently translated
    this._sheetDrag = false; // true when the active vertical drag drives the sheet
  }

  // EXIF is rendered inline inside the sheet, so skip the floating flyout.
  _useFloatingExif() {
    return false;
  }
  _renderExtras() {
    return html`
      <button class="immersive-sheet-hint" type="button" aria-label="Show details">
        <span class="immersive-sheet-hint-chevron">${raw(CHEVRON_SVG)}</span>
        <span class="immersive-sheet-hint-label">Details</span>
      </button>
      ${this._renderSheet()}`;
  }
  _renderSheet() {
    const {
      post,
      navPrev,
      navNext
    } = this.props;
    const settings = getSettings() || {};
    if (!post) return html`<div class="immersive-sheet" aria-hidden="true"></div>`;
    const showViews = settings.show_view_counts && post.view_count != null;
    const viewsLine = showViews ? html`<div class="immersive-sheet-meta">${`${post.view_count} views`}</div>` : '';

    // The breadcrumb doubles as the title — just the post title, no site crumb.
    const breadcrumb = html`<nav class="immersive-sheet-crumbs" aria-label="Breadcrumb"><span class="immersive-sheet-crumb-current">${post.title || ''}</span></nav>`;
    const excerpt = post.excerpt ? html`<p class="immersive-sheet-excerpt">${linkify(post.excerpt)}</p>` : '';

    // The post's own tags — ancestors the page endpoints add for subtree
    // matching are marked `inherited` and belong to the breadcrumb, not here.
    const tags = (post.tags || []).filter(t => !t.inherited);
    const tagsHtml = tags.length ? html`<div class="immersive-sheet-tags">${tags.map(t => renderTagLink(t))}</div>` : '';
    // An empty slot: the atlas ocean shows the map through it (_syncMapWindow).
    // It floats right in the EXIF column, under the EXIF block; the text flows on the left.
    // It is the control that opens the full map (Enter, Space: _wireSheetMap);
    // the ocean above it is aria-hidden in window mode.
    const geo = this._mapGeoTag();
    const mapHtml = geo ? html`<div class="immersive-sheet-map" role="button" tabindex="0" aria-label="${`Open on the map: ${geo.name}`}"></div>` : '';
    return html`
      <div class="immersive-sheet" aria-hidden="true">
        <button class="immersive-sheet-grip" type="button" aria-label="Collapse details"></button>
        <div class="immersive-sheet-scroll">
          <div class="immersive-sheet-body">
            <aside class="immersive-sheet-exif hidden" aria-label="Camera data"></aside>
            ${mapHtml}
            <div class="immersive-sheet-main">
              ${breadcrumb}
              ${viewsLine}
              ${excerpt}
              ${tagsHtml}
              ${this._renderActions()}
            </div>
            <div class="immersive-sheet-comments"></div>
          </div>
          ${this._renderFooter(navPrev, navNext)}
        </div>
      </div>`;
  }
  _renderActions() {
    const {
      editUrl
    } = this.props;
    const user = getUser();
    const editBtn = user && editUrl ? html`<a class="immersive-sheet-action" href="${editUrl}" data-action="edit">${raw(EDIT_SVG)}<span>Edit</span></a>` : '';
    const shareBtn = html`<button class="immersive-sheet-action" type="button" data-action="share">${raw(SHARE_SVG)}<span>Share</span></button>`;
    return html`<div class="immersive-sheet-actions">${editBtn}${shareBtn}</div>`;
  }
  _renderFooter(prev: PostStub | null | undefined, next: PostStub | null | undefined) {
    const settings = getSettings() || {};
    // Same renderer as the site footer — the admin-editable `footer_copyright`
    // template, so the sheet can't show a different line than the home page.
    const copyright = html`<p class="immersive-sheet-copyright">${renderCopyright(settings)}</p>`;

    // Keep the footer's ‹ left / right › links pointing at the same posts the
    // on-photo nav panels do, under either reading direction — same resolver,
    // so they can't drift apart ('back' is the left panel, 'fwd' the right).
    const {
      back: leftPost,
      fwd: rightPost
    } = immersiveNavTargets(settings, prev, next);
    const navLink = (postObj: PostStub | null | undefined, side: 'left' | 'right') => {
      if (!postObj) return html`<span></span>`;
      const rel = postObj === prev ? 'prev' : 'next';
      const label = postObj.title || (side === 'left' ? 'Previous' : 'Next');
      const text = side === 'left' ? `‹ ${label}` : `${label} ›`;
      return html`<a class="immersive-sheet-postnav ${side}" href="/posts/${postObj.slug}" rel="${rel}">${text}</a>`;
    };
    const nav = leftPost || rightPost ? html`<div class="immersive-sheet-postnav-row">${navLink(leftPost, 'left')}${navLink(rightPost, 'right')}</div>` : '';

    // RSS + theme toggle live bottom-right, mirroring the footer on other pages.
    const rssBtn = pluginHost.isEnabled("rss") ? html`<a class="footer-action-btn" href="/feed.xml" target="_blank" rel="noopener" title="RSS feed" aria-label="RSS feed">${raw(RSS_SVG)}</a>` : '';
    const themeBtn = html`<button class="footer-action-btn theme-toggle immersive-sheet-theme" type="button" aria-label="Toggle theme">
        <span class="icon-sun">${raw(SUN_SVG)}</span><span class="icon-moon">${raw(MOON_SVG)}</span>
      </button>`;
    return html`<div class="immersive-sheet-footer">
      ${nav}
      <div class="immersive-sheet-footer-bottom">
        ${copyright}
        <div class="immersive-sheet-footer-actions footer-actions">${rssBtn}${themeBtn}</div>
      </div>
    </div>`;
  }
  _initInteractivity() {
    super._initInteractivity();
    this._wrapper = this.$('.media-viewer-wrapper');
    this._wrapper?.classList.add('immersive-sheet-mode');

    // Per-slide EXIF metadata for the inline block (mirrors MediaViewer's
    // floating control, which we suppressed via _useFloatingExif()).
    this._sheetExifMeta = null;
    const settings = getSettings() || {};
    const media = this.props.media || [];
    if (exifVisible(settings, getUser()) && media.length) {
      const exifMap = buildExifMap(media);
      const meta = (this.props.items || []).map(it => it.type === 'image' && it.url ? metadataForSrc(exifMap, it.url) : null);
      if (meta.some(Boolean)) this._sheetExifMeta = meta;
    }
    this._updateSheetExif();

    // Tag flyouts inside the sheet.
    const tagsEl = this.$('.immersive-sheet-tags');
    if (tagsEl) {
      const navTags = getNavTags() || [];
      const tagIndex = navTags.length ? buildTagIndex(navTags) : null;
      this._sheetFlyoutCleanup = setupTagFlyout(tagsEl, tagIndex, url => {
        const { tag, navPath } = parseTagUrl(url);
        ViewContext.update({
          tag,
          navPath,
          postSlug: null,
          query: null
        });
      });
    }
    const commentsEl = this.$('.immersive-sheet-comments');
    if (commentsEl && pluginHost.isEnabled("comments")) {
      pluginHost.fill("post-comments", commentsEl, {
        post: this.props.post,
        url: window.location.href
      }).then(res => {
        this._sheetCommentsComps = res;
      });
    }
    this._wireSheetControls();
    this._wireSheetScroll();
    this._wireSheetMap();
    // The history entry is read once per viewer (a re-render keeps the state).
    let ret: ReturnType<typeof sheetReturnOf> = null;
    if (!this._returnChecked) {
      this._returnChecked = true;
      ret = sheetReturnOf(history.state);
      // Prev/next with the sheet open, or Back to an entry with the sheet open:
      // open at once, with no slide. The offset and the window come below.
      if (!ret && sheetKeptOf(history.state)) this._showSheetNow();
    }
    // The map sync waits for the return check below: a return holds the map.
    let sideReady = false;
    this._sideStop = onAtlasSide(side => this._applySide(side, sideReady));
    sideReady = true;
    const resync = () => {
      this._measureSheet();
      if (this._sheetOpen) this._setSheetOffset(this._sheetHeight, false);
      // A new box or a new slot size: the ocean measures the window again.
      if (this._mapShown) this._syncMapWindow();
    };
    // On iOS the resize (a rotation) can come before the layout settles. Sync
    // now, and again after two frames, when the slot has its new place.
    this._onResize = () => {
      resync();
      this._resizeSettleStop?.();
      let id = requestAnimationFrame(() => {
        id = requestAnimationFrame(() => {
          this._resizeSettleStop = null;
          resync();
        });
      });
      this._resizeSettleStop = () => cancelAnimationFrame(id);
    };
    window.addEventListener('resize', this._onResize);
    const sheetEl = this.$('.immersive-sheet');
    if (sheetEl) {
      this._sheetObserver = new ResizeObserver(() => {
        this._measureSheet();
        if (this._sheetOpen) this._setSheetOffset(this._sheetHeight, false);
      });
      this._sheetObserver.observe(sheetEl);
    }
    this._measureSheet();
    if (ret) {
      this._returnToSheet(ret.atlasReturn);
      return;
    }
    // A re-render, or a kept open sheet, with the sheet open puts the window on the new slot.
    if (this._sheetOpen) this._setSheetOffset(this._sheetHeight, false);
  }

  /**
   * The post's history entry asks for the open sheet: a Back from the full map
   * (atlasFromPost.ts). The sheet is open at once, with no slide; the ocean
   * holds the full map over the page and shrinks it into the slot after the
   * slot's first layout (atlasOcean.ts::collapse). The list URL marker of a
   * post that the map layer opened comes back, so a close still lands there.
   */
  _returnToSheet(atlasReturn: string | null) {
    if (atlasReturn) markAtlasOpen({ returnUrl: atlasReturn });
    this._showSheetNow();
    const geo = this._mapGeoTag();
    if (!this.$('.immersive-sheet-map') || !geo) {
      // No slot (no geo-tag now, or the atlas is off): a held map must go.
      if (atlasPresentation() === 'window') presentAtlasOcean('hidden');
      this._setSheetOffset(this._sheetHeight, false);
      return;
    }
    this._mapReturning = true;
    this._setSheetOffset(this._sheetHeight, false);
    const center = { lat: geo.latitude, lng: geo.longitude };
    const slot = (): AtlasWindow | null => {
      if (!this._mapReturning) return null;
      // The sheet can grow after the first render (images, comments): keep it open.
      this._measureSheet();
      if (this._currentOffset !== this._sheetHeight) this._setSheetOffset(this._sheetHeight, false);
      const el = this.$('.immersive-sheet-map');
      if (!el) return null;
      const scroller = this.$('.immersive-sheet-scroll') ?? undefined;
      return {
        kind: 'window',
        rect: el.getBoundingClientRect(),
        clip: scroller?.getBoundingClientRect(),
        slot: el,
        scroller,
        center,
        zoom: SHEET_MAP_ZOOM,
        place: { slug: geo.slug },
        onTap: () => this._onMapTap()
      };
    };
    void collapseAtlasOcean(slot).then(() => {
      if (!this._mapReturning) return;
      this._mapReturning = false;
      this._mapShown = atlasPresentation() === 'window';
      // The slot can move during the tween; the window follows it now.
      this._syncMapWindow();
    });
  }
  /** The open state with no slide: the caller sets the offset. */
  _showSheetNow() {
    this._sheetOpen = true;
    this._sheetDrag = false;
    this._showUI();
    this._wrapper?.classList.add('sheet-open');
    this.$('.immersive-sheet')?.setAttribute('aria-hidden', 'false');
  }

  /** The sheet state that prev/next keeps: one state for both orientations. */
  _sheetKept() {
    return this._sheetOpen;
  }

  /** Write the sheet state into this post's history entry, for a Back to it. */
  _recordSheet() {
    history.replaceState(sheetKeptState(history.state, this._sheetKept()), '');
  }

  /** The next post's entry opens the sheet when it is open now. */
  _postNavState() {
    return this._sheetKept() ? sheetKeptState(null, true) : undefined;
  }

  /**
   * Turn the side layout on or off. The open or shut state stays: a rotation
   * moves the sheet to its place in the new layout with no slide. `sync` puts
   * the map window on the slot (false only during the first wiring).
   */
  _applySide(side: boolean, sync = true) {
    if (side === this._side && this._wrapper?.classList.contains('immersive-sheet-side') === side) return;
    this._side = side;
    this._wrapper?.classList.toggle('immersive-sheet-side', side);
    this._sheetDrag = false;
    this._measureSheet();
    if (!sync) {
      this._clearSheetTransforms();
      return;
    }
    this._setSheetOffset(this._sheetOpen ? this._sheetHeight : 0, false);
  }

  /**
   * The side layout: no inline slide on the photo or the sheet (CSS places
   * them by `sheet-open`, and CSS does the slide). `animate` false stops the
   * slide for this change: the style is computed once with no transition, and
   * then the inline transition goes, so the next change slides again. (WebKit
   * does not start a transition when the same change removes an inline
   * `transition: none`.)
   */
  _clearSheetTransforms(animate = false) {
    const els = [this.$('.immersive-visuals'), this.$('.immersive-sheet')].filter((el): el is HTMLElement => !!el);
    for (const el of els) {
      el.style.transition = animate ? '' : 'none';
      el.style.transform = '';
    }
    if (animate) return;
    for (const el of els) void getComputedStyle(el).transform;
    for (const el of els) void getComputedStyle(el).right;
    for (const el of els) el.style.transition = '';
  }

  /**
   * In the side layout with the panel open, the photo stage is left of the
   * panel. The panel width does not change during the slide, so a swipe in
   * the slide moves by the end width.
   */
  _stageWidth() {
    if (!this._side || !this._sheetOpen) return super._stageWidth();
    const panel = this.$('.immersive-sheet')?.offsetWidth || 0;
    return super._stageWidth() - panel;
  }

  /** In the side layout the panel scrolls: a touch there starts no swipe. */
  _gestureIgnoreSelector() {
    return '.immersive-sheet-side .immersive-sheet';
  }
  _wireSheetControls() {
    this.on(this.$('.immersive-sheet-hint'), 'click', e => {
      e.stopPropagation();
      this._openSheet();
    });
    this.on(this.$('.immersive-sheet-grip'), 'click', e => {
      e.stopPropagation();
      this._closeSheet();
    });

    // Tapping the photo strip while the sheet is open collapses it (instead of
    // letting MediaViewer's background-tap close the whole viewer).
    const visuals = this.$('.immersive-visuals');
    this.on(visuals, 'click', e => {
      if (this._sheetOpen) {
        e.stopPropagation();
        this._closeSheet();
      }
    }, true);
    const actions = this.$('.immersive-sheet-actions');
    this.on(actions, 'click', e => {
      const el = (e.target as Element).closest<HTMLElement>('[data-action]');
      if (!el) return;
      const action = el.dataset.action;
      if (action === 'edit') return; // let the link navigate
      e.preventDefault();
      e.stopPropagation();
      if (action === 'share') sharePost({
        title: document.title,
        url: window.location.href
      });
    });
    // The footer's prev/next links carry the sheet state, as the keys and the
    // photo panels do (MediaViewer.ts::_navigatePost).
    this.on(this.$('.immersive-sheet-footer'), 'click', e => {
      const me = e as MouseEvent;
      if (me.button !== 0 || me.metaKey || me.ctrlKey || me.shiftKey || me.altKey) return;
      const link = (e.target as Element).closest<HTMLAnchorElement>('a.immersive-sheet-postnav');
      const href = link?.getAttribute('href');
      if (!href) return;
      e.preventDefault();
      const state = this._postNavState();
      navigate(href, state === undefined ? {} : { state });
    });
    this.on(this.$('.immersive-sheet-theme'), 'click', e => {
      e.stopPropagation();
      const current = getTheme() || 'auto';
      setTheme(current === 'dark' ? 'light' : 'dark');
    });
  }

  /**
   * One touch in the open sheet's scroller has one owner: the scroll or the
   * sheet. The first move decides (a touchmove is cancelable only before the
   * browser starts to scroll). A drag down with the scroll at the top drags
   * the sheet, and the native scroll is stopped. All other drags scroll the
   * content, and the sheet does not move or shut (_onSwipeMove,
   * _onSwipeCommit). Thus a drag down that scrolls back to the top does not
   * also shut the sheet; a new drag down from the top shuts it. The listeners
   * capture on the wrapper, so the owner is set before GestureController
   * (a bubble listener on the same wrapper) reports the move.
   */
  _wireSheetScroll() {
    const scroller = this.$('.immersive-sheet-scroll');
    if (!scroller || !this._wrapper) return;
    this.on(this._wrapper, 'touchstart', e => {
      const te = e as TouchEvent;
      this._touchOwner = null;
      const target = te.target as Element;
      // A touch in the map (the ocean's container is in the slot) is the map's.
      this._touchInScroll = te.touches.length === 1 && this._sheetOpen && !this._side && !!target.closest?.('.immersive-sheet-scroll') && !target.closest?.('.immersive-sheet-map');
      if (!this._touchInScroll) return;
      this._touchStartX = te.touches[0].clientX;
      this._touchStartY = te.touches[0].clientY;
    }, { capture: true, passive: true });
    this.on(this._wrapper, 'touchmove', e => {
      const te = e as TouchEvent;
      if (!this._touchInScroll) return;
      if (te.touches.length !== 1) {
        // A second finger: a pinch is not a sheet drag.
        this._touchOwner = 'scroll';
        return;
      }
      if (this._touchOwner === null) {
        const dx = te.touches[0].clientX - this._touchStartX;
        const dy = te.touches[0].clientY - this._touchStartY;
        if (dx === 0 && dy === 0) return;
        // iOS gives a negative scrollTop in the bounce at the top.
        const atTop = scroller.scrollTop <= 0;
        this._touchOwner = atTop && dy > 0 && dy >= Math.abs(dx) ? 'sheet' : 'scroll';
      }
      if (this._touchOwner === 'sheet' && te.cancelable) te.preventDefault();
    }, { capture: true, passive: false });
  }

  // ── The map slot (the atlas ocean's window) ──────────────────────────────────

  /** The post's own geo-tag, when the atlas is on. No tag: no slot, no Leaflet. */
  _mapGeoTag() {
    if (!pluginHost.isEnabled('tags-atlas')) return null;
    return postGeoTag(this.props.post);
  }
  _wireSheetMap() {
    const slot = this.$('.immersive-sheet-map');
    if (!slot) return;
    // The ocean's container is in the slot, so a touch there reaches the map
    // first. It must not drag the sheet.
    this.on(this._wrapper, 'touchstart', e => {
      this._swipeInMap = !!(e.target as Element).closest?.('.immersive-sheet-map');
    }, { capture: true, passive: true });
    // The viewer's gestures (a swipe, a pinch or a double tap on the photo, a
    // trackpad step) do not start in the map. Leaflet listens on the container
    // (below the slot) and on the document, so it still gets them.
    for (const type of ['touchstart', 'wheel']) {
      this.on(slot, type, e => e.stopPropagation(), { passive: true });
    }
    // The keyboard way to the full map: a pointer tap goes through the ocean (onTap).
    this.on(this.$('.immersive-sheet-map'), 'keydown', e => {
      const key = (e as KeyboardEvent).key;
      if (key !== 'Enter' && key !== ' ') return;
      e.preventDefault();
      this._onMapTap();
    });
  }

  /**
   * A tap in the window opens the geo-tag's page in `map` state, at the place.
   * The ocean grows the window to the whole screen while the viewer fades
   * (`immersive-map-leaving`); then the move. The tag page's attach sets the
   * zoom, selects the place and focuses this post's chip
   * (atlasOcean.ts::expand). The history entry carries `fromPost` (the way
   * back to this post) and `sheet: 'open'`. A tag page that does not come
   * releases the hold (atlasOcean.ts::releaseExpand).
   */
  _onMapTap() {
    const geo = this._mapGeoTag();
    const postSlug = this.props.post?.slug;
    if (!geo || !postSlug || this._mapLeaving) return;
    this._mapLeaving = true;
    this._mapReturning = false;
    this._stopMapFollow();
    // The tag page owns the ocean from here: this viewer's cleanup must not hide it.
    this._mapShown = false;
    this.container.classList.add('immersive-map-leaving');
    const center = { lat: geo.latitude, lng: geo.longitude };
    const search = searchWithView(searchWithState('', 'map'), { ...center, zoom: FULL_MAP_ZOOM });
    const tagPath = `/tags/${encodeURIComponent(geo.slug)}`;
    const path = `${tagPath}${search}`;
    const title = this.props.post?.title || '';
    // The tag page did not come (an error, no attach in time, another route):
    // the ocean hides the held map. A viewer that is still here drops its fade
    // and puts the widget back on the slot.
    const onRelease = () => {
      if (!this._mapLeaving) return;
      this._mapLeaving = false;
      this.container.classList.remove('immersive-map-leaving');
      this._syncMapWindow();
    };
    const target = { center, zoom: FULL_MAP_ZOOM, focusPostSlug: postSlug, path: tagPath, onRelease };
    void expandAtlasOcean(target).then(() => {
      // A release or an unmount during the tween: the user is not going there.
      if (!this._mapLeaving) return;
      // Back to this entry opens the sheet and shrinks the map into the slot.
      // The post page drops the list URL marker when it unmounts; the entry keeps it.
      history.replaceState(sheetReturnState(history.state, takeAtlasReturn()), '');
      navigate(path, { state: fromPostState(postSlug, title) });
    });
  }

  /**
   * Put the ocean's window on the slot, or hide the ocean when the slot is off
   * screen (the sheet is shut). The first window of a post centres the geo-tag;
   * the next ones keep the view, so a pan in the window stays. The ocean puts
   * the map in the slot: a scroll or a move of the sheet needs no call.
   */
  _syncMapWindow() {
    if (this._mapLeaving || this._mapReturning) return;
    const slot = this.$('.immersive-sheet-map');
    const geo = slot ? this._mapGeoTag() : null;
    // A shut sheet has no slot on screen; a closing slide keeps the window to the end.
    if (!slot || !geo || this._currentOffset <= 0 && !this._mapFollowStop) {
      this._hideMapWindow();
      return;
    }
    const scroller = this.$('.immersive-sheet-scroll') ?? undefined;
    presentAtlasOcean({
      kind: 'window',
      rect: slot.getBoundingClientRect(),
      clip: scroller?.getBoundingClientRect(),
      slot,
      scroller,
      center: this._mapShown ? undefined : { lat: geo.latitude, lng: geo.longitude },
      zoom: this._mapShown ? undefined : SHEET_MAP_ZOOM,
      place: this._mapShown ? undefined : { slug: geo.slug },
      onTap: () => this._onMapTap()
    });
    this._mapShown = true;
  }

  /** Hide the ocean if this viewer's window is what it shows. */
  _hideMapWindow() {
    this._stopMapFollow();
    if (!this._mapShown) return;
    this._mapShown = false;
    // A list page that attached in the meantime owns the ocean now.
    if (atlasPresentation() === 'window') presentAtlasOcean('hidden');
  }

  /**
   * The window for a new sheet offset. A sheet that shows puts the map in the
   * slot once (a drag, a slide or a scroll then moves it with the slot). A
   * shut sheet hides it: at once, or at the end of a closing slide (the map
   * slides out in the slot).
   */
  _placeMapWindow(animate: boolean) {
    this._stopMapFollow();
    if (!this.$('.immersive-sheet-map')) return;
    if (this._currentOffset > 0) {
      if (!this._mapShown) this._syncMapWindow();
      return;
    }
    if (!animate) {
      this._syncMapWindow();
      return;
    }
    const id = setTimeout(() => {
      this._mapFollowStop = null;
      this._syncMapWindow();
    }, SHEET_ANIM_MS + 50);
    this._mapFollowStop = () => clearTimeout(id);
  }
  _stopMapFollow() {
    this._mapFollowStop?.();
    this._mapFollowStop = null;
  }

  // ── Keyboard → sheet ────────────────────────────────────────────────────────

  /**
   * Up/down drive the sheet the same way the vertical swipe does: Up opens it,
   * Down collapses it — falling through to MediaViewer's close only once the
   * sheet is already closed, so Down never skips a state. Escape likewise peels
   * off one layer at a time. While the sheet is open the same keys scroll its
   * body first; the sheet scroller isn't focusable, so scroll it by hand rather
   * than hoping the browser's default lands on it.
   */
  _onKeyDown(e: KeyboardEvent) {
    const tag = (e.target as Element).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (this._zoomState.scale > 1) return super._onKeyDown(e);
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!this._sheetOpen) return this._openSheet();
      return this._scrollSheet(-1);
    }
    if (e.key === 'ArrowDown' && this._sheetOpen) {
      e.preventDefault();
      if (!this._scrollSheet(1)) this._closeSheet();
      return;
    }
    if (e.key === 'Escape' && this._sheetOpen) {
      e.preventDefault();
      return this._closeSheet();
    }
    super._onKeyDown(e);
  }

  /**
   * Scroll the open sheet one step in `dir` (-1 up, 1 down).
   * Returns false when it was already at that end, so the caller can fall
   * through to collapsing the sheet.
   */
  _scrollSheet(dir: number) {
    const el = this.$('.immersive-sheet-scroll');
    if (!el) return false;
    const room = dir < 0 ? el.scrollTop : el.scrollHeight - el.clientHeight - el.scrollTop;
    if (room <= 1) return false;
    el.scrollBy({
      top: dir * Math.max(80, el.clientHeight * 0.4),
      behavior: 'smooth'
    });
    return true;
  }

  /** Measure how far the stage must travel to fully reveal the sheet. */
  _measureSheet() {
    const sheet = this.$('.immersive-sheet');
    if (!sheet) return;
    const h = sheet.getBoundingClientRect().height;
    this._sheetHeight = Math.min(h, window.innerHeight);
  }

  // ── Vertical gesture → sheet ───────────────────────────────────────────────

  _onSwipeMove(dx: number, dy: number) {
    // A drag in the map slot pans the map; the sheet does not move.
    if (this._swipeInMap) return;
    // The scroller owns this touch: it scrolls, the sheet stays.
    if (this._touchOwner === 'scroll') return;
    if (this._zoomState.scale > 1) return super._onSwipeMove(dx, dy);

    // Latch the axis on the first move so a diagonal drag can't flip handlers
    // mid-gesture; reset in _onSwipeCommit / _onSwipeCancel.
    if (this._swipeAxis == null) {
      this._swipeAxis = Math.abs(dy) >= Math.abs(dx) ? 'v' : 'h';
    }
    if (this._side) {
      // The side panel does not drag. A swipe left or right steps, with the
      // panel open or shut. A swipe down on the full-screen photo dismisses.
      this._sheetDrag = false;
      if (this._swipeAxis === 'h') return super._onSwipeMove(dx, 0);
      if (!this._sheetOpen && dy > 0) return super._onSwipeMove(0, dy);
      return;
    }
    if (this._swipeAxis === 'v') {
      // Vertical: drive the sheet, except a downward drag while closed, which
      // falls back to MediaViewer's swipe-to-dismiss.
      if (!this._sheetOpen && dy > 0) {
        this._sheetDrag = false;
        return super._onSwipeMove(0, dy);
      }
      this._sheetDrag = true;
      if (!this._sheetHeight) this._measureSheet();
      const base = this._sheetOpen ? this._sheetHeight : 0;
      let offset = base - dy; // dragging up (dy<0) increases the reveal
      offset = Math.max(0, Math.min(this._sheetHeight, offset));
      this._setSheetOffset(offset, false);
      return;
    }

    // Horizontal carousel only makes sense with the sheet closed.
    this._sheetDrag = false;
    if (this._sheetOpen) return;
    super._onSwipeMove(dx, 0);
  }
  _onSwipeCommit(dir: 'left' | 'right' | 'up' | 'down') {
    this._swipeAxis = null;
    if (this._swipeInMap) {
      this._swipeInMap = false;
      return;
    }
    if (this._touchOwner === 'scroll') {
      this._touchOwner = null;
      return;
    }
    if (this._zoomState.scale > 1) return super._onSwipeCommit(dir);
    if (this._side) {
      if (dir === 'up') {
        super._onSwipeCancel();
        if (!this._sheetOpen) this._openSheet();
        return;
      }
      if (dir === 'down') {
        if (!this._sheetOpen) return this.props.onClose?.();
        super._onSwipeCancel();
        return this._closeSheet();
      }
      return super._onSwipeCommit(dir);
    }
    if (dir === 'up') return this._openSheet();
    if (dir === 'down') {
      if (this._sheetOpen || this._sheetDrag) return this._closeSheet();
      return this.props.onClose?.();
    }
    if (this._sheetOpen) return; // ignore horizontal flips while open
    super._onSwipeCommit(dir);
  }
  _onSwipeCancel() {
    this._swipeAxis = null;
    if (this._swipeInMap) {
      this._swipeInMap = false;
      return;
    }
    if (this._touchOwner === 'scroll') {
      this._touchOwner = null;
      return;
    }
    if (this._sheetDrag) {
      this._sheetDrag = false;
      // Snap to the nearer end state — never rest mid-way.
      if (this._currentOffset > this._sheetHeight / 2) this._openSheet();else this._closeSheet();
      return;
    }
    super._onSwipeCancel();
  }
  _setSheetOffset(px: number, animate: boolean) {
    if (this._side) {
      // CSS slides the panel and the stage (the `sheet-open` class); the
      // map in the slot slides with the panel.
      this._currentOffset = px;
      this._clearSheetTransforms(animate);
      this._placeMapWindow(animate);
      return;
    }
    this._currentOffset = px;
    const t = animate ? SHEET_ANIM : 'none';
    const visuals = this.$('.immersive-visuals');
    const sheet = this.$('.immersive-sheet');
    // Keep the photo centered in the remaining visible area above the sheet.
    // By translating it up by exactly half the sheet's offset, we shift its
    // center from window.innerHeight/2 to (window.innerHeight - px)/2.
    const imgPx = px / 2;
    if (visuals) {
      visuals.style.transition = t;
      visuals.style.transform = `translateY(${-imgPx}px)`;
    }
    if (sheet) {
      sheet.style.transition = t;
      sheet.style.transform = `translateY(${-px}px)`;
    }
    this._placeMapWindow(animate);
  }
  _openSheet() {
    if (!this._sheetHeight) this._measureSheet();
    this._sheetOpen = true;
    this._sheetDrag = false;
    this._showUI();
    this._wrapper?.classList.add('sheet-open');
    this.$('.immersive-sheet')?.setAttribute('aria-hidden', 'false');
    this._setSheetOffset(this._sheetHeight, true);
    this._recordSheet();
  }
  _closeSheet() {
    this._sheetOpen = false;
    this._sheetDrag = false;
    this._wrapper?.classList.remove('sheet-open');
    this.$('.immersive-sheet')?.setAttribute('aria-hidden', 'true');
    this._setSheetOffset(0, true);
    this._recordSheet();
  }

  // ── Keep the inline EXIF block pointed at the active slide ──────────────────

  _updateExif() {
    super._updateExif();
    this._updateSheetExif();
  }
  _finalizeSwap(newIndex: number) {
    super._finalizeSwap(newIndex);
    this._updateSheetExif();
  }
  _updateSheetExif() {
    const mount = this.$('.immersive-sheet-exif');
    if (!mount) return;
    const bodyEl = this.$('.immersive-sheet-body');
    const rows = curatedExifRows(this._sheetExifMeta?.[this._index] || null);
    if (!rows.length) {
      mount.textContent = '';
      mount.classList.add('hidden');
      bodyEl?.classList.remove('has-exif');
      return;
    }
    const body = rows.map(({
      label,
      value
    }) => html`<div class="immersive-sheet-exif-row"><span class="immersive-sheet-exif-key">${label}</span><span class="immersive-sheet-exif-val">${value}</span></div>`);
    setHTML(mount, html`<div class="immersive-sheet-exif-title">Camera data</div>${body}`);
    mount.classList.remove('hidden');
    bodyEl?.classList.add('has-exif');
  }
  beforeUnmount() {
    // A return that did not end: the held map is this viewer's to hide. (A
    // re-render also runs _cleanup; the return goes on through it.)
    if (this._mapReturning) {
      this._mapReturning = false;
      this._mapShown = true;
    }
    super.beforeUnmount();
    this._mapLeaving = false;
    this.container.classList.remove('immersive-map-leaving');
  }
  _cleanup() {
    super._cleanup();
    this._hideMapWindow();
    // A re-render during a leave keeps `_mapLeaving` (beforeUnmount ends it):
    // the re-wired viewer must not put a window on the expand (atlasOcean.ts).
    this._swipeInMap = false;
    this._sideStop?.();
    this._sideStop = null;
    if (this._onResize) {
      window.removeEventListener('resize', this._onResize);
      this._onResize = null;
    }
    this._resizeSettleStop?.();
    this._resizeSettleStop = null;
    if (this._sheetObserver) {
      this._sheetObserver.disconnect();
      this._sheetObserver = null;
    }
    this._sheetFlyoutCleanup?.();
    this._sheetFlyoutCleanup = null;
    if (this._sheetCommentsComps) {
      this._sheetCommentsComps.forEach(c => c?.unmount?.());
      this._sheetCommentsComps = null;
    }
  }
}