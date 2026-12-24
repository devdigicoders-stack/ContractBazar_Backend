const mongoose = require('mongoose');

const orderSchema = new mongoose.Schema(
  {
    orderId: {
      type: String,
      required: true,
      unique: true,
    },
    customer: {
      type: String,
      required: true,
    },
    customerPhone: {
      type: String,
      required: true,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Customer',
    },
    vendor: {
      type: String,
      required: true,
    },
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vendor',
    },
    category: {
      type: String,
      default: '',
    },
    items: {
      type: String,
      required: true,
    },
    totalAmount: {
      type: Number,
      required: true,
    },
    deliveryCharge: {
      type: Number,
      default: 0,
    },
    materialAmount: {
      type: Number,
      default: 0,
    },
    advancePercentage: {
      type: Number,
      default: 25,
    },
    advanceAmount: {
      type: Number,
      default: 0,
    },
    advancePaymentMode: {
      type: String,
      default: 'Online',
    },
    advancePaymentStatus: {
      type: String,
      default: 'Pending',
    },
    balancePaymentMode: {
      type: String,
      default: 'COD',
    },
    advancePaid: {
      type: Number,
      default: 0,
    },
    balanceAmount: {
      type: Number,
      default: 0,
    },
    adminCommission: {
      type: Number,
      default: 0,
    },
    paymentMode: {
      type: String,
      default: 'COD',
    },
    paymentId: {
      type: String,
      default: '',
    },
    razorpayOrderId: {
      type: String,
      default: '',
    },
    paymentStatus: {
      type: String,
      default: 'Pending',
    },
    status: {
      type: String,
      default: 'Order Placed',
    },
    internalStatus: {
      type: String,
      default: 'Order Placed',
    },
    rejectionReason: {
      type: String,
      default: '',
    },
    cancellationReason: {
      type: String,
      default: '',
    },
    cancelledBy: {
      type: String,
      default: '',
    },
    timeline: [
      {
        status: { type: String, required: true },
        title: { type: String, required: true },
        description: { type: String, default: '' },
        time: { type: Date, default: Date.now },
      },
    ],
    driver: {
      type: String,
      default: 'Not Assigned',
    },
    driverPhone: {
      type: String,
      default: '',
    },
    vehicleNumber: {
      type: String,
      default: '',
    },
    deliveryOtp: {
      type: String,
      default: '4826',
    },
    siteAddress: {
      type: String,
      default: '',
    },
    deliveryLandmark: {
      type: String,
      default: '',
    },
    distanceKm: {
      type: Number,
      default: 0,
    },
    orderNotes: {
      type: String,
      default: '',
    },
    proofOfDeliveryImage: {
      type: String,
      default: '',
    },
    deliveredAt: {
      type: Date,
    },
    paymentCollectedByDriver: {
      type: Boolean,
      default: false,
    },
    collectedPaymentMode: {
      type: String,
      default: '',
    },
    razorpaySignature: {
      type: String,
      default: '',
    },
    cartItems: [
      {
        productId: { type: mongoose.Schema.Types.ObjectId, ref: 'Product' },
        name: { type: String, default: '' },
        categoryName: { type: String, default: '' },
        unit: { type: String, default: '' },
        price: { type: Number, default: 0 },
        quantity: { type: Number, default: 1 },
        baseUnit: { type: String, default: '' },
        baseQuantity: { type: Number, default: 1 },
      },
    ],
    customerRating: {
      type: Number,
      default: null,
    },
    customerReview: {
      type: String,
      default: '',
    },
    reviewedAt: {
      type: Date,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('Order', orderSchema);

