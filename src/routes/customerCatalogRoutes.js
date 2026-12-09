const express = require('express');
const router = express.Router();
const Category = require('../models/Category');
const Vendor = require('../models/Vendor');
const Product = require('../models/Product');
const Order = require('../models/Order');
const BulkOffer = require('../models/BulkOffer');
const SystemSettings = require('../models/SystemSettings');

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Parse "lat, lng" string or Google Maps URL into numeric { lat, lng }
function parseCoords(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const match = raw.match(/(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/);
  if (!match) return null;
  const lat = parseFloat(match[1]);
  const lng = parseFloat(match[2]);
  if (Number.isNaN(lat) || Number.isNaN(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

// Haversine formula to calculate distance in km
function calculateDistanceKm(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 10) / 10;
}

function estimateDeliveryLabel(distanceKm) {
  if (distanceKm == null) return 'Tractor / Truck Delivery';
  if (distanceKm <= 5) return '2-4 Hours • Tractor / Truck';
  if (distanceKm <= 15) return 'Same Day • Tractor / Truck';
  return 'Within 24 Hours • Heavy Truck';
}

function formatSanitizedProduct(p) {
  const isAvailable = (p.availableStock == null || p.availableStock > 0) && p.inStock !== false;
  return {
    _id: p._id,
    id: p._id,
    vendorId: p.vendorId,
    vendorName: p.vendorName,
    name: p.name,
    categoryName: p.categoryName,
    brandName: p.brandName || '',
    qualityGrade: p.qualityGrade || '',
    unit: p.unit,
    price: p.price,
    discountPrice: p.discountPrice,
    minOrderQuantity: p.minOrderQuantity || 1,
    maxOrderQuantity: p.maxOrderQuantity || null,
    inStock: isAvailable,
    isOutOfStock: !isAvailable,
    image: p.image || (Array.isArray(p.images) && p.images.length > 0 ? p.images[0] : ''),
    images: Array.isArray(p.images) ? p.images : [],
    description: p.description || '',
    dimensions: p.dimensions || '',
    weight: p.weight || '',
  };
}

// @route   GET /api/customer/catalog/categories
// @desc    Get all active construction categories configured by Admin
// @access  Public
router.get('/categories', async (req, res) => {
  try {
    const categories = await Category.find({ status: 'Active' }).sort({ createdAt: -1 });
    return res.status(200).json({
      success: true,
      count: categories.length,
      categories,
    });
  } catch (error) {
    console.error('[Get Customer Categories Error]:', error);
    return res.status(500).json({ success: false, message: error.message, categories: [] });
  }
});

// @route   GET /api/customer/catalog/vendors
// @desc    Get all active & approved vendors/bhatthas, optionally filtered by category
// @access  Public
router.get('/vendors', async (req, res) => {
  try {
    const { category, search, lat, lng } = req.query;

    const filter = {
      status: 'Approved',
      isStoreOnline: true,
    };

    if (category && category !== 'All') {
      const catRx = new RegExp(escapeRegex(category.trim()), 'i');
      filter.businessCategories = { $regex: catRx };
    }

    if (search && typeof search === 'string' && search.trim() !== '') {
      const cleanSearch = escapeRegex(search.trim());
      filter.$or = [
        { businessName: { $regex: new RegExp(cleanSearch, 'i') } },
        { fullShopAddress: { $regex: new RegExp(cleanSearch, 'i') } },
        { cityTown: { $regex: new RegExp(cleanSearch, 'i') } },
        { areaLocality: { $regex: new RegExp(cleanSearch, 'i') } },
      ];
    }

    const vendors = await Vendor.find(filter)
      .select('-password -aadhaarFrontImg -aadhaarBackImg -panCardImg -shopProofDoc')
      .sort({ createdAt: -1 });

    const customerCoords =
      lat !== undefined && lng !== undefined && !Number.isNaN(Number(lat)) && !Number.isNaN(Number(lng))
        ? { lat: Number(lat), lng: Number(lng) }
        : null;

    // Fetch delivered order counts per vendor dynamically
    const vendorIds = vendors.map((v) => v._id);
    const deliveredCountsAgg = await Order.aggregate([
      { $match: { vendorId: { $in: vendorIds }, status: 'Delivered' } },
      { $group: { _id: '$vendorId', count: { $sum: 1 } } },
    ]);
    const deliveredMap = new Map(deliveredCountsAgg.map((d) => [d._id.toString(), d.count]));

    // For each vendor, attach their active products & dynamic distance
    const vendorListWithProducts = await Promise.all(
      vendors.map(async (v) => {
        const productFilter = {
          vendorId: v._id,
          isActive: true,
        };
        if (category && category !== 'All') {
          productFilter.categoryName = { $regex: new RegExp(escapeRegex(category.trim()), 'i') };
        }

        const products = await Product.find(productFilter).sort({ inStock: -1, price: 1 });
        const vendorCoords = parseCoords(v.mapLocation);
        const distanceKm =
          customerCoords && vendorCoords
            ? calculateDistanceKm(customerCoords.lat, customerCoords.lng, vendorCoords.lat, vendorCoords.lng)
            : null;

        return {
          id: v._id,
          name: v.businessName,
          ownerName: v.ownerFullName,
          mobileNumber: v.mobileNumber,
          vendorType: v.businessType || 'Building Material Store',
          address: v.fullShopAddress,
          city: v.cityTown,
          district: v.district,
          state: v.state,
          pincode: v.pincode,
          mapLocation: v.mapLocation || '',
          distanceKm,
          estimatedDeliveryTime: estimateDeliveryLabel(distanceKm),
          rating: (Number(v.totalReviews || 0) === 0 && (!v.rating || Number(v.rating) === 0)) ? 4 : Number(v.rating),
          totalReviews: Number(v.totalReviews) || 0,
          deliveredOrdersCount: deliveredMap.get(v._id.toString()) || 0,
          businessPhotos: Array.isArray(v.businessPhotos) ? v.businessPhotos : [],
          freeDeliveryKm: v.freeDeliveryKm != null ? Number(v.freeDeliveryKm) : 5.0,
          perKmCharge: v.perKmCharge != null ? Number(v.perKmCharge) : 15.0,
          isStoreOnline: v.isStoreOnline,
          categories: v.businessCategories,
          productsCount: products.length,
          products: products.map(formatSanitizedProduct),
        };
      })
    );

    vendorListWithProducts.sort((a, b) => {
      const aHas = a.productsCount > 0 ? 0 : 1;
      const bHas = b.productsCount > 0 ? 0 : 1;
      if (aHas !== bHas) return aHas - bHas;
      if (customerCoords) {
        if (a.distanceKm == null && b.distanceKm == null) return 0;
        if (a.distanceKm == null) return 1;
        if (b.distanceKm == null) return -1;
        return a.distanceKm - b.distanceKm;
      }
      return 0;
    });

    return res.status(200).json({
      success: true,
      count: vendorListWithProducts.length,
      vendors: vendorListWithProducts,
    });
  } catch (error) {
    console.error('[Get Customer Vendors Error]:', error);
    return res.status(500).json({ success: false, message: error.message, vendors: [] });
  }
});

// @route   GET /api/customer/catalog/vendors/:id
// @desc    Get single vendor details and their complete product list
// @access  Public
router.get('/vendors/:id', async (req, res) => {
  try {
    const { lat, lng } = req.query;
    const vendor = await Vendor.findById(req.params.id)
      .select('-password -aadhaarFrontImg -aadhaarBackImg -panCardImg -shopProofDoc');

    if (!vendor) {
      return res.status(404).json({ success: false, message: 'Vendor not found' });
    }

    const [products, deliveredOrdersCount] = await Promise.all([
      Product.find({ vendorId: vendor._id, isActive: true }).sort({ inStock: -1, price: 1 }),
      Order.countDocuments({ vendorId: vendor._id, status: 'Delivered' }),
    ]);

    const customerCoords =
      lat !== undefined && lng !== undefined && !Number.isNaN(Number(lat)) && !Number.isNaN(Number(lng))
        ? { lat: Number(lat), lng: Number(lng) }
        : null;
    const vendorCoords = parseCoords(vendor.mapLocation);
    const distanceKm =
      customerCoords && vendorCoords
        ? calculateDistanceKm(customerCoords.lat, customerCoords.lng, vendorCoords.lat, vendorCoords.lng)
        : null;

    const sanitizedProducts = products.map(formatSanitizedProduct);

    return res.status(200).json({
      success: true,
      vendor: {
        id: vendor._id,
        name: vendor.businessName,
        ownerName: vendor.ownerFullName,
        mobileNumber: vendor.mobileNumber,
        vendorType: vendor.businessType || 'Building Material Store',
        address: vendor.fullShopAddress,
        city: vendor.cityTown,
        district: vendor.district,
        state: vendor.state,
        pincode: vendor.pincode,
        mapLocation: vendor.mapLocation || '',
        distanceKm,
        estimatedDeliveryTime: estimateDeliveryLabel(distanceKm),
        rating: (Number(vendor.totalReviews || 0) === 0 && (!vendor.rating || Number(vendor.rating) === 0)) ? 4 : Number(vendor.rating),
        totalReviews: Number(vendor.totalReviews) || 0,
        deliveredOrdersCount,
        businessPhotos: Array.isArray(vendor.businessPhotos) ? vendor.businessPhotos : [],
        freeDeliveryKm: vendor.freeDeliveryKm != null ? Number(vendor.freeDeliveryKm) : 5.0,
        perKmCharge: vendor.perKmCharge != null ? Number(vendor.perKmCharge) : 15.0,
        isStoreOnline: vendor.isStoreOnline,
        categories: vendor.businessCategories,
        products: sanitizedProducts,
      },
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/customer/catalog/products
// @desc    Get live products from approved & online vendors (for Home feed & global search)
// @access  Public
router.get('/products', async (req, res) => {
  try {
    const { category, search, lat, lng, limit } = req.query;
    const maxItems = Math.min(Number(limit) || 24, 60);

    const approvedVendors = await Vendor.find({ status: 'Approved', isStoreOnline: true })
      .select('_id businessName businessType fullShopAddress cityTown mobileNumber mapLocation freeDeliveryKm perKmCharge rating totalReviews');

    const vendorMap = new Map(approvedVendors.map((v) => [v._id.toString(), v]));
    const vendorIds = approvedVendors.map((v) => v._id);

    const productFilter = {
      vendorId: { $in: vendorIds },
      isActive: true,
    };

    if (category && category !== 'All') {
      productFilter.categoryName = { $regex: new RegExp(escapeRegex(category.trim()), 'i') };
    }

    if (search && typeof search === 'string' && search.trim() !== '') {
      const rx = new RegExp(escapeRegex(search.trim()), 'i');
      productFilter.$or = [
        { name: rx },
        { brandName: rx },
        { categoryName: rx },
        { description: rx },
        { vendorName: rx },
      ];
    }

    const customerCoords =
      lat !== undefined && lng !== undefined && !Number.isNaN(Number(lat)) && !Number.isNaN(Number(lng))
        ? { lat: Number(lat), lng: Number(lng) }
        : null;

    const rawProducts = await Product.find(productFilter)
      .sort({ inStock: -1, createdAt: -1 })
      .limit(maxItems);

    const items = rawProducts.map((p) => {
      const v = vendorMap.get(p.vendorId.toString());
      const vCoords = v ? parseCoords(v.mapLocation) : null;
      const distanceKm =
        customerCoords && vCoords
          ? calculateDistanceKm(customerCoords.lat, customerCoords.lng, vCoords.lat, vCoords.lng)
          : null;

      return {
        product: formatSanitizedProduct(p),
        vendor: v
          ? {
              id: v._id,
              name: v.businessName,
              vendorType: v.businessType || 'Building Material Store',
              address: v.fullShopAddress,
              city: v.cityTown,
              mobileNumber: v.mobileNumber || '',
              mapLocation: v.mapLocation || '',
              distanceKm,
              estimatedDeliveryTime: estimateDeliveryLabel(distanceKm),
              rating: (Number(v.totalReviews || 0) === 0 && (!v.rating || Number(v.rating) === 0)) ? 4 : Number(v.rating),
              totalReviews: Number(v.totalReviews) || 0,
              freeDeliveryKm: v.freeDeliveryKm != null ? Number(v.freeDeliveryKm) : 5.0,
              perKmCharge: v.perKmCharge != null ? Number(v.perKmCharge) : 15.0,
            }
          : null,
      };
    }).filter((row) => row.vendor != null);

    return res.status(200).json({
      success: true,
      count: items.length,
      items,
    });
  } catch (error) {
    console.error('[Get Customer Products Error]:', error);
    return res.status(500).json({ success: false, message: error.message, items: [] });
  }
});

// @route   POST /api/customer/catalog/products/:id/notify-me
// @desc    Customer registers for restock push notifications
// @access  Public / Optional Auth
router.post('/products/:id/notify-me', async (req, res) => {
  try {
    const { id } = req.params;
    const { phone, fcmToken, customerId } = req.body;

    const product = await Product.findById(id);
    if (!product) {
      return res.status(404).json({ success: false, message: 'Product not found' });
    }

    if (!product.stockSubscribers) product.stockSubscribers = [];

    // Avoid duplicate subscriber
    const alreadySubscribed = product.stockSubscribers.some(
      (sub) => (phone && sub.phone === phone) || (fcmToken && sub.fcmToken === fcmToken)
    );

    if (!alreadySubscribed) {
      let resolvedToken = fcmToken;
      if (!resolvedToken && phone) {
        const Customer = require('../models/Customer');
        const cust = await Customer.findOne({ mobileNumber: phone.toString().trim() });
        if (cust && cust.fcmToken) resolvedToken = cust.fcmToken;
      }

      product.stockSubscribers.push({
        customerId: customerId || null,
        phone: phone || '',
        fcmToken: resolvedToken || '',
        subscribedAt: new Date(),
      });
      await product.save();
    }

    return res.status(200).json({
      success: true,
      message: 'Aapko product restock hone par push notification bhej diya jayega!',
    });
  } catch (error) {
    console.error('[Notify Me Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
});

// @route   GET /api/customer/catalog/bulk-offers
// @desc    Get dynamic bulk wholesale offers, discounted vendor products & support contact
// @access  Public
router.get('/bulk-offers', async (req, res) => {
  try {
    const { category, search } = req.query;

    // Auto-seed starter wholesale deals once if collection is empty
    await BulkOffer.seedDefaultsIfEmpty();

    const offerFilter = { isActive: true };
    if (category && category !== 'All') {
      offerFilter.categoryName = { $regex: new RegExp(category, 'i') };
    }
    if (search && typeof search === 'string' && search.trim() !== '') {
      const rx = new RegExp(search.trim(), 'i');
      offerFilter.$or = [
        { title: rx },
        { hindiTitle: rx },
        { categoryName: rx },
        { description: rx },
      ];
    }

    const offers = await BulkOffer.find(offerFilter).sort({ sortOrder: 1, createdAt: -1 });

    // Also pull live vendor products that currently have a discountPrice lower than price
    const approvedVendors = await Vendor.find({ status: 'Approved', isStoreOnline: true })
      .select('_id businessName cityTown freeDeliveryKm');
    const vendorMap = new Map(approvedVendors.map((v) => [v._id.toString(), v]));
    const approvedIds = approvedVendors.map((v) => v._id);

    const productFilter = {
      vendorId: { $in: approvedIds },
      isActive: true,
      inStock: true,
      discountPrice: { $ne: null, $gt: 0 },
    };
    if (category && category !== 'All') {
      productFilter.categoryName = { $regex: new RegExp(category, 'i') };
    }
    if (search && typeof search === 'string' && search.trim() !== '') {
      const rx = new RegExp(search.trim(), 'i');
      productFilter.$or = [{ name: rx }, { categoryName: rx }, { vendorName: rx }];
    }

    const rawDiscounted = await Product.find(productFilter).sort({ createdAt: -1 }).limit(20);
    const discountedProducts = rawDiscounted
      .filter((p) => p.discountPrice != null && p.discountPrice < p.price)
      .map((p) => {
        const v = vendorMap.get(p.vendorId.toString());
        const savePct = Math.round(((p.price - p.discountPrice) / p.price) * 100);
        return {
          id: p._id,
          name: p.name,
          categoryName: p.categoryName,
          brandName: p.brandName,
          unit: p.unit,
          price: p.price,
          discountPrice: p.discountPrice,
          savePercent: savePct,
          minOrderQuantity: p.minOrderQuantity || 1,
          vendorId: p.vendorId,
          vendorName: v ? v.businessName : p.vendorName,
          vendorCity: v ? v.cityTown : '',
          freeDeliveryKm: v ? v.freeDeliveryKm : 5,
          description: p.description,
          image: p.image,
        };
      });

    const settings = await SystemSettings.findOne();
    const supportPhone = (settings && settings.supportPhone) || '+91 9876543210';

    return res.status(200).json({
      success: true,
      count: offers.length,
      offers,
      discountedProducts,
      supportPhone,
    });
  } catch (error) {
    console.error('[Get Customer Bulk Offers Error]:', error);
    return res.status(500).json({
      success: false,
      message: error.message,
      offers: [],
      discountedProducts: [],
    });
  }
});

module.exports = router;

