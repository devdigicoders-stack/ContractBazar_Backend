const mongoose = require('mongoose');

const bulkQuoteRequestSchema = new mongoose.Schema(
  {
    quoteId: {
      type: String,
      required: true,
      unique: true,
    },
    customerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Customer',
      required: true,
    },
    customerName: {
      type: String,
      default: 'Contractor / Builder',
      trim: true,
    },
    customerPhone: {
      type: String,
      required: true,
      trim: true,
    },
    offerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'BulkOffer',
      default: null,
    },
    productId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Product',
      default: null,
    },
    vendorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Vendor',
      default: null,
    },
    materialTitle: {
      type: String,
      required: [true, 'Material title is required'],
      trim: true,
    },
    categoryName: {
      type: String,
      default: 'General',
      trim: true,
    },
    quantity: {
      type: Number,
      required: [true, 'Quantity is required'],
      min: 1,
    },
    unit: {
      type: String,
      required: [true, 'Unit is required'],
      default: 'Units',
      trim: true,
    },
    siteAddress: {
      type: String,
      required: [true, 'Site delivery address is required'],
      trim: true,
    },
    city: {
      type: String,
      default: 'Lucknow',
      trim: true,
    },
    targetDeliveryDate: {
      type: String,
      default: '',
      trim: true,
    },
    notes: {
      type: String,
      default: '',
      trim: true,
    },
    status: {
      type: String,
      enum: ['Pending', 'Contacted', 'Quoted', 'Approved', 'Rejected', 'Closed'],
      default: 'Pending',
    },
    quotedRate: {
      type: Number,
      default: null,
    },
    quotedTotal: {
      type: Number,
      default: null,
    },
    adminRemarks: {
      type: String,
      default: '',
      trim: true,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('BulkQuoteRequest', bulkQuoteRequestSchema);
