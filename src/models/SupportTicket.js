const mongoose = require('mongoose');

const supportTicketSchema = new mongoose.Schema(
  {
    ticketId: {
      type: String,
      required: true,
      unique: true,
      default: () => `TKT${Date.now().toString().slice(-7)}${Math.floor(10 + Math.random() * 89)}`,
    },
    customer: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Customer',
      required: true,
    },
    customerPhone: {
      type: String,
      required: true,
      trim: true,
    },
    customerName: {
      type: String,
      default: 'Contractor / Builder',
      trim: true,
    },
    orderId: {
      type: String,
      default: '',
      trim: true,
    },
    category: {
      type: String,
      enum: [
        'Order & Delivery',
        'Material Quality',
        'Payment / Refund',
        'GST Invoice',
        'Account / Other',
      ],
      default: 'Order & Delivery',
    },
    subject: {
      type: String,
      required: [true, 'Subject is required'],
      trim: true,
    },
    message: {
      type: String,
      required: [true, 'Description message is required'],
      trim: true,
    },
    status: {
      type: String,
      enum: ['Open', 'In Progress', 'Resolved', 'Closed'],
      default: 'Open',
    },
    adminReply: {
      type: String,
      default: '',
    },
    resolvedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('SupportTicket', supportTicketSchema);
