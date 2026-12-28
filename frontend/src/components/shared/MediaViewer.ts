import { html, setHTML, raw } from "../../utils/helpers.ts";
/**
 * MediaViewer — Unified carousel component for immersive posts and lightbox.
 * (point-x52z.19)
 *
 * Handles:
 *   - Swipe, pinch-zoom, pan gestures
 *   - Keyboard navigation
 *   - UI auto-hide
 *   - Slide progress indicators
 *   - Full-screen post-to-post navigation
 */

import { Component } from '../../components/Component.ts';
import { safeUrl, navigate } from '../../utils/helpers.ts';
import { X_SVG } from '../../utils/icons.ts';
import { getSettings, getUser } from '../../store.ts';
import { pluginHost } from '../../core/pluginHost.ts';
import { GestureController, TrackpadDetector, rubberBand } from '../../core/gestures.ts';
import { hideFlyout } from '../../utils/tagFlyout.ts';
import { ViewContext } from '../../utils/viewContext.ts';
import { getPostBySlug, getPostNavigation } from '../../api/posts.ts';
import { mediaFromHtml } from '../../utils/postMedia.ts';
import { exifVisible, buildExifMap, metadataForSrc, createImmersiveExifControl } from '../../utils/exif.ts';
import { immersiveNavTargets } from '../../utils/immersiveNav.ts';
import type { MediaItem } from '../../utils/postMedia.ts';
import type { Post, PostMediaRef, PostStub } from '../../api/posts.ts';
import type { Slot } from '../../utils/helpers.ts';
const MIN_SHOW_MS = 2000;

// Set just before a seamless cross-post navigation so the next MediaViewer
// mount skips its entrance fade — the dragged photo is already in place, so a
// fade-in would re-blink it. Lives at module scope to bridge the route swap.
let _suppressNextFadeIn = false;
export interface MediaViewerProps {
  /** Slides. */
  items?: MediaItem[];
  /** The post's media records, for the per-slide EXIF panel. */
  media?: PostMediaRef[];
  startIndex?: number;
  showClose?: boolean;
  /** On unless exactly false. */
  showShare?: boolean;
  onClose?: () => void;
  onStep?: (index: number) => void;
  /** Older post, for cross-post navigation. */
  navPrev?: PostStub | null;
  /** Newer post. */
  navNext?: PostStub | null;
  sheetMode?: boolean;
  /**
   * Read only by ImmersiveSheetViewer, which renders the post's details in
   * its sheet.
   */
  post?: Post;
  /** Read only by ImmersiveSheetViewer. */
  editUrl?: string;
}

/** Carousel direction: 'back' = below index 0, 'fwd' = past the last index. */
type EdgeDir = 'back' | 'fwd';

/** Preloaded media of an adjacent post. */
interface EdgeMedia {
  slug: string;
  items: MediaItem[];
  index: number;
  item: MediaItem;
}

interface ZoomState {
  scale: number;
  x: number;
  y: number;
}

export class MediaViewer extends Component<MediaViewerProps> {
  _index: number;
  _zoomState: ZoomState;
  _lastShowTime: number;
  _edge: Record<EdgeDir, EdgeMedia | null>;
  _ghost: Record<EdgeDir, HTMLElement | null>;
  _peekEl: HTMLElement | null;
  _peekDir: EdgeDir | null;
  _neighborVersion: number;
  _slides: HTMLElement[];
  _dots: HTMLElement[];
  _slotMounts: ReturnType<typeof pluginHost.fill>[];
  _exifMeta: (object | null)[] | null;
  _exifControl: ReturnType<typeof createImmersiveExifControl> | null;
  _goTo: (i: number) => boolean;
  _gesture: GestureController | null;
  _trackpad: TrackpadDetector | null;

  /**
   * @param container
   * @param props
   */
  constructor(container: HTMLElement, props: MediaViewerProps = {}) {
    super(container, props);
    this._index = props.startIndex || 0;
    this._zoomState = {
      scale: 1,
      x: 0,
      y: 0
    };
    this._lastShowTime = 0;
    // Cross-post peek: preloaded media of the adjacent posts, keyed by carousel
    // direction ('back' = step below index 0, 'fwd' = step past the last index).
    this._edge = {
      back: null,
      fwd: null
    }; // { slug, items, index, item }
    this._ghost = {
      back: null,
      fwd: null
    }; // ghost slide DOM element (images only)
    this._peekEl = null; // neighbor element currently being dragged into view
    this._peekDir = null;
    this._neighborVersion = 0; // guards stale async preloads
    // Built by afterRender(); empty until the first render.
    this._slides = [];
    this._dots = [];
    this._slotMounts = [];
    this._exifMeta = null;
    this._exifControl = null;
    this._goTo = () => false;
    this._gesture = null;
    this._trackpad = null;
  }
  render() {
    const {
      items = [],
      showClose = false,
      navPrev,
      navNext
    } = this.props;
    if (!items.length) return html``;
    const slides = items.map((item, i) => html`
      <div class="carousel-slide${i === this._index ? ' active' : ''}" data-index="${i}">
        ${this._renderItem(item)}
      </div>
    `);
    const dots = items.map((_, i) => html`
      <button class="carousel-dot${i === this._index ? ' active' : ''}"
              data-index="${i}" aria-label="Media ${i + 1} of ${items.length}"></button>
    `);
    const closeBtn = showClose ? html`<button class="lightbox-close" aria-label="Close">${raw(X_SVG)}</button>` : '';

    // If single item, show post nav arrows if provided
    const showPostNav = items.length === 1 && (navPrev || navNext);
    const postNav = showPostNav ? this._renderPostNav(navPrev, navNext) : '';
    return html`
      <div class="media-viewer-wrapper">
        <div class="immersive-visuals" id="media-viewer-visuals">
          ${slides}
        </div>
        ${closeBtn}
        ${items.length > 1 ? html`
          <div class="immersive-nav-panel immersive-nav-prev" aria-label="Previous"><div class="immersive-nav-gradient"></div></div>
          <div class="immersive-nav-panel immersive-nav-next" aria-label="Next"><div class="immersive-nav-gradient"></div></div>
          <div class="carousel-indicators">${dots}</div>
        ` : postNav}
        ${this._renderExtras()}
      </div>`;
  }

  /**
   * Hook for subclasses to inject extra markup inside the viewer wrapper
   * (e.g. the immersive sheet overlay). Returns nothing by default; an override
   * returns the RawHtml html`` yields.
   */
  _renderExtras(): Slot {
    return '';
  }

  /**
   * Hook: the width of the photo stage. The stage fills the viewport here; a
   * subclass with a narrower stage (the sheet viewer in touch landscape)
   * returns its own width, so a slide moves by the stage width.
   */
  _stageWidth() {
    return window.innerWidth;
  }

  /** Hook: a region where a touch starts no swipe (GestureController `ignoreSelector`). */
  _gestureIgnoreSelector(): string | undefined {
    return undefined;
  }

  /** Hook: whether to create the floating EXIF flyout control. Subclasses that
   *  surface EXIF elsewhere (inline) override this to skip it. */
  _useFloatingExif() {
    return true;
  }
  _renderItem(item: MediaItem) {
    if (item.type === 'html') {
      // Post body markup, already sanitised server-side by the bluemonday policy.
      return html`<div class="immersive-text-slide"><div class="immersive-text-content">${raw(item.html ?? '')}</div></div>`;
    }
    const url = item.url;
    if (item.type === 'video') {
      return html`<video src="${url}" class="immersive-bg-image" autoplay muted loop playsinline></video>`;
    }
    if (item.type === 'audio') {
      return html`<div class="immersive-audio-container"><audio src="${url}" class="immersive-audio-player" controls></audio></div>`;
    }
    return html`<img src="${url}" alt="${item.alt || ''}" class="immersive-bg-image" loading="lazy" decoding="async">`;
  }
  _renderPostNav(prev: PostStub | null | undefined, next: PostStub | null | undefined) {
    const {
      back,
      fwd
    } = immersiveNavTargets(getSettings(), prev, next);
    const prevHtml = back ? html`<div class="immersive-nav-panel immersive-nav-prev" data-nav="back"><div class="immersive-nav-gradient"></div></div>` : '';
    const nextHtml = fwd ? html`<div class="immersive-nav-panel immersive-nav-next" data-nav="fwd"><div class="immersive-nav-gradient"></div></div>` : '';
    return html`${prevHtml}${nextHtml}`;
  }
  afterRender() {
    this._initInteractivity();
    const wrapper = this.$('.media-viewer-wrapper') as HTMLElement;
    // The floating share button is its own plugin (immersive-share); it injects
    // the button into the wrapper when enabled. showShare:false (e.g. a viewer
    // with no post) opts out, matching the old inline behaviour.
    if (this.props.showShare !== false) {
      this._fillSlot('immersive-share', wrapper, {});
    }
    // The slideshow plugin (auto-advancing viewer). It walks the whole
    // collection — within a post, then across to the next post — so it's offered
    // on every post viewer, including single-media posts (which just cross to the
    // next post). Skipped only for the no-post lightbox (showShare:false). It
    // drives the carousel through this small controller; no viewer internals are
    // exposed beyond these four methods.
    if (this.props.showShare !== false) {
      this._fillSlot('slideshow', wrapper, {
        count: (this.props.items || []).length,
        index: () => this._index,
        goTo: (i: number) => this._goTo(i),
        activeVideo: () => this._slides?.[this._index]?.querySelector('video') || null
      });
    }
  }

  /**
   * Mount a slot plugin and remember its unmount handle so timers/listeners it
   * registers (the slideshow keeps document-level ones) are torn down with the
   * viewer — fill() results are otherwise discarded. Cleaned up in _cleanup().
   */
  _fillSlot(slot: string, wrapper: HTMLElement, ctx: object) {
    const p = pluginHost.fill(slot, wrapper, ctx);
    (this._slotMounts ||= []).push(p);
  }
  beforeUnmount() {
    this._cleanup();
  }
  _initInteractivity() {
    this._cleanup();
    const wrapper = this.$('.media-viewer-wrapper') as HTMLElement;
    const visuals = this.$('.immersive-visuals') as HTMLElement;
    const slides = Array.from(visuals.querySelectorAll('.carousel-slide')) as HTMLElement[];
    const dots = Array.from(this.container.querySelectorAll('.carousel-dot')) as HTMLElement[];
    this._slides = slides;
    this._dots = dots;
    let lastTapTime = 0;
    const {
      items = [],
      media = [],
      onStep,
      onClose
    } = this.props;

    // EXIF info control — a single button + overlay at the viewer level (like
    // the share button, so it sits above the site header instead of being
    // swallowed by it). Per-slide metadata is resolved up front and the control
    // re-points to the active slide via _updateExif() on every step.
    const settings = getSettings() || {};
    this._exifMeta = null;
    if (this._useFloatingExif() && exifVisible(settings, getUser()) && media.length) {
      const exifMap = buildExifMap(media);
      const meta = items.map(it => it.type === 'image' && it.url ? metadataForSrc(exifMap, it.url) : null);
      if (meta.some(Boolean)) {
        this._exifMeta = meta;
        this._exifControl = createImmersiveExifControl();
        wrapper.append(this._exifControl.btn, this._exifControl.overlay);
        this._updateExif();
      }
    }

    // Returns true when the step crossed into another post (a navigation is
    // underway), false when it stayed within this post — the slideshow uses this
    // to tell a real cross from an end-of-feed wrap.
    const goTo = (i: number): boolean => {
      const n = slides.length;
      if (!n) {
        if (i < 0) return this._navigatePost('back');
        if (i > 0) return this._navigatePost('fwd');
        return false;
      }
      const newIndex = (i % n + n) % n;

      // Post crossing — also crosses for single-media posts (n === 1),
      // where stepping off either edge wraps back to the same slide.
      if (i < 0 && newIndex === n - 1) {
        if (this._navigatePost('back')) return true;
      }
      if (i >= n && newIndex === 0) {
        if (this._navigatePost('fwd')) return true;
      }
      if (this._index === newIndex) return false;
      const oldSlide = slides[this._index];
      const newSlide = slides[newIndex];
      this._index = newIndex;
      this._clearPeek();
      if (oldSlide) {
        oldSlide.querySelector('video')?.pause();
        oldSlide.classList.remove('active', 'immersive-fade-in');
        oldSlide.style.cssText = '';
      }
      if (newSlide) {
        newSlide.classList.add('active', 'immersive-fade-in');
        // Clear any leftover drag/peek inline styling so the slide lands centered.
        newSlide.style.transition = '';
        newSlide.style.transform = '';
        newSlide.style.opacity = '';
        newSlide.style.zIndex = '';
        newSlide.querySelector('video')?.play().catch(() => {});
      }
      dots.forEach((d, j) => d.classList.toggle('active', j === this._index));
      this._resetZoom();
      this._updateExif();
      onStep?.(this._index);
      return false;
    };

    // Expose carousel navigation to the slideshow slot plugin (controller hook).
    this._goTo = goTo;

    // Nav panels
    this.on(this.$('.immersive-nav-prev'), 'click', (e: MouseEvent) => this._panelClick(e, () => goTo(this._index - 1)));
    this.on(this.$('.immersive-nav-next'), 'click', (e: MouseEvent) => this._panelClick(e, () => goTo(this._index + 1)));
    dots.forEach((d, i) => this.on(d, 'click', () => goTo(i)));

    // Close
    this.on(this.$('.lightbox-close'), 'click', () => onClose?.());
    this.on(wrapper, 'click', e => {
      if (Date.now() - lastTapTime < 500) return;
      if (e.target === wrapper || e.target === visuals) {
        onClose?.();
        return;
      }
      if ((e.target as Element).closest('a, button, .immersive-nav-panel, input, .post-info-card, .immersive-sheet')) return;
      document.body.classList.contains('ui-hidden') ? this._showUI() : this._hideUI();
    });

    // Fade in — unless we arrived via a seamless cross-post drag, where the
    // photo is already settled in place and a fade would re-blink it.
    if (_suppressNextFadeIn) {
      _suppressNextFadeIn = false;
      const ghost = document.getElementById('seamless-ghost');
      if (ghost) {
        const newActiveSlide = slides[this._index];
        if (newActiveSlide) {
          ghost.className = newActiveSlide.className;
          ghost.removeAttribute('id');
          ghost.removeAttribute('data-edge');
          ghost.dataset.index = newActiveSlide.dataset.index;
          ghost.style.cssText = '';
          newActiveSlide.replaceWith(ghost);
          slides[this._index] = ghost;
        } else {
          ghost.remove();
        }
      }
    } else {
      (slides[this._index] || visuals).classList.add('immersive-fade-in');
    }

    // Gestures. The swipe handlers route through methods so subclasses (e.g.
    // the immersive sheet) can override vertical-swipe behaviour while keeping
    // the rest of the gesture machinery intact.
    this._gesture = new GestureController(wrapper, {
      ignoreSelector: this._gestureIgnoreSelector(),
      onSwipeMove: (dx, dy) => this._onSwipeMove(dx, dy),
      onSwipeCancel: () => this._onSwipeCancel(),
      onSwipeCommit: dir => this._onSwipeCommit(dir),
      onPanMove: (dx, dy) => {
        this._zoomState.x += dx;
        this._zoomState.y += dy;
        this._updateVisuals();
      },
      onPinchMove: (delta, cx, cy) => {
        const oldScale = this._zoomState.scale;
        const newScale = Math.max(0.5, Math.min(this._getMaxScale() * 2, oldScale * delta));
        if (newScale === oldScale) return;
        // Focal point relative to the viewport centre. The slide fills the
        // viewport with a centre transform-origin, so measure against the window
        // rather than the wrapper (which is 0-height — the sized box is the
        // absolutely-positioned .immersive-visuals).
        const rx = cx - this._stageWidth() / 2;
        const ry = cy - window.innerHeight / 2;
        this._zoomState.x -= (rx - this._zoomState.x) * (newScale / oldScale - 1);
        this._zoomState.y -= (ry - this._zoomState.y) * (newScale / oldScale - 1);
        this._zoomState.scale = newScale;
        this._gesture?.setZoomed(newScale > 1);
        wrapper.classList.toggle('zoomed', newScale > 1);
        this._updateVisuals();
      },
      onPinchEnd: () => this._constrainZoom(true),
      onTap: (x, y) => {
        lastTapTime = Date.now();
        const tapped = document.elementFromPoint(x, y);
        if (tapped?.closest('a, button, .immersive-nav-panel, input, .post-info-card, .immersive-sheet')) return;
        document.body.classList.contains('ui-hidden') ? this._showUI() : this._hideUI();
      },
      onDoubleTap: (x, y) => {
        if (this._zoomState.scale > 1) return this._resetZoom();
        const max = this._getMaxScale();
        if (max <= 1) return;
        const W = this._stageWidth(),
          H = window.innerHeight;
        this._zoomState.scale = max;
        this._zoomState.x = (W / 2 - x) * (max - 1);
        this._zoomState.y = (H / 2 - y) * (max - 1);
        this._gesture?.setZoomed(true);
        wrapper.classList.add('zoomed');
        this._updateVisuals();
      }
    });
    this._trackpad = new TrackpadDetector(wrapper, {
      // Ignore horizontal scroll while zoomed — the pan owns it until reset to fit.
      onHorizontal: dir => {
        if (this._zoomState.scale <= 1) goTo(this._index + (dir === 'left' ? 1 : -1));
      }
    });

    // Keyboard
    this.on(document, 'keydown', (e: KeyboardEvent) => this._onKeyDown(e));
    this._lastShowTime = Date.now();

    // Preload the adjacent posts' edge media so they can peek in during a drag.
    this._preloadNeighbors();
  }

  /** Keyboard shortcuts. Subclasses override to claim keys before the defaults. */
  _onKeyDown(e: KeyboardEvent) {
    const tag = (e.target as Element).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (this._zoomState.scale > 1) {
      if (e.key === 'Escape') this._resetZoom();
      return;
    }
    const items = this.props.items || [];
    if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      this._goTo(this._index - 1);
    } else if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      this._goTo(this._index + 1);
    } else if (e.key === 'Escape' || e.key === 'ArrowDown') {
      e.preventDefault();
      this.props.onClose?.();
    } else if (e.key === 'Home') {
      e.preventDefault();
      this._goTo(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      this._goTo(items.length - 1);
    } else if (e.key === ' ' || e.code === 'Space') {
      e.preventDefault();
      document.body.classList.contains('ui-hidden') ? this._showUI() : Date.now() - this._lastShowTime >= MIN_SHOW_MS && this._hideUI();
    }
  }

  /**
   * Resolve the post that lives just beyond a carousel edge.
   * 'back' = stepping below index 0; 'fwd' = stepping past the last index.
   * The feed-direction setting swaps which adjacent post sits on each side
   * (see immersiveNavTargets).
   */
  _targetFor(dir: EdgeDir): PostStub | null | undefined {
    const targets = immersiveNavTargets(getSettings(), this.props.navPrev, this.props.navNext);
    return targets[dir];
  }

  /**
   * Fetch the adjacent posts and build a hidden "ghost" slide for the image the
   * carousel will land on when crossing that edge (last image when stepping
   * back, first image when stepping forward). Images only — videos/text fall
   * back to the plain fade.
   */
  async _preloadNeighbors() {
    const version = ++this._neighborVersion;
    const load = async (dir: EdgeDir) => {
      const target = this._targetFor(dir);
      if (!target?.slug) return;
      let post;
      try {
        post = await getPostBySlug(target.slug);
      } catch {
        return;
      }
      if (version !== this._neighborVersion) return;
      // Warm the navigation cache too, so crossing into this post reloads
      // without a spinner (both reads resolve from cache before paint).
      getPostNavigation(post.id).catch(() => {});
      const items = mediaFromHtml(post.content_html || '');
      if (!items.length) return;
      const index = dir === 'back' ? items.length - 1 : 0;
      const item = items[index];
      this._edge[dir] = {
        slug: target.slug,
        items,
        index,
        item
      };
      if (item && item.type === 'image') {
        new Image().src = safeUrl(item.url ?? ''); // warm the browser cache
        this._buildEdgeGhost(dir, item);
      }
    };
    await Promise.all([load('back'), load('fwd')]);
  }

  /** Create the off-screen ghost slide element for a cross-post peek. */
  _buildEdgeGhost(dir: EdgeDir, item: MediaItem) {
    const visuals = this.$('.immersive-visuals');
    if (!visuals || this._ghost[dir]) return;
    const el = document.createElement('div');
    el.className = 'carousel-slide edge-ghost';
    el.dataset.edge = dir;
    setHTML(el, html`${this._renderItem(item)}`);
    el.style.opacity = '0';
    visuals.appendChild(el);
    this._ghost[dir] = el;
  }

  /**
   * Cross into the adjacent post.
   * @param dir
   * @param opts - seamless=true skips the fade-out and
   *   suppresses the next entrance fade, for an uninterrupted drag hand-off
   *   (the adjacent post + its nav are already cached, so the reload paints
   *   nothing). seamless=false keeps the classic fade for keyboard/click nav.
   */
  _navigatePost(dir: EdgeDir, {
    seamless = false
  }: { seamless?: boolean } = {}): boolean {
    const target = this._targetFor(dir);
    if (!target) return false;

    // Land on the post's last image when stepping back, its first when
    // stepping forward — so a multi-image post read backwards shows its last
    // photo first, then the one before it, like a continuous stripe.
    let startIndex = 0;
    if (dir === 'back') {
      const edge = this._edge.back;
      startIndex = edge?.items?.length ? edge.items.length - 1 : 0;
    }
    const go = () => {
      const ctx = ViewContext.current();
      ctx.postSlug = target.slug;
      let url = ctx.toUrl();
      if (startIndex > 0) url += `#${startIndex + 1}`;
      const state = this._postNavState();
      navigate(url, state === undefined ? {} : { state });
    };
    if (seamless && this._ghost[dir]) {
      _suppressNextFadeIn = true;
      const ghost = this._ghost[dir];
      ghost.id = 'seamless-ghost';
      document.body.appendChild(ghost);
      setTimeout(() => {
        const g = document.getElementById('seamless-ghost');
        if (g && g.parentElement === document.body) g.remove();
      }, 2000);
      go();
    } else {
      this.$('.immersive-visuals')?.classList.add('immersive-fade-out');
      setTimeout(go, 300);
    }
    return true;
  }
  /** The history state of the next post's entry (prev/next). None by default. */
  _postNavState(): unknown {
    return undefined;
  }
  _isBlocked(dir: EdgeDir) {
    const n = (this.props.items || []).length;
    const isAtEdge = dir === 'back' ? this._index === 0 : this._index === n - 1;
    if (!isAtEdge) return false;
    return !this._targetFor(dir);
  }

  /**
   * The element that should peek in from the opposite edge during a drag in the
   * given direction: the adjacent in-post slide, or the preloaded cross-post
   * ghost when at a post boundary. Null when there's nothing to reveal.
   */
  _neighborEl(dir: EdgeDir): HTMLElement | null {
    const n = (this.props.items || []).length;
    const idx = dir === 'fwd' ? this._index + 1 : this._index - 1;
    if (idx >= 0 && idx < n) return this._slides?.[idx] || null;
    return this._ghost[dir];
  }

  /**
   * Carry the committed swipe to rest — the active slide finishes sliding off
   * and its neighbor finishes sliding to centre, continuing the drag's motion.
   * When the neighbor belongs to the next/prev post, the route swaps under it
   * once it lands, so the photo movement flows unbroken across the boundary.
   */
  _commitHorizontal(dir: EdgeDir) {
    const newIndex = dir === 'fwd' ? this._index + 1 : this._index - 1;
    const n = (this.props.items || []).length;
    const crossing = newIndex < 0 || newIndex >= n;
    const neighbor = this._neighborEl(dir);

    // Crossing to a post with no previewable edge image (video/text, or not yet
    // preloaded): nothing to slide in, so use the plain fade instead of sliding
    // the current photo off to an empty screen.
    if (crossing && !neighbor) {
      this._resetVisuals();
      this._navigatePost(dir);
      return;
    }
    const W = this._stageWidth();
    const active = this._slides[this._index];
    const T = 'transform 0.28s ease-out, opacity 0.28s ease-out';
    if (active) {
      active.style.transition = T;
      active.style.transform = `translateX(${dir === 'fwd' ? -W : W}px)`;
      active.style.opacity = '0';
    }
    if (neighbor) {
      neighbor.style.transition = T;
      neighbor.style.transform = 'translateX(0)';
      neighbor.style.opacity = '1';
      neighbor.style.zIndex = '11';
    }
    setTimeout(() => {
      if (crossing) this._navigatePost(dir, {
        seamless: true
      });else this._finalizeSwap(newIndex);
    }, 280);
  }

  /**
   * Make `newIndex` the active slide without a crossfade — the drag animation
   * has already moved it into place, so we just swap classes and clean up.
   */
  _finalizeSwap(newIndex: number) {
    const old = this._slides[this._index];
    const next = this._slides[newIndex];
    this._index = newIndex;
    this._peekEl = null;
    this._peekDir = null;
    if (old) {
      old.querySelector('video')?.pause();
      old.classList.remove('active', 'immersive-fade-in');
      old.style.cssText = '';
    }
    if (next) {
      next.classList.add('active');
      next.style.transition = '';
      next.style.transform = '';
      next.style.opacity = '';
      next.style.zIndex = '';
      next.querySelector('video')?.play().catch(() => {});
    }
    this._dots.forEach((d, j) => d.classList.toggle('active', j === this._index));
    this._resetZoom();
    this.props.onStep?.(this._index);
  }

  /** Track the element currently peeking in, clearing any previous one. */
  _setPeek(dir: EdgeDir, el: HTMLElement) {
    if (this._peekEl && this._peekEl !== el) this._clearPeek();
    this._peekEl = el;
    this._peekDir = dir;
  }

  /** Instantly reset the peeking neighbor back to its hidden base state. */
  _clearPeek() {
    const el = this._peekEl;
    if (!el) return;
    el.style.transition = 'none';
    el.style.transform = '';
    el.style.opacity = '';
    el.style.zIndex = '';
    this._peekEl = null;
    this._peekDir = null;
  }

  /** Animate the peeking neighbor back off-screen, then clear it. */
  _settlePeek() {
    const el = this._peekEl;
    const dir = this._peekDir;
    if (!el) return;
    const W = this._stageWidth();
    el.style.transition = 'transform 0.3s ease, opacity 0.3s ease';
    el.style.transform = `translateX(${dir === 'fwd' ? W : -W}px)`;
    el.style.opacity = '0';
    setTimeout(() => this._clearPeek(), 300);
  }

  /** Real-time drag feedback. Overridable for alternate vertical gestures. */
  _onSwipeMove(dx: number, dy: number) {
    this._updateVisuals(this._calcSwipeX(dx, dy), dy);
  }

  /** Drag released without committing — settle back to rest. */
  _onSwipeCancel() {
    this._zoomState.scale > 1 ? this._constrainZoom(true) : this._resetVisuals();
  }

  /** Drag committed past threshold in `dir` ('left'|'right'|'up'|'down'). */
  _onSwipeCommit(dir: 'left' | 'right' | 'up' | 'down') {
    if (dir === 'down') return this.props.onClose?.();
    if (dir === 'up') return this._resetVisuals();
    if (dir === 'left' && this._isBlocked('fwd') || dir === 'right' && this._isBlocked('back')) {
      return this._resetVisuals();
    }
    this._commitHorizontal(dir === 'left' ? 'fwd' : 'back');
  }
  /**
   * The horizontal offset to drag by: rubber-banded when the step it implies is
   * blocked, plain otherwise. A drag that is more vertical than horizontal is
   * on its way to a dismiss, so it never rubber-bands.
   */
  _calcSwipeX(dx: number, dy: number) {
    if (Math.abs(dx) <= Math.abs(dy || 0)) return dx;
    const blocked = dx > 0 && this._isBlocked('back') || dx < 0 && this._isBlocked('fwd');
    return blocked ? rubberBand(dx) : dx;
  }
  _resetZoom() {
    this._zoomState = {
      scale: 1,
      x: 0,
      y: 0
    };
    this._updateVisuals();
    this._gesture?.setZoomed(false);
    this.$('.media-viewer-wrapper')?.classList.remove('zoomed');
  }

  /**
   * Settle a zoom gesture: drop back to 1× if pinched below threshold, otherwise
   * clamp the pan so the scaled slide always covers the viewport (no empty
   * gutters) and snap to the clamped position. The slide fills the viewport with
   * a centre transform-origin, so the pan range is (scale-1)·half-viewport.
   */
  _constrainZoom(animate = false) {
    const {
      scale
    } = this._zoomState;
    if (scale <= 1) return this._resetZoom();
    const maxX = (scale - 1) * this._stageWidth() / 2;
    const maxY = (scale - 1) * window.innerHeight / 2;
    this._zoomState.x = Math.max(-maxX, Math.min(maxX, this._zoomState.x));
    this._zoomState.y = Math.max(-maxY, Math.min(maxY, this._zoomState.y));
    const target = this._activeEl();
    if (!target) return;
    const {
      x,
      y
    } = this._zoomState;
    target.style.transition = animate ? 'transform 0.2s ease' : 'none';
    target.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    target.style.opacity = '1';
  }
  _activeEl(): HTMLElement | null {
    return this._slides?.[this._index] || (this.$('.carousel-slide.active') as HTMLElement | null) || (this.$('.immersive-visuals') as HTMLElement | null);
  }
  _resetVisuals() {
    const target = this._activeEl();
    if (target) {
      target.style.transition = 'transform 0.3s ease, opacity 0.3s ease';
      target.style.transform = '';
      target.style.opacity = '1';
    }
    this._settlePeek();
  }
  _updateVisuals(dx = 0, dy = 0) {
    const {
      scale,
      x,
      y
    } = this._zoomState;
    const tx = x + dx;
    const ty = y + dy;
    const target = this._activeEl();
    if (!target) return;
    if (scale === 1) {
      if (Math.abs(tx) > Math.abs(ty)) {
        this._horizontalDrag(target, tx);
        return;
      }
      this._clearPeek();
      if (ty > 0) {
        const s = Math.max(0.5, 1 - ty / window.innerHeight);
        target.style.transform = `translateY(${ty}px) scale(${s})`;
        target.style.opacity = String(s);
      } else {
        target.style.transform = '';
        target.style.opacity = '1';
      }
    } else {
      this._clearPeek();
      target.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`;
      target.style.opacity = '1';
    }
    target.style.transition = 'none';
  }

  /**
   * Horizontal drag at 1× zoom: translate the active slide and fade it toward
   * the edge, while sliding the neighbor in from the opposite side with the
   * mirrored (rising) opacity — the "infinite stripe" feel.
   */
  _horizontalDrag(active: HTMLElement, tx: number) {
    const W = this._stageWidth();
    const dir = tx < 0 ? 'fwd' : 'back';
    const neighbor = this._neighborEl(dir);
    const ratio = Math.min(1, Math.abs(tx) / W);
    active.style.transition = 'none';
    active.style.transform = `translateX(${tx}px)`;
    // With a neighbor revealed, fade the outgoing slide fully out; otherwise
    // keep a floor so a blocked/edge drag never blanks the screen.
    active.style.opacity = String(neighbor ? Math.max(0, 1 - ratio) : Math.max(0.3, 1 - ratio));
    if (!neighbor) {
      this._clearPeek();
      return;
    }
    this._setPeek(dir, neighbor);
    const offset = dir === 'fwd' ? W : -W;
    neighbor.style.transition = 'none';
    neighbor.style.transform = `translateX(${offset + tx}px)`;
    neighbor.style.opacity = String(ratio);
    neighbor.style.zIndex = '11';
  }
  _getMaxScale() {
    const img = (this.$('.carousel-slide.active') || this.$('.immersive-visuals'))?.querySelector('img, video') as HTMLImageElement | HTMLVideoElement | null | undefined;
    if (!img) return 2;
    const rect = img.getBoundingClientRect();
    // No layout box yet (not loaded, or hidden): the ratios below would be NaN.
    if (!rect.width || !rect.height) return 2;
    const nw = ('naturalWidth' in img ? img.naturalWidth : img.videoWidth) || rect.width * 2;
    return Math.max(this._stageWidth() / rect.width, window.innerHeight / rect.height, nw / rect.width, 2);
  }
  _panelClick(e: MouseEvent, navFn: () => void) {
    // While zoomed the edge panels don't navigate — an edge tap is part of
    // inspecting the zoomed image, not a step. Reset to fit first (double-tap/Esc).
    if (this._zoomState.scale > 1) {
      e.stopPropagation();
      return;
    }
    const panel = e.currentTarget as HTMLElement;
    panel.style.pointerEvents = 'none';
    const link = document.elementFromPoint(e.clientX, e.clientY)?.closest('a');
    panel.style.pointerEvents = '';
    if (link) link.click();else {
      e.stopPropagation();
      navFn();
    }
  }
  _showUI() {
    document.body.classList.remove('ui-hidden');
    this._lastShowTime = Date.now();
  }
  _hideUI() {
    hideFlyout();
    document.body.classList.add('ui-hidden');
  }
  /** Point the EXIF control at the active slide (no-op when no EXIF present). */
  _updateExif() {
    if (!this._exifControl || !this._exifMeta) return;
    this._exifControl.setMetadata(this._exifMeta[this._index] || null);
  }
  _cleanup() {
    this._gesture?.destroy();
    this._trackpad?.destroy();
    // Unmount slot plugins (share button, slideshow) so their listeners/timers
    // don't survive the wrapper being replaced. fill() returns an array of mount
    // results (one per claimant); each may expose unmount().
    if (this._slotMounts) {
      this._slotMounts.forEach(p => Promise.resolve(p).then(res => (res || []).forEach(r => r?.unmount?.())));
      this._slotMounts = [];
    }
    // The EXIF control lives inside the re-rendered wrapper; drop our reference
    // so a stale control isn't reused after the next render.
    this._exifControl = null;
    this._exifMeta = null;
    // Invalidate any in-flight neighbor preload and drop peek references; the
    // ghost elements live inside the re-rendered visuals and are discarded with it.
    this._neighborVersion++;
    this._edge = {
      back: null,
      fwd: null
    };
    this._ghost = {
      back: null,
      fwd: null
    };
    this._peekEl = null;
    this._peekDir = null;
  }
}