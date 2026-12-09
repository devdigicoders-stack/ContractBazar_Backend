const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const path = require('path');

// Load environment variables
dotenv.config({ path: path.join(__dirname, '../.env') });

// Connect to Database
const connectDB = require('./config/db');
const { ensureCommissionPolicySynced } = require('./utils/commissionHelper');
const VendorModelForRatingSync = require('./models/Vendor');
connectDB().then(() => {
  ensureCommissionPolicySynced().catch(() => {});
  VendorModelForRatingSync.updateMany(
    { totalReviews: 0, $or: [{ rating: { $exists: false } }, { rating: null }, { rating: 0 }] },
    { $set: { rating: 4 } }
  ).catch(() => {});
});

const app = express();

// Middlewares
app.use(cors({
  origin: '*', // Allow frontend development port & mobile apps
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

const MIME_BY_EXT = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.pdf': 'application/pdf',
};

const detectUploadMimeType = (filePathOrUrl, storedMime, buffer) => {
  const cleanPath = String(filePathOrUrl || '').split('?')[0];
  const ext = path.extname(cleanPath).toLowerCase();
  if (MIME_BY_EXT[ext]) {
    if (!storedMime || storedMime === 'application/octet-stream') {
      return MIME_BY_EXT[ext];
    }
    return storedMime;
  }
  if (storedMime && storedMime !== 'application/octet-stream') {
    return storedMime;
  }
  if (Buffer.isBuffer(buffer) && buffer.length >= 4) {
    if (buffer[0] === 0x25 && buffer[1] === 0x50 && buffer[2] === 0x44 && buffer[3] === 0x46) {
      return 'application/pdf';
    }
    if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) {
      return 'image/png';
    }
    if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
      return 'image/jpeg';
    }
    if (buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.length >= 12 && buffer.toString('ascii', 8, 12) === 'WEBP') {
      return 'image/webp';
    }
  }
  return 'image/jpeg';
};

// Serve uploaded media files publicly (App-wise & Category-wise) inline for viewing
app.use('/uploads', (req, res, next) => {
  const disposition = req.query.download === '1' ? 'attachment' : 'inline';
  res.setHeader('Content-Disposition', disposition);
  next();
});

// 1. First check local disk:
app.use(
  '/uploads',
  express.static(path.join(__dirname, '../uploads'), {
    setHeaders: (res, filePath) => {
      const ext = path.extname(filePath).toLowerCase();
      if (MIME_BY_EXT[ext]) {
        res.setHeader('Content-Type', MIME_BY_EXT[ext]);
      }
      res.setHeader('Cache-Control', 'public, max-age=31536000');
    },
  })
);

// 2. If not on local disk (e.g. after Render restart/container redeploy), fallback to MongoDB Atlas MediaFile:
const MediaFile = require('./models/MediaFile');
app.get(/^\/uploads\/(.+)/, async (req, res, next) => {
  try {
    const requestUrl = req.originalUrl.split('?')[0];
    const media = await MediaFile.findOne({ url: requestUrl });
    if (media && media.data) {
      const contentType = detectUploadMimeType(
        media.filename || requestUrl,
        media.mimetype,
        media.data
      );
      res.setHeader('Content-Type', contentType);
      res.setHeader('Content-Disposition', req.query.download === '1' ? 'attachment' : 'inline');
      res.setHeader('Cache-Control', 'public, max-age=31536000');
      return res.send(media.data);
    }
    return next();
  } catch (err) {
    console.error('[MediaFile Stream Error]:', err);
    return next();
  }
});

// Health Check Route
app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'OK',
    service: 'Contract Bazar Backend API',
    time: new Date().toISOString(),
  });
});

// Public Category Route (For CustomerApp & VendorApp)
const { getPublicCategories } = require('./controllers/categoryController');
app.get('/api/categories', getPublicCategories);

// File Upload Routes (Vendor Documents, KYC, Product Images)
app.use('/api/upload', require('./routes/uploadRoutes'));

// Vendor Authentication & Registration Routes
app.use('/api/vendor/auth', require('./routes/vendorAuthRoutes'));

// Customer Authentication & Onboarding Routes
app.use('/api/customer/auth', require('./routes/customerAuthRoutes'));

// Customer Orders & Address Routes (Strictly Customer Isolated)
app.use('/api/customer/orders', require('./routes/customerOrderRoutes'));

// Customer Public Catalog & Vendor Browsing Routes
app.use('/api/customer/catalog', require('./routes/customerCatalogRoutes'));

// Vendor Specific Order Management (Incoming, Accept, Dispatch, Delivered - strictly vendor isolated)
app.use('/api/vendor/orders', require('./routes/vendorOrderRoutes'));

// Vendor Catalog & Rates Management (strictly vendor isolated)
app.use('/api/vendor/products', require('./routes/vendorProductRoutes'));

// Vendor Fleet & Driver Management (strictly vendor isolated)
app.use('/api/vendor/drivers', require('./routes/vendorDriverRoutes'));

// Vendor Store Settings & Delivery Policy Management
app.use('/api/vendor/settings', require('./routes/vendorSettingsRoutes'));

// Delivery App Authentication & Order Dispatch Routes
app.use('/api/delivery/auth', require('./routes/deliveryAuthRoutes'));
app.use('/api/delivery', require('./routes/deliveryAuthRoutes'));

// Admin Routes
app.use('/api/admin/auth', require('./routes/adminAuthRoutes'));
app.use('/api/admin/panel', require('./routes/adminPanelRoutes'));

// Test FCM Push Notification Endpoint (App-wise testing)
const { sendPushNotification } = require('./services/notificationService');
const Customer = require('./models/Customer');
const Vendor = require('./models/Vendor');
const Driver = require('./models/Driver');

app.post('/api/test/fcm', async (req, res) => {
  try {
    const { appType, token, phone, title, body, data } = req.body;
    let targetTokens = [];

    if (token) {
      targetTokens = [token];
    } else if (phone && appType) {
      if (appType === 'customer') {
        const cleanPhone = String(phone).trim().slice(-10);
        const user = await Customer.findOne({
          $or: [{ mobileNumber: cleanPhone }, { phone: cleanPhone }]
        });
        if (user && user.fcmToken) targetTokens.push(user.fcmToken);
      } else if (appType === 'vendor') {
        const cleanPhone = String(phone).trim().slice(-10);
        const user = await Vendor.findOne({
          $or: [{ mobileNumber: cleanPhone }, { mobileNumber: String(phone) }]
        });
        if (user && user.fcmToken) targetTokens.push(user.fcmToken);
      } else if (appType === 'delivery') {
        const cleanPhone = String(phone).trim().slice(-10);
        const user = await Driver.findOne({
          $or: [{ phone: cleanPhone }, { phone: String(phone) }]
        });
        if (user && user.fcmToken) targetTokens.push(user.fcmToken);
      }
    }

    if (targetTokens.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'No FCM token found. Provide "token" directly, or valid "phone" and "appType" (customer | vendor | delivery) where user has registered a token.',
      });
    }

    const defaultTitle = title || `🔔 Test Notification for ${appType || 'App'}`;
    const defaultBody = body || `Ye test notification Contract Bazar backend se bheja gaya hai (${new Date().toLocaleTimeString()})`;

    const result = await sendPushNotification({
      tokens: targetTokens,
      title: defaultTitle,
      body: defaultBody,
      data: data || { type: 'TEST', appType: appType || 'all' },
    });

    return res.status(200).json({
      success: true,
      message: 'FCM push sent successfully',
      appType,
      targetTokensCount: targetTokens.length,
      result,
    });
  } catch (error) {
    return res.status(500).json({ success: false, error: error.message });
  }
});

// 404 Route Handler
app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: `Route ${req.originalUrl} not found`,
  });
});

// Global Error Handler
app.use((err, req, res, next) => {
  console.error('[Unhandled Error]:', err);
  res.status(500).json({
    success: false,
    message: 'Internal Server Error',
    error: err.message,
  });
});

const PORT = process.env.PORT || 5000;

app.listen(PORT, '0.0.0.0', () => {
  console.log(`===============================================`);
  console.log(`🚀 Contract Bazar Backend Server Running on 0.0.0.0:${PORT}!`);
  console.log(`📡 URL: http://localhost:${PORT}`);
  console.log(`🛡️  Admin Auth: http://localhost:${PORT}/api/admin/auth/login`);
  console.log(`===============================================`);
});

module.exports = app;

