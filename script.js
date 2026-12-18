'use strict';

// Free, key-less services
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSRM_URL = 'https://router.project-osrm.org/route/v1/driving/';
const GEOCODER_URL = 'https://photon.komoot.io/api/';
const REVERSE_URL = 'https://photon.komoot.io/reverse';
// Overpass servers are often busy, so mirrors are tried one after another
const OVERPASS_URLS = [
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'
];

const ASTANA = [51.169392, 71.449074];

// Places bundled with the app (from OpenStreetMap) so they show instantly.
// Outside these areas places are requested from Overpass.
const LOCAL_AREAS = [
    { id: 'astana', bbox: [50.95, 71.15, 51.32, 71.75], file: 'data/places-astana.json?v=1' },
    { id: 'almaty', bbox: [43.10, 76.70, 43.42, 77.15], file: 'data/places-almaty.json?v=1' }
];
const localData = {};
const MAX_DISTANCE_FROM_ROUTE = 1500;   // metres
const MAX_PLACES_SHOWN = 60;            // per category, nearest first

const POI_TYPES = [
    { id: 'fuel', label: 'АЗС', icon: '⛽', filter: '["amenity"="fuel"]', fallback: 'АЗС' },
    { id: 'cafe', label: 'Кафе', icon: '☕', filter: '["amenity"~"^(cafe|fast_food)$"]', fallback: 'Кафе' },
    { id: 'wash', label: 'Мойка', icon: '🧽', filter: '["amenity"="car_wash"]', fallback: 'Автомойка' },
    { id: 'tyres', label: 'Шиномонтаж', icon: '🛞', filter: '["shop"="tyres"]', fallback: 'Шиномонтаж' },
    { id: 'parking', label: 'Парковка', icon: '🅿️', filter: '["amenity"="parking"]["access"!~"private|no"]', fallback: 'Парковка' }
];

const state = {
    map: null,
    points: { a: null, b: null },     // { latlng, label, marker }
    route: null,                      // OSRM route
    path: [],                         // [L.LatLng]
    routeLayers: [],
    meMarker: null,
    meAccuracy: null,
    poi: {},                          // id -> { status, items, layer }
    activePoi: null,
    routeRequest: 0
};

const $ = (id) => document.getElementById(id);

/* ------------------------------------------------------------------ */
/* Start                                                              */
/* ------------------------------------------------------------------ */

document.addEventListener('DOMContentLoaded', () => {
    if (typeof L === 'undefined') {
        showFatal('Не удалось загрузить карту. Обновите страницу.');
        return;
    }
    try {
        initMap();
        initUi();
        tryAutoLocate();
        setTimeout(preloadLocalPlaces, 1500);
    } catch (error) {
        showFatal('Не удалось загрузить карту: ' + error.message + '. Обновите страницу.');
    }
});

function showFatal(message) {
    const div = document.createElement('div');
    div.className = 'map-error';
    div.textContent = message;
    document.body.appendChild(div);
}

function initMap() {
    const map = L.map('map', {
        zoomControl: false,
        attributionControl: true
    }).setView(ASTANA, 13);

    L.tileLayer(TILE_URL, {
        maxZoom: 19,
        keepBuffer: 4,
        updateWhenZooming: false,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
    }).addTo(map);

    map.attributionControl.setPrefix(false);
    map.on('click', (event) => onMapTap(event.latlng));
    state.map = map;
}

/* ------------------------------------------------------------------ */
/* UI wiring                                                          */
/* ------------------------------------------------------------------ */

function initUi() {
    setupSearch($('from'), 'a');
    setupSearch($('to'), 'b');

    $('from-locate').addEventListener('click', () => useMyLocationAs('a'));
    $('locate-btn').addEventListener('click', () => locateMe(true));
    $('swap').addEventListener('click', swapPoints);
    $('theme-btn').addEventListener('click', toggleTheme);
    $('reset-btn').addEventListener('click', resetAll);
    $('steps-btn').addEventListener('click', toggleSteps);
    $('navi-btn').addEventListener('click', () => {
        $('navi-menu').hidden = !$('navi-menu').hidden;
        updateSheetHeight();
    });
    $('sheet-handle').addEventListener('click', () => {
        $('sheet').classList.toggle('collapsed');
        updateSheetHeight();
    });

    document.addEventListener('click', (event) => {
        if (!event.target.closest('.topbar')) {
            hideSuggestions();
        }
    });

    buildPoiChips();
    updateSheetHeight();
    window.addEventListener('resize', updateSheetHeight);
}

function updateSheetHeight() {
    requestAnimationFrame(() => {
        const height = $('sheet').getBoundingClientRect().height;
        document.documentElement.style.setProperty('--sheet-height', height + 'px');
    });
}

function toast(message, ms) {
    const el = $('toast');
    el.textContent = message;
    el.hidden = false;
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => { el.hidden = true; }, ms || 2600);
}

function toggleTheme() {
    const dark = document.documentElement.classList.toggle('dark');
    localStorage.setItem('theme', dark ? 'dark' : 'light');
    document.querySelector('meta[name="theme-color"]').setAttribute('content', dark ? '#0b1120' : '#0f172a');
    if (state.routeLayers.length) {
        state.routeLayers[1].setStyle({ color: routeColor() });
    }
}

function routeColor() {
    return getComputedStyle(document.documentElement).getPropertyValue('--route').trim() || '#2563eb';
}

/* ------------------------------------------------------------------ */
/* Points                                                             */
/* ------------------------------------------------------------------ */

function pinIcon(kind) {
    return L.divIcon({
        className: '',
        html: `<div class="pin ${kind}"><span>${kind.toUpperCase()}</span></div>`,
        iconSize: [34, 34],
        iconAnchor: [17, 40]
    });
}

function setPoint(kind, latlng, label) {
    const existing = state.points[kind];
    if (existing && existing.marker) {
        existing.marker.setLatLng(latlng);
        existing.latlng = latlng;
        existing.label = label;
    } else {
        const marker = L.marker(latlng, { icon: pinIcon(kind), draggable: true, autoPan: true }).addTo(state.map);
        marker.on('dragend', () => {
            const point = state.points[kind];
            point.latlng = marker.getLatLng();
            point.label = 'Точка на карте';
            $(kind === 'a' ? 'from' : 'to').value = point.label;
            reverseGeocode(kind, point.latlng);
            buildRoute();
        });
        state.points[kind] = { latlng: latlng, label: label, marker: marker };
    }
    $(kind === 'a' ? 'from' : 'to').value = label;
}

function onMapTap(latlng) {
    hideSuggestions();
    if (state.points.a && state.points.b) {
        // Don't lose the route on an accidental tap; pins can be dragged instead
        return;
    }
    const kind = state.points.a ? 'b' : 'a';
    setPoint(kind, latlng, 'Точка на карте');
    reverseGeocode(kind, latlng);
    buildRoute();
}

function swapPoints() {
    const a = state.points.a;
    const b = state.points.b;
    if (!a && !b) {
        return;
    }
    if (a) state.map.removeLayer(a.marker);
    if (b) state.map.removeLayer(b.marker);
    state.points = { a: null, b: null };
    $('from').value = '';
    $('to').value = '';
    if (b) setPoint('a', b.latlng, b.label);
    if (a) setPoint('b', a.latlng, a.label);
    buildRoute();
}

function resetAll() {
    for (const kind of ['a', 'b']) {
        if (state.points[kind]) {
            state.map.removeLayer(state.points[kind].marker);
        }
    }
    state.points = { a: null, b: null };
    $('from').value = '';
    $('to').value = '';
    clearRoute();
    showSheet('hint');
}

/* ------------------------------------------------------------------ */
/* Geolocation                                                        */
/* ------------------------------------------------------------------ */

function getPosition() {
    return new Promise((resolve, reject) => {
        if (!navigator.geolocation) {
            reject(new Error('Геолокация не поддерживается'));
            return;
        }
        navigator.geolocation.getCurrentPosition(resolve, reject, {
            enableHighAccuracy: true,
            timeout: 12000,
            maximumAge: 15000
        });
    });
}

function showMe(position) {
    const latlng = L.latLng(position.coords.latitude, position.coords.longitude);
    const accuracy = position.coords.accuracy || 0;
    if (!state.meMarker) {
        state.meMarker = L.marker(latlng, {
            icon: L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [18, 18], iconAnchor: [9, 9] }),
            interactive: false,
            keyboard: false
        }).addTo(state.map);
        state.meAccuracy = L.circle(latlng, {
            radius: accuracy, stroke: false, fillColor: '#3b82f6', fillOpacity: 0.12, interactive: false
        }).addTo(state.map);
    } else {
        state.meMarker.setLatLng(latlng);
        state.meAccuracy.setLatLng(latlng).setRadius(accuracy);
    }
    return latlng;
}

function locationError(error) {
    if (error && error.code === 1) {
        toast('Разрешите доступ к геопозиции в настройках Safari');
    } else {
        toast('Не удалось определить местоположение');
    }
}

function locateMe(fly) {
    return getPosition()
        .then((position) => {
            const latlng = showMe(position);
            if (fly) {
                state.map.flyTo(latlng, Math.max(state.map.getZoom(), 15), { duration: 0.6 });
            }
            return latlng;
        })
        .catch((error) => {
            locationError(error);
            throw error;
        });
}

function useMyLocationAs(kind) {
    toast('Определяем местоположение…', 1500);
    locateMe(false)
        .then((latlng) => {
            setPoint(kind, latlng, 'Моё местоположение');
            if (!state.points.b) {
                state.map.flyTo(latlng, 15, { duration: 0.6 });
                $('to').focus();
            }
            buildRoute();
        })
        .catch(() => {});
}

// If the user already allowed geolocation, show where they are and use it as "from"
function tryAutoLocate() {
    if (!navigator.permissions || !navigator.permissions.query) {
        return;
    }
    navigator.permissions.query({ name: 'geolocation' })
        .then((status) => {
            if (status.state === 'granted') {
                getPosition()
                    .then((position) => {
                        const latlng = showMe(position);
                        if (!state.points.a) {
                            setPoint('a', latlng, 'Моё местоположение');
                            state.map.setView(latlng, 15);
                        }
                    })
                    .catch(() => {});
            }
        })
        .catch(() => {});
}

/* ------------------------------------------------------------------ */
/* Address search                                                     */
/* ------------------------------------------------------------------ */

let searchController = null;
let searchTimer = null;
let searchTarget = null;

function setupSearch(input, kind) {
    input.addEventListener('focus', () => {
        input.select();
    });
    input.addEventListener('input', () => {
        clearTimeout(searchTimer);
        const text = input.value.trim();
        if (text.length < 3) {
            hideSuggestions();
            return;
        }
        searchTimer = setTimeout(() => searchAddress(text, kind), 300);
    });
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
            event.preventDefault();
            const first = $('suggestions').querySelector('li');
            if (first) {
                first.click();
            } else if (input.value.trim().length >= 3) {
                searchAddress(input.value.trim(), kind, true);
            }
        }
    });
}

// Retries a request when the connection drops or hangs (free servers are sometimes flaky)
function fetchJsonRetry(url, options, retries, timeoutMs) {
    const controller = new AbortController();
    const outer = options && options.signal;
    if (outer) {
        if (outer.aborted) {
            controller.abort();
        }
        outer.addEventListener('abort', () => controller.abort(), { once: true });
    }
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
    }, timeoutMs || 4000);

    return fetch(url, Object.assign({}, options, { signal: controller.signal }))
        .then((response) => {
            if (!response.ok) {
                throw new Error('HTTP ' + response.status);
            }
            return response.json();
        })
        .catch((error) => {
            const cancelled = outer && outer.aborted;
            if (cancelled || retries <= 0) {
                throw error;
            }
            if (error.name === 'AbortError' && !timedOut) {
                throw error;
            }
            return fetchJsonRetry(url, options, retries - 1, timeoutMs);
        })
        .finally(() => clearTimeout(timer));
}

function placeTitle(props) {
    const street = [props.street, props.housenumber].filter(Boolean).join(', ');
    return props.name || street || props.city || 'Без названия';
}

function placeSubtitle(props) {
    const street = props.name ? [props.street, props.housenumber].filter(Boolean).join(', ') : '';
    return [street, props.district, props.city || props.county].filter(Boolean)
        .filter((value, index, list) => list.indexOf(value) === index)
        .join(', ');
}

function searchAddress(text, kind, pickFirst) {
    if (searchController) {
        searchController.abort();
    }
    searchController = new AbortController();
    searchTarget = kind;
    const center = state.map.getCenter();
    const url = `${GEOCODER_URL}?q=${encodeURIComponent(text)}&limit=6&lat=${center.lat.toFixed(4)}&lon=${center.lng.toFixed(4)}`;

    fetchJsonRetry(url, { signal: searchController.signal }, 2, 3000)
        .then((data) => {
            const features = (data.features || []).filter((f) => f.geometry && f.geometry.coordinates);
            if (pickFirst && features.length) {
                choosePlace(kind, features[0]);
                return;
            }
            showSuggestions(features, kind);
        })
        .catch((error) => {
            if (error.name !== 'AbortError') {
                toast('Поиск адреса недоступен, попробуйте позже');
            }
        });
}

function showSuggestions(features, kind) {
    const list = $('suggestions');
    list.innerHTML = '';
    if (!features.length) {
        const li = document.createElement('li');
        li.innerHTML = '<span class="s-sub">Ничего не найдено</span>';
        list.appendChild(li);
        list.hidden = false;
        return;
    }
    for (const feature of features) {
        const li = document.createElement('li');
        const title = document.createElement('span');
        title.className = 's-title';
        title.textContent = placeTitle(feature.properties);
        const sub = document.createElement('span');
        sub.className = 's-sub';
        sub.textContent = placeSubtitle(feature.properties);
        li.appendChild(title);
        li.appendChild(sub);
        li.addEventListener('click', () => choosePlace(kind, feature));
        list.appendChild(li);
    }
    list.hidden = false;
}

function hideSuggestions() {
    $('suggestions').hidden = true;
}

function choosePlace(kind, feature) {
    const [lon, lat] = feature.geometry.coordinates;
    const latlng = L.latLng(lat, lon);
    setPoint(kind, latlng, placeTitle(feature.properties));
    hideSuggestions();
    document.activeElement.blur();
    if (kind === 'b' && !state.points.a) {
        // Most trips start from where you are
        state.map.flyTo(latlng, 15, { duration: 0.6 });
        useMyLocationAs('a');
        return;
    }
    if (!buildRoute()) {
        state.map.flyTo(latlng, 15, { duration: 0.6 });
    }
}

function reverseGeocode(kind, latlng) {
    fetchJsonRetry(`${REVERSE_URL}?lat=${latlng.lat.toFixed(6)}&lon=${latlng.lng.toFixed(6)}&limit=1`, {}, 1, 3000)
        .then((data) => {
            const feature = data.features && data.features[0];
            const point = state.points[kind];
            if (!feature || !point || !point.latlng.equals(latlng)) {
                return;
            }
            const props = feature.properties;
            const street = [props.street, props.housenumber].filter(Boolean).join(', ');
            point.label = street || props.name || 'Точка на карте';
            $(kind === 'a' ? 'from' : 'to').value = point.label;
        })
        .catch(() => {});
}

/* ------------------------------------------------------------------ */
/* Route                                                              */
/* ------------------------------------------------------------------ */

function clearRoute() {
    for (const layer of state.routeLayers) {
        state.map.removeLayer(layer);
    }
    state.routeLayers = [];
    state.route = null;
    state.path = [];
    for (const id of Object.keys(state.poi)) {
        if (state.poi[id].layer) {
            state.map.removeLayer(state.poi[id].layer);
        }
    }
    state.poi = {};
    state.activePoi = null;
    $('steps').hidden = true;
    $('places').hidden = true;
    $('navi-menu').hidden = true;
    buildPoiChips();
}

function buildRoute() {
    const a = state.points.a;
    const b = state.points.b;
    if (!a || !b) {
        return false;
    }
    const requestId = ++state.routeRequest;
    showSheet('loading');

    const url = `${OSRM_URL}${a.latlng.lng},${a.latlng.lat};${b.latlng.lng},${b.latlng.lat}` +
        '?overview=full&geometries=geojson&steps=true';

    fetchJsonRetry(url, {}, 2, 8000)
        .then((data) => {
            if (requestId !== state.routeRequest) {
                return;
            }
            if (data.code !== 'Ok' || !data.routes || !data.routes.length) {
                showSheet('hint');
                toast('Маршрут не найден');
                return;
            }
            clearRoute();
            const route = data.routes[0];
            state.route = route;
            state.path = route.geometry.coordinates.map((c) => L.latLng(c[1], c[0]));

            const casing = L.polyline(state.path, { color: '#0f172a', weight: 10, opacity: 0.25, interactive: false });
            const line = L.polyline(state.path, { color: routeColor(), weight: 6, interactive: false });
            casing.addTo(state.map);
            line.addTo(state.map);
            state.routeLayers = [casing, line];

            renderSummary(route);
            renderSteps(route);
            showSheet('route');
            fitRoute();
            // Gas stations are needed most often: start loading them right away
            loadPoi(POI_TYPES[0], true);
        })
        .catch(() => {
            if (requestId === state.routeRequest) {
                showSheet('hint');
                toast('Не удалось построить маршрут. Проверьте интернет.');
            }
        });
    return true;
}

function fitRoute() {
    if (!state.routeLayers.length) {
        return;
    }
    const top = document.querySelector('.topbar').getBoundingClientRect().bottom + 16;
    const bottom = $('sheet').getBoundingClientRect().height + 16;
    state.map.fitBounds(state.routeLayers[1].getBounds(), {
        paddingTopLeft: [30, top],
        paddingBottomRight: [70, bottom],
        maxZoom: 16
    });
}

function showSheet(mode) {
    $('sheet-hint').hidden = mode !== 'hint';
    $('sheet-loading').hidden = mode !== 'loading';
    $('sheet-route').hidden = mode !== 'route';
    if (mode === 'route') {
        $('sheet').classList.remove('collapsed');
    }
    updateSheetHeight();
}

/* ------------------------------------------------------------------ */
/* Formatting                                                         */
/* ------------------------------------------------------------------ */

const numberFormat = new Intl.NumberFormat('ru-RU');

function formatDistance(metres) {
    if (metres >= 10000) {
        return `${numberFormat.format(Math.round(metres / 1000))} км`;
    }
    if (metres >= 1000) {
        return `${(metres / 1000).toFixed(1).replace('.', ',')} км`;
    }
    return `${Math.round(metres / 10) * 10} м`;
}

function formatDuration(seconds) {
    const minutes = Math.max(1, Math.round(seconds / 60));
    if (minutes < 60) {
        return `${minutes} мин`;
    }
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return rest ? `${hours} ч ${rest} мин` : `${hours} ч`;
}

function formatClock(date) {
    return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

/* ------------------------------------------------------------------ */
/* Summary                                                            */
/* ------------------------------------------------------------------ */

function renderSummary(route) {
    $('sum-time').textContent = formatDuration(route.duration);
    $('sum-dist').textContent = formatDistance(route.distance);
    $('sum-arrival').textContent = formatClock(new Date(Date.now() + route.duration * 1000));

    const a = state.points.a.latlng;
    const b = state.points.b.latlng;
    $('navi-yandex').href = `yandexnavi://build_route_on_map?lat_from=${a.lat}&lon_from=${a.lng}&lat_to=${b.lat}&lon_to=${b.lng}`;
    $('navi-google').href = `https://www.google.com/maps/dir/?api=1&origin=${a.lat},${a.lng}&destination=${b.lat},${b.lng}&travelmode=driving`;
}

/* ------------------------------------------------------------------ */
/* Turn-by-turn steps                                                 */
/* ------------------------------------------------------------------ */

const MODIFIERS = {
    'left': 'налево',
    'right': 'направо',
    'slight left': 'плавно налево',
    'slight right': 'плавно направо',
    'sharp left': 'резко налево',
    'sharp right': 'резко направо',
    'straight': 'прямо',
    'uturn': 'на разворот'
};

const ARROWS = {
    'left': '⬅️',
    'right': '➡️',
    'slight left': '↖️',
    'slight right': '↗️',
    'sharp left': '↙️',
    'sharp right': '↘️',
    'straight': '⬆️',
    'uturn': '↩️'
};

function describeStep(step) {
    const m = step.maneuver;
    const name = step.name || step.ref || '';
    const onto = name ? ` на ${name}` : '';
    const mod = MODIFIERS[m.modifier] || '';
    switch (m.type) {
        case 'depart':
            return { icon: '📍', text: name ? `Начните движение по ${name}` : 'Начните движение' };
        case 'arrive':
            return { icon: '🏁', text: 'Вы на месте' };
        case 'roundabout':
        case 'rotary':
        case 'roundabout turn':
            return { icon: '🔄', text: `На круге ${m.exit ? m.exit + '-й съезд' : 'съезд'}${onto}` };
        case 'exit roundabout':
        case 'exit rotary':
            return { icon: '🔄', text: `Съезд с круга${onto}` };
        case 'fork':
            return { icon: ARROWS[m.modifier] || '⬆️', text: `Держитесь ${m.modifier && m.modifier.includes('left') ? 'левее' : 'правее'}${onto}` };
        case 'merge':
            return { icon: ARROWS[m.modifier] || '⬆️', text: `Перестройтесь${onto}` };
        case 'on ramp':
            return { icon: ARROWS[m.modifier] || '↗️', text: `Въезд${onto}` };
        case 'off ramp':
            return { icon: ARROWS[m.modifier] || '↗️', text: `Съезд ${mod}${onto}`.replace('  ', ' ') };
        case 'continue':
        case 'new name':
            if (m.modifier && m.modifier !== 'straight') {
                return { icon: ARROWS[m.modifier] || '⬆️', text: `Держитесь ${mod}${onto}` };
            }
            return { icon: '⬆️', text: name ? `Прямо по ${name}` : 'Прямо' };
        default:
            if (m.modifier === 'straight') {
                return { icon: '⬆️', text: `Прямо${onto}` };
            }
            if (m.modifier === 'uturn') {
                return { icon: '↩️', text: `Развернитесь${onto}` };
            }
            return { icon: ARROWS[m.modifier] || '⬆️', text: `Поверните ${mod}${onto}` };
    }
}

function renderSteps(route) {
    const list = $('steps');
    list.innerHTML = '';
    for (const leg of route.legs) {
        for (const step of leg.steps) {
            if (step.maneuver.type === 'notification') {
                continue;
            }
            const info = describeStep(step);
            const li = document.createElement('li');
            const icon = document.createElement('span');
            icon.className = 'step-icon';
            icon.textContent = info.icon;
            const text = document.createElement('span');
            text.className = 'step-text';
            text.textContent = info.text;
            li.appendChild(icon);
            li.appendChild(text);
            if (step.distance > 0) {
                const dist = document.createElement('span');
                dist.className = 'step-dist';
                dist.textContent = formatDistance(step.distance);
                li.appendChild(dist);
            }
            const location = L.latLng(step.maneuver.location[1], step.maneuver.location[0]);
            li.addEventListener('click', () => state.map.flyTo(location, 17, { duration: 0.5 }));
            list.appendChild(li);
        }
    }
}

function toggleSteps() {
    const steps = $('steps');
    steps.hidden = !steps.hidden;
    if (!steps.hidden) {
        $('places').hidden = true;
        setActivePoi(null);
    }
    updateSheetHeight();
}

/* ------------------------------------------------------------------ */
/* Places along the route                                             */
/* ------------------------------------------------------------------ */

function buildPoiChips() {
    const box = $('poi-chips');
    box.innerHTML = '';
    for (const type of POI_TYPES) {
        const info = state.poi[type.id];
        const chip = document.createElement('button');
        chip.className = 'chip' + (state.activePoi === type.id ? ' active' : '');
        chip.dataset.id = type.id;

        const icon = document.createElement('span');
        icon.textContent = type.icon;
        chip.appendChild(icon);
        chip.appendChild(document.createTextNode(type.label));

        if (info && info.status === 'loading') {
            const spin = document.createElement('span');
            spin.className = 'mini-spinner';
            chip.appendChild(spin);
        } else if (info && info.status === 'done') {
            const count = document.createElement('span');
            count.className = 'count';
            count.textContent = info.items.length;
            chip.appendChild(count);
        }
        chip.addEventListener('click', () => onPoiChip(type));
        box.appendChild(chip);
    }
}

function setActivePoi(id) {
    state.activePoi = id;
    for (const type of POI_TYPES) {
        const info = state.poi[type.id];
        if (info && info.layer) {
            if (type.id === id) {
                info.layer.addTo(state.map);
            } else {
                state.map.removeLayer(info.layer);
            }
        }
    }
    buildPoiChips();
}

function onPoiChip(type) {
    if (!state.route) {
        return;
    }
    if (state.activePoi === type.id) {
        setActivePoi(null);
        $('places').hidden = true;
        updateSheetHeight();
        return;
    }
    $('steps').hidden = true;
    setActivePoi(type.id);
    const info = state.poi[type.id];
    if (info && info.status === 'done') {
        renderPlaces(type);
        return;
    }
    if (info && info.status === 'loading') {
        return;
    }
    loadPoi(type);
}

function fetchOverpassFrom(url, query) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    return fetch(url, {
        method: 'POST',
        body: 'data=' + encodeURIComponent(query),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: controller.signal
    })
        .then((response) => {
            if (!response.ok) {
                throw new Error('HTTP ' + response.status);
            }
            // On internal errors some servers answer 200 with an HTML page
            return response.json();
        })
        .finally(() => clearTimeout(timer));
}

// Ask two servers at once and use whichever answers first; then try the rest
function fetchOverpass(query) {
    const first = OVERPASS_URLS.slice(0, 2).map((url) => fetchOverpassFrom(url, query));
    return anyOf(first).catch(() => anyOf(OVERPASS_URLS.slice(2).map((url) => fetchOverpassFrom(url, query))));
}

function anyOf(promises) {
    return new Promise((resolve, reject) => {
        let failed = 0;
        for (const promise of promises) {
            promise.then(resolve, () => {
                failed += 1;
                if (failed === promises.length) {
                    reject(new Error('all servers failed'));
                }
            });
        }
    });
}

const PROJECT_ZOOM = 17;

// Route points in pixel coordinates, computed once per route
function projectedPath() {
    if (state.projectedFor !== state.path) {
        state.projected = state.path.map((point) => state.map.project(point, PROJECT_ZOOM));
        state.projectedFor = state.path;
    }
    return state.projected;
}

// Shortest distance (metres) from a point to the route line
function distanceToRoute(latlng) {
    const path = projectedPath();
    const p = state.map.project(latlng, PROJECT_ZOOM);
    let min = path.length ? p.distanceTo(path[0]) : Infinity;
    for (let i = 1; i < path.length; i++) {
        const d = L.LineUtil.pointToSegmentDistance(p, path[i - 1], path[i]);
        if (d < min) {
            min = d;
        }
    }
    // pixels at this zoom -> metres
    const metresPerPixel = 40075016.686 * Math.cos(latlng.lat * Math.PI / 180) / Math.pow(2, PROJECT_ZOOM + 8);
    return min * metresPerPixel;
}

function areaFor(bounds) {
    for (const area of LOCAL_AREAS) {
        const [south, west, north, east] = area.bbox;
        if (bounds.getSouth() >= south && bounds.getNorth() <= north &&
            bounds.getWest() >= west && bounds.getEast() <= east) {
            return area;
        }
    }
    return null;
}

function loadLocalArea(area) {
    if (!localData[area.id]) {
        localData[area.id] = fetchJsonRetry(area.file, {}, 2, 15000)
            .catch((error) => {
                delete localData[area.id];
                throw error;
            });
    }
    return localData[area.id];
}

// Download the bundled places for the city on the screen in advance
function preloadLocalPlaces() {
    const area = areaFor(L.latLngBounds([state.map.getCenter()]));
    if (area) {
        loadLocalArea(area).catch(() => {});
    }
}

function routeSearchBounds() {
    const box = L.latLngBounds(state.path);
    const padLat = MAX_DISTANCE_FROM_ROUTE / 111320;
    const padLng = padLat / Math.cos(box.getCenter().lat * Math.PI / 180);
    return L.latLngBounds(
        [box.getSouth() - padLat, box.getWest() - padLng],
        [box.getNorth() + padLat, box.getEast() + padLng]
    );
}

// Resolves to [{ latlng, name, address, hours }]
function getPlaces(type) {
    const bounds = routeSearchBounds();
    const area = areaFor(L.latLngBounds(state.path));
    if (area) {
        return loadLocalArea(area)
            .then((data) => (data[type.id] || []).map((row) => ({
                latlng: L.latLng(row[0], row[1]),
                name: row[2] || type.fallback,
                address: row[3] || '',
                hours: row[4] ? 'Круглосуточно' : ''
            })))
            .catch(() => getPlacesFromOverpass(type, bounds));
    }
    return getPlacesFromOverpass(type, bounds);
}

function getPlacesFromOverpass(type, bounds) {
    // A bounding box query is much lighter for the server than a search along a line;
    // places too far from the route are filtered out afterwards
    const bbox = [bounds.getSouth(), bounds.getWest(), bounds.getNorth(), bounds.getEast()]
        .map((value) => value.toFixed(5)).join(',');
    const query = `[out:json][timeout:25][bbox:${bbox}];(node${type.filter};way${type.filter};);out center tags 1500;`;
    return fetchOverpass(query).then((data) => {
        const places = [];
        for (const element of data.elements || []) {
            const lat = element.lat !== undefined ? element.lat : element.center && element.center.lat;
            const lon = element.lon !== undefined ? element.lon : element.center && element.center.lon;
            if (lat === undefined || lon === undefined) {
                continue;
            }
            const tags = element.tags || {};
            places.push({
                latlng: L.latLng(lat, lon),
                name: tags.name || tags.brand || type.fallback,
                address: [tags['addr:street'], tags['addr:housenumber']].filter(Boolean).join(', '),
                hours: tags.opening_hours === '24/7' ? 'Круглосуточно' : ''
            });
        }
        return places;
    });
}

function loadPoi(type, background) {
    const route = state.route;
    state.poi[type.id] = { status: 'loading', items: [], layer: null };
    buildPoiChips();
    if (!background) {
        $('places').hidden = true;
    }

    getPlaces(type)
        .then((places) => {
            if (state.route !== route) {
                return;
            }
            const start = state.points.a.latlng;
            const bounds = routeSearchBounds();
            const items = [];
            for (const place of places) {
                if (!bounds.contains(place.latlng)) {
                    continue;
                }
                const fromRoute = distanceToRoute(place.latlng);
                if (fromRoute > MAX_DISTANCE_FROM_ROUTE) {
                    continue;
                }
                place.fromRoute = fromRoute;
                place.fromStart = place.latlng.distanceTo(start);
                items.push(place);
            }
            items.sort((x, y) => x.fromStart - y.fromStart);
            const shown = items.slice(0, MAX_PLACES_SHOWN);

            const layer = L.layerGroup();
            for (const item of shown) {
                item.marker = L.marker(item.latlng, {
                    icon: L.divIcon({ className: '', html: `<div class="poi">${type.icon}</div>`, iconSize: [30, 30], iconAnchor: [15, 15] })
                });
                const popup = document.createElement('div');
                const title = document.createElement('strong');
                title.textContent = item.name;
                popup.appendChild(title);
                const extra = [item.address, item.hours, `${formatDistance(item.fromRoute)} от маршрута`].filter(Boolean);
                for (const line of extra) {
                    popup.appendChild(document.createElement('br'));
                    popup.appendChild(document.createTextNode(line));
                }
                item.marker.bindPopup(popup);
                layer.addLayer(item.marker);
            }
            state.poi[type.id] = { status: 'done', items: shown, layer: layer };
            if (state.activePoi === type.id) {
                layer.addTo(state.map);
                renderPlaces(type);
            }
            buildPoiChips();
        })
        .catch(() => {
            if (state.route !== route) {
                return;
            }
            delete state.poi[type.id];
            const wasActive = state.activePoi === type.id;
            if (wasActive) {
                state.activePoi = null;
            }
            buildPoiChips();
            if (wasActive || !background) {
                toast('Серверы мест сейчас заняты. Попробуйте через минуту.');
            }
        });
}

function renderPlaces(type) {
    const list = $('places');
    const info = state.poi[type.id];
    list.innerHTML = '';
    if (!info.items.length) {
        const li = document.createElement('li');
        li.textContent = `${type.label}: рядом с маршрутом ничего не найдено`;
        list.appendChild(li);
    }
    for (const item of info.items) {
        const li = document.createElement('li');
        const icon = document.createElement('span');
        icon.className = 'step-icon';
        icon.textContent = type.icon;
        const text = document.createElement('span');
        text.className = 'place-text';
        text.textContent = item.name;
        const sub = document.createElement('span');
        sub.className = 'place-sub';
        sub.textContent = [item.address, item.hours, `${formatDistance(item.fromRoute)} от маршрута`].filter(Boolean).join(' · ');
        text.appendChild(sub);
        const dist = document.createElement('span');
        dist.className = 'place-dist';
        dist.textContent = formatDistance(item.fromStart);
        li.appendChild(icon);
        li.appendChild(text);
        li.appendChild(dist);
        li.addEventListener('click', () => {
            state.map.flyTo(item.latlng, 17, { duration: 0.5 });
            item.marker.openPopup();
            $('sheet').classList.add('collapsed');
            updateSheetHeight();
        });
        list.appendChild(li);
    }
    list.hidden = false;
    updateSheetHeight();
}
