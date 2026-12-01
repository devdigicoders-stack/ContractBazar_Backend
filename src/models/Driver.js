const mongoose = require('mongoose');

const driverSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    phone: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    vehicleType: {
      type: String,
      default: 'Three-Wheeler / Thela',
    },
    vehicleNumber: {
      type: String,
      trim: true,
      default: '',
    },
    drivingLicenseNumber: {
      type: String,
      trim: true,
      default: '',
    },
    drivingLicenseDocument: {
      type: String,
      default: '',
    },
    aadhaarNumber: {
      type: String,
      trim: true,
      default: '',
    },
    aadhaarDocument: {
      type: String,
      default: '',
    },
    rcDocument: {
      type: String,
      default: '',
    },
    profilePhoto: {
      type: String,
      default: '',
    },
    employmentType: {
      type: String,
      default: 'Vendor Salaried Employee',
    },
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vendor',
    },
    vendorName: {
      type: String,
      default: '',
    },
    city: {
      type: String,
      default: '',
    },
    state: {
      type: String,
      default: '',
    },
    status: {
      type: String,
      default: 'Pending',
    },
    rejectionReason: {
      type: String,
      default: '',
    },
    isOnline: {
      type: Boolean,
      default: false,
    },
    currentLocation: {
      type: {
        type: String,
        default: 'Point',
      },
      coordinates: {
        type: [Number], // [longitude, latitude]
        default: [80.9462, 26.8467],
      },
      address: {
        type: String,
        default: '',
      },
    },
    totalTripsCompleted: {
      type: Number,
      default: 0,
    },
    totalEarnings: {
      type: Number,
      default: 0,
    },
    withdrawnAmount: {
      type: Number,
      default: 0,
    },
    bankDetails: {
      accountHolderName: { type: String, default: '', trim: true },
      accountNumber: { type: String, default: '', trim: true },
      ifscCode: { type: String, default: '', trim: true },
      bankName: { type: String, default: '', trim: true },
      upiId: { type: String, default: '', trim: true },
    },
    payoutRequests: [
      {
        requestId: { type: String, default: '' },
        amount: { type: Number, default: 0 },
        status: { type: String, enum: ['Pending', 'Approved', 'Settled'], default: 'Pending' },
        note: { type: String, default: '' },
        requestedAt: { type: Date, default: Date.now },
      },
    ],
    rating: {
      type: Number,
      default: 0,
    },
    fcmToken: {
      type: String,
      default: '',
    },
  },
  {
    timestamps: true,
  }
);

driverSchema.index({ status: 1 });
driverSchema.index({ vehicleNumber: 1 });

module.exports = mongoose.model('Driver', driverSchema);
