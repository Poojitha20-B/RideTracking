// config/redis.js
// Redis connection for real-time location data
// Uses geospatial indexing: GEOADD, GEORADIUS, GEOPOS

const Redis = require('ioredis');

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';

let redis = null;
let isConnected = false;

// In-memory fallback when Redis is unavailable (demo mode)
const memStore = {
  geoData: {},     // key -> [{ member, lat, lng }]
  hashData: {},    // key -> { field: value }
  keyData: {}      // key -> value
};

// ─────────────────────────────────────────
// REDIS CLIENT
// ─────────────────────────────────────────

const connectRedis = async () => {
  try {
    redis = new Redis(REDIS_URL, {
      connectTimeout: 3000,
      maxRetriesPerRequest: 1,
      retryStrategy: () => null, // Don't retry — fall through to demo mode
      lazyConnect: true
    });

    await redis.connect();
    isConnected = true;
    console.log('✅ Redis connected successfully');
    console.log(`   Cache: ${REDIS_URL}`);

    redis.on('error', (err) => {
      if (isConnected) {
        console.log('Redis error — switching to demo mode:', err.message);
        isConnected = false;
      }
    });

  } catch (err) {
    console.log('⚠️  Redis unavailable — using in-memory store (demo mode)');
    console.log('   Install Redis locally or set REDIS_URL for production use');
    isConnected = false;
  }
};

// ─────────────────────────────────────────
// GEO OPERATIONS
// Wraps Redis geo commands with in-memory fallback
// ─────────────────────────────────────────

const geoAdd = async (key, lng, lat, member) => {
  if (isConnected) {
    try {
      return await redis.geoadd(key, lng, lat, member);
    } catch (e) { isConnected = false; }
  }

  // In-memory fallback
  if (!memStore.geoData[key]) memStore.geoData[key] = {};
  memStore.geoData[key][member] = { lat: parseFloat(lat), lng: parseFloat(lng) };
  return 1;
};

const geoPos = async (key, member) => {
  if (isConnected) {
    try {
      const pos = await redis.geopos(key, member);
      return pos[0] ? { lng: parseFloat(pos[0][0]), lat: parseFloat(pos[0][1]) } : null;
    } catch (e) { isConnected = false; }
  }

  // In-memory fallback
  const entry = memStore.geoData[key]?.[member];
  return entry ? { lat: entry.lat, lng: entry.lng } : null;
};

// Haversine formula for in-memory geo radius queries
const haversineDistance = (lat1, lng1, lat2, lng2) => {
  const R = 6371; // Earth radius in km
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
    Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

const geoRadius = async (key, lng, lat, radius, unit = 'km') => {
  if (isConnected) {
    try {
      // GEORADIUS returns [member, [lng, lat], dist]
      const results = await redis.georadius(
        key, lng, lat, radius, unit,
        'ASC', 'WITHCOORD', 'WITHDIST', 'COUNT', 10
      );
      return results.map(r => ({
        member: r[0],
        distance: parseFloat(r[1]),
        lng: parseFloat(r[2][0]),
        lat: parseFloat(r[2][1])
      }));
    } catch (e) { isConnected = false; }
  }

  // In-memory fallback using Haversine
  const store = memStore.geoData[key] || {};
  const multiplier = unit === 'm' ? 1000 : 1;

  const results = Object.entries(store)
    .map(([member, pos]) => ({
      member,
      distance: haversineDistance(lat, lng, pos.lat, pos.lng),
      lat: pos.lat,
      lng: pos.lng
    }))
    .filter(r => r.distance <= radius / (unit === 'm' ? 1000 : 1))
    .sort((a, b) => a.distance - b.distance)
    .slice(0, 10);

  return results;
};

// ─────────────────────────────────────────
// HASH / KEY OPERATIONS
// ─────────────────────────────────────────

const hSet = async (key, field, value) => {
  if (isConnected) {
    try { return await redis.hset(key, field, value); } catch (e) { isConnected = false; }
  }
  if (!memStore.hashData[key]) memStore.hashData[key] = {};
  memStore.hashData[key][field] = value;
};

const hGetAll = async (key) => {
  if (isConnected) {
    try { return await redis.hgetall(key); } catch (e) { isConnected = false; }
  }
  return memStore.hashData[key] || {};
};

const setKey = async (key, value, expireSeconds = null) => {
  if (isConnected) {
    try {
      if (expireSeconds) return await redis.set(key, value, 'EX', expireSeconds);
      return await redis.set(key, value);
    } catch (e) { isConnected = false; }
  }
  memStore.keyData[key] = value;
};

const getKey = async (key) => {
  if (isConnected) {
    try { return await redis.get(key); } catch (e) { isConnected = false; }
  }
  return memStore.keyData[key] || null;
};

const delKey = async (key) => {
  if (isConnected) {
    try { return await redis.del(key); } catch (e) { isConnected = false; }
  }
  delete memStore.keyData[key];
  delete memStore.geoData[key];
  delete memStore.hashData[key];
};

const getStatus = () => ({ connected: isConnected, mode: isConnected ? 'redis' : 'memory' });

// Helper: get all keys matching a pattern (works with real Redis + fallback)
const getAllKeys = async (pattern) => {
  if (isConnected && redis) {
    try { return await redis.keys(pattern); } catch(e) { isConnected = false; }
  }
  const prefix = pattern.replace('*', '');
  const all = [
    ...Object.keys(memStore.hashData || {}),
    ...Object.keys(memStore.keyData  || {}),
    ...Object.keys(memStore.geoData  || {})
  ];
  return [...new Set(all)].filter(k => k.startsWith(prefix));
};

module.exports = {
  connectRedis,
  geoAdd,
  geoPos,
  geoRadius,
  hSet,
  hGetAll,
  setKey,
  getKey,
  delKey,
  getStatus,
  getAllKeys,   // for dashboard inspector
  memStore,    // for in-memory fallback inspection
  get _client(){ return redis; } // expose raw client if needed
};
