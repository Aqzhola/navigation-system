// Free, key-less services:
//   map tiles  – OpenStreetMap
//   routing    – OSRM public server
//   places     – Overpass API (OpenStreetMap data)
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSRM_URL = 'https://router.project-osrm.org/route/v1/driving/';
// Overpass servers are often busy, so mirrors are tried one after another
const OVERPASS_URLS = [
    'https://overpass-api.de/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter'
];

// Maximum distance from the route to a place (metres)
const MAX_DISTANCE_FROM_ROUTE = 2000;
// Maximum number of route points sent to Overpass (keeps the query small)
const MAX_QUERY_POINTS = 80;

let map;
let markers = [];
let routeLine = null;
let gasStations = [];
let cafes = [];
let placesLoading = false;

function showMapError(message) {
    const mapDiv = document.getElementById('map');
    mapDiv.innerHTML = '';
    mapDiv.style.display = 'flex';
    mapDiv.style.alignItems = 'center';
    mapDiv.style.justifyContent = 'center';
    mapDiv.style.textAlign = 'center';
    mapDiv.style.padding = '10px';
    mapDiv.style.boxSizing = 'border-box';
    mapDiv.style.background = '#fdecea';
    mapDiv.style.color = '#b71c1c';
    mapDiv.textContent = 'Map could not be loaded: ' + message + '. Please reload the page.';
}

function initMap() {
    if (typeof L === 'undefined') {
        showMapError('map library not loaded');
        return;
    }
    try {
        createMap();
    } catch (error) {
        showMapError(error.message);
    }
}

function createMap() {
    const astana = [51.169392, 71.449074];
    map = L.map('map').setView(astana, 12);

    L.tileLayer(TILE_URL, {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);

    map.on('click', (event) => {
        addMarker(event.latlng);
    });
}

function addMarker(location) {
    if (markers.length >= 2) {
        alert("You can only add two markers.");
        return;
    }
    const marker = L.marker(location).addTo(map);
    marker.bindTooltip(markers.length === 0 ? 'Start' : 'Finish');
    markers.push(marker);
    if (markers.length === 2) {
        calculateRoute();
    }
}

function clearPlaceMarkers(collection) {
    for (let item of collection) {
        map.removeLayer(item.marker);
    }
    collection.length = 0;
}

function clearMarkers() {
    for (let marker of markers) {
        map.removeLayer(marker);
    }
    markers = [];
    clearPlaceMarkers(gasStations);
    clearPlaceMarkers(cafes);
    if (routeLine) {
        map.removeLayer(routeLine);
        routeLine = null;
    }
    document.getElementById('route-summary').innerHTML = '';
    document.getElementById('directionsPanel').innerHTML = '';
    document.getElementById('route-details').style.display = 'none';
    document.getElementById('places-details').style.display = 'none';
}

function calculateRoute() {
    if (markers.length < 2) {
        alert("Please select at least two points on the map.");
        return;
    }
    const start = markers[0].getLatLng();
    const end = markers[1].getLatLng();
    const url = `${OSRM_URL}${start.lng},${start.lat};${end.lng},${end.lat}` +
        '?overview=full&geometries=geojson&steps=true';

    fetch(url)
        .then(response => response.json())
        .then(data => {
            if (data.code !== 'Ok' || !data.routes || data.routes.length === 0) {
                alert('Route not found: ' + (data.message || data.code));
                return;
            }
            const route = data.routes[0];
            // GeoJSON is [lng, lat]; Leaflet wants [lat, lng]
            const path = route.geometry.coordinates.map(c => L.latLng(c[1], c[0]));

            if (routeLine) {
                map.removeLayer(routeLine);
            }
            routeLine = L.polyline(path, { color: '#007bff', weight: 5 }).addTo(map);
            map.fitBounds(routeLine.getBounds(), { padding: [20, 20] });

            showRouteDetails(route);
            showNearbyPlaces(path);
        })
        .catch(error => {
            alert('Directions request failed: ' + error.message);
        });
}

function formatDistance(metres) {
    return metres >= 1000 ? `${(metres / 1000).toFixed(2)} km` : `${Math.round(metres)} m`;
}

function formatDuration(seconds) {
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) {
        return `${minutes} min`;
    }
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function describeStep(step) {
    const m = step.maneuver;
    const modifier = m.modifier ? ` ${m.modifier}` : '';
    const road = step.name ? ` onto ${step.name}` : '';
    switch (m.type) {
        case 'depart':
            return `Start${step.name ? ' on ' + step.name : ''}`;
        case 'arrive':
            return 'Arrive at destination';
        case 'turn':
        case 'end of road':
            if (m.modifier === 'straight') {
                return `Go straight${road}`;
            }
            return `Turn${modifier}${road}`;
        case 'continue':
        case 'new name':
            return `Continue${modifier}${road}`;
        case 'merge':
            return `Merge${modifier}${road}`;
        case 'on ramp':
            return `Take the ramp${modifier}${road}`;
        case 'off ramp':
            return `Take the exit${modifier}${road}`;
        case 'fork':
            return `Keep${modifier} at the fork${road}`;
        case 'roundabout':
        case 'rotary':
            return `At the roundabout take exit${m.exit ? ' ' + m.exit : ''}${road}`;
        default:
            return `${m.type.charAt(0).toUpperCase()}${m.type.slice(1)}${modifier}${road}`;
    }
}

function showRouteDetails(route) {
    document.getElementById('route-summary').innerHTML =
        `<p><strong>Distance:</strong> ${formatDistance(route.distance)}<br>` +
        `<strong>Time:</strong> ${formatDuration(route.duration)}</p>`;

    const panel = document.getElementById('directionsPanel');
    panel.innerHTML = '';
    const ol = document.createElement('ol');
    for (let leg of route.legs) {
        for (let step of leg.steps) {
            const li = document.createElement('li');
            li.textContent = step.distance > 0
                ? `${describeStep(step)} (${formatDistance(step.distance)})`
                : describeStep(step);
            ol.appendChild(li);
        }
    }
    panel.appendChild(ol);
    document.getElementById('route-details').style.display = 'block';
}

function samplePath(path) {
    if (path.length <= MAX_QUERY_POINTS) {
        return path;
    }
    const step = (path.length - 1) / (MAX_QUERY_POINTS - 1);
    const result = [];
    for (let i = 0; i < MAX_QUERY_POINTS; i++) {
        result.push(path[Math.round(i * step)]);
    }
    return result;
}

function showNearbyPlaces(path) {
    clearPlaceMarkers(gasStations);
    clearPlaceMarkers(cafes);

    // "around" with a list of points searches along the whole line
    const coords = samplePath(path).map(p => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join(',');
    const around = `(around:${MAX_DISTANCE_FROM_ROUTE},${coords})`;
    const query = `[out:json][timeout:25];
(
  nwr["amenity"="fuel"]${around};
  nwr["amenity"="cafe"]${around};
);
out center tags;`;

    placesLoading = true;
    fetchOverpass(query, 0)
        .then(data => {
            for (let element of data.elements) {
                const lat = element.lat !== undefined ? element.lat : element.center && element.center.lat;
                const lon = element.lon !== undefined ? element.lon : element.center && element.center.lon;
                if (lat === undefined || lon === undefined) {
                    continue;
                }
                const tags = element.tags || {};
                const isFuel = tags.amenity === 'fuel';
                addPlace(isFuel ? gasStations : cafes, isFuel, L.latLng(lat, lon), tags);
            }
        })
        .catch(error => {
            alert('Could not load gas stations and cafes: ' + error.message);
        })
        .finally(() => {
            placesLoading = false;
        });
}

function fetchOverpass(query, index) {
    return fetch(OVERPASS_URLS[index], {
        method: 'POST',
        body: 'data=' + encodeURIComponent(query),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
    })
        .then(response => {
            if (!response.ok) {
                throw new Error('HTTP ' + response.status);
            }
            // On internal errors some servers answer 200 with an HTML page
            return response.json().catch(() => {
                throw new Error('server is busy, please try again later');
            });
        })
        .catch(error => {
            if (index + 1 < OVERPASS_URLS.length) {
                return fetchOverpass(query, index + 1);
            }
            throw error;
        });
}

function addPlace(collection, isFuel, location, tags) {
    const name = tags.name || tags.brand || (isFuel ? 'Gas station' : 'Cafe');
    const street = [tags['addr:street'], tags['addr:housenumber']].filter(Boolean).join(' ');
    const marker = L.circleMarker(location, {
        radius: 7,
        color: '#fff',
        weight: 2,
        fillColor: isFuel ? '#e53935' : '#8d6e63',
        fillOpacity: 1
    }).addTo(map);
    marker.bindPopup(escapeHtml(name) + (street ? '<br>' + escapeHtml(street) : ''));
    collection.push({ marker: marker, name: name, vicinity: street, location: location });
}

function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
}

function addToPlacesList(place) {
    const placesList = document.getElementById('places-list');
    const li = document.createElement('li');
    const distance = formatDistance(map.distance(place.location, markers[0].getLatLng()));
    li.textContent = place.vicinity
        ? `${place.name} (${place.vicinity}) - ${distance}`
        : `${place.name} - ${distance}`;
    li.style.cursor = 'pointer';
    li.onclick = () => {
        closePlacesDetails();
        map.setView(place.location, 16);
        place.marker.openPopup();
    };
    placesList.appendChild(li);
}

function showPlacesList(collection, emptyMessage) {
    document.getElementById('places-details').style.display = 'block';
    const placesList = document.getElementById('places-list');
    placesList.innerHTML = '';
    if (collection.length === 0 || markers.length === 0) {
        const li = document.createElement('li');
        li.textContent = placesLoading ? 'Loading, please try again in a few seconds...' : emptyMessage;
        placesList.appendChild(li);
        return;
    }
    const start = markers[0].getLatLng();
    const sorted = collection.slice().sort((a, b) => map.distance(a.location, start) - map.distance(b.location, start));
    for (let place of sorted) {
        addToPlacesList(place);
    }
}

function closeRouteDetails() {
    document.getElementById('route-details').style.display = 'none';
}

function closePlacesDetails() {
    document.getElementById('places-details').style.display = 'none';
}

function showGasStations() {
    showPlacesList(gasStations, 'No gas stations found near the route. Build a route first.');
}

function showCafes() {
    showPlacesList(cafes, 'No cafes found near the route. Build a route first.');
}
