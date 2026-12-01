const mongoose = require('mongoose');

const bulkOfferSchema = new mongoose.Schema(
  {
    title: {
      type: String,
      required: [true, 'Offer title is required'],
      trim: true,
    },
    hindiTitle: {
      type: String,
      trim: true,
      default: '',
    },
    categoryName: {
      type: String,
      required: true,
      trim: true,
      default: 'General',
    },
    minQtyLabel: {
      type: String,
      required: true,
      trim: true,
    },
    minQtyValue: {
      type: Number,
      default: 1,
    },
    unit: {
      type: String,
      default: 'Units',
      trim: true,
    },
    discountLabel: {
      type: String,
      required: true,
      trim: true,
    },
    badgeText: {
      type: String,
      default: 'WHOLESALE DEAL',
      trim: true,
    },
    description: {
      type: String,
      default: '',
      trim: true,
    },
    iconType: {
      type: String,
      default: 'general', // bricks | cement | sand | steel | gitti | general
      trim: true,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    sortOrder: {
      type: Number,
      default: 0,
    },
  },
  {
    timestamps: true,
  }
);

bulkOfferSchema.statics.seedDefaultsIfEmpty = async function () {
  const existingCount = await this.countDocuments();
  if (existingCount === 0) {
    await this.insertMany([
      {
        title: 'Red Clay Bricks (लाल ईंट)',
        hindiTitle: 'भट्ठे से सीधी ट्रैक्टर-ट्रॉली डिलीवरी',
        categoryName: 'Bricks',
        minQtyLabel: 'Minimum 5,000 Pcs (2+ Trollies)',
        minQtyValue: 5000,
        unit: 'Pieces',
        discountLabel: 'Flat ₹500 Off / 1,000 pcs',
        badgeText: 'BHATTHA DIRECT',
        description: 'Direct bhattha loading (Awval 1st class) with free delivery within 15 km.',
        iconType: 'bricks',
        isActive: true,
        sortOrder: 1,
      },
      {
        title: 'UltraTech & ACC Cement',
        hindiTitle: 'कंपनी डीलर से सीधा थोक रेट',
        categoryName: 'Cement',
        minQtyLabel: 'Minimum 150 Bags (Truckload)',
        minQtyValue: 150,
        unit: 'Bags',
        discountLabel: 'Save ₹15 per bag + Free Unloading',
        badgeText: 'TRUCKLOAD DEAL',
        description: 'Authorized company dealer direct dispatch with fresh batch & lab test report.',
        iconType: 'cement',
        isActive: true,
        sortOrder: 2,
      },
      {
        title: 'Kanpur Red Morang & River Sand',
        hindiTitle: 'साफ़ और धुली हुई मौरंग / बालू',
        categoryName: 'Sand',
        minQtyLabel: 'Minimum 2 Dumper (600+ cft)',
        minQtyValue: 600,
        unit: 'CFT',
        discountLabel: '10% Wholesale Discount',
        badgeText: 'MINING STOCKYARD',
        description: 'Washed pure quality sand directly dispatched from stockyard with brass measurement.',
        iconType: 'sand',
        isActive: true,
        sortOrder: 3,
      },
      {
        title: 'Steel TMT Sariya (Tata / Jindal)',
        hindiTitle: '8mm से 25mm तक थोक सरिया',
        categoryName: 'Steel',
        minQtyLabel: 'Minimum 5 Metric Tons',
        minQtyValue: 5,
        unit: 'Metric Tons',
        discountLabel: 'Special Contractor Rate',
        badgeText: 'MILL RATE',
        description: 'Bundled sizes 8mm to 25mm with verified weighbridge (धर्मकांटा) slip.',
        iconType: 'steel',
        isActive: true,
        sortOrder: 4,
      },
    ]);
  }
};

module.exports = mongoose.model('BulkOffer', bulkOfferSchema);
