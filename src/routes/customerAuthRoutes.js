const express = require('express');
const jwt = require('jsonwebtoken');
const Customer = require('../models/Customer');
const Order = require('../models/Order');
const BulkQuoteRequest = require('../models/BulkQuoteRequest');
const SystemSettings = require('../models/SystemSettings');
const SupportTicket = require('../models/SupportTicket');
const Notification = require('../models/Notification');
const { protectCustomer } = require('../middleware/authMiddleware');

const router = express.Router();

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

async function getLiveSupportConfig() {
  let settings = await SystemSettings.findOne();
  if (!settings) {
    settings = await SystemSettings.create({});
  }
  const freeKm = Number(settings.defaultFreeDeliveryKm ?? 5);
  const perKm = Number(settings.defaultPerKmCharge ?? 15);
  const maxKm = Number(settings.maxDeliveryRadiusKm ?? 50);
  const supportPhone = settings.supportPhone || '+91 9876543210';
  const supportEmail = settings.supportEmail || 'support@contractbazar.com';
  const emergencyHelpline = settings.emergencyHelpline || '1800-123-4567';
  const platformName = settings.platformName || 'Contract Bazar';
  const advancePaymentPercentage = Number(settings.advancePaymentPercentage ?? 25);

  return {
    platformName,
    supportPhone,
    supportEmail,
    emergencyHelpline,
    defaultFreeDeliveryKm: freeKm,
    defaultPerKmCharge: perKm,
    maxDeliveryRadiusKm: maxKm,
    advancePaymentPercentage,
    maintenanceMode: Boolean(settings.maintenanceMode),
    maintenanceNotice: settings.maintenanceNotice || '',
    faqs: [
      {
        question: 'How does distance-based delivery work?',
        answer: `Every vendor / bhattha configures their own free delivery radius (platform default ${freeKm} km free, up to ${maxKm} km service range). Beyond the free radius, transparent per-km delivery charges (default ₹${perKm}/km) apply automatically at checkout.`,
      },
      {
        question: 'When should I share the 4-digit Delivery OTP?',
        answer: 'Share the 4-digit Delivery Verification OTP with the tractor or truck driver ONLY after materials arrive at your construction site and you have inspected the quality and count.',
      },
      {
        question: 'How can I request bulk tractor/truck rates for a project?',
        answer: 'Open "Bulk Construction Discounts" from Home or Profile to view active wholesale schemes and submit a Bulk Quote Request directly to Admin & verified suppliers.',
      },
      {
        question: 'How do I claim GST input tax credit?',
        answer: `Add your 15-digit GSTIN in Edit Profile. Every order generates an authorized GST Tax Invoice PDF downloadable directly from "GST Invoices & Statements". For billing help email ${supportEmail}.`,
      },
    ],
    terms: [
      `1. Distance-based delivery charges are transparently calculated (default ${freeKm} km free, then ₹${perKm}/km unless overridden by the supplier's policy, within ${maxKm} km max delivery radius).`,
      '2. Ensure accurate site address, GPS pin, and contact person phone number for smooth tractor / truck unloading.',
      '3. Share your 4-digit Delivery OTP only after physically inspecting material quality and quantity on-site.',
      `4. All tax invoices include seller GSTIN & HSN breakdown. Support helpline: ${supportPhone} / ${supportEmail}.`,
    ],
  };
}

// Helper to generate JWT token for Customer
const generateCustomerToken = (id) => {
  return jwt.sign(
    { id, role: 'customer' },
    process.env.JWT_SECRET || 'contract_bazar_super_secure_jwt_secret_key_2026_@#!',
    {
      expiresIn: process.env.JWT_EXPIRE || '60d',
    }
  );
};

// In-memory OTP store (Standard demo OTP is 123456)
const otpStore = new Map();

// @route   POST /api/customer/auth/send-otp
// @desc    Send OTP to customer phone (auto registers or logs in)
// @access  Public
router.post('/send-otp', async (req, res) => {
  try {
    const { phone } = req.body;

    if (!phone || phone.toString().trim().length < 10) {
      return res.status(400).json({
        success: false,
        message: 'Please provide a valid 10-digit mobile number',
      });
    }

    const cleanPhone = phone.toString().trim().slice(-10);
    const demoOtp = '123456';

    otpStore.set(cleanPhone, {
      otp: demoOtp,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });

    // Check if existing customer
    const existing = await Customer.findOne({ mobileNumber: cleanPhone });

    return res.status(200).json({
      success: true,
      message: existing
        ? `Welcome back! OTP sent to +91 ${cleanPhone}`
        : `New user registration! OTP sent to +91 ${cleanPhone}`,
      isNewCustomer: !existing,
      existingName: existing ? existing.fullName : '',
      demoOtp: '123456',
    });
  } catch (error) {
    console.error('[Customer Send OTP Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/customer/auth/verify-otp
// @desc    Verify OTP and log in / register customer
// @access  Public
router.post('/verify-otp', async (req, res) => {
  try {
    const { phone, otp, fullName, userType } = req.body;

    if (!phone || !otp) {
      return res.status(400).json({
        success: false,
        message: 'Phone and OTP are required',
      });
    }

    const cleanPhone = phone.toString().trim().slice(-10);
    const stored = otpStore.get(cleanPhone);

    const isValid = otp === '123456' || (stored && stored.otp === otp && stored.expiresAt > Date.now());

    if (!isValid) {
      return res.status(400).json({
        success: false,
        message: 'Invalid or expired OTP. Use demo OTP: 123456',
      });
    }

    otpStore.delete(cleanPhone);

    let customer = await Customer.findOne({ mobileNumber: cleanPhone });

    if (!customer) {
      customer = await Customer.create({
        mobileNumber: cleanPhone,
        fullName: fullName || 'Contractor / Builder',
        userType: userType || 'Contractor',
      });
    } else if (fullName && fullName.trim().isNotEmpty) {
      customer.fullName = fullName;
      if (userType) customer.userType = userType;
      await customer.save();
    }

    const token = generateCustomerToken(customer._id);

    return res.status(200).json({
      success: true,
      message: 'Login successful!',
      token,
      customer,
    });
  } catch (error) {
    console.error('[Customer Verify OTP Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/customer/auth/profile
// @desc    Update customer profile details & profile photo
// @access  Public / Protected
router.put('/profile', async (req, res) => {
  try {
    const {
      phone,
      fullName,
      emailAddress,
      profilePhoto,
      userType,
      companyName,
      gstNumber,
      city,
      state,
      preferredLanguage,
      fcmToken,
    } = req.body;

    if (!phone) {
      return res.status(400).json({ success: false, message: 'Phone number is required' });
    }

    const cleanPhone = String(phone).trim().slice(-10);
    const customer = await Customer.findOne({ mobileNumber: cleanPhone });

    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    if (fullName !== undefined) customer.fullName = fullName;
    if (emailAddress !== undefined) customer.emailAddress = emailAddress;
    if (profilePhoto !== undefined) customer.profilePhoto = profilePhoto;
    if (userType !== undefined) customer.userType = userType;
    if (companyName !== undefined) customer.companyName = companyName;
    if (gstNumber !== undefined) customer.gstNumber = String(gstNumber).trim().toUpperCase();
    if (city !== undefined) customer.city = String(city).trim();
    if (state !== undefined) customer.state = String(state).trim();
    if (preferredLanguage !== undefined) customer.preferredLanguage = String(preferredLanguage).trim();
    if (fcmToken !== undefined) customer.fcmToken = fcmToken;

    await customer.save();

    return res.status(200).json({
      success: true,
      message: 'Profile updated successfully!',
      customer,
    });
  } catch (error) {
    console.error('[Customer Update Profile Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/customer/auth/fcm-token
// @desc    Sync FCM Device Token for Customer
// @access  Public
router.post('/fcm-token', async (req, res) => {
  try {
    const { phone, fcmToken } = req.body;
    if (!phone || !fcmToken) {
      return res.status(400).json({ success: false, message: 'Phone and fcmToken are required' });
    }
    const cleanPhone = phone.trim().slice(-10);

    // 1. One device = one active user rule:
    // If this device token is already linked with any OTHER customer account, unbind it first!
    await Customer.updateMany(
      { fcmToken, mobileNumber: { $ne: cleanPhone } },
      { $set: { fcmToken: '' } }
    );

    // 2. Link the token strictly to the currently logged in customer
    await Customer.findOneAndUpdate(
      { mobileNumber: cleanPhone },
      { fcmToken },
      { upsert: false }
    );
    return res.status(200).json({ success: true, message: 'FCM token updated' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/customer/auth/profile/:phone
// @desc    Get customer profile
// @access  Public / Protected
router.get('/profile/:phone', async (req, res) => {
  try {
    const cleanPhone = req.params.phone.trim().slice(-10);
    const customer = await Customer.findOne({ mobileNumber: cleanPhone });
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }
    return res.status(200).json({ success: true, customer });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/customer/auth/profile-summary
// @desc    Get live customer profile + dynamic order/site/invoice/quote/ticket stats + GST status + live platform support config
// @access  Protected (Customer)
router.get('/profile-summary', protectCustomer, async (req, res) => {
  try {
    const customer = await Customer.findById(req.customer._id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    const phone = String(customer.mobileNumber || '').trim();
    const orderFilter = {
      $or: [
        { customer: customer._id },
        ...(phone ? [{ customerPhone: phone }] : []),
      ],
    };

    const [orders, bulkQuotesCount, openTicketsCount, unreadNotificationsCount, supportConfig] = await Promise.all([
      Order.find(orderFilter).select('orderStatus totalAmount grandTotal').lean(),
      BulkQuoteRequest.countDocuments({
        $or: [
          { customer: customer._id },
          ...(phone ? [{ customerPhone: phone }] : []),
        ],
      }),
      SupportTicket.countDocuments({
        $or: [
          { customer: customer._id },
          ...(phone ? [{ customerPhone: phone }] : []),
        ],
        status: { $in: ['Open', 'In Progress'] },
      }),
      Notification.countDocuments({
        recipientRole: 'customer',
        $or: [
          { recipientId: customer._id },
          ...(phone ? [{ recipientPhone: phone }] : []),
        ],
        isRead: false,
      }),
      getLiveSupportConfig(),
    ]);

    const totalOrdersCount = orders.length;
    const deliveredOrdersCount = orders.filter((o) => o.orderStatus === 'Delivered').length;
    const cancelledOrdersCount = orders.filter((o) => o.orderStatus === 'Cancelled').length;
    const activeOrdersCount = totalOrdersCount - deliveredOrdersCount - cancelledOrdersCount;
    const invoicesCount = orders.filter((o) => o.orderStatus !== 'Cancelled').length;
    const totalSpent = orders
      .filter((o) => o.orderStatus !== 'Cancelled')
      .reduce((sum, o) => sum + Number(o.grandTotal ?? o.totalAmount ?? 0), 0);

    const gst = String(customer.gstNumber || '').trim().toUpperCase();
    const gstVerified = Boolean(gst && GSTIN_REGEX.test(gst));
    const gstStatusLabel = gstVerified
      ? 'Verified'
      : gst.length > 0
      ? 'Added'
      : 'Not Added';

    const defaultAddr =
      (customer.savedAddresses || []).find((a) => a.isDefault) ||
      (customer.savedAddresses || [])[0];
    const resolvedCity =
      (customer.city && customer.city.trim()) ||
      (defaultAddr && defaultAddr.city) ||
      '';

    return res.status(200).json({
      success: true,
      customer,
      stats: {
        activeSitesCount: (customer.savedAddresses || []).length,
        totalOrdersCount,
        activeOrdersCount,
        deliveredOrdersCount,
        invoicesCount,
        bulkQuotesCount,
        openTicketsCount,
        unreadNotificationsCount,
        totalSpent: Math.round(totalSpent),
        gstVerified,
        gstStatusLabel,
        resolvedCity,
      },
      supportConfig,
    });
  } catch (error) {
    console.error('[Customer Profile Summary Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/customer/auth/support-config
// @desc    Get live helpline numbers, email, delivery policy & FAQs from SystemSettings
// @access  Public
router.get('/support-config', async (req, res) => {
  try {
    const supportConfig = await getLiveSupportConfig();
    return res.status(200).json({
      success: true,
      supportConfig,
    });
  } catch (error) {
    console.error('[Support Config Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/customer/auth/tickets
// @desc    Get logged-in customer's support & dispute tickets
// @access  Protected (Customer)
router.get('/tickets', protectCustomer, async (req, res) => {
  try {
    const phone = String(req.customer.mobileNumber || '').trim();
    const tickets = await SupportTicket.find({
      $or: [
        { customer: req.customer._id },
        ...(phone ? [{ customerPhone: phone }] : []),
      ],
    }).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      tickets,
    });
  } catch (error) {
    console.error('[Get Support Tickets Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/customer/auth/tickets
// @desc    Raise a new support / order dispute ticket
// @access  Protected (Customer)
router.post('/tickets', protectCustomer, async (req, res) => {
  try {
    const { orderId, category, subject, message } = req.body;

    if (!subject || !String(subject).trim() || !message || !String(message).trim()) {
      return res.status(400).json({
        success: false,
        message: 'Subject and detailed description are required',
      });
    }

    const ticket = await SupportTicket.create({
      customer: req.customer._id,
      customerPhone: req.customer.mobileNumber || '',
      customerName: req.customer.fullName || 'Contractor / Builder',
      orderId: orderId ? String(orderId).trim() : '',
      category: category || 'Order & Delivery',
      subject: String(subject).trim(),
      message: String(message).trim(),
    });

    return res.status(201).json({
      success: true,
      message: `Support Ticket ${ticket.ticketId} created successfully! Our team will respond shortly.`,
      ticket,
    });
  } catch (error) {
    console.error('[Create Support Ticket Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/customer/auth/notifications
// @desc    Get live notifications inbox & unread count for logged-in customer
// @access  Protected (Customer)
router.get('/notifications', protectCustomer, async (req, res) => {
  try {
    const phone = String(req.customer.mobileNumber || '').trim();
    const filter = {
      recipientRole: 'customer',
      $or: [
        { recipientId: req.customer._id },
        ...(phone ? [{ recipientPhone: phone }] : []),
      ],
    };

    const [notifications, unreadCount] = await Promise.all([
      Notification.find(filter).sort({ createdAt: -1 }).limit(60),
      Notification.countDocuments({ ...filter, isRead: false }),
    ]);

    return res.status(200).json({
      success: true,
      unreadCount,
      notifications,
    });
  } catch (error) {
    console.error('[Customer Notifications Error]:', error);
    return res.status(500).json({ success: false, message: error.message, notifications: [] });
  }
});

// @route   PUT /api/customer/auth/notifications/read-all
// @desc    Mark all notifications as read for logged-in customer
// @access  Protected (Customer)
router.put('/notifications/read-all', protectCustomer, async (req, res) => {
  try {
    const phone = String(req.customer.mobileNumber || '').trim();
    await Notification.updateMany(
      {
        recipientRole: 'customer',
        $or: [
          { recipientId: req.customer._id },
          ...(phone ? [{ recipientPhone: phone }] : []),
        ],
        isRead: false,
      },
      { $set: { isRead: true } }
    );
    return res.status(200).json({ success: true, message: 'All notifications marked as read' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/customer/auth/notifications/:id/read
// @desc    Mark single customer notification as read
// @access  Protected (Customer)
router.put('/notifications/:id/read', protectCustomer, async (req, res) => {
  try {
    await Notification.findOneAndUpdate(
      { _id: req.params.id, recipientRole: 'customer' },
      { $set: { isRead: true } }
    );
    return res.status(200).json({ success: true });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;

