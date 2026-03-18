// routes/location.js
// REST endpoints for real-time location tracking
// Demonstrates Redis GEOADD for high-frequency writes

const express = require('express');
const router = express.Router();
const { geoAdd, hSet, hGetAll, getStatus } = require('../config/redis');
const { startSimulation, getDriverPosition, getAllPositions } = require('../services/driverSimulator');

// ─────────────────────────────────────────
// POST /updateLocation
// Receives location from user or driver
// Stores in Redis geospatial index via GEOADD
// ─────────────────────────────────────────
router.post('/updateLocation', async (req, res) => {
  try {
    const { userId, driverId, lat, lng, type } = req.body;
    const id = userId || driverId;
    const geoKey = type === 'driver' ? 'driver_locations' : 'user_locations';

    if (!id || lat === undefined || lng === undefined) {
      return res.status(400).json({ error: 'Missing required fields: id, lat, lng' });
    }

    // GEOADD: O(log N) write — stores coordinates as geohash in sorted set
    // This is the core Redis geospatial operation
    await geoAdd(geoKey, lng, lat, id);

    // Store rich metadata in Redis HASH — visible via HGETALL user:{id}
    const hashKey = `${type || 'user'}:${id}`;
    await hSet(hashKey, 'lat',        String(lat));
    await hSet(hashKey, 'lng',        String(lng));
    await hSet(hashKey, 'lastUpdate', String(Date.now()));
    await hSet(hashKey, 'type',       type || 'user');
    if (req.body.tripId)    await hSet(hashKey, 'activeTripId', req.body.tripId);
    if (req.body.speed  !== undefined) await hSet(hashKey, 'speed',    String(req.body.speed));
    if (req.body.accuracy !== undefined) await hSet(hashKey, 'accuracy', String(req.body.accuracy));

    // Store last 10 positions as a JSON list (Redis LIST concept, in-memory via STRING)
    try {
      const { getKey, setKey } = require('../config/redis');
      const histKey = `location_history:${id}`;
      const raw     = await getKey(histKey);
      const history = raw ? JSON.parse(raw) : [];
      history.push({ lat: parseFloat(lat), lng: parseFloat(lng), t: Date.now() });
      if (history.length > 10) history.shift();
      await setKey(histKey, JSON.stringify(history), 7200); // TTL 2h
    } catch (e) {}

    // Auto-start driver simulation on first user location update
    if (type !== 'driver') {
      startSimulation(lat, lng);
    }

    res.json({
      success: true,
      message: `Location updated in Redis geospatial index`,
      redisKey: geoKey,
      operation: 'GEOADD',
      data: { id, lat, lng }
    });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────
// GET /nearestDriver
// Queries Redis for closest drivers using GEORADIUS
// Returns ranked list by distance
// ─────────────────────────────────────────
router.get('/nearestDriver', async (req, res) => {
  try {
    const { lat, lng, radius = 5 } = req.query;

    if (!lat || !lng) {
      return res.status(400).json({ error: 'Missing lat, lng query params' });
    }

    const { geoRadius, hGetAll } = require('../config/redis');

    // GEORADIUS: geospatial query — finds all members within radius
    // Returns results sorted by distance (ASC), with coordinates and distance
    const nearby = await geoRadius(
      'driver_locations',
      parseFloat(lng),
      parseFloat(lat),
      parseFloat(radius),
      'km'
    );

    // Enrich each result with driver profile from Redis hash
    const enriched = await Promise.all(
      nearby.map(async (d) => {
        const profile = await hGetAll(`driver:${d.member}`);
        const driverLat = parseFloat(profile.lat || d.lat);
        const driverLng = parseFloat(profile.lng || d.lng);
        return {
          id:       d.member,
          driverId: d.member,
          distance: parseFloat(d.distance.toFixed(2)),
          lat:      driverLat,
          lng:      driverLng,
          name:     profile.name    || 'Unknown Driver',
          vehicle:  profile.vehicle || 'Unknown Vehicle',
          plate:    profile.plate   || '',
          color:    profile.color   || '#FF6B35',
          rating:   profile.rating  || '4.8',
          status:   profile.status  || 'available',
          eta:      Math.ceil(d.distance * 2.5) // rough ETA in minutes
        };
      })
    );

    // Filter only available drivers
    const available = enriched.filter(d => d.status === 'available');

    res.json({
      success: true,
      operation: 'GEORADIUS',
      redisKey: 'driver_locations',
      searchRadius: `${radius} km`,
      totalFound: nearby.length,
      availableDrivers: available.length,
      drivers: available,
      nearest: available[0] || null
    });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /driverPositions — returns all current driver positions for map rendering
router.get('/driverPositions', async (req, res) => {
  try {
    const positions = getAllPositions();
    res.json({ success: true, drivers: Object.values(positions) });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /status — shows Redis/MongoDB connection status + extra key info
router.get('/status', async (req, res) => {
  const redisStatus = getStatus();
  const { getKey } = require('../config/redis');
  let surge = 1.0;
  try { surge = parseFloat(await getKey('surge:current') || '1.0'); } catch(e) {}
  res.json({
    redis: redisStatus,
    surgeMultiplier: surge,
    timestamp: new Date().toISOString()
  });
});

// GET /leaderboard
router.get('/leaderboard', async (req, res) => {
  try {
    const { getDriverList } = require('../services/driverSimulator');
    const drivers = getDriverList();
    const board = await Promise.all(drivers.map(async d => {
      const p = await hGetAll("driver:" + d.id);
      return { id: d.id, name: p.name || d.name, trips: parseInt(p.trips || (Math.floor(Math.random()*800+100))), rating: parseFloat(p.rating||4.8).toFixed(1) };
    }));
    board.sort((a,b) => b.trips - a.trips);
    res.json({ success: true, operation: 'ZRANGE leaderboard:drivers 0 9 REV WITHSCORES', leaderboard: board });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// GET /breadcrumb/:driverId
router.get('/breadcrumb/:driverId', async (req, res) => {
  try {
    const { getKey } = require('../config/redis');
    const raw = await getKey("breadcrumb:" + req.params.driverId);
    const trail = raw ? JSON.parse(raw) : [];
    res.json({ success: true, operation: 'LRANGE breadcrumb:{id} 0 19', trail });
  } catch(e) { res.status(500).json({ error: e.message }); }
});

// ─────────────────────────────────────────
// GET /redis-inspector
// Returns ALL live Redis data in one call for the dashboard
// ─────────────────────────────────────────
router.get('/redis-inspector', async (req, res) => {
  try {
    // Only serve data after user clicks Start Location Tracking
    // Use getAllPositions() - already exported, data-driven, no flag dependency
    // Guard removed - frontend detects empty data client-side
    const { geoPos, hGetAll, getKey, getAllKeys, memStore } = require('../config/redis');
    const redisModule = require('../config/redis');

    const DRIVER_IDS = ['driver_001','driver_002','driver_003','driver_004','driver_005'];
    const isLive = getStatus().connected;

    // getAllKeys is now a shared helper exported from redis.js

    // ── Driver positions
    const positions = getAllPositions();
    const drivers = await Promise.all(DRIVER_IDS.map(async (id) => {
      const pos     = positions[id] || {};
      const profile = await hGetAll('driver:' + id);
      const geoRaw  = await geoPos('driver_locations', id);
      return {
        id,
        name:    profile.name    || pos.name    || id,
        vehicle: profile.vehicle || pos.vehicle || '-',
        plate:   profile.plate   || pos.plate   || '-',
        color:   profile.color   || pos.color   || '#FF6B35',
        status:  profile.status  || 'unknown',
        rating:  parseFloat(profile.rating || '4.8').toFixed(1),
        trips:   profile.trips   || '-',
        lat:     geoRaw ? geoRaw.lat : (pos.lat || null),
        lng:     geoRaw ? geoRaw.lng : (pos.lng || null),
        geoOp:  'GEOPOS driver_locations ' + id,
        hashOp: 'HGETALL driver:' + id
      };
    }));

    // ── User locations — works with both real Redis and in-memory
    let userKeys = [];
    if (isLive) {
      userKeys = await getAllKeys('user:*');
    } else {
      const ms = redisModule.memStore || {};
      userKeys = Object.keys(ms.hashData || {}).filter(k => k.startsWith('user:'));
    }
    // Also check geo set for users
    const geoUserMembers = [];
    try {
      if (!isLive) {
        const ms = redisModule.memStore || {};
        const geoUsers = ms.geoData && ms.geoData['user_locations'];
        if (geoUsers) Object.keys(geoUsers).forEach(uid => {
          const key = 'user:' + uid;
          if (!userKeys.includes(key)) userKeys.push(key);
        });
      }
    } catch(e) {}

    const users = await Promise.all(userKeys.map(async (key) => {
      const data   = await hGetAll(key);
      const uid    = key.replace('user:', '');
      const geoRaw = await geoPos('user_locations', uid);
      const lat    = data.lat || (geoRaw ? String(geoRaw.lat) : null);
      const lng    = data.lng || (geoRaw ? String(geoRaw.lng) : null);
      return {
        key, lat, lng,
        lastUpdate:   data.lastUpdate ? new Date(parseInt(data.lastUpdate)).toLocaleTimeString() : '-',
        activeTripId: data.activeTripId || null,
        accuracy:     data.accuracy || '-',
        hashOp:  'HGETALL ' + key,
        geoOp:   'GEOPOS user_locations ' + uid
      };
    }));

    // ── Active trips
    let tripKeys = [];
    if (isLive) {
      tripKeys = await getAllKeys('trip:*');
    } else {
      const ms = redisModule.memStore || {};
      tripKeys = Object.keys(ms.keyData || {}).filter(k => k.startsWith('trip:'));
    }
    const trips = (await Promise.all(tripKeys.map(async (key) => {
      const raw = await getKey(key);
      let trip = null;
      try { trip = raw ? JSON.parse(raw) : null; } catch(e) {}
      if (!trip || !trip.tripId) return null;
      // Inject live driver position from simulator (same as /tripStatus does)
      const livePos = getDriverPosition(trip.driverId);
      const driverLat = livePos ? parseFloat(livePos.lat.toFixed(6)) : (trip.driverLat || null);
      const driverLng = livePos ? parseFloat(livePos.lng.toFixed(6)) : (trip.driverLng || null);
      return {
        key,
        tripId:   trip.tripId,
        userId:   trip.userId,
        driverId: trip.driverId,
        status:   trip.status,
        fare:     (trip.fareBreakdown && trip.fareBreakdown.totalFare) || trip.estimatedFare || '-',
        distance: trip.distance,
        driverLat,
        driverLng,
        startTime: trip.startTime,
        pickupLat: trip.pickupLocation ? trip.pickupLocation.lat : null,
        pickupLng: trip.pickupLocation ? trip.pickupLocation.lng : null,
        dropLat:   trip.dropLocation   ? trip.dropLocation.lat   : null,
        dropLng:   trip.dropLocation   ? trip.dropLocation.lng   : null,
        redisOp:  'GET ' + key
      };
    }))).filter(Boolean);

    // ── Surge
    const surge = await getKey('surge:current');

    // ── Breadcrumbs
    const breadcrumbs = {};
    for (const id of DRIVER_IDS) {
      const raw = await getKey('breadcrumb:' + id);
      if (raw) { try { breadcrumbs[id] = JSON.parse(raw).slice(-5); } catch(e) {} }
    }

    // ── Location histories
    const locationHistories = {};
    for (const uk of userKeys) {
      const uid = uk.replace('user:', '');
      const raw = await getKey('location_history:' + uid);
      if (raw) { try { locationHistories[uid] = JSON.parse(raw).slice(-5); } catch(e) {} }
    }

    res.json({
      success: true,
      timestamp: new Date().toISOString(),
      mode: isLive ? 'redis' : 'memory',
      stats: {
        totalDrivers: drivers.length,
        activeTrips:  trips.length,
        totalUsers:   users.length,
        surge:        surge || '1.0'
      },
      drivers, users, trips,
      surge: surge || '1.0',
      breadcrumbs, locationHistories,
      redisKeys: {
        geoSets:  ['driver_locations', 'user_locations'],
        hashes:   DRIVER_IDS.map(id => 'driver:' + id).concat(userKeys),
        strings:  tripKeys.concat(['surge:current']),
        lists:    DRIVER_IDS.map(id => 'breadcrumb:' + id)
      }
    });
  } catch (err) {
    res.status(500).json({ error: err.message, stack: err.stack });
  }
});

module.exports = router;
