require('dotenv').config();
const connectDB = require('../config/db');
const Category = require('../models/Category');
const Vendor = require('../models/Vendor');
const Product = require('../models/Product');

const CATALOG_TEMPLATES = {
  bricks: [
    {
      name: '1st Class Red Clay Bricks (Awwal Eent)',
      brandName: 'Awadh Bhatta A1',
      qualityGrade: 'Grade A (Awwal)',
      unit: 'Piece',
      price: 8,
      discountPrice: 7,
      minOrderQuantity: 500,
      availableStock: 25000,
      stockUnit: 'Pieces',
      dimensions: '9 x 4.5 x 3 inches',
      weight: '3.2 kg/brick',
      description: 'High-strength kiln-fired Awwal red clay bricks with sharp edges and metallic ring sound, ideal for load-bearing walls.',
    },
    {
      name: '2nd Class Red Bricks (Doyam Eent)',
      brandName: 'Awadh Bhatta',
      qualityGrade: 'Grade B (Doyam)',
      unit: 'Piece',
      price: 6,
      discountPrice: 5,
      minOrderQuantity: 500,
      availableStock: 18000,
      stockUnit: 'Pieces',
      dimensions: '9 x 4.5 x 3 inches',
      weight: '3.0 kg/brick',
      description: 'Durable red clay bricks suitable for partition walls, boundary walls, and compound construction.',
    },
    {
      name: 'Fly Ash Cement Bricks (M10)',
      brandName: 'EcoBuild',
      qualityGrade: 'M10 High Strength',
      unit: 'Piece',
      price: 7,
      discountPrice: 6,
      minOrderQuantity: 500,
      availableStock: 15000,
      stockUnit: 'Pieces',
      dimensions: '230 x 110 x 75 mm',
      weight: '2.8 kg/brick',
      description: 'Uniform machine-pressed fly ash bricks requiring less mortar and plastering.',
    },
  ],
  cement: [
    {
      name: 'UltraTech OPC 53 Grade Cement (50kg)',
      brandName: 'UltraTech',
      qualityGrade: 'OPC 53 Grade',
      unit: 'Bag',
      price: 425,
      discountPrice: 405,
      minOrderQuantity: 10,
      availableStock: 600,
      stockUnit: 'Bags',
      weight: '50 kg',
      description: 'Fresh factory-batch OPC 53 grade cement for RCC slabs, columns, beams, and high-strength structural work.',
    },
    {
      name: 'ACC Gold Water Shield Cement (50kg)',
      brandName: 'ACC',
      qualityGrade: 'Waterproof PPC',
      unit: 'Bag',
      price: 415,
      discountPrice: 398,
      minOrderQuantity: 10,
      availableStock: 450,
      stockUnit: 'Bags',
      weight: '50 kg',
      description: 'Water-repellent PPC cement protecting foundations, damp areas, and exterior plaster from seepage.',
    },
    {
      name: 'Ambuja Kawach Cement (50kg)',
      brandName: 'Ambuja',
      qualityGrade: 'PPC Weather Shield',
      unit: 'Bag',
      price: 405,
      discountPrice: 388,
      minOrderQuantity: 10,
      availableStock: 500,
      stockUnit: 'Bags',
      weight: '50 kg',
      description: 'Crack-resistant high-durability cement ideal for plastering, brickwork, and residential slabs.',
    },
  ],
  moran: [
    {
      name: 'Banda Red Morang (Coarse RCC Sand)',
      brandName: 'Banda Quarry',
      qualityGrade: 'Grade A Washed',
      unit: 'Ton',
      price: 1650,
      discountPrice: 1560,
      minOrderQuantity: 2,
      availableStock: 250,
      stockUnit: 'Ton',
      description: 'Clean, silt-free coarse red Banda morang ideal for RCC slab casting, beam concrete, and heavy masonry.',
    },
    {
      name: 'Chambal Coarse Morang',
      brandName: 'Chambal Mining',
      qualityGrade: 'Standard Coarse',
      unit: 'Ton',
      price: 1520,
      discountPrice: 1440,
      minOrderQuantity: 2,
      availableStock: 200,
      stockUnit: 'Ton',
      description: 'Well-graded river morang with sharp grains for strong mortar bonding and structural concreting.',
    },
  ],
  gitti: [
    {
      name: '20mm Crushed Stone Gitti (RCC Grade)',
      brandName: 'Dalla Stone Crusher',
      qualityGrade: '20mm Angular',
      unit: 'Ton',
      price: 1350,
      discountPrice: 1280,
      minOrderQuantity: 2,
      availableStock: 300,
      stockUnit: 'Ton',
      description: 'Dust-free, angular 20mm black granite crushed aggregate for RCC roof slabs and structural concrete.',
    },
    {
      name: '10mm Fine Aggregate Gitti (Jeera)',
      brandName: 'Jhansi Aggregate',
      qualityGrade: '10mm Screened',
      unit: 'Ton',
      price: 1420,
      discountPrice: 1350,
      minOrderQuantity: 2,
      availableStock: 220,
      stockUnit: 'Ton',
      description: 'Fine 10mm screened stone chips for pillars, lintels, paver blocks, and dense concrete mixes.',
    },
    {
      name: '40mm Foundation & Road Gitti',
      brandName: 'Dalla Stone Crusher',
      qualityGrade: '40mm Heavy Base',
      unit: 'Ton',
      price: 1240,
      discountPrice: 1180,
      minOrderQuantity: 2,
      availableStock: 350,
      stockUnit: 'Ton',
      description: 'Heavy-duty 40mm crushed stone ballast for foundation soling, road base, and PCC leveling.',
    },
  ],
  sariya: [
    {
      name: '12mm TMT Sariya Fe-550D',
      brandName: 'Kamdhenu NXT',
      qualityGrade: 'Fe-550D ISI',
      unit: 'KG',
      price: 68,
      discountPrice: 64,
      minOrderQuantity: 50,
      availableStock: 5000,
      stockUnit: 'KG',
      dimensions: '12mm x 12m Bar',
      description: 'Earthquake-resistant Fe-550D TMT bar with superior rib pattern for beam and slab reinforcement.',
    },
    {
      name: '10mm TMT Sariya Fe-550',
      brandName: 'Tata Tiscon',
      qualityGrade: 'Fe-550 Super Ductile',
      unit: 'KG',
      price: 72,
      discountPrice: 69,
      minOrderQuantity: 50,
      availableStock: 4500,
      stockUnit: 'KG',
      dimensions: '10mm x 12m Bar',
      description: 'Premium corrosion-resistant 10mm TMT steel bars ideal for residential roofs and slab mesh.',
    },
    {
      name: '16mm Heavy Pillar TMT Bar',
      brandName: 'JSW Neosteel',
      qualityGrade: 'Fe-550D',
      unit: 'KG',
      price: 70,
      discountPrice: 66,
      minOrderQuantity: 50,
      availableStock: 4000,
      stockUnit: 'KG',
      dimensions: '16mm x 12m Bar',
      description: 'High-tensile 16mm structural TMT bar engineered for main columns, footings, and heavy beams.',
    },
  ],
  iron: [
    {
      name: 'MS Angle Iron (40x40x5mm)',
      brandName: 'SAIL Structural',
      qualityGrade: 'IS 2062 Mild Steel',
      unit: 'KG',
      price: 74,
      discountPrice: 70,
      minOrderQuantity: 25,
      availableStock: 3000,
      stockUnit: 'KG',
      dimensions: '40x40x5mm',
      description: 'Heavy-duty mild steel L-angle for fabrication, trusses, gates, and structural framing.',
    },
    {
      name: 'GI Binding Wire (18 Gauge)',
      brandName: 'Tata Wiron',
      qualityGrade: 'Annealed Soft GI',
      unit: 'KG',
      price: 92,
      discountPrice: 86,
      minOrderQuantity: 10,
      availableStock: 1200,
      stockUnit: 'KG',
      description: 'Flexible rust-resistant galvanized binding wire for tying TMT rebar cages securely.',
    },
    {
      name: 'MS Square Pipe (1.5 Inch Heavy)',
      brandName: 'APL Apollo',
      qualityGrade: '2.0mm Wall Thickness',
      unit: 'KG',
      price: 78,
      discountPrice: 74,
      minOrderQuantity: 20,
      availableStock: 2500,
      stockUnit: 'KG',
      dimensions: '38x38x2.0mm',
      description: 'Uniformly welded mild steel square hollow section for sheds, railings, and site frames.',
    },
  ],
  balu: [
    {
      name: 'White Fine River Sand (Plaster Balu)',
      brandName: 'Gomti River Sand',
      qualityGrade: 'Double Sieved Fine',
      unit: 'Ton',
      price: 1150,
      discountPrice: 1080,
      minOrderQuantity: 2,
      availableStock: 300,
      stockUnit: 'Ton',
      description: 'Smooth double-sieved white river sand ideal for interior and exterior wall plastering.',
    },
    {
      name: 'Yellow Masonry Sand (Chunai Balu)',
      brandName: 'Ghaghra Quarry',
      qualityGrade: 'Clean Washed',
      unit: 'Ton',
      price: 1050,
      discountPrice: 980,
      minOrderQuantity: 2,
      availableStock: 280,
      stockUnit: 'Ton',
      description: 'Clean, clay-free yellow river sand for brickwork mortar, flooring base, and general masonry.',
    },
  ],
};

async function runSeed() {
  await connectDB();

  const categories = await Category.find({ status: 'Active' }).lean();
  const vendors = await Vendor.find({ status: 'Approved' });

  if (!categories.length || !vendors.length) {
    console.log('No active categories or approved vendors found.');
    process.exit(0);
  }

  const allCategoryNames = categories.map((c) => c.name);
  const categoryImageMap = new Map(
    categories.map((c) => [c.name.trim().toLowerCase(), c.image || ''])
  );

  let insertedCount = 0;
  let skippedCount = 0;

  for (let vIdx = 0; vIdx < vendors.length; vIdx++) {
    const vendor = vendors[vIdx];

    // Ensure every registered vendor covers all active categories for complete testing
    const mergedCategories = Array.from(
      new Set([...(vendor.businessCategories || []), ...allCategoryNames])
    );
    vendor.businessCategories = mergedCategories;
    await vendor.save();

    // Small per-vendor price variation for realistic multi-vendor comparison
    const priceDeltaMultiplier = vIdx === 0 ? 1.0 : vIdx === 1 ? 0.97 : 1.03;

    for (const cat of categories) {
      const catKey = cat.name.trim().toLowerCase();
      const templates = CATALOG_TEMPLATES[catKey] || [];
      const catImage = categoryImageMap.get(catKey) || '';

      for (const tpl of templates) {
        const exists = await Product.findOne({
          vendorId: vendor._id,
          categoryName: { $regex: new RegExp(`^${cat.name}$`, 'i') },
          name: { $regex: new RegExp(`^${tpl.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        }).lean();

        if (exists) {
          skippedCount++;
          continue;
        }

        const price = Math.max(1, Math.round(tpl.price * priceDeltaMultiplier));
        const discountPrice =
          tpl.discountPrice != null
            ? Math.max(1, Math.min(price - 1, Math.round(tpl.discountPrice * priceDeltaMultiplier)))
            : null;

        await Product.create({
          vendorId: vendor._id,
          vendorName: vendor.businessName,
          name: tpl.name,
          categoryName: cat.name,
          brandName: tpl.brandName || '',
          qualityGrade: tpl.qualityGrade || '',
          unit: tpl.unit,
          price,
          discountPrice,
          minOrderQuantity: tpl.minOrderQuantity || 1,
          availableStock: tpl.availableStock || 500,
          stockUnit: tpl.stockUnit || tpl.unit,
          inStock: true,
          image: catImage,
          images: catImage ? [catImage] : [],
          description: tpl.description || '',
          dimensions: tpl.dimensions || '',
          weight: tpl.weight || '',
          freeDeliveryDistanceKm: Number(vendor.freeDeliveryKm ?? 10),
          additionalDeliveryChargePerKm: Number(vendor.perKmCharge ?? 15),
          isActive: true,
        });

        insertedCount++;
      }
    }
  }

  const totalProducts = await Product.countDocuments();
  console.log(
    JSON.stringify(
      {
        success: true,
        vendorsUpdated: vendors.length,
        categoriesCovered: allCategoryNames,
        insertedProducts: insertedCount,
        skippedExisting: skippedCount,
        totalProductsInDb: totalProducts,
      },
      null,
      2
    )
  );
  process.exit(0);
}

runSeed().catch((err) => {
  console.error('Seed Error:', err);
  process.exit(1);
});
