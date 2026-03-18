// routes/trips.js
const express = require('express');
const router  = express.Router();
const { v4: uuidv4 } = require('uuid');
const { geoAdd, hSet, hGetAll, setKey, getKey, delKey, geoRadius } = require('../config/redis');
const { startTripSimulation, stopTripSimulation, getDriverPosition } = require('../services/driverSimulator');

// In-memory trip store (fallback when MongoDB unavailable)
const tripStore = {};

let Trip, mongoAvailable = false;
try {
  const mongo = require('../config/mongodb');
  Trip = mongo.Trip;
  mongoAvailable = true;
} catch (e) {}

// Haversine distance in km
const haversine = (lat1, lng1, lat2, lng2) => {
  const R    = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a    = Math.sin(dLat / 2) ** 2
             + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180)
             * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// Called automatically when driver reaches drop location
const autoCompleteTrip = async (tripId, driverId) => {
  try {
    const tripRaw = await getKey(`trip:${tripId}`);
    const trip    = tripRaw ? JSON.parse(tripRaw) : tripStore[tripId];
    if (!trip) return;

    const duration     = Math.floor((Date.now() - new Date(trip.startTime || trip.timestamp).getTime()) / 1000);
    const completedTrip = { ...trip, status: 'completed', duration, completedAt: new Date().toISOString() };

    if (mongoAvailable) {
      try {
        await Trip.findOneAndUpdate(
          { tripId },
          {
            status: 'completed', duration, completedAt: new Date(),
            pickup: trip.pickupLocation, drop: trip.dropLocation,
            distance: trip.distance,    fare: trip.estimatedFare
          },
          { upsert: true }
        );
      } catch (e) {}
    }

    tripStore[tripId] = completedTrip;
    await hSet(`driver:${driverId}`, 'status', 'available');
    await delKey(`trip:${tripId}`);
    await delKey(`user_trip:${trip.userId}`);
    console.log(`Trip ${tripId} auto-completed — driver reached drop location`);
  } catch (err) {
    console.error('autoCompleteTrip error:', err.message);
  }
};

// ─────────────────────────────────────────
// POST /requestRide
// ─────────────────────────────────────────
router.post('/requestRide', async (req, res) => {
  try {
    const { userId, pickupLat, pickupLng, dropLat, dropLng, fareData: clientFare } = req.body;

    if (!userId || !pickupLat || !pickupLng) {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    if (!dropLat || !dropLng) {
      return res.status(400).json({ error: 'Drop location is required. Please click on the map to set a destination.' });
    }

    // Query Redis GEORADIUS for nearest available driver
    const nearby = await geoRadius(
      'driver_locations',
      parseFloat(pickupLng), parseFloat(pickupLat),
      10, 'km'
    );

    if (!nearby.length) {
      return res.status(404).json({ error: 'No drivers available nearby' });
    }

    let selectedDriver = null;
    for (const d of nearby) {
      const profile = await hGetAll(`driver:${d.member}`);
      if (profile.status === 'available') {
        selectedDriver = { ...d, ...profile, driverId: d.member };
        break;
      }
    }

    if (!selectedDriver) {
      return res.status(404).json({ error: 'All nearby drivers are busy' });
    }

    // Mark driver busy in Redis
    await hSet(`driver:${selectedDriver.driverId}`, 'status', 'busy');

    const tripId  = `trip_${uuidv4().slice(0, 8)}`;
    const pLat    = parseFloat(pickupLat);
    const pLng    = parseFloat(pickupLng);
    const dLat    = parseFloat(dropLat);
    const dLng    = parseFloat(dropLng);

    const distance = haversine(pLat, pLng, dLat, dLng);
    // Use fare calculated by frontend (includes surge, promo, ride type multiplier)
    // Fallback to server calculation only if not provided
    const fare = clientFare && clientFare.totalFare > 0
      ? clientFare.totalFare
      : Math.max(50, Math.round(distance * 15 + 30));

    const tripData = {
      tripId,
      userId,
      driverId:      selectedDriver.driverId,
      driverName:    selectedDriver.name    || 'Driver',
      driverVehicle: selectedDriver.vehicle || 'Car',
      driverPlate:   selectedDriver.plate   || '',
      driverColor:   selectedDriver.color   || '#FF6B35',
      driverRating:  selectedDriver.rating  || '4.8',
      driverLat:     selectedDriver.lat,
      driverLng:     selectedDriver.lng,
      status:        'accepted',
      pickupLocation: { lat: pLat, lng: pLng },
      dropLocation:   { lat: dLat, lng: dLng },
      distance:       parseFloat(distance.toFixed(2)),
      estimatedFare:  fare,
      // Full fare breakdown from frontend
      fareBreakdown: clientFare ? {
        baseFare:        clientFare.baseFare      || 30,
        distCharge:      clientFare.distCharge    || 0,
        surgeAdd:        clientFare.surgeAdd      || 0,
        surgeMultiplier: clientFare.surgeMultiplier || 1.0,
        gst:             clientFare.gst           || 0,
        promoDisc:       clientFare.promoDisc     || 0,
        promoCode:       clientFare.promoCode     || null,
        totalFare:       clientFare.totalFare     || fare,
        rideType:        clientFare.rideType      || 'mini',
        rideTypeLabel:   clientFare.rideTypeLabel || 'Mini'
      } : null,
      startTime:      new Date().toISOString(),
      timestamp:      new Date().toISOString()
    };

    await setKey(`trip:${tripId}`, JSON.stringify(tripData), 3600);
    await setKey(`user_trip:${userId}`, tripId, 3600);

    // Persist initial trip to MongoDB
    if (mongoAvailable) {
      try {
        await new Trip({
          tripId, userId,
          driverId:  selectedDriver.driverId,
          status:    'accepted',
          pickup:    tripData.pickupLocation,
          drop:      tripData.dropLocation,
          distance:  tripData.distance,
          // Store the REAL fare (with surge, promo, ride type) from frontend
          fare:      fare,
          fareBreakdown: tripData.fareBreakdown,
          rideType:  clientFare ? clientFare.rideType : 'mini',
          promoCode: clientFare ? clientFare.promoCode : null,
          surgeMultiplier: clientFare ? clientFare.surgeMultiplier : 1.0,
          timestamp: new Date()
        }).save();
      } catch (e) { console.error('MongoDB save error:', e.message); }
    }

    tripStore[tripId] = tripData;

    // Start two-phase simulation: driver moves to pickup, then to drop
    startTripSimulation(
      selectedDriver.driverId,
      pickupLat, pickupLng,
      dropLat,   dropLng,
      tripId,
      autoCompleteTrip
    );

    res.json({ success: true, message: 'Ride matched! Driver is on the way.', trip: tripData });

  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────
// GET /tripStatus/:tripId
// ─────────────────────────────────────────
router.get('/tripStatus/:tripId', async (req, res) => {
  try {
    const { tripId } = req.params;
    const tripRaw   = await getKey(`trip:${tripId}`);

    let trip;
    if (!tripRaw) {
      const cached = tripStore[tripId];
      if (!cached) return res.status(404).json({ error: 'Trip not found' });
      trip = { ...cached };
    } else {
      trip = JSON.parse(tripRaw);
    }

    // Always inject fresh driver position from simulator
    const driverPos = getDriverPosition(trip.driverId);
    if (driverPos) {
      trip.driverLat = parseFloat(driverPos.lat.toFixed(6));
      trip.driverLng = parseFloat(driverPos.lng.toFixed(6));
    }

    res.json({ success: true, trip });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────
// POST /completeTrip  (manual completion)
// ─────────────────────────────────────────
router.post('/completeTrip', async (req, res) => {
  try {
    const { tripId, userId } = req.body;
    const tripRaw = await getKey(`trip:${tripId}`);
    const trip    = tripRaw ? JSON.parse(tripRaw) : tripStore[tripId];

    if (!trip) return res.status(404).json({ error: 'Trip not found' });

    const duration      = Math.floor((Date.now() - new Date(trip.startTime || trip.timestamp).getTime()) / 1000);
    const completedTrip = { ...trip, status: 'completed', duration, completedAt: new Date().toISOString() };

    if (mongoAvailable) {
      try {
        await Trip.findOneAndUpdate(
          { tripId },
          {
            status: 'completed', duration, completedAt: new Date(),
            pickup: trip.pickupLocation, drop: trip.dropLocation,
            distance: trip.distance,    fare: trip.estimatedFare
          },
          { upsert: true }
        );
      } catch (e) {}
    }

    tripStore[tripId] = completedTrip;

    // Stop simulation and free driver
    stopTripSimulation(trip.driverId);
    await hSet(`driver:${trip.driverId}`, 'status', 'available');
    await delKey(`trip:${tripId}`);
    await delKey(`user_trip:${userId || trip.userId}`);

    res.json({ success: true, message: 'Trip completed! Data saved to MongoDB.', trip: completedTrip });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────
// GET /tripHistory/:userId
// ─────────────────────────────────────────
router.get('/tripHistory/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    let trips = [];

    if (mongoAvailable) {
      try { trips = await Trip.find({ userId }).sort({ timestamp: -1 }).limit(10); } catch (e) {}
    }
    if (!trips.length) {
      trips = Object.values(tripStore)
        .filter(t => t.userId === userId && t.status === 'completed')
        .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
    }

    res.json({ success: true, count: trips.length, trips });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────
// POST /submitRating
// Saves rating to MongoDB, recalculates driver avg, updates Redis HASH
// ─────────────────────────────────────────
const ratingStore = {}; // in-memory fallback

router.post('/submitRating', async (req, res) => {
  try {
    const { tripId, userId, driverId, rating, tags, comment } = req.body;
    if (!rating || rating < 1 || rating > 5) {
      return res.status(400).json({ error: 'Rating must be 1-5' });
    }

    const ratingDoc = {
      tripId:    tripId   || null,
      userId:    userId   || 'anonymous',
      driverId:  driverId || null,
      rating:    parseFloat(rating),
      tags:      tags    || [],
      comment:   comment || '',
      timestamp: new Date().toISOString()
    };

    // ── Store in MongoDB (trip document)
    if (mongoAvailable && Trip) {
      try {
        if (tripId) {
          const updateResult = await Trip.findOneAndUpdate(
            { tripId },
            {
              $set: {
                userRating:     ratingDoc.rating,
                ratingTags:     tags    || [],
                ratingComment:  comment || '',
                ratedAt:        new Date()
              }
            },
            { upsert: false, new: true }
          );
          if (updateResult) {
            console.log(`Trip ${tripId} rated: ${ratingDoc.rating}★ — saved to MongoDB`);
          }
        }
      } catch (e) { console.error('Rating MongoDB error:', e.message); }
    }
    ratingStore[tripId || Date.now()] = ratingDoc;

    // ── Recalculate driver avg rating and update Redis HASH
    let newDriverRating = null;
    if (driverId) {
      try {
        // Get all ratings for this driver from store
        const driverRatings = Object.values(ratingStore)
          .filter(r => r.driverId === driverId)
          .map(r => r.rating);

        if (driverRatings.length > 0) {
          const avg = (driverRatings.reduce((a,b)=>a+b,0) / driverRatings.length).toFixed(1);
          newDriverRating = avg;
          // Update Redis driver hash with new avg rating
          await hSet(`driver:${driverId}`, 'rating', avg);
          await hSet(`driver:${driverId}`, 'totalRatings', driverRatings.length.toString());
          console.log(`Driver ${driverId} new avg rating: ${avg} (${driverRatings.length} ratings)`);
        }
      } catch (e) { console.error('Rating Redis error:', e.message); }
    }

    res.json({
      success: true,
      message: 'Rating saved to MongoDB, driver rating updated in Redis',
      redisOp: driverId ? `HSET driver:${driverId} rating ${newDriverRating}` : null,
      mongoOp: 'db.trips.updateOne({tripId}, {userRating})',
      newDriverRating,
      rating: ratingDoc
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;