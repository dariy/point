/**
 * AtlasPlaces — the places on the layer's map, as the Atlas page drew them.
 *
 * Geo-tags that name a country, a Canadian province or a US state fill that
 * shape. Every other geo-tag is a circle marker sized by its post count. A
 * click on a place opens its tag-post graph: a cloud of chips for its posts and
 * co-tags, fanned out on the map and wired back to the place. The code comes
 * from the Atlas page on `develop` (before the bottom sheet) without behaviour
 * changes. The page chrome, the timeline and the side panel stay out; the host
 * (atlasLayerMap) owns the Leaflet map, and this module draws on it.
 *
 * Data: GET /api/pages/graph?posts=0 for the places, and
 * GET /api/pages/graph/tag/{id} for one place's cloud.
 */

import { getTagsGraph, getTagCloud } from "../../api/pages.ts";
import { getUser, onRoute } from "../../store.ts";
import { ViewContext } from "../../utils/viewContext.ts";
import { html, navigate, raw, safeUrl, setHTML } from "../../utils/helpers.ts";
import { tagKind } from "../../utils/tagLinks.ts";
import { LOCK_SVG } from "../../utils/icons.ts";
import { isRevelioOn } from "../../utils/revelio.ts";
import { clusterDots, declutter } from "./atlasLabels.ts";
import { createLongPress, liftPill, PEEK_DROP_MS } from "./atlasPeek.ts";
import { matchPlaces } from "./atlasSearch.ts";
import {
  COUNTRIES_GEOJSON,
  CA_PROVINCES_GEOJSON,
  US_STATES_GEOJSON,
} from "../../utils/leaflet.ts";

import type { LeafletRef } from "../../utils/leaflet.ts";
import type { Box, DotItem, LabelItem, RelBox } from "./atlasLabels.ts";
import type { LongPress } from "./atlasPeek.ts";


/** A geo-tag node from GET /api/pages/graph, with the owner-only marks. */
export type AtlasTag = Awaited<ReturnType<typeof getTagsGraph>>["tags"][number] & ConcealMarks;
/** An atlas tag that has a place on the map. */
type GeoTag = AtlasTag & { latitude: number; longitude: number };

/** A place's cloud payload: GET /api/pages/graph/tag/{id}. */
export type CloudData = Awaited<ReturnType<typeof getTagCloud>>;

/** The owner-only fields the backend sends only when the viewer may see hidden items. */
export interface ConcealMarks {
  is_hidden?: boolean;
  status?: string;
}


interface Offset {
  dx: number;
  dy: number;
}

/** How to reselect a place without a click: where it is and how to light it. */
interface PlaceActivator {
  latLng: LeafletRef;
  setActive: (on: boolean) => void;
  key: string;
  /** a shape's bounds (LatLngBounds): a search pick fits them */
  bounds?: LeafletRef;
}

/** One satellite chip, before it is placed on the map. */
interface CloudNode {
  key: string;
  kind: string;
  label: string;
  href: string;
  max: number;
  concealed: boolean;
  title: string;
  thumb?: string | null;
}

/** One connector line between two cloud chips. */
interface CloudEdge {
  a: string;
  b: string;
  line: LeafletRef;
  baseOpacity: number;
}

/** One place's name on the map: a marker's label, or a shape's label marker. */
interface PlaceLabel {
  id: number;
  latLng: LeafletRef;
  /** the marker whose icon carries the `--labelled` class */
  marker: LeafletRef;
  label: RelBox;
  dot: RelBox | null;
  weight: number;
}

/** A cluster dot: the places whose dots overlap at this zoom (atlasLabels.ts::clusterDots). */
interface PlaceCluster {
  /** the place ids, the largest place first */
  ids: number[];
  /** the cluster marker, at the largest place */
  marker: LeafletRef;
  /** the cluster's own label entry (a negative id) */
  label: PlaceLabel;
}

/** The open on-map cloud. */
interface Cloud {
  anchorLatLng: LeafletRef;
  nodePos: Map<string, Offset>;
  sats: Array<{ key: string; marker: LeafletRef }>;
  edges: CloudEdge[];
  cloudNeighbors: Map<string, Set<string>>;
  centerKey: string;
  centerMarker: LeafletRef;
  focusKey: string | null;
  /** chip sizes in px (key → [width, height]), measured once when the cloud opens */
  chipSize: Map<string, [number, number]>;
}

/** Options for a place selection. */
interface SelectOptions {
  /** false keeps the map still (a restore, not a user selection) */
  pan?: boolean;
  /** focus this post's chip once the cloud is built */
  focusPostSlug?: string;
  /**
   * A post's map widget: the cloud has this many rings only, and chips
   * outside `bounds` are not drawn. `bounds` is in px from the place (the
   * anchor), so a window that slides after the request keeps its bounds.
   */
  maxRings?: number;
  bounds?: Box | null;
  /** a search pick: the map flies to the place, so no `panInside` */
  fly?: boolean;
}

/** The fields that hold a cached boundary file. */
type GeojsonCacheKey = "_geojson" | "_caProvinces" | "_usStates";


/** Label height in px: `.atlas-marker__label` and `.atlas-shape-label` (line-height + padding). */
export const LABEL_H = 18;
/** Horizontal padding plus border of a label, px (both sides). */
const LABEL_PAD_X = 10;
/** Gap between a dot and its label, px. */
const LABEL_GAP = 3;
/** Pill edge around the dot, px: left of the dot, and the least above and below it. */
const PILL_INSET = 3;
/** The longest name a label shows. */
const LABEL_MAX = 24;
/** The magnifier on the place search button. */
const SEARCH_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/></svg>';
/** The zoom a search pick flies to (a marker), and the most a shape fit zooms in. */
const PICK_ZOOM = 10;

let measureCtx: CanvasRenderingContext2D | null | undefined;

/**
 * Width in px of a label's text, by a canvas measure (no layout). `font` is the
 * label font. Without a canvas, an estimate.
 */
function labelWidth(text: string, font: string): number {
  if (measureCtx === undefined) {
    try {
      measureCtx = document.createElement("canvas").getContext("2d");
    } catch {
      measureCtx = null;
    }
  }
  if (!measureCtx) return Math.ceil(text.length * 6.6) + LABEL_PAD_X;
  measureCtx.font = font;
  return Math.ceil(measureCtx.measureText(text).width) + LABEL_PAD_X;
}

/**
 * The box of a place pill, `[● Berlin]`, relative to the dot centre: the dot
 * (`r` px) and the title (`w` px, `_measureLabel`). It is as tall as a label
 * or as the dot and its inset. atlas.css `.atlas-marker__label` draws this box.
 */
function pillBox(r: number, w: number): RelBox {
  const height = Math.max(LABEL_H, r + 2 * PILL_INSET);
  return { dx: -r / 2 - PILL_INSET, dy: -height / 2, width: PILL_INSET + r + LABEL_GAP + w, height };
}

/**
 * The bounds of the part of a shape that holds `at` (the tag's own point). A
 * country with far parts (France and French Guiana) then fits its main part
 * only. Without such a part, the bounds of the whole shape.
 */
function partBounds(L: LeafletRef, layer: LeafletRef, at: LeafletRef): LeafletRef {
  if (typeof layer.getBounds !== "function") return null;
  const whole = layer.getBounds();
  if (typeof layer.getLatLngs !== "function") return whole;
  // Polygon: [outer ring, holes…]; MultiPolygon: [[outer ring, holes…], …].
  const parts: LeafletRef[] = [];
  const walk = (arr: LeafletRef[]) => {
    if (!arr.length) return;
    if (L.LineUtil?.isFlat ? L.LineUtil.isFlat(arr) : arr[0]?.lat != null) parts.push(arr);
    else if (Array.isArray(arr[0]) && arr[0].length && (L.LineUtil?.isFlat ? L.LineUtil.isFlat(arr[0]) : arr[0][0]?.lat != null)) parts.push(arr[0]);
    else arr.forEach(walk);
  };
  walk(layer.getLatLngs());
  for (const ring of parts) {
    const b = L.latLngBounds(ring);
    if (b.contains(at)) return b;
  }
  return whole;
}

/** Marker radius in px for a geo-tag, scaled by post count. */
function markerRadius(postCount: number): number {
  return Math.min(30, Math.max(12, 10 + Math.sqrt(postCount || 1) * 2));
}

/** Stable fill colour for a country shape, derived from its name (HSL). */
function getCountryColor(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return `hsl(${Math.abs(hash % 360)}, 60%, 48%)`;
}

function isDarkTheme(): boolean {
  const t = document.documentElement.dataset.theme;
  return (
    t === "dark" ||
    (t === "auto" && window.matchMedia("(prefers-color-scheme: dark)").matches)
  );
}

function truncate(s: string, n: number): string {
  s = s || "";
  return s.length > n ? s.slice(0, n - 1) + "…" : s;
}

/**
 * Owner-only marking: everything on this map that a guest would not get.
 *
 * The backend sends `is_hidden` on a tag node (and a non-public `status` on a
 * post node) only when the viewer may see hidden items — i.e. never with
 * revelio off — so these are undefined for a guest and the marking disappears
 * along with the nodes themselves. Without it, concealing drops a handful of
 * markers out of hundreds and the map looks unchanged.
 */
export function isConcealed(node: ConcealMarks): boolean {
  return !!node.is_hidden || (!!node.status && node.status !== "published");
}

/** Tooltip naming why a node is owner-only: "(hidden)", "(draft)", "(scheduled)". */
export function concealedTitle(node: ConcealMarks, name: string): string {
  if (!isConcealed(node)) return name;
  return `${name} (${node.status || "hidden"})`;
}



/**
 * Place `count` chips on concentric rings around the origin (pixel space).
 * Inner rings fill first; arc spacing keeps pills from colliding. With
 * `maxRings`, the layout stops after that many rings: it can return fewer
 * than `count` offsets (the chips that do not fit are not drawn).
 */
export function ringLayout(
  count: number,
  { startR = 66, ringGap = 46, minArc = 92, maxRings = Infinity }: { startR?: number; ringGap?: number; minArc?: number; maxRings?: number } = {},
): Offset[] {
  const out: Offset[] = [];
  let i = 0;
  let ring = 0;
  while (i < count && ring < maxRings) {
    const radius = startR + ring * ringGap;
    const cap = Math.max(1, Math.floor((2 * Math.PI * radius) / minArc));
    const n = Math.min(cap, count - i);
    const offset = (ring % 2) * 0.5; // stagger alternate rings
    for (let k = 0; k < n; k++) {
      const ang = ((k + offset) / n) * Math.PI * 2 - Math.PI / 2;
      out.push({ dx: Math.cos(ang) * radius, dy: Math.sin(ang) * radius });
    }
    i += n;
    ring++;
  }
  return out;
}

/** Two boxes overlap when each is grown by `gapX` px to the sides and `gapY` px up and down. */
function boxesClash(a: Box, b: Box, gapX: number, gapY: number): boolean {
  return (
    a.left < b.left + b.width + gapX &&
    b.left < a.left + a.width + gapX &&
    a.top < b.top + b.height + gapY &&
    b.top < a.top + a.height + gapY
  );
}

/** The angle nudges, in degrees, that spreadChips tries at each radius: straight out first, then alternate sides. */
const SPREAD_NUDGES = [0, 12, -12, 24, -24, 36, -36, 48, -48];

/**
 * Move the ring positions (`placed`, from ringLayout) so that the measured
 * chips (`sizes`, in the same order) do not touch. A chip must not sit on the
 * row of the centre chip (`center` size, at the origin): a chip beside the
 * title reads as one line of text with it. A chip also keeps `gapX` / `gapY`
 * px from each chip placed before it. Each chip keeps its ring angle if it
 * can. If not, it turns by up to 48°, then goes out by `step` px, up to
 * `maxSteps` times. A chip with no free position keeps its ring position.
 */
export function spreadChips(
  placed: Offset[],
  sizes: Array<[number, number] | undefined>,
  center: [number, number],
  { gapX = 18, gapY = 8, step = 10, maxSteps = 24 }: { gapX?: number; gapY?: number; step?: number; maxSteps?: number } = {},
): Offset[] {
  const taken: Box[] = [];
  const centerHalf = center[1] / 2;
  return placed.map((pos, i) => {
    const size = sizes[i];
    if (!size) return pos;
    const base = Math.atan2(pos.dy, pos.dx);
    const r0 = Math.hypot(pos.dx, pos.dy);
    const rowClear = centerHalf + size[1] / 2 + gapY;
    const free = (dx: number, dy: number): Box | null => {
      if (Math.abs(dy) < rowClear) return null;
      const box = chipBox(dx, dy, size);
      return taken.some((t) => boxesClash(box, t, gapX, gapY)) ? null : box;
    };
    const here = free(pos.dx, pos.dy);
    if (here) {
      taken.push(here);
      return pos;
    }
    for (let s = 0; s <= maxSteps; s++) {
      const r = r0 + s * step;
      for (const nudge of SPREAD_NUDGES) {
        const ang = base + (nudge * Math.PI) / 180;
        const dx = Math.cos(ang) * r;
        const dy = Math.sin(ang) * r;
        const box = free(dx, dy);
        if (box) {
          taken.push(box);
          return { dx, dy };
        }
      }
    }
    taken.push(chipBox(pos.dx, pos.dy, size));
    return pos;
  });
}

/** A chip's box: `size` centred on (`x`, `y`), the way atlas.css centres `.atlas-node`. */
export function chipBox(x: number, y: number, [w, h]: [number, number]): Box {
  return { left: x - w / 2, top: y - h / 2, width: w, height: h };
}

/** `a` is fully inside `b`. */
export function boxInside(a: Box, b: Box): boolean {
  return a.left >= b.left && a.top >= b.top && a.left + a.width <= b.left + b.width && a.top + a.height <= b.top + b.height;
}

export interface AtlasPlacesOptions {
  L: LeafletRef;
  map: LeafletRef;
  /** the map container; the hint and the legend go inside it */
  root: HTMLElement;
  /** false once the host unmounted */
  isAlive: () => boolean;
  /** Called when the visitor picks a place, or clears the pick by a click on the map. */
  onSelect?: (tag: AtlasTag | null) => void;
}

export class AtlasPlaces {
  _L: LeafletRef;
  _map: LeafletRef;
  _root: HTMLElement;
  _isAlive: () => boolean;
  _onSelect: ((tag: AtlasTag | null) => void) | undefined;
  _countryLayer: LeafletRef = null;
  _markerLayer: LeafletRef = null;
  /** cluster dots (places whose dots overlap at a low zoom), above the place markers */
  _clusterLayer: LeafletRef = null;
  /** the clusters of the current zoom */
  _clusters: PlaceCluster[] = [];
  /** the ids of the places inside a cluster (their markers are off the map) */
  _clustered: Set<number> = new Set();
  /** the place slug of a window (the post's own geo-tag): never inside a cluster */
  _windowSlug: string | null = null;
  _recluster: () => void;
  /** shape labels (label-only markers), above the place markers */
  _labelLayer: LeafletRef = null;
  /** every place's label, by tag id; measured once per draw */
  _labels: Map<number, PlaceLabel> = new Map();
  /** the label widths by text: measured once per name */
  _labelWidths: Map<string, number> = new Map();
  _labelFont = "";
  /** the visible area in container px (a window); `null` = the whole map */
  _labelBounds: Box | null = null;
  _relabel: () => void;
  /** The long press that shows a place's peek on touch (atlasPeek.ts). */
  _peek: LongPress;
  _unlistenPeek: (() => void) | null = null;
  /** A peek disabled the map drag; the release enables it again. */
  _peekHeldDrag = false;
  _cloudMarkers: LeafletRef = null;
  _cloudLines: LeafletRef = null;
  _geojson: unknown = null;
  _caProvinces: unknown = null;
  _usStates: unknown = null;
  _activeTag: AtlasTag | null = null;
  _activeAnchor: LeafletRef | null = null;
  _activeSetActive: ((on: boolean) => void) | null = null;
  _activeKey: string | null = null;
  _cloud: Cloud | null = null;
  _cloudData: CloudData | null = null;
  _cloudReq = 0;
  _cloudCache: Map<string, CloudData> = new Map();
  _placeActivators: Map<number, PlaceActivator> = new Map();
  _hiddenTypes: Set<string> = new Set();
  _reposition: () => void;
  _drawSeq = 0;
  _didFitBounds = false;
  /** While true, the opening fit waits in `_heldFit` (a map built off screen). */
  _holdFit = false;
  _heldFit: Array<[number, number]> | null = null;
  _tagsById: Map<number, AtlasTag> = new Map();
  /** The post chip to focus when the route's place is selected next (a move from a post's map widget). */
  _focusOnRestore: string | null = null;
  /** A window asks for this place's cloud; it waits until the places load (`openWindowPlace`). */
  _windowPlace: { slug: string; bounds: Box | null } | null = null;
  /** The ring limit and the chip bounds of the open cloud (a window's cloud), or `null`. */
  _activeLimit: { maxRings: number; bounds: Box | null } | null = null;
  _data: { tags?: AtlasTag[] } | null = null;
  _hint: HTMLElement | null = null;
  _legend: HTMLElement | null = null;
  _unmounted = false;
  /** The year scope `_data` was fetched for ("" = all years). */
  _scopeKey = "";
  _scopeReq = 0;
  _unwatchRoute: Function | null = null;

  constructor({ L, map, root, isAlive, onSelect }: AtlasPlacesOptions) {
    this._onSelect = onSelect;
    this._L = L;
    this._map = map;
    this._root = root;
    this._isAlive = isAlive;
    this._reposition = () => this._repositionCloud();
    this._relabel = () => this._applyLabels();
    this._recluster = () => this._applyClusters();
    this._peek = createLongPress({
      onPeek: (id, x, y) => {
        this._setPeek(id, true);
        this._liftPeek(id, x, y);
      },
      onDrop: (id) => this._dropPeek(id),
      onHide: (id) => this._setPeek(id, false),
    });
  }

  get _dead(): boolean {
    return this._unmounted || !this._isAlive();
  }

  /** Query inside the map container. */
  $(sel: string): HTMLElement | null {
    return this._root.querySelector<HTMLElement>(sel);
  }

  /** Build the layers and the overlays, then draw the places. */
  async start(): Promise<void> {
    const map = this._map;
    const L = this._L;
    this._countryLayer = L.layerGroup().addTo(map); // polygons (lowest)
    this._cloudLines = L.layerGroup().addTo(map); // connectors, below markers
    this._markerLayer = L.layerGroup().addTo(map);
    this._clusterLayer = L.layerGroup().addTo(map);
    this._labelLayer = L.layerGroup().addTo(map);
    this._cloudMarkers = L.layerGroup().addTo(map);

    this._mountOverlays();
    this._unlistenPeek = this._listenPeek();

    // A video post's chip asks for a poster frame that may not exist; when the
    // request 404s, collapse the chip back to a plain label. `error` does not
    // bubble, hence the capture-phase listener on the map pane.
    this._root.addEventListener(
      "error",
      (e) => {
        const img = e.target;
        if (!(img instanceof HTMLImageElement)) return;
        if (!img.classList.contains("atlas-node__thumb")) return;
        img.closest(".atlas-node")?.classList.remove("atlas-node--has-thumb");
        img.remove();
      },
      true,
    );

    // Keep the cloud pinned to its place as the zoom level changes.
    map.on("zoomend viewreset", this._reposition);
    // A zoom decides again which dots merge into a cluster (before the labels:
    // a pan does not change the distance between two dots).
    map.on("zoomend", this._recluster);
    // Each view change decides again which places show their name.
    map.on("zoomend moveend viewreset", this._relabel);
    // Clicking empty map dismisses the current cloud.
    map.on("click", () => {
      if (this._activeKey) this._onSelect?.(null);
      this._clearSelection();
    });

    // The timeline changes the year scope without a reload: draw it again.
    this._unwatchRoute = onRoute(() => void this._onScopeChange());

    let data;
    this._scopeKey = this._currentScopeKey();
    try {
      data = await getTagsGraph({ posts: 0, ...this._scopeParams() });
    } catch {
      return; // no places: the map stays a plain map
    }
    if (this._dead) return;
    this._data = data;
    this._buildIndexes(data);
    await this._drawLayers(L);
    this._restoreFromUrl();
    this._openWindowPlace();
  }

  _currentScopeKey(): string {
    const years = ViewContext.current().years;
    return years ? years.join("-") : "";
  }

  /** Fetch the places for a new year scope and redraw them. */
  async _onScopeChange(): Promise<void> {
    const key = this._currentScopeKey();
    if (this._dead || key === this._scopeKey) return;
    this._scopeKey = key;
    const req = ++this._scopeReq;
    let data;
    try {
      data = await getTagsGraph({ posts: 0, ...this._scopeParams() });
    } catch {
      return;
    }
    if (this._dead || req !== this._scopeReq) return;
    this._data = data;
    await this._redrawPlaces();
  }

  /** A load of `/tags/<slug>` reselects that place. A tag that is not on the map is ignored. */
  _restoreFromUrl(): void {
    const vc = ViewContext.current();
    const slug = vc.path.startsWith('/tags/') ? vc.tag : null;
    if (!slug || this._activeTag) return;
    // Before the places load, the focus waits for start() to call again.
    if (!this._data) return;
    const focusPostSlug = this._focusOnRestore ?? undefined;
    for (const [id, tag] of this._tagsById) {
      if (tag.slug === slug) {
        // A place that is not drawn yet keeps the focus for the next call.
        if (this._selectPlaceById(id, { pan: false, focusPostSlug })) this._focusOnRestore = null;
        return;
      }
    }
    // Not a place on the map (hidden, or out of the year scope): no selection.
    this._focusOnRestore = null;
  }

  /**
   * Match the selection to the route after the map moved to a new list page:
   * `/` has no selection, `/tags/<slug>` selects that place. A selection that
   * already matches stays as it is (no new cloud, no pan). `focusPostSlug`
   * selects the place again and focuses that post's chip when its cloud loads.
   */
  syncToRoute(focusPostSlug?: string): void {
    if (focusPostSlug) this._focusOnRestore = focusPostSlug;
    const vc = ViewContext.current();
    const slug = vc.path.startsWith('/tags/') ? vc.tag : null;
    // A window's cloud (one ring) is not the tag page's cloud: open it again.
    if (this._activeTag && this._activeTag.slug === slug && !this._focusOnRestore && !this._activeLimit) return;
    this._windowPlace = null;
    if (this._activeTag) this._clearSelection();
    this._restoreFromUrl();
  }

  /** Close the open cloud and drop a pending focus (the map goes into a post's window). */
  clearSelection(): void {
    this._focusOnRestore = null;
    this._windowPlace = null;
    if (this._activeTag) this._clearSelection();
  }

  /**
   * A post's map widget opens the cloud of its place with one ring. Chips
   * outside `bounds` (the window, in px from the place) are not drawn. Before the
   * places load, the request waits for start(). A cloud of the same place
   * that is open in a window stays. `null` drops a waiting request.
   */
  openWindowPlace(slug: string | null, bounds: Box | null = null): void {
    this._windowPlace = slug ? { slug, bounds } : null;
    if (slug !== this._windowSlug) {
      this._windowSlug = slug;
      if (this._clusterLayer) this._reclusterNow();
    }
    this._openWindowPlace();
  }

  /** Decide the clusters, then the labels (outside a zoom). */
  _reclusterNow(): void {
    this._applyClusters();
    this._applyLabels();
  }

  _openWindowPlace(): void {
    const req = this._windowPlace;
    if (!req || !this._data) return;
    this._windowPlace = null;
    if (this._activeTag?.slug === req.slug && this._activeLimit) return;
    for (const [id, tag] of this._tagsById) {
      if (tag.slug !== req.slug) continue;
      if (this._activeTag) this._clearSelection();
      this._selectPlaceById(id, { pan: false, maxRings: 1, bounds: req.bounds });
      return;
    }
  }

  /** The hint and the legend; the legend toggles hide a node type. */
  _mountOverlays(): void {
    const hint = document.createElement("div");
    hint.className = "atlas-hint";
    hint.id = "atlas-hint";
    hint.textContent = "Click a place to reveal its tags & posts";
    const legend = document.createElement("div");
    legend.className = "atlas-legend";
    legend.setAttribute("role", "group");
    legend.setAttribute("aria-label", "Filter node types");
    const kinds: Array<[string, string, string]> = [
      ["geo", "geo", "Place"],
      ["tag", "tag", "Tag"],
      ["year", "year", "Year"],
      ["post", "post", "Post"],
    ];
    if (this._canFilterHidden()) kinds.push(["concealed", "concealed", "Hidden"]);
    // A short layer map shows only this button; it opens the toggles (atlas.css).
    const more = document.createElement("button");
    more.type = "button";
    more.className = "atlas-legend__more";
    more.setAttribute("aria-label", "Show the node type filters");
    more.setAttribute("aria-expanded", "false");
    for (const [, dot] of kinds) {
      const span = document.createElement("span");
      span.className = "atlas-legend__dot atlas-legend__dot--" + dot;
      more.append(span);
    }
    more.addEventListener("click", () => {
      const open = legend.classList.toggle("is-open");
      more.setAttribute("aria-expanded", String(open));
    });
    legend.append(more, this._mountSearch());
    for (const [type, dot, label] of kinds) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "atlas-toggle" + (type === "concealed" ? " atlas-toggle--hidden" : "");
      btn.dataset.type = type;
      btn.setAttribute("aria-pressed", "true");
      if (type === "concealed") {
        btn.title = "Hidden places and posts — switch off to see the map a guest gets";
      }
      const span = document.createElement("span");
      span.className = "atlas-legend__dot atlas-legend__dot--" + dot;
      btn.append(span, label);
      legend.append(btn);
    }
    // Clicks on the overlays must not reach the map underneath.
    this._L.DomEvent.disableClickPropagation(legend);
    this._L.DomEvent.disableClickPropagation(hint);
    this._root.append(hint, legend);
    this._hint = hint;
    this._legend = legend;
    this._wireToggles();
  }

  /**
   * The place search: a button that opens a field. The list shows the drawn
   * places that match (atlasSearch.ts::matchPlaces), so a place that the
   * "Hidden" filter removes is not found. Arrow keys move, Enter or a tap
   * picks (`pickPlace`), Escape closes.
   */
  _mountSearch(): HTMLElement {
    const box = document.createElement("div");
    box.className = "atlas-search";
    const open = document.createElement("button");
    open.type = "button";
    open.className = "atlas-search__open";
    open.setAttribute("aria-label", "Search places");
    open.setAttribute("aria-expanded", "false");
    setHTML(open, raw(SEARCH_SVG));
    const input = document.createElement("input");
    input.type = "search";
    input.className = "atlas-search__input";
    input.placeholder = "Find a place";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-label", "Find a place");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    const list = document.createElement("ul");
    list.className = "atlas-search__list";
    list.id = "atlas-search-list";
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-label", "Places");
    list.hidden = true;
    input.setAttribute("aria-controls", list.id);
    box.append(open, input, list);

    let results: AtlasTag[] = [];
    let active = -1;
    const mark = () => {
      list.querySelectorAll<HTMLElement>(".atlas-search__item").forEach((li, i) => {
        li.classList.toggle("is-active", i === active);
        li.setAttribute("aria-selected", String(i === active));
      });
      if (active >= 0) input.setAttribute("aria-activedescendant", "atlas-search-opt-" + active);
      else input.removeAttribute("aria-activedescendant");
    };
    const closeList = () => {
      results = [];
      active = -1;
      list.hidden = true;
      list.replaceChildren();
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    };
    const update = () => {
      const drawn = [...this._placeActivators.keys()]
        .map((id) => this._tagsById.get(id))
        .filter((t): t is AtlasTag => !!t);
      results = matchPlaces(input.value, drawn);
      active = results.length ? 0 : -1;
      if (!results.length) {
        closeList();
        return;
      }
      list.replaceChildren(
        ...results.map((tag, i) => {
          const li = document.createElement("li");
          li.className = "atlas-search__item" + (isConcealed(tag) ? " atlas-search__item--hidden" : "");
          li.id = "atlas-search-opt-" + i;
          li.setAttribute("role", "option");
          li.dataset.placeId = String(tag.id);
          const name = document.createElement("span");
          name.className = "atlas-search__name";
          name.textContent = tag.name;
          const count = document.createElement("span");
          count.className = "atlas-search__count";
          count.textContent = String(tag.post_count || 0);
          li.append(name, count);
          // pointerdown would blur the field first; the pick runs on click.
          li.addEventListener("mousedown", (e) => e.preventDefault());
          li.addEventListener("click", (e) => {
            // The pick removes this item; Leaflet then cannot see that the
            // click came from the legend and would clear the selection.
            e.stopPropagation();
            pick(i);
          });
          return li;
        }),
      );
      list.hidden = false;
      input.setAttribute("aria-expanded", "true");
      mark();
    };
    const setOpen = (on: boolean) => {
      box.classList.toggle("is-open", on);
      open.setAttribute("aria-expanded", String(on));
      if (on) input.focus();
      else {
        input.value = "";
        closeList();
      }
    };
    const pick = (i: number) => {
      const tag = results[i];
      if (!tag) return;
      setOpen(false);
      this.pickPlace(tag.id);
    };

    open.addEventListener("click", () => setOpen(!box.classList.contains("is-open")));
    input.addEventListener("input", update);
    input.addEventListener("keydown", (e) => {
      // Keys in the field are for the field: not for the map or the page.
      e.stopPropagation();
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (!results.length) return;
        e.preventDefault();
        const step = e.key === "ArrowDown" ? 1 : -1;
        active = (active + step + results.length) % results.length;
        mark();
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (active >= 0) pick(active);
      } else if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        open.focus();
      }
    });
    // A wheel or a drag on the list scrolls the list, not the map.
    this._L.DomEvent.disableScrollPropagation(box);
    return box;
  }

  /**
   * A search pick: the map flies to the place (a shape: it fits its bounds),
   * and the place opens its cloud as for a tap (the URL changes the same way).
   */
  pickPlace(tagId: number): boolean {
    const a = this._placeActivators.get(tagId);
    const tag = this._tagsById.get(tagId);
    if (!a || !tag) return false;
    const map = this._map;
    const animate = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    // A list page that attaches during the fly re-measures the map, which
    // fires `moveend`; the `maxBounds` check then pans and stops the fly. The
    // check is off for the fly and comes back at its end (`zoomend`), on a
    // drag, or after a timeout.
    const maxBounds = map.options?.maxBounds;
    if (animate && maxBounds && typeof map.setMaxBounds === "function") {
      map.setMaxBounds(null);
      let timer = 0;
      const back = () => {
        map.off("zoomend dragstart", back);
        clearTimeout(timer);
        if (!this._dead) map.setMaxBounds(maxBounds);
      };
      map.on("zoomend dragstart", back);
      timer = window.setTimeout(back, 2000);
    }
    if (a.bounds && typeof map.flyToBounds === "function") {
      map.flyToBounds(a.bounds, { padding: [40, 40], maxZoom: PICK_ZOOM, animate, duration: 0.8 });
    } else if (typeof map.flyTo === "function") {
      const zoom = Math.min(map.getMaxZoom(), Math.max(map.getZoom(), PICK_ZOOM));
      map.flyTo(a.latLng, zoom, { animate, duration: 0.8 });
    }
    if (this._activeKey !== a.key) this._select(tag, a.latLng, a.setActive, a.key, { fly: true });
    return true;
  }

  /** Query params carrying the active timeline scope, if any. */
  _scopeParams(): { year_from?: number; year_to?: number } {
    const vc = ViewContext.current();
    return vc.years ? { year_from: vc.years[0], year_to: vc.years[1] } : {};
  }

  /**
   * Rebuild the place layer from `_data`, keeping the current selection if that
   * place survived. Everything the old layer owned is dropped first, so no
   * handler is left holding a layer that has been removed from the map.
   */
  async _redrawPlaces(): Promise<void> {
    const keepTagId = this._activeTag?.id ?? null;
    this._activeSetActive = null;
    this._clearSelection();
    this._countryLayer?.clearLayers();
    this._markerLayer?.clearLayers();
    this._clusterLayer?.clearLayers();
    this._clusters = [];
    this._clustered.clear();
    this._labelLayer?.clearLayers();
    this._labels.clear();
    this._placeActivators.clear();
    this._tagsById.clear();
    if (this._data) this._buildIndexes(this._data);
    await this._drawLayers(this._L);
    if (this._dead) return;
    if (keepTagId != null && this._placeActivators.has(keepTagId)) {
      this._selectPlaceById(keepTagId, { pan: false });
    }
  }

  /** Remove the layers and the overlays. */
  destroy(): void {
    this._unmounted = true;
    this._unwatchRoute?.();
    this._unwatchRoute = null;
    this._map.off("zoomend viewreset", this._reposition);
    this._map.off("zoomend", this._recluster);
    this._map.off("zoomend moveend viewreset", this._relabel);
    this._peek.cancel();
    this._unlistenPeek?.();
    this._unlistenPeek = null;
    this._hint?.remove();
    this._legend?.remove();
    this._hint = this._legend = null;
  }


  /**
   * Whether to offer the "Hidden" legend filter: only to a viewer the backend
   * will actually mark hidden nodes for. A guest — and the owner with revelio
   * off — receives a payload with nothing hidden in it, where the toggle would
   * be a control that does nothing.
   */
  _canFilterHidden(): boolean {
    return !!getUser() && isRevelioOn();
  }

  /** Legend toggles hide/show a node type (tag/year/post) like the /tags page. */
  _wireToggles(): void {
    this._root.querySelectorAll<HTMLElement>(".atlas-toggle").forEach((btn) => {
      btn.addEventListener("click", () => {
        const type = btn.dataset.type ?? "";
        const turnOff = btn.getAttribute("aria-pressed") === "true";
        btn.setAttribute("aria-pressed", String(!turnOff));
        btn.classList.toggle("is-off", turnOff);
        if (turnOff) this._hiddenTypes.add(type);
        else this._hiddenTypes.delete(type);
        // "Hidden" is the one filter that changes the map itself and not just
        // the open cloud: a hidden place must lose its marker *and* stop
        // matching its boundary shape, which is the whole point — the country
        // falls back to an untagged outline, so the owner sees the map's real
        // guest shape. That means a redraw of the place layer, not a chip
        // refresh (the redraw re-opens the cloud on its way out).
        if (type === "concealed" && this._map && this._data) {
          this._redrawPlaces();
        } else {
          this._refreshCloud();
        }
      });
    });
  }

  /** True when the legend's "Hidden" filter is off and this node is owner-only. */
  _filteredOut(node: ConcealMarks): boolean {
    return this._hiddenTypes.has("concealed") && isConcealed(node);
  }

  /** Index the tag (marker) nodes; the graph payload no longer carries posts. */
  _buildIndexes(data: { tags?: AtlasTag[] }): void {
    (data.tags || []).forEach((t) => this._tagsById.set(t.id, t));
  }

  /**
   * Render geo-tags that name a region as GeoJSON polygon shapes (mirroring
   * /map) and the remaining geo-tags as proportional circle markers. A geo-tag
   * counts as a "shape" when its name matches a feature in one of the boundary
   * files: countries.geojson (admin-0), plus canada-provinces / us-states
   * (admin-1).
   *
   * Z-order is deliberate (insertion order into the shared overlay pane):
   *   1. Unmatched subdivisions — beneath the country and non-interactive, so a
   *      province/state with no tag never intercepts the click meant for its
   *      country (the whole country is covered by its subdivisions).
   *   2. Countries.
   *   3. Matched subdivisions — above the country and clickable, so a tagged
   *      province/state wins the click within its own borders.
   */
  async _drawLayers(L: LeafletRef): Promise<void> {
    // A timeline change can start a redraw while the opening pass is still
    // awaiting its boundary files. Both would then add to the same layers,
    // leaving the map holding two scopes at once — so only the newest pass draws.
    const seq = ++this._drawSeq;

    // Dropping a filtered-out place here is what reshapes the map: it takes its
    // marker with it and, because the boundary features match on this set, its
    // country shape reverts to a plain untagged outline.
    const geoTags = (this._data?.tags || []).filter(
      (t: AtlasTag): t is GeoTag =>
        typeof t.latitude === "number" &&
        typeof t.longitude === "number" &&
        !this._filteredOut(t),
    );

    // name (lowercased) → geo-tag, for matching against GeoJSON features.
    const geoTagByName: Record<string, GeoTag> = {};
    geoTags.forEach((t: GeoTag) => {
      geoTagByName[t.name.toLowerCase()] = t;
    });

    // Fetch + cache the boundary files in parallel. Each is independent and
    // non-fatal: a missing/failed file just drops that layer's shapes (geo-tags
    // still fall back to circle markers below).
    const fetchGeojson = async (cacheKey: GeojsonCacheKey, url: string) => {
      if (this[cacheKey]) return; // already cached (a prior failure retries)
      try {
        const resp = await fetch(url);
        this[cacheKey] = await resp.json();
      } catch {
        this[cacheKey] = null;
      }
    };
    await Promise.all([
      fetchGeojson("_geojson", COUNTRIES_GEOJSON),
      fetchGeojson("_caProvinces", CA_PROVINCES_GEOJSON),
      fetchGeojson("_usStates", US_STATES_GEOJSON),
    ]);
    if (this._dead || seq !== this._drawSeq) return;

    const shapeTagIds: Set<number> = new Set();
    const bounds: Array<[number, number]> = [];

    // Draw one boundary FeatureCollection, matching each feature to a geo-tag by
    // any of `nameProps` (lowercased). Matched features get the highlighted,
    // clickable style; unmatched ones a faint outline. Added to _countryLayer.
    //
    // opts.only: null → all features; true → only matched; false → only
    //   unmatched (used to split subdivisions across the country in z-order).
    // opts.interactive: false → decorative path that never intercepts clicks.
    // A tagged shape's name: a label-only marker at the tag's own point (the
    // place's centre; a bounding-box centre can be in the sea for a country
    // with far islands). It takes no taps.
    const addShapeLabel = (tag: GeoTag) => {
      const text = truncate(tag.name, LABEL_MAX);
      const w = this._measureLabel(text);
      const concealed = isConcealed(tag);
      const marker = L.marker([tag.latitude, tag.longitude], {
        icon: L.divIcon({
          className: "atlas-shape-label",
          html: String(html`<span class="atlas-shape-label__text${concealed ? " atlas-label--hidden" : ""}">${text}</span>`),
          iconSize: [0, 0],
        }),
        interactive: false,
        keyboard: false,
      }).addTo(this._labelLayer);
      this._labels.set(tag.id, {
        id: tag.id,
        latLng: marker.getLatLng(),
        marker,
        label: { dx: -w / 2, dy: -LABEL_H / 2, width: w, height: LABEL_H },
        dot: null,
        weight: tag.post_count || 0,
      });
    };

    const drawShapeLayer = (
      geojson: unknown,
      nameProps: string[],
      opts: { only?: boolean | null; interactive?: boolean } = {},
    ) => {
      const { only = null, interactive = true } = opts;
      const matchTag = (props: Record<string, unknown>): GeoTag | null => {
        for (const key of nameProps) {
          const v = props?.[key];
          if (v && geoTagByName[String(v).toLowerCase()]) {
            return geoTagByName[String(v).toLowerCase()];
          }
        }
        return null;
      };

      const baseStyle = (feature: LeafletRef) => {
        const props = feature.properties || {};
        const fill = getCountryColor(props.name || "");
        const tag = matchTag(props);
        // A hidden place keeps its fill (so it still reads as tagged) but takes
        // a dashed outline — the shape equivalent of the lock the rest of the
        // site puts on owner-only items.
        if (tag && isConcealed(tag)) {
          return {
            color: "#e05c00",
            weight: 1.5,
            opacity: 0.85,
            dashArray: "5 4",
            fillColor: fill,
            fillOpacity: 0.22,
          };
        }
        return tag
          ? {
              color: "#e05c00",
              weight: 1.5,
              opacity: 0.85,
              dashArray: null,
              fillColor: fill,
              fillOpacity: 0.4,
            }
          : {
              color: "#888",
              weight: 0.5,
              opacity: 0.3,
              fillColor: fill,
              fillOpacity: 0.08,
            };
      };

      L.geoJSON(geojson, {
        interactive,
        filter:
          only === null
            ? undefined
            : (feature: LeafletRef) => !!matchTag(feature.properties || {}) === only,
        style: baseStyle,
        onEachFeature: (feature: LeafletRef, layer: LeafletRef) => {
          const tag = matchTag(feature.properties || {});
          if (!tag) return;
          if (!shapeTagIds.has(tag.id)) addShapeLabel(tag);
          shapeTagIds.add(tag.id);
          bounds.push([tag.latitude, tag.longitude]);

          const setActive = (on: boolean) =>
            layer.setStyle(
              on
                ? { weight: 2.5, fillOpacity: 0.6, opacity: 1 }
                : baseStyle(feature),
            );

          // Centroid anchor for programmatic reselection (a click uses e.latlng;
          // returning from a post has no click point, so fall back to the tag's
          // own coordinates).
          // A tag can match more than one feature: the bounds take all of them.
          const prev = this._placeActivators.get(tag.id)?.bounds;
          const shapeBounds = partBounds(L, layer, L.latLng(tag.latitude, tag.longitude));
          this._placeActivators.set(tag.id, {
            latLng: L.latLng(tag.latitude, tag.longitude),
            setActive,
            key: "c" + tag.id,
            bounds: prev && shapeBounds ? prev.extend(shapeBounds) : (shapeBounds ?? prev),
          });

          layer.on("click", (e: LeafletRef) => {
            L.DomEvent.stop(e);
            // Anchor the cloud where the user actually clicked: a polygon's
            // bounding-box centre can sit far from the click (or outside the
            // shape entirely) for sprawling or concave countries.
            this._select(tag, e.latlng, setActive, "c" + tag.id);
          });
        },
      }).addTo(this._countryLayer);
    };

    // NB: subdivisions deliberately exclude the `admin` property from matching —
    // it is "Canada" / "United States of America" for every feature and would
    // false-match a country tag, lighting up every province/state at once.
    const SUBDIV_PROPS = ["name", "name_en"];
    const subdivLayers = [this._caProvinces, this._usStates].filter(Boolean);

    // 1) Untagged subdivisions beneath the country, non-interactive.
    for (const gj of subdivLayers) {
      drawShapeLayer(gj, SUBDIV_PROPS, { only: false, interactive: false });
    }
    // 2) Countries.
    if (this._geojson) {
      drawShapeLayer(this._geojson, [
        "name",
        "name_long",
        "admin",
        "brk_name",
        "formal_en",
      ]);
    }
    // 3) Tagged subdivisions above the country, clickable.
    for (const gj of subdivLayers) {
      drawShapeLayer(gj, SUBDIV_PROPS, { only: true });
    }

    // Circle markers for every geo-tag that isn't drawn as a country shape.
    geoTags.forEach((tag: GeoTag) => {
      if (shapeTagIds.has(tag.id)) return;
      const r = markerRadius(tag.post_count);
      const concealed = isConcealed(tag);
      const text = truncate(tag.name, LABEL_MAX);
      const w = this._measureLabel(text);
      // The marker is one pill: collapsed = the dot only; expanded = the dot
      // and the title, `[● Berlin]`. The label span draws the pill around the
      // dot. It expands when the label pass gives it room
      // (`atlas-marker--labelled`, _applyLabels), on hover or a long press
      // (`atlas-marker--peek`, atlasPeek.ts), and when the place is selected
      // and its cloud does not show yet (_applyLabels). A tap anywhere on the
      // pill selects the place.
      const hiddenLabel = concealed ? " atlas-label--hidden" : "";
      const icon = L.divIcon({
        className: "atlas-marker",
        html: String(html`<span class="atlas-marker__dot${concealed ? " atlas-marker__dot--hidden" : ""}" style="width:${r}px;height:${r}px;"></span><span class="atlas-marker__label${hiddenLabel}">${text}</span>`),
        iconSize: [r, r],
        iconAnchor: [r / 2, r / 2],
      });
      const marker = L.marker([tag.latitude, tag.longitude], { icon }).addTo(this._markerLayer);
      // The accessible name and the place id for the peek's touch input.
      const nameIcon = () => {
        const el = marker._icon as HTMLElement | null;
        if (!el) return;
        el.setAttribute("aria-label", concealedTitle(tag, tag.name));
        el.dataset.placeId = String(tag.id);
      };
      nameIcon();
      marker.on("add", nameIcon);
      this._labels.set(tag.id, {
        id: tag.id,
        latLng: marker.getLatLng(),
        marker,
        label: pillBox(r, w),
        dot: { dx: -r / 2, dy: -r / 2, width: r, height: r },
        weight: tag.post_count || 0,
      });

      const setActive = (on: boolean) =>
        marker._icon?.classList.toggle("atlas-marker--active", on);

      this._placeActivators.set(tag.id, {
        latLng: marker.getLatLng(),
        setActive,
        key: "m" + tag.id,
      });

      marker.on("click", (e: LeafletRef) => {
        L.DomEvent.stop(e); // don't let the map's click handler clear it
        this._select(tag, marker.getLatLng(), setActive, "m" + tag.id);
      });
      bounds.push([tag.latitude, tag.longitude]);
    });

    // Fit to the places once, on the opening draw. A timeline redraw keeps the
    // user's own pan and zoom — refitting on every handle drag would fling the
    // map around while they are reading it.
    if (bounds.length && !this._didFitBounds) {
      if (this._holdFit) this._heldFit = bounds;
      else {
        this._map.fitBounds(bounds, { padding: [40, 40], maxZoom: 6 });
        this._didFitBounds = true;
      }
    }

    this._updateHint(bounds.length);
    this._applyClusters();
    this._applyLabels();

    // If we arrived here by closing a post that was opened from the Atlas,
    // reselect its place and highlight the post chip.
    this._restoreFromPost();
  }

  /**
   * The idle hint doubles as the empty state: a timeline range can leave the map
   * with no places at all, which otherwise reads as a failed load.
   */
  /**
   * Hold the opening fit-to-places: the map is built off screen, in a box of
   * another size. `releaseFit` runs the held fit when the map is shown.
   */
  holdFit(): void {
    this._holdFit = true;
  }

  releaseFit(): void {
    if (!this._holdFit) return;
    this._holdFit = false;
    const bounds = this._heldFit;
    this._heldFit = null;
    if (bounds && !this._didFitBounds) {
      this._map.fitBounds(bounds, { padding: [40, 40], maxZoom: 6 });
      this._didFitBounds = true;
    }
    this._applyClusters();
    this._applyLabels();
  }

  /** Width of a label's text in px, measured once per text. */
  _measureLabel(text: string): number {
    let w = this._labelWidths.get(text);
    if (w === undefined) {
      if (!this._labelFont) {
        const fam = getComputedStyle(this._root).fontFamily || "sans-serif";
        this._labelFont = `600 11px ${fam}`;
      }
      w = labelWidth(text, this._labelFont);
      this._labelWidths.set(text, w);
    }
    return w;
  }

  /**
   * Only places inside `rect` (container px) count for the labels: the part of
   * the map that a window shows. `null` = the whole map.
   */
  setLabelBounds(rect: Box | null): void {
    const a = this._labelBounds;
    if (a === rect || (a && rect && a.left === rect.left && a.top === rect.top && a.width === rect.width && a.height === rect.height)) return;
    this._labelBounds = rect;
    this._applyLabels();
  }

  /**
   * Expand or collapse each place pill (atlasLabels.ts::declutter). The pass
   * measures the whole pill. While no cloud shows (it loads, or there is
   * none), the selected place goes first and is always expanded; the other
   * pills go around it. While a cloud shows, its centre chip is the expanded
   * form of the selected place: the chips are taken space, so the selected
   * pill stays collapsed under its chip and the other pills go around them.
   */
  _applyLabels(): void {
    if (this._dead || !this._labels.size) return;
    const map = this._map;
    const size = map.getSize();
    const view: Box = this._labelBounds ?? { left: 0, top: 0, width: size.x, height: size.y };
    const items: LabelItem[] = [];
    const all = [...this._labels.values()].filter((l) => !this._clustered.has(l.id));
    for (const c of this._clusters) all.push(c.label);
    for (const l of all) {
      const p = map.latLngToContainerPoint(l.latLng);
      items.push({ id: l.id, x: p.x, y: p.y, label: l.label, dot: l.dot, weight: l.weight });
    }
    const pinned = this._cloud ? null : (this._activeTag?.id ?? null);
    const on = declutter(items, view, this._cloudBoxes(), pinned);
    for (const l of all) {
      l.marker._icon?.classList.toggle("atlas-marker--labelled", on.has(l.id));
    }
  }

  /**
   * Merge the place dots that overlap at this zoom into cluster dots
   * (atlasLabels.ts::clusterDots). It runs on `zoomend`, not on `moveend`: a
   * pan does not change the distance between two dots. At the maximum zoom no
   * cluster forms. The open place and a window's own place are never inside a
   * cluster. A cluster marker sits at its largest place and shows the place
   * count; its size follows the sum of the post counts (`markerRadius`).
   */
  _applyClusters(): void {
    if (!this._markerLayer || !this._clusterLayer || this._dead) return;
    const map = this._map;
    const L = this._L;
    const zoom = map.getZoom();
    const pinnedSlug = this._windowSlug;
    const groups: number[][] = [];
    if (zoom < map.getMaxZoom()) {
      const items: DotItem[] = [];
      for (const l of this._labels.values()) {
        if (!l.dot) continue;
        const tag = this._tagsById.get(l.id);
        const p = map.project(l.latLng, zoom);
        items.push({
          id: l.id,
          x: p.x,
          y: p.y,
          r: l.dot.width / 2,
          weight: l.weight,
          pinned: l.id === this._activeTag?.id || (!!pinnedSlug && tag?.slug === pinnedSlug),
        });
      }
      groups.push(...clusterDots(items));
    }

    const next: Set<number> = new Set();
    for (const g of groups) for (const id of g) next.add(id);
    // The places that leave a cluster come back on the map; the new members go off it.
    for (const id of this._clustered) {
      if (!next.has(id)) this._labels.get(id)?.marker.addTo(this._markerLayer);
    }
    for (const id of next) {
      if (!this._clustered.has(id)) this._markerLayer.removeLayer(this._labels.get(id)?.marker);
    }
    this._clustered = next;

    this._clusterLayer.clearLayers();
    this._clusters = groups.map((ids, i) => {
      const lead = this._labels.get(ids[0]!)!;
      const leadTag = this._tagsById.get(lead.id);
      const leadName = leadTag?.name ?? "";
      let sum = 0;
      for (const id of ids) sum += this._labels.get(id)?.weight ?? 0;
      const r = markerRadius(sum);
      const text = `${truncate(leadName, LABEL_MAX)} +${ids.length - 1}`;
      const w = this._measureLabel(text);
      const hiddenLabel = leadTag && isConcealed(leadTag) ? " atlas-label--hidden" : "";
      const icon = L.divIcon({
        className: "atlas-marker atlas-cluster",
        html: String(html`<span class="atlas-marker__dot atlas-cluster__dot" style="width:${r}px;height:${r}px;">${ids.length}</span><span class="atlas-marker__label${hiddenLabel}">${text}</span>`),
        iconSize: [r, r],
        iconAnchor: [r / 2, r / 2],
      });
      const marker = L.marker(lead.latLng, { icon }).addTo(this._clusterLayer);
      const nameIcon = () => {
        const el = marker._icon as HTMLElement | null;
        if (!el) return;
        el.setAttribute("aria-label", `${ids.length} places: ${leadTag ? concealedTitle(leadTag, leadName) : leadName} and ${ids.length - 1} more`);
        el.dataset.clusterSize = String(ids.length);
      };
      nameIcon();
      marker.on("add", nameIcon);
      // A tap fits the cluster's places. It is no place tap: the selection stays.
      marker.on("click", (e: LeafletRef) => {
        L.DomEvent.stop(e);
        const pts = ids.map((id) => this._labels.get(id)!.latLng);
        map.fitBounds(L.latLngBounds(pts), { padding: [60, 60], maxZoom: map.getMaxZoom() });
      });
      return {
        ids,
        marker,
        label: {
          id: -(i + 1),
          latLng: lead.latLng,
          marker,
          label: pillBox(r, w),
          dot: { dx: -r / 2, dy: -r / 2, width: r, height: r },
          weight: sum,
        },
      };
    });
  }

  /** Expand or collapse the pill of place `id` for a peek. A peek holds the map still. */
  _setPeek(id: number, on: boolean): void {
    const icon = this._labels.get(id)?.marker._icon as HTMLElement | null | undefined;
    icon?.classList.toggle("atlas-marker--peek", on);
    if (!on && icon) this._clearLift(icon);
    const drag = this._map.dragging;
    if (on && drag?.enabled()) {
      drag.disable();
      this._peekHeldDrag = true;
    }
  }

  /**
   * Show the peek pill of place `id` above the finger at client px `x`, `y`
   * (atlasPeek.ts::liftPill). The dot stays at its place. The pill moves with
   * the CSS variables `--atlas-lift-x` and `--atlas-lift-y` (atlas.css).
   */
  _liftPeek(id: number, x: number, y: number): void {
    const icon = this._labels.get(id)?.marker._icon as HTMLElement | null | undefined;
    const label = icon?.querySelector<HTMLElement>(".atlas-marker__label");
    if (!icon || !label) return;
    this._clearLift(icon);
    const p = label.getBoundingClientRect();
    const d = icon.getBoundingClientRect();
    const b = this._map.getContainer().getBoundingClientRect();
    const { dx, dy } = liftPill(
      { left: p.left, top: p.top, width: p.width, height: p.height },
      d.left + d.width / 2,
      y,
      { left: b.left, top: b.top, right: b.right, bottom: b.bottom },
    );
    icon.classList.add("atlas-marker--lift");
    label.style.setProperty("--atlas-lift-r", `${d.width}px`);
    label.style.setProperty("--atlas-lift-x", `${Math.round(dx)}px`);
    label.style.setProperty("--atlas-lift-y", `${Math.round(dy)}px`);
  }

  /**
   * The finger lifts: the peek pill moves back to its dot, still expanded.
   * `atlas-marker--drop` keeps the dot in the pill during the move. Under
   * `prefers-reduced-motion: reduce` the move is instant (decision 11).
   */
  _dropPeek(id: number): void {
    const icon = this._labels.get(id)?.marker._icon as HTMLElement | null | undefined;
    const label = icon?.querySelector<HTMLElement>(".atlas-marker__label");
    if (!icon || !label || !icon.classList.contains("atlas-marker--lift")) return;
    const animate = !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    icon.classList.remove("atlas-marker--lift");
    label.style.removeProperty("--atlas-lift-x");
    label.style.removeProperty("--atlas-lift-y");
    if (!animate) return;
    icon.classList.add("atlas-marker--drop");
    const done = () => icon.classList.remove("atlas-marker--drop");
    label.addEventListener("transitionend", done, { once: true });
    setTimeout(done, PEEK_DROP_MS + 100);
  }

  /** Put the peek pill of `icon` back at its dot at once. */
  _clearLift(icon: HTMLElement): void {
    icon.classList.remove("atlas-marker--lift", "atlas-marker--drop");
    const label = icon.querySelector<HTMLElement>(".atlas-marker__label");
    label?.style.removeProperty("--atlas-lift-x");
    label?.style.removeProperty("--atlas-lift-y");
    label?.style.removeProperty("--atlas-lift-r");
  }

  /** Enable the map drag that a peek disabled. */
  _releasePeekDrag(): void {
    if (!this._peekHeldDrag) return;
    this._peekHeldDrag = false;
    if (!this._dead) this._map.dragging?.enable();
  }

  /**
   * Touch input for the peek. A long press on a place pill expands it and does
   * not open its cloud. A window (the sheet widget) shows no peek:
   * all its taps open the full map.
   */
  _listenPeek(): () => void {
    const root = this._root;
    const peek = this._peek;
    const down = (e: PointerEvent) => {
      const el = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>(".atlas-marker[data-place-id]") : null;
      if (!el || e.pointerType === "mouse" || !e.isPrimary || root.dataset.atlasOcean === "window") {
        peek.cancel();
        return;
      }
      peek.down(Number(el.dataset.placeId), e.pointerId, e.clientX, e.clientY);
    };
    const move = (e: PointerEvent) => peek.move(e.pointerId, e.clientX, e.clientY);
    const up = (e: PointerEvent) => {
      peek.up(e.pointerId);
      // The release frees the map; the peek stays a moment (PEEK_HOLD).
      this._releasePeekDrag();
    };
    // Before Leaflet's marker click: a peek press is no tap.
    const click = (e: MouseEvent) => {
      if (!peek.consumeClick()) return;
      e.stopPropagation();
      e.preventDefault();
    };
    // No system menu or callout on a long press on a marker.
    const menu = (e: Event) => {
      if (e.target instanceof HTMLElement && e.target.closest(".atlas-marker")) e.preventDefault();
    };
    const opts = { capture: true, passive: true };
    root.addEventListener("pointerdown", down, opts);
    root.addEventListener("pointermove", move, opts);
    root.addEventListener("pointerup", up, opts);
    root.addEventListener("pointercancel", up, opts);
    root.addEventListener("click", click, true);
    root.addEventListener("contextmenu", menu);
    return () => {
      root.removeEventListener("pointerdown", down, opts);
      root.removeEventListener("pointermove", move, opts);
      root.removeEventListener("pointerup", up, opts);
      root.removeEventListener("pointercancel", up, opts);
      root.removeEventListener("click", click, true);
      root.removeEventListener("contextmenu", menu);
    };
  }

  /** The open cloud's chip boxes in container px. */
  _cloudBoxes(): Box[] {
    const cloud = this._cloud;
    if (!cloud) return [];
    const anchor = this._map.latLngToContainerPoint(cloud.anchorLatLng);
    const out: Box[] = [];
    for (const [key, [w, h]] of cloud.chipSize) {
      const pos = cloud.nodePos.get(key);
      if (!pos) continue;
      out.push({ left: anchor.x + pos.dx - w / 2, top: anchor.y + pos.dy - h / 2, width: w, height: h });
    }
    return out;
  }

  _updateHint(placeCount: number): void {
    const hint = this.$("#atlas-hint");
    if (!hint) return;
    hint.textContent = placeCount
      ? "Click a place to reveal its tags & posts"
      : "No places in this timeline range";
    hint.classList.toggle("atlas-hint--empty", !placeCount);
    hint.classList.remove("is-hidden");
  }

  // ── Selection → on-map cloud ────────────────────────────────────────────────

  /**
   * Activate a place: highlight it, spawn its cloud. `setActive(bool)` toggles
   * the source's own highlight (marker class or polygon style); `key` is a
   * stable id identifying the place.
   *
   * The first click reveals the place's connections (its cloud, everything
   * lit). Clicking the place again re-anchors its cloud to the new click point
   * and redraws it as a fresh overview — handy for country shapes, where a
   * second click elsewhere in the shape recentres the cloud there. The place
   * itself never navigates; only its centre title chip opens the tag page
   * (see the centre marker handler in _spawnCloud). Empty-map clicks dismiss.
   */
  _select(
    tag: AtlasTag,
    anchorLatLng: LeafletRef,
    setActive: (on: boolean) => void,
    key: string,
    opts: SelectOptions = {},
  ): Promise<void> | undefined {
    if (this._activeKey === key) {
      // Re-clicking the active place recentres its already-loaded cloud on the
      // new click point (redraw from the new centre) instead of opening its tag
      // page or re-fetching.
      this._activeAnchor = anchorLatLng;
      if (this._cloudData) {
        this._clearCloud();
        this._spawnCloud(tag, anchorLatLng, this._cloudData);
      }
      if (typeof this._map.panInside === "function") {
        this._map.panInside(anchorLatLng, { padding: [220, 220] });
      }
      return;
    }
    this._clearCloud();
    this._activeSetActive?.(false);

    this._activeKey = key;
    this._activeTag = tag;
    this._activeAnchor = anchorLatLng;
    this._activeLimit = opts.maxRings != null ? { maxRings: opts.maxRings, bounds: opts.bounds ?? null } : null;

    // The open place leaves its cluster (its marker comes back) before it is marked active.
    if (this._clustered.has(tag.id)) this._reclusterNow();
    setActive(true);
    this._activeSetActive = setActive;
    // Until its cloud shows, the selected pill is expanded and goes first in the label pass.
    this._applyLabels();
    if (opts.pan !== false) this._onSelect?.(tag);

    this.$("#atlas-hint")?.classList.add("is-hidden");

    const spawned = this._loadAndSpawnCloud(tag, anchorLatLng, opts);

    // Nudge the place into view if its cloud would spill off an edge. Skipped
    // when the selection is being restored rather than made (`pan: false`, from
    // a timeline redraw), where moving the map under the user is unwelcome.
    if (opts.pan !== false && !opts.fly && typeof this._map.panInside === "function") {
      this._map.panInside(anchorLatLng, { padding: [220, 220] });
    }
    return spawned;
  }

  /**
   * Fetch the place's cloud payload (10 recent posts + 10 popular co-tags,
   * year-scoped to the active timeline range) and spawn it. Results are cached
   * per place+year, and a monotonic request token drops the response if the user
   * has since selected a different place. `opts.focusPostSlug` focuses a post
   * chip once the cloud is built (used when returning from an opened post).
   */
  async _loadAndSpawnCloud(tag: AtlasTag, anchorLatLng: LeafletRef, opts: SelectOptions = {}): Promise<void> {
    const vc = ViewContext.current();
    const yearParams = vc.years ? { year_from: vc.years[0], year_to: vc.years[1] } : {};
    const cacheKey = tag.id + "|" + (vc.years ? vc.years.join("-") : "");

    const spawnFrom = (data: CloudData) => {
      // Ignore a stale response: the user moved on to another place meanwhile.
      if (this._dead || this._activeTag !== tag || this._activeKey == null) return;
      this._cloudData = data;
      this._clearCloud();
      this._spawnCloud(tag, anchorLatLng, data);
      if (opts.focusPostSlug) this._focusPostBySlug(opts.focusPostSlug);
    };

    const cached = this._cloudCache.get(cacheKey);
    if (cached) {
      spawnFrom(cached);
      return;
    }

    const token = ++this._cloudReq;
    try {
      const data = await getTagCloud(tag.id, yearParams);
      this._cloudCache.set(cacheKey, data);
      if (token !== this._cloudReq) return; // superseded by a newer selection
      spawnFrom(data);
    } catch {
      if (token === this._cloudReq && this._activeTag === tag) {
        this._clearCloud();
        this._cloudData = null;
      }
    }
  }

  /** Focus a post chip in the open cloud by its slug, if it's among the loaded posts. */
  _focusPostBySlug(slug: string): void {
    if (!this._cloud || !this._cloudData) return;
    const post = (this._cloudData.posts || []).find((p) => p.slug === slug);
    if (!post) return;
    const key = "p" + post.id;
    if (!this._cloud.nodePos.has(key)) return;
    this._cloud.focusKey = key;
    this._applyCloudFocus();
    this._panToCloudNode(key);
  }

  /** Rebuild the active cloud in place (e.g. after a legend filter change). */
  _refreshCloud(): void {
    if (!this._activeTag || !this._activeAnchor || !this._cloudData) return;
    this._clearCloud();
    this._spawnCloud(this._activeTag, this._activeAnchor, this._cloudData);
  }

  /** Node-type bucket used for colouring + the legend filters. */
  _kindOf(tag: { kind?: string; latitude?: number; longitude?: number }): string {
    return tagKind(tag); // year / geo / tag — shared with the pills + tags graph
  }

  /**
   * Build the on-map cloud from a place's fetched payload (`cloudData`): chips
   * for its ≤10 popular co-tags and ≤10 recent posts, wired together with the
   * membership + hierarchy edges that payload carries. The clicked tag sits at
   * the centre (the marker / polygon itself); everything else fans out on rings
   * around it. Legend-hidden node types are dropped.
   */
  _spawnCloud(tag: AtlasTag, anchorLatLng: LeafletRef, cloudData: CloudData | null): void {
    const L = this._L;
    if (!cloudData) return;
    const hidden = this._hiddenTypes;
    const centerKey = "t" + tag.id;

    // Satellite tag chips (the popular co-tags; the centre is excluded by the
    // backend). The "Place" toggle hides geo chips here (via _hiddenTypes) while
    // leaving the map markers — and the selected place's own centre chip — untouched.
    const tagSats: CloudNode[] = [];
    (cloudData.tags || []).forEach((t: CloudData["tags"][number] & ConcealMarks) => {
      if (t.id === tag.id) return;
      const kind = this._kindOf(t);
      if (hidden.has(kind) || this._filteredOut(t)) return;
      tagSats.push({
        key: "t" + t.id,
        kind,
        label: t.name,
        href: `/tags/${t.slug}`,
        max: 26,
        concealed: isConcealed(t),
        title: concealedTitle(t, t.name),
      });
    });

    const postSats: CloudNode[] = [];
    if (!hidden.has("post")) {
      (cloudData.posts || []).forEach((p: CloudData["posts"][number] & ConcealMarks) => {
        if (this._filteredOut(p)) return;
        postSats.push({
          key: "p" + p.id,
          kind: "post",
          label: p.title || p.slug,
          href: `/posts/${p.slug}`,
          max: 24,
          concealed: isConcealed(p),
          title: concealedTitle(p, p.title || p.slug),
          // Media posts reveal a thumbnail when their place is selected. The
          // server hands back a ?thumb=128 URL (atlasThumbURL), which for a
          // video resolves to a square crop of its poster frame.
          thumb: p.media_url || null,
        });
      });
    }

    // Order: places (inner, next to the centre) → other tags → posts (outer).
    const places = tagSats.filter((n) => n.kind === "geo");
    const otherTags = tagSats.filter((n) => n.kind !== "geo");
    const ordered = [...places, ...otherTags, ...postSats];

    const limit = this._activeLimit;
    const placed = ringLayout(ordered.length || 1, { maxRings: limit?.maxRings });
    // A window's cloud: the chips past the last ring are not drawn.
    ordered.length = Math.min(ordered.length, placed.length);
    const nodePos: Map<string, Offset> = new Map([[centerKey, { dx: 0, dy: 0 }]]);
    ordered.forEach((n, i) => nodePos.set(n.key, placed[i]));

    const anchorPt = this._map.latLngToContainerPoint(anchorLatLng);
    const llOf = (pos: Offset) =>
      this._map.containerPointToLatLng(anchorPt.add([pos.dx, pos.dy]));

    // Edges first so they render beneath the chips. We also record adjacency so
    // a chip click can light up its connections (see _expandCloudFocus).
    const edges: CloudEdge[] = [];
    const cloudNeighbors: Map<string, Set<string>> = new Map();
    const link = (a: string, b: string) => {
      let set = cloudNeighbors.get(a);
      if (!set) cloudNeighbors.set(a, (set = new Set()));
      set.add(b);
    };
    const addEdge = (a: string, b: string, kind: "hier" | "memb") => {
      const posA = nodePos.get(a);
      const posB = nodePos.get(b);
      if (!posA || !posB) return;
      link(a, b);
      link(b, a);
      const baseOpacity = kind === "hier" ? 0.65 : 0.45;
      const style =
        kind === "hier"
          ? { color: "#1f9e8e", weight: 1.8, opacity: baseOpacity }
          : { color: "#8a93a6", weight: 1.6, opacity: baseOpacity, dashArray: "3 4" };
      const line = L.polyline([llOf(posA), llOf(posB)], {
        ...style,
        className: "atlas-link",
        interactive: false,
      });
      this._cloudLines.addLayer(line);
      edges.push({ a, b, line, baseOpacity });
    };
    (cloudData.hierarchyEdges || []).forEach((e) =>
      addEdge("t" + e.parent, "t" + e.child, "hier"),
    );
    (cloudData.membershipEdges || []).forEach((e) =>
      addEdge("p" + e.post, "t" + e.tag, "memb"),
    );

    const sats = ordered.map((node, i) => {
      const ll = llOf(placed[i]);
      // Media posts lead with a thumbnail tucked into the chip; the modifier
      // class lets the CSS reshape the pill around it.
      const thumbUrl = node.thumb && safeUrl(node.thumb);
      const thumbHtml =
        thumbUrl && thumbUrl !== "#"
          ? html`<img class="atlas-node__thumb" src="${thumbUrl}" alt="" loading="lazy" decoding="async" />`
          : "";
      const thumbClass = thumbHtml ? " atlas-node--has-thumb" : "";
      // Owner-only chips carry the site-wide lock plus a dashed ring, so a cloud
      // read with revelio on shows which of its nodes a guest would not get.
      const hiddenClass = node.concealed ? " atlas-node--hidden" : "";
      const lockHtml = node.concealed ? raw(LOCK_SVG) : "";
      const icon = L.divIcon({
        className: "atlas-node-wrap",
        // Leaflet tests for a primitive string, so the markup is unwrapped here.
        html: String(html`<span class="atlas-node atlas-node--${node.kind}${thumbClass}${hiddenClass}" style="animation-delay:${i * 16}ms" title="${node.title || node.label}">${thumbHtml}${lockHtml}${truncate(node.label, node.max)}</span>`),
        iconSize: [0, 0],
      });
      const marker = L.marker(ll, { icon, keyboard: false, riseOnHover: true });
      marker.on("click", (e: LeafletRef) => {
        L.DomEvent.stop(e);
        this._focusCloudNode(node.key, node.href);
      });
      this._cloudMarkers.addLayer(marker);
      return { key: node.key, marker };
    });

    // The selected place's title sits on its own dot at the centre, so the active
    // node reads as a chip like the rest of the cloud instead of a bare marker.
    // It's pinned to the anchor latlng, so it stays put across zoom without
    // needing repositioning, and is the sole click target that opens the tag page.
    const centerKind = this._kindOf(tag);
    const centerConcealed = isConcealed(tag);
    const centerIcon = L.divIcon({
      className: "atlas-node-wrap",
      html: String(html`<span class="atlas-node atlas-node--${centerKind} atlas-node--center${centerConcealed ? " atlas-node--hidden" : ""}" title="${concealedTitle(tag, tag.name)}">${centerConcealed ? raw(LOCK_SVG) : ""}${truncate(tag.name, 30)}</span>`),
      iconSize: [0, 0],
    });
    const centerMarker = L.marker(anchorLatLng, {
      icon: centerIcon,
      keyboard: false,
      riseOnHover: true,
    });
    // The centre title chip is the only way to open the place's tag page —
    // clicking the place's shape/marker recentres the cloud instead. It follows
    // the same two-click model as the satellite chips: the first click focuses
    // it (lighting its connections), a second click on the focused centre opens
    // the tag page.
    centerMarker.on("click", (e: LeafletRef) => {
      L.DomEvent.stop(e);
      this._focusCloudNode(centerKey, `/tags/${tag.slug}`);
    });
    this._cloudMarkers.addLayer(centerMarker);

    // Measure each chip once (offsetWidth does not include the open
    // animation's transform), for the label pass.
    const chipSize: Map<string, [number, number]> = new Map();
    const measure = (key: string, marker: LeafletRef) => {
      const el = marker._icon?.firstElementChild as HTMLElement | null | undefined;
      if (el) chipSize.set(key, [el.offsetWidth, el.offsetHeight]);
    };
    sats.forEach((s) => measure(s.key, s.marker));
    measure(centerKey, centerMarker);

    // The rings do not know the chip widths. Move the chips off the centre's
    // row and apart, then move the markers and the links to match.
    const centerSize = chipSize.get(centerKey);
    if (centerSize) {
      const spread = spreadChips(
        sats.map((s) => nodePos.get(s.key) ?? { dx: 0, dy: 0 }),
        sats.map((s) => chipSize.get(s.key)),
        centerSize,
      );
      sats.forEach((s, i) => {
        nodePos.set(s.key, spread[i]);
        s.marker.setLatLng(llOf(spread[i]));
      });
      for (const e of edges) {
        const a = nodePos.get(e.a);
        const b = nodePos.get(e.b);
        if (a && b) e.line.setLatLngs([llOf(a), llOf(b)]);
      }
    }

    // A window's cloud: a chip that the window edge cuts is not drawn, nor
    // are its links.
    const bounds = limit?.bounds;
    if (bounds) {
      const out = new Set<string>();
      for (const s of sats) {
        const pos = nodePos.get(s.key);
        const size = chipSize.get(s.key);
        if (!pos || !size) continue;
        if (!boxInside(chipBox(pos.dx, pos.dy, size), bounds)) out.add(s.key);
      }
      if (out.size) {
        for (let i = sats.length - 1; i >= 0; i--) {
          if (!out.has(sats[i].key)) continue;
          this._cloudMarkers.removeLayer(sats[i].marker);
          sats.splice(i, 1);
        }
        for (let i = edges.length - 1; i >= 0; i--) {
          if (!out.has(edges[i].a) && !out.has(edges[i].b)) continue;
          this._cloudLines.removeLayer(edges[i].line);
          edges.splice(i, 1);
        }
        for (const key of out) {
          nodePos.delete(key);
          chipSize.delete(key);
          cloudNeighbors.delete(key);
        }
        for (const set of cloudNeighbors.values()) for (const key of out) set.delete(key);
      }
    }

    this._cloud = {
      anchorLatLng,
      nodePos,
      sats,
      edges,
      cloudNeighbors,
      centerKey,
      centerMarker,
      focusKey: null,
      chipSize,
    };
    this._applyLabels();

    // Open the cloud as a full overview — every chip the place touches is lit.
    // Dimming only kicks in once the user focuses a specific chip.
    this._applyCloudFocus();
  }

  /**
   * Chip click — two-click model matching the /tags graph: the first click on a
   * chip highlights its connections (dimming the rest), a second click on the
   * same chip opens it. Clicking a different chip moves the highlight.
   */
  _focusCloudNode(key: string, href: string): void {
    if (!this._cloud) return;
    if (this._cloud.focusKey === key) {
      // Opening a post: leave a marker so closing it returns to the Atlas with
      // this place reselected and the post chip highlighted (consumed in
      // PostContent.onClose → handed back via `atlasReturn`).
      if (key[0] === "p" && this._activeTag) {
        try {
          sessionStorage.setItem(
            "atlasOpenContext",
            JSON.stringify({ placeTagId: this._activeTag.id }),
          );
        } catch { /* ignore */ }
      }
      navigate(href);
      return;
    }
    this._cloud.focusKey = key;
    this._applyCloudFocus();
  }

  /**
   * Activate a place by its tag id (programmatic equivalent of a map click).
   * `opts` is forwarded to _select (e.g. focusPostSlug for post returns).
   */
  _selectPlaceById(tagId: number, opts: SelectOptions = {}): boolean {
    const a = this._placeActivators.get(tagId);
    const tag = this._tagsById.get(tagId);
    if (!a || !tag) return false;
    this._select(tag, a.latLng, a.setActive, a.key, opts);
    return true;
  }

  /**
   * Consume an `atlasReturn` handoff (left by closing a post opened here):
   * reselect the place that was active when the post opened (carried as
   * `placeTagId`) and focus the post's chip once its cloud loads. Without global
   * post data there's no fallback — if the place is gone, we simply don't restore.
   */
  _restoreFromPost(): void {
    let ctx: { postSlug?: string; placeTagId?: number } | null = null;
    try {
      const raw = sessionStorage.getItem("atlasReturn");
      if (!raw) return;
      sessionStorage.removeItem("atlasReturn");
      ctx = JSON.parse(raw);
    } catch { return; }
    if (!ctx || !ctx.postSlug || ctx.placeTagId == null) return;

    this._selectPlaceById(ctx.placeTagId, { focusPostSlug: ctx.postSlug });
  }

  /** Nudge the map so a cloud chip (or the anchor) sits comfortably in view. */
  _panToCloudNode(key: string): void {
    if (!this._cloud || typeof this._map.panInside !== "function") return;
    const sat = this._cloud.sats.find((s) => s.key === key);
    const ll = sat ? sat.marker.getLatLng() : this._cloud.anchorLatLng;
    if (ll) this._map.panInside(ll, { padding: [120, 120] });
  }

  /**
   * The highlighted set for a focused chip. A post lights its direct tags; a tag
   * lights its neighbours and then a second hop through each adjacent post to the
   * other tags sharing it (those get a distinct dashed ring) — the same "two
   * joints through a shared post" reveal the /tags graph uses.
   */
  _expandCloudFocus(
    nb: Map<string, Set<string>>,
    seedKey: string,
  ): { focus: Set<string>; related: Set<string> } {
    const focus = new Set([seedKey]);
    const related: Set<string> = new Set();
    const seedIsTag = seedKey[0] === "t";
    const neighbors = nb.get(seedKey);
    if (neighbors) {
      for (const n of neighbors) {
        focus.add(n);
        if (!seedIsTag || n[0] !== "p") continue;
        const postNbrs = nb.get(n);
        if (!postNbrs) continue;
        for (const t of postNbrs) {
          if (t === seedKey) continue;
          focus.add(t);
          related.add(t);
        }
      }
    }
    return { focus, related };
  }

  /**
   * Apply the current cloud focus to chip + connector styling. The centre place
   * is the cloud's subject, so with no satellite chip focused — the initial
   * overview, or after returning focus to the centre — the whole cloud stays
   * lit, showing everything the place touches. Dimming (and the dashed "related"
   * ring) engages only once a satellite chip is focused, narrowing to that
   * chip's direct + tag→post→tag connections.
   */
  _applyCloudFocus(): void {
    if (!this._cloud) return;
    const { sats, edges, focusKey, centerKey, centerMarker, cloudNeighbors } = this._cloud;
    // Focusing the centre re-shows the full overview — every chip lit, exactly
    // as the cloud first opened. The centre is the cloud's subject, so
    // "selecting" it means lighting everything it touches rather than narrowing
    // to a single chip's connections.
    const data =
      focusKey && focusKey !== centerKey
        ? this._expandCloudFocus(cloudNeighbors, focusKey)
        : null;
    const focus = data && data.focus;
    const related = data && data.related;

    for (const s of sats) {
      const el = s.marker._icon?.firstElementChild;
      if (!el) continue;
      const inFocus = !focus || focus.has(s.key);
      el.classList.toggle("atlas-node--dim", !inFocus);
      el.classList.toggle("atlas-node--sel", focusKey === s.key);
      el.classList.toggle(
        "atlas-node--related",
        !!(related && related.has(s.key) && focusKey && focusKey !== s.key),
      );
    }

    // The centre place is the cloud's subject. In the overview (no chip focused)
    // it stays the bold, lit anchor; when it is itself focused it keeps that
    // selected look. Once a *different* chip is focused the centre is no longer
    // the active selection, but every cloud node is a connection of the place,
    // so it must stay visible — it only sheds its filled accent for a plain
    // outline (never dimmed) to show it's no longer selected.
    const centerEl = centerMarker?._icon?.firstElementChild;
    if (centerEl) {
      centerEl.classList.toggle(
        "atlas-node--center-blur",
        !!focusKey && focusKey !== centerKey,
      );
    }

    for (const e of edges) {
      const lit = !focus || (focus.has(e.a) && focus.has(e.b));
      e.line.setStyle({ opacity: lit ? e.baseOpacity : e.baseOpacity * 0.12 });
    }
  }

  _repositionCloud(): void {
    if (!this._cloud || !this._map) return;
    const { anchorLatLng, nodePos, sats, edges } = this._cloud;
    const anchorPt = this._map.latLngToContainerPoint(anchorLatLng);
    // Pass the offset as an [x, y] array — Leaflet's Point.add() doesn't
    // understand a {dx, dy} object and would yield NaN coordinates, flinging
    // the whole cloud across the map on the first zoom.
    const llOf = (key: string) => {
      const pos = nodePos.get(key);
      return pos ? this._map.containerPointToLatLng(anchorPt.add([pos.dx, pos.dy])) : null;
    };
    sats.forEach((s) => {
      const ll = llOf(s.key);
      if (ll) s.marker.setLatLng(ll);
    });
    edges.forEach((e) => {
      const a = llOf(e.a);
      const b = llOf(e.b);
      if (a && b) e.line.setLatLngs([a, b]);
    });
  }

  _clearCloud(): void {
    this._cloudMarkers?.clearLayers();
    this._cloudLines?.clearLayers();
    const had = !!this._cloud;
    this._cloud = null;
    if (had) this._applyLabels();
  }

  _clearSelection(): void {
    const had = !!this._activeTag;
    this._clearCloud();
    this._cloudData = null;
    this._cloudReq++; // invalidate any in-flight cloud fetch for the cleared place
    this._activeSetActive?.(false);
    this._activeSetActive = null;
    this._activeKey = null;
    this._activeTag = null;
    this._activeAnchor = null;
    this._activeLimit = null;
    this.$("#atlas-hint")?.classList.remove("is-hidden");
    // The place that was open can join a cluster again.
    if (had) this._reclusterNow();
  }
}
