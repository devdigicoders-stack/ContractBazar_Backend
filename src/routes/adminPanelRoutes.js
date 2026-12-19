const express = require('express');
const router = express.Router();
const { protectAdmin } = require('../middleware/authMiddleware');
const {
  getDashboardStats,
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  getVendors,
  createVendor,
  updateVendorStatus,
  updateVendorBankDetails,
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
  getAdminSupportTickets,
  updateAdminSupportTicket,
  updateDriverPayoutRequest,
  getAdminAlerts,
} = require('../controllers/adminPanelController');

// All panel routes are protected with protectAdmin
router.use(protectAdmin);

// Dashboard
router.get('/dashboard-stats', getDashboardStats);

// Customers / Builders
router.get('/customers', getCustomers);
router.get('/customers/:id/detail360', getCustomerDetail360);
router.put('/customers/:id/status', updateCustomerStatus);
router.delete('/customers/:id', deleteCustomer);

// Revenue & Commissions
router.get('/revenue-commission', getRevenueCommissionStats);

// Platform Settings
router.get('/settings', getSettings);
router.put('/settings', updateSettings);

// Drivers / Delivery Agents
router.get('/drivers', getDrivers);
router.get('/drivers/:id/detail360', getDriverDetail360);
router.post('/drivers', createDriver);
router.put('/drivers/:id/status', updateDriverStatus);
router.delete('/drivers/:id', deleteDriver);

// Categories
router.get('/categories', getCategories);
router.post('/categories', createCategory);
router.put('/categories/:id', updateCategory);
router.delete('/categories/:id', deleteCategory);

// Vendors
router.get('/vendors', getVendors);
router.get('/vendors/:id/detail360', getVendorDetail360);
router.post('/vendors', createVendor);
router.put('/vendors/:id/status', updateVendorStatus);
router.put('/vendors/:id/bank-details', updateVendorBankDetails);
router.delete('/vendors/:id', deleteVendor);

// Orders
router.get('/orders', getOrders);
router.post('/orders', createOrder);
router.put('/orders/:id/status', updateOrderStatus);
router.delete('/orders/:id', deleteOrder);

// Bulk Offers & Quote Requests
router.get('/bulk-offers', getAdminBulkOffers);
router.post('/bulk-offers', createBulkOffer);
router.put('/bulk-offers/:id', updateBulkOffer);
router.delete('/bulk-offers/:id', deleteBulkOffer);
router.get('/bulk-quotes', getAdminBulkQuotes);
router.put('/bulk-quotes/:id', updateBulkQuoteStatus);

// Support Tickets (Customer & Vendor Disputes)
router.get('/tickets', getAdminSupportTickets);
router.put('/tickets/:id/status', updateAdminSupportTicket);

// Driver Payout Request Settlement
router.put('/drivers/:id/payouts/:requestId', updateDriverPayoutRequest);

// Live Admin Notification Alerts Summary
router.get('/alerts', getAdminAlerts);

module.exports = router;

