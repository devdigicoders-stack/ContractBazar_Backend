const Category = require('../models/Category');
const Vendor = require('../models/Vendor');
const Product = require('../models/Product');
const { ensureCommissionPolicySynced, isSteelOrCementText } = require('../utils/commissionHelper');

// Initial default construction categories for Contract Bazar
const defaultConstructionCategories = [
  {
    name: 'Bricks (ईंट / भट्ठा)',
    hindiName: 'ईंट',
    commissionType: 'percentage',
    commissionRate: 7,
    status: 'Active',
    units: ['Piece (नग)', '1,000 Pieces (हज़ार ईंट)', 'Trolley (ट्रॉली)', 'Truck (ट्रक)'],
    description: '1st Class Red Clay Bricks, Fly Ash Bricks, Cement Blocks for construction.',
  },
  {
    name: 'Morang (मौरंग)',
    hindiName: 'मौरंग',
    commissionType: 'percentage',
    commissionRate: 7,
    status: 'Active',
    units: ['CFT (Cubic Feet)', 'Brass (100 CFT)', 'Ton (टन)', 'Trolley (120 CFT)', 'Dumper (500 CFT)'],
    description: 'Red Coarse Morang for concrete foundation and column casting.',
  },
  {
    name: 'Sand / Balu (बालू)',
    hindiName: 'बालू',
    commissionType: 'percentage',
    commissionRate: 7,
    status: 'Active',
    units: ['CFT (Cubic Feet)', 'Brass (100 CFT)', 'Ton (टन)', 'Trolley', 'Dumper'],
    description: 'River Sand / Fine Balu for plastering and brick masonry work.',
  },
  {
    name: 'Cement (सीमेंट)',
    hindiName: 'सीमेंट',
    commissionType: 'percentage',
    commissionRate: 3,
    status: 'Active',
    units: ['Bag (50 KG बोरी)', 'Ton (20 Bags)', 'Truckload (200-400 Bags)'],
    description: 'OPC & PPC 43 / 53 Grade Cement (UltraTech, Ambuja, ACC, etc.).',
  },
  {
    name: 'Iron & Steel (सरिया / TMT)',
    hindiName: 'सरिया',
    commissionType: 'percentage',
    commissionRate: 3,
    status: 'Active',
    units: ['KG (किलोग्राम)', 'Quintal (100 KG)', 'Ton (1,000 KG)', 'Piece (12m Rod)', 'Bundle'],
    description: 'Fe 550D / Fe 500 TMT Steel Rebars (8mm, 10mm, 12mm, 16mm, 20mm, 25mm).',
  },
  {
    name: 'Gitti / Aggregate (गिट्टी)',
    hindiName: 'गिट्टी',
    commissionType: 'percentage',
    commissionRate: 7,
    status: 'Active',
    units: ['CFT (Cubic Feet)', 'Brass (100 CFT)', 'Ton (टन)', 'Dumper (500 CFT)'],
    description: '10mm, 20mm and 40mm crushed blue stone aggregate for concrete.',
  },
];

// @desc    Get all categories with active vendors count
// @route   GET /api/admin/panel/categories
// @access  Private (Admin Protected)
const getCategories = async (req, res) => {
  try {
    await ensureCommissionPolicySynced();
    const [categories, allProducts] = await Promise.all([
      Category.find().sort({ createdAt: -1 }).lean(),
      Product.find()
        .select('vendorId vendorName name categoryName brandName qualityGrade unit price discountPrice availableStock stockUnit inStock isActive image')
        .sort({ name: 1, vendorName: 1 })
        .lean(),
    ]);

    // Enhance each category with vendor count and real materials under that category
    const categoriesWithCounts = await Promise.all(
      categories.map(async (cat) => {
        const catNameLower = String(cat.name || '').trim().toLowerCase();
        const keyword = cat.name.split(' ')[0].trim();
        const keywordLower = keyword.toLowerCase();

        const vendorCount = await Vendor.countDocuments({
          businessCategories: { $regex: keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' },
        });

        const matchedProducts = allProducts.filter((p) => {
          const pCat = String(p.categoryName || '').trim().toLowerCase();
          return pCat === catNameLower || (keywordLower && pCat.split(' ')[0] === keywordLower);
        });

        const activeProductsCount = matchedProducts.filter((p) => p.isActive !== false).length;

        const materials = matchedProducts.map((p) => ({
          _id: p._id,
          name: p.name,
          vendorId: p.vendorId,
          vendorName: p.vendorName || 'Vendor',
          brandName: p.brandName || '',
          qualityGrade: p.qualityGrade || '',
          unit: p.unit || 'Unit',
          price: p.price ?? 0,
          discountPrice: p.discountPrice ?? null,
          availableStock: p.availableStock ?? 0,
          stockUnit: p.stockUnit || p.unit || '',
          inStock: p.inStock !== false,
          isActive: p.isActive !== false,
          image: p.image || '',
        }));

        return {
          ...cat,
          totalVendors: vendorCount,
          totalProducts: matchedProducts.length,
          activeProducts: activeProductsCount,
          materials,
        };
      })
    );

    return res.status(200).json({
      success: true,
      count: categoriesWithCounts.length,
      categories: categoriesWithCounts,
    });
  } catch (error) {
    console.error('[Get Categories Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Create a new Category
// @route   POST /api/admin/panel/categories
// @access  Private (Admin Protected)
const createCategory = async (req, res) => {
  try {
    const { name, commissionType, commissionRate, hindiName, status, units, description, image, icon } = req.body;

    if (!name || name.trim() === '') {
      return res.status(400).json({
        success: false,
        message: 'Category name is required (उदा. Bricks, Cement)',
      });
    }

    const syncedSettings = await ensureCommissionPolicySynced();
    const isSpecialCat = isSteelOrCementText(`${name} ${hindiName || ''}`);
    const fallbackRate = isSpecialCat
      ? Number(syncedSettings?.steelCementCommissionRate ?? 3)
      : Number(syncedSettings?.defaultCommissionRate ?? 7);
    const hasExplicitRate = commissionRate !== undefined && commissionRate !== null && commissionRate !== '' && !isNaN(commissionRate);
    const rate = hasExplicitRate ? parseFloat(commissionRate) : fallbackRate;
    if (rate < 0) {
      return res.status(400).json({
        success: false,
        message: 'Commission rate cannot be negative',
      });
    }

    const existing = await Category.findOne({
      name: { $regex: `^${name.trim()}$`, $options: 'i' },
    });

    if (existing) {
      return res.status(400).json({
        success: false,
        message: `Category "${name.trim()}" already exists!`,
      });
    }

    const newCategory = new Category({
      name: name.trim(),
      hindiName: hindiName ? hindiName.trim() : '',
      commissionType: commissionType === 'fixed' ? 'fixed' : 'percentage',
      commissionRate: rate,
      isCustomRate: hasExplicitRate && rate !== fallbackRate,
      status: status === 'Inactive' ? 'Inactive' : 'Active',
      units: Array.isArray(units) ? units : (units ? [units] : []),
      description: description ? description.trim() : '',
      image: image ? image.trim() : '',
      icon: icon ? icon.trim() : '',
    });

    await newCategory.save();

    return res.status(201).json({
      success: true,
      message: `Category "${newCategory.name}" created successfully!`,
      category: newCategory,
    });
  } catch (error) {
    console.error('[Create Category Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Update an existing Category
// @route   PUT /api/admin/panel/categories/:id
// @access  Private (Admin Protected)
const updateCategory = async (req, res) => {
  try {
    const { id } = req.params;
    const { name, commissionType, commissionRate, hindiName, status, units, description, image, icon } = req.body;

    const category = await Category.findById(id);
    if (!category) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }

    if (name && name.trim() !== '') {
      category.name = name.trim();
    }
    if (hindiName !== undefined) {
      category.hindiName = hindiName.trim();
    }
    if (commissionType) {
      category.commissionType = commissionType === 'fixed' ? 'fixed' : 'percentage';
      category.isCustomRate = true;
    }
    if (commissionRate !== undefined && !isNaN(commissionRate)) {
      const rate = parseFloat(commissionRate);
      if (rate < 0) {
        return res.status(400).json({ success: false, message: 'Commission rate cannot be negative' });
      }
      category.commissionRate = rate;
      category.isCustomRate = true;
    }
    if (status) {
      category.status = status === 'Inactive' ? 'Inactive' : 'Active';
    }
    if (units !== undefined) {
      category.units = Array.isArray(units) ? units : (units ? [units] : []);
    }
    if (description !== undefined) {
      category.description = description.trim();
    }
    if (image !== undefined) {
      category.image = image ? image.trim() : '';
    }
    if (icon !== undefined) {
      category.icon = icon ? icon.trim() : '';
    }

    await category.save();

    return res.status(200).json({
      success: true,
      message: `Category "${category.name}" updated successfully!`,
      category,
    });
  } catch (error) {
    console.error('[Update Category Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Delete a Category
// @route   DELETE /api/admin/panel/categories/:id
// @access  Private (Admin Protected)
const deleteCategory = async (req, res) => {
  try {
    const { id } = req.params;
    const category = await Category.findById(id);
    if (!category) {
      return res.status(404).json({ success: false, message: 'Category not found' });
    }

    await Category.findByIdAndDelete(id);

    return res.status(200).json({
      success: true,
      message: `Category "${category.name}" deleted successfully!`,
    });
  } catch (error) {
    console.error('[Delete Category Error]:', error);
    return res.status(500).json({ success: false, message: error.message });
  }
};

// @desc    Public Categories Route (For CustomerApp & VendorApp)
// @route   GET /api/categories
// @access  Public
const getPublicCategories = async (req, res) => {
  try {
    await ensureCommissionPolicySynced();
    const categories = await Category.find({ status: 'Active' }).sort({ createdAt: -1 }).lean();

    return res.status(200).json({
      success: true,
      count: categories.length,
      categories,
    });
  } catch (error) {
    return res.status(500).json({ success: false, message: error.message });
  }
};

module.exports = {
  getCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  getPublicCategories,
};

