const express = require('express');
const router = express.Router();
const Order = require('../models/Order');
const Vendor = require('../models/Vendor');
const Driver = require('../models/Driver');
const Customer = require('../models/Customer');
const Product = require('../models/Product');
const Notification = require('../models/Notification');
const { protectVendor } = require('../middleware/authMiddleware');
const { sendPushNotification } = require('../services/notificationService');

// All routes here are isolated per logged-in vendor (req.vendor._id)

// Hide customer personal details from vendor when order was cancelled by customer
function sanitizeOrderForVendor(orderDoc) {
  const obj = typeof orderDoc?.toObject === 'function' ? orderDoc.toObject() : { ...orderDoc };
  const isCancelled =
    obj.status === 'Cancelled' || obj.internalStatus === 'Cancelled';
  const cancelledBy = String(obj.cancelledBy || '').trim().toLowerCase();
  const cancelledByCustomer = isCancelled && (!cancelledBy || cancelledBy === 'customer');

  if (cancelledByCustomer) {
    obj.customer = 'Customer (Order Cancelled)';
    obj.customerPhone = '';
    obj.siteAddress = '';
    obj.deliveryLandmark = '';
    obj.deliveryOtp = '';
    obj.customerId = null;
    obj.customerPrivacyHidden = true;
  } else {
    obj.customerPrivacyHidden = false;
  }
  return obj;
}

// Helper to push timeline entry if not already present
function addTimelineEntry(order, status, title, description) {
  if (!order.timeline) order.timeline = [];
  order.timeline.push({
    status,
    title,
    description: description || '',
    time: new Date(),
  });
}

async function createCustomerOrderNotification(order, { title, body, type, status }) {
  try {
    if (!order.customerId && !order.customerPhone) return;
    await Notification.create({
      recipientRole: 'customer',
      recipientId: order.customerId,
      recipientPhone: order.customerPhone || '',
      title,
      body,
      type,
      orderId: order.orderId,
      data: {
        orderMongoId: order._id.toString(),
        orderId: order.orderId,
        status: status || order.status || '',
      },
    });
  } catch (e) {
    console.warn('[Customer Notification Create Error]:', e.message);
  }
}

// @route   GET /api/vendor/orders
// @desc    Get all orders belonging strictly to the logged-in vendor
// @access  Protected (Vendor)
router.get('/', protectVendor, async (req, res) => {
  try {
    const { status } = req.query;
    const filter = {
      $and: [
        {
          $or: [
            { vendorId: req.vendor._id },
            { vendor: req.vendor.businessName },
          ],
        },
      ],
    };

    if (status && status !== 'All') {
      if (status === 'New Order' || status === 'Pending') {
        filter.$and.push({
          $or: [
            { status: { $in: ['Order Placed', 'Pending', 'Incoming', 'New Order'] } },
            { internalStatus: { $in: ['Order Placed', 'New Order Received', 'Pending'] } },
          ],
        });
      } else if (status === 'Processing') {
        filter.$and.push({
          $or: [
            { status: { $in: ['Processing', 'Confirmed', 'Order Confirmed', 'Packed', 'Ready for Pickup', 'Dispatched', 'In Transit'] } },
            { internalStatus: { $in: ['Processing', 'Order Accepted', 'Packed', 'Ready for Pickup', 'Order Assigned', 'Handed Over to Delivery Boy'] } },
          ],
        });
      } else if (status === 'Delivered') {
        filter.$and.push({
          $or: [
            { status: 'Delivered' },
            { internalStatus: 'Delivered' },
          ],
        });
      } else if (status === 'Cancelled') {
        filter.$and.push({
          $or: [
            { status: { $in: ['Cancelled', 'Rejected'] } },
            { internalStatus: { $in: ['Cancelled', 'Order Rejected'] } },
          ],
        });
      } else {
        filter.$and.push({
          $or: [
            { status: status },
            { internalStatus: status },
          ],
        });
      }
    }

    const orders = await Order.find(filter).sort({ createdAt: -1 });
    const sanitizedOrders = orders.map(sanitizeOrderForVendor);

    return res.status(200).json({
      success: true,
      count: sanitizedOrders.length,
      orders: sanitizedOrders,
    });
  } catch (error) {
    console.error('[Vendor Get Orders Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch vendor orders',
      error: error.message,
    });
  }
});

// @route   GET /api/vendor/orders/incoming
// @desc    Get new incoming / pending orders for this vendor
// @access  Protected (Vendor)
router.get('/incoming', protectVendor, async (req, res) => {
  try {
    const filter = {
      $or: [
        { vendorId: req.vendor._id },
        { vendor: req.vendor.businessName },
      ],
      $and: [
        {
          $or: [
            { status: { $in: ['Order Placed', 'Pending', 'Incoming'] } },
            { internalStatus: { $in: ['Order Placed', 'New Order Received', 'Pending'] } },
          ],
        },
      ],
    };

    const orders = await Order.find(filter).sort({ createdAt: -1 });
    const sanitizedOrders = orders.map(sanitizeOrderForVendor);

    return res.status(200).json({
      success: true,
      count: sanitizedOrders.length,
      orders: sanitizedOrders,
    });
  } catch (error) {
    console.error('[Vendor Incoming Orders Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch incoming orders',
      error: error.message,
    });
  }
});

// @route   GET /api/vendor/orders/:id
// @desc    Get complete order details with customer and driver info
// @access  Protected (Vendor)
router.get('/:id', protectVendor, async (req, res) => {
  try {
    const order = await Order.findOne({
      _id: req.params.id,
      $or: [
        { vendorId: req.vendor._id },
        { vendor: req.vendor.businessName },
      ],
    }).populate('customerId', 'fullName mobileNumber profilePic');

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found for your shop',
      });
    }

    return res.status(200).json({
      success: true,
      order: sanitizeOrderForVendor(order),
    });
  } catch (error) {
    console.error('[Vendor Get Order Details Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch order details',
      error: error.message,
    });
  }
});

// @route   PUT /api/vendor/orders/:id/accept
// @desc    Vendor accepts incoming order -> Order Confirmed
// @access  Protected (Vendor)
router.put('/:id/accept', protectVendor, async (req, res) => {
  try {
    const order = await Order.findOne({
      _id: req.params.id,
      $or: [
        { vendorId: req.vendor._id },
        { vendor: req.vendor.businessName },
      ],
    });

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found for your shop',
      });
    }

    if (order.status === 'Cancelled') {
      return res.status(400).json({
        success: false,
        message: 'Cannot accept a cancelled order',
      });
    }

    order.status = 'Order Confirmed';
    order.internalStatus = 'Order Accepted';
    addTimelineEntry(order, 'Order Confirmed', 'Order Confirmed', 'Vendor has accepted your order.');
    await order.save();

    // Notify Customer about Order Confirmation
    await createCustomerOrderNotification(order, {
      title: '✅ Order Confirmed!',
      body: `${order.vendor} ne aapka order (#${order.orderId}) accept kar liya hai.`,
      type: 'ORDER_CONFIRMED',
      status: 'Order Confirmed',
    });
    try {
      if (order.customerId) {
        const custDoc = await Customer.findById(order.customerId);
        if (custDoc && custDoc.fcmToken) {
          sendPushNotification({
            tokens: custDoc.fcmToken,
            title: '✅ Order Confirmed!',
            body: `${order.vendor} ne aapka order (#${order.orderId}) accept kar liya hai.`,
            data: {
              orderId: order.orderId,
              category: order.category || '',
              status: 'Order Confirmed',
              type: 'ORDER_CONFIRMED',
            },
          });
        }
      }
    } catch (pushErr) {
      console.warn('[FCM Order Confirm Error]:', pushErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Order accepted successfully!',
      order,
    });
  } catch (error) {
    console.error('[Vendor Accept Order Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to accept order',
      error: error.message,
    });
  }
});

// @route   PUT /api/vendor/orders/:id/reject
// @desc    Vendor rejects incoming order with reason & restores stock
// @access  Protected (Vendor)
router.put('/:id/reject', protectVendor, async (req, res) => {
  try {
    const { rejectionReason } = req.body;
    const order = await Order.findOne({
      _id: req.params.id,
      $or: [
        { vendorId: req.vendor._id },
        { vendor: req.vendor.businessName },
      ],
    });

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found for your shop',
      });
    }

    if (order.status === 'Cancelled') {
      return res.status(400).json({
        success: false,
        message: 'Order is already cancelled',
      });
    }

    order.status = 'Cancelled';
    order.internalStatus = 'Order Rejected';
    order.rejectionReason = rejectionReason || 'Product unavailable or out of delivery area';
    order.cancelledBy = 'Vendor';
    addTimelineEntry(order, 'Cancelled', 'Order Rejected', order.rejectionReason);
    await order.save();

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

    // Notify Customer about Order Rejection
    await createCustomerOrderNotification(order, {
      title: '❌ Order Rejected by Vendor',
      body: `Aapka order (#${order.orderId}) vendor dwara reject kiya gaya hai. Reason: ${order.rejectionReason}`,
      type: 'ORDER_REJECTED',
      status: 'Cancelled',
    });
    try {
      if (order.customerId) {
        const custDoc = await Customer.findById(order.customerId);
        if (custDoc && custDoc.fcmToken) {
          sendPushNotification({
            tokens: custDoc.fcmToken,
            title: '❌ Order Rejected by Vendor',
            body: `Aapka order (#${order.orderId}) vendor dwara reject kiya gaya hai. Reason: ${order.rejectionReason}`,
            data: {
              orderId: order.orderId,
              category: order.category || '',
              status: 'Cancelled',
              type: 'ORDER_REJECTED',
            },
          });
        }
      }
    } catch (pushErr) {
      console.warn('[FCM Order Reject Error]:', pushErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Order rejected successfully',
      order,
    });
  } catch (error) {
    console.error('[Vendor Reject Order Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to reject order',
      error: error.message,
    });
  }
});

// @route   PUT /api/vendor/orders/:id/status
// @desc    Update vendor processing status: Processing, Packed, Ready for Pickup
// @access  Protected (Vendor)
router.put('/:id/status', protectVendor, async (req, res) => {
  try {
    const { status } = req.body; // 'Processing' | 'Packed' | 'Ready for Pickup'
    const order = await Order.findOne({
      _id: req.params.id,
      $or: [
        { vendorId: req.vendor._id },
        { vendor: req.vendor.businessName },
      ],
    });

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found for your shop',
      });
    }

    if (order.status === 'Cancelled') {
      return res.status(400).json({
        success: false,
        message: 'Cannot update a cancelled order',
      });
    }

    order.internalStatus = status;

    if (status === 'Processing') {
      order.status = 'Processing';
      addTimelineEntry(order, 'Processing', 'Seller Processing', 'Seller is preparing your order.');
    } else if (status === 'Packed') {
      order.status = 'Packed';
      addTimelineEntry(order, 'Packed', 'Packed', 'Your product is packed and ready.');
    } else if (status === 'Ready for Pickup') {
      order.internalStatus = 'Ready for Pickup';
      addTimelineEntry(order, 'Packed', 'Ready for Pickup', 'Order is ready for delivery boy pickup.');
    }

    await order.save();

    // Notify Customer if Packed
    if (status === 'Packed') {
      await createCustomerOrderNotification(order, {
        title: '📦 Order Packed!',
        body: `Aapka order (#${order.orderId}) pack ho chuka hai aur dispatch ke liye taiyar hai.`,
        type: 'ORDER_PACKED',
        status: 'Packed',
      });
      try {
        if (order.customerId) {
          const custDoc = await Customer.findById(order.customerId);
          if (custDoc && custDoc.fcmToken) {
            sendPushNotification({
              tokens: custDoc.fcmToken,
              title: '📦 Order Packed!',
              body: `Aapka order (#${order.orderId}) pack ho chuka hai aur dispatch ke liye taiyar hai.`,
              data: {
                orderId: order.orderId,
                category: order.category || '',
                status: 'Packed',
                type: 'ORDER_PACKED',
              },
            });
          }
        }
      } catch (pushErr) {}
    }

    return res.status(200).json({
      success: true,
      message: `Status updated to ${status}`,
      order,
    });
  } catch (error) {
    console.error('[Vendor Update Status Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to update order status',
      error: error.message,
    });
  }
});

// @route   PUT /api/vendor/orders/:id/assign-driver
// @desc    Assign order to delivery boy
// @access  Protected (Vendor)
router.put('/:id/assign-driver', protectVendor, async (req, res) => {
  try {
    const { driverId, driverName, driverPhone, vehicleNumber } = req.body;

    const order = await Order.findOne({
      _id: req.params.id,
      $or: [
        { vendorId: req.vendor._id },
        { vendor: req.vendor.businessName },
      ],
    });

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found for your shop',
      });
    }

    if (order.status === 'Cancelled') {
      return res.status(400).json({
        success: false,
        message: 'Cannot assign driver to a cancelled order',
      });
    }

    order.driver = driverName || 'Assigned Driver';
    order.driverPhone = driverPhone || '';
    order.vehicleNumber = vehicleNumber || '';
    order.internalStatus = 'Order Assigned';
    if (order.status === 'Order Placed' || order.status === 'Pending' || order.status === 'Incoming') {
      order.status = 'Order Confirmed';
    }
    addTimelineEntry(
      order,
      order.status,
      'Delivery Partner Assigned',
      `Assigned to ${order.driver} (${order.vehicleNumber || 'Vehicle'})`
    );

    await order.save();

    // 1. Notify Driver via FCM
    try {
      let driverDoc = null;
      if (driverId) {
        driverDoc = await Driver.findById(driverId);
      } else if (driverPhone) {
        const cleanDriverPhone = driverPhone.toString().trim().slice(-10);
        driverDoc = await Driver.findOne({ phone: cleanDriverPhone });
      }
      if (driverDoc || driverPhone) {
        await Notification.create({
          recipientRole: 'delivery',
          recipientId: driverDoc?._id,
          recipientPhone: driverDoc?.phone || String(driverPhone || '').trim().slice(-10),
          title: '🚨 Naya Order Assign Hua!',
          body: `${order.vendor} ne aapko Order (#${order.orderId}) assign kiya hai. Site: ${order.siteAddress}`,
          type: 'TRIP_ASSIGNED',
          orderId: order.orderId,
          data: {
            orderMongoId: order._id.toString(),
            orderId: order.orderId,
          },
        }).catch(() => {});
      }
      if (driverDoc && driverDoc.fcmToken) {
        sendPushNotification({
          tokens: driverDoc.fcmToken,
          title: '🚨 Naya Order Assign Hua!',
          body: `${order.vendor} ne aapko Order (#${order.orderId}) assign kiya hai. Site: ${order.siteAddress}`,
          data: {
            orderId: order.orderId,
            category: order.category || '',
            type: 'ORDER_ASSIGNED',
          },
        });
      }
    } catch (driverPushErr) {
      console.warn('[FCM Driver Assign Error]:', driverPushErr.message);
    }

    // 2. Notify Customer
    await createCustomerOrderNotification(order, {
      title: '🚚 Delivery Boy Assigned',
      body: `Aapke order (#${order.orderId}) ke liye ${order.driver} (${order.vehicleNumber || ''}) assign ho gaya hai.`,
      type: 'DRIVER_ASSIGNED',
      status: order.status,
    });
    try {
      if (order.customerId) {
        const custDoc = await Customer.findById(order.customerId);
        if (custDoc && custDoc.fcmToken) {
          sendPushNotification({
            tokens: custDoc.fcmToken,
            title: '🚚 Delivery Boy Assigned',
            body: `Aapke order (#${order.orderId}) ke liye ${order.driver} (${order.vehicleNumber || ''}) assign ho gaya hai.`,
            data: {
              orderId: order.orderId,
              category: order.category || '',
              status: order.status,
              type: 'DRIVER_ASSIGNED',
            },
          });
        }
      }
    } catch (custPushErr) {
      console.warn('[FCM Customer Driver Assign Error]:', custPushErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Delivery boy assigned successfully!',
      order,
    });
  } catch (error) {
    console.error('[Vendor Assign Driver Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to assign driver',
      error: error.message,
    });
  }
});

// Unified dispatch route: sets In Transit, binds driver & sends FCM notifications to Driver + Customer
router.put('/:id/dispatch', protectVendor, async (req, res) => {
  try {
    const { driverId, driver, driverName, vehicleNumber, driverPhone } = req.body;

    const order = await Order.findOne({
      _id: req.params.id,
      $or: [
        { vendorId: req.vendor._id },
        { vendor: req.vendor.businessName },
      ],
    });

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found for your shop',
      });
    }

    if (order.status === 'Cancelled' || order.status === 'Rejected') {
      return res.status(400).json({
        success: false,
        message: 'Cannot dispatch a cancelled order',
      });
    }

    const resolvedDriverName = (driverName || driver || '').toString().trim();
    const resolvedDriverPhone = (driverPhone || '').toString().trim();
    const resolvedVehicle = (vehicleNumber || '').toString().trim();

    order.status = 'In Transit';
    order.internalStatus = 'Handed Over to Delivery Boy';
    if (resolvedDriverName) order.driver = resolvedDriverName;
    if (resolvedDriverPhone) order.driverPhone = resolvedDriverPhone;
    if (resolvedVehicle) order.vehicleNumber = resolvedVehicle;

    addTimelineEntry(
      order,
      'In Transit',
      'Handed Over to Delivery Boy',
      `Dispatched with ${order.driver || 'Driver'} (${order.vehicleNumber || 'Vehicle'}).`
    );
    await order.save();

    // 1. Notify Driver via FCM
    try {
      let driverDoc = null;
      if (driverId) {
        driverDoc = await Driver.findById(driverId);
      } else if (resolvedDriverPhone) {
        driverDoc = await Driver.findOne({ phone: resolvedDriverPhone.slice(-10) });
      }
      if (driverDoc || resolvedDriverPhone) {
        await Notification.create({
          recipientRole: 'delivery',
          recipientId: driverDoc?._id,
          recipientPhone: driverDoc?.phone || String(resolvedDriverPhone || '').trim().slice(-10),
          title: '🚨 Naya Order Dispatch Hua!',
          body: `${order.vendor} ne Order (#${order.orderId}) dispatch kiya hai. Site: ${order.siteAddress}`,
          type: 'TRIP_DISPATCHED',
          orderId: order.orderId,
          data: {
            orderMongoId: order._id.toString(),
            orderId: order.orderId,
          },
        }).catch(() => {});
      }
      if (driverDoc && driverDoc.fcmToken) {
        sendPushNotification({
          tokens: driverDoc.fcmToken,
          title: '🚨 Naya Order Dispatch Hua!',
          body: `${order.vendor} ne Order (#${order.orderId}) dispatch kiya hai. Site: ${order.siteAddress}`,
          data: {
            orderId: order.orderId,
            category: order.category || '',
            type: 'ORDER_DISPATCHED',
          },
        });
      }
    } catch (driverPushErr) {
      console.warn('[FCM Driver Dispatch Error]:', driverPushErr.message);
    }

    // 2. Notify Customer via FCM
    await createCustomerOrderNotification(order, {
      title: '🚚 Order Dispatched / In Transit!',
      body: `Aapka order (#${order.orderId}) ${order.driver || 'Driver'} (${order.vehicleNumber || 'Vehicle'}) ke saath site ke liye nikal chuka hai.`,
      type: 'ORDER_DISPATCHED',
      status: 'In Transit',
    });
    try {
      if (order.customerId) {
        const custDoc = await Customer.findById(order.customerId);
        if (custDoc && custDoc.fcmToken) {
          sendPushNotification({
            tokens: custDoc.fcmToken,
            title: '🚚 Order Dispatched / In Transit!',
            body: `Aapka order (#${order.orderId}) ${order.driver || 'Driver'} (${order.vehicleNumber || 'Vehicle'}) ke saath site ke liye nikal chuka hai.`,
            data: {
              orderId: order.orderId,
              category: order.category || '',
              status: 'In Transit',
              type: 'ORDER_IN_TRANSIT',
            },
          });
        }
      }
    } catch (custPushErr) {
      console.warn('[FCM Customer Dispatch Error]:', custPushErr.message);
    }

    return res.status(200).json({
      success: true,
      message: 'Order dispatched & notifications sent!',
      order,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   PUT /api/vendor/orders/:id/complete
// @desc    Deliver order strictly with Customer's 4-digit Delivery Verification OTP
// @access  Protected (Vendor)
router.put('/:id/complete', protectVendor, async (req, res) => {
  try {
    const { otp } = req.body;

    const order = await Order.findOne({
      _id: req.params.id,
      $or: [
        { vendorId: req.vendor._id },
        { vendor: req.vendor.businessName },
      ],
    });

    if (!order) {
      return res.status(404).json({
        success: false,
        message: 'Order not found for your shop',
      });
    }

    if (order.status === 'Cancelled' || order.status === 'Rejected') {
      return res.status(400).json({
        success: false,
        message: 'Cannot complete a cancelled order',
      });
    }

    if (order.status === 'Delivered') {
      return res.status(400).json({
        success: false,
        message: 'Order is already marked as Delivered',
      });
    }

    const enteredOtp = String(otp || '').trim();
    if (!enteredOtp || enteredOtp.length !== 4) {
      return res.status(400).json({
        success: false,
        message: 'Valid 4-digit customer Delivery OTP is required',
      });
    }

    if (order.deliveryOtp && enteredOtp !== String(order.deliveryOtp).trim()) {
      return res.status(400).json({
        success: false,
        message: 'Invalid customer delivery OTP. Please ask customer for correct OTP.',
      });
    }

    const finalOrderTotal = Number(order.grandTotal ?? order.totalAmount ?? 0);
    order.status = 'Delivered';
    order.internalStatus = 'Delivered';
    order.deliveredAt = new Date();
    order.paymentCollectedByDriver = true;
    order.paymentStatus = 'Completed';
    order.advancePaid = finalOrderTotal;
    order.balanceAmount = 0;
    addTimelineEntry(order, 'Delivered', 'Delivered', 'Order delivered successfully with Customer OTP verification.');
    await order.save();

    if (order.vendorId) {
      try {
        await Vendor.findByIdAndUpdate(order.vendorId, {
          $inc: { deliveredOrdersCount: 1 },
        });
        await Notification.create({
          recipientRole: 'vendor',
          recipientId: order.vendorId,
          recipientPhone: req.vendor.mobileNumber || '',
          title: '✅ Order Delivered Successfully!',
          body: `Order (#${order.orderId}) OTP verification ke saath deliver ho gaya. Amount: ₹${finalOrderTotal}`,
          type: 'ORDER_DELIVERED',
          orderId: order.orderId,
          data: {
            orderMongoId: order._id.toString(),
            orderId: order.orderId,
          },
        });
      } catch (_) {}
    }

    await createCustomerOrderNotification(order, {
      title: '✅ Order Delivered!',
      body: `Aapka order (#${order.orderId}) OTP verification ke saath deliver ho gaya hai. Invoice check karein.`,
      type: 'ORDER_DELIVERED',
      status: 'Delivered',
    });
    try {
      if (order.customerId) {
        const custDoc = await Customer.findById(order.customerId);
        if (custDoc && custDoc.fcmToken) {
          sendPushNotification({
            tokens: custDoc.fcmToken,
            title: '✅ Order Delivered!',
            body: `Aapka order (#${order.orderId}) OTP verification ke saath deliver ho gaya hai. Invoice check karein.`,
            data: {
              orderId: order.orderId,
              status: 'Delivered',
              type: 'ORDER_DELIVERED',
            },
          });
        }
      }
    } catch (_) {}

    return res.status(200).json({
      success: true,
      message: 'Order marked as Delivered successfully!',
      order,
    });
  } catch (error) {
    console.error('[Vendor Complete Order Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to deliver order',
      error: error.message,
    });
  }
});

module.exports = router;
