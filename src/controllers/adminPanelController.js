const Category = require('../models/Category');
const Vendor = require('../models/Vendor');
const Order = require('../models/Order');
const SystemSettings = require('../models/SystemSettings');
const Driver = require('../models/Driver');
const Product = require('../models/Product');
const Customer = require('../models/Customer');
const BulkOffer = require('../models/BulkOffer');
const BulkQuoteRequest = require('../models/BulkQuoteRequest');
const { sendPushNotification } = require('../services/notificationService');

// ==========================================
// OPTIMIZED DASHBOARD STATS (Fast Parallel Aggregate)
// ==========================================
const getDashboardStats = async (req, res) => {
  try {
    // 7 Days Weekly Dates Array calculation for chart
    const now = new Date();
    const sevenDaysAgo = new Date();
    sevenDaysAgo.setDate(now.getDate() - 6);
    sevenDaysAgo.setHours(0, 0, 0, 0);

    // Run all database queries in parallel with Promise.all for maximum speed
    const [
      totalOrdersCount,
      pendingOrdersCount,
      deliveredOrdersCount,
      totalVendorsCount,
      pendingVendorsCount,
      approvedVendorsCount,
      totalCustomersCount,
      financialStats,
      weeklyStats,
      categoryStats,
      recentOrders,
      recentVendors,
    ] = await Promise.all([
      // 1. Total Orders
      Order.countDocuments(),

      // 2. Pending/Active Orders
      Order.countDocuments({
        status: { $in: ['Pending', 'Confirmed', 'Dispatched', 'Out for Delivery'] },
      }),

      // 3. Delivered Orders
      Order.countDocuments({ status: 'Delivered' }),

      // 4. Total Vendors
      Vendor.countDocuments(),

      // 5. Pending KYC Vendors
      Vendor.countDocuments({ status: 'Pending' }),

      // 6. Approved Vendors
      Vendor.countDocuments({ status: 'Approved' }),

      // 7. Total Customers
      Customer.countDocuments(),

      // 8. Overall Revenue & Commission
      Order.aggregate([
        {
          $group: {
            _id: null,
            totalRevenue: { $sum: '$totalAmount' },
            totalCommission: { $sum: '$adminCommission' },
            totalDeliveryCharges: { $sum: '$deliveryCharge' },
          },
        },
      ]),

      // 8. 7-Day Day-by-Day Revenue Trend (Aggregation Pipeline)
      Order.aggregate([
        {
          $match: {
            createdAt: { $gte: sevenDaysAgo },
          },
        },
        {
          $group: {
            _id: {
              $dateToString: { format: '%Y-%m-%d', date: '$createdAt' },
            },
            dailyRevenue: { $sum: '$totalAmount' },
            dailyCommission: { $sum: '$adminCommission' },
            orderCount: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),

      // 9. Vendor Distribution by Business Type
      Vendor.aggregate([
        {
          $group: {
            _id: '$businessType',
            count: { $sum: 1 },
          },
        },
      ]),

      // 10. Recent Orders (Indexed Sort)
      Order.find()
        .sort({ createdAt: -1 })
        .limit(6)
        .select('orderId customer customerPhone vendor items totalAmount adminCommission paymentMode status createdAt')
        .lean(),

      // 11. Recent Pending KYC Vendors
      Vendor.find({ status: 'Pending' })
        .sort({ createdAt: -1 })
        .limit(6)
        .select('businessName ownerFullName mobileNumber businessType state district fullShopAddress status createdAt')
        .lean(),
    ]);

    // Build complete 7-day chart dataset (fill 0 for days without orders)
    const dayNames = ['रवि', 'सोम', 'मंगल', 'बुध', 'गुरु', 'शुक्र', 'शनि'];
    const chartLabels = [];
    const revenueTrendData = [];
    const commissionTrendData = [];

    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(now.getDate() - i);
      const dateStr = d.toISOString().split('T')[0];
      const dayLabel = `${dayNames[d.getDay()]} (${d.getDate()}/${d.getMonth() + 1})`;
      chartLabels.push(dayLabel);

      const dayMatch = weeklyStats.find((item) => item._id === dateStr);
      revenueTrendData.push(dayMatch ? dayMatch.dailyRevenue : 0);
      commissionTrendData.push(dayMatch ? dayMatch.dailyCommission : 0);
    }

    const totalRevenue = financialStats[0]?.totalRevenue || 0;
    const totalCommission = financialStats[0]?.totalCommission || 0;
    const totalDeliveryCharges = financialStats[0]?.totalDeliveryCharges || 0;

    return res.status(200).json({
      success: true,
      timestamp: new Date().toISOString(),
      stats: {
        totalOrdersCount,
        pendingOrdersCount,
        deliveredOrdersCount,
        totalVendorsCount,
        pendingVendorsCount,
        approvedVendorsCount,
        totalCustomersCount,
        totalRevenue,
        totalCommission,
        totalDeliveryCharges,
      },
      chart: {
        categories: chartLabels,
        revenueData: revenueTrendData,
        commissionData: commissionTrendData,
      },
      vendorDistribution: categoryStats,
      recentOrders,
      recentVendors,
    });
  } catch (error) {
    console.error('[Dashboard Stats Error]:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to aggregate dashboard data',
      error: error.message,
    });
  }
};

// ==========================================
// CATEGORIES CONTROLLERS (Delegated to CategoryController)
// ==========================================
const {
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
} = require('./categoryController');

// ==========================================
// VENDORS CONTROLLERS
// ==========================================
const getVendors = async (req, res) => {
  try {
    const { status, category, search } = req.query;
    const filter = {};

    if (status && status !== 'All') {
      filter.status = status;
    }

    if (category && category !== 'All') {
      filter.$or = [
        { businessCategories: { $in: [new RegExp(category, 'i')] } },
        { businessType: { $regex: category, $options: 'i' } }
      ];
    }

    if (search && search.trim() !== '') {
      const q = search.trim();
      const searchCriteria = [
        { businessName: { $regex: q, $options: 'i' } },
        { ownerFullName: { $regex: q, $options: 'i' } },
        { mobileNumber: { $regex: q, $options: 'i' } },
        { fullShopAddress: { $regex: q, $options: 'i' } },
        { businessCategories: { $in: [new RegExp(q, 'i')] } },
      ];
      if (filter.$or) {
        filter.$and = [{ $or: filter.$or }, { $or: searchCriteria }];
        delete filter.$or;
      } else {
        filter.$or = searchCriteria;
      }
    }

    const vendors = await Vendor.find(filter).sort({ createdAt: -1 }).lean();
    return res.status(200).json({ success: true, count: vendors.length, vendors });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const updateVendorStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, rejectionReason, freeDeliveryKm, perKmCharge, customCommissions } = req.body;

    const vendor = await Vendor.findById(id);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }

    if (status) {
      // Rule: Once Approved, cannot be directly Rejected (can only be Blocked or Suspended)
      if (vendor.status === 'Approved' && status === 'Rejected') {
        return res.status(400).json({
          success: false,
          message: 'An Approved vendor cannot be Rejected. You can Block or Deactivate the vendor instead.',
        });
      }
      vendor.status = status;
    }

    if (rejectionReason !== undefined) vendor.rejectionReason = rejectionReason;
    if (freeDeliveryKm !== undefined) vendor.freeDeliveryKm = Number(freeDeliveryKm);
    if (perKmCharge !== undefined) vendor.perKmCharge = Number(perKmCharge);
    if (customCommissions !== undefined) vendor.customCommissions = customCommissions;

    await vendor.save();

    // Trigger FCM push notification to Vendor on status changes (Approved/Rejected/Blocked)
    if (vendor.fcmToken && status) {
      if (status === 'Approved') {
        sendPushNotification({
          tokens: vendor.fcmToken,
          title: '🎉 Badhaai Ho! Account Approved',
          body: 'Admin dwara aapka Vendor account verify aur approve kar diya gaya hai. Ab aap orders lena shuru kar sakte hain!',
          data: { type: 'ACCOUNT_STATUS', status: 'Approved' }
        }).catch((e) => console.warn('[FCM Vendor Approve Error]:', e.message));
      } else if (status === 'Rejected') {
        sendPushNotification({
          tokens: vendor.fcmToken,
          title: '⚠️ Account Application Rejected',
          body: rejectionReason ? `Aapka account reject ho gaya hai: ${rejectionReason}` : 'Aapka application approve nahi ho saka. Kripya details check karein.',
          data: { type: 'ACCOUNT_STATUS', status: 'Rejected' }
        }).catch((e) => console.warn('[FCM Vendor Reject Error]:', e.message));
      }
    }

    return res.status(200).json({ success: true, message: `Vendor status updated to ${vendor.status}`, vendor });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const createVendor = async (req, res) => {
  try {
    const {
      ownerFullName,
      mobileNumber,
      alternateMobile,
      emailAddress,
      businessName,
      businessType,
      businessCategories,
      businessDescription,
      fullShopAddress,
      cityTown,
      district,
      state,
      pincode,
      landmark,
      latitude,
      longitude,
      aadhaarNumber,
      panNumber,
      gstNumber,
      freeDeliveryKm,
      perKmCharge,
      status,
    } = req.body;

    if (!ownerFullName || !mobileNumber || !businessName) {
      return res.status(400).json({
        success: false,
        message: 'Owner name, mobile number, and business name are required',
      });
    }

    const existingVendor = await Vendor.findOne({ mobileNumber });
    if (existingVendor) {
      return res.status(400).json({
        success: false,
        message: `Vendor with mobile number ${mobileNumber} already exists`,
      });
    }

    const newVendor = await Vendor.create({
      ownerFullName,
      mobileNumber,
      alternateMobile: alternateMobile || '',
      emailAddress: emailAddress || '',
      businessName,
      businessType: businessType || 'Building Material Shop',
      businessCategories: businessCategories || [],
      businessDescription: businessDescription || '',
      fullShopAddress: fullShopAddress || '',
      cityTown: cityTown || '',
      district: district || 'Lucknow',
      state: state || 'Uttar Pradesh',
      pincode: pincode || '226001',
      landmark: landmark || '',
      latitude: latitude || 26.8467,
      longitude: longitude || 80.9462,
      location: {
        type: 'Point',
        coordinates: [longitude ? Number(longitude) : 80.9462, latitude ? Number(latitude) : 26.8467],
        address: fullShopAddress || '',
      },
      aadhaarNumber: aadhaarNumber || '',
      panNumber: panNumber || '',
      gstNumber: gstNumber || '',
      freeDeliveryKm: freeDeliveryKm ? Number(freeDeliveryKm) : 5,
      perKmCharge: perKmCharge ? Number(perKmCharge) : 15,
      status: status || 'Pending',
    });

    return res.status(201).json({
      success: true,
      message: 'Vendor created successfully',
      vendor: newVendor,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const deleteVendor = async (req, res) => {
  try {
    const { id } = req.params;
    const vendor = await Vendor.findByIdAndDelete(id);
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }
    return res.status(200).json({ success: true, message: 'Vendor deleted successfully' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// ORDERS CONTROLLERS
// ==========================================
const getOrders = async (req, res) => {
  try {
    const { status, search } = req.query;
    const filter = {};

    if (status && status !== 'All') {
      filter.status = status;
    }

    if (search && search.trim() !== '') {
      const q = search.trim();
      filter.$or = [
        { orderId: { $regex: q, $options: 'i' } },
        { customer: { $regex: q, $options: 'i' } },
        { vendor: { $regex: q, $options: 'i' } },
        { customerPhone: { $regex: q, $options: 'i' } },
      ];
    }

    const orders = await Order.find(filter).sort({ createdAt: -1 }).lean();
    return res.status(200).json({ success: true, count: orders.length, orders });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const updateOrderStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, driver } = req.body;

    const order = await Order.findById(id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }

    if (status) {
      order.status = status;
    }

    if (driver !== undefined) {
      order.driver = driver;
    }

    await order.save();
    return res.status(200).json({
      success: true,
      message: `Order status updated to ${order.status}`,
      order,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const createOrder = async (req, res) => {
  try {
    const {
      customer,
      customerPhone,
      vendor,
      vendorId,
      category,
      items,
      totalAmount,
      deliveryCharge,
      adminCommission,
      paymentMode,
      siteAddress,
      driver,
    } = req.body;

    if (!customer || !customerPhone || !items || !totalAmount) {
      return res.status(400).json({
        success: false,
        message: 'Customer name, phone, items, and total amount are required',
      });
    }

    // Auto-generate order ID like CB-91823
    const orderId = `CB-${Math.floor(10000 + Math.random() * 90000)}`;
    const deliveryOtp = `${Math.floor(1000 + Math.random() * 9000)}`;

    const newOrder = await Order.create({
      orderId,
      customer,
      customerPhone,
      vendor: vendor || 'Direct Contractor Bazar Store',
      vendorId: vendorId || null,
      category: category || 'Bricks & Cement',
      items,
      totalAmount: Number(totalAmount),
      deliveryCharge: deliveryCharge ? Number(deliveryCharge) : 0,
      adminCommission: adminCommission ? Number(adminCommission) : Math.round(Number(totalAmount) * 0.05),
      paymentMode: paymentMode || 'COD',
      status: 'Pending',
      driver: driver || 'Not Assigned',
      deliveryOtp,
      siteAddress: siteAddress || '',
    });

    return res.status(201).json({
      success: true,
      message: 'Order created successfully',
      order: newOrder,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const deleteOrder = async (req, res) => {
  try {
    const { id } = req.params;
    const order = await Order.findByIdAndDelete(id);
    if (!order) {
      return res.status(404).json({ success: false, message: 'Order not found' });
    }
    return res.status(200).json({ success: true, message: 'Order deleted successfully' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// REVENUE & COMMISSION REPORT CONTROLLER
// ==========================================
const getRevenueCommissionStats = async (req, res) => {
  try {
    const { timeRange } = req.query; // '7days', '30days', 'all'
    const now = new Date();
    let startDate = new Date();

    if (timeRange === '30days') {
      startDate.setDate(now.getDate() - 30);
    } else if (timeRange === 'all') {
      startDate = new Date(2020, 0, 1);
    } else {
      // default 7 days
      startDate.setDate(now.getDate() - 7);
    }
    startDate.setHours(0, 0, 0, 0);

    const [
      overallTotals,
      commissionByCategory,
      commissionByVendor,
      recentCommissionOrders,
    ] = await Promise.all([
      // Overall Financials
      Order.aggregate([
        {
          $group: {
            _id: null,
            totalGrossSales: { $sum: '$totalAmount' },
            totalAdminCommission: { $sum: '$adminCommission' },
            totalDeliveryCharges: { $sum: '$deliveryCharge' },
            totalVendorPayout: {
              $sum: { $subtract: ['$totalAmount', '$adminCommission'] },
            },
            totalOrders: { $sum: 1 },
          },
        },
      ]),

      // Commission Breakdown by Material/Category
      Order.aggregate([
        {
          $group: {
            _id: { $ifNull: ['$category', 'Other Materials'] },
            totalSales: { $sum: '$totalAmount' },
            totalCommission: { $sum: '$adminCommission' },
            ordersCount: { $sum: 1 },
          },
        },
        { $sort: { totalCommission: -1 } },
      ]),

      // Top Earning Vendors
      Order.aggregate([
        {
          $group: {
            _id: '$vendor',
            vendorSales: { $sum: '$totalAmount' },
            platformCommission: { $sum: '$adminCommission' },
            ordersCount: { $sum: 1 },
          },
        },
        { $sort: { platformCommission: -1 } },
        { $limit: 10 },
      ]),

      // Recent 20 Financial Transactions from Orders
      Order.find()
        .sort({ createdAt: -1 })
        .limit(20)
        .select('orderId customer vendor category items totalAmount deliveryCharge adminCommission paymentMode status createdAt')
        .lean(),
    ]);

    const totals = overallTotals[0] || {
      totalGrossSales: 0,
      totalAdminCommission: 0,
      totalDeliveryCharges: 0,
      totalVendorPayout: 0,
      totalOrders: 0,
    };

    return res.status(200).json({
      success: true,
      totals,
      commissionByCategory,
      commissionByVendor,
      recentTransactions: recentCommissionOrders,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// SYSTEM SETTINGS CONTROLLERS
// ==========================================
const getSettings = async (req, res) => {
  try {
    let settings = await SystemSettings.findOne();
    if (!settings) {
      settings = await SystemSettings.create({});
    }
    return res.status(200).json({ success: true, settings });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const updateSettings = async (req, res) => {
  try {
    let settings = await SystemSettings.findOne();
    if (!settings) {
      settings = new SystemSettings(req.body);
    } else {
      Object.assign(settings, req.body);
    }
    await settings.save();
    return res.status(200).json({
      success: true,
      message: 'Platform settings updated successfully',
      settings,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// DRIVERS / DELIVERY FLEET CONTROLLERS
// ==========================================
const getDrivers = async (req, res) => {
  try {
    const { status, vehicleType, search } = req.query;
    const filter = {};

    if (status && status !== 'All') {
      filter.status = status;
    }

    if (vehicleType && vehicleType !== 'All') {
      filter.vehicleType = vehicleType;
    }

    if (search && search.trim() !== '') {
      const q = search.trim();
      filter.$or = [
        { name: { $regex: q, $options: 'i' } },
        { phone: { $regex: q, $options: 'i' } },
        { vehicleNumber: { $regex: q, $options: 'i' } },
        { drivingLicenseNumber: { $regex: q, $options: 'i' } },
        { city: { $regex: q, $options: 'i' } },
      ];
    }

    const drivers = await Driver.find(filter).sort({ createdAt: -1 }).lean();
    return res.status(200).json({ success: true, count: drivers.length, drivers });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const updateDriverStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { status, rejectionReason } = req.body;

    const driver = await Driver.findById(id);
    if (!driver) {
      return res.status(404).json({ success: false, message: 'Driver not found' });
    }

    if (status) {
      driver.status = status;
    }

    if (rejectionReason !== undefined) {
      driver.rejectionReason = rejectionReason;
    }

    await driver.save();

    // Trigger FCM notification to Driver on status approval/rejection
    if (driver.fcmToken && status) {
      if (status === 'Approved') {
        sendPushNotification({
          tokens: driver.fcmToken,
          title: '🎉 Delivery Partner ID Approved',
          body: 'Aapka delivery account verify ho gaya hai. Ab aap delivery orders receive kar sakte hain!',
          data: { type: 'DRIVER_STATUS', status: 'Approved' }
        }).catch((e) => console.warn('[FCM Driver Approve Error]:', e.message));
      } else if (status === 'Rejected') {
        sendPushNotification({
          tokens: driver.fcmToken,
          title: '⚠️ Delivery Application Status',
          body: rejectionReason ? `Aapka application reject ho gaya hai: ${rejectionReason}` : 'Aapki application approve nahi hui.',
          data: { type: 'DRIVER_STATUS', status: 'Rejected' }
        }).catch((e) => console.warn('[FCM Driver Reject Error]:', e.message));
      }
    }

    return res.status(200).json({
      success: true,
      message: `Driver status updated to ${driver.status}`,
      driver,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const createDriver = async (req, res) => {
  try {
    const {
      name,
      phone,
      vehicleType,
      vehicleNumber,
      drivingLicenseNumber,
      aadhaarNumber,
      city,
      state,
      status,
      isOnline,
    } = req.body;

    if (!name || !phone) {
      return res.status(400).json({
        success: false,
        message: 'Driver name and 10-digit mobile number are required',
      });
    }

    const existingDriver = await Driver.findOne({ phone });
    if (existingDriver) {
      return res.status(400).json({
        success: false,
        message: `Driver with phone ${phone} already exists`,
      });
    }

    const newDriver = await Driver.create({
      name,
      phone,
      vehicleType: vehicleType || 'Three-Wheeler / Thela',
      vehicleNumber: vehicleNumber ? vehicleNumber.trim().toUpperCase() : '',
      drivingLicenseNumber: drivingLicenseNumber ? drivingLicenseNumber.trim().toUpperCase() : '',
      aadhaarNumber: aadhaarNumber || '',
      employmentType: 'Vendor Salaried Employee',
      city: city || 'Lucknow',
      state: state || 'Uttar Pradesh',
      status: status || 'Approved',
      isOnline: isOnline !== undefined ? isOnline : true,
      totalTripsCompleted: 0,
      rating: 5.0,
    });

    return res.status(201).json({
      success: true,
      message: 'Driver registered successfully',
      driver: newDriver,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const deleteDriver = async (req, res) => {
  try {
    const { id } = req.params;
    const driver = await Driver.findByIdAndDelete(id);
    if (!driver) {
      return res.status(404).json({ success: false, message: 'Driver not found' });
    }
    return res.status(200).json({ success: true, message: 'Driver deleted successfully' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// VENDOR 360° DETAILED PROFILE & WORK TRACKING
// ==========================================
const getVendorDetail360 = async (req, res) => {
  try {
    const { id } = req.params;
    const vendor = await Vendor.findById(id).select('-password');
    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }

    // Parallel fetch: Products, Orders, Fleet Drivers
    const [products, orders, drivers] = await Promise.all([
      Product.find({ vendorId: id }).sort({ createdAt: -1 }),
      Order.find({
        $or: [
          { vendorId: id },
          { vendor: { $regex: new RegExp(vendor.businessName, 'i') } }
        ]
      }).sort({ createdAt: -1 }),
      Driver.find({ vendorId: id }).sort({ createdAt: -1 }),
    ]);

    // Financial & Operational Metrics
    let totalGrossRevenue = 0;
    let totalAdminCommission = 0;
    let deliveredCount = 0;
    let pendingCount = 0;
    let dispatchedCount = 0;
    let cancelledCount = 0;
    const uniqueCustomerMap = new Map();

    orders.forEach((ord) => {
      totalGrossRevenue += Number(ord.totalAmount) || 0;
      totalAdminCommission += Number(ord.adminCommission) || 0;

      if (ord.status === 'Delivered') deliveredCount++;
      else if (ord.status === 'Dispatched' || ord.status === 'Out for Delivery') dispatchedCount++;
      else if (ord.status === 'Cancelled') cancelledCount++;
      else pendingCount++;

      if (ord.customerPhone) {
        if (!uniqueCustomerMap.has(ord.customerPhone)) {
          uniqueCustomerMap.set(ord.customerPhone, {
            name: ord.customer || 'Customer',
            phone: ord.customerPhone,
            totalOrders: 0,
            totalSpent: 0,
            lastOrderDate: ord.createdAt,
          });
        }
        const cData = uniqueCustomerMap.get(ord.customerPhone);
        cData.totalOrders++;
        cData.totalSpent += Number(ord.totalAmount) || 0;
      }
    });

    const vendorNetPayout = totalGrossRevenue - totalAdminCommission;

    return res.status(200).json({
      success: true,
      vendor,
      stats: {
        totalProducts: products.length,
        totalOrders: orders.length,
        deliveredCount,
        pendingCount,
        dispatchedCount,
        cancelledCount,
        totalDrivers: drivers.length,
        totalCustomers: uniqueCustomerMap.size,
        totalGrossRevenue,
        totalAdminCommission,
        vendorNetPayout,
      },
      products,
      orders,
      drivers,
      customers: Array.from(uniqueCustomerMap.values()),
    });
  } catch (error) {
    console.error('[Get Vendor 360 Detail Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// DRIVER 360° DETAILED PROFILE & ORDER TRIP TRACKING
// ==========================================
const getDriverDetail360 = async (req, res) => {
  try {
    const { id } = req.params;
    const driver = await Driver.findById(id).populate('vendorId', 'businessName ownerName contactNumber fullShopAddress');
    if (!driver) {
      return res.status(404).json({ success: false, message: 'Driver not found' });
    }

    // Find all trips assigned to this driver by phone or name or vehicleNumber
    const assignedOrders = await Order.find({
      $or: [
        { driverPhone: driver.phone },
        { vehicleNumber: driver.vehicleNumber },
        { driver: driver.name },
      ]
    }).sort({ createdAt: -1 });

    let totalTrips = assignedOrders.length;
    let completedTrips = 0;
    let activeTrips = 0;
    let totalDriverEarnings = 0;

    assignedOrders.forEach((o) => {
      const charge = Number(o.deliveryCharge) || 450;
      totalDriverEarnings += charge;
      if (o.status === 'Delivered') completedTrips++;
      else if (o.status === 'Dispatched' || o.status === 'Out for Delivery') activeTrips++;
    });

    return res.status(200).json({
      success: true,
      driver,
      vendor: driver.vendorId || { businessName: driver.vendorName || 'Not Attached' },
      stats: {
        totalTrips,
        completedTrips,
        activeTrips,
        totalDriverEarnings,
      },
      assignedOrders,
    });
  } catch (error) {
    console.error('[Get Driver 360 Detail Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// CUSTOMERS CONTROLLERS
// ==========================================
const getCustomers = async (req, res) => {
  try {
    const { search, userType, status } = req.query;
    const filter = {};

    if (status && status !== 'All') {
      filter.isActive = status === 'Active';
    }

    if (userType && userType !== 'All') {
      filter.userType = userType;
    }

    if (search && search.trim() !== '') {
      const q = search.trim();
      filter.$or = [
        { fullName: { $regex: q, $options: 'i' } },
        { mobileNumber: { $regex: q, $options: 'i' } },
        { emailAddress: { $regex: q, $options: 'i' } },
        { companyName: { $regex: q, $options: 'i' } },
        { 'savedAddresses.fullAddress': { $regex: q, $options: 'i' } },
        { 'savedAddresses.city': { $regex: q, $options: 'i' } },
      ];
    }

    const customers = await Customer.find(filter).sort({ createdAt: -1 }).lean();

    // Aggregate orders summary per customer by phone or customerId
    const phones = customers.map((c) => c.mobileNumber).filter(Boolean);
    const customerIds = customers.map((c) => c._id);

    const orders = await Order.find({
      $or: [
        { customerPhone: { $in: phones } },
        { customerId: { $in: customerIds } }
      ]
    }).select('customerPhone customerId totalAmount status createdAt').lean();

    const statsMap = {};
    orders.forEach((o) => {
      const keyPhone = o.customerPhone;
      const keyId = o.customerId ? o.customerId.toString() : null;

      const recordStats = (k) => {
        if (!k) return;
        if (!statsMap[k]) {
          statsMap[k] = { count: 0, totalSpend: 0, lastOrderDate: null };
        }
        statsMap[k].count += 1;
        statsMap[k].totalSpend += (Number(o.totalAmount) || 0);
        if (!statsMap[k].lastOrderDate || new Date(o.createdAt) > new Date(statsMap[k].lastOrderDate)) {
          statsMap[k].lastOrderDate = o.createdAt;
        }
      };

      if (keyPhone) recordStats(keyPhone);
      if (keyId) recordStats(keyId);
    });

    const enrichedCustomers = customers.map((c) => {
      const stByPhone = statsMap[c.mobileNumber];
      const stById = statsMap[c._id.toString()];
      const st = stByPhone || stById || { count: 0, totalSpend: 0, lastOrderDate: null };

      return {
        ...c,
        ordersCount: st.count,
        totalSpent: st.totalSpend,
        lastOrderDate: st.lastOrderDate,
        siteCount: (c.savedAddresses && c.savedAddresses.length) || 0,
      };
    });

    return res.status(200).json({
      success: true,
      count: enrichedCustomers.length,
      customers: enrichedCustomers,
    });
  } catch (error) {
    console.error('[Get Customers Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

const getCustomerDetail360 = async (req, res) => {
  try {
    const { id } = req.params;
    const customer = await Customer.findById(id).lean();
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    // Fetch all orders for this customer
    const orders = await Order.find({
      $or: [
        { customerId: customer._id },
        { customerPhone: customer.mobileNumber },
      ],
    }).sort({ createdAt: -1 }).lean();

    let totalSpend = 0;
    let deliveredOrders = 0;
    let pendingOrders = 0;
    let cancelledOrders = 0;

    orders.forEach((o) => {
      totalSpend += (Number(o.totalAmount) || 0);
      if (o.status === 'Delivered') deliveredOrders++;
      else if (['Pending', 'Confirmed', 'Dispatched', 'Out for Delivery'].includes(o.status)) pendingOrders++;
      else if (o.status === 'Cancelled') cancelledOrders++;
    });

    return res.status(200).json({
      success: true,
      customer,
      stats: {
        totalOrders: orders.length,
        deliveredOrders,
        pendingOrders,
        cancelledOrders,
        totalSpend,
      },
      orders,
    });
  } catch (error) {
    console.error('[Get Customer 360 Detail Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

const updateCustomerStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { isActive, fullName, emailAddress, companyName, gstNumber, userType } = req.body;

    const customer = await Customer.findById(id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    if (typeof isActive === 'boolean') customer.isActive = isActive;
    if (fullName !== undefined) customer.fullName = fullName;
    if (emailAddress !== undefined) customer.emailAddress = emailAddress;
    if (companyName !== undefined) customer.companyName = companyName;
    if (gstNumber !== undefined) customer.gstNumber = gstNumber;
    if (userType !== undefined) customer.userType = userType;

    await customer.save();

    return res.status(200).json({
      success: true,
      message: `Customer updated successfully (${customer.isActive ? 'Active' : 'Deactivated'})`,
      customer,
    });
  } catch (error) {
    console.error('[Update Customer Status Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

const deleteCustomer = async (req, res) => {
  try {
    const { id } = req.params;
    const customer = await Customer.findByIdAndDelete(id);
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }
    return res.status(200).json({ success: true, message: 'Customer removed successfully' });
  } catch (error) {
    console.error('[Delete Customer Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// ==========================================
// BULK WHOLESALE OFFERS & QUOTE REQUESTS
// ==========================================
const getAdminBulkOffers = async (req, res) => {
  try {
    await BulkOffer.seedDefaultsIfEmpty();
    const offers = await BulkOffer.find().sort({ sortOrder: 1, createdAt: -1 });
    return res.status(200).json({ success: true, count: offers.length, offers });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const createBulkOffer = async (req, res) => {
  try {
    const offer = await BulkOffer.create(req.body);
    return res.status(201).json({ success: true, message: 'Bulk offer created', offer });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

const updateBulkOffer = async (req, res) => {
  try {
    const offer = await BulkOffer.findByIdAndUpdate(req.params.id, req.body, { new: true });
    if (!offer) return res.status(404).json({ success: false, message: 'Bulk offer not found' });
    return res.status(200).json({ success: true, message: 'Bulk offer updated', offer });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

const deleteBulkOffer = async (req, res) => {
  try {
    const offer = await BulkOffer.findByIdAndDelete(req.params.id);
    if (!offer) return res.status(404).json({ success: false, message: 'Bulk offer not found' });
    return res.status(200).json({ success: true, message: 'Bulk offer deleted' });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const getAdminBulkQuotes = async (req, res) => {
  try {
    const quotes = await BulkQuoteRequest.find().sort({ createdAt: -1 });
    return res.status(200).json({ success: true, count: quotes.length, quotes });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

const updateBulkQuoteStatus = async (req, res) => {
  try {
    const { status, quotedRate, quotedTotal, adminRemarks } = req.body;
    const quote = await BulkQuoteRequest.findById(req.params.id);
    if (!quote) return res.status(404).json({ success: false, message: 'Bulk quote request not found' });

    if (status !== undefined) quote.status = status;
    if (quotedRate !== undefined) quote.quotedRate = quotedRate === '' ? null : Number(quotedRate);
    if (quotedTotal !== undefined) quote.quotedTotal = quotedTotal === '' ? null : Number(quotedTotal);
    if (adminRemarks !== undefined) quote.adminRemarks = adminRemarks;

    await quote.save();

    try {
      const cust = await Customer.findById(quote.customerId);
      if (cust && cust.fcmToken) {
        sendPushNotification({
          tokens: cust.fcmToken,
          title: `💼 Bulk Quote #${quote.quoteId} Updated`,
          body: quote.quotedRate != null
            ? `${quote.materialTitle} ke liye ₹${quote.quotedRate}/${quote.unit} ka wholesale rate bhej diya gaya hai! Status: ${quote.status}`
            : `Aapki bulk quote request (#${quote.quoteId}) ka status '${quote.status}' ho gaya hai.`,
          data: { quoteId: quote.quoteId, status: quote.status, type: 'BULK_QUOTE_UPDATED' },
        });
      }
    } catch (_) {}

    return res.status(200).json({ success: true, message: 'Bulk quote updated', quote });
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }
};

module.exports = {
  getDashboardStats,
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  getVendors,
  createVendor,
  updateVendorStatus,
  deleteVendor,
  getVendorDetail360,
  getOrders,
  createOrder,
  updateOrderStatus,
  deleteOrder,
  getRevenueCommissionStats,
  getSettings,
  updateSettings,
  getDrivers,
  createDriver,
  updateDriverStatus,
  deleteDriver,
  getDriverDetail360,
  getCustomers,
  getCustomerDetail360,
  updateCustomerStatus,
  deleteCustomer,
  getAdminBulkOffers,
  createBulkOffer,
  updateBulkOffer,
  deleteBulkOffer,
  getAdminBulkQuotes,
  updateBulkQuoteStatus,
};
