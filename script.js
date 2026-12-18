let map, directionsService, directionsRenderer;
let markers = [];
let gasStations = [];
let cafes = [];

function initMap() {
    const astana = { lat: 51.169392, lng: 71.449074 };
    map = new google.maps.Map(document.getElementById('map'), {
        zoom: 12,
        center: astana
    });

    directionsService = new google.maps.DirectionsService();
    directionsRenderer = new google.maps.DirectionsRenderer({ suppressMarkers: true });
    directionsRenderer.setMap(map);
    directionsRenderer.setPanel(document.getElementById('directionsPanel'));

    map.addListener('click', (event) => {
        addMarker(event.latLng);
    });
}

function addMarker(location) {
    if (markers.length >= 2) {
        alert("You can only add two markers.");
        return;
    }
    const marker = new google.maps.Marker({
        position: location,
        map: map
    });
    markers.push(marker);
    if (markers.length === 2) {
        calculateRoute();
    }
}

function clearMarkers() {
    for (let marker of markers) {
        marker.setMap(null);
    }
    markers = [];
    clearPlaceMarkers(gasStations);
    clearPlaceMarkers(cafes);
    directionsRenderer.set('directions', null);
    document.getElementById('route-details').style.display = 'none';
    document.getElementById('places-details').style.display = 'none';
}

function calculateRoute() {
    if (markers.length < 2) {
        alert("Please select at least two points on the map.");
        return;
    }
    const start = markers[0].getPosition();
    const end = markers[1].getPosition();
    const request = {
        origin: start,
        destination: end,
        travelMode: 'DRIVING'
    };
    directionsService.route(request, (result, status) => {
        if (status === 'OK') {
            directionsRenderer.setDirections(result);
            document.getElementById('route-details').style.display = 'block';
            showNearbyPlaces();
        } else {
            alert('Directions request failed due to ' + status);
        }
    });
}

// Максимальное расстояние от маршрута до места (в метрах)
const MAX_DISTANCE_FROM_ROUTE = 2000;

function clearPlaceMarkers(collection) {
    for (let item of collection) {
        item.marker.setMap(null);
    }
    collection.length = 0;
}

function showNearbyPlaces() {
    const path = directionsRenderer.getDirections().routes[0].overview_path;
    const bounds = new google.maps.LatLngBounds();
    for (let i = 0; i < path.length; i++) {
        bounds.extend(path[i]);
    }
    clearPlaceMarkers(gasStations);
    clearPlaceMarkers(cafes);
    searchPlaces(bounds, path, 'gas_station', gasStations);
    searchPlaces(bounds, path, 'cafe', cafes);
}

function distanceToRoute(location, path) {
    let min = Infinity;
    for (let point of path) {
        const d = google.maps.geometry.spherical.computeDistanceBetween(location, point);
        if (d < min) {
            min = d;
        }
    }
    return min;
}

function searchPlaces(bounds, path, type, collection) {
    const service = new google.maps.places.PlacesService(map);
    service.nearbySearch({
        bounds: bounds,
        type: type
    }, (results, status) => {
        if (status === google.maps.places.PlacesServiceStatus.OK) {
            for (let place of results) {
                if (distanceToRoute(place.geometry.location, path) <= MAX_DISTANCE_FROM_ROUTE) {
                    const marker = new google.maps.Marker({
                        map: map,
                        position: place.geometry.location,
                        title: place.name
                    });
                    collection.push({
                        marker: marker,
                        name: place.name,
                        vicinity: place.vicinity || '',
                        location: place.geometry.location
                    });
                }
            }
        }
    });
}

function addToPlacesList(place) {
    const placesList = document.getElementById('places-list');
    const li = document.createElement('li');
    const meters = google.maps.geometry.spherical.computeDistanceBetween(place.location, markers[0].getPosition());
    const km = (meters / 1000).toFixed(2);
    li.textContent = place.vicinity
        ? `${place.name} (${place.vicinity}) - ${km} km`
        : `${place.name} - ${km} km`;
    placesList.appendChild(li);
}

function showPlacesList(collection, emptyMessage) {
    document.getElementById('places-details').style.display = 'block';
    const placesList = document.getElementById('places-list');
    placesList.innerHTML = '';
    if (collection.length === 0 || markers.length === 0) {
        const li = document.createElement('li');
        li.textContent = emptyMessage;
        placesList.appendChild(li);
        return;
    }
    for (let place of collection) {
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
    showPlacesList(gasStations, 'No gas stations found. Build a route first.');
}

function showCafes() {
    showPlacesList(cafes, 'No cafes found. Build a route first.');
}
