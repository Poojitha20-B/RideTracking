// server.js — RideShare NoSQL Demo Backend
// Architecture: Express → Redis (live) + MongoDB (persistent)

const express = require('express');
const cors = require('cors');
const path = require('path');

const { connectMongoDB } = require('./config/mongodb');
const { connectRedis } = require('./config/redis');
const locationRoutes = require('./routes/location');
const tripRoutes = require('./routes/trips');

const app = express();
const PORT = process.env.PORT || 3000;

// ─────────────────────────────────────────
// MIDDLEWARE
// ─────────────────────────────────────────
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../frontend')));

// ─────────────────────────────────────────
// API ROUTES
// ─────────────────────────────────────────
app.use('/api', locationRoutes);
app.use('/api', tripRoutes);

// Dashboard — Redis Inspector UI
app.get('/dashboard', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/dashboard.html'));
});

// Root — serves frontend
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '../frontend/index.html'));
});

// Architecture info endpoint
app.get('/api/architecture', (req, res) => {
  res.json({
    system: 'NoSQL Ride-Sharing Demo',
    architecture: {
      frontend: 'HTML + CSS + Leaflet.js + OpenStreetMap',
      backend: 'Node.js + Express',
      realTimeDB: {
        engine: 'Redis',
        purpose: 'Live location storage & geospatial queries',
        operations: ['GEOADD', 'GEORADIUS', 'GEOPOS', 'HSET', 'HGETALL']
      },
      persistentDB: {
        engine: 'MongoDB',
        purpose: 'Trip history, user & driver profiles',
        operations: ['insertOne', 'findOneAndUpdate', 'find']
      }
    },
    dataFlow: [
      '1. User opens app → Geolocation API captures coordinates',
      '2. Frontend → POST /updateLocation → Redis GEOADD',
      '3. Driver simulator seeds 5 drivers into Redis',
      '4. GET /nearestDriver → Redis GEORADIUS query',
      '5. POST /requestRide → Match driver, create trip',
      '6. Driver moves toward user (Redis updated every 1.5s)',
      '7. POST /completeTrip → MongoDB document insert, Redis cleanup'
    ]
  });
});

// ─────────────────────────────────────────
// START SERVER
// ─────────────────────────────────────────
const startServer = async () => {
  console.log('\n🚖  RideShare NoSQL Demo — Starting...\n');

  // Connect databases (app runs in demo mode if unavailable)
  await connectMongoDB();
  await connectRedis();

  app.listen(PORT, () => {
    console.log(`\n🌐 Server running at http://localhost:${PORT}`);
    console.log(`\n📡 API Endpoints:`);
    console.log(`   POST /api/updateLocation   → Redis GEOADD`);
    console.log(`   GET  /api/nearestDriver     → Redis GEORADIUS`);
    console.log(`   GET  /api/driverPositions   → Live positions`);
    console.log(`   POST /api/requestRide       → Match + MongoDB`);
    console.log(`   GET  /api/tripStatus/:id    → Redis GET`);
    console.log(`   POST /api/completeTrip      → MongoDB persist`);
    console.log(`   GET  /api/tripHistory/:uid  → MongoDB find`);
    console.log(`   GET  /api/architecture      → System info`);
    console.log(`\n✅ Open http://localhost:${PORT} in your browser\n`);
  });
};

startServer();
