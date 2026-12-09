const fs = require('fs');
const path = require('path');
const PDFDocument = require('pdfkit');
const Vendor = require('../models/Vendor');
const Customer = require('../models/Customer');
const SystemSettings = require('../models/SystemSettings');

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

const formatRs = (n) =>
  `Rs. ${Number(n || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;

/**
 * Determine GST rate & HSN code dynamically based on category/material name.
 */
function resolveGstSlab(category = '', itemText = '') {
  const txt = `${category} ${itemText}`.toLowerCase();
  if (txt.includes('cement') || txt.includes('सीमेंट')) {
    return { gstRate: 28, hsnCode: '2523' };
  }
  if (txt.includes('steel') || txt.includes('sariya') || txt.includes('iron') || txt.includes('tmt') || txt.includes('सरिया')) {
    return { gstRate: 18, hsnCode: '7214' };
  }
  if (txt.includes('paint') || txt.includes('tile') || txt.includes('marble') || txt.includes('sanitary')) {
    return { gstRate: 18, hsnCode: '6907' };
  }
  if (txt.includes('brick') || txt.includes('bhattha') || txt.includes('eent') || txt.includes('ईंट') || txt.includes('fly ash')) {
    return { gstRate: 12, hsnCode: '6904' };
  }
  if (txt.includes('sand') || txt.includes('morang') || txt.includes('balu') || txt.includes('gitti') || txt.includes('aggregate') || txt.includes('बालू') || txt.includes('मौरंग') || txt.includes('गिट्टी')) {
    return { gstRate: 5, hsnCode: '2505' };
  }
  return { gstRate: 18, hsnCode: '9988' };
}

/**
 * Convert numeric amount into Indian English Rupees words.
 */
function numberToIndianWords(amount) {
  const num = Math.round(Number(amount) || 0);
  if (num === 0) return 'Rupees Zero Only';

  const ones = [
    '', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine',
    'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen',
    'Seventeen', 'Eighteen', 'Nineteen',
  ];
  const tens = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

  const twoDigits = (n) => {
    if (n < 20) return ones[n];
    return `${tens[Math.floor(n / 10)]}${n % 10 ? ' ' + ones[n % 10] : ''}`.trim();
  };

  const threeDigits = (n) => {
    if (n < 100) return twoDigits(n);
    return `${ones[Math.floor(n / 100)]} Hundred${n % 100 ? ' ' + twoDigits(n % 100) : ''}`.trim();
  };

  let words = '';
  const crore = Math.floor(num / 10000000);
  const lakh = Math.floor((num % 10000000) / 100000);
  const thousand = Math.floor((num % 100000) / 1000);
  const rest = num % 1000;

  if (crore) words += `${twoDigits(crore)} Crore `;
  if (lakh) words += `${twoDigits(lakh)} Lakh `;
  if (thousand) words += `${twoDigits(thousand)} Thousand `;
  if (rest) words += `${threeDigits(rest)}`;

  return `Rupees ${words.trim()} Only`;
}

/**
 * Parse order.items string into structured line items with exact GST decomposition.
 * Example format from cart_screen: "10 Bag UltraTech Cement (Rs. 3800), 2 Trolley Bricks (Rs. 13000)"
 */
function parseOrderLineItems(itemsStr, materialTotal, orderCategory = '') {
  const raw = String(itemsStr || 'Construction Materials').trim();
  const parts = raw.split(/,\s*(?=[^)]*(?:\(|$))/).filter(Boolean);

  const parsed = [];
  let sumParsed = 0;

  for (const part of parts) {
    // Match optional trailing "(Rs. 1234)" or "(₹1234)"
    const priceMatch = part.match(/\((?:Rs\.?|INR|₹)\s*([\d,.]+)\)\s*$/i);
    const lineTotal = priceMatch ? Number(priceMatch[1].replace(/,/g, '')) : null;
    const labelWithoutPrice = priceMatch ? part.slice(0, priceMatch.index).trim() : part.trim();

    // Try extracting leading quantity & unit: e.g., "10 Bag UltraTech Cement"
    const qtyMatch = labelWithoutPrice.match(/^(\d+(?:\.\d+)?)\s+([A-Za-z0-9/]+)\s+(.+)$/);
    let qtyLabel = '1 Lot';
    let title = labelWithoutPrice;

    if (qtyMatch) {
      qtyLabel = `${qtyMatch[1]} ${qtyMatch[2]}`;
      title = qtyMatch[3].trim();
    }

    if (lineTotal != null && !Number.isNaN(lineTotal) && lineTotal > 0) {
      sumParsed += lineTotal;
    }

    parsed.push({
      description: title || labelWithoutPrice,
      qtyLabel,
      explicitTotal: lineTotal,
    });
  }

  // Reconcile line totals so sum ALWAYS equals materialTotal
  const itemsWithAmounts = [];
  if (parsed.length === 0) {
    parsed.push({ description: raw, qtyLabel: '1 Lot', explicitTotal: materialTotal });
    sumParsed = materialTotal;
  }

  const allHaveExplicit = parsed.every((p) => p.explicitTotal != null && p.explicitTotal > 0);

  let runningTotal = 0;
  for (let i = 0; i < parsed.length; i++) {
    const p = parsed[i];
    const isLast = i === parsed.length - 1;

    let inclusiveTotal;
    if (isLast) {
      inclusiveTotal = round2(Math.max(0, materialTotal - runningTotal));
    } else if (allHaveExplicit && sumParsed > 0) {
      inclusiveTotal = round2((p.explicitTotal / sumParsed) * materialTotal);
    } else {
      inclusiveTotal = round2(materialTotal / parsed.length);
    }
    runningTotal = round2(runningTotal + inclusiveTotal);

    const { gstRate, hsnCode } = resolveGstSlab(orderCategory, p.description);
    const taxableAmount = round2(inclusiveTotal / (1 + gstRate / 100));
    const gstAmount = round2(inclusiveTotal - taxableAmount);
    const cgstAmount = round2(gstAmount / 2);
    const sgstAmount = round2(gstAmount - cgstAmount);

    itemsWithAmounts.push({
      sn: i + 1,
      description: p.description,
      hsnCode,
      qtyLabel: p.qtyLabel,
      gstRate,
      taxableAmount,
      cgstRate: round2(gstRate / 2),
      sgstRate: round2(gstRate / 2),
      cgstAmount,
      sgstAmount,
      gstAmount,
      totalAmount: inclusiveTotal,
    });
  }

  return itemsWithAmounts;
}

/**
 * Build complete structured GST Invoice object for a given Order document.
 */
async function buildInvoiceData(order, prefetched = {}) {
  let vendor = prefetched.vendor || null;
  if (!vendor && order.vendorId) {
    vendor = await Vendor.findById(order.vendorId).select(
      'businessName ownerFullName mobileNumber emailAddress fullShopAddress cityTown district state pincode gstNumber businessType'
    );
  }
  if (!vendor && order.vendor) {
    vendor = await Vendor.findOne({ businessName: order.vendor }).select(
      'businessName ownerFullName mobileNumber emailAddress fullShopAddress cityTown district state pincode gstNumber businessType'
    );
  }

  let customer = prefetched.customer || null;
  if (!customer && order.customerId) {
    customer = await Customer.findById(order.customerId).select(
      'fullName mobileNumber emailAddress companyName gstNumber userType'
    );
  }
  if (!customer && order.customerPhone) {
    customer = await Customer.findOne({ mobileNumber: order.customerPhone }).select(
      'fullName mobileNumber emailAddress companyName gstNumber userType'
    );
  }

  const settings = prefetched.settings || (await SystemSettings.findOne());

  const grandTotal = round2(Number(order.totalAmount) || 0);
  const deliveryCharge = round2(Number(order.deliveryCharge) || 0);
  const materialTotal = round2(Math.max(0, grandTotal - deliveryCharge));

  const lineItems = parseOrderLineItems(order.items, materialTotal, order.category);

  // Sum up exact totals across line items
  let totalTaxable = round2(lineItems.reduce((s, it) => s + it.taxableAmount, 0));
  let totalCgst = round2(lineItems.reduce((s, it) => s + it.cgstAmount, 0));
  let totalSgst = round2(lineItems.reduce((s, it) => s + it.sgstAmount, 0));

  // If deliveryCharge > 0, decompose Freight/Delivery at 18% GST (SAC 9965)
  let deliveryBreakdown = null;
  if (deliveryCharge > 0) {
    const delTaxable = round2(deliveryCharge / 1.18);
    const delGst = round2(deliveryCharge - delTaxable);
    const delCgst = round2(delGst / 2);
    const delSgst = round2(delGst - delCgst);
    deliveryBreakdown = {
      description: 'Freight & Tractor/Truck Site Delivery',
      sacCode: '9965',
      gstRate: 18,
      taxableAmount: delTaxable,
      cgstAmount: delCgst,
      sgstAmount: delSgst,
      totalAmount: deliveryCharge,
    };
    totalTaxable = round2(totalTaxable + delTaxable);
    totalCgst = round2(totalCgst + delCgst);
    totalSgst = round2(totalSgst + delSgst);
  }

  const totalTax = round2(totalCgst + totalSgst);
  const isPaid =
    String(order.paymentStatus || '').toLowerCase() === 'completed' ||
    String(order.paymentStatus || '').toLowerCase() === 'paid' ||
    String(order.paymentMode || '').toLowerCase() === 'online';

  const advancePaid = round2(Number(order.advancePaid) || (isPaid ? grandTotal : 0));
  const balanceDue = round2(Math.max(0, grandTotal - advancePaid));

  const sellerGstin = (vendor && vendor.gstNumber && vendor.gstNumber.trim()) || '';
  const buyerGstin = (customer && customer.gstNumber && customer.gstNumber.trim()) || '';

  const sellerAddressParts = vendor
    ? [vendor.fullShopAddress, vendor.cityTown, vendor.district, vendor.state, vendor.pincode].filter(Boolean)
    : [];

  return {
    invoiceNumber: `INV-${order.orderId}`,
    orderId: order.orderId,
    orderMongoId: order._id,
    invoiceDate: order.createdAt || new Date(),
    deliveredAt: order.deliveredAt || null,
    orderStatus: order.status || 'Order Placed',
    category: order.category || 'Construction Material',
    paymentMode: order.paymentMode || 'COD',
    paymentStatus: isPaid ? 'Paid' : (order.paymentStatus || 'Pending'),
    isPaid,
    paymentId: order.paymentId || '',
    razorpayOrderId: order.razorpayOrderId || '',
    advancePercentage: Number(order.advancePercentage ?? 25),
    advanceAmount: round2(Number(order.advanceAmount) || Math.round((materialTotal * Number(order.advancePercentage ?? 25)) / 100)),
    advancePaymentMode: order.advancePaymentMode || (isPaid ? 'Online' : 'COD'),
    advancePaymentStatus: order.advancePaymentStatus || (advancePaid > 0 ? 'Paid' : 'Pending (COD)'),
    balancePaymentMode: order.balancePaymentMode || (isPaid ? 'Online' : 'COD'),
    advancePaid,
    balanceDue,
    seller: {
      name: (vendor && vendor.businessName) || order.vendor || 'Registered Vendor',
      ownerName: (vendor && vendor.ownerFullName) || '',
      phone: (vendor && vendor.mobileNumber) || '',
      email: (vendor && vendor.emailAddress) || '',
      address: sellerAddressParts.join(', ') || 'Registered Material Yard',
      state: (vendor && vendor.state) || 'Uttar Pradesh',
      gstin: sellerGstin,
      isGstRegistered: sellerGstin.length > 0,
    },
    buyer: {
      name: (customer && customer.fullName) || order.customer || 'Valued Customer',
      companyName: (customer && customer.companyName) || '',
      phone: (customer && customer.mobileNumber) || order.customerPhone || '',
      email: (customer && customer.emailAddress) || '',
      gstin: buyerGstin,
      isGstRegistered: buyerGstin.length > 0,
      siteAddress: order.siteAddress || 'Construction Site',
      landmark: order.deliveryLandmark || '',
    },
    items: lineItems,
    deliveryBreakdown,
    summary: {
      materialTotal,
      deliveryCharge,
      totalTaxable,
      totalCgst,
      totalSgst,
      totalTax,
      grandTotal,
      amountInWords: numberToIndianWords(grandTotal),
    },
    platform: {
      name: (settings && settings.platformName) || 'Contract Bazar',
      supportPhone: (settings && settings.supportPhone) || '+91 9876543210',
      supportEmail: (settings && settings.supportEmail) || 'support@contractbazar.com',
    },
  };
}

/**
 * Render an executive-grade A4 GST Tax Invoice PDF buffer using PDFKit.
 */
function generateInvoicePdfBuffer(inv) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({
        size: 'A4',
        margin: 36,
        info: {
          Title: `GST Tax Invoice ${inv.invoiceNumber}`,
          Author: 'Contract Bazar Marketplace',
          Subject: `Tax Invoice for Order ${inv.orderId}`,
        },
      });

      const chunks = [];
      doc.on('data', (c) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const pageWidth = 595.28;
      const left = 36;
      const right = pageWidth - 36;
      const contentWidth = right - left; // ~523.28

      // 1. TOP NAVY HEADER BANNER
      doc.rect(0, 0, pageWidth, 88).fill('#001161');
      doc.rect(0, 88, pageWidth, 4).fill('#FEBF01');

      const logoPath = path.join(__dirname, '../assets/logo.png');
      let brandTextX = left;
      if (fs.existsSync(logoPath)) {
        try {
          doc.save();
          doc.roundedRect(left, 19, 48, 48, 10).clip();
          doc.image(logoPath, left, 19, { width: 48, height: 48 });
          doc.restore();
          brandTextX = left + 58;
        } catch (_) {}
      }

      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(20).text('Contract', brandTextX, 23, { continued: true });
      doc.fillColor('#FEBF01').text('Bazar');
      doc
        .fillColor('#CBD5E1')
        .font('Helvetica')
        .fontSize(9)
        .text('Construction Material Marketplace', brandTextX, 49);

      // Right side header: TAX INVOICE + Invoice No + Status Pill
      doc.fillColor('#FEBF01').font('Helvetica-Bold').fontSize(16).text('TAX INVOICE', left, 18, {
        width: contentWidth,
        align: 'right',
      });
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(10).text(inv.invoiceNumber, left, 38, {
        width: contentWidth,
        align: 'right',
      });
      const dateStr = new Date(inv.invoiceDate).toLocaleDateString('en-IN', {
        day: '2-digit',
        month: 'short',
        year: 'numeric',
      });
      doc.fillColor('#CBD5E1').font('Helvetica').fontSize(8.5).text(`Date: ${dateStr}  |  Order #${inv.orderId}`, left, 53, {
        width: contentWidth,
        align: 'right',
      });

      // Status pill
      const pillBg = inv.isPaid ? '#10B981' : '#FEBF01';
      const pillFg = inv.isPaid ? '#FFFFFF' : '#001161';
      const pillLabel = inv.isPaid ? 'PAID' : 'PAYMENT PENDING (COD)';
      const pillW = inv.isPaid ? 52 : 128;
      doc.roundedRect(right - pillW, 67, pillW, 15, 4).fill(pillBg);
      doc.fillColor(pillFg).font('Helvetica-Bold').fontSize(7.5).text(pillLabel, right - pillW, 71, {
        width: pillW,
        align: 'center',
      });

      // 2. SELLER & BUYER TWO-COLUMN CARDS
      let y = 108;
      const colGap = 14;
      const colW = (contentWidth - colGap) / 2;

      const sellerLines = [
        { text: inv.seller.name, bold: true, size: 10.5, color: '#001161' },
        { text: inv.seller.address, bold: false, size: 8.5, color: '#334155' },
        ...(inv.seller.phone ? [{ text: `Phone: +91 ${inv.seller.phone}`, bold: false, size: 8.5, color: '#334155' }] : []),
        {
          text: inv.seller.isGstRegistered ? `GSTIN: ${inv.seller.gstin}` : 'GSTIN: Unregistered / Composition',
          bold: true,
          size: 8.5,
          color: inv.seller.isGstRegistered ? '#0072E6' : '#64748B',
        },
      ];

      const buyerLines = [
        {
          text: inv.buyer.companyName ? `${inv.buyer.companyName} (${inv.buyer.name})` : inv.buyer.name,
          bold: true,
          size: 10.5,
          color: '#001161',
        },
        { text: `Site: ${inv.buyer.siteAddress}`, bold: false, size: 8.5, color: '#334155' },
        ...(inv.buyer.phone ? [{ text: `Phone: +91 ${inv.buyer.phone}`, bold: false, size: 8.5, color: '#334155' }] : []),
        {
          text: inv.buyer.isGstRegistered ? `Buyer GSTIN: ${inv.buyer.gstin}` : 'Buyer GSTIN: Not Provided (B2C)',
          bold: true,
          size: 8.5,
          color: inv.buyer.isGstRegistered ? '#16A34A' : '#64748B',
        },
      ];

      const calcBoxHeight = (lines) => {
        let h = 28;
        for (const l of lines) {
          doc.font(l.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(l.size);
          h += doc.heightOfString(l.text, { width: colW - 20 }) + 4;
        }
        return Math.max(h + 8, 96);
      };

      const boxH = Math.max(calcBoxHeight(sellerLines), calcBoxHeight(buyerLines));

      // Draw Seller Box
      doc.roundedRect(left, y, colW, boxH, 8).fillAndStroke('#F3F6FD', '#CBD5E1');
      doc.fillColor('#0072E6').font('Helvetica-Bold').fontSize(8).text('SOLD BY (SUPPLIER / BHATTHA)', left + 10, y + 10);
      let sy = y + 24;
      for (const l of sellerLines) {
        doc.fillColor(l.color).font(l.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(l.size);
        doc.text(l.text, left + 10, sy, { width: colW - 20 });
        sy += doc.heightOfString(l.text, { width: colW - 20 }) + 4;
      }

      // Draw Buyer Box
      const buyerX = left + colW + colGap;
      doc.roundedRect(buyerX, y, colW, boxH, 8).fillAndStroke('#F8FAFC', '#CBD5E1');
      doc.fillColor('#0072E6').font('Helvetica-Bold').fontSize(8).text('BILLED & DELIVERED TO (BUYER)', buyerX + 10, y + 10);
      let by = y + 24;
      for (const l of buyerLines) {
        doc.fillColor(l.color).font(l.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(l.size);
        doc.text(l.text, buyerX + 10, by, { width: colW - 20 });
        by += doc.heightOfString(l.text, { width: colW - 20 }) + 4;
      }

      y += boxH + 18;

      // 3. MATERIAL LINE ITEMS & TAX TABLE
      const cols = [
        { key: 'sn', label: '#', w: 24, align: 'center' },
        { key: 'desc', label: 'Material Description', w: 185, align: 'left' },
        { key: 'hsn', label: 'HSN/SAC', w: 50, align: 'center' },
        { key: 'qty', label: 'Qty / Unit', w: 66, align: 'center' },
        { key: 'gst', label: 'GST %', w: 42, align: 'center' },
        { key: 'taxable', label: 'Taxable Amt', w: 76, align: 'right' },
        { key: 'total', label: 'Total', w: 80, align: 'right' },
      ];

      const drawTableHeader = (topY) => {
        doc.roundedRect(left, topY, contentWidth, 24, 5).fill('#001161');
        let cx = left;
        doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(8);
        for (const c of cols) {
          doc.text(c.label, cx + 4, topY + 8, { width: c.w - 8, align: c.align });
          cx += c.w;
        }
        return topY + 26;
      };

      y = drawTableHeader(y);

      const allRows = inv.items.map((it) => ({
        sn: `${it.sn}`,
        desc: it.description,
        hsn: it.hsnCode,
        qty: it.qtyLabel,
        gst: `${it.gstRate}%`,
        taxable: formatRs(it.taxableAmount).replace('Rs. ', ''),
        total: formatRs(it.totalAmount).replace('Rs. ', ''),
      }));

      if (inv.deliveryBreakdown) {
        allRows.push({
          sn: `${allRows.length + 1}`,
          desc: inv.deliveryBreakdown.description,
          hsn: inv.deliveryBreakdown.sacCode,
          qty: '1 Trip',
          gst: `${inv.deliveryBreakdown.gstRate}%`,
          taxable: formatRs(inv.deliveryBreakdown.taxableAmount).replace('Rs. ', ''),
          total: formatRs(inv.deliveryBreakdown.totalAmount).replace('Rs. ', ''),
        });
      }

      for (let idx = 0; idx < allRows.length; idx++) {
        const r = allRows[idx];
        doc.font('Helvetica').fontSize(8.5);
        const descH = doc.heightOfString(r.desc, { width: cols[1].w - 8 });
        const rowH = Math.max(descH + 14, 26);

        if (y + rowH > 720) {
          doc.addPage();
          y = drawTableHeader(40);
        }

        const bgColor = idx % 2 === 0 ? '#FFFFFF' : '#F8FAFC';
        doc.rect(left, y, contentWidth, rowH).fill(bgColor);
        doc
          .moveTo(left, y + rowH)
          .lineTo(right, y + rowH)
          .lineWidth(0.5)
          .strokeColor('#E2E8F0')
          .stroke();

        let cx = left;
        const vals = [r.sn, r.desc, r.hsn, r.qty, r.gst, r.taxable, r.total];
        for (let cIdx = 0; cIdx < cols.length; cIdx++) {
          const c = cols[cIdx];
          doc
            .fillColor(cIdx === 6 ? '#001161' : '#1E293B')
            .font(cIdx === 1 || cIdx === 6 ? 'Helvetica-Bold' : 'Helvetica')
            .fontSize(8.5)
            .text(vals[cIdx], cx + 4, y + 7, { width: c.w - 8, align: c.align });
          cx += c.w;
        }
        y += rowH;
      }

      y += 16;
      if (y + 165 > 790) {
        doc.addPage();
        y = 40;
      }

      // 4. PAYMENT INFO + AMOUNT IN WORDS (LEFT) & TAX SUMMARY (RIGHT)
      const leftBoxW = 252;
      const rightBoxX = left + leftBoxW + 16;
      const rightBoxW = contentWidth - leftBoxW - 16;

      // Left Info Box
      doc.roundedRect(left, y, leftBoxW, 134, 8).fillAndStroke('#F8FAFC', '#E2E8F0');
      doc.fillColor('#0072E6').font('Helvetica-Bold').fontSize(8).text('AMOUNT IN WORDS', left + 12, y + 10);
      doc.fillColor('#001161').font('Helvetica-Bold').fontSize(8.5).text(inv.summary.amountInWords, left + 12, y + 23, {
        width: leftBoxW - 24,
      });

      doc
        .moveTo(left + 12, y + 54)
        .lineTo(left + leftBoxW - 12, y + 54)
        .lineWidth(0.6)
        .strokeColor('#CBD5E1')
        .stroke();

      doc.fillColor('#475569').font('Helvetica-Bold').fontSize(8).text('PAYMENT & ORDER DETAILS', left + 12, y + 62);
      doc.font('Helvetica').fontSize(8.5).fillColor('#1E293B');
      doc.text(`Payment Mode: ${inv.paymentMode} (${inv.paymentStatus})`, left + 12, y + 76);
      doc.text(`Order Status: ${inv.orderStatus}`, left + 12, y + 90);
      if (inv.paymentId) {
        doc.text(`Txn Ref: ${inv.paymentId}`, left + 12, y + 104, { width: leftBoxW - 24, ellipsis: true });
      } else {
        doc.text(`Place of Supply: ${inv.seller.state}`, left + 12, y + 104);
      }

      // Right Tax Breakdown Box
      doc.roundedRect(rightBoxX, y, rightBoxW, 134, 8).fillAndStroke('#FFFFFF', '#CBD5E1');
      const drawSummaryRow = (label, val, rowY, isBold = false, color = '#1E293B') => {
        doc.fillColor('#64748B').font(isBold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5).text(label, rightBoxX + 12, rowY);
        doc.fillColor(color).font('Helvetica-Bold').fontSize(8.5).text(val, rightBoxX + 12, rowY, {
          width: rightBoxW - 24,
          align: 'right',
        });
      };

      drawSummaryRow('Taxable Value', formatRs(inv.summary.totalTaxable), y + 12);
      drawSummaryRow('CGST (Central Tax)', formatRs(inv.summary.totalCgst), y + 28);
      drawSummaryRow('SGST (State Tax)', formatRs(inv.summary.totalSgst), y + 44);
      drawSummaryRow('Total GST Tax', formatRs(inv.summary.totalTax), y + 60, true, '#0072E6');

      // Grand Total Navy Bar
      doc.roundedRect(rightBoxX + 8, y + 78, rightBoxW - 16, 26, 6).fill('#001161');
      doc.fillColor('#FEBF01').font('Helvetica-Bold').fontSize(9.5).text('GRAND TOTAL', rightBoxX + 16, y + 86);
      doc.fillColor('#FFFFFF').font('Helvetica-Bold').fontSize(10.5).text(formatRs(inv.summary.grandTotal), rightBoxX + 16, y + 85, {
        width: rightBoxW - 32,
        align: 'right',
      });

      drawSummaryRow(
        inv.balanceDue > 0 ? 'Balance Payable (COD)' : 'Paid Amount',
        formatRs(inv.balanceDue > 0 ? inv.balanceDue : inv.advancePaid),
        y + 112,
        true,
        inv.balanceDue > 0 ? '#D97706' : '#16A34A'
      );

      // 5. DECLARATION & FOOTER
      const footerY = Math.max(y + 154, 745);
      doc
        .moveTo(left, footerY)
        .lineTo(right, footerY)
        .lineWidth(0.8)
        .strokeColor('#CBD5E1')
        .stroke();

      doc
        .fillColor('#001161')
        .font('Helvetica-Bold')
        .fontSize(8)
        .text('DECLARATION & MARKETPLACE TERMS', left, footerY + 8);
      doc
        .fillColor('#64748B')
        .font('Helvetica')
        .fontSize(7.5)
        .text(
          '1. Goods once unloaded and verified via 4-digit Delivery OTP at site are subject to vendor return policy.\n' +
            '2. This is a computer-generated Tax Invoice issued on behalf of the supplier through ContractBazar platform; physical signature is not required.\n' +
            `3. Support: ${inv.platform.supportPhone}  |  ${inv.platform.supportEmail}`,
          left,
          footerY + 20,
          { width: contentWidth - 110, lineGap: 2 }
        );

      // Authorized Seal Box
      doc.roundedRect(right - 100, footerY + 12, 100, 42, 6).fillAndStroke('#ECF0FB', '#0092FD');
      doc.fillColor('#001161').font('Helvetica-Bold').fontSize(7.5).text('VERIFIED INVOICE', right - 96, footerY + 20, {
        width: 92,
        align: 'center',
      });
      doc.fillColor('#0072E6').font('Helvetica').fontSize(7).text('ContractBazar Billing', right - 96, footerY + 33, {
        width: 92,
        align: 'center',
      });

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

module.exports = {
  buildInvoiceData,
  generateInvoicePdfBuffer,
  resolveGstSlab,
  numberToIndianWords,
};
