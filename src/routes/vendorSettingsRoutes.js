const express = require('express');
const router = express.Router();
const Vendor = require('../models/Vendor');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Driver = require('../models/Driver');
const SystemSettings = require('../models/SystemSettings');
const SupportTicket = require('../models/SupportTicket');
const Notification = require('../models/Notification');
const { protectVendor } = require('../middleware/authMiddleware');
const { ensureCommissionPolicySynced, calculateOrderCommission } = require('../utils/commissionHelper');

// @route   GET /api/vendor/settings/profile
// @desc    Get complete logged-in vendor profile, settings & store status
// @access  Protected (Vendor)
const getRatingQualityLabel = (rating, totalReviews) => {
  const num = Number(rating || 0);
  if (num <= 0 && Number(totalReviews || 0) === 0) return 'Unrated';
  if (num < 3) return 'Poor';
  if (num < 4) return 'Average';
  return 'Good';
};

const computeVendorRatingAnalytics = (vendor, orders = []) => {
  const ratedOrders = (orders || [])
    .filter((o) => Number(o.customerRating) >= 1)
    .sort((a, b) => {
      const da = new Date(a.reviewedAt || a.customerRatedAt || a.updatedAt || a.createdAt || 0).getTime();
      const db = new Date(b.reviewedAt || b.customerRatedAt || b.updatedAt || b.createdAt || 0).getTime();
      return db - da;
    });

  const totalReviews = ratedOrders.length > 0 ? ratedOrders.length : Number(vendor?.totalReviews || 0);
  const rawRating =
    ratedOrders.length > 0
      ? Number(
          (
            ratedOrders.reduce((sum, o) => sum + Number(o.customerRating || 0), 0) /
            ratedOrders.length
          ).toFixed(1)
        )
      : !vendor?.rating || Number(vendor.rating) === 0
      ? 4
      : Number(Number(vendor.rating).toFixed(1));

  const ratingQuality = getRatingQualityLabel(rawRating, totalReviews);

  const ratingBreakdown = {
    goodCount: ratedOrders.filter((o) => Number(o.customerRating) >= 4).length,
    averageCount: ratedOrders.filter(
      (o) => Number(o.customerRating) >= 3 && Number(o.customerRating) < 4
    ).length,
    poorCount: ratedOrders.filter((o) => Number(o.customerRating) < 3).length,
  };

  const recentReviews = ratedOrders.slice(0, 25).map((o) => ({
    orderId: o.orderId || String(o._id),
    customer: o.customerName || o.customer || 'Customer',
    items: o.items || '',
    rating: Number(o.customerRating),
    review: (o.customerReview || '').trim(),
    ratedAt: o.reviewedAt || o.customerRatedAt || o.updatedAt || o.createdAt,
  }));

  return {
    rating: rawRating,
    totalReviews,
    ratingQuality,
    ratingBreakdown,
    recentReviews,
  };
};

router.get('/profile', protectVendor, async (req, res) => {
  try {
    const vendor = await Vendor.findById(req.vendor._id).select('-password');
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }

    const ratedOrders = await Order.find({
      $or: [{ vendorId: vendor._id }, { vendor: vendor.businessName }],
      customerRating: { $gte: 1 },
    }).select(
      'orderId customer customerName items customerRating customerReview reviewedAt customerRatedAt updatedAt createdAt'
    );

    const analytics = computeVendorRatingAnalytics(vendor, ratedOrders);
    const enrichedVendor = {
      ...vendor.toObject(),
      rating: analytics.rating,
      totalReviews: analytics.totalReviews,
      ratingQuality: analytics.ratingQuality,
      ratingBreakdown: analytics.ratingBreakdown,
      recentReviews: analytics.recentReviews,
    };

    return res.status(200).json({
      success: true,
      vendor: enrichedVendor,
    });
  } catch (error) {
    console.error('[Get Vendor Profile Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/vendor/settings/profile
// @desc    Update complete logged-in vendor profile details
// @access  Protected (Vendor)
router.put('/profile', protectVendor, async (req, res) => {
  try {
    const vendor = await Vendor.findById(req.vendor._id);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }

    const {
      ownerFullName,
      alternateMobile,
      emailAddress,
      businessName,
      businessType,
      businessDescription,
      businessCategories,
      fullShopAddress,
      areaLocality,
      cityTown,
      district,
      state,
      pincode,
      mapLocation,
      gstNumber,
      profilePhoto,
    } = req.body;

    if (ownerFullName) vendor.ownerFullName = ownerFullName;
    if (alternateMobile !== undefined) vendor.alternateMobile = alternateMobile;
    if (emailAddress !== undefined) vendor.emailAddress = emailAddress;
    if (businessName) vendor.businessName = businessName;
    if (businessType) vendor.businessType = businessType;
    if (businessDescription !== undefined) vendor.businessDescription = businessDescription;
    if (Array.isArray(businessCategories)) vendor.businessCategories = businessCategories;
    if (fullShopAddress) vendor.fullShopAddress = fullShopAddress;
    if (areaLocality !== undefined) vendor.areaLocality = areaLocality;
    if (cityTown !== undefined) vendor.cityTown = cityTown;
    if (district !== undefined) vendor.district = district;
    if (state !== undefined) vendor.state = state;
    if (pincode !== undefined) vendor.pincode = pincode;
    if (mapLocation !== undefined) vendor.mapLocation = mapLocation;
    if (gstNumber !== undefined) vendor.gstNumber = String(gstNumber).trim().toUpperCase();
    if (profilePhoto !== undefined) vendor.profilePhoto = profilePhoto;
    if (req.body.bankDetails && typeof req.body.bankDetails === 'object') {
      const bd = req.body.bankDetails;
      vendor.bankDetails = {
        accountHolderName:
          bd.accountHolderName !== undefined
            ? String(bd.accountHolderName).trim()
            : vendor.bankDetails?.accountHolderName || '',
        accountNumber:
          bd.accountNumber !== undefined
            ? String(bd.accountNumber).trim()
            : vendor.bankDetails?.accountNumber || '',
        ifscCode:
          bd.ifscCode !== undefined
            ? String(bd.ifscCode).toUpperCase().trim()
            : vendor.bankDetails?.ifscCode || '',
        bankName:
          bd.bankName !== undefined
            ? String(bd.bankName).trim()
            : vendor.bankDetails?.bankName || '',
        upiId:
          bd.upiId !== undefined
            ? String(bd.upiId).toLowerCase().trim()
            : vendor.bankDetails?.upiId || '',
        isVerified: false,
      };
    }

    await vendor.save();

    return res.status(200).json({
      success: true,
      message: 'Vendor profile updated successfully!',
      vendor,
    });
  } catch (error) {
    console.error('[Update Vendor Profile Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/vendor/settings/delivery-policy
// @desc    Update Vendor Free Delivery Radius, Per-KM Charge & Max Radius
// @access  Protected (Vendor)
router.put('/delivery-policy', protectVendor, async (req, res) => {
  try {
    const { freeDeliveryKm, perKmCharge, perKmChargeAfterFree, maxDeliveryRadiusKm } = req.body;

    const vendor = await Vendor.findById(req.vendor._id);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }

    if (freeDeliveryKm !== undefined) vendor.freeDeliveryKm = Number(freeDeliveryKm);
    const charge = perKmCharge ?? perKmChargeAfterFree;
    if (charge !== undefined) vendor.perKmCharge = Number(charge);
    if (maxDeliveryRadiusKm !== undefined) {
      vendor.maxDeliveryRadiusKm = Number(maxDeliveryRadiusKm);
    }

    await vendor.save();

    return res.status(200).json({
      success: true,
      message: 'Delivery policy updated successfully!',
      freeDeliveryKm: vendor.freeDeliveryKm,
      perKmCharge: vendor.perKmCharge,
      maxDeliveryRadiusKm: vendor.maxDeliveryRadiusKm,
    });
  } catch (error) {
    console.error('[Update Delivery Policy Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/vendor/settings/store-status
// @desc    Toggle Store Open / Closed status (Online / Offline)
// @access  Protected (Vendor)
router.put('/store-status', protectVendor, async (req, res) => {
  try {
    const { isStoreOnline } = req.body;

    const vendor = await Vendor.findById(req.vendor._id);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }

    if (isStoreOnline !== undefined) {
      vendor.isStoreOnline = Boolean(isStoreOnline);
    }

    await vendor.save();

    return res.status(200).json({
      success: true,
      message: `Store is now ${vendor.isStoreOnline ? 'Open / Online' : 'Closed / Offline'}`,
      isStoreOnline: vendor.isStoreOnline,
    });
  } catch (error) {
    console.error('[Update Store Status Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/vendor/settings/bank-payouts
// @desc    Get vendor bank details & dynamic earnings / commission / ledger breakdown
// @access  Protected (Vendor)
router.get('/bank-payouts', protectVendor, async (req, res) => {
  try {
    const vendor = await Vendor.findById(req.vendor._id);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }

    const [orders, sysSettings] = await Promise.all([
      Order.find({
        $or: [{ vendorId: vendor._id }, { vendor: vendor.businessName }],
      }).sort({ deliveredAt: -1, createdAt: -1 }),
      ensureCommissionPolicySynced(),
    ]);

    const defaultRate = Number(sysSettings?.defaultCommissionRate ?? 7);
    const steelCementRate = Number(sysSettings?.steelCementCommissionRate ?? 3);
    const defaultType = sysSettings?.defaultCommissionType || 'Percentage';
    const deliveredOrders = orders.filter(
      (o) => o.status === 'Delivered' || o.status === 'Completed'
    );

    let totalOnline = 0;
    let totalOnlineCommission = 0;
    let totalCOD = 0;
    let totalGross = 0;
    let totalCommission = 0;

    const orderLedger = await Promise.all(
      deliveredOrders.map(async (o) => {
        const gross = Number(o.grandTotal ?? o.totalAmount ?? 0);
        let comm = Number(o.adminCommission || 0);

        if (comm <= 0 && gross > 0) {
          comm = await calculateOrderCommission({
            cartItems: o.cartItems,
            category: o.category,
            itemsText: o.items,
            materialAmount: o.materialAmount,
            totalAmount: gross,
            deliveryCharge: o.deliveryCharge,
            vendorDoc: vendor,
            settings: sysSettings,
          });
        }

        const netShare = Math.max(0, gross - comm);
        const isOnline =
          o.paymentMode === 'Online' ||
          o.paymentMode === 'UPI' ||
          o.paymentMode === 'Razorpay';

        totalGross += gross;
        totalCommission += comm;
        if (isOnline) {
          totalOnline += gross;
          totalOnlineCommission += comm;
        } else {
          totalCOD += gross;
        }

        return {
          orderId: o.orderId,
          customer: o.customer || 'Customer',
          paymentMode: o.paymentMode || 'COD',
          paymentStatus: o.paymentStatus || 'Completed',
          grossAmount: Math.round(gross),
          commission: Math.round(comm),
          netAmount: Math.round(netShare),
          deliveredAt: o.deliveredAt || o.updatedAt || o.createdAt,
        };
      })
    );

    const settledPayout = Number(vendor.settledPayout || 0);
    const onlineNetPayable = Math.max(0, totalOnline - totalOnlineCommission);
    const pendingPayout = Math.max(0, Math.round(onlineNetPayable - settledPayout));

    return res.status(200).json({
      success: true,
      bankDetails: vendor.bankDetails || {},
      financials: {
        totalGrossEarnings: Math.round(totalGross),
        totalOnlineEarnings: Math.round(totalOnline),
        totalCodEarnings: Math.round(totalCOD),
        totalCodeEarnings: Math.round(totalCOD),
        totalAdminCommission: Math.round(totalCommission),
        netVendorEarnings: Math.max(0, Math.round(totalGross - totalCommission)),
        pendingPayout,
        settledPayout: Math.round(settledPayout),
        deliveredOrdersCount: deliveredOrders.length,
        commissionRateApplied: defaultRate,
        commissionType: defaultType,
        payoutCycleDays: Number(sysSettings?.payoutCycleDays ?? 7),
        minPayoutAmount: Number(sysSettings?.minPayoutAmount ?? 1000),
      },
      recentSettlements: orderLedger.slice(0, 20),
    });
  } catch (error) {
    console.error('[Get Bank Payouts Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/vendor/settings/bank-details
// @desc    Update Vendor Bank Account & UPI Details
// @access  Protected (Vendor)
router.put('/bank-details', protectVendor, async (req, res) => {
  try {
    const { accountHolderName, accountNumber, ifscCode, bankName, upiId } = req.body;

    const vendor = await Vendor.findById(req.vendor._id);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }

    const nextHolder =
      accountHolderName !== undefined
        ? String(accountHolderName).trim()
        : vendor.bankDetails?.accountHolderName || '';
    const nextAcc =
      accountNumber !== undefined
        ? String(accountNumber).trim()
        : vendor.bankDetails?.accountNumber || '';
    const nextIfsc =
      ifscCode !== undefined
        ? String(ifscCode).toUpperCase().trim()
        : vendor.bankDetails?.ifscCode || '';
    const nextBankName =
      bankName !== undefined
        ? String(bankName).trim()
        : vendor.bankDetails?.bankName || '';
    const nextUpi =
      upiId !== undefined
        ? String(upiId).toLowerCase().trim()
        : vendor.bankDetails?.upiId || '';

    if (!nextAcc && !nextUpi) {
      return res.status(400).json({
        success: false,
        message: 'Please provide either Bank Account Number or UPI ID',
      });
    }
    if (nextAcc && nextIfsc.length !== 11) {
      return res.status(400).json({
        success: false,
        message: 'Please enter a valid 11-character IFSC Code',
      });
    }

    vendor.bankDetails = {
      accountHolderName: nextHolder,
      accountNumber: nextAcc,
      ifscCode: nextIfsc,
      bankName: nextBankName,
      upiId: nextUpi,
      isVerified: false, // will be verified by admin
    };

    await vendor.save();

    return res.status(200).json({
      success: true,
      message: 'Bank details saved successfully! Verification pending by admin.',
      bankDetails: vendor.bankDetails,
      vendor,
    });
  } catch (error) {
    console.error('[Update Bank Details Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/vendor/settings/dashboard-summary
// @desc    Get accurate live dashboard metrics across all order statuses
// @access  Protected (Vendor)
router.get('/dashboard-summary', protectVendor, async (req, res) => {
  try {
    const vendorId = req.vendor._id;
    const vendorName = req.vendor.businessName;

    const orderFilter = {
      $or: [{ vendorId }, { vendor: vendorName }],
    };

    const orders = await Order.find(orderFilter);

    const totalOrders = orders.length;
    const deliveredOrders = orders.filter(
      (o) => o.status === 'Delivered' || o.status === 'Completed'
    );
    const cancelledOrders = orders.filter(
      (o) => o.status === 'Cancelled' || o.status === 'Rejected'
    );
    const newOrders = orders.filter((o) =>
      ['Order Placed', 'Pending', 'Incoming', 'New Order'].includes(o.status)
    );
    const dispatchedOrders = orders.filter((o) =>
      ['Order Assigned', 'Picked Up', 'In Transit', 'Dispatched', 'Out for Delivery'].includes(
        o.status
      )
    );
    const pendingOrders = orders.filter(
      (o) =>
        !['Delivered', 'Completed', 'Cancelled', 'Rejected'].includes(o.status)
    );

    // Total gross sales from delivered orders
    const totalEarnings = deliveredOrders.reduce(
      (sum, o) => sum + Number(o.grandTotal ?? o.totalAmount ?? 0),
      0
    );

    const activeProducts = await Product.countDocuments({ vendorId, isActive: true });
    const totalDrivers = await Driver.countDocuments({ vendorId });
    const vendorDoc = await Vendor.findById(vendorId).select('rating totalReviews businessName');
    const ratingAnalytics = computeVendorRatingAnalytics(vendorDoc || req.vendor, orders);

    return res.status(200).json({
      success: true,
      summary: {
        totalOrders,
        newOrders: newOrders.length,
        pendingOrders: pendingOrders.length,
        dispatchedOrders: dispatchedOrders.length,
        deliveredOrders: deliveredOrders.length,
        cancelledOrders: cancelledOrders.length,
        totalEarnings: Math.round(totalEarnings),
        activeProducts,
        totalDrivers,
        rating: ratingAnalytics.rating,
        totalReviews: ratingAnalytics.totalReviews,
        ratingQuality: ratingAnalytics.ratingQuality,
        ratingBreakdown: ratingAnalytics.ratingBreakdown,
        recentReviews: ratingAnalytics.recentReviews,
      },
    });
  } catch (error) {
    console.error('[Dashboard Summary Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/vendor/settings/support-config
// @desc    Get live Admin helpline, email, payout cycle & vendor FAQs from SystemSettings
// @access  Public
router.get('/support-config', async (req, res) => {
  try {
    const settings = (await ensureCommissionPolicySynced()) || (await SystemSettings.findOne()) || (await SystemSettings.create({}));

    const payoutCycleDays = Number(settings.payoutCycleDays ?? 7);
    const minPayout = Number(settings.minPayoutAmount ?? 1000);
    const commRate = Number(settings.defaultCommissionRate ?? 7);
    const steelCementRate = Number(settings.steelCementCommissionRate ?? 3);
    const supportEmail = settings.supportEmail || 'support@contractbazar.com';

    return res.status(200).json({
      success: true,
      supportConfig: {
        platformName: settings.platformName || 'Contract Bazar',
        supportPhone: settings.supportPhone || '+91 9876543210',
        supportEmail,
        emergencyHelpline: settings.emergencyHelpline || '1800-123-4567',
        payoutCycleDays,
        minPayoutAmount: minPayout,
        defaultCommissionRate: commRate,
        steelCementCommissionRate: steelCementRate,
        faqs: [
          {
            question: 'When are online order payouts settled to my bank?',
            answer: `Online / UPI payments are settled on a ${payoutCycleDays}-day cycle (minimum ₹${minPayout}) after deducting platform commission (${steelCementRate}% on Sariya/Steel & Cement, ${commRate}% on other materials unless custom rates apply). Ensure your Bank/UPI details are updated in Earnings & Payouts.`,
          },
          {
            question: 'How do I complete delivery verification?',
            answer: 'Your driver or store verifies the 4-digit OTP provided by the customer on-site after unloading materials. Never complete an order without confirming the customer OTP.',
          },
          {
            question: 'How do I update daily brick / cement / sand rates?',
            answer: 'Go to Products tab and tap "Update Rate" on any item to update price, discount price, and available stock instantly.',
          },
          {
            question: 'Need help with KYC, Category access, or Order dispute?',
            answer: `Raise a support ticket directly from this screen or email ${supportEmail}.`,
          },
        ],
      },
    });
  } catch (error) {
    console.error('[Vendor Support Config Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/vendor/settings/tickets
// @desc    Get logged-in vendor's support tickets
// @access  Protected (Vendor)
router.get('/tickets', protectVendor, async (req, res) => {
  try {
    const phone = String(req.vendor.mobileNumber || '').trim();
    const tickets = await SupportTicket.find({
      requesterRole: 'vendor',
      $or: [
        { vendor: req.vendor._id },
        ...(phone ? [{ vendorPhone: phone }] : []),
      ],
    }).sort({ createdAt: -1 });

    return res.status(200).json({ success: true, tickets });
  } catch (error) {
    console.error('[Get Vendor Tickets Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/vendor/settings/tickets
// @desc    Raise a new vendor support / payout / order dispute ticket
// @access  Protected (Vendor)
router.post('/tickets', protectVendor, async (req, res) => {
  try {
    const { orderId, category, subject, message } = req.body;
    if (!subject || !String(subject).trim() || !message || !String(message).trim()) {
      return res.status(400).json({
        success: false,
        message: 'Subject and issue description are required',
      });
    }

    const ticket = await SupportTicket.create({
      requesterRole: 'vendor',
      vendor: req.vendor._id,
      vendorPhone: req.vendor.mobileNumber || '',
      vendorName: req.vendor.businessName || req.vendor.ownerFullName || 'Vendor Partner',
      orderId: orderId ? String(orderId).trim() : '',
      category: category || 'Order & Delivery',
      subject: String(subject).trim(),
      message: String(message).trim(),
    });

    return res.status(201).json({
      success: true,
      message: `Ticket ${ticket.ticketId} raised successfully! Admin support will respond soon.`,
      ticket,
    });
  } catch (error) {
    console.error('[Create Vendor Ticket Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/vendor/settings/notifications
// @desc    Get live notifications inbox & unread count for logged-in vendor
// @access  Protected (Vendor)
router.get('/notifications', protectVendor, async (req, res) => {
  try {
    const phone = String(req.vendor.mobileNumber || '').trim();
    const filter = {
      recipientRole: 'vendor',
      $or: [
        { recipientId: req.vendor._id },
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
    console.error('[Vendor Notifications Error]:', error);
    return res.status(500).json({ success: false, message: error.message, notifications: [] });
  }
});

// @route   PUT /api/vendor/settings/notifications/read-all
// @desc    Mark all notifications as read for logged-in vendor
// @access  Protected (Vendor)
router.put('/notifications/read-all', protectVendor, async (req, res) => {
  try {
    const phone = String(req.vendor.mobileNumber || '').trim();
    await Notification.updateMany(
      {
        recipientRole: 'vendor',
        $or: [
          { recipientId: req.vendor._id },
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

// @route   PUT /api/vendor/settings/notifications/:id/read
// @desc    Mark a single notification as read
// @access  Protected (Vendor)
router.put('/notifications/:id/read', protectVendor, async (req, res) => {
  try {
    await Notification.findOneAndUpdate(
      { _id: req.params.id, recipientRole: 'vendor' },
      { $set: { isRead: true } }
    );
    return res.status(200).json({ success: true });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;

