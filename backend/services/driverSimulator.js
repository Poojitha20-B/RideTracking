// services/driverSimulator.js
const { geoAdd, hSet, getKey, setKey } = require('../config/redis');

const SIMULATED_DRIVERS = [
  { id: 'driver_001', name: 'Ravi Kumar',   vehicle: 'Maruti Swift',  color: '#FF6B35', plate: 'KA01AB1234' },
  { id: 'driver_002', name: 'Priya Sharma', vehicle: 'Honda City',    color: '#4ECDC4', plate: 'KA02CD5678' },
  { id: 'driver_003', name: 'Amit Singh',   vehicle: 'Hyundai i20',   color: '#45B7D1', plate: 'KA03EF9012' },
  { id: 'driver_004', name: 'Meera Nair',   vehicle: 'Tata Nexon',    color: '#96CEB4', plate: 'KA04GH3456' },
  { id: 'driver_005', name: 'Suresh Reddy', vehicle: 'Kia Seltos',    color: '#DDA0DD', plate: 'KA05IJ7890' },
];

const BASE_LAT = 12.9716;
const BASE_LNG = 77.5946;
const SPREAD   = 0.03;
const STEP     = 0.0003;

let driverPositions  = {};
let movementInterval = null;
let isRunning        = false;

// Active trip tracking per driver
const activeTripDrivers = {};

const initDriverPositions = () => {
  SIMULATED_DRIVERS.forEach(driver => {
    driverPositions[driver.id] = {
      lat:     BASE_LAT + (Math.random() - 0.5) * SPREAD * 2,
      lng:     BASE_LNG + (Math.random() - 0.5) * SPREAD * 2,
      heading: Math.random() * Math.PI * 2,
      speed:   0.5 + Math.random() * 0.5,
      ...driver
    };
  });
};

const seedDrivers = async (userLat, userLng) => {
  const lat = userLat || BASE_LAT;
  const lng = userLng || BASE_LNG;

  SIMULATED_DRIVERS.forEach((driver, i) => {
    const angle = (i / SIMULATED_DRIVERS.length) * Math.PI * 2;
    const dist  = 0.008 + Math.random() * 0.015;
    driverPositions[driver.id] = {
      lat:     lat + Math.sin(angle) * dist,
      lng:     lng + Math.cos(angle) * dist * 1.2,
      heading: angle + Math.PI,
      speed:   0.5 + Math.random() * 0.5,
      ...driver
    };
  });

  for (const driver of SIMULATED_DRIVERS) {
    const pos = driverPositions[driver.id];
    await geoAdd('driver_locations', pos.lng, pos.lat, driver.id);
    await hSet(`driver:${driver.id}`, 'name',    driver.name);
    await hSet(`driver:${driver.id}`, 'vehicle', driver.vehicle);
    await hSet(`driver:${driver.id}`, 'plate',   driver.plate);
    await hSet(`driver:${driver.id}`, 'color',   driver.color);
    await hSet(`driver:${driver.id}`, 'status',  'available');
    await hSet(`driver:${driver.id}`, 'rating',  (4.5 + Math.random() * 0.5).toFixed(1));
  }
  console.log(`Seeded ${SIMULATED_DRIVERS.length} drivers into Redis geospatial index`);
};

// Internal: move one step toward target. Returns true if arrived.
const _moveToward = async (driverId, targetLat, targetLng) => {
  const pos = driverPositions[driverId];
  if (!pos) return true;
  const dLat = parseFloat(targetLat) - pos.lat;
  const dLng = parseFloat(targetLng) - pos.lng;
  const dist = Math.sqrt(dLat * dLat + dLng * dLng);
  if (dist < 0.0002) return true;
  const step = Math.min(STEP * 2, dist * 0.25);
  pos.lat += (dLat / dist) * step;
  pos.lng += (dLng / dist) * step;
  await geoAdd('driver_locations', pos.lng, pos.lat, driverId);
  return false;
};

const handleActiveTripDriver = async (driverId) => {
  const tripInfo = activeTripDrivers[driverId];
  if (!tripInfo) return;
  const { phase, pickupLat, pickupLng, dropLat, dropLng, tripId } = tripInfo;

  if (phase === 'to_pickup') {
    const arrived = await _moveToward(driverId, pickupLat, pickupLng);
    if (arrived) {
      activeTripDrivers[driverId].phase = 'to_drop';
      try {
        const tripRaw = await getKey(`trip:${tripId}`);
        if (tripRaw) {
          const trip = JSON.parse(tripRaw);
          trip.status = 'arrived';
          await setKey(`trip:${tripId}`, JSON.stringify(trip), 3600);
        }
      } catch (e) {}
      console.log(`Driver ${driverId} arrived at pickup for trip ${tripId}`);
      if (!dropLat || !dropLng) delete activeTripDrivers[driverId];
    }
  } else if (phase === 'to_drop') {
    if (!dropLat || !dropLng) { delete activeTripDrivers[driverId]; return; }

    // Set status to in_progress on first move toward drop
    if (!tripInfo.inProgressSet) {
      activeTripDrivers[driverId].inProgressSet = true;
      try {
        const tripRaw = await getKey(`trip:${tripId}`);
        if (tripRaw) {
          const trip = JSON.parse(tripRaw);
          trip.status = 'in_progress';
          await setKey(`trip:${tripId}`, JSON.stringify(trip), 3600);
          console.log(`Trip ${tripId} status → in_progress`);
        }
      } catch (e) {}
    }

    const arrived = await _moveToward(driverId, dropLat, dropLng);
    if (arrived) {
      console.log(`Driver ${driverId} reached drop for trip ${tripId}`);
      delete activeTripDrivers[driverId];
      if (tripInfo.onDropArrived) tripInfo.onDropArrived(tripId, driverId);
    }
  }
};

const moveDrivers = async () => {
  for (const driver of SIMULATED_DRIVERS) {
    const pos = driverPositions[driver.id];
    if (!pos) continue;

    if (activeTripDrivers[driver.id]) {
      await handleActiveTripDriver(driver.id);
      continue;
    }

    // Random walk for free drivers
    pos.heading += (Math.random() - 0.5) * 0.4;
    pos.lat     += Math.sin(pos.heading) * STEP * pos.speed;
    pos.lng     += Math.cos(pos.heading) * STEP * pos.speed;

    const latDiff = pos.lat - BASE_LAT;
    const lngDiff = pos.lng - BASE_LNG;
    if (Math.abs(latDiff) > SPREAD) pos.heading = Math.PI - pos.heading;
    if (Math.abs(lngDiff) > SPREAD) pos.heading = -pos.heading;

    await geoAdd('driver_locations', pos.lng, pos.lat, driver.id);

    // Breadcrumb trail — store last 20 positions (Redis LIST concept)
    try {
      const bcKey = 'breadcrumb:' + driver.id;
      const existing = await getKey(bcKey);
      const trail = existing ? JSON.parse(existing) : [];
      trail.push({ lat: parseFloat(pos.lat.toFixed(6)), lng: parseFloat(pos.lng.toFixed(6)), t: Date.now() });
      if (trail.length > 20) trail.shift();
      await setKey(bcKey, JSON.stringify(trail), 3600);
    } catch(e) {}
  }
};

const startSimulation = async (userLat, userLng) => {
  if (isRunning) return;
  isRunning = true;
  initDriverPositions();
  await seedDrivers(userLat, userLng);

  // Seed surge multiplier and trip counts into Redis
  const hr = new Date().getHours();
  const surge = (hr >= 17 && hr <= 21) ? '1.5' : (hr >= 7 && hr <= 9) ? '1.3' : '1.0';
  await setKey('surge:current', surge);
  // Seed leaderboard trip counts
  const counts = [743, 621, 589, 412, 358];
  for (let i = 0; i < SIMULATED_DRIVERS.length; i++) {
    await hSet('driver:' + SIMULATED_DRIVERS[i].id, 'trips', counts[i].toString());
  }

  movementInterval = setInterval(moveDrivers, 1500);
  console.log('Driver movement simulation started (1.5s intervals)');
};

const stopSimulation = () => {
  if (movementInterval) clearInterval(movementInterval);
  isRunning = false;
};

// Register a driver for two-phase trip simulation: pickup -> drop
const startTripSimulation = (driverId, pickupLat, pickupLng, dropLat, dropLng, tripId, onDropArrived) => {
  activeTripDrivers[driverId] = {
    phase:     'to_pickup',
    pickupLat: parseFloat(pickupLat),
    pickupLng: parseFloat(pickupLng),
    dropLat:   dropLat ? parseFloat(dropLat) : null,
    dropLng:   dropLng ? parseFloat(dropLng) : null,
    tripId,
    onDropArrived
  };
};

const stopTripSimulation = (driverId) => {
  delete activeTripDrivers[driverId];
};

// Legacy compatibility
const moveDriverToward = async (driverId, targetLat, targetLng) => {
  return await _moveToward(driverId, targetLat, targetLng);
};

const getDriverPosition = (driverId) => driverPositions[driverId] || null;
const getAllPositions    = ()         => driverPositions;
const getDriverList     = ()         => SIMULATED_DRIVERS;

module.exports = {
  startSimulation, stopSimulation, seedDrivers,
  startTripSimulation, stopTripSimulation, moveDriverToward,
  getDriverPosition, getAllPositions, getDriverList
};