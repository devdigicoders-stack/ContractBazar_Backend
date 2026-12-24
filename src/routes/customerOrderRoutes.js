const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const mongoose = require('mongoose');
const Razorpay = require('razorpay');
const Order = require('../models/Order');
const Customer = require('../models/Customer');
const Vendor = require('../models/Vendor');
const Product = require('../models/Product');
const Category = require('../models/Category');
const SystemSettings = require('../models/SystemSettings');
const BulkQuoteRequest = require('../models/BulkQuoteRequest');
const Notification = require('../models/Notification');
const { protectCustomer } = require('../middleware/authMiddleware');
const { sendPushNotification } = require('../services/notificationService');
const { buildInvoiceData, generateInvoicePdfBuffer } = require('../services/invoiceService');
const { calculateOrderCommission, ensureCommissionPolicySynced } = require('../utils/commissionHelper');

// Initialize Razorpay client with User's credentials
const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID || 'rzp_test_6kz5nGEzi8uXRw',
  key_secret: process.env.RAZORPAY_KEY_SECRET || 'SMtig3JkAqFP7nIMpODyyuAL',
});

// @route   POST /api/customer/orders/create-razorpay-order
// @desc    Create Razorpay Order ID for Online Payment
// @access  Protected (Customer)
router.post('/create-razorpay-order', protectCustomer, async (req, res) => {
  try {
    const { amount } = req.body;

    if (!amount || Number(amount) <= 0) {
      return res.status(400).json({ success: false, message: 'Valid amount is required' });
    }

    const options = {
      amount: Math.round(Number(amount) * 100), // amount in paise
      currency: 'INR',
      receipt: `rcpt_${Date.now().toString().slice(-8)}`,
    };

    const razorpayOrder = await razorpay.orders.create(options);

    return res.status(200).json({
      success: true,
      keyId: process.env.RAZORPAY_KEY_ID || 'rzp_test_6kz5nGEzi8uXRw',
      order: razorpayOrder,
    });
  } catch (error) {
    console.error('[Razorpay Create Order Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to initiate Razorpay payment',
      error: error.message,
    });
  }
});

// @route   POST /api/customer/orders/verify-razorpay-payment
// @desc    Verify Razorpay HMAC-SHA256 payment signature
// @access  Protected (Customer)
router.post('/verify-razorpay-payment', protectCustomer, async (req, res) => {
  try {
    const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
    if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
      return res.status(400).json({ success: false, message: 'Incomplete Razorpay verification fields' });
    }
    const secret = process.env.RAZORPAY_KEY_SECRET || 'SMtig3JkAqFP7nIMpODyyuAL';
    const expected = crypto
      .createHmac('sha256', secret)
      .update(`${razorpay_order_id}|${razorpay_payment_id}`)
      .digest('hex');

    if (expected !== razorpay_signature) {
      return res.status(400).json({ success: false, message: 'Invalid payment signature' });
    }
    return res.status(200).json({ success: true, verified: true, message: 'Payment verified successfully' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/customer/orders/checkout-config
// @desc    Get dynamic checkout configuration (mandatory material advance percentage, etc.)
// @access  Public
router.get('/checkout-config', async (req, res) => {
  try {
    let settings = await SystemSettings.findOne().lean();
    if (!settings) {
      settings = await SystemSettings.create({});
    }
    const rawPct = Number(settings.advancePaymentPercentage ?? 25);
    const advancePaymentPercentage = Number.isFinite(rawPct) ? Math.min(100, Math.max(0, rawPct)) : 25;
    return res.status(200).json({
      success: true,
      advancePaymentPercentage,
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      advancePaymentPercentage: 25,
      message: error.message,
    });
  }
});

// @route   POST /api/customer/orders/place
// @desc    Place a new construction material order (Flipkart style checkout)
// @access  Protected (Customer)
router.post('/place', protectCustomer, async (req, res) => {
  try {
    const {
      vendorId,
      vendorName,
      category,
      items,
      cartItems,
      totalAmount,
      materialAmount,
      deliveryCharge,
      paymentMode,
      advancePaymentMode,
      balancePaymentMode,
      siteAddress,
      deliveryLandmark,
      distanceKm,
      orderNotes,
      paymentId,
      razorpayOrderId,
      razorpaySignature,
    } = req.body;

    if (!vendorName || !items || !totalAmount || !siteAddress) {
      return res.status(400).json({
        success: false,
        message: 'Missing required order fields (vendor, items, totalAmount, siteAddress)',
      });
    }

    const requestedAdvMode =
      String(advancePaymentMode || (paymentMode === 'Online' ? 'Online' : 'COD')).toLowerCase() === 'online'
        ? 'Online'
        : 'COD';
    const requestedBalMode =
      String(balancePaymentMode || (paymentMode === 'Online' ? 'Online' : 'COD')).toLowerCase() === 'online'
        ? 'Online'
        : 'COD';

    // Verify Razorpay signature whenever any online portion (advance or full/balance) includes signature
    if (
      (paymentMode === 'Online' || requestedAdvMode === 'Online' || requestedBalMode === 'Online') &&
      razorpayOrderId &&
      paymentId &&
      razorpaySignature
    ) {
      const secret = process.env.RAZORPAY_KEY_SECRET || 'SMtig3JkAqFP7nIMpODyyuAL';
      const expected = crypto
        .createHmac('sha256', secret)
        .update(`${razorpayOrderId}|${paymentId}`)
        .digest('hex');
      if (expected !== razorpaySignature) {
        return res.status(400).json({
          success: false,
          message: 'Payment signature verification failed. Please contact support if amount was debited.',
        });
      }
    }

    // Generate unique Flipkart style Order ID (e.g. OD89240182)
    const orderId = `OD${Date.now().toString().slice(-8)}`;

    // Generate 4-digit customer delivery OTP (e.g. 4826)
    const deliveryOtp = Math.floor(1000 + Math.random() * 9000).toString();

    // Verify vendor details if vendorId provided
    let verifiedVendorId = vendorId;
    if (!verifiedVendorId || !mongoose.Types.ObjectId.isValid(verifiedVendorId)) {
      const v = await Vendor.findOne({ businessName: vendorName });
      verifiedVendorId = v ? v._id : null;
    }

    // Sanitize & persist structured cartItems + deduct product stock safely
    const cleanCartItems = [];
    if (Array.isArray(cartItems)) {
      for (const ci of cartItems) {
        const qty = Number(ci.quantity) || 1;
        const baseQty = Number(ci.baseQuantity) || qty;
        const pid = ci.productId && mongoose.Types.ObjectId.isValid(ci.productId) ? ci.productId : null;
        let resolvedItemCat = ci.categoryName || '';
        if (pid) {
          try {
            const prod = await Product.findById(pid);
            if (prod) {
              if (!resolvedItemCat && prod.categoryName) {
                resolvedItemCat = prod.categoryName;
              }
              if (baseQty > 0 && prod.availableStock != null) {
                const nextStock = Math.max(0, Number(prod.availableStock) - baseQty);
                prod.availableStock = nextStock;
                if (nextStock <= 0) prod.inStock = false;
                await prod.save();
              }
            }
          } catch (_) {}
        }
        cleanCartItems.push({
          productId: pid,
          name: ci.name || '',
          categoryName: resolvedItemCat,
          unit: ci.unit || '',
          price: Number(ci.price) || 0,
          quantity: qty,
          baseUnit: ci.baseUnit || '',
          baseQuantity: baseQty,
        });
      }
    }

    const parsedTotal = Number(totalAmount) || 0;
    const parsedDelivery = Number(deliveryCharge) || 0;
    const parsedMaterialAmount =
      Number(materialAmount) > 0
        ? Math.min(parsedTotal, Number(materialAmount))
        : Math.max(0, parsedTotal - parsedDelivery);

    // Resolve human-readable Category name & Vendor doc for dynamic commission
    let resolvedCategory = String(category || '').trim();
    if (!resolvedCategory) {
      resolvedCategory = cleanCartItems.find((i) => i.categoryName)?.categoryName || '';
    }

    let vendorDocForComm = null;
    try {
      if (verifiedVendorId) {
        vendorDocForComm = await Vendor.findById(verifiedVendorId)
          .select('businessCategories customCommissions')
          .lean();
      }
      let matchedCategoryDoc = null;
      if (resolvedCategory) {
        const safeCat = resolvedCategory.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const catConditions = [{ name: new RegExp(`^${safeCat}$`, 'i') }];
        if (/^[a-f0-9]{24}$/i.test(resolvedCategory)) {
          catConditions.unshift({ _id: resolvedCategory });
        }
        matchedCategoryDoc = await Category.findOne({ $or: catConditions }).lean();
      } else if (vendorDocForComm?.businessCategories?.[0]) {
        const firstVendorCat = vendorDocForComm.businessCategories[0];
        if (/^[a-f0-9]{24}$/i.test(String(firstVendorCat))) {
          matchedCategoryDoc = await Category.findById(firstVendorCat).lean();
        } else {
          resolvedCategory = String(firstVendorCat).trim();
          const safeCat = resolvedCategory.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          matchedCategoryDoc = await Category.findOne({ name: new RegExp(`^${safeCat}$`, 'i') }).lean();
        }
      }

      if (matchedCategoryDoc?.name) {
        resolvedCategory = matchedCategoryDoc.name;
      } else if (/^[a-f0-9]{24}$/i.test(resolvedCategory)) {
        resolvedCategory =
          cleanCartItems.find((i) => i.categoryName && !/^[a-f0-9]{24}$/i.test(i.categoryName))
            ?.categoryName || '';
      }
    } catch (_) {}

    const syncedSettings = (await ensureCommissionPolicySynced()) || (await SystemSettings.findOne().lean());

    // Dynamic Commission Calculation:
    // - 3% on Sariya (Steel/Iron/TMT) & Cement (or configured steelCementCommissionRate)
    // - 7% on all other materials (or configured defaultCommissionRate)
    // - Respects Category custom rates & Vendor custom overrides dynamically per cart item
    const calculatedCommission = await calculateOrderCommission({
      cartItems: cleanCartItems,
      category: resolvedCategory,
      itemsText: items,
      materialAmount: parsedMaterialAmount,
      totalAmount: parsedTotal,
      deliveryCharge: parsedDelivery,
      vendorDoc: vendorDocForComm,
      settings: syncedSettings,
    });

    let advancePct = 25;
    if (syncedSettings && syncedSettings.advancePaymentPercentage != null) {
      const rawPct = Number(syncedSettings.advancePaymentPercentage);
      if (Number.isFinite(rawPct)) {
        advancePct = Math.min(100, Math.max(0, rawPct));
      }
    }

    const requiredAdvanceAmount = Math.round((parsedMaterialAmount * advancePct) / 100);
    const remainingAfterAdvance = Math.max(0, parsedTotal - requiredAdvanceAmount);

    let parsedAdvancePaid = 0;
    let effectivePaymentMode = 'COD';
    let advancePayStatus = 'Pending (COD)';
    let orderPaymentStatus = 'Pending';

    if (requestedAdvMode === 'Online' && requestedBalMode === 'Online') {
      parsedAdvancePaid = parsedTotal;
      effectivePaymentMode = 'Online';
      advancePayStatus = 'Paid';
      orderPaymentStatus = 'Completed';
    } else if (requestedAdvMode === 'Online' && requestedBalMode === 'COD') {
      parsedAdvancePaid = requiredAdvanceAmount;
      effectivePaymentMode = 'COD';
      advancePayStatus = 'Paid';
      orderPaymentStatus = requiredAdvanceAmount > 0 ? 'Partially Paid' : 'Pending';
    } else if (requestedAdvMode === 'COD' && requestedBalMode === 'Online') {
      parsedAdvancePaid = remainingAfterAdvance;
      effectivePaymentMode = 'COD';
      advancePayStatus = 'Pending (COD)';
      orderPaymentStatus = remainingAfterAdvance > 0 ? 'Partially Paid' : 'Pending';
    } else {
      // Advance via COD + Balance via COD
      parsedAdvancePaid = 0;
      effectivePaymentMode = 'COD';
      advancePayStatus = 'Pending (COD)';
      orderPaymentStatus = 'Pending';
    }

    const parsedBalance = Math.max(0, parsedTotal - parsedAdvancePaid);

    const newOrder = await Order.create({
      orderId,
      customer: req.customer.fullName || 'Valued Customer',
      customerPhone: req.customer.mobileNumber,
      customerId: req.customer._id,
      vendor: vendorName,
      vendorId: verifiedVendorId,
      category: resolvedCategory || '',
      items,
      cartItems: cleanCartItems,
      totalAmount: parsedTotal,
      deliveryCharge: parsedDelivery,
      materialAmount: parsedMaterialAmount,
      advancePercentage: advancePct,
      advanceAmount: requiredAdvanceAmount,
      advancePaymentMode: requestedAdvMode,
      advancePaymentStatus: advancePayStatus,
      balancePaymentMode: requestedBalMode,
      advancePaid: parsedAdvancePaid,
      balanceAmount: parsedBalance,
      adminCommission: calculatedCommission,
      paymentMode: effectivePaymentMode,
      paymentId: paymentId || '',
      razorpayOrderId: razorpayOrderId || '',
      razorpaySignature: razorpaySignature || '',
      paymentStatus: orderPaymentStatus,
      status: 'Order Placed',
      internalStatus: 'New Order Received',
      timeline: [
        {
          status: 'Order Placed',
          title: 'Order Placed',
          description: 'Your order has been placed successfully.',
          time: new Date(),
        },
      ],
      driver: 'Not Assigned',
      deliveryOtp,
      siteAddress,
      deliveryLandmark: deliveryLandmark || '',
      distanceKm: Number(distanceKm) || 0,
      orderNotes: orderNotes || '',
    });

    // Notify Customer about Order Placed & Confirmed (In-App + FCM)
    try {
      await Notification.create({
        recipientRole: 'customer',
        recipientId: req.customer?._id,
        recipientPhone: newOrder.customerPhone || req.customer?.mobileNumber || '',
        title: '🎉 Order Placed & Confirmed!',
        body: `Aapka order (#${newOrder.orderId}) safaltapoorvak book ho gaya hai. Delivery OTP: ${deliveryOtp}`,
        type: 'ORDER_PLACED',
        orderId: newOrder.orderId,
        data: {
          orderMongoId: newOrder._id.toString(),
          orderId: newOrder.orderId,
          category: newOrder.category || '',
          status: newOrder.status || 'Order Placed',
        },
      });
      if (req.customer && req.customer.fcmToken) {
        sendPushNotification({
          tokens: req.customer.fcmToken,
          title: '🎉 Order Placed & Confirmed!',
          body: `Aapka order (#${newOrder.orderId}) safaltapoorvak book ho gaya hai. Status: Confirmed (Pending Dispatch). Delivery OTP: ${deliveryOtp}`,
          data: {
            orderId: newOrder.orderId,
            category: newOrder.category || '',
            status: 'Confirmed',
            type: 'ORDER_CONFIRMED',
          },
        });
      }
    } catch (custPushErr) {
      console.warn('[FCM Customer Order Place Notification Error]:', custPushErr.message);
    }

    // Notify Vendor via In-App Notification + FCM
    try {
      if (verifiedVendorId) {
        const vendorDoc = await Vendor.findById(verifiedVendorId);
        const advLabel = `${newOrder.advancePercentage || 25}% Material Advance: ₹${newOrder.advanceAmount || 0} (${newOrder.advancePaymentMode || 'COD'} - ${newOrder.advancePaymentStatus || 'Pending'})`;
        await Notification.create({
          recipientRole: 'vendor',
          recipientId: verifiedVendorId,
          recipientPhone: vendorDoc?.mobileNumber || '',
          title: '🔔 Naya Order Prapt Hua!',
          body: `${newOrder.customer} ne ₹${newOrder.totalAmount} ka order (#${newOrder.orderId}) diya. ${advLabel} • Site Balance: ₹${newOrder.balanceAmount}`,
          type: 'NEW_ORDER',
          orderId: newOrder.orderId,
          data: {
            orderMongoId: newOrder._id.toString(),
            orderId: newOrder.orderId,
            category: newOrder.category || '',
          },
        });
        if (vendorDoc && vendorDoc.fcmToken) {
          sendPushNotification({
            tokens: vendorDoc.fcmToken,
            title: '🔔 Naya Order Prapt Hua!',
            body: `${newOrder.customer} ne ₹${newOrder.totalAmount} ka order (#${newOrder.orderId}) diya. ${advLabel} • Balance: ₹${newOrder.balanceAmount}`,
            data: {
              orderId: newOrder.orderId,
              category: newOrder.category || '',
              type: 'NEW_ORDER',
            },
          });
        }
      }
    } catch (pushErr) {
      console.warn('[FCM Order Place Notification Error]:', pushErr.message);
    }

    return res.status(201).json({
      success: true,
      message: 'Order placed successfully! Delivery OTP generated.',
      order: newOrder,
    });
  } catch (error) {
    console.error('[Place Order Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to place order',
      error: error.message,
    });
  }
});

// @route   GET /api/customer/orders
// @desc    Get all orders placed by the logged-in customer (strictly isolated by customerId / phone)
// @access  Protected (Customer)
router.get('/', protectCustomer, async (req, res) => {
  try {
    const customerId = req.customer._id;
    const cleanPhone = req.customer.mobileNumber;

    const orders = await Order.find({
      $or: [{ customerId }, { customerPhone: cleanPhone }],
    }).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: orders.length,
      orders,
    });
  } catch (error) {
    console.error('[Customer Orders Fetch Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/customer/orders/addresses
// @desc    Get customer's saved construction site addresses
// @access  Protected (Customer)
router.get('/addresses', protectCustomer, async (req, res) => {
  try {
    const customer = await Customer.findById(req.customer._id);
    return res.status(200).json({
      success: true,
      addresses: customer.savedAddresses || [],
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/customer/orders/addresses
// @desc    Add a new site address for customer
// @access  Protected (Customer)
router.post('/addresses', protectCustomer, async (req, res) => {
  try {
    const { tag, contactName, contactPhone, fullAddress, landmark, city, state, pincode, lat, lng, isDefault } = req.body;

    if (!fullAddress) {
      return res.status(400).json({ success: false, message: 'Full site address is required' });
    }

    const customer = await Customer.findById(req.customer._id);

    const makeDefault = Boolean(isDefault) || customer.savedAddresses.length === 0;
    if (makeDefault) {
      customer.savedAddresses.forEach((a) => (a.isDefault = false));
    }

    customer.savedAddresses.push({
      tag: tag || 'Site Address',
      contactName: contactName || customer.fullName,
      contactPhone: contactPhone || customer.mobileNumber,
      fullAddress,
      landmark: landmark || '',
      city: city || 'Lucknow',
      state: state || 'Uttar Pradesh',
      pincode: pincode || '',
      lat: lat != null && !Number.isNaN(Number(lat)) ? Number(lat) : null,
      lng: lng != null && !Number.isNaN(Number(lng)) ? Number(lng) : null,
      isDefault: makeDefault,
    });

    await customer.save();
    const added = customer.savedAddresses[customer.savedAddresses.length - 1];

    return res.status(201).json({
      success: true,
      message: 'Site address saved successfully!',
      address: added,
      addresses: customer.savedAddresses,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/customer/orders/addresses/:addressId
// @desc    Update a saved site address or mark it as default
// @access  Protected (Customer)
router.put('/addresses/:addressId', protectCustomer, async (req, res) => {
  try {
    const { addressId } = req.params;
    const customer = await Customer.findById(req.customer._id);
    const addr = customer.savedAddresses.id(addressId);

    if (!addr) {
      return res.status(404).json({ success: false, message: 'Address not found' });
    }

    const { tag, contactName, contactPhone, fullAddress, landmark, city, state, pincode, lat, lng, isDefault } = req.body;

    if (isDefault === true) {
      customer.savedAddresses.forEach((a) => (a.isDefault = false));
      addr.isDefault = true;
    }
    if (tag !== undefined) addr.tag = tag;
    if (contactName !== undefined) addr.contactName = contactName;
    if (contactPhone !== undefined) addr.contactPhone = contactPhone;
    if (fullAddress !== undefined) addr.fullAddress = fullAddress;
    if (landmark !== undefined) addr.landmark = landmark;
    if (city !== undefined) addr.city = city;
    if (state !== undefined) addr.state = state;
    if (pincode !== undefined) addr.pincode = pincode;
    if (lat !== undefined) addr.lat = lat != null && !Number.isNaN(Number(lat)) ? Number(lat) : null;
    if (lng !== undefined) addr.lng = lng != null && !Number.isNaN(Number(lng)) ? Number(lng) : null;

    await customer.save();

    return res.status(200).json({
      success: true,
      message: 'Site address updated successfully!',
      address: addr,
      addresses: customer.savedAddresses,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   DELETE /api/customer/orders/addresses/:addressId
// @desc    Delete a saved site address
// @access  Protected (Customer)
router.delete('/addresses/:addressId', protectCustomer, async (req, res) => {
  try {
    const { addressId } = req.params;
    const customer = await Customer.findById(req.customer._id);
    const addr = customer.savedAddresses.id(addressId);

    if (!addr) {
      return res.status(404).json({ success: false, message: 'Address not found' });
    }

    const wasDefault = addr.isDefault;
    addr.deleteOne();

    if (wasDefault && customer.savedAddresses.length > 0) {
      customer.savedAddresses[0].isDefault = true;
    }

    await customer.save();

    return res.status(200).json({
      success: true,
      message: 'Site address deleted successfully!',
      addresses: customer.savedAddresses,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/customer/orders/bulk-quotes
// @desc    Get logged-in customer's submitted bulk wholesale quote requests
// @access  Protected (Customer)
router.get('/bulk-quotes', protectCustomer, async (req, res) => {
  try {
    const customerId = req.customer._id;
    const cleanPhone = req.customer.mobileNumber;

    const quotes = await BulkQuoteRequest.find({
      $or: [{ customerId }, { customerPhone: cleanPhone }],
    }).sort({ createdAt: -1 });

    return res.status(200).json({
      success: true,
      count: quotes.length,
      quotes,
    });
  } catch (error) {
    console.error('[Get Customer Bulk Quotes Error]:', error);
    return res.status(500).json({ success: false, message: error.message, quotes: [] });
  }
});

// @route   POST /api/customer/orders/bulk-quotes
// @desc    Submit a bulk wholesale quote request for construction site
// @access  Protected (Customer)
router.post('/bulk-quotes', protectCustomer, async (req, res) => {
  try {
    const {
      offerId,
      productId,
      vendorId,
      materialTitle,
      categoryName,
      quantity,
      unit,
      siteAddress,
      city,
      targetDeliveryDate,
      notes,
    } = req.body;

    if (!materialTitle || !quantity || Number(quantity) <= 0 || !siteAddress) {
      return res.status(400).json({
        success: false,
        message: 'Material title, valid quantity, and site delivery address are required.',
      });
    }

    const quoteId = `BQ${Date.now().toString().slice(-8)}`;

    const quote = await BulkQuoteRequest.create({
      quoteId,
      customerId: req.customer._id,
      customerName: req.customer.fullName || 'Contractor / Builder',
      customerPhone: req.customer.mobileNumber,
      offerId: offerId || null,
      productId: productId || null,
      vendorId: vendorId || null,
      materialTitle: String(materialTitle).trim(),
      categoryName: categoryName ? String(categoryName).trim() : 'General',
      quantity: Number(quantity),
      unit: unit ? String(unit).trim() : 'Units',
      siteAddress: String(siteAddress).trim(),
      city: city ? String(city).trim() : 'Lucknow',
      targetDeliveryDate: targetDeliveryDate ? String(targetDeliveryDate).trim() : '',
      notes: notes ? String(notes).trim() : '',
      status: 'Pending',
    });

    try {
      if (req.customer && req.customer.fcmToken) {
        sendPushNotification({
          tokens: req.customer.fcmToken,
          title: '📦 Bulk Quote Request Received!',
          body: `Aapki ${quote.materialTitle} (${quote.quantity} ${quote.unit}) ki wholesale quote request (#${quote.quoteId}) darj ho gayi hai. Jald hi hamari team rate share karegi.`,
          data: {
            quoteId: quote.quoteId,
            type: 'BULK_QUOTE_SUBMITTED',
          },
        });
      }
    } catch (_) {}

    return res.status(201).json({
      success: true,
      message: 'Bulk wholesale quote request submitted! Our coordinator will share best rates shortly.',
      quote,
    });
  } catch (error) {
    console.error('[Submit Bulk Quote Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to submit bulk quote request',
      error: error.message,
    });
  }
});

// Helper to securely find an order owned by the authenticated customer
async function findCustomerOrderByIdOrOrderId(id, customer) {
  const idConditions = [{ orderId: id }];
  if (mongoose.Types.ObjectId.isValid(id)) {
    idConditions.unshift({ _id: id });
  }
  return Order.findOne({
    $and: [
      { $or: idConditions },
      { $or: [{ customerId: customer._id }, { customerPhone: customer.mobileNumber }] },
    ],
  });
}

// @route   GET /api/customer/orders/invoices
// @desc    Get all dynamic GST Tax Invoices for logged-in customer
// @access  Protected (Customer)
router.get('/invoices', protectCustomer, async (req, res) => {
  try {
    const customerId = req.customer._id;
    const cleanPhone = req.customer.mobileNumber;

    const orders = await Order.find({
      $and: [
        { $or: [{ customerId }, { customerPhone: cleanPhone }] },
        { status: { $ne: 'Cancelled' } },
      ],
    }).sort({ createdAt: -1 });

    const vendorIds = [...new Set(orders.map((o) => o.vendorId).filter(Boolean).map(String))];
    const vendorNames = [...new Set(orders.map((o) => o.vendor).filter(Boolean))];

    const [vendors, settings] = await Promise.all([
      Vendor.find({
        $or: [
          ...(vendorIds.length ? [{ _id: { $in: vendorIds } }] : []),
          ...(vendorNames.length ? [{ businessName: { $in: vendorNames } }] : []),
        ],
      }).select('businessName ownerFullName mobileNumber emailAddress fullShopAddress cityTown district state pincode gstNumber businessType'),
      SystemSettings.findOne(),
    ]);

    const vendorById = new Map(vendors.map((v) => [v._id.toString(), v]));
    const vendorByName = new Map(vendors.map((v) => [v.businessName, v]));

    const invoices = await Promise.all(
      orders.map((ord) => {
        const v = (ord.vendorId && vendorById.get(ord.vendorId.toString())) || vendorByName.get(ord.vendor) || null;
        return buildInvoiceData(ord, {
          vendor: v,
          customer: req.customer,
          settings,
        });
      })
    );

    return res.status(200).json({
      success: true,
      count: invoices.length,
      invoices,
    });
  } catch (error) {
    console.error('[Customer Invoices Error]:', error);
    return res.status(500).json({ success: false, message: error.message, invoices: [] });
  }
});

// @route   GET /api/customer/orders/:id/invoice
// @desc    Get single dynamic GST Tax Invoice JSON breakdown
// @access  Protected (Customer)
router.get('/:id/invoice', protectCustomer, async (req, res) => {
  try {
    const order = await findCustomerOrderByIdOrOrderId(req.params.id, req.customer);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order / Invoice not found' });
    }
    const invoice = await buildInvoiceData(order, { customer: req.customer });
    return res.status(200).json({ success: true, invoice });
  } catch (error) {
    console.error('[Get Single Invoice Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/customer/orders/:id/invoice/pdf
// @desc    Generate and download genuine A4 GST Tax Invoice PDF using PDFKit
// @access  Protected (Customer)
router.get('/:id/invoice/pdf', protectCustomer, async (req, res) => {
  try {
    const order = await findCustomerOrderByIdOrOrderId(req.params.id, req.customer);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order / Invoice not found' });
    }
    const invoice = await buildInvoiceData(order, { customer: req.customer });
    const pdfBuffer = await generateInvoicePdfBuffer(invoice);

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="ContractBazar_${invoice.invoiceNumber}.pdf"`);
    res.setHeader('Content-Length', pdfBuffer.length);
    return res.status(200).send(pdfBuffer);
  } catch (error) {
    console.error('[Generate Invoice PDF Error]:', error);
    return res.status(500).json({ success: false, message: 'Failed to generate PDF invoice', error: error.message });
  }
});

// @route   POST /api/customer/orders/:id/cancel
// @desc    Customer cancels order (Strictly restricted by user rules)
// @access  Protected (Customer)
router.post('/:id/cancel', protectCustomer, async (req, res) => {
  try {
    const { id } = req.params;
    const { reason } = req.body;

    const order = await findCustomerOrderByIdOrOrderId(id, req.customer);

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    const nonCancellableStatuses = [
      'Picked Up',
      'Order Picked Up',
      'Dispatched',
      'Handed Over to Delivery Boy',
      'In Transit',
      'Reached Nearest Hub',
      'Reached Customer Location',
      'Out for Delivery',
      'Delivered',
      'Cancelled',
    ];

    if (nonCancellableStatuses.includes(order.status) || nonCancellableStatuses.includes(order.internalStatus)) {
      return res.status(400).json({
        success: false,
        message: `Order cancel nahi kiya ja sakta kyonki order '${order.status}' stage par hai. Delivery partner parcel lekar nikal chuka hai.`,
      });
    }

    order.status = 'Cancelled';
    order.internalStatus = 'Cancelled by Customer';
    order.cancellationReason = reason || 'Customer requested cancellation';
    order.cancelledBy = 'Customer';

    if (!order.timeline) order.timeline = [];
    order.timeline.push({
      status: 'Cancelled',
      title: 'Order Cancelled',
      description: `Cancelled by customer. Reason: ${order.cancellationReason}`,
      time: new Date(),
    });

    await order.save();

    // Restore product stock if structured cartItems were saved
    if (Array.isArray(order.cartItems) && order.cartItems.length > 0) {
      for (const ci of order.cartItems) {
        if (ci.productId && ci.quantity > 0) {
          try {
            await Product.findByIdAndUpdate(ci.productId, {
              $inc: { availableStock: Number(ci.quantity) },
              $set: { inStock: true },
            });
          } catch (_) {}
        }
      }
    }

    // Record Customer cancellation notification
    try {
      await Notification.create({
        recipientRole: 'customer',
        recipientId: order.customerId || req.customer?._id,
        recipientPhone: order.customerPhone || req.customer?.mobileNumber || '',
        title: '❌ Order Cancelled',
        body: `Order (#${order.orderId}) cancel ho gaya hai. Reason: ${order.cancellationReason}`,
        type: 'ORDER_CANCELLED',
        orderId: order.orderId,
        data: {
          orderMongoId: order._id.toString(),
          orderId: order.orderId,
          status: 'Cancelled',
        },
      });
    } catch (_) {}

    // Notify Vendor about cancellation (In-App + FCM)
    try {
      if (order.vendorId) {
        const vendorDoc = await Vendor.findById(order.vendorId);
        await Notification.create({
          recipientRole: 'vendor',
          recipientId: order.vendorId,
          recipientPhone: vendorDoc?.mobileNumber || '',
          title: '⚠️ Order Cancelled by Customer',
          body: `${order.customer} ne Order (#${order.orderId}) cancel kar diya hai. Reason: ${order.cancellationReason}`,
          type: 'ORDER_CANCELLED',
          orderId: order.orderId,
          data: {
            orderMongoId: order._id.toString(),
            orderId: order.orderId,
          },
        });
        if (vendorDoc && vendorDoc.fcmToken) {
          sendPushNotification({
            tokens: vendorDoc.fcmToken,
            title: '⚠️ Order Cancelled by Customer',
            body: `${order.customer} ne Order (#${order.orderId}) cancel kar diya hai. Reason: ${order.cancellationReason}`,
            data: {
              orderId: order.orderId,
              status: 'Cancelled',
              type: 'ORDER_CANCELLED_BY_CUSTOMER',
            },
          });
        }
      }
    } catch (e) {}

    // Notify Driver if driver was assigned
    try {
      if (order.driverPhone) {
        const Driver = require('../models/Driver');
        const driverDoc = await Driver.findOne({ phone: order.driverPhone });
        await Notification.create({
          recipientRole: 'delivery',
          recipientId: driverDoc?._id,
          recipientPhone: driverDoc?.phone || String(order.driverPhone).trim().slice(-10),
          title: '⚠️ Assigned Order Cancelled',
          body: `Order (#${order.orderId}) customer dwara cancel kar diya gaya hai.`,
          type: 'ORDER_CANCELLED',
          orderId: order.orderId,
          data: {
            orderMongoId: order._id.toString(),
            orderId: order.orderId,
          },
        }).catch(() => {});
        if (driverDoc && driverDoc.fcmToken) {
          sendPushNotification({
            tokens: driverDoc.fcmToken,
            title: '⚠️ Assigned Order Cancelled',
            body: `Order (#${order.orderId}) customer dwara cancel kar diya gaya hai.`,
            data: {
              orderId: order.orderId,
              status: 'Cancelled',
              type: 'ORDER_CANCELLED',
            },
          });
        }
      }
    } catch (e) {}

    return res.status(200).json({
      success: true,
      message: 'Order cancelled successfully',
      order,
    });
  } catch (error) {
    console.error('[Customer Cancel Order Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/customer/orders/:id/track
// @desc    Get tracking timeline with exact 7 customer steps
// @access  Protected (Customer)
router.get('/:id/track', protectCustomer, async (req, res) => {
  try {
    const { id } = req.params;
    const order = await findCustomerOrderByIdOrOrderId(id, req.customer);

    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    let vendorPhone = '';
    try {
      if (order.vendorId) {
        const vDoc = await Vendor.findById(order.vendorId).select('mobileNumber');
        if (vDoc) vendorPhone = vDoc.mobileNumber || '';
      }
    } catch (_) {}

    const statusOrder = [
      'Order Placed',
      'Order Confirmed',
      'Packed',
      'Picked Up',
      'In Transit',
      'Out for Delivery',
      'Delivered',
    ];

    let currentKey = order.status;
    if (order.status === 'Pending') currentKey = 'Order Placed';
    if (order.status === 'Confirmed' || order.status === 'Processing' || order.internalStatus === 'Order Accepted') {
      currentKey = 'Order Confirmed';
    }
    if (
      order.status === 'Packed' ||
      order.internalStatus === 'Packed' ||
      order.internalStatus === 'Ready for Pickup' ||
      order.internalStatus === 'Order Assigned' ||
      order.internalStatus === 'Accepted' ||
      order.internalStatus === 'Reached Vendor Location'
    ) {
      currentKey = 'Packed';
    }
    if (order.status === 'Picked Up' || order.internalStatus === 'Order Picked Up') {
      currentKey = 'Picked Up';
    }
    if (order.status === 'Dispatched' || order.status === 'In Transit' || order.internalStatus === 'Handed Over to Delivery Boy') {
      currentKey = 'In Transit';
    }
    if (order.status === 'Out for Delivery' || order.internalStatus === 'Reached Customer Location') {
      currentKey = 'Out for Delivery';
    }
    if (order.status === 'Delivered') {
      currentKey = 'Delivered';
    }

    let currentIndex = order.status === 'Cancelled' ? -1 : statusOrder.indexOf(currentKey);
    if (currentIndex === -1 && order.status !== 'Cancelled') {
      currentIndex = 0;
    }

    const steps = [
      {
        step: 1,
        title: 'Order Placed',
        subtitle: 'Your order has been placed successfully.',
        completed: currentIndex >= 0,
        current: currentIndex === 0,
      },
      {
        step: 2,
        title: 'Order Confirmed',
        subtitle: 'Vendor has accepted your order.',
        completed: currentIndex >= 1,
        current: currentIndex === 1,
      },
      {
        step: 3,
        title: 'Packed',
        subtitle: 'Your product is packed & ready for pickup.',
        completed: currentIndex >= 2,
        current: currentIndex === 2,
      },
      {
        step: 4,
        title: 'Picked Up',
        subtitle: 'Delivery partner has collected your order.',
        completed: currentIndex >= 3,
        current: currentIndex === 3,
      },
      {
        step: 5,
        title: 'In Transit',
        subtitle: 'Your order is on its way to site.',
        completed: currentIndex >= 4,
        current: currentIndex === 4,
      },
      {
        step: 6,
        title: 'Out for Delivery',
        subtitle: 'Driver is near your construction site.',
        completed: currentIndex >= 5,
        current: currentIndex === 5,
      },
      {
        step: 7,
        title: 'Delivered',
        subtitle: 'Your order has been delivered successfully.',
        completed: currentIndex >= 6,
        current: currentIndex === 6,
      },
    ];

    const nonCancellableStatuses = [
      'Picked Up',
      'Order Picked Up',
      'Dispatched',
      'Handed Over to Delivery Boy',
      'In Transit',
      'Reached Nearest Hub',
      'Reached Customer Location',
      'Out for Delivery',
      'Delivered',
      'Cancelled',
    ];
    const canCancel =
      !nonCancellableStatuses.includes(order.status) &&
      !nonCancellableStatuses.includes(order.internalStatus);

    return res.status(200).json({
      success: true,
      orderId: order.orderId,
      currentStatus: order.status,
      internalStatus: order.internalStatus,
      deliveryOtp: order.deliveryOtp,
      canCancel,
      cancellationReason: order.cancellationReason || order.rejectionReason || '',
      proofOfDeliveryImage: order.proofOfDeliveryImage || '',
      customerRating: order.customerRating,
      customerReview: order.customerReview || '',
      vendorPhone,
      steps,
      timeline: order.timeline || [],
      driver: {
        name: order.driver,
        phone: order.driverPhone,
        vehicleNumber: order.vehicleNumber,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   POST /api/customer/orders/:id/review
// @desc    Customer rates & reviews a delivered order (updates real Vendor rating)
// @access  Protected (Customer)
router.post('/:id/review', protectCustomer, async (req, res) => {
  try {
    const { rating, review } = req.body;
    const numRating = Number(rating);
    if (!numRating || numRating < 1 || numRating > 5) {
      return res.status(400).json({ success: false, message: 'Please provide a valid rating between 1 and 5' });
    }

    const order = await findCustomerOrderByIdOrOrderId(req.params.id, req.customer);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }
    if (order.status !== 'Delivered') {
      return res.status(400).json({ success: false, message: 'Only delivered orders can be reviewed' });
    }

    order.customerRating = numRating;
    order.customerReview = review ? String(review).trim() : '';
    order.reviewedAt = new Date();
    await order.save();

    // Recalculate vendor aggregate rating dynamically
    let targetVendorId = order.vendorId;
    if (!targetVendorId && order.vendor) {
      const matchedVendor = await Vendor.findOne({ businessName: order.vendor }).select('_id').lean();
      if (matchedVendor?._id) {
        targetVendorId = matchedVendor._id;
        order.vendorId = targetVendorId;
        await order.save();
      }
    }

    if (targetVendorId) {
      const vendorDoc = await Vendor.findById(targetVendorId).select('businessName mobileNumber').lean();
      const vendorOrdersMatch = vendorDoc?.businessName
        ? {
            $or: [
              { vendorId: targetVendorId },
              { vendor: vendorDoc.businessName },
            ],
            customerRating: { $gte: 1 },
          }
        : { vendorId: targetVendorId, customerRating: { $gte: 1 } };

      const agg = await Order.aggregate([
        { $match: vendorOrdersMatch },
        { $group: { _id: null, avgRating: { $avg: '$customerRating' }, total: { $sum: 1 } } },
      ]);

      let updatedVendorRating = null;
      let updatedVendorTotalReviews = null;
      if (agg.length > 0) {
        updatedVendorRating = Math.round(agg[0].avgRating * 10) / 10;
        updatedVendorTotalReviews = agg[0].total;
        await Vendor.findByIdAndUpdate(targetVendorId, {
          rating: updatedVendorRating,
          totalReviews: updatedVendorTotalReviews,
        });
      }

      // Notify vendor about customer rating/review
      try {
        await Notification.create({
          recipientRole: 'vendor',
          recipientId: targetVendorId,
          recipientPhone: vendorDoc?.mobileNumber || '',
          title: numRating <= 2 ? `⚠️ Poor Customer Rating (${numRating}★)` : `⭐ New Customer Rating (${numRating}★)`,
          body: `${order.customer} rated Order #${order.orderId} ${numRating}/5${order.customerReview ? `: "${order.customerReview}"` : '.'}`,
          type: 'ORDER_REVIEWED',
          orderId: order.orderId,
          data: {
            orderMongoId: order._id.toString(),
            orderId: order.orderId,
            rating: String(numRating),
          },
        });
      } catch (_) {}

      return res.status(200).json({
        success: true,
        message: 'Thank you for rating your order!',
        vendorRating: updatedVendorRating,
        vendorTotalReviews: updatedVendorTotalReviews,
        order,
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Thank you for rating your order!',
      order,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

module.exports = router;

