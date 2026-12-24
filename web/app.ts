/**
 * The page. It reads the static files the pipeline published next to it and
 * nothing else: no API, no third party, no cookies. The place being looked at
 * lives in the URL fragment, which browsers do not send to servers.
 */
import { searchAddresses, type AddressMatch, type AddressSource, type ShardFile, type StreetsFile } from "../src/core/address.js";
import { daysBetween, formatDate, formatPacificDateTime, isRecent, pacificDate, relativeDays } from "../src/core/dates.js";
import { bboxAround, bboxIntersects, distanceMetres, formatDistance, inCityBox } from "../src/core/geo.js";
import { CITY_LINKS, GUIDANCE, GUIDANCE_CHECKED, facts, headline, say, voteLine } from "../src/core/summary.js";
import { CATEGORIES, UNPLACED_SLUG, categoryOf, slugify, type AnyRecord, type AreaFile, type Category, type CouncilStage, type DataIndex } from "../src/core/types.js";
import type { MapHandle } from "./map.js";

declare const __VERSION__: string;

// ---- small helpers ---------------------------------------------------------

type Child = Node | string | null | false;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Record<string, string | boolean> = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attrs)) {
    if (value === false) continue;
    if (name === "class") node.className = String(value);
    else node.setAttribute(name, value === true ? "" : value);
  }
  for (const child of children) if (child !== null && child !== false) node.append(child);
  return node;
}

// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters -- the caller says which element the id names
function need<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`The page is missing #${id}.`);
  return node as T;
}

/** A link that leaves the site: no referrer, no opener. */
function external(url: string, label: string): HTMLAnchorElement {
  return h("a", { href: url, rel: "noopener noreferrer" }, label);
}

const CATEGORY_LABEL: Record<Category, string> = {
  new: "New building permit",
  demolition: "Demolition permit",
  alteration: "Alteration permit",
  "other-permit": "Other permit",
  council: "Council zoning vote",
  housing: "Non-market housing",
};
const CATEGORY_PLURAL: Record<Category, string> = {
  new: "New building permits",
  demolition: "Demolition permits",
  alteration: "Addition and alteration permits",
  "other-permit": "Other permits (salvage, temporary)",
  council: "Council zoning votes",
  housing: "Unfinished non-market housing",
};
const DEFAULT_CATEGORIES: Category[] = ["new", "demolition", "council", "housing"];
const RADII = [250, 500, 1000, 2000];
const PAGE = 40;
/** Data older than this gets a warning. The pipeline runs daily. */
const STALE_AFTER_DAYS = 3;

// ---- data ------------------------------------------------------------------

const cache = new Map<string, Promise<unknown>>();

function getJson<T>(path: string): Promise<T> {
  let pending = cache.get(path);
  if (!pending) {
    pending = fetch(`data/${path}`, { credentials: "omit" }).then((response) => {
      if (!response.ok) throw new Error(`data/${path}: HTTP ${response.status}`);
      return response.json() as Promise<unknown>;
    });
    pending.catch(() => cache.delete(path));
    cache.set(path, pending);
  }
  return pending as Promise<T>;
}

const addresses: AddressSource = {
  streets: () => getJson<StreetsFile>("addr/streets.json"),
  shard: (index) => getJson<ShardFile>(`addr/${index}.json`),
};

// ---- state -----------------------------------------------------------------

interface Place {
  label: string;
  lat: number;
  lon: number;
  note: string;
}
interface Saved {
  name: string;
  label: string;
  lat: number;
  lon: number;
}
type Sort = "open" | "newest" | "nearest";
interface Found {
  record: AnyRecord;
  distance: number | null;
}

const state = {
  index: null as DataIndex | null,
  today: pacificDate(new Date()),
  place: null as Place | null,
  radius: 500,
  categories: new Set<Category>(DEFAULT_CATEGORIES),
  period: 730,
  /** Applies to council items only. Other kinds have no stages in the data. */
  stage: "any" as "any" | CouncilStage,
  sort: "open" as Sort,
  found: [] as Found[],
  shown: PAGE,
  map: null as MapHandle | null,
  single: null as string | null,
};

const SAVED_KEY = "permits-nearby:places";
const MAX_SAVED = 12;

function loadSaved(): Saved[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw
      .filter(
        (item): item is Saved =>
          typeof item === "object" &&
          item !== null &&
          typeof (item as Saved).name === "string" &&
          typeof (item as Saved).label === "string" &&
          typeof (item as Saved).lat === "number" &&
          typeof (item as Saved).lon === "number" &&
          inCityBox((item as Saved).lat, (item as Saved).lon),
      )
      .slice(0, MAX_SAVED);
  } catch {
    return [];
  }
}

function storeSaved(list: Saved[]): boolean {
  try {
    localStorage.setItem(SAVED_KEY, JSON.stringify(list.slice(0, MAX_SAVED)));
    return true;
  } catch {
    return false;
  }
}

// ---- the URL fragment ------------------------------------------------------

function readHash(): URLSearchParams {
  return new URLSearchParams(location.hash.replace(/^#/, ""));
}

function writeHash(): void {
  const params = new URLSearchParams();
  if (state.place) {
    params.set("p", `${state.place.lat.toFixed(5)},${state.place.lon.toFixed(5)}`);
    params.set("n", state.place.label);
    params.set("m", String(state.radius));
  }
  const next = params.toString();
  history.replaceState(null, "", next === "" ? location.pathname : `#${next}`);
}

// ---- rendering: one record -------------------------------------------------

function card(found: Found, level: "h3" | "h4" = "h3"): HTMLElement {
  const { record, distance } = found;
  const category = categoryOf(record);
  const said = say(record, state.today);
  const fresh = isRecent(record.seen, state.today);
  const article = h("article", { class: `card cat-${category}${said.open ? " open" : ""}`, id: `rec-${record.id}`, tabindex: "-1" });
  article.append(h(level, {}, record.title));
  const meta = h("p", { class: "meta" }, h("span", { class: "badge kind" }, CATEGORY_LABEL[category]));
  if (said.open) meta.append(h("span", { class: "badge maybe" }, "Hearing may still be ahead"));
  if (fresh) meta.append(h("span", { class: "badge fresh" }, "New this week"));
  const where = [distance === null ? null : `${formatDistance(distance)} away`, record.area].filter((part): part is string => part !== null);
  if (where.length > 0) meta.append(h("span", {}, where.join(" · ")));
  article.append(meta);
  article.append(h("p", {}, h("strong", {}, `${headline(record)}.`)));
  const list = h("ul");
  for (const fact of facts(record, state.today)) list.append(h("li", {}, fact));
  if (list.childElementCount > 0) article.append(list);
  if (record.kind === "permit" && record.excerpt !== null) {
    article.append(h("blockquote", {}, h("p", {}, record.excerpt), h("footer", {}, "The city's description, shortened. Permit ", record.id, ".")));
  }
  if (record.kind === "council") {
    const votes = h("ul");
    for (const vote of record.votes) votes.append(h("li", {}, voteLine(vote)));
    article.append(h("details", {}, h("summary", {}, `Recorded votes (${record.votes.length})`), votes));
  }
  article.append(h("p", { class: "saynote" }, said.text));
  article.append(h("p", {}, external(record.url, "The city's record on the Open Data Portal"), ` (${record.id})`));
  return article;
}

// ---- rendering: page -------------------------------------------------------

function renderFreshness(index: DataIndex): void {
  const node = need("freshness");
  const permits = index.sources.find((source) => source.dataset === "issued-building-permits");
  const votes = index.sources.find((source) => source.dataset === "council-voting-records");
  const built = new Date(index.generated);
  const age = daysBetween(pacificDate(built), state.today);
  const parts = [
    `Permits issued up to ${permits?.newestRecord ? formatDate(permits.newestRecord) : "unknown"}.`,
    `Council votes up to ${votes?.newestRecord ? formatDate(votes.newestRecord) : "unknown"}.`,
    `Fetched from the city ${formatPacificDateTime(built)} (${relativeDays(pacificDate(built), state.today)}).`,
  ];
  if (age > STALE_AFTER_DAYS) {
    node.classList.add("old");
    parts.push(`The daily update has not succeeded for ${age} days, so newer records are missing.`);
  }
  node.textContent = parts.join(" ");
  const body = need("sources").querySelector("tbody");
  if (!body) return;
  body.replaceChildren();
  for (const source of index.sources) {
    body.append(
      h(
        "tr",
        {},
        h("th", { scope: "row" }, external(source.url, source.title)),
        h("td", {}, source.newestRecord ? formatDate(source.newestRecord) : "not dated"),
        h("td", {}, source.portalUpdated ? formatPacificDateTime(new Date(source.portalUpdated)) : "unknown"),
        h("td", {}, `${source.published.toLocaleString("en-CA")} of ${source.rows.toLocaleString("en-CA")} rows`),
      ),
    );
  }
}

function renderGuidance(): void {
  const box = need("guidance-steps");
  box.replaceChildren(
    h(
      "p",
      { class: "help" },
      `Checked by hand against the city's pages on ${formatDate(GUIDANCE_CHECKED)}. The pages are on `,
      external(CITY_LINKS.home, "vancouver.ca"),
      " and Shape Your City.",
    ),
  );
  for (const step of GUIDANCE) {
    const links = h("ul");
    for (const link of step.links) links.append(h("li", {}, external(link.url, link.label)));
    box.append(h("div", { class: "guidance-step" }, h("h3", {}, step.heading), h("p", {}, step.text), links));
  }
}

async function renderPending(): Promise<void> {
  const box = need("pending");
  const index = state.index;
  if (!index) return;
  let records: AnyRecord[];
  try {
    ({ records } = await getJson<{ records: AnyRecord[] }>("pending.json"));
  } catch {
    box.replaceChildren(h("p", { class: "problem" }, "The list of items referred to a public hearing could not be loaded."));
    return;
  }
  const open = records
    .filter((record) => say(record, state.today).open)
    .map((record): Found => ({
      record,
      distance: state.place && record.lat !== null && record.lon !== null ? distanceMetres(state.place.lat, state.place.lon, record.lat, record.lon) : null,
    }))
    .sort((a, b) => (a.distance ?? Infinity) - (b.distance ?? Infinity) || b.record.date.localeCompare(a.record.date));
  box.replaceChildren();
  if (open.length === 0) {
    box.append(h("p", {}, "Right now the open data shows no item referred to a public hearing and still waiting for one."));
  } else {
    box.append(
      h(
        "h3",
        {},
        open.length === 1
          ? "One item in the city has been referred to a public hearing and has no hearing vote on record"
          : `${open.length} items in the city have been referred to a public hearing and have no hearing vote on record`,
      ),
    );
    const list = h("ol", { class: "cards" });
    for (const found of open) list.append(h("li", {}, card(found, "h4")));
    box.append(list);
  }
  const gap = index.referralToHearing;
  if (gap) {
    box.append(
      h(
        "p",
        { class: "help" },
        `In the last two years of votes, a hearing vote followed a referral by ${gap.minDays} to ${gap.maxDays} days, with a median of ${gap.medianDays}, over ${gap.matters} items. That is history, not a schedule. Votes reach the open data a week or more after the meeting, so a hearing can pass before it shows here.`,
      ),
    );
  }
}

function renderSaved(): void {
  const list = need("saved-list");
  const saved = loadSaved();
  list.replaceChildren();
  for (const place of saved) {
    const go = h("button", { type: "button", class: "small" }, place.name);
    go.addEventListener("click", () => {
      void setPlace({ label: place.label, lat: place.lat, lon: place.lon, note: `Saved as ${place.name}.` });
    });
    const remove = h("button", { type: "button", class: "small", "aria-label": `Remove saved place ${place.name}` }, "×");
    remove.addEventListener("click", () => {
      storeSaved(loadSaved().filter((item) => item.name !== place.name));
      renderSaved();
      announce(`Removed ${place.name}.`);
    });
    list.append(h("li", {}, go, remove));
  }
  need("saved-empty").hidden = saved.length > 0;
  const form = need<HTMLFormElement>("save-form");
  form.hidden = state.place === null || saved.length >= MAX_SAVED;
}

function announce(text: string): void {
  need("status").textContent = text;
}

function problem(text: string | null): void {
  const node = need("problem");
  node.hidden = text === null;
  node.textContent = text ?? "";
}

function sortFound(list: Found[]): Found[] {
  const byDate = (a: Found, b: Found): number => b.record.date.localeCompare(a.record.date) || a.record.id.localeCompare(b.record.id);
  const byDistance = (a: Found, b: Found): number => (a.distance ?? Infinity) - (b.distance ?? Infinity) || byDate(a, b);
  if (state.sort === "newest") return list.sort(byDate);
  if (state.sort === "nearest") return list.sort(byDistance);
  const rank = (found: Found): number => (say(found.record, state.today).open ? 0 : isRecent(found.record.seen, state.today) ? 1 : 2);
  return list.sort((a, b) => rank(a) - rank(b) || byDate(a, b));
}

function visible(): Found[] {
  const from = new Date(Date.parse(`${state.today}T00:00:00Z`) - state.period * 86_400_000).toISOString().slice(0, 10);
  return sortFound(
    state.found.filter(
      ({ record }) =>
        state.categories.has(categoryOf(record)) && record.date >= from && (state.stage === "any" || record.kind !== "council" || record.stage === state.stage),
    ),
  );
}

function renderResults(): void {
  const list = need("results");
  const more = need<HTMLButtonElement>("more");
  const feed = need("feed-line");
  list.replaceChildren();
  if (!state.place) {
    more.hidden = true;
    feed.hidden = true;
    state.map?.setRecords([]);
    return;
  }
  const all = visible();
  for (const found of all.slice(0, state.shown)) list.append(h("li", {}, card(found)));
  more.hidden = all.length <= state.shown;
  more.textContent = `Show ${Math.min(PAGE, all.length - state.shown)} more`;
  const hiddenByFilter = state.found.length - all.length;
  announce(
    `${all.length} ${all.length === 1 ? "record" : "records"} within ${formatDistance(state.radius)} of ${state.place.label}.` +
      (hiddenByFilter > 0 ? ` ${hiddenByFilter} more are hidden by the choices under Show.` : "") +
      (state.place.note === "" ? "" : ` ${state.place.note}`),
  );
  state.map?.setRecords(all.map(({ record }) => ({ id: record.id, lat: record.lat, lon: record.lon, category: categoryOf(record), title: record.title })));
  const areas = [...new Set(all.map(({ record }) => record.area).filter((area): area is string => area !== null))].sort();
  feed.replaceChildren();
  feed.hidden = areas.length === 0;
  if (areas.length > 0) {
    feed.append("Follow changes in a feed reader: ");
    areas.slice(0, 4).forEach((area, i) => {
      if (i > 0) feed.append(", ");
      feed.append(h("a", { href: `data/feeds/${slugify(area)}.xml`, type: "application/atom+xml" }, `${area} feed`));
    });
    feed.append(", or ", h("a", { href: "data/feeds/all.xml", type: "application/atom+xml" }, "the whole city"), ".");
  }
}

// ---- actions ---------------------------------------------------------------

async function loadAround(place: Place, radius: number): Promise<Found[]> {
  const index = state.index;
  if (!index) return [];
  const box = bboxAround(place.lat, place.lon, radius);
  const files = await Promise.all(
    index.areas.filter((area) => area.count > 0 && bboxIntersects(area.bbox, box)).map((area) => getJson<AreaFile>(`areas/${area.slug}.json`)),
  );
  const found: Found[] = [];
  for (const file of files) {
    for (const record of file.records) {
      if (record.lat === null || record.lon === null) continue;
      const distance = distanceMetres(place.lat, place.lon, record.lat, record.lon);
      if (distance <= radius) found.push({ record, distance });
    }
  }
  return found;
}

async function setPlace(place: Place | null, focusResults = true): Promise<void> {
  state.place = place;
  state.shown = PAGE;
  problem(null);
  writeHash();
  renderSaved();
  if (!place) {
    state.found = [];
    renderResults();
    return;
  }
  need<HTMLInputElement>("address").value = place.label;
  need<HTMLInputElement>("save-name").value = "";
  announce(`Looking within ${formatDistance(state.radius)} of ${place.label}…`);
  try {
    state.found = await loadAround(place, state.radius);
  } catch (error) {
    state.found = [];
    problem(`The data could not be loaded (${error instanceof Error ? error.message : String(error)}). Check the connection and try again.`);
  }
  state.map?.setPlace(place.lat, place.lon, state.radius);
  renderResults();
  void renderPending();
  if (focusResults) need("results-heading").focus({ preventScroll: false });
}

async function showSingle(id: string, areaSlug: string | null): Promise<void> {
  const box = need("single");
  const index = state.index;
  if (!index) return;
  const slugs = areaSlug !== null && /^[a-z0-9-]+$/.test(areaSlug) ? [areaSlug] : [...index.areas.map((area) => area.slug), UNPLACED_SLUG];
  let record: AnyRecord | undefined;
  for (const slug of slugs) {
    try {
      record = (await getJson<AreaFile>(`areas/${slug}.json`)).records.find((candidate) => candidate.id === id);
    } catch {
      record = undefined;
    }
    if (record) break;
  }
  box.replaceChildren();
  if (!record) {
    box.append(h("p", { class: "problem" }, `There is no record ${id} in the current data. It covers the last two years.`));
    return;
  }
  const found: Found = { record, distance: null };
  box.append(h("h3", {}, "The record you followed a link to"), card(found, "h4"));
  if (record.lat !== null && record.lon !== null) {
    const near = h("button", { type: "button" }, "Show what else is on record near it");
    const { lat, lon, title } = record;
    near.addEventListener("click", () => {
      box.replaceChildren();
      void setPlace({ label: title, lat, lon, note: "" });
    });
    box.append(near);
  }
  announce(`Showing record ${id}.`);
}

// ---- the address box -------------------------------------------------------

function setUpAddress(): void {
  const input = need<HTMLInputElement>("address");
  const list = need<HTMLUListElement>("address-options");
  let matches: AddressMatch[] = [];
  let active = -1;
  let ticket = 0;

  const noteFor = (match: AddressMatch): string =>
    match.precision === "exact"
      ? ""
      : match.precision === "nearest"
        ? "That number is not in the city's address file. This is the nearest one on the street."
        : "No number given. This is the middle of the street.";

  const close = (): void => {
    list.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    active = -1;
  };
  const paint = (): void => {
    list.replaceChildren();
    matches.forEach((match, i) => {
      const option = h("li", { role: "option", id: `address-option-${i}`, "aria-selected": i === active ? "true" : "false" }, match.address);
      const note = noteFor(match);
      if (note !== "") option.append(h("small", {}, note));
      option.addEventListener("mousedown", (event) => {
        event.preventDefault();
        choose(i);
      });
      list.append(option);
    });
    list.hidden = matches.length === 0;
    input.setAttribute("aria-expanded", matches.length === 0 ? "false" : "true");
    if (active >= 0) input.setAttribute("aria-activedescendant", `address-option-${active}`);
    else input.removeAttribute("aria-activedescendant");
  };
  const choose = (i: number): void => {
    const match = matches[i];
    if (!match) return;
    close();
    void setPlace({ label: match.address, lat: match.lat, lon: match.lon, note: noteFor(match) });
  };
  const search = async (): Promise<AddressMatch[]> => {
    const mine = ++ticket;
    try {
      const result = await searchAddresses(input.value, addresses);
      return mine === ticket ? result : matches;
    } catch (error) {
      problem(`The address list could not be loaded (${error instanceof Error ? error.message : String(error)}).`);
      return [];
    }
  };

  let timer: number | undefined;
  input.addEventListener("input", () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      void search().then((result) => {
        matches = result;
        active = -1;
        paint();
      });
    }, 140);
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (matches.length === 0) return;
      event.preventDefault();
      active = (active + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length;
      paint();
    } else if (event.key === "Escape") {
      close();
    }
  });
  input.addEventListener("blur", () => window.setTimeout(close, 120));

  need<HTMLFormElement>("place-form").addEventListener("submit", (event) => {
    event.preventDefault();
    window.clearTimeout(timer);
    const picked = active;
    void search().then((result) => {
      matches = result;
      if (matches.length === 0) {
        close();
        announce(
          input.value.trim() === ""
            ? "Type an address first."
            : `No address in the city's file matches "${input.value.trim()}". This covers the City of Vancouver only. Try the street name alone.`,
        );
        return;
      }
      choose(picked >= 0 && picked < matches.length ? picked : 0);
    });
  });
}

// ---- the map, loaded only when asked for -----------------------------------

function setUpMap(): void {
  const toggle = need<HTMLButtonElement>("map-toggle");
  const wrap = need("map-wrap");
  const pick = need<HTMLButtonElement>("map-pick");
  const status = need("map-status");
  const legend = need("legend");
  for (const category of CATEGORIES) legend.append(h("li", { class: `cat-${category}` }, CATEGORY_LABEL[category]));

  toggle.addEventListener("click", () => {
    const open = toggle.getAttribute("aria-expanded") === "true";
    if (open) {
      wrap.hidden = true;
      pick.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      toggle.textContent = "Show the map";
      return;
    }
    wrap.hidden = false;
    pick.hidden = false;
    toggle.setAttribute("aria-expanded", "true");
    toggle.textContent = "Hide the map";
    if (state.map) {
      state.map.resize();
      return;
    }
    status.textContent = "Loading the map…";
    void import("./map.js")
      .then(({ createMap }) =>
        createMap(need("map"), {
          dark: window.matchMedia("(prefers-color-scheme: dark)"),
          onPick: (lat, lon) => {
            void setPlace({ label: `Pin at ${lat.toFixed(5)}, ${lon.toFixed(5)}`, lat, lon, note: "" }, false);
          },
          onSelect: (id) => {
            const target = document.getElementById(`rec-${id}`);
            if (target) target.focus();
          },
          onStatus: (text) => {
            status.textContent = text;
          },
        }),
      )
      .then((map) => {
        state.map = map;
        if (state.place) map.setPlace(state.place.lat, state.place.lon, state.radius);
        renderResults();
      })
      .catch((error: unknown) => {
        status.textContent = `The map could not start (${error instanceof Error ? error.message : String(error)}). The list below has everything.`;
      });
  });

  pick.addEventListener("click", () => {
    const centre = state.map?.centre();
    if (!centre) return;
    if (!inCityBox(centre.lat, centre.lon)) {
      status.textContent = "The centre of the map is outside the City of Vancouver.";
      return;
    }
    void setPlace({ label: `Pin at ${centre.lat.toFixed(5)}, ${centre.lon.toFixed(5)}`, lat: centre.lat, lon: centre.lon, note: "" });
  });
}

// ---- start -----------------------------------------------------------------

function setUpFilters(): void {
  const boxes = need("category-boxes");
  for (const category of CATEGORIES) {
    const input = h("input", { type: "checkbox", name: "category", value: category });
    input.checked = state.categories.has(category);
    input.addEventListener("change", () => {
      if (input.checked) state.categories.add(category);
      else state.categories.delete(category);
      state.shown = PAGE;
      renderResults();
    });
    boxes.append(h("label", {}, input, CATEGORY_PLURAL[category]));
  }
  const period = need<HTMLSelectElement>("period");
  period.addEventListener("change", () => {
    state.period = Number(period.value);
    state.shown = PAGE;
    renderResults();
  });
  const stage = need<HTMLSelectElement>("stage");
  stage.addEventListener("change", () => {
    state.stage = stage.value as typeof state.stage;
    state.shown = PAGE;
    renderResults();
  });
  const sort = need<HTMLSelectElement>("sort");
  sort.addEventListener("change", () => {
    state.sort = sort.value as Sort;
    renderResults();
  });
  const radius = need<HTMLSelectElement>("radius");
  radius.addEventListener("change", () => {
    state.radius = Number(radius.value);
    if (state.place) void setPlace(state.place, false);
  });
  need("more").addEventListener("click", () => {
    const first = state.shown;
    state.shown += PAGE;
    renderResults();
    const next = need("results").children.item(first)?.querySelector<HTMLElement>("article");
    next?.focus();
  });
  need<HTMLFormElement>("save-form").addEventListener("submit", (event) => {
    event.preventDefault();
    const name = need<HTMLInputElement>("save-name").value.trim();
    const place = state.place;
    if (name === "" || !place) return;
    const next = [...loadSaved().filter((item) => item.name !== name), { name, label: place.label, lat: place.lat, lon: place.lon }];
    announce(storeSaved(next) ? `Saved ${place.label} as ${name}, in this browser only.` : "This browser would not store the place. Private browsing can do that.");
    renderSaved();
  });
}

async function applyHash(): Promise<void> {
  const params = readHash();
  const id = params.get("r");
  if (id !== null && /^[A-Za-z0-9'.-]{4,70}$/.test(id)) {
    await showSingle(id, params.get("a"));
    return;
  }
  const point = /^(-?\d+\.\d+),(-?\d+\.\d+)$/.exec(params.get("p") ?? "");
  if (!point) return;
  const lat = Number(point[1]);
  const lon = Number(point[2]);
  if (!inCityBox(lat, lon)) return;
  const radius = Number(params.get("m"));
  if (RADII.includes(radius)) {
    state.radius = radius;
    need<HTMLSelectElement>("radius").value = String(radius);
  }
  const label = (params.get("n") ?? "").slice(0, 80) || `Pin at ${lat.toFixed(5)}, ${lon.toFixed(5)}`;
  await setPlace({ label, lat, lon, note: "" }, false);
}

async function start(): Promise<void> {
  need("version").textContent = __VERSION__;
  setUpAddress();
  setUpFilters();
  setUpMap();
  renderGuidance();
  renderSaved();
  try {
    state.index = await getJson<DataIndex>("index.json");
    if ((state.index as { version: unknown }).version !== 1) throw new Error("the data is in a format this page does not read");
  } catch (error) {
    need("freshness").textContent = "The data could not be loaded.";
    problem(`The data could not be loaded (${error instanceof Error ? error.message : String(error)}). Reload the page to try again.`);
    return;
  }
  renderFreshness(state.index);
  await renderPending();
  await applyHash();
  window.addEventListener("hashchange", () => void applyHash());
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    void navigator.serviceWorker.register("sw.js").catch(() => undefined);
  }
}

void start();
