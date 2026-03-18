# 🚖 RideFlow — NoSQL Real-Time Location Tracking Demo

A complete ride-sharing system demonstrating **Redis** geospatial queries and **MongoDB** document storage in a real-time tracking application.

---

## 📐 Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                        FRONTEND                             │
│   HTML + CSS + Leaflet.js + OpenStreetMap                   │
│   Browser Geolocation API → REST calls                      │
└────────────────────────┬────────────────────────────────────┘
                         │ REST API
┌────────────────────────▼────────────────────────────────────┐
│                    Node.js + Express                        │
│   /api/updateLocation  /api/nearestDriver                   │
│   /api/requestRide     /api/completeTrip                    │
└──────────┬──────────────────────────┬───────────────────────┘
           │                          │
┌──────────▼──────────┐  ┌────────────▼────────────────────┐
│       REDIS         │  │           MONGODB               │
│  Real-Time Storage  │  │      Persistent Storage         │
│                     │  │                                 │
│  GEOADD             │  │  db.trips.insertOne()           │
│  GEORADIUS          │  │  db.trips.find()                │
│  GEOPOS             │  │  db.users / db.drivers          │
│  HSET / HGETALL     │  │                                 │
│  SET / GET          │  │  Document: { tripId, userId,    │
│                     │  │  driverId, pickup, drop,        │
│  Key: driver_locs   │  │  distance, fare, timestamp }    │
│  Key: trip:{id}     │  │                                 │
│  Key: driver:{id}   │  │                                 │
└─────────────────────┘  └─────────────────────────────────┘
```

---

## 🗂 Project Structure

```
rideshare/
├── frontend/
│   └── index.html           # Full UI: Leaflet map + sidebar controls
│
├── backend/
│   ├── server.js            # Express entry point
│   ├── package.json
│   │
│   ├── config/
│   │   ├── redis.js         # Redis connection + geo wrappers (with fallback)
│   │   └── mongodb.js       # Mongoose schemas: User, Driver, Trip
│   │
│   ├── routes/
│   │   ├── location.js      # /updateLocation, /nearestDriver, /driverPositions
│   │   └── trips.js         # /requestRide, /tripStatus, /completeTrip, /tripHistory
│   │
│   └── services/
│       └── driverSimulator.js  # Simulates 5 drivers moving in real-time
```

---

## 🚀 Quick Start

### Prerequisites
- Node.js 18+
- Redis (optional — app falls back to in-memory mode)
- MongoDB (optional — trip data stored in memory without it)

### Install & Run

```bash
# Install dependencies
cd rideshare/backend
npm install

# Start the server
npm start
# → Server running at http://localhost:3000
```

### With Redis + MongoDB (full stack)

```bash
# Start Redis
redis-server

# Start MongoDB
mongod --dbpath /data/db

# Set environment variables (optional)
export REDIS_URL=redis://localhost:6379
export MONGODB_URI=mongodb://localhost:27017/rideshare

# Start backend
npm start
```

---

## 📡 API Reference

### `POST /api/updateLocation`
Stores user or driver coordinates in Redis via `GEOADD`.
```json
{ "userId": "user_abc", "lat": 12.9716, "lng": 77.5946, "type": "user" }
```

### `GET /api/nearestDriver?lat=&lng=&radius=5`
Queries Redis `GEORADIUS` for drivers within radius. Returns ranked by distance.

### `POST /api/requestRide`
Matches nearest available driver, creates trip, stores in MongoDB.
```json
{ "userId": "user_abc", "pickupLat": 12.97, "pickupLng": 77.59 }
```

### `GET /api/tripStatus/:tripId`
Returns active trip from Redis + live driver position.

### `POST /api/completeTrip`
Persists completed trip to MongoDB, clears Redis active trip keys.

### `GET /api/tripHistory/:userId`
Fetches completed trips from MongoDB `trips` collection.

### `GET /api/driverPositions`
Returns all simulated driver positions for map rendering.

---

## 🔑 NoSQL Concepts Demonstrated

| Concept | Technology | Operation |
|---|---|---|
| Real-time location storage | Redis | `GEOADD driver_locations` |
| Geospatial proximity query | Redis | `GEORADIUS 5km ASC WITHCOORD` |
| High-frequency writes | Redis | 1.5s update intervals for 5 drivers |
| In-memory speed | Redis | Sub-millisecond location lookups |
| Document storage | MongoDB | `db.trips.insertOne({...})` |
| Persistent trip history | MongoDB | `db.trips.find({ userId })` |
| Separation of concerns | Both | Redis → live; MongoDB → history |
| Driver profile cache | Redis | `HSET driver:{id} name/vehicle/status` |

---

## 🎮 Demo Workflow

1. Open `http://localhost:3000`
2. Click **Start Location Tracking** → sends `GEOADD` to Redis
3. 5 simulated drivers appear on the map
4. Click **Find Nearest Driver** → triggers `GEORADIUS` query
5. Click **Request Ride** → matches driver, creates MongoDB trip document
6. Watch driver move toward you in real-time (Redis updated every 1.5s)
7. Click **Complete Trip** → saves to MongoDB, cleans Redis

---

## ⚙️ Demo Mode

The app works **without Redis or MongoDB** using in-memory fallbacks:
- Redis operations use JavaScript Map objects with Haversine distance calculation
- MongoDB operations use in-memory trip store

This lets you run the demo with just `npm start` and a browser.
