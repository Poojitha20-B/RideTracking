// config/mongodb.js
// MongoDB connection using Mongoose
// Stores persistent data: user profiles, driver profiles, trip history

const mongoose = require('mongoose');

const MONGODB_URI = process.env.MONGODB_URI || 'mongodb://localhost:27017/rideshare';

const connectMongoDB = async () => {
  try {
    await mongoose.connect(MONGODB_URI, {
      useNewUrlParser: true,
      useUnifiedTopology: true,
    });
    console.log('✅ MongoDB connected successfully');
    console.log(`   Database: ${MONGODB_URI}`);
  } catch (err) {
    console.error('❌ MongoDB connection failed:', err.message);
    console.log('   Running in DEMO MODE - trip data stored in memory');
    // Don't exit - app continues without MongoDB for demo purposes
  }
};

mongoose.connection.on('disconnected', () => {
  console.log('MongoDB disconnected');
});

// ─────────────────────────────────────────
// SCHEMAS
// ─────────────────────────────────────────

// User Schema
const userSchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  email: { type: String },
  phone: { type: String },
  rating: { type: Number, default: 5.0 },
  totalTrips: { type: Number, default: 0 },
  createdAt: { type: Date, default: Date.now }
});

// Driver Schema
const driverSchema = new mongoose.Schema({
  driverId: { type: String, required: true, unique: true },
  name: { type: String, required: true },
  vehicle: {
    model: String,
    plate: String,
    color: String
  },
  rating: { type: Number, default: 5.0 },
  totalTrips: { type: Number, default: 0 },
  isActive: { type: Boolean, default: true },
  createdAt: { type: Date, default: Date.now }
});

// Trip Schema — the core document stored in MongoDB
// Demonstrates document-based NoSQL storage
const tripSchema = new mongoose.Schema({
  tripId:   { type: String, required: true, unique: true },
  userId:   { type: String, required: true },
  driverId: { type: String, required: true },
  status: {
    type: String,
    enum: ['requested', 'accepted', 'in_progress', 'completed', 'cancelled'],
    default: 'requested'
  },
  pickupLocation: { lat: Number, lng: Number, address: String },
  dropLocation:   { lat: Number, lng: Number, address: String },
  distance:   { type: Number },          // km
  duration:   { type: Number },          // seconds
  fare:       { type: Number },          // FINAL fare (with surge, promo, GST)
  // ── Full fare breakdown (matches what user saw in UI)
  fareBreakdown: {
    baseFare:        { type: Number },
    distCharge:      { type: Number },
    surgeAdd:        { type: Number },
    surgeMultiplier: { type: Number, default: 1.0 },
    gst:             { type: Number },
    promoDisc:       { type: Number, default: 0 },
    promoCode:       { type: String,  default: null },
    totalFare:       { type: Number },
    rideType:        { type: String,  default: 'mini' },
    rideTypeLabel:   { type: String,  default: 'Mini' }
  },
  rideType:        { type: String,  default: 'mini' },
  promoCode:       { type: String,  default: null },
  surgeMultiplier: { type: Number,  default: 1.0 },
  // ── User rating for this trip (filled AFTER trip completes)
  userRating:    { type: Number, min: 1, max: 5, default: null },
  ratingTags:    [{ type: String }],
  ratingComment: { type: String, default: '' },
  ratedAt:       { type: Date, default: null },
  timestamp:     { type: Date, default: Date.now },
  completedAt:   { type: Date }
});

const User = mongoose.model('User', userSchema);
const Driver = mongoose.model('Driver', driverSchema);
const Trip = mongoose.model('Trip', tripSchema);

module.exports = { connectMongoDB, User, Driver, Trip };
