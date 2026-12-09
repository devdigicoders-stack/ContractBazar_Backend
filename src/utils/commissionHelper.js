const Category = require('../models/Category');
const SystemSettings = require('../models/SystemSettings');

const STEEL_CEMENT_REGEX =
  /(sariya|saria|steel|tmt|\biron\b|rebar|ms\s*flat|ms\s*bar|loha|cement|सरिया|सीमेंट|लोहा|स्टील)/i;

let _policySyncPromise = null;

function isSteelOrCementText(text) {
  if (!text) return false;
  return STEEL_CEMENT_REGEX.test(String(text));
}

async function ensureCommissionPolicySynced() {
  if (_policySyncPromise) return _policySyncPromise;

  _policySyncPromise = (async () => {
    try {
      let settings = await SystemSettings.findOne();
      if (!settings) {
        settings = await SystemSettings.create({
          defaultCommissionType: 'Percentage',
          defaultCommissionRate: 7,
          steelCementCommissionRate: 3,
          commissionPolicySynced: true,
        });
      }

      if (!settings.commissionPolicySynced) {
        settings.steelCementCommissionRate = 3;
        settings.defaultCommissionRate = 7;
        settings.defaultCommissionType = 'Percentage';
        settings.commissionPolicySynced = true;
        await settings.save();

        const categories = await Category.find();
        for (const cat of categories) {
          if (cat.isCustomRate) continue;
          const isSpecial = isSteelOrCementText(`${cat.name || ''} ${cat.hindiName || ''}`);
          cat.commissionType = 'percentage';
          cat.commissionRate = isSpecial ? 3 : 7;
          await cat.save();
        }
      }

      return settings;
    } catch (err) {
      console.warn('[Commission Policy Sync Warning]:', err.message);
      return null;
    } finally {
      _policySyncPromise = null;
    }
  })();

  return _policySyncPromise;
}

async function syncDefaultCategoryRates({ steelCementRate, defaultRate }) {
  try {
    const categories = await Category.find();
    for (const cat of categories) {
      if (cat.isCustomRate) continue;
      const isSpecial = isSteelOrCementText(`${cat.name || ''} ${cat.hindiName || ''}`);
      cat.commissionType = 'percentage';
      cat.commissionRate = isSpecial ? Number(steelCementRate) : Number(defaultRate);
      await cat.save();
    }
  } catch (err) {
    console.warn('[Sync Default Category Rates Warning]:', err.message);
  }
}

function getVendorCustomCommission(vendorDoc, keys = []) {
  if (!vendorDoc || !vendorDoc.customCommissions) return null;
  const cc = vendorDoc.customCommissions;
  const entries =
    typeof cc.entries === 'function'
      ? Array.from(cc.entries())
      : Object.entries(cc);

  for (const key of keys) {
    if (!key) continue;
    const keyStr = String(key).trim().toLowerCase();
    for (const [k, v] of entries) {
      if (String(k).trim().toLowerCase() === keyStr && v != null && Number(v) >= 0) {
        return Number(v);
      }
    }
  }
  return null;
}

async function calculateOrderCommission({
  cartItems = [],
  category = '',
  itemsText = '',
  materialAmount = 0,
  totalAmount = 0,
  deliveryCharge = 0,
  vendorDoc = null,
  settings: providedSettings = null,
  categories: providedCategories = null,
}) {
  const syncedSettings = providedSettings || (await ensureCommissionPolicySynced()) || {};
  const steelCementRate = Number(syncedSettings.steelCementCommissionRate ?? 3);
  const otherMaterialsRate = Number(syncedSettings.defaultCommissionRate ?? 7);
  const defaultType = String(syncedSettings.defaultCommissionType || 'Percentage').toLowerCase();

  const categories = providedCategories || (await Category.find().lean());

  const findCategoryDoc = (rawCat) => {
    if (!rawCat) return null;
    const trimmed = String(rawCat).trim();
    if (!trimmed) return null;
    const isId = /^[a-f0-9]{24}$/i.test(trimmed);
    if (isId) {
      const byId = categories.find((c) => String(c._id) === trimmed);
      if (byId) return byId;
    }
    const lower = trimmed.toLowerCase();
    return (
      categories.find(
        (c) =>
          String(c.name || '').trim().toLowerCase() === lower ||
          String(c.hindiName || '').trim().toLowerCase() === lower
      ) || null
    );
  };

  const resolveLineRule = (rawCat, itemText = '') => {
    const catDoc = findCategoryDoc(rawCat);
    const customRate = getVendorCustomCommission(vendorDoc, [
      catDoc?.name,
      catDoc?._id ? String(catDoc._id) : '',
      rawCat,
    ]);
    if (customRate != null) {
      return { type: 'percentage', rate: customRate };
    }

    if (catDoc && catDoc.isCustomRate === true && catDoc.commissionRate != null) {
      return {
        type: catDoc.commissionType === 'fixed' ? 'fixed' : 'percentage',
        rate: Number(catDoc.commissionRate),
      };
    }

    const combinedText = `${rawCat || ''} ${catDoc?.name || ''} ${catDoc?.hindiName || ''} ${itemText || ''}`;
    if (isSteelOrCementText(combinedText)) {
      return { type: 'percentage', rate: steelCementRate };
    }

    if (catDoc && catDoc.commissionRate != null && catDoc.commissionType === 'fixed') {
      return { type: 'fixed', rate: Number(catDoc.commissionRate) };
    }

    return {
      type: defaultType === 'fixed' || defaultType === 'flat' ? 'fixed' : 'percentage',
      rate: otherMaterialsRate,
    };
  };

  const parsedTotal = Number(totalAmount) || 0;
  const parsedDelivery = Number(deliveryCharge) || 0;
  const parsedMat = Number(materialAmount);
  const baseAmount =
    Number.isFinite(parsedMat) && parsedMat > 0
      ? parsedMat
      : Math.max(0, parsedTotal - parsedDelivery) || parsedTotal;

  if (Array.isArray(cartItems) && cartItems.length > 0) {
    const lineTotals = cartItems.map((ci) =>
      Math.max(0, (Number(ci.price) || 0) * (Number(ci.quantity) || 1))
    );
    const cartSubtotal = lineTotals.reduce((acc, v) => acc + v, 0);

    let totalComm = 0;
    cartItems.forEach((ci, idx) => {
      const rule = resolveLineRule(ci.categoryName || category, `${ci.name || ''} ${itemsText || ''}`);
      const qty = Math.max(1, Number(ci.quantity) || 1);
      const lineShare =
        cartSubtotal > 0
          ? (lineTotals[idx] / cartSubtotal) * baseAmount
          : baseAmount / cartItems.length;

      if (rule.type === 'fixed') {
        totalComm += rule.rate * qty;
      } else {
        totalComm += (lineShare * rule.rate) / 100;
      }
    });

    return Math.round(totalComm);
  }

  const rule = resolveLineRule(category, itemsText);
  if (rule.type === 'fixed') {
    return Math.round(rule.rate);
  }
  return Math.round((baseAmount * rule.rate) / 100);
}

module.exports = {
  isSteelOrCementText,
  ensureCommissionPolicySynced,
  syncDefaultCategoryRates,
  calculateOrderCommission,
};
