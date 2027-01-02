/**
 * Travel Photography Map - Main Application
 */

const CUSTOM_COUNTRY_NAMES = { SCT: 'Scotland', WAL: 'Wales', ENG: 'England' };
const _intlNames = new Intl.DisplayNames(['en'], { type: 'region' });
function countryName(cc) {
    if (CUSTOM_COUNTRY_NAMES[cc]) return CUSTOM_COUNTRY_NAMES[cc];
    try { return _intlNames.of(cc); } catch { return cc; }
}

// Configuration
const CONFIG = {
    // Map settings
    defaultCenter: [30.0, 45.0], // Shown only until the trips index arrives (see fitToIndexBounds)
    defaultZoom: 3,
    maxZoom: 18,

    // Cluster for readability once the map is regional enough. At world/continent
    // zooms, pixel clustering can merge unrelated places into a synthetic marker.
    clusterRadius: 35,
    disableClusteringAtZoom: 13,
    minClusteringZoom: 5,

    // Route styling (colors for different trips)
    routeColors: ['#e11d48', '#2563eb', '#16a34a', '#ca8a04', '#9333ea', '#dc2626'],
    routeWeight: 3.25,
    routeHitWeight: 22,      // invisible hover target around each route, px
    routeOpacity: 1,
    // Dark edge drawn under every route so the line reads on satellite imagery
    // and next to the markers sitting on it.
    routeCasing: { color: '#0b0d10', weight: 5, opacity: 0.5 },

    // At this zoom and below the map is an overview: clusters shrink to small
    // trip-coloured dots and thumbnails/pins step back so the routes lead.
    overviewMaxZoom: 6
};

// Global state
let map;
let allTrips = [];        // trips currently loaded onto the map
let allManifests = [];
let allTripsMeta = [];    // full index — all trips including non-public
let pswpItems = [];
let photoIndexMap = {}; // photoId → index in pswpItems

// Per-trip layers — so each trip can be toggled on/off independently.
// tripLayers[tripId] = { route: L.GeoJSON, markers: L.MarkerClusterGroup, visible: bool }
const tripLayers = {};
const loadedTripIds = new Set();

// Private-coverage layer: plain pins for places that are gated (private trips, and
// photos hidden inside public trips). Shown only while LOCKED. Once unlocked the
// real photo clusters take their place. See private_coverage.py for what the file
// does and doesn't contain (coords rounded to ~1 km, no photos, no place names).
let siteStats = null;            // collections/site_stats.json (landing-page totals)
let coverageData = null;          // parsed trips/private_coverage.json (fetched once)
let coverageMarkers = [];         // every coverage marker, pre-built
let coverageLayer = null;         // cluster group holding the currently-shown subset

function checkAllAccess() {
    return document.cookie.split(';').some(c => {
        const t = c.trim();
        return t.startsWith('all_access_ui=') && t.length > 'all_access_ui='.length;
    });
}

let activeRouteFilter = 'all'; // 'all' | 'gpx'
let activeCountryFilter = null; // null = all countries, Set<string> = filter by country codes

/**
 * Initialize the application
 */
let activeYearFilter = null; // null = all years

async function init() {
    initMap();
    await loadTripData();
    initLightbox();
    initYearFilter();
    initNonTripFilter();
    initCountryFilter();
    initRouteFilter();
    syncControlsLayout();
    initMobileControls();

    // Re-place the filter controls when the viewport crosses the mobile breakpoint.
    let resizeRaf;
    window.addEventListener('resize', () => {
        cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(syncControlsLayout);
    });
}

function tripMatchesYearFilter(trip) {
    if (!activeYearFilter) return true;
    const m = (trip.name || '').match(/^(\d{4})/);
    const tripYear = m ? parseInt(m[1]) : trip.year;
    return tripYear === activeYearFilter;
}

function tripMatchesRouteFilter(trip) {
    if (activeRouteFilter === 'all') return true;
    const layer = tripLayers[trip.id];
    return Boolean(layer && layer.hasGpx);
}

function visibleMarkersForTrip(trip) {
    const layer = tripLayers[trip.id];
    if (!layer || !layer.markers._allMarkers) return [];
    return layer.markers._allMarkers.filter(markerMatchesCountryFilter);
}

function tripMatchesCountryFilter(trip) {
    if (!activeCountryFilter) return true;
    const layer = tripLayers[trip.id];
    const markers = (layer && layer.markers._allMarkers) || [];
    // Per-cluster match: show the trip if any of its clusters is in a selected country.
    if (markers.some(m => m.country && activeCountryFilter.has(m.country))) return true;
    // trip.countries (from GPX route) may cover countries with no photos — always check it.
    if ((trip.countries || []).some(c => activeCountryFilter.has(c))) return true;
    return false;
}

function shouldDisplayTrip(trip) {
    const layer = tripLayers[trip.id];
    if (!layer || !layer.visible) return false;
    if (!tripMatchesRouteFilter(trip)) return false;
    // Country filter overrides year: if countries are selected, skip year filter entirely
    if (activeCountryFilter !== null) return tripMatchesCountryFilter(trip);
    return tripMatchesYearFilter(trip);
}

function syncVisibleTripLayers({ fit = false } = {}) {
    allTrips.forEach(trip => {
        const layer = tripLayers[trip.id];
        if (!layer) return;
        const show = shouldDisplayTrip(trip);
        if (show) {
            // Placeholder layers hold one static pin (no _allMarkers) — refreshMarkerGroup
            // would clear it. Skip; the pin is already in place.
            if (!layer.pending) refreshMarkerGroup(layer.markers); // apply current country filter to markers
            if (!map.hasLayer(layer.route)) layer.route.addTo(map);
            if (!map.hasLayer(layer.markers)) layer.markers.addTo(map);
        } else {
            map.removeLayer(layer.route);
            map.removeLayer(layer.markers);
        }
    });

    rebuildGlobalSiblingChain(); // one chain across all now-visible trips
    updateTripInfo();
    reinitLightbox();
    // Coverage pins follow the same filters. Fit after they've settled so a filter
    // that leaves only private coverage still frames the map on something.
    syncPrivateCoverage().then(() => { if (fit) fitMapToBounds(); });
}

// On phones/tablets the year + country + route controls collapse behind a single
// ⚙ Filters button; on desktop they stay inline. The breakpoint matches the mobile
// CSS overrides in styles.css.
function isMobileControls() {
    return window.matchMedia('(max-width: 768px)').matches;
}

/**
 * The ⚙ Filters button + animated panel (mobile only). Created once, on demand.
 * The panel is the home for the filter pills when collapsed; syncControlsLayout()
 * reparents them in/out as the viewport crosses the breakpoint.
 */
function ensureSettingsUI() {
    let settings = document.querySelector('.map-settings');
    if (settings) return settings;
    settings = document.createElement('div');
    settings.className = 'map-settings';
    settings.innerHTML = `
        <button class="map-settings-btn" id="mapSettingsBtn" aria-expanded="false" aria-label="Filters">
            <svg class="map-settings-icon" viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
                <path d="M2 4.5h7M11 4.5h3M2 11.5h3M7 11.5h7" stroke="currentColor"
                      stroke-width="1.5" fill="none" stroke-linecap="round"/>
                <circle cx="10" cy="4.5" r="1.8" fill="currentColor"/>
                <circle cx="5" cy="11.5" r="1.8" fill="currentColor"/>
            </svg>
            <span class="map-settings-label">Filters</span>
            <span class="map-settings-dot" hidden></span>
        </button>
        <div class="map-settings-panel" id="mapSettingsPanel" role="group" aria-label="Map filters"></div>
    `;
    document.getElementById('map').appendChild(settings);

    settings.querySelector('.map-settings-btn').addEventListener('click', e => {
        e.stopPropagation();
        toggleSettingsPanel();
    });
    // Close on tap/click outside — but treat the reparented year/country dropdown
    // menus (which escape to .map-container on mobile) as "inside".
    document.addEventListener('click', e => {
        if (!e.target.closest('.map-settings, .year-filter-menu, .country-filter-menu')) {
            closeSettingsPanel();
        }
    });
    document.addEventListener('keydown', e => {
        if (e.key === 'Escape') closeSettingsPanel();
    });
    return settings;
}

function settingsPanelBody() {
    return ensureSettingsUI().querySelector('.map-settings-panel');
}

function openSettingsPanel() {
    const s = ensureSettingsUI();
    s.querySelector('.map-settings-panel').classList.add('open');
    const btn = s.querySelector('.map-settings-btn');
    btn.classList.add('active');
    btn.setAttribute('aria-expanded', 'true');
}

function closeSettingsPanel() {
    const s = document.querySelector('.map-settings');
    if (!s) return;
    s.querySelector('.map-settings-panel').classList.remove('open');
    const btn = s.querySelector('.map-settings-btn');
    btn.classList.remove('active');
    btn.setAttribute('aria-expanded', 'false');
    closeOtherFilterMenus(null);   // also collapse any open year/country dropdown
}

function toggleSettingsPanel() {
    const open = settingsPanelBody().classList.contains('open');
    open ? closeSettingsPanel() : openSettingsPanel();
}

/** Show the ⚙ button's "active filter" dot when any filter is non-default. */
function updateSettingsDot() {
    const dot = document.querySelector('.map-settings-dot');
    if (!dot) return;
    const active = !!activeYearFilter || !!activeCountryFilter || activeRouteFilter !== 'all';
    dot.hidden = !active;
}

/**
 * Place the filter pills for the current viewport: stacked inside the ⚙ panel on
 * mobile, inline (year+country in the centered bar, route top-right) on desktop.
 * Safe to call repeatedly — used on init, after filter rebuilds, and on resize.
 */
function syncControlsLayout() {
    const year = document.querySelector('.year-filter-wrapper');
    const country = document.querySelector('.country-filter-wrapper');
    const route = document.querySelector('.route-filter-wrapper');
    if (isMobileControls()) {
        const panel = settingsPanelBody();
        [year, country, route].forEach(w => { if (w) panel.appendChild(w); });
    } else {
        closeSettingsPanel();
        const bar = getTopFilterBar();
        if (year) bar.appendChild(year);
        if (country) bar.appendChild(country);
        if (route) document.getElementById('map').appendChild(route);
    }
    updateSettingsDot();
}

/**
 * Shared centered container at the top of the map holding the year + country
 * dropdowns side by side (desktop). On mobile the pills live in the ⚙ Filters
 * panel instead, so return that. Created on demand by whichever filter initialises first.
 */
function getTopFilterBar() {
    if (isMobileControls()) return settingsPanelBody();
    let bar = document.querySelector('.map-top-filters');
    if (!bar) {
        bar = document.createElement('div');
        bar.className = 'map-top-filters';
        document.getElementById('map').appendChild(bar);
    }
    return bar;
}

/**
 * Close any open filter dropdown except `keep`, so the year and country menus
 * never overlap each other when one is opened while the other is showing.
 */
function closeOtherFilterMenus(keep) {
    document.querySelectorAll('.year-filter-menu.open, .country-filter-menu.open')
        .forEach(m => { if (m !== keep) m.classList.remove('open'); });
}

// Position the country dropdown so it stays within the viewport.
//
// On mobile (≤768 px): the menu is re-parented to .map-container so it escapes
// two clipping contexts — Leaflet's overflow:hidden on #map, and the
// will-change:transform containing block on .map-top-filters that breaks fixed
// positioning. .map-container is position:relative with no overflow or transform.
//
// On desktop: nudge left/right if the centered menu overflows the viewport edge.
function clampMenuToViewport(menu) {
    // Save the anchor button before any DOM move (previousElementSibling changes
    // once the menu is re-parented out of its wrapper).
    if (!menu._anchorBtn) menu._anchorBtn = menu.previousElementSibling;

    menu.style.position  = '';
    menu.style.top       = '';
    menu.style.left      = '';
    menu.style.right     = '';
    menu.style.width     = '';
    menu.style.maxHeight = '';
    menu.style.transform = '';
    menu.style.zIndex    = '';

    const vw     = window.innerWidth;
    const margin = 12;

    if (vw > 768) {
        requestAnimationFrame(() => {
            const rect = menu.getBoundingClientRect();
            if (rect.right <= vw - margin && rect.left >= margin) return;
            const parentLeft = menu.offsetParent
                ? menu.offsetParent.getBoundingClientRect().left : 0;
            let left = rect.left - parentLeft;
            if (rect.right > vw - margin) left -= rect.right - (vw - margin);
            if (rect.left  < margin)      left += margin - rect.left;
            menu.style.left      = left + 'px';
            menu.style.transform = 'none';
        });
        return;
    }

    // Mobile: re-parent to .map-container if not already there
    const container = document.querySelector('.map-container') || document.body;
    if (menu.parentElement !== container) container.appendChild(menu);

    requestAnimationFrame(() => {
        const btn           = menu._anchorBtn;
        const btnRect       = btn ? btn.getBoundingClientRect() : { bottom: 80 };
        const containerTop  = container.getBoundingClientRect().top;
        const menuTop       = Math.round(btnRect.bottom - containerTop) + 6;

        menu.style.position  = 'absolute';
        menu.style.top       = menuTop + 'px';
        menu.style.left      = margin + 'px';
        menu.style.right     = margin + 'px';
        menu.style.width     = 'auto';
        menu.style.maxHeight = (window.innerHeight - btnRect.bottom - 6 - margin) + 'px';
        menu.style.transform = 'none';
        menu.style.zIndex    = '2000';
    });
}

/**
 * Phone library only: a "Non-trip" filter button in the same top bar as the year
 * and country filters, so it looks and sits like the site's other filters. Toggling
 * reloads: the map builds its layers once from the index at load, so re-rendering in
 * place would mean tearing down and rebuilding every trip layer.
 */
function initNonTripFilter() {
    document.querySelectorAll('.nontrip-filter-wrapper').forEach(w => w.remove());
    if (!window.NonTrip || !window.NonTrip.active || !window._hasNonTrip) return;

    const on = window.NonTrip.shown();
    const wrapper = document.createElement('div');
    wrapper.className = 'year-filter-wrapper nontrip-filter-wrapper';
    const btn = document.createElement('button');
    btn.className = 'year-filter-btn' + (on ? ' year-filter-btn--active' : '');
    btn.textContent = on ? 'All photos' : 'Trips only';
    btn.title = on
        ? 'Showing trips plus everything else on the phone'
        : 'Showing trip photos only — click to include the rest of the phone library';
    btn.addEventListener('click', e => {
        e.stopPropagation();
        window.NonTrip.setShown(!on);
        location.reload();
    });
    wrapper.appendChild(btn);
    L.DomEvent.disableClickPropagation(wrapper);
    getTopFilterBar().appendChild(wrapper);
}

function initYearFilter() {
    // Rebuilt after unlock/lock as the available years change (e.g. 2018 is entirely
    // private — it must appear once those trips load). Drop any existing menu first.
    document.querySelectorAll('.year-filter-wrapper').forEach(w => w.remove());

    const years = [...new Set(allTrips.map(t => {
        const m = (t.name || '').match(/^(\d{4})/);
        return m ? parseInt(m[1]) : t.year;
    }))].filter(Boolean).sort((a, b) => b - a);

    if (years.length < 2) {
        // No control to clear a stale selection with — reset it (e.g. re-locking
        // removed all but one year while a year filter was active).
        if (activeYearFilter) { activeYearFilter = null; syncVisibleTripLayers(); }
        return; // not worth showing for 1 year
    }

    const countByYear = {};
    allTrips.forEach(t => {
        const m = (t.name || '').match(/^(\d{4})/);
        const y = m ? parseInt(m[1]) : t.year;
        if (y) countByYear[y] = (countByYear[y] || 0) + 1;
    });

    const wrapper = document.createElement('div');
    wrapper.className = 'year-filter-wrapper';
    wrapper.innerHTML = `
        <button class="year-filter-btn" id="yearFilterBtn">
            <span id="yearFilterLabel">All years</span>
            <svg class="year-filter-chevron" viewBox="0 0 10 6" width="10" height="6">
                <path d="M1 1l4 4 4-4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/>
            </svg>
        </button>
        <div class="year-filter-menu" id="yearFilterMenu">
            <div class="year-filter-option year-filter-option--active" data-year="">
                <span class="year-filter-check">✓</span>All years
            </div>
            ${years.map(y => `
                <div class="year-filter-option" data-year="${y}">
                    <span class="year-filter-check"></span>${y}
                    <span class="year-filter-count">${countByYear[y]} trip${countByYear[y] !== 1 ? 's' : ''}</span>
                </div>
            `).join('')}
        </div>
    `;
    getTopFilterBar().appendChild(wrapper);

    const btn = wrapper.querySelector('#yearFilterBtn');
    const menu = wrapper.querySelector('#yearFilterMenu');

    // The menu overlays the Leaflet map; without this, wheel-scrolling the menu
    // zooms the map underneath instead of scrolling the (overflowing) list.
    L.DomEvent.disableScrollPropagation(menu);
    L.DomEvent.disableClickPropagation(menu);

    btn.addEventListener('click', e => {
        e.stopPropagation();
        closeOtherFilterMenus(menu);
        menu.classList.toggle('open');
        // Escape the (collapsed) settings panel + Leaflet clipping on mobile and keep
        // the list within the viewport — same handling as the country menu.
        if (menu.classList.contains('open')) clampMenuToViewport(menu);
    });
    document.addEventListener('click', () => menu.classList.remove('open'));
    menu.addEventListener('click', e => e.stopPropagation());

    wrapper.querySelectorAll('.year-filter-option').forEach(opt => {
        opt.addEventListener('click', () => {
            const year = opt.dataset.year ? parseInt(opt.dataset.year) : null;
            setYearFilter(year, wrapper);
            menu.classList.remove('open');
        });
    });

    // The menu is rebuilt showing "All years" active, but activeYearFilter survives
    // rebuilds (unlock/lock) — re-apply it so the control never disagrees with what
    // the map is actually filtering. A year that no longer exists resets to all.
    if (activeYearFilter) {
        setYearFilter(years.includes(activeYearFilter) ? activeYearFilter : null, wrapper);
    }
}

function setYearFilter(year, wrapper) {
    activeYearFilter = year;
    const label = wrapper.querySelector('#yearFilterLabel');
    label.textContent = year ? String(year) : 'All years';

    wrapper.querySelectorAll('.year-filter-option').forEach(opt => {
        const optYear = opt.dataset.year ? parseInt(opt.dataset.year) : null;
        const active = optYear === year;
        opt.classList.toggle('year-filter-option--active', active);
        opt.querySelector('.year-filter-check').textContent = active ? '✓' : '';
    });

    updateSettingsDot();
    syncVisibleTripLayers({ fit: true });
}

function initCountryFilter() {
    rebuildCountryFilter();
}

/**
 * (Re)build the country dropdown from the trips currently loaded onto the map.
 * Rebuilt after unlock/lock so newly available (or removed) countries appear.
 * The active selection is preserved across rebuilds.
 */
function rebuildCountryFilter() {
    const existing = document.querySelector('.country-filter-wrapper');
    if (existing) existing.remove();

    const countByCountry = {};
    allTrips.forEach(t => {
        (t.countries || []).forEach(cc => {
            countByCountry[cc] = (countByCountry[cc] || 0) + 1;
        });
    });

    const countries = Object.keys(countByCountry)
        .map(cc => ({
            code: cc,
            name: countryName(cc),
            count: countByCountry[cc]
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

    if (countries.length < 2) return;

    const wrapper = document.createElement('div');
    wrapper.className = 'country-filter-wrapper';
    wrapper.innerHTML = `
        <button class="country-filter-btn" id="countryFilterBtn">
            <span id="countryFilterLabel">All countries</span>
            <svg class="country-filter-chevron" viewBox="0 0 10 6" width="10" height="6">
                <path d="M1 1l4 4 4-4" stroke="currentColor" stroke-width="1.5" fill="none" stroke-linecap="round"/>
            </svg>
        </button>
        <div class="country-filter-menu" id="countryFilterMenu">
            <div class="country-filter-actions">
                <button class="country-filter-action-btn" id="countrySelectAll">Select all</button>
                <button class="country-filter-action-btn" id="countrySelectNone">Select none</button>
            </div>
            <div class="country-filter-divider"></div>
            <div class="country-filter-options">
                ${countries.map(c => `
                    <div class="country-filter-option country-filter-option--active" data-country="${c.code}" title="${c.count} trip${c.count !== 1 ? 's' : ''}">
                        <span class="country-filter-check">✓</span>
                        <span class="country-filter-name">${c.name}</span>
                        <span class="country-filter-count">${c.count}</span>
                    </div>
                `).join('')}
            </div>
        </div>
    `;
    getTopFilterBar().appendChild(wrapper);

    const btn = wrapper.querySelector('#countryFilterBtn');
    const menu = wrapper.querySelector('#countryFilterMenu');

    // Stop wheel/click over the menu from reaching the Leaflet map (zoom/pan).
    L.DomEvent.disableScrollPropagation(menu);
    L.DomEvent.disableClickPropagation(menu);

    btn.addEventListener('click', e => {
        e.stopPropagation();
        closeOtherFilterMenus(menu);
        menu.classList.toggle('open');
        if (menu.classList.contains('open')) clampMenuToViewport(menu);
    });
    document.addEventListener('click', () => menu.classList.remove('open'));
    menu.addEventListener('click', e => e.stopPropagation());

    wrapper.querySelector('#countrySelectAll').addEventListener('click', () => {
        activeCountryFilter = null;
        menu.querySelectorAll('.country-filter-option').forEach(opt => {
            opt.classList.add('country-filter-option--active');
            opt.querySelector('.country-filter-check').textContent = '✓';
        });
        updateCountryFilterLabel(wrapper, null);
        syncVisibleTripLayers({ fit: true });
    });

    wrapper.querySelector('#countrySelectNone').addEventListener('click', () => {
        activeCountryFilter = new Set();
        menu.querySelectorAll('.country-filter-option').forEach(opt => {
            opt.classList.remove('country-filter-option--active');
            opt.querySelector('.country-filter-check').textContent = '';
        });
        updateCountryFilterLabel(wrapper, activeCountryFilter);
        syncVisibleTripLayers({ fit: true });
    });

    wrapper.querySelectorAll('.country-filter-option').forEach(opt => {
        opt.addEventListener('click', () => {
            const cc = opt.dataset.country;
            if (!activeCountryFilter) {
                activeCountryFilter = new Set(countries.map(c => c.code));
            }
            if (activeCountryFilter.has(cc)) {
                activeCountryFilter.delete(cc);
                opt.classList.remove('country-filter-option--active');
                opt.querySelector('.country-filter-check').textContent = '';
            } else {
                activeCountryFilter.add(cc);
                opt.classList.add('country-filter-option--active');
                opt.querySelector('.country-filter-check').textContent = '✓';
            }
            if (activeCountryFilter.size === countries.length) {
                activeCountryFilter = null;
            }
            updateCountryFilterLabel(wrapper, activeCountryFilter);
            syncVisibleTripLayers({ fit: true });
        });
    });

    // Restore the active selection across rebuilds (e.g. after unlock/lock).
    if (activeCountryFilter) {
        // Drop any codes no longer present, then normalise a full set back to "all".
        activeCountryFilter = new Set(
            [...activeCountryFilter].filter(cc => cc in countByCountry)
        );
        if (activeCountryFilter.size === countries.length) activeCountryFilter = null;
    }
    wrapper.querySelectorAll('.country-filter-option').forEach(opt => {
        const active = !activeCountryFilter || activeCountryFilter.has(opt.dataset.country);
        opt.classList.toggle('country-filter-option--active', active);
        opt.querySelector('.country-filter-check').textContent = active ? '✓' : '';
    });
    updateCountryFilterLabel(wrapper, activeCountryFilter);
}

function updateCountryFilterLabel(wrapper, filter) {
    updateSettingsDot();
    const label = wrapper.querySelector('#countryFilterLabel');
    if (!filter) {
        label.textContent = 'All countries';
    } else if (filter.size === 0) {
        label.textContent = 'No countries';
    } else {
        label.textContent = `${filter.size} countr${filter.size === 1 ? 'y' : 'ies'}`;
    }
}

function initRouteFilter() {
    const wrapper = document.createElement('div');
    wrapper.className = 'route-filter-wrapper';
    wrapper.innerHTML = `
        <button class="route-filter-btn" data-filter="all">All</button>
        <button class="route-filter-btn" data-filter="gpx">GPX</button>
    `;
    (isMobileControls() ? settingsPanelBody() : document.getElementById('map')).appendChild(wrapper);

    wrapper.querySelectorAll('.route-filter-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.filter === activeRouteFilter);
        btn.addEventListener('click', () => setRouteFilter(btn.dataset.filter, wrapper));
    });
}

function setRouteFilter(filter, wrapper) {
    activeRouteFilter = filter === 'gpx' ? 'gpx' : 'all';
    wrapper.querySelectorAll('.route-filter-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.filter === activeRouteFilter);
    });
    updateSettingsDot();
    syncVisibleTripLayers({ fit: true });
}

// Base layer definitions
const BASE_LAYERS = {
    satellite: {
        label: 'Satellite',
        icon: 'globe',
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
        options: { attribution: 'Tiles &copy; Esri &mdash; Source: Esri, Maxar, Earthstar Geographics' },
        labels: true
    },
    streets: {
        label: 'Streets',
        icon: 'streets',
        // Esri World Street Map: keyless (CARTO basemaps need an API key since Sep 2026)
        url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
        options: { attribution: 'Tiles &copy; Esri &mdash; Source: Esri, HERE, Garmin, USGS, OpenStreetMap contributors' },
        labels: false
    },
    topo: {
        label: 'Topo',
        icon: 'peak',
        url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
        options: { maxZoom: 17, attribution: 'Map data &copy; <a href="https://www.openstreetmap.org/copyright">OSM</a>, <a href="http://viewfinderpanoramas.org">SRTM</a> &bull; Style &copy; <a href="https://opentopomap.org">OpenTopoMap</a>' },
        labels: false
    }
};

const BASE_LAYER_KEY = 'geotagPhotos.baseLayer';
let currentBaseLayer = null;
let labelsLayer = null;

/**
 * Initialize Leaflet map
 */
function initMap() {
    map = L.map('map', {
        center: CONFIG.defaultCenter,
        zoom: CONFIG.defaultZoom,
        zoomControl: true
    });

    map.attributionControl.addAttribution(`&copy; ${new Date().getFullYear()} Ryan McLoughlin, all photos`);

    const saved = localStorage.getItem(BASE_LAYER_KEY) || 'satellite';
    setBaseLayer(saved in BASE_LAYERS ? saved : 'satellite');

    // Relocate the floating controls INTO #map so they share the Leaflet
    // container's compositing layer. Body/map-container-level elements get
    // dropped by iOS Safari when the map re-tiles after a zoom; elements
    // inside #map (like the year/route filters) do not.
    const mapEl = document.getElementById('map');
    ['sidebar-toggle', 'mobile-see-all-trigger'].forEach(id => {
        const el = document.getElementById(id);
        if (el) mapEl.appendChild(el);
    });

    // A tall phone screen fits the whole world's width long before its height, so
    // the first view was a strip of map between two empty bands. On a portrait
    // screen, don't zoom out past the point where the world fills the height.
    const fillHeight = () => {
        const size = map.getSize();
        map.setMinZoom(size.y > size.x ? Math.log2(size.y / 256) : 0);
    };
    fillHeight();
    window.addEventListener('orientationchange', () => setTimeout(fillHeight, 400));

    initMapStyleControl();
    initFitControl();
    initDoubleTapZoom();
    initLayerWatchdog();
    initOverviewMode();

    // Re-measure the map whenever iOS changes the viewport (rotation, address
    // bar show/hide, keyboard). Without this Leaflet keeps a stale size and the
    // tiles render at the wrong offset.
    //
    // Two rules, both of which exist because iOS fires viewport resizes *during*
    // map gestures — the address bar slides away as you pan, and pinch-zooming
    // re-fires it repeatedly:
    //
    //  - pan:false. invalidateSize defaults to pan:true, which shifts the map pane
    //    by half the size delta. Every layer (markers, clusters, routes) is
    //    positioned relative to that pane, so moving it mid-gesture strands them:
    //    the tile layer keeps fetching tiles for wherever the map now thinks it is
    //    and the basemap looks fine, while everything else sits off-screen at the
    //    old origin. That is the map going blank.
    //  - never mid-zoom-animation. During a zoom the pane is under a CSS transform
    //    that Leaflet owns; writing a position into it corrupts the end state the
    //    same way. Defer to zoomend instead — but NOT only to zoomend: iOS can
    //    drop the transitionend that produces it (see forceFinishStuckZoom), so
    //    also retry on a short timer, or the deferred measure is lost forever
    //    and the map keeps rendering at a stale size.
    let resizeRAF, remeasurePending = false, remeasureRetry;
    const remeasure = () => {
        if (map._animatingZoom) {
            remeasurePending = true;
            clearTimeout(remeasureRetry);
            remeasureRetry = setTimeout(remeasure, 400);
            return;
        }
        remeasurePending = false;
        clearTimeout(remeasureRetry);
        cancelAnimationFrame(resizeRAF);
        resizeRAF = requestAnimationFrame(
            () => map.invalidateSize({ animate: false, pan: false }));
    };
    map.on('zoomend', () => {
        if (!remeasurePending) return;
        remeasurePending = false;
        remeasure();
    });
    window.addEventListener('resize', remeasure);
    window.addEventListener('orientationchange', remeasure);
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', remeasure);
    }
}

/**
 * Layer watchdog for the mobile "map goes blank" bug.
 *
 * Counts the markers Leaflet has in the DOM whose position is inside the current
 * view, then counts how many of those actually land inside the container on
 * screen. In a healthy map the two agree. If Leaflet believes markers are in view
 * but not one of them is rendered there, the layer panes have been left behind by
 * a gesture, which is the state where the map shows tiles and nothing else.
 *
 * setView with the current centre and zoom is a no-op for the user but forces
 * Leaflet through _resetView, which re-anchors every pane. Rate-limited, and
 * never run mid-animation, so a normal gesture can't trip it.
 */
function inspectLayerHealth() {
    const rect = map.getContainer().getBoundingClientRect();
    let drift = 0, markers = 0, rendered = 0;
    map.eachLayer(layer => {
        if (!layer._icon || !layer.getLatLng) return;
        const r = layer._icon.getBoundingClientRect();
        if (!r.width) return;
        markers++;
        if (r.right > rect.left && r.left < rect.right
            && r.bottom > rect.top && r.top < rect.bottom) rendered++;
        // Where the icon actually sits vs where Leaflet's own projection says that
        // lat/lng belongs. These are computed from different state, so a pane left
        // behind by a gesture shows up here and cannot cancel itself out. A healthy
        // map reads a few px (icon anchors differ between marker types).
        const want = map.latLngToContainerPoint(layer.getLatLng());
        const d = Math.hypot(r.left + r.width / 2 - rect.left - want.x,
                             r.top + r.height / 2 - rect.top - want.y);
        if (d > drift) drift = d;
    });
    return { markers, rendered, drift: Math.round(drift) };
}

let lastLayerRecovery = 0;

// Cluster animations move icons for a few hundred ms after a zoom, so a big drift
// reading is normal mid-animation. Only a drift that survives the settle delay and
// is far larger than any icon anchor is the stranded state.
const LAYER_DRIFT_LIMIT = 300;

// _animatingZoom is cleared by a transitionend on Leaflet's zoom proxy, and iOS
// Safari drops that event when a transition is interrupted (a new touch mid-
// animation) or the compositor discards the layer. The flag then sticks true
// forever, which used to disarm every safety net at once: the watchdog bailed,
// the deferred invalidateSize waited for a zoomend that never came (stale-size
// tiles covering a fraction of the screen), and the double-tap zoom went dead.
// A real zoom transition is 250 ms, so a flag older than a second is stuck.
// _onZoomTransitionEnd is the handler the lost event should have run: it clears
// the flag, finishes the move and fires zoom/move/moveend, so everything queued
// on those events (remeasure, this watchdog) runs. Returns true while a
// legitimate animation is in flight.
let animatingSince = 0;
function forceFinishStuckZoom() {
    if (!map._animatingZoom) { animatingSince = 0; return false; }
    if (!animatingSince) animatingSince = Date.now();
    if (Date.now() - animatingSince < 1000) return true;
    animatingSince = 0;
    console.warn('Zoom animation stuck (transitionend never fired), force-finishing');
    if (typeof map._onZoomTransitionEnd === 'function') {
        map._onZoomTransitionEnd();
    } else {
        map._animatingZoom = false;
    }
    return false;
}

function checkLayerHealth() {
    if (forceFinishStuckZoom()) return;
    // Stale size: the container changed while every resize path was blocked.
    // Compare Leaflet's cached size against the real element; remeasuring here
    // both fixes the tiles and re-anchors the panes for the checks below.
    const container = map.getContainer();
    const size = map.getSize();
    if (Math.abs(size.x - container.clientWidth) > 1
        || Math.abs(size.y - container.clientHeight) > 1) {
        console.warn(`Map size stale (${size.x}x${size.y} vs `
            + `${container.clientWidth}x${container.clientHeight}), remeasuring`);
        map.invalidateSize({ animate: false, pan: false });
    }
    const health = inspectLayerHealth();
    updateMapDebug(health);
    // Stranded: either measurable drift, or icons exist in the DOM but not one
    // lands inside the container (drift can't be measured if the rects are all
    // stale together). Recovery at the same centre/zoom is invisible, so a
    // false positive here costs nothing.
    const stranded = health.drift >= LAYER_DRIFT_LIMIT
        || (health.markers > 0 && health.rendered === 0);
    if (!stranded) return;
    if (Date.now() - lastLayerRecovery < 3000) return;
    lastLayerRecovery = Date.now();
    console.warn(`Map layers stranded (${health.drift}px drift, `
        + `${health.rendered}/${health.markers} icons on screen), resetting view`);
    // reset:true is what does the work. Without it setView takes the animated-pan
    // path, sees a zero offset for the unchanged centre and returns early, never
    // reaching _resetView. With it, Leaflet re-anchors every pane and repositions
    // the layers, which is invisible to the user at the same centre and zoom.
    map.setView(map.getCenter(), map.getZoom(), { reset: true });
}

/**
 * ?mapdebug=1 — a readout of the same counts, so a failure that only happens on a
 * real phone can be identified without a debugger. "in view" vs "rendered"
 * disagreeing means the panes are misplaced; agreeing while the screen looks
 * empty means the elements are in the right place and the browser is not
 * painting them.
 */
function updateMapDebug(health) {
    const el = document.getElementById('map-debug');
    if (!el) return;
    const pos = L.DomUtil.getPosition(map._mapPane) || { x: 0, y: 0 };
    const size = map.getSize();
    el.textContent = `z${map.getZoom().toFixed(1)}  drift ${health.drift}px  `
        + `on screen ${health.rendered}/${health.markers}  `
        + `anim ${map._animatingZoom ? 1 : 0}  `
        + `size ${size.x}x${size.y}  `
        + `pane ${Math.round(pos.x)},${Math.round(pos.y)}  `
        + `icons ${document.querySelectorAll('.leaflet-marker-pane > *').length}  `
        + `paths ${document.querySelectorAll('.leaflet-overlay-pane path').length}`;
}

function initLayerWatchdog() {
    if (new URLSearchParams(location.search).get('mapdebug')) {
        const el = document.createElement('div');
        el.id = 'map-debug';
        document.getElementById('map').appendChild(el);
    }
    let timer;
    const schedule = () => {
        clearTimeout(timer);
        // Long enough for the cluster group's own animations to finish.
        timer = setTimeout(checkLayerHealth, 700);
    };
    map.on('zoomend moveend', schedule);
    // Backstop poll: the stranded state can arrive with no further map events
    // (a viewport resize mid-gesture, a dropped transitionend), and a stuck
    // _animatingZoom suppresses the very zoomend/moveend this hangs off.
    setInterval(() => { if (!document.hidden) checkLayerHealth(); }, 2000);
}

function initDoubleTapZoom() {
    let lastTap = 0;
    let lastPoint = null;

    map.getContainer().addEventListener('touchend', function(e) {
        if (e.touches.length > 0) return;
        if (e.changedTouches.length !== 1) return;
        // A zoom animation owns the map pane until it finishes. Starting another
        // zoom from a raw touch handler mid-flight leaves the panes stranded (see
        // the remeasure notes in initMap), which is easy to trigger by tapping
        // straight after a pinch.
        if (map._animatingZoom) return;

        const touch = e.changedTouches[0];
        const now = Date.now();
        const timeDiff = now - lastTap;
        const point = L.point(touch.clientX, touch.clientY);
        const isClose = lastPoint && point.distanceTo(lastPoint) < 40;
        const isDoubleTap = timeDiff > 30 && timeDiff < 350 && isClose;

        // Don't zoom when tapping markers, popups, or buttons
        const isInteractive = !!e.target.closest('.photo-marker-icon, .leaflet-popup, button, a, input');

        if (isDoubleTap && !isInteractive) {
            const rect = map.getContainer().getBoundingClientRect();
            const containerPoint = L.point(touch.clientX - rect.left, touch.clientY - rect.top);
            map.setZoomAround(containerPoint, map.getZoom() + 1);
            e.preventDefault();
            lastTap = 0;
            lastPoint = null;
        } else {
            lastTap = now;
            lastPoint = point;
        }
    }, { passive: false });
}

function setBaseLayer(key) {
    const def = BASE_LAYERS[key];
    if (!def) return;
    if (currentBaseLayer) map.removeLayer(currentBaseLayer);
    if (labelsLayer) { map.removeLayer(labelsLayer); labelsLayer = null; }
    currentBaseLayer = L.tileLayer(def.url, { ...def.options, maxZoom: CONFIG.maxZoom }).addTo(map);
    if (def.labels) {
        // Esri's place-name + border overlay for imagery (keyless, like the imagery itself)
        labelsLayer = L.tileLayer(
            'https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}',
            { maxZoom: CONFIG.maxZoom, pane: 'overlayPane' }
        ).addTo(map);
    }
    localStorage.setItem(BASE_LAYER_KEY, key);
    document.querySelectorAll('.map-style-btn').forEach(btn => {
        btn.classList.toggle('active', btn.dataset.layer === key);
    });
}

function initMapStyleControl() {
    const ctrl = document.createElement('div');
    ctrl.className = 'map-style-control';
    const current = localStorage.getItem(BASE_LAYER_KEY) || 'satellite';
    ctrl.innerHTML = Object.entries(BASE_LAYERS).map(([key, def]) => `
        <button class="map-style-btn${current === key ? ' active' : ''}" data-layer="${key}" title="${def.label}">
            <i class="ico ico-${def.icon} map-style-icon"></i>
            <span class="map-style-label">${def.label}</span>
        </button>
    `).join('');
    ctrl.querySelectorAll('.map-style-btn').forEach(btn =>
        btn.addEventListener('click', () => setBaseLayer(btn.dataset.layer))
    );
    // Append inside #map so it shares the Leaflet container's compositing
    // layer and survives iOS re-tiling repaints.
    document.getElementById('map').appendChild(ctrl);
}

/**
 * "Fit to screen" button under the zoom controls: one click back to the
 * framing the map opened with (whatever trips the current filters show).
 */
function initFitControl() {
    const FitControl = L.Control.extend({
        options: { position: 'topleft' },
        onAdd() {
            const bar = L.DomUtil.create('div', 'leaflet-bar leaflet-control map-fit-control');
            const btn = L.DomUtil.create('a', '', bar);
            btn.href = '#';
            btn.title = 'Fit to screen';
            btn.setAttribute('role', 'button');
            btn.setAttribute('aria-label', 'Fit to screen');
            btn.innerHTML = `
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
                    <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" fill="none"
                          stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
                </svg>`;
            L.DomEvent.disableClickPropagation(bar);
            L.DomEvent.on(btn, 'click', e => {
                L.DomEvent.preventDefault(e);
                fitMapToBounds();
            });
            return bar;
        }
    });
    map.addControl(new FitControl());
}

/**
 * Flag the map container while zoomed out to overview level; the CSS uses it
 * to shrink clusters, thumbnails and coverage pins so the routes stay legible.
 */
function initOverviewMode() {
    const el = map.getContainer();
    const sync = () => el.classList.toggle('map-overview', map.getZoom() <= CONFIG.overviewMaxZoom);
    sync();
    map.on('zoomend', sync);
}

function makeClusterGroup(color) {
    const group = L.markerClusterGroup({
        maxClusterRadius: zoom => zoom < CONFIG.minClusteringZoom ? 1 : CONFIG.clusterRadius,
        disableClusteringAtZoom: CONFIG.disableClusteringAtZoom,
        spiderfyOnMaxZoom: false,
        showCoverageOnHover: false,
        zoomToBoundsOnClick: true,
        animate: true,
        animateAddingMarkers: false,
        iconCreateFunction: cluster => createClusterIcon(cluster, color)
    });
    attachClusterPeek(group, color);
    return group;
}

/**
 * Cluster icon, filled with the trip's route colour so each count reads as part
 * of its line. The count is the number of places (child markers), not photos.
 */
function createClusterIcon(cluster, color) {
    const count = cluster.getChildCount();
    let size = 'small';

    if (count >= 10) size = 'large';
    else if (count >= 5) size = 'medium';

    return L.divIcon({
        html: `<div style="--trip-color:${color}">${count}</div>`,
        className: `marker-cluster marker-cluster-${size}`,
        iconSize: L.point(40, 40)
    });
}

/**
 * Hovering a cluster shows a small grid of thumbnails sampled across its photos,
 * so you can see what's there without clicking. Pointer devices only: on touch
 * there is no hover, and a tap still zooms into the cluster as before.
 */
const PEEK_MAX_THUMBS = 6;

function attachClusterPeek(group, color) {
    if (!window.matchMedia('(hover: hover)').matches) return;
    let tip = null;
    const close = () => {
        if (tip) { map.removeLayer(tip); tip = null; }
    };
    group.on('clustermouseover', e => {
        const markers = e.layer.getAllChildMarkers();
        const photos = markers.flatMap(m => m.photoData || []);
        if (!photos.length) return;
        const n = Math.min(PEEK_MAX_THUMBS, photos.length);
        const thumbs = Array.from({ length: n }, (_, i) => photos[Math.floor(i * photos.length / n)])
            .map(p => `<img src="${resolveUrl(p.tripPath, p.thumbnail)}" alt="" decoding="async">`)
            .join('');
        // Open downward when the cluster is too near the top edge to fit above it.
        const below = map.latLngToContainerPoint(e.layer.getLatLng()).y < 230;
        close();
        tip = L.tooltip({
            className: 'cluster-peek',
            direction: below ? 'bottom' : 'top',
            offset: L.point(0, below ? 16 : -16),
            opacity: 1
        })
            .setLatLng(e.layer.getLatLng())
            .setContent(
                `<div class="cluster-peek-card">` +
                `<div class="cluster-peek-grid cluster-peek-n${Math.min(n, 3)}">${thumbs}</div>` +
                `<div class="cluster-peek-cap" style="--trip-color:${color}"><i></i>` +
                `<b>${photos.length} photos · ${markers.length} places</b>` +
                `<span>${escapeHtml(photos[0].tripName || '')}</span></div></div>`)
            .addTo(map);
    });
    group.on('clustermouseout clusterclick', close);
    map.on('zoomstart movestart', close);
}

/**
 * Load trip manifest and route data
 */
async function loadTripData() {
    try {
        let basePath = (typeof VIEW_CONFIG !== 'undefined' && VIEW_CONFIG.basePath) || '';
        // ?library=phone -> local-only mirror dataset under web/phone/ (never deployed)
        const phoneLibrary = new URLSearchParams(location.search).get('library') === 'phone';
        if (!phoneLibrary) {
            // Landing-page totals for the sidebar; fetched alongside the trips and
            // applied whenever they arrive (the sidebar is fine without them).
            fetch(`${basePath}collections/site_stats.json?t=${Date.now()}`)
                .then(r => (r.ok ? r.json() : null))
                .then(st => { if (st) { siteStats = st; updateTripInfo(); } })
                .catch(() => {});
        }
        if (phoneLibrary) basePath += 'phone/';

        const indexResponse = await fetch(`${basePath}trips/index.json?t=${Date.now()}`);
        const index = await indexResponse.json();
        // Phone library: hide non-trip month buckets unless the Non-trip filter is on.
        allTripsMeta = window.NonTrip ? window.NonTrip.filterTrips(index.trips) : index.trips;

        let trips = [...allTripsMeta];

        // Filter by VIEW_CONFIG (year/trip pages)
        if (typeof VIEW_CONFIG !== 'undefined') {
            if (VIEW_CONFIG.mode === 'year' && VIEW_CONFIG.year) {
                trips = trips.filter(t => (t.year || new Date(t.dates.start).getFullYear()) === VIEW_CONFIG.year);
            } else if (VIEW_CONFIG.mode === 'trip' && VIEW_CONFIG.tripId) {
                trips = trips.filter(t => t.id === VIEW_CONFIG.tripId);
            } else if (VIEW_CONFIG.mode === 'collection' && VIEW_CONFIG.collection) {
                // Collection-filtered map (e.g. one province from the China hub):
                // show only the photos referenced by the collection facet/subtile.
                let cRes = null;
                if (checkAllAccess()) {
                    try {
                        const r = await fetch(`${basePath}collections/${VIEW_CONFIG.collection}.all.json?t=${Date.now()}`);
                        if (r.ok) cRes = r;
                    } catch (e) { /* fall through to the public file */ }
                }
                if (!cRes) cRes = await fetch(`${basePath}collections/${VIEW_CONFIG.collection}.json?t=${Date.now()}`);
                const cData = await cRes.json();
                const tile = (cData.tiles || []).find(t => t.id === VIEW_CONFIG.facet);
                const node = VIEW_CONFIG.sub
                    ? ((tile && tile.subtiles) || []).find(s => s.id === VIEW_CONFIG.sub)
                    : tile;
                const refs = (node && node.photos) || [];
                const pf = new Map();
                refs.forEach(r => {
                    if (!pf.has(r.trip)) pf.set(r.trip, new Set());
                    pf.get(r.trip).add(r.id);
                });
                window._collectionPhotoFilter = pf;
                if (!VIEW_CONFIG.filterTitle && node) VIEW_CONFIG.filterTitle = node.title;
                trips = trips.filter(t => pf.has(t.id));
            }
        }

        // Always hide private trips unless user has all_access cookie
        if (!checkAllAccess()) {
            trips = trips.filter(t => t.public !== false);
        }

        if (trips.length === 0) {
            document.getElementById('trip-name').textContent = 'No trips found';
            await syncPrivateCoverage();   // gated places still show as plain pins
            fitMapToBounds();
            return;
        }

        // Frame every pin straight away from the bounds stamped in the index, rather
        // than sitting on a default view until all trips have loaded and then jumping.
        const framed = await fitToIndexBounds(trips);
        focusAtParam();

        // Fetch the trips' data a few at a time in parallel; they are still built
        // one by one in index order, so colours and layering are unchanged.
        const prefetched = prefetchTrips(trips, basePath, 8);
        for (const trip of trips) {
            try {
                await loadSingleTrip(trip, basePath, prefetched.get(trip.id));
            } catch (e) {
                console.warn(`Skipped trip ${trip.id}:`, e.message);
            }
        }

        // Build the cross-cluster paging chain now, so the popup ‹ › navigation
        // works on first click without needing to touch a filter first. (Filter
        // changes rebuild it via syncVisibleTripLayers; initial load doesn't go
        // through there.)
        rebuildGlobalSiblingChain();
        updateTripInfo();
        await syncPrivateCoverage();
        // Already framed from the index: only refit if something ended up off-screen.
        if (!focusAtParam()) fitMapToBounds({ onlyIfOffscreen: framed });

    } catch (error) {
        console.error('Failed to load trip data:', error);
        document.getElementById('trip-name').textContent = 'Error loading trip data';
    }
}

/**
 * Fetch and render a single trip's manifest + route onto the map.
 */
async function loadSingleTrip(trip, basePath, prefetched) {
    if (basePath === undefined) {
        basePath = (typeof VIEW_CONFIG !== 'undefined' && VIEW_CONFIG.basePath) || '';
        if (new URLSearchParams(location.search).get('library') === 'phone') basePath += 'phone/';
    }
    const colorIndex = allTrips.length;
    const tripPath = `${basePath}${trip.path}`;
    const color = CONFIG.routeColors[colorIndex % CONFIG.routeColors.length];

    // Placeholder ("Photos pending") trip: visited but not edited yet, so it has no
    // manifest/route. Drop greyed pins at trip.location (or trip.locations) and register it like any
    // other trip so it counts toward the on-map country tally (updateTripInfo folds in
    // trip.countries). It has no photo markers, so visibleMarkersForTrip returns [].
    if (trip.pending) {
        const markers = L.featureGroup();
        const locations = Array.isArray(trip.locations)
            ? trip.locations
            : (Array.isArray(trip.location) ? [{ location: trip.location }] : []);
        locations.forEach(({ name, location }) => {
            if (!Array.isArray(location) || location.length !== 2) return;
            const title = name ? `${trip.name} · ${name}` : trip.name;
            L.marker(location, { icon: createPendingIcon(), keyboard: false })
                .bindPopup(`<div class="pending-popup"><strong>${title}</strong>` +
                           `<span>Photos pending</span></div>`)
                .addTo(markers);
        });
        // A placeholder can still carry a route (GPX merged, photos not edited yet).
        // Draw the line now; the photo clusters arrive when the trip is processed.
        let route = L.featureGroup();
        if (trip.route) {
            try {
                const res = await fetch(`${tripPath}/route.geojson?t=${Date.now()}`);
                if (res.ok) route = buildRouteLayer(await res.json(), color, trip);
            } catch (e) {
                console.warn(`No route for pending trip ${trip.id}:`, e.message);
            }
        }
        tripLayers[trip.id] = {
            route,
            markers,
            color,
            hasGpx: Boolean(trip.route),
            visible: true,
            pending: true,
        };
        allTrips.push(trip);
        allManifests.push({ tripId: trip.id, photos: [], clusters: [] });
        loadedTripIds.add(trip.id);
        if (shouldDisplayTrip(trip)) {
            tripLayers[trip.id].route.addTo(map);
            tripLayers[trip.id].markers.addTo(map);
        }
        return;
    }

    let manifest, routeData;
    if (prefetched) {
        [manifest, routeData] = await prefetched;
    } else {
        const [manifestRes, routeRes] = await Promise.all([
            fetch(`${tripPath}/manifest.json?t=${Date.now()}`),
            fetch(`${tripPath}/route.geojson?t=${Date.now()}`)
        ]);
        manifest = await manifestRes.json();
        routeData = await routeRes.json();
    }

    // A filtered manifest omits some photos; unlocked sessions fetch the full one.
    if (manifest.filtered && checkAllAccess()) {
        try {
            const fullRes = await fetch(`${tripPath}/manifest.all.json?t=${Date.now()}`);
            if (fullRes.ok) {
                manifest = await fullRes.json();
                manifest.upgraded = true;   // so re-locking knows to downgrade it
            }
        } catch (e) { /* keep the filtered manifest */ }
    }

    manifest.tripId = trip.id;
    manifest.tripIndex = colorIndex;
    manifest.tripPath = tripPath;

    // Collection mode: keep only the photos in the collection's filter set, trim
    // clusters accordingly, and skip the route (a whole-trip route is noise when
    // viewing e.g. a single province's photos).
    const pf = window._collectionPhotoFilter;
    const inCollectionMode = Boolean(pf && pf.has(trip.id));
    if (inCollectionMode) {
        const allow = pf.get(trip.id);
        manifest.photos = manifest.photos.filter(p => allow.has(p.id));
        manifest.clusters = (manifest.clusters || [])
            .map(c => Object.assign({}, c, { photo_ids: (c.photo_ids || []).filter(id => allow.has(id)) }))
            .filter(c => c.photo_ids.length > 0);
    }

    const hasGpx = Boolean(manifest.source && manifest.source.gpx_path);
    tripLayers[trip.id] = {
        route: inCollectionMode ? L.featureGroup() : buildRouteLayer(routeData, color, trip),
        markers: buildMarkerLayer(manifest, hasGpx),
        color,
        hasGpx,
        visible: true,
    };

    allTrips.push(trip);
    allManifests.push(manifest);
    loadedTripIds.add(trip.id);

    // One trip on the map: its "Day N" raw folders as day badges + a Days list.
    if (window.TripDays && typeof VIEW_CONFIG !== 'undefined' && VIEW_CONFIG.mode === 'trip' && !inCollectionMode) {
        TripDays.addToMap(map, manifest, trip, color);
    }

    if (shouldDisplayTrip(trip)) {
        tripLayers[trip.id].route.addTo(map);
        tripLayers[trip.id].markers.addTo(map);
    }
}

/**
 * Swap a loaded trip's manifest + marker layer in place: unlock upgrades to the
 * full manifest, re-locking downgrades back to the public subset. In-place (rather
 * than remove-and-reload) so the trip keeps its color and position in the chain.
 */
async function swapTripManifest(tripId, variant) {
    const idx = allManifests.findIndex(m => m.tripId === tripId);
    const old = idx >= 0 ? allManifests[idx] : null;
    const layer = tripLayers[tripId];
    if (!old || !layer || !old.tripPath) return;

    const res = await fetch(`${old.tripPath}/${variant}?t=${Date.now()}`);
    if (!res.ok) return;
    const manifest = await res.json();
    manifest.tripId = old.tripId;
    manifest.tripIndex = old.tripIndex;
    manifest.tripPath = old.tripPath;
    manifest.upgraded = variant === 'manifest.all.json';

    // Collection mode: re-apply the collection's photo filter (mirrors loadSingleTrip).
    const pf = window._collectionPhotoFilter;
    if (pf && pf.has(tripId)) {
        const allow = pf.get(tripId);
        manifest.photos = manifest.photos.filter(p => allow.has(p.id));
        manifest.clusters = (manifest.clusters || [])
            .map(c => Object.assign({}, c, { photo_ids: (c.photo_ids || []).filter(id => allow.has(id)) }))
            .filter(c => c.photo_ids.length > 0);
    }

    const wasShown = map.hasLayer(layer.markers);
    map.removeLayer(layer.markers);
    layer.markers = buildMarkerLayer(manifest, layer.hasGpx);
    if (wasShown) layer.markers.addTo(map);
    allManifests[idx] = manifest;
}

/**
 * Load non-public trips after the user has unlocked all-access.
 * Called by sidebar after successful /auth-all.
 */
async function unlockAllAccess() {
    const basePath = (typeof VIEW_CONFIG !== 'undefined' && VIEW_CONFIG.basePath) || '';
    const unloaded = allTripsMeta.filter(t => !loadedTripIds.has(t.id));
    // Mixed trips already on the map were loaded with their filtered (public-subset)
    // manifest — unlocking must upgrade those in place, not just add missing trips.
    const filteredIds = allManifests.filter(m => m.filtered).map(m => m.tripId);
    if (unloaded.length === 0 && filteredIds.length === 0) return;

    for (const trip of unloaded) {
        // Resilient: one trip failing to load must not block the rest.
        try {
            await loadSingleTrip(trip, basePath);
        } catch (e) {
            console.error(`Failed to load trip ${trip.id}:`, e);
        }
    }
    for (const tripId of filteredIds) {
        try {
            await swapTripManifest(tripId, 'manifest.all.json');
        } catch (e) {
            console.error(`Failed to upgrade trip ${tripId}:`, e);
        }
    }

    initYearFilter();        // 2018 etc. are entirely private — surface them now
    initNonTripFilter();
    rebuildCountryFilter();
    syncControlsLayout();     // re-home the rebuilt pills (mobile panel vs desktop bar)
    syncVisibleTripLayers({ fit: true });   // filters, paging chain, counts, lightbox
    updateMobileSeeAll();
}
window.unlockAllAccess = unlockAllAccess;

/**
 * Remove non-public trips from the map when user returns to public-only view.
 */
async function lockAllAccess() {
    const nonPublicIds = new Set(
        allTripsMeta.filter(t => t.public === false).map(t => t.id)
    );
    // Mixed trips whose manifest was upgraded to the full set must be downgraded
    // back to the public subset, or their gated photos stay visible after re-lock.
    const upgradedIds = allManifests.filter(m => m.upgraded).map(m => m.tripId);
    if (nonPublicIds.size === 0 && upgradedIds.length === 0) return;

    for (const tripId of nonPublicIds) {
        if (tripLayers[tripId]) {
            map.removeLayer(tripLayers[tripId].route);
            map.removeLayer(tripLayers[tripId].markers);
            delete tripLayers[tripId];
        }
        loadedTripIds.delete(tripId);
    }

    allTrips = allTrips.filter(t => !nonPublicIds.has(t.id));
    allManifests = allManifests.filter(m => !nonPublicIds.has(m.tripId));

    for (const tripId of upgradedIds) {
        if (nonPublicIds.has(tripId)) continue;
        try {
            await swapTripManifest(tripId, 'manifest.json');
        } catch (e) {
            console.error(`Failed to downgrade trip ${tripId}:`, e);
        }
    }

    initYearFilter();        // drop years that were only private
    initNonTripFilter();
    rebuildCountryFilter();
    syncControlsLayout();     // re-home the rebuilt pills (mobile panel vs desktop bar)
    syncVisibleTripLayers({ fit: true });   // filters, paging chain, counts, lightbox
    updateMobileSeeAll();
}
window.lockAllAccess = lockAllAccess;

/**
 * Update trip info overlay (reflects only currently-visible trips)
 */
function updateTripInfo() {
    const visibleTrips = allTrips.filter(shouldDisplayTrip);
    // Count photos and countries from the markers actually shown, so the totals
    // stay accurate when a country filter hides part of a multi-country trip.
    let totalPhotos = 0;
    const uniqueCountries = new Set();
    visibleTrips.forEach(trip => {
        const markers = visibleMarkersForTrip(trip);
        markers.forEach(m => {
            totalPhotos += m.photoData.length;
            if (m.country) uniqueCountries.add(m.country);
        });
        // trip.countries (from GPX route) covers countries with no photo clusters.
        (trip.countries || []).forEach(c => uniqueCountries.add(c));
    });
    const viewConfig = typeof VIEW_CONFIG !== 'undefined' ? VIEW_CONFIG : { mode: 'all' };

    let titleText = '';
    let subtitleText = '';
    // Unfiltered all-trips overview: show the all-time totals from the landing
    // page (site_stats.json), with the photo line reading "shown / every photo".
    const overview = Boolean(siteStats) && (viewConfig.mode || 'all') === 'all' &&
        !activeYearFilter && !activeCountryFilter && visibleTrips.length !== 1;

    if (viewConfig.mode === 'collection' && viewConfig.filterTitle) {
        titleText = viewConfig.filterTitle;
        subtitleText = `${visibleTrips.length} trip${visibleTrips.length === 1 ? '' : 's'}`;
    } else if (visibleTrips.length === 1) {
        titleText = visibleTrips[0].name;
        subtitleText = `${formatDate(visibleTrips[0].dates.start)} – ${formatDate(visibleTrips[0].dates.end)}`;
    } else if (viewConfig.mode === 'year' && viewConfig.year) {
        titleText = `${viewConfig.year}`;
        subtitleText = `${visibleTrips.length} trips`;
    } else {
        titleText = `${overview && siteStats.trips ? siteStats.trips : visibleTrips.length} Trips`;
        subtitleText = '';
    }

    document.getElementById('trip-name').textContent = titleText;
    document.getElementById('trip-dates').textContent = subtitleText;

    const allPhotos = overview ? siteStats.photos : null;
    document.getElementById('photo-count').textContent = allPhotos && allPhotos !== totalPhotos
        ? `${totalPhotos.toLocaleString()} / ${allPhotos.toLocaleString()} photos visible`
        : `${totalPhotos.toLocaleString()} photos`;

    // Countries visited but still entirely off the map. Albania, Belgium, Bosnia, Bulgaria,
    // Croatia, Luxembourg, Netherlands and Tunisia now have placeholder pins (config/trips.json
    // pending trips), so they count as "on map" and have moved out of this list.
    const PENDING_COUNTRIES = [
        'Ireland','Montenegro','Slovakia',
    ];
    const TOTAL_COUNTRIES = 57;

    // One full list: every trip's countries (private ones included; the index
    // already lists them) plus those still to come, regardless of filters.
    const names = new Set(PENDING_COUNTRIES);
    allTripsMeta.forEach(t => (t.countries || []).forEach(c => names.add(countryName(c))));
    allManifests.forEach(m => (m.clusters || []).forEach(c => { if (c.country) names.add(countryName(c.country)); }));

    const summaryEl = document.getElementById('country-summary');
    const countryListEl = document.getElementById('country-list');
    if (summaryEl) summaryEl.textContent = `${TOTAL_COUNTRIES} countries visited`;
    if (countryListEl) countryListEl.textContent = [...names].sort().join(', ');
}

/**
 * Format date for display
 */
function formatDate(dateStr) {
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
    });
}

/**
 * Build a polyline layer for a trip's GPX route.
 */
function buildRouteLayer(routeData, color, trip) {
    const casing = L.geoJSON(routeData, {
        interactive: false,
        style: { ...CONFIG.routeCasing, lineCap: 'round', lineJoin: 'round' }
    });
    // A trip can be several separate road trips (features tagged with `part`): each
    // part gets the next palette colour after the trip's own and its own label/km.
    const base = Math.max(0, CONFIG.routeColors.indexOf(color));
    const colorFor = f => {
        const part = f && f.properties && f.properties.part;
        return part ? CONFIG.routeColors[(base + part) % CONFIG.routeColors.length] : color;
    };
    const kmLine = km => `<span class="route-tooltip-km">${Number(km).toLocaleString('en-GB')} km road trip</span>`;
    const labelFor = f => {
        const partLabel = f && f.properties && f.properties.part_label;
        if (partLabel) {
            const km = (trip.road_km_parts || {})[partLabel];
            return `${trip.name}: ${partLabel}${km ? kmLine(km) : ''}`;
        }
        return trip.road_km ? `${trip.name}${kmLine(trip.road_km)}` : trip.name;
    };
    const line = L.geoJSON(routeData, {
        interactive: false,
        style: f => ({
            color: colorFor(f),
            weight: CONFIG.routeWeight,
            opacity: CONFIG.routeOpacity,
            lineCap: 'round',
            lineJoin: 'round'
        })
    });
    // The drawn line is only a few pixels wide, so hovering it took pixel-perfect
    // aim. An invisible, much wider copy on top catches the pointer instead.
    const hit = L.geoJSON(routeData, {
        style: f => ({ color: colorFor(f), weight: CONFIG.routeHitWeight, opacity: 0, lineCap: 'round', lineJoin: 'round' }),
        onEachFeature: (f, layer) => layer.bindTooltip(labelFor(f),
            { permanent: false, sticky: true, className: 'route-tooltip' })
    });
    // Casing first so the coloured line draws on top of it; the hit line goes last.
    return L.featureGroup([casing, line, hit]);
}

/**
 * Build a MarkerClusterGroup for a single trip's photos.
 */
function buildMarkerLayer(manifest, hasGpx) {
    const color = CONFIG.routeColors[manifest.tripIndex % CONFIG.routeColors.length];
    const group = makeClusterGroup(color);
    const photoLookup = {};
    manifest.photos.forEach(photo => {
        photo.tripName = manifest.trip_name;
        photo.tripIndex = manifest.tripIndex;
        photo.tripId = manifest.tripId;
        photo.tripPath = manifest.tripPath;
        photoLookup[photo.id] = photo;
    });

    // Build a marker per cluster. They start unattached to the group — membership
    // is applied by refreshMarkerGroup(), which honours the active country filter
    // so multi-country trips only show markers for the selected countries.
    const allMarkers = manifest.clusters.map(cluster => {
        const photos = cluster.photo_ids.map(id => photoLookup[id]);
        const thumbnailUrl = resolveUrl(manifest.tripPath, photos[0].thumbnail);
        const marker = L.marker([cluster.lat, cluster.lon]);
        // maxWidth overrides Leaflet's 300px default ceiling so the wider
        // cluster popup (see .cluster-popup in styles.css) isn't clamped.
        marker.bindPopup(() => buildMarkerPopup(marker), { maxWidth: 560 });
        marker.on('click', () => {
            if (window.SiteAnalytics) SiteAnalytics.track('map_marker_click', {
                trip: manifest.tripId, cluster: String(cluster.id || cluster.photo_ids[0])
            });
        });
        marker.photoData = photos;
        marker.locationName = window.TripDays ? TripDays.pretty(cluster.location) : cluster.location;
        marker.country = cluster.country || null;
        marker._clusterGroup = group;
        marker._pendingPage = 0;
        marker._photoCount = photos.length;
        marker._thumbnailUrl = thumbnailUrl;
        return marker;
    });
    group._allMarkers = allMarkers;
    group._hasGpx = hasGpx;
    // Round trips (start == end, e.g. an out-and-back from a home base) have no
    // meaningful first/last stop — suppress START/END badges so they don't land on
    // the turnaround point.
    group._roundTrip = Boolean(manifest.round_trip);
    refreshMarkerGroup(group);
    return group;
}

/**
 * Does this marker's cluster belong to a currently-selected country?
 * Clusters without a country code (older data) are always kept so nothing
 * silently disappears.
 */
function markerMatchesCountryFilter(marker) {
    if (!activeCountryFilter) return true;
    if (!marker.country) return true;
    return activeCountryFilter.has(marker.country);
}

/**
 * Rebuild a cluster group's membership from its full marker set, keeping only
 * markers that pass the country filter. Endpoint rings (start/end) are per-trip
 * and recomputed here over the visible subset. The cross-cluster paging chain is
 * GLOBAL (spans all visible trips) and rebuilt separately in
 * rebuildGlobalSiblingChain after every group has been refreshed.
 */
function refreshMarkerGroup(group) {
    const all = group._allMarkers || [];
    const visible = all.filter(markerMatchesCountryFilter);
    group.clearLayers();
    const lastIdx = visible.length - 1;
    visible.forEach((marker, i) => {
        // Only flag start/end for GPX trips where route order is meaningful,
        // and only when there's more than one stop.
        let endpoint = null;
        if (group._hasGpx && !group._roundTrip && lastIdx > 0) {
            if (i === 0) endpoint = 'start';
            else if (i === lastIdx) endpoint = 'end';
        }
        marker.setIcon(createPhotoIcon(marker._photoCount, marker._thumbnailUrl, endpoint));
    });
    group.addLayers(visible);
}

/**
 * Build one ordered sibling chain spanning every currently-displayed cluster
 * across ALL visible trips — each trip in allTrips order, its markers in route
 * order (START→END), country-filtered. Cross-cluster paging then flows
 * continuously from one trip's END into the next trip's START, wrapping at the
 * global ends so it never dead-ends. (START/END badges stay per-trip.)
 */
function rebuildGlobalSiblingChain() {
    const chain = [];
    allTrips.forEach(trip => {
        if (!shouldDisplayTrip(trip)) return;
        const layer = tripLayers[trip.id];
        if (!layer) return;
        (layer.markers._allMarkers || [])
            .filter(markerMatchesCountryFilter)
            .forEach(m => chain.push(m));
    });
    chain.forEach((m, i) => { m._sibs = chain; m._sibIdx = i; });
}

/**
 * Build the popup content for a marker, honouring a pending start page set by
 * cross-cluster navigation. Single-photo clusters and multi-photo clusters both
 * support paging onward to the adjacent cluster.
 */
function buildMarkerPopup(marker) {
    let startPage = marker._pendingPage;
    marker._pendingPage = 0; // consume; default for a fresh marker click
    if (marker.photoData.length === 1) {
        return createSinglePhotoPopup(marker);
    }
    return createMultiPhotoPopup(marker, startPage);
}

/**
 * Open an adjacent cluster's popup. dir +1 = next (opens at first page),
 * dir -1 = previous (opens at its last page). Uses zoomToShowLayer so the
 * target marker is revealed even if currently collapsed inside a cluster bubble.
 * Returns true if a sibling existed in that direction.
 */
function openSiblingCluster(marker, dir) {
    const sibs = marker._sibs;
    if (!sibs || sibs.length < 2) return false;
    // The chain spans all visible trips, so next/prev flows from one trip's END
    // straight into the next trip's START. Wrap around at the global ends (past the
    // very last cluster → back to the very first), so navigation never dead-ends.
    const n = sibs.length;
    const target = sibs[((marker._sibIdx + dir) % n + n) % n];
    if (!target) return false;
    target._pendingPage = dir > 0 ? 0 : 'last';
    map.closePopup();
    const group = target._clusterGroup;
    if (group && typeof group.zoomToShowLayer === 'function') {
        group.zoomToShowLayer(target, () => target.openPopup());
    } else {
        target.openPopup();
    }
    return true;
}

function resolveUrl(tripPath, photoPath) {
    return photoPath.startsWith('http') ? photoPath : `${tripPath}/${photoPath}`;
}

function preloadDisplay(url) {
    const img = new Image();
    img.src = url;
}

/**
 * Create icon for photo marker with thumbnail preview
 */
function createPhotoIcon(count, thumbnailUrl, endpoint) {
    const countBadge = count > 1 ? `<span class="photo-marker-count">${count}</span>` : '';
    // endpoint: 'start' | 'end' | null — adds a coloured ring + label to the
    // first/last cluster of a GPX trip so the route's beginning and end are visible.
    const endpointClass = endpoint ? ` photo-marker-${endpoint}` : '';
    const endpointLabel = endpoint
        ? `<span class="photo-marker-endpoint">${endpoint === 'start' ? 'START' : 'END'}</span>`
        : '';

    return L.divIcon({
        html: `
            <div class="photo-marker-wrapper${endpointClass}">
                <img src="${thumbnailUrl}" class="photo-marker-thumb" alt=""
                     width="44" height="44" decoding="async">
                ${countBadge}
                ${endpointLabel}
            </div>
        `,
        className: `photo-marker-icon${endpointClass}`,
        iconSize: L.point(44, 44),
        iconAnchor: L.point(22, 22),
        popupAnchor: L.point(0, -22)
    });
}

/* ---------------------------------------------------------------------------
 * Private coverage pins
 *
 * Gated places (private trips + photos hidden inside public trips) are invisible
 * to a locked visitor, which loses the shape of where the travel actually went.
 * trips/private_coverage.json is a public, deliberately thin file (rounded
 * coordinates, trip name and dates, nothing else), rendered here as plain pins.
 * No thumbnails, no photo counts, no place names, and no clustering; unlocking
 * replaces them with the real photo clusters.
 * ------------------------------------------------------------------------- */

/**
 * A plain map pin, Google My Maps style: teardrop, no thumbnail, no count.
 * Deliberately NOT clustered (see syncPrivateCoverage) so overlapping pins read
 * as "lots of places here", which is the whole point of the coverage layer.
 */
function createCoverageIcon() {
    return L.divIcon({
        html: `
            <svg class="coverage-pin" viewBox="0 0 24 34" width="24" height="34" aria-hidden="true">
                <path d="M12 1C6.5 1 2 5.4 2 10.9 2 18.3 12 33 12 33s10-14.7 10-22.1C22 5.4 17.5 1 12 1z"/>
                <circle cx="12" cy="10.9" r="3.6"/>
            </svg>
        `,
        className: 'coverage-marker-icon',
        iconSize: L.point(24, 34),
        iconAnchor: L.point(12, 33),
        popupAnchor: L.point(0, -30)
    });
}

/** Fetch the coverage file once. Missing/unreadable is not an error, just no pins. */
async function loadCoverageData() {
    // The coverage layer belongs to the camera library; phone mode has no
    // gated-places concept, so show nothing there.
    if (new URLSearchParams(location.search).get('library') === 'phone') {
        coverageData = { trips: [] };
        return coverageData;
    }
    if (coverageData) return coverageData;
    const basePath = (typeof VIEW_CONFIG !== 'undefined' && VIEW_CONFIG.basePath) || '';
    try {
        const res = await fetch(`${basePath}trips/private_coverage.json?t=${Date.now()}`);
        coverageData = res.ok ? await res.json() : { trips: [] };
    } catch (e) {
        coverageData = { trips: [] };
    }
    return coverageData;
}

function buildCoverageMarkers() {
    coverageMarkers = [];
    const canHover = window.matchMedia('(hover: hover)').matches;
    (coverageData.trips || []).forEach(trip => {
        const dates = trip.dates || {};
        const range = dates.start
            ? (dates.end && dates.end !== dates.start
                ? `${formatDate(dates.start)} – ${formatDate(dates.end)}`
                : formatDate(dates.start))
            : '';
        (trip.points || []).forEach(pt => {
            const marker = L.marker([pt.lat, pt.lon], { icon: createCoverageIcon() });
            const html =
                `<div class="coverage-popup"><strong>${escapeHtml(trip.name)}</strong>` +
                (range ? `<span>${range}</span>` : '') +
                `<span class="coverage-popup-note" aria-label="Locked"><i class="ico ico-lock"></i></span></div>`;
            // Hover shows the caption on pointer devices; touch keeps the tap popup.
            if (canHover) {
                marker.bindTooltip(html, {
                    className: 'coverage-tip', direction: 'top',
                    offset: L.point(0, -30), opacity: 1
                });
            } else {
                marker.bindPopup(html);
            }
            marker.country = pt.country || null;
            marker.coverageYear = trip.year || null;
            coverageMarkers.push(marker);
        });
    });
}

/** Coverage pins honour the same year/country/route filters as trips. */
function coverageMarkerVisible(marker) {
    if (activeRouteFilter === 'gpx') return false;   // coverage has no route
    if (activeCountryFilter !== null) {
        if (!marker.country) return true;            // unknown country: never hide silently
        return activeCountryFilter.has(marker.country);
    }
    if (activeYearFilter && marker.coverageYear !== activeYearFilter) return false;
    return true;
}

/**
 * Show/hide/refresh the coverage layer for the current lock state and filters.
 * Called on load, after every filter change, and on unlock/lock.
 */
async function syncPrivateCoverage() {
    const viewMode = (typeof VIEW_CONFIG !== 'undefined' && VIEW_CONFIG.mode) || 'all';
    // Single-trip and collection views are about specific photos, so coverage pins
    // from other trips would be noise there.
    const wanted = !checkAllAccess() && (viewMode === 'all' || viewMode === 'year');

    if (!wanted) {
        if (coverageLayer) map.removeLayer(coverageLayer);
        return;
    }

    await loadCoverageData();
    if (!coverageMarkers.length) buildCoverageMarkers();
    // A plain feature group, not a cluster group: coverage pins stay individual at
    // every zoom, the way My Maps shows them.
    if (!coverageLayer) coverageLayer = L.featureGroup();

    let visible = coverageMarkers.filter(coverageMarkerVisible);
    if (viewMode === 'year' && VIEW_CONFIG.year) {
        visible = visible.filter(m => m.coverageYear === VIEW_CONFIG.year);
    }
    coverageLayer.clearLayers();
    visible.forEach(m => coverageLayer.addLayer(m));
    if (visible.length && !map.hasLayer(coverageLayer)) coverageLayer.addTo(map);
    else if (!visible.length && map.hasLayer(coverageLayer)) map.removeLayer(coverageLayer);
}

/**
 * Marker for a placeholder ("Photos pending") trip — a muted dashed pill so it reads as
 * "been here, photos not up yet" rather than a photo cluster.
 */
function createPendingIcon() {
    return L.divIcon({
        html: `<div class="pending-marker"><i class="ico ico-camera"></i>Photos pending</div>`,
        className: 'pending-marker-icon',
        iconSize: L.point(132, 28),
        iconAnchor: L.point(66, 14),
        popupAnchor: L.point(0, -12)
    });
}

/**
 * Create popup for single photo
 */
function createSinglePhotoPopup(marker) {
    const photo = marker.photoData[0];
    const location = marker.locationName;
    preloadDisplay(resolveUrl(photo.tripPath, photo.display));
    const title = location || photo.tripName;

    const container = document.createElement('div');
    container.className = 'photo-popup';

    if (title) {
        const header = document.createElement('div');
        header.className = 'cluster-popup-header';
        header.textContent = title;
        container.appendChild(header);
        if (location && photo.tripName && photo.tripName !== location) {
            const sub = document.createElement('div');
            sub.className = 'cluster-popup-subheader';
            sub.textContent = photo.tripName;
            container.appendChild(sub);
        }
    }

    const img = document.createElement('img');
    img.src = resolveUrl(photo.tripPath, photo.thumbnail);
    img.alt = '';
    img.className = 'popup-thumbnail';
    img.dataset.photoId = photo.id;
    img.addEventListener('click', () => openGallery(photo));
    container.appendChild(img);

    // If this single-photo cluster has neighbours, allow paging onward to them
    // so cross-cluster navigation stays continuous. openSiblingCluster wraps
    // cyclically, so prev/next always exist once the trip has >1 cluster.
    const hasPrevCluster = marker._sibs && marker._sibs.length > 1;
    const hasNextCluster = marker._sibs && marker._sibs.length > 1;
    if (hasPrevCluster || hasNextCluster) {
        const nav = document.createElement('div');
        nav.className = 'cluster-popup-nav';

        const prevBtn = document.createElement('button');
        prevBtn.type = 'button';
        prevBtn.className = 'cluster-popup-navbtn';
        prevBtn.innerHTML = '‹';
        prevBtn.disabled = !hasPrevCluster;

        const counter = document.createElement('span');
        counter.className = 'cluster-popup-counter';
        counter.textContent = '1 of 1';

        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'cluster-popup-navbtn';
        nextBtn.innerHTML = '›';
        nextBtn.disabled = !hasNextCluster;

        prevBtn.addEventListener('click', () => openSiblingCluster(marker, -1));
        nextBtn.addEventListener('click', () => openSiblingCluster(marker, 1));

        nav.append(prevBtn, counter, nextBtn);
        container.appendChild(nav);
    }

    return container;
}

/**
 * Create popup for multiple photos.
 *
 * Paginated: shows a fixed page of thumbnails with prev/next navigation rather
 * than dumping every photo into one giant grid. A huge grid makes the popup very
 * tall, which forces Leaflet to auto-pan the whole map (and on mobile it can't
 * fit at all — the tap just shifts the map and nothing useful appears).
 * Returns a DOM node so we can wire pagination without leaking global state.
 */
const CLUSTER_POPUP_PAGE_SIZE = 9; // 3×3 grid keeps the popup compact + stable

function createMultiPhotoPopup(marker, startPage) {
    const photos = marker.photoData;
    const location = marker.locationName;
    const container = document.createElement('div');
    container.className = 'cluster-popup';

    const tripName = photos[0] && photos[0].tripName;
    const title = location || tripName;
    if (title) {
        const header = document.createElement('div');
        header.className = 'cluster-popup-header';
        header.textContent = title;
        container.appendChild(header);
        // Show which trip the photos are from as a subtitle when we have a
        // specific place name for the title.
        if (location && tripName && tripName !== location) {
            const sub = document.createElement('div');
            sub.className = 'cluster-popup-subheader';
            sub.textContent = tripName;
            container.appendChild(sub);
        }
    }

    const grid = document.createElement('div');
    grid.className = 'photo-grid';
    container.appendChild(grid);

    // Fit the column count to the number of photos so a lone photo fills the
    // popup width instead of sitting in a 1-of-3 cell. 1→1 col, 2→2 cols, 3+→3.
    const cols = Math.min(3, photos.length);
    grid.style.gridTemplateColumns = `repeat(${cols}, 1fr)`;
    container.classList.add(`cluster-popup--cols-${cols}`);

    const totalPages = Math.ceil(photos.length / CLUSTER_POPUP_PAGE_SIZE);
    let page = startPage === 'last' ? totalPages - 1 : (startPage || 0);
    if (page < 0 || page >= totalPages) page = 0;

    // Sibling paging wraps cyclically (openSiblingCluster), so an adjacent cluster
    // always exists once the trip has >1 cluster — the boundary buttons stay live
    // and stepping past the last cluster cycles back to the first.
    const hasPrevCluster = marker._sibs && marker._sibs.length > 1;
    const hasNextCluster = marker._sibs && marker._sibs.length > 1;

    const renderPage = () => {
        grid.innerHTML = '';
        const start = page * CLUSTER_POPUP_PAGE_SIZE;
        photos.slice(start, start + CLUSTER_POPUP_PAGE_SIZE).forEach(photo => {
            const img = document.createElement('img');
            img.src = resolveUrl(photo.tripPath, photo.thumbnail);
            img.alt = '';
            img.dataset.photoId = photo.id;
            const displayUrl = resolveUrl(photo.tripPath, photo.display);
            img.addEventListener('touchstart', () => preloadDisplay(displayUrl), { passive: true });
            img.addEventListener('mousedown', () => preloadDisplay(displayUrl));
            img.addEventListener('click', () => openGallery(photo));
            grid.appendChild(img);
        });
    };

    if (totalPages > 1 || hasPrevCluster || hasNextCluster) {
        const nav = document.createElement('div');
        nav.className = 'cluster-popup-nav';

        const prevBtn = document.createElement('button');
        prevBtn.type = 'button';
        prevBtn.className = 'cluster-popup-navbtn';
        prevBtn.innerHTML = '‹';

        const counter = document.createElement('span');
        counter.className = 'cluster-popup-counter';

        const nextBtn = document.createElement('button');
        nextBtn.type = 'button';
        nextBtn.className = 'cluster-popup-navbtn';
        nextBtn.innerHTML = '›';

        const updateNav = () => {
            const start = page * CLUSTER_POPUP_PAGE_SIZE;
            const end = Math.min(start + CLUSTER_POPUP_PAGE_SIZE, photos.length);
            counter.textContent = `${start + 1}–${end} of ${photos.length}`;
            // At a page boundary, stay enabled if a sibling cluster exists to wrap
            // into; only truly disabled when this is the trip's sole cluster.
            prevBtn.disabled = page === 0 && !hasPrevCluster;
            nextBtn.disabled = page >= totalPages - 1 && !hasNextCluster;
        };

        prevBtn.addEventListener('click', () => {
            if (page > 0) { page--; renderPage(); updateNav(); }
            else openSiblingCluster(marker, -1);
        });
        nextBtn.addEventListener('click', () => {
            if (page < totalPages - 1) { page++; renderPage(); updateNav(); }
            else openSiblingCluster(marker, 1);
        });

        nav.append(prevBtn, counter, nextBtn);
        container.appendChild(nav);
        renderPage();
        updateNav();
    } else {
        renderPage();
    }

    return container;
}


/**
 * Fit map to show currently-visible trips' content
 */
function fitMapToBounds({ onlyIfOffscreen = false } = {}) {
    // pan:false — a fitBounds follows immediately, and the default pan would shift
    // the layer pane out from under the markers first (see initMap).
    if (window.matchMedia('(max-width: 768px)').matches) {
        map.invalidateSize({ animate: false, pan: false });
    }
    const bounds = L.latLngBounds([]);
    allTrips.forEach(trip => {
        if (!shouldDisplayTrip(trip)) return;
        const entry = tripLayers[trip.id];
        try { bounds.extend(entry.route.getBounds()); } catch (e) {}
        if (entry.markers.getLayers().length > 0) {
            bounds.extend(entry.markers.getBounds());
        }
    });
    // Private coverage pins are on the map too, so frame them: a filter matching
    // only gated places would fit to nothing.
    if (coverageLayer && map.hasLayer(coverageLayer) && coverageLayer.getLayers().length > 0) {
        bounds.extend(coverageLayer.getBounds());
    }
    if (bounds.isValid()) {
        if (onlyIfOffscreen && map.getBounds().contains(bounds)) return;
        const isMobile = window.matchMedia('(max-width: 768px)').matches;
        map.fitBounds(bounds, { padding: [50, 50], animate: !isMobile });
    }
}

/**
 * ?at=lat,lon (from site search: a place on a trip's map) opens zoomed in on that
 * spot instead of the whole route. Returns true when it set the view.
 */
function focusAtParam() {
    const m = (VIEW_CONFIG.at || '').match(/^(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/);
    if (!m) return false;
    map.setView([parseFloat(m[1]), parseFloat(m[2])], 14, { animate: false });
    return true;
}

/**
 * First view: fit to the union of the trips' stamped `bounds` (public trips only,
 * from their photos) plus the coverage pins, before any trip has loaded. Returns
 * true when it framed something, so the post-load fit only corrects if needed.
 */
async function fitToIndexBounds(trips) {
    const bounds = L.latLngBounds([]);
    trips.forEach(t => { if (Array.isArray(t.bounds)) bounds.extend(t.bounds); });
    await syncPrivateCoverage();
    if (coverageLayer && map.hasLayer(coverageLayer) && coverageLayer.getLayers().length > 0) {
        bounds.extend(coverageLayer.getBounds());
    }
    if (!bounds.isValid()) return false;
    if (window.matchMedia('(max-width: 768px)').matches) {
        map.invalidateSize({ animate: false, pan: false });
    }
    // Whole-number zooms leave the pins small in a mostly empty world (New York to
    // Japan only fits at zoom 2), so this first view uses quarter steps for a snug
    // frame. The next zoom in or out lands back on a whole level.
    const snap = map.options.zoomSnap;
    map.options.zoomSnap = 0.25;
    map.setView(bounds.getCenter(), map.getBoundsZoom(bounds, false, L.point(100, 100)), { animate: false });
    map.options.zoomSnap = snap;
    return true;
}

/**
 * Start fetching each trip's manifest + route, at most `limit` trips at a time.
 * Returns tripId -> promise of [manifest, routeData]; placeholders are skipped.
 */
function prefetchTrips(trips, basePath, limit) {
    const out = new Map();
    const queue = [];
    let active = 0;
    const pump = () => {
        while (active < limit && queue.length) {
            const job = queue.shift();
            active++;
            job().finally(() => { active--; pump(); });
        }
    };
    trips.forEach(trip => {
        if (trip.pending) return;
        const tripPath = `${basePath}${trip.path}`;
        const p = new Promise((resolve, reject) => {
            queue.push(() => Promise.all([
                fetch(`${tripPath}/manifest.json?t=${Date.now()}`).then(r => r.json()),
                fetch(`${tripPath}/route.geojson?t=${Date.now()}`).then(r => r.json()),
            ]).then(resolve, reject));
        });
        p.catch(() => {});   // a failure surfaces when loadSingleTrip awaits it
        out.set(trip.id, p);
    });
    pump();
    return out;
}

/**
 * Mobile: floating See All button + inline password modal.
 * Only rendered if non-public trips exist; hidden on desktop via CSS.
 */
function openMobilePwModal() {
    const note = document.getElementById('mobile-pw-note');
    if (checkAllAccess()) {
        document.getElementById('mobile-pw-overlay').dataset.mode = 'lock';
        document.querySelector('.mobile-pw-title').textContent = 'Return to public trips only?';
        if (note) note.style.display = 'none';
        document.getElementById('mobile-pw-input').style.display = 'none';
        document.getElementById('mobile-pw-submit').textContent = 'Yes, lock';
        document.getElementById('mobile-pw-error').textContent = '';
    } else {
        document.getElementById('mobile-pw-overlay').dataset.mode = 'unlock';
        document.querySelector('.mobile-pw-title').textContent = '🚧 Under Construction';
        if (note) note.style.display = '';
        document.getElementById('mobile-pw-input').style.display = '';
        document.getElementById('mobile-pw-submit').textContent = 'Unlock';
        document.getElementById('mobile-pw-error').textContent = '';
    }
    document.getElementById('mobile-pw-overlay').classList.add('visible');
    if (!checkAllAccess()) {
        document.getElementById('mobile-pw-input').focus();
    }
}
window.openAllTripsModal = openMobilePwModal;

function initMobileControls() {
    const hasNonPublic = allTripsMeta.some(t => t.public === false);
    const trigger = document.getElementById('mobile-see-all-trigger');
    if (!trigger || !hasNonPublic) return;

    updateMobileSeeAll();

    trigger.addEventListener('click', openMobilePwModal);

    document.getElementById('mobile-pw-cancel').addEventListener('click', closeMobilePwModal);

    document.getElementById('mobile-pw-submit').addEventListener('click', async () => {
        const mode = document.getElementById('mobile-pw-overlay').dataset.mode;
        if (mode === 'lock') {
            // all_access is HttpOnly, so the server clears it; dropping the _ui twin
            // here flips the page to locked straight away.
            document.cookie = 'all_access_ui=; expires=Thu, 01 Jan 1970 00:00:00 UTC; path=/;';
            fetch('/auth-lock', { method: 'POST', body: new URLSearchParams({ tier: 'all' }) });
            lockAllAccess();
            window.SidebarNav && window.SidebarNav.refresh();
            closeMobilePwModal();
        } else {
            await mobileSubmitPassword();
        }
    });

    document.getElementById('mobile-pw-input').addEventListener('keydown', e => {
        if (e.key === 'Enter') mobileSubmitPassword();
        if (e.key === 'Escape') closeMobilePwModal();
    });

    document.getElementById('mobile-pw-overlay').addEventListener('click', e => {
        if (e.target === document.getElementById('mobile-pw-overlay')) closeMobilePwModal();
    });
}

function closeMobilePwModal() {
    const overlay = document.getElementById('mobile-pw-overlay');
    overlay.classList.remove('visible');
    const input = document.getElementById('mobile-pw-input');
    input.value = '';
    input.style.display = '';
    document.getElementById('mobile-pw-error').textContent = '';
    document.getElementById('mobile-pw-submit').textContent = 'Unlock';
}

async function mobileSubmitPassword() {
    const input = document.getElementById('mobile-pw-input');
    const errorEl = document.getElementById('mobile-pw-error');
    const btn = document.getElementById('mobile-pw-submit');
    const password = input.value.trim();
    if (!password) return;
    btn.disabled = true;
    btn.textContent = 'Unlocking…';
    errorEl.textContent = '';
    try {
        const fd = new FormData();
        fd.append('password', password);
        const res = await fetch('/auth-all', { method: 'POST', body: fd });
        const data = await res.json();
        if (data.ok) {
            closeMobilePwModal();
            // Blur first so iOS keyboard dismisses before we touch the viewport
            document.getElementById('mobile-pw-input').blur();
            // Wait for keyboard to fully retract and iOS to restore compositing
            await new Promise(r => setTimeout(r, 450));
            map.invalidateSize({ animate: false, pan: false });
            await unlockAllAccess();
            window.SidebarNav && window.SidebarNav.refresh();
            // Force-repaint fixed controls after all viewport changes settle
            requestAnimationFrame(() => repaintFixedControls());
        } else {
            errorEl.textContent = 'Incorrect password';
            input.value = '';
            input.focus();
            btn.disabled = false;
            btn.textContent = 'Unlock';
        }
    } catch {
        errorEl.textContent = 'Connection error';
        btn.disabled = false;
        btn.textContent = 'Unlock';
    }
}

function repaintFixedControls() {
    const ids = ['sidebar-toggle', 'mobile-see-all-trigger'];
    const selectors = ['.map-style-control', '.map-top-filters', '.route-filter-wrapper', '.map-settings'];
    const els = [
        ...ids.map(id => document.getElementById(id)),
        ...selectors.map(s => document.querySelector(s)),
    ].filter(Boolean);
    els.forEach(el => { el.style.display = 'none'; });
    void document.body.offsetHeight;
    els.forEach(el => { el.style.display = ''; });
}
window.repaintFixedControls = repaintFixedControls;

// Called by sidebar.js to force iOS visual-viewport sync after keyboard
// dismissal or sidebar close.  invalidateSize recalculates the Leaflet
// container, and the scroll-reset nudges iOS out of any lingering
// keyboard-height offset on the layout viewport.
window.remeasureMap = function() {
    if (map && typeof map.invalidateSize === 'function') {
        map.invalidateSize({ animate: false, pan: false });
    }
    // iOS can retain a non-zero document scroll offset after the soft
    // keyboard retracts even with overflow:hidden / position:fixed on the
    // body.  Resetting it prevents controls from rendering above the fold.
    try {
        document.body.scrollTop = 0;
        document.documentElement.scrollTop = 0;
        window.scrollTo(0, 0);
    } catch (_) {}
};

function updateMobileSeeAll() {
    const trigger = document.getElementById('mobile-see-all-trigger');
    if (!trigger) return;
    const unlocked = checkAllAccess();
    trigger.textContent = unlocked ? '✓ All trips' : 'See All';
    if (!unlocked) trigger.insertAdjacentHTML('afterbegin', '<i class="ico ico-lock"></i>');
    trigger.classList.toggle('mobile-see-all-trigger--unlocked', unlocked);
}

/**
 * Initialize PhotoSwipe item list
 */
function initLightbox() {
    rebuildLightbox();
}

/** Escape text for safe insertion into the lightbox caption HTML. */
function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, c => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
}

/**
 * Build the fullscreen-lightbox caption from a photo's cluster + trip context,
 * mirroring the popup header/subheader: location as the title, then trip name,
 * country and year as a subtitle.
 */
function buildLightboxCaption({ year, tripName, location, country }) {
    const countryStr = country ? countryName(country) : '';
    const titleLine = location || tripName || '';
    const subParts = [];
    if (location && tripName && tripName !== location) subParts.push(tripName);
    if (countryStr) subParts.push(countryStr);
    if (year) subParts.push(year);
    let html = '';
    if (titleLine) html += `<div class="pswp-caption-title">${escapeHtml(titleLine)}</div>`;
    if (subParts.length) html += `<div class="pswp-caption-sub">${escapeHtml(subParts.join(' · '))}</div>`;
    return html;
}

function rebuildLightbox() {
    pswpItems = [];
    photoIndexMap = {};
    // Per visible trip, the set of photo ids whose cluster passes the country
    // filter — so the gallery never pages into hidden-country photos.
    const visiblePhotoIds = {};
    allTrips.filter(shouldDisplayTrip).forEach(trip => {
        const ids = new Set();
        visibleMarkersForTrip(trip).forEach(m => m.photoData.forEach(p => ids.add(p.id)));
        visiblePhotoIds[trip.id] = ids;
    });
    allManifests.forEach(manifest => {
        const ids = visiblePhotoIds[manifest.tripId];
        if (!ids) return;
        const tripName = manifest.trip_name || '';
        const startDate = manifest.dates && manifest.dates.start;
        const year = startDate ? new Date(startDate).getFullYear() : '';
        // photo id -> its cluster, so each slide carries its own location/country.
        const clusterByPhoto = {};
        (manifest.clusters || []).forEach(cluster => {
            (cluster.photo_ids || []).forEach(pid => { clusterByPhoto[pid] = cluster; });
        });
        manifest.photos.forEach(photo => {
            if (!ids.has(photo.id)) return;
            // Key by trip + id: photo ids (file stems like DJI_0099) collide across trips.
            photoIndexMap[`${manifest.tripId}::${photo.id}`] = pswpItems.length;
            const cluster = clusterByPhoto[photo.id] || {};
            const thumbUrl = resolveUrl(manifest.tripPath, photo.thumbnail);
            // Size the slide from the aspect ratio the manifest records, so msrc shows
            // at the right shape immediately. (This used to probe each thumbnail with
            // new Image(), which downloaded every photo's thumbnail on page load:
            // 25-35 MB on a phone before anything was tapped.)
            let w = 2160, h = 1440, needsSize = true; // provisional; corrected on open
            const ratio = photo.ar;
            if (ratio > 0) {
                w = ratio >= 1 ? 2160 : Math.round(2160 * ratio);
                h = ratio >= 1 ? Math.round(2160 / ratio) : 2160;
                needsSize = false; // ratio-correct, no distortion
            }
            pswpItems.push({
                src: resolveUrl(manifest.tripPath, photo.display),
                msrc: thumbUrl,
                w,
                h,
                _needsSize: needsSize,
                ref: { trip: manifest.tripId, id: photo.id },
                title: buildLightboxCaption({
                    year,
                    tripName,
                    location: cluster.location,
                    country: cluster.country
                })
            });
        });
    });
}

/**
 * Double-tap + hold + drag up/down to continuously zoom.
 *
 * Listens at document level with capture:true — this fires before ANY handler
 * on any child element, including PhotoSwipe's own listeners, regardless of
 * whether PhotoSwipe uses capture or bubble phase.
 */
function addDoubleTapDragZoom(gallery, pswpEl) {
    let lastTapTime = 0;
    let dragActive = false;
    let dragStartY = 0;
    let dragStartZoom = 1;
    const TAP_GAP = 300;
    const MAX_ZOOM = 3;

    function currentZoom() {
        if (!gallery.currItem) return 0.5;
        return gallery.currItem.currZoomLevel || gallery.currItem.initialZoomLevel || 0.5;
    }
    function minZoom() {
        return (gallery.currItem && gallery.currItem.initialZoomLevel) || 0.1;
    }

    function onStart(e) {
        if (!pswpEl.classList.contains('pswp--open')) return;
        // Overlays (e.g. the posts picker) stack above the lightbox in <body>;
        // touches on them must keep their native behaviour (scrolling).
        if (e.target instanceof Element && !pswpEl.contains(e.target)) return;
        if (e.touches.length !== 1) { dragActive = false; lastTapTime = 0; return; }
        const now = Date.now();
        if (lastTapTime > 0 && now - lastTapTime < TAP_GAP) {
            dragActive = true;
            dragStartY = e.touches[0].clientY;
            dragStartZoom = currentZoom();
            lastTapTime = 0;
            e.stopImmediatePropagation();
            e.preventDefault();
        } else {
            lastTapTime = now;
            dragActive = false;
        }
    }

    function onMove(e) {
        if (!dragActive || e.touches.length !== 1) return;
        e.stopImmediatePropagation();
        e.preventDefault();
        const dy = dragStartY - e.touches[0].clientY;
        const newZoom = Math.min(MAX_ZOOM, Math.max(minZoom(), dragStartZoom * Math.pow(1.004, dy)));
        gallery.zoomTo(newZoom, { x: e.touches[0].clientX, y: e.touches[0].clientY }, 0);
    }

    function onEnd() { dragActive = false; }

    document.addEventListener('touchstart',  onStart, { passive: false, capture: true });
    document.addEventListener('touchmove',   onMove,  { passive: false, capture: true });
    document.addEventListener('touchend',    onEnd,   { capture: true });
    document.addEventListener('touchcancel', onEnd,   { capture: true });

    gallery.listen('destroy', () => {
        document.removeEventListener('touchstart',  onStart, { capture: true });
        document.removeEventListener('touchmove',   onMove,  { capture: true });
        document.removeEventListener('touchend',    onEnd,   { capture: true });
        document.removeEventListener('touchcancel', onEnd,   { capture: true });
    });
}

/**
 * Trackpad / mouse-wheel zoom for desktop.
 *
 * On macOS a trackpad pinch arrives as a `wheel` event with ctrlKey=true; a
 * regular two-finger scroll arrives as a plain wheel event. PhotoSwipe v4 has
 * no desktop wheel-zoom, so by default the browser zooms the whole page and
 * PhotoSwipe treats the scroll as a close gesture. We intercept at document
 * level with capture:true (before PhotoSwipe's own listeners), preventDefault
 * to stop the page zoom, and zoom the current slide centered on the cursor.
 */
function addWheelZoom(gallery, pswpEl) {
    const MAX_ZOOM = 3;
    // We can't read the live zoom back reliably between rapid wheel events
    // (currItem.currZoomLevel stays at the fit level), so accumulate the target
    // ourselves. Lazily seed from the actual zoom and reset on slide changes.
    let targetZoom = null;

    function minZoom() {
        return (gallery.currItem && gallery.currItem.initialZoomLevel) || 0.1;
    }

    function onWheel(e) {
        if (!pswpEl.classList.contains('pswp--open')) return;
        // Overlays (e.g. the posts picker) stack above the lightbox in <body>;
        // wheel events on them must scroll the overlay, not zoom the photo.
        if (e.target instanceof Element && !pswpEl.contains(e.target)) return;
        // Always stop the browser page zoom and PhotoSwipe's close-on-scroll.
        e.preventDefault();
        e.stopImmediatePropagation();
        if (targetZoom === null) targetZoom = gallery.getZoomLevel();
        // Trackpad pinch (ctrlKey) gives small deltas; mouse wheel gives large
        // ones. Normalize so both feel reasonable.
        const factor = e.ctrlKey ? 0.01 : 0.0025;
        targetZoom = Math.min(MAX_ZOOM,
            Math.max(minZoom(), targetZoom * Math.exp(-e.deltaY * factor)));
        gallery.zoomTo(targetZoom, { x: e.clientX, y: e.clientY }, 0);
    }

    // Reset the accumulator whenever the displayed slide changes so the next
    // wheel event re-seeds from that slide's real (fit) zoom.
    function resetTarget() { targetZoom = null; }

    document.addEventListener('wheel', onWheel, { passive: false, capture: true });
    gallery.listen('afterChange', resetTarget);
    gallery.listen('destroy', () => {
        document.removeEventListener('wheel', onWheel, { capture: true });
    });
}

/**
 * Open PhotoSwipe gallery at a specific photo
 */
function openGallery(photo) {
    // Accept a photo object (preferred) or a bare id for backward-compat.
    const uid = (photo && typeof photo === 'object')
        ? `${photo.tripId}::${photo.id}` : photo;
    const index = photoIndexMap[uid];
    if (index === undefined) return;

    map.closePopup();
    const pswpEl = document.querySelector('.pswp');
    const gallery = new PhotoSwipe(pswpEl, PhotoSwipeUI_Default, pswpItems, {
        index,
        history: false,
        loop: true,
        shareEl: false,
        fullscreenEl: false,
        tapToClose: false,
        bgOpacity: 0.95,
        showHideOpacity: true
    });

    // Resolve real dimensions after load so PhotoSwipe sizes slides correctly.
    // Items that only have provisional (fallback) dimensions are flagged
    // _needsSize — load the real image and set true dimensions to avoid stretch.
    gallery.listen('gettingData', (idx, item) => {
        if (!item._needsSize) return;
        const img = new Image();
        img.onload = () => {
            item.w = img.naturalWidth;
            item.h = img.naturalHeight;
            item._needsSize = false;
            gallery.invalidateCurrItems();
            gallery.updateSize(true);
        };
        img.src = item.src;
    });

    gallery.init();
    if (window.Gallery) Gallery.followPhoto(gallery, pswpEl);
    if (window.SiteAnalytics) SiteAnalytics.attachLightbox(gallery, 'map');
    addDoubleTapDragZoom(gallery, pswpEl);
    addWheelZoom(gallery, pswpEl);
    if (window.Posts) Posts.attachLightbox(gallery, pswpEl);
}

function reinitLightbox() {
    rebuildLightbox();
}

// Initialize on DOM ready
document.addEventListener('DOMContentLoaded', init);
