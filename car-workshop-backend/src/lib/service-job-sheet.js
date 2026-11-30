/**
 * ═══════════════════════════════════════════════════════════════
 * MODULE B — Work Order Job Sheet / Service Ticket PDF Generator  (v4 – Simple)
 * ═══════════════════════════════════════════════════════════════
 *
 * Repurposed from the delivery-service "shipping label" PDF generator.
 * Same pdfkit/qrcode/bwip-js/arabic-reshaper layout engine and Arabic RTL
 * handling, but the printed fields now describe a work order / vehicle /
 * customer instead of a shipment / package / recipient:
 *   - tracking_number / barcode  -> job card + work order number
 *   - recipient (name/phone/address) -> customer (name/phone)
 *   - sender (workshop drop-off contact) -> workshop info (kept from tenant/workshop)
 *   - package weight/dimensions -> vehicle make/model/plate/VIN, reported issue
 *   - COD badge -> "pay at collection" line
 *   - tracking_token / /track/:token -> the customer status link
 *     (lib/customer-link.js, /service-status/:token)
 *
 * The scan block at the top carries a QR of the customer status link: the
 * customer opens their status page with it, and the technician app's Scan
 * page (jsQR, or BarcodeDetector) reads the token out of the same link to
 * open the job card. Next to it, the job card number in Code-128 (readable
 * by handheld scanners and BarcodeDetector) and in plain text to type in.
 * The old full-width Code-128 of the 32-character status token is gone: it
 * was too dense to scan and the browser QR reader could not read it.
 *
 * A staff print may attach order._tasks (lib/job-tasks.js): the jobs on the
 * job card then follow on their own A6 page(s), each with its technician and
 * the barcode the technician scans at the scan station (renderTaskPages).
 *
 * Clean, minimal A6 job-sheet layout inspired by simple invoice layouts.
 * Flat sections, no heavy fills or oversized text. Thin lines, small type.
 */

import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';
import bwipjs from 'bwip-js';
import https from 'https';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import arabicReshaper from 'arabic-reshaper';
import { query } from './database.js';
import { customerStatusUrl } from './customer-link.js';
import { markPointInFrame, DAMAGE_CODES, damageCodeOf } from './inspection-marks.js';
import { jobTypesOf, jobTypesFor, jobTypeLabelIn } from './intake-rules.js';
import { scanBarcodePNG } from './technician-badge.js';
const { convertArabic } = arabicReshaper;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ── Arabic font support ───────────────────────────────────────
const AMIRI_REGULAR = path.join(__dirname, '../../assets/fonts/Amiri-Regular.ttf');
const AMIRI_BOLD = path.join(__dirname, '../../assets/fonts/Amiri-Bold.ttf');

/**
 * Pioneer brand mark, used when a workshop has not uploaded its own logo.
 *
 * Without this the sheet printed the workshop name as bare text and carried no
 * branding at all. The file is cropped to the mark itself with a small even
 * margin, so `fit` produces a predictable size — the original had 21% white
 * padding top and bottom, which made any height you asked for come out a
 * third smaller than expected.
 *
 * It is the light variant (dark mark on white): the sheet prints on white
 * paper. The white-on-navy variant would lay a navy block across the header.
 *
 * Resolved from __dirname rather than the process cwd, because loadLogo()
 * resolves relative paths against wherever node happened to be started.
 */
const PIONEER_LOGO = path.join(__dirname, '../../assets/brand/pioneer-logo.png');

/** Aspect ratio of the bundled mark, so the header can reserve the right width. */
const PIONEER_LOGO_ASPECT = 518 / 300;

function hasArabic(str) {
  if (!str) return false;
  return /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/.test(str);
}

// Reshape Arabic text so glyphs connect properly in PDF
function ar(str) {
  if (!str || typeof str !== 'string') return str || '';
  return hasArabic(str) ? convertArabic(str) : str;
}

// ── helpers ────────────────────────────────────────────────────
function fetchImageBuffer(url) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    client.get(url, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return fetchImageBuffer(res.headers.location).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

async function loadLogo(logoUrl) {
  if (!logoUrl) return null;
  try {
    if (logoUrl.startsWith('http')) {
      const buf = await fetchImageBuffer(logoUrl);
      return buf && buf.length > 100 ? buf : null;
    }
    const localPath = path.resolve(logoUrl.replace(/^\//, ''));
    if (fs.existsSync(localPath)) return fs.readFileSync(localPath);
  } catch (e) { console.error('[JobSheet] Logo load failed:', e.message); }
  return null;
}

async function generateBarcodePNG(text) {
  try {
    return await bwipjs.toBuffer({
      bcid: 'code128', text, scale: 2, height: 7,
      includetext: true, textxalign: 'center', textsize: 7,
      paddingwidth: 0, paddingheight: 1,
    });
  } catch (err) { console.error('[JobSheet] Barcode error:', err.message); return null; }
}

async function generateQRPNG(data, size = 150) {
  try {
    const dataUrl = await QRCode.toDataURL(data, {
      width: size, margin: 0,
      color: { dark: '#1e293b', light: '#ffffff' },
    });
    return Buffer.from(dataUrl.split(',')[1], 'base64');
  } catch (err) { console.error('[JobSheet] QR error:', err.message); return null; }
}

// ── Default template ───────────────────────────────────────────
const DEFAULT_TEMPLATE = {
  label_size: 'A6',
  show_logo: true,
  show_barcode: true,
  show_qr: true,
  show_sender: true,
  show_recipient: true,
  show_order_info: true,
  show_cod_badge: true,
  show_instructions: true,
  show_awb: true,
  cod_badge_color: '#dc2626',
  accent_color: '#111827',
  logo_position: 'left',
};

function mergeTemplate(t) { return t ? { ...DEFAULT_TEMPLATE, ...t } : { ...DEFAULT_TEMPLATE }; }

function getLabelSize(k) {
  return ({ 'A6': [297.64, 419.53], 'A5': [419.53, 595.28], '4x6': [288, 432] })[k] || [297.64, 419.53];
}

/**
 * The routes pass a bare work_orders row (SELECT o.*), which has no vehicle
 * or job card columns — the sheet used to print no vehicle at all. Fill in
 * vehicle_make / _model / _year / _plate / _vin and job_card_number (the
 * main card) here, so every caller gets them. Values the caller already
 * set win. Never throws: a sheet without them still prints.
 */
async function withJobDetails(order) {
  const out = { ...order };
  try {
    if (order.vehicle_id && !order.vehicle_plate) {
      const [v] = await query('SELECT make, model, year, plate_number, vin FROM vehicles WHERE id = ?', [order.vehicle_id]);
      if (v) {
        out.vehicle_make ??= v.make;
        out.vehicle_model ??= v.model;
        out.vehicle_year ??= v.year;
        out.vehicle_plate = v.plate_number;
        out.vehicle_vin ??= v.vin;
      }
    }
    if (!order.job_card_number && order.id) {
      const [jc] = await query(
        `SELECT job_card_number FROM job_cards
          WHERE work_order_id = ? AND workshop_id = ? AND parent_job_card_id IS NULL
          ORDER BY status = 'cancelled', id LIMIT 1`,
        [order.id, order.workshop_id]
      );
      if (jc) out.job_card_number = jc.job_card_number;
    }
  } catch (e) {
    console.error('[JobSheet] Job details lookup failed:', e.message);
  }
  return out;
}

const humanize = v => String(v || '').replace(/_/g, ' ').trim();

// ═══════════════════════════════════════════════════════════════
// MAIN — Simple / Invoice-style layout
// ═══════════════════════════════════════════════════════════════
export async function generateServiceJobSheetPDF(res, { orders, tenant, template: templateOverride }) {
  const template = mergeTemplate(templateOverride);
  const [W, H]   = getLabelSize(template.label_size);
  const M         = 14;            // outer margin
  const CW        = W - 2 * M;     // content width
  const RIGHT     = W - M;
  const pageCount = orders.length;

  const doc = new PDFDocument({ margin: 0, size: [W, H] });
  res.setHeader('Content-Type', 'application/pdf');
  const filename = pageCount === 1
    ? `job-sheet-${orders[0].work_order_number || orders[0].id}.pdf`
    : `job-sheets-batch-${pageCount}.pdf`;
  res.setHeader('Content-Disposition', `inline; filename="${filename}"`);
  doc.pipe(res);

  // Register Arabic-capable fonts (Amiri supports Arabic + Latin)
  if (fs.existsSync(AMIRI_REGULAR)) doc.registerFont('Amiri', AMIRI_REGULAR);
  if (fs.existsSync(AMIRI_BOLD)) doc.registerFont('Amiri-Bold', AMIRI_BOLD);

  // Pre-load the logo: the workshop's own first, then the bundled Pioneer
  // mark, so a sheet is never unbranded.
  let logoBuffer = null;
  let logoAspect = null;
  if (template.show_logo) {
    logoBuffer = await loadLogo(tenant?.logo_url);
    if (!logoBuffer && tenant?.logo_url_white) {
      logoBuffer = await loadLogo(tenant.logo_url_white);
    }
    if (!logoBuffer) {
      try {
        if (fs.existsSync(PIONEER_LOGO)) {
          logoBuffer = fs.readFileSync(PIONEER_LOGO);
          logoAspect = PIONEER_LOGO_ASPECT;
        }
      } catch (e) {
        // A missing brand asset must not stop a job sheet printing.
        console.error('[JobSheet] Pioneer logo load failed:', e.message);
      }
    }
  }

  // ── Palette — monochrome / minimal ────────────────────────
  const INK       = '#111827';
  const GRAY      = '#6b7280';
  const LIGHT     = '#9ca3af';
  const LINE      = '#d1d5db';
  const WHITE     = '#ffffff';
  const CASH_COLOR = template.cod_badge_color || '#dc2626';

  // ── Helpers ─────────────────────────────────────────────────
  const hline = (y) => { doc.moveTo(M, y).lineTo(RIGHT, y).strokeColor(LINE).lineWidth(0.5).stroke(); };

  for (let idx = 0; idx < orders.length; idx++) {
    const order = await withJobDetails(orders[idx]);
    // The workshop's job type names (Settings → Categories).
    const jobTypeList = await jobTypesFor(order.workshop_id);
    if (idx > 0) doc.addPage({ margin: 0, size: [W, H] });

    doc.rect(0, 0, W, H).fill(WHITE);

    // Detect Arabic text → use Amiri font instead of Helvetica
    const _txt = [order.sender_name, order.sender_address, order.customer_name,
      order.customer_address, order.customer_area, order.customer_emirate,
      order.service_bay_name, order.special_instructions, order.description, tenant?.name].filter(Boolean).join('');
    const FR = hasArabic(_txt) ? 'Amiri' : 'Helvetica';
    const FB = hasArabic(_txt) ? 'Amiri-Bold' : 'Helvetica-Bold';

    let y = M;

    // ─────────────────────────────────────────────────────────
    // 1. HEADER — logo left, work order number right
    // ─────────────────────────────────────────────────────────
    let headerTextX = M;
    if (logoBuffer) {
      // `fit` rather than a bare height: an uploaded workshop logo can be any
      // shape, and a tall narrow one asked for by height alone would run into
      // the work order number on the right.
      const LOGO_H = 16;
      const LOGO_MAX_W = 42;
      try {
        doc.image(logoBuffer, M, y, { fit: [LOGO_MAX_W, LOGO_H], align: 'left', valign: 'top' });
      } catch (_) {}
      const drawnW = logoAspect
        ? Math.min(LOGO_MAX_W, LOGO_H * logoAspect)
        : LOGO_MAX_W;
      headerTextX = M + drawnW + 6;
    }
    doc.fillColor(INK).fontSize(7).font(FB)
       .text(ar(tenant?.name || 'Pioneer'), headerTextX, y + 5, {
         width: RIGHT - 84 - headerTextX,
         lineBreak: false,
         ellipsis: true,
       });

    // Work order number + date on right
    const createdDate = order.created_at
      ? new Date(order.created_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
      : '';
    doc.fillColor(INK).fontSize(5.5).font(FB)
       .text(order.work_order_number || '', RIGHT - 80, y, { width: 80, align: 'right' });
    if (createdDate) {
      doc.fillColor(GRAY).fontSize(5).font(FR)
         .text(createdDate, RIGHT - 80, y + 8, { width: 80, align: 'right' });
    }

    y += 20;
    hline(y);
    y += 6;

    // ─────────────────────────────────────────────────────────
    // 2. SCAN BLOCK — QR of the customer status link on the left; the job
    //    card number (Code-128 + text) and work order number on the right
    // ─────────────────────────────────────────────────────────
    const statusLink = template.show_qr ? customerStatusUrl(order) : null;
    const jcNumber = order.job_card_number || null;
    const codeValue = jcNumber || order.work_order_number;
    const showCode = template.show_barcode && !!codeValue;
    if (statusLink || showCode || jcNumber) {
      const QR = 62;
      const top = y;
      let textX = M;
      if (statusLink) {
        const qrPng = await generateQRPNG(statusLink, 240);
        if (qrPng) {
          try { doc.image(qrPng, M, top, { width: QR, height: QR }); } catch (_) {}
        }
        doc.fillColor(LIGHT).fontSize(4).font(FR)
           .text('SCAN FOR JOB STATUS', M, top + QR + 2, { width: QR, align: 'center' });
        textX = M + QR + 10;
      }
      const textW = RIGHT - textX;
      let ty = top;
      if (jcNumber) {
        doc.fillColor(GRAY).fontSize(5).font(FB).text('JOB CARD', textX, ty);
        ty += 7;
        doc.fillColor(INK).fontSize(10).font(FB).text(jcNumber, textX, ty, { width: textW, lineBreak: false, ellipsis: true });
        ty += 14;
      }
      doc.fillColor(GRAY).fontSize(5).font(FB).text('WO NO.', textX, ty);
      ty += 7;
      doc.fillColor(INK).fontSize(7).font(FB).text(order.work_order_number || '—', textX, ty, { width: textW, lineBreak: false, ellipsis: true });
      ty += 11;
      if (showCode) {
        const barcodePng = await generateBarcodePNG(codeValue);
        if (barcodePng) {
          try { doc.image(barcodePng, textX, ty, { width: Math.min(textW, 150), height: 20 }); } catch (_) {}
        }
        ty += 22;
      }
      y = Math.max(ty, statusLink ? top + QR + 8 : ty) + 3;
      hline(y);
      y += 5;
    }

    // ─────────────────────────────────────────────────────────
    // 3. WORK ORDER META — job type and kind of work
    // ─────────────────────────────────────────────────────────
    // The job types ticked at Step 4; an older job's own type and category
    // (the form's defaults, "standard" / "general maintenance", say nothing).
    const jobTypes = jobTypesOf(order).map(k => jobTypeLabelIn(jobTypeList, k));
    const metaParts = (jobTypes.length ? jobTypes
      : [order.work_order_type || order.order_type, order.service_category].filter(v => v && !['other', 'standard', 'general_maintenance'].includes(v)).map(humanize))
      .map(v => String(v).toUpperCase());
    if (metaParts.length > 0) {
      doc.fillColor(GRAY).fontSize(5).font(FR)
         .text(metaParts.join('   ·   '), M, y, { width: CW, align: 'left' });
      y += 10;
    }

    // ─────────────────────────────────────────────────────────
    // 4. WORKSHOP INFO — simple two-line (was: FROM / sender)
    // ─────────────────────────────────────────────────────────
    if (template.show_sender) {
      doc.fillColor(GRAY).fontSize(5).font(FB)
         .text('WORKSHOP', M, y);
      y += 8;
      const senderName = order.sender_name || tenant?.name || '—';
      const phone = order.sender_phone || tenant?.phone;
      const senderPhone = phone ? `  ·  ${phone}` : '';
      doc.fillColor(INK).fontSize(6).font(FB)
         .text(ar(senderName) + senderPhone, M, y, { width: CW });
      y += 8;
      const senderAddress = order.sender_address || [tenant?.address, tenant?.area, tenant?.city || tenant?.emirate].filter(Boolean).join(', ');
      if (senderAddress) {
        doc.fillColor(GRAY).fontSize(5.5).font(FR)
           .text(ar(senderAddress), M, y, { width: CW, lineBreak: false, ellipsis: true });
        y += 8;
      }
      y += 2;
      hline(y);
      y += 5;
    }

    // ─────────────────────────────────────────────────────────
    // 5. CUSTOMER — clean section, no heavy box (was: TO / recipient)
    // ─────────────────────────────────────────────────────────
    if (template.show_recipient) {
      doc.fillColor(GRAY).fontSize(5).font(FB)
         .text('CUSTOMER', M, y);
      y += 8;

      // Customer name
      const customerName = order.customer_name || '—';
      const customerNameShaped = ar(customerName);
      doc.fillColor(INK).fontSize(8.5).font(FB)
         .text(customerNameShaped, M, y, { width: CW });
      y += doc.heightOfString(customerNameShaped, { width: CW, fontSize: 8.5 }) + 2;

      // Phone
      if (order.customer_phone) {
        doc.fillColor(INK).fontSize(7).font(FR)
           .text(order.customer_phone, M, y, { width: CW });
        y += 10;
      }

      // Address
      if (order.customer_address) {
        const addrShaped = ar(order.customer_address);
        doc.fillColor(GRAY).fontSize(6).font(FR)
           .text(addrShaped, M, y, { width: CW, lineGap: 1 });
        y += doc.heightOfString(addrShaped, { width: CW, fontSize: 6 }) + 2;
      }

      // Area / Emirate
      const areaEmirate = [order.customer_area, order.customer_emirate].filter(Boolean).join(', ');
      if (areaEmirate) {
        doc.fillColor(INK).fontSize(6).font(FB)
           .text(ar(areaEmirate), M, y, { width: CW });
        y += 8;
      }

      // Service bay
      if (order.service_bay_name) {
        doc.fillColor(LIGHT).fontSize(5).font(FR)
           .text(`Bay: ${ar(order.service_bay_name)}`, M, y, { width: CW });
        y += 8;
      }

      y += 2;
      hline(y);
      y += 5;
    }

    // ─────────────────────────────────────────────────────────
    // 6. VEHICLE & REPORTED ISSUE — make/model/plate, VIN and odometer,
    //    then the customer's complaint (was: package weight/dimensions)
    // ─────────────────────────────────────────────────────────
    if (template.show_order_info) {
      const details = [];
      if (order.vehicle_make || order.vehicle_model) {
        details.push([order.vehicle_make, order.vehicle_model].filter(Boolean).join(' '));
      }
      if (order.vehicle_plate) details.push(`Plate: ${order.vehicle_plate}`);
      if (order.vehicle_year) details.push(String(order.vehicle_year));
      if (details.length > 0) {
        doc.fillColor(INK).fontSize(6.5).font(FB)
           .text(details.join('   ·   '), M, y, { width: CW });
        y += 10;
      }
      const ids = [];
      if (order.vehicle_vin) ids.push(`VIN: ${String(order.vehicle_vin).trim()}`);
      if (order.odometer_in != null) ids.push(`Odometer: ${Number(order.odometer_in).toLocaleString('en-US')} km`);
      if (ids.length > 0) {
        doc.fillColor(GRAY).fontSize(5.5).font(FR)
           .text(ids.join('   ·   '), M, y, { width: CW });
        y += 9;
      }
      const issue = String(order.description || '').replace(/\s+/g, ' ').trim();
      if (issue) {
        const issueText = issue.length > 180 ? issue.substring(0, 177) + '...' : issue;
        doc.fillColor(GRAY).fontSize(5).font(FB)
           .text('REPORTED ISSUE:', M, y, { continued: true })
           .font(FR)
           .text(` ${ar(issueText)}`, { width: CW });
        y += doc.heightOfString(`REPORTED ISSUE: ${issueText}`, { width: CW }) + 3;
      }
      if (details.length || ids.length || issue) {
        hline(y);
        y += 5;
      }
    }

    // ─────────────────────────────────────────────────────────
    // 7. PAYMENT — simple line (was: COD / PAYMENT). The amount is the job
    //    total incl. VAT (cash_amount is the old pre-VAT COD figure).
    // ─────────────────────────────────────────────────────────
    const cashDue = parseFloat(order.total_amount) > 0 ? parseFloat(order.total_amount) : parseFloat(order.cash_amount);
    if (template.show_cod_badge && order.payment_method === 'cash' && cashDue > 0) {
      const cashAmount = `${order.currency || tenant?.currency || 'AED'} ${cashDue.toFixed(2)}`;

      doc.fillColor(GRAY).fontSize(5).font(FR)
         .text('PAY AT COLLECTION', M, y);
      y += 7;

      doc.fillColor(CASH_COLOR).fontSize(9).font(FB)
         .text(`CASH  ${cashAmount}`, M, y, { width: CW });
      y += 13;
      hline(y);
      y += 6;
    } else if (order.payment_method && order.payment_method !== 'cash') {
      const pmText = order.payment_method === 'credit' ? 'BILLED TO ACCOUNT' : `PREPAID — ${humanize(order.payment_method).toUpperCase()}`;
      doc.fillColor(INK).fontSize(5.5).font(FB)
         .text(pmText, M, y, { width: CW });
      y += 10;
      hline(y);
      y += 6;
    }

    // ─────────────────────────────────────────────────────────
    // 8. SPECIAL INSTRUCTIONS — plain text
    // ─────────────────────────────────────────────────────────
    if (template.show_instructions && order.special_instructions) {
      const instrText = order.special_instructions.length > 140
        ? order.special_instructions.substring(0, 137) + '...'
        : order.special_instructions;
      doc.fillColor(GRAY).fontSize(5).font(FB)
         .text('NOTE:', M, y, { continued: true })
         .font(FR)
         .text(` ${ar(instrText)}`, { width: CW });
      y += 10;
    }

    // ─────────────────────────────────────────────────────────
    // 10. FOOTER — minimal line
    // ─────────────────────────────────────────────────────────
    const footerY = H - M - 8;
    hline(footerY);
    const ftY = footerY + 3;

    doc.fillColor(GRAY).fontSize(4.5).font(FR)
       .text(order.work_order_number || '', M, ftY);

    const footerDate = order.created_at
      ? new Date(order.created_at).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' })
      : '';
    doc.fillColor(GRAY).fontSize(4.5).font(FR)
       .text(footerDate, W / 2 - 25, ftY, { width: 50, align: 'center' });

    if (pageCount > 1) {
      doc.fillColor(INK).fontSize(5).font(FB)
         .text(`${idx + 1} / ${pageCount}`, RIGHT - 30, ftY, { width: 30, align: 'right' });
    }

    // ─────────────────────────────────────────────────────────
    // 10b. JOBS — one A6 page (or more) listing each job with its
    //      technician and its own barcode for the scan station. Only when
    //      the caller attaches order._tasks (lib/job-tasks.js tasksForSheet);
    //      the customer's copy never does.
    // ─────────────────────────────────────────────────────────
    if (Array.isArray(order._tasks) && order._tasks.length > 0) {
      await renderTaskPages(doc, order, { W, H, M });
    }

    // ─────────────────────────────────────────────────────────
    // 11. INSPECTION SHEET — extra A4 page with the 5 car-diagram views
    //     and any damage markers recorded during intake / joint inspection.
    //     Only added when the work order actually has an inspection with marks.
    // ─────────────────────────────────────────────────────────
    if (order._inspection && Array.isArray(order._inspection.marks) && order._inspection.marks.length > 0) {
      renderInspectionPage(doc, order, tenant);
    }
  }

  doc.end();
}

// ═══════════════════════════════════════════════════════════════
// JOBS PAGES — client meeting, 3 Nov 2026 (points 14, 17): each job /
// service on the job card with its service type, its technician and a
// Code-128 of its scan code (digits only, so any USB scanner types it the
// same on any keyboard layout). The technician scans it at the station to
// start the job and again to end it. Start / End lines are there to write
// the times by hand if the station is down.
// ═══════════════════════════════════════════════════════════════
async function renderTaskPages(doc, order, { W, H, M }) {
  const CW = W - 2 * M, RIGHT = W - M;
  const INK = '#111827', GRAY = '#6b7280', LINE = '#d1d5db';
  const tasks = order._tasks;
  const txt = tasks.map(t => `${t.job_name}${t.mechanic_name || ''}`).join('');
  const FR = hasArabic(txt) ? 'Amiri' : 'Helvetica';
  const FB = hasArabic(txt) ? 'Amiri-Bold' : 'Helvetica-Bold';
  const hline = y => { doc.moveTo(M, y).lineTo(RIGHT, y).strokeColor(LINE).lineWidth(0.5).stroke(); };
  const cards = new Set(tasks.map(t => t.job_card_id));
  const BLOCK = 66;
  const bottom = H - M - 12;
  const perPage = Math.max(1, Math.floor((bottom - (M + 40)) / BLOCK));
  const pages = Math.ceil(tasks.length / perPage);
  const vehicle = [order.vehicle_plate, [order.vehicle_make, order.vehicle_model].filter(Boolean).join(' ')].filter(Boolean).join('  ·  ');

  for (let p = 0; p < pages; p++) {
    doc.addPage({ margin: 0, size: [W, H] });
    doc.rect(0, 0, W, H).fill('#ffffff');
    let y = M;
    doc.fillColor(INK).fontSize(8).font('Helvetica-Bold').text('JOBS — SCAN TO START AND END', M, y, { width: CW - 90 });
    doc.fillColor(INK).fontSize(5.5).font('Helvetica-Bold').text(order.work_order_number || '', RIGHT - 90, y, { width: 90, align: 'right' });
    if (order.job_card_number) {
      doc.fillColor(GRAY).fontSize(5).font('Helvetica').text(order.job_card_number, RIGHT - 90, y + 8, { width: 90, align: 'right' });
    }
    y += 11;
    if (vehicle) doc.fillColor(GRAY).fontSize(6).font(FR).text(ar(vehicle), M, y, { width: CW - 90, lineBreak: false, ellipsis: true });
    y += 10;
    doc.fillColor(GRAY).fontSize(5).font('Helvetica')
       .text('Scan the job\'s barcode at the scan station when you start it, and again when you finish it.', M, y, { width: CW });
    y += 9;
    hline(y);
    y += 6;

    for (const [i, t] of tasks.slice(p * perPage, (p + 1) * perPage).entries()) {
      const n = p * perPage + i + 1;
      doc.fillColor(INK).fontSize(8).font(FB)
         .text(`${n}. ${ar(t.job_name)}`, M, y, { width: CW - 78, lineBreak: false, ellipsis: true });
      const type = t.service_type ? (t.service_type_label || humanize(t.service_type)) : '';
      if (type) {
        doc.fillColor(GRAY).fontSize(5.5).font('Helvetica-Bold')
           .text(type.toUpperCase(), RIGHT - 76, y + 1.5, { width: 76, align: 'right', lineBreak: false });
      }
      y += 11;
      const where = cards.size > 1 ? `   ·   Job card ${t.job_card_number}${t.job_card_title && !t.is_main ? ` (${t.job_card_title})` : ''}` : '';
      doc.fillColor(t.mechanic_name ? INK : GRAY).fontSize(6.5).font(t.mechanic_name ? FB : FR)
         .text(`Technician: ${t.mechanic_name ? ar(t.mechanic_name) : '______________ (not assigned yet)'}${where}`, M, y, { width: CW, lineBreak: false, ellipsis: true });
      y += 10;
      // Bars ~0.5 mm wide (4 dots on a 203 dpi label printer): the image is
      // stretched to a fixed size, so the digits are drawn here, not by bwip.
      try {
        const png = await scanBarcodePNG(t.scan_code, { height: 8, text: false });
        doc.image(png, M - 6, y, { width: 160, height: 26 });
      } catch (err) {
        console.error('[JobSheet] Task barcode error:', err.message);
      }
      doc.fillColor(INK).fontSize(7.5).font('Courier-Bold')
         .text(t.scan_code.replace(/(\d{2})(\d{4})(\d{4})/, '$1 $2 $3'), M - 6, y + 28, { width: 160, align: 'center', characterSpacing: 1 });
      // Hand-written fallback, right of the barcode's quiet zone.
      const fx = M + 168;
      doc.fillColor(GRAY).fontSize(5.5).font('Helvetica');
      doc.text('Start', fx, y + 6);
      doc.moveTo(fx + 18, y + 12).lineTo(RIGHT, y + 12).strokeColor(LINE).lineWidth(0.5).stroke();
      doc.text('End', fx, y + 22);
      doc.moveTo(fx + 18, y + 28).lineTo(RIGHT, y + 28).strokeColor(LINE).lineWidth(0.5).stroke();
      y += BLOCK - 21;
      hline(y);
      y += 4;
    }

    const ftY = H - M - 5;
    hline(ftY - 3);
    doc.fillColor(GRAY).fontSize(4.5).font('Helvetica').text(order.work_order_number || '', M, ftY);
    doc.fillColor(GRAY).fontSize(4.5).font('Helvetica')
       .text(`Jobs ${pages > 1 ? `${p + 1} / ${pages}` : ''}`.trim(), RIGHT - 60, ftY, { width: 60, align: 'right' });
  }
}

// ═══════════════════════════════════════════════════════════════
// INSPECTION SHEET — dedicated A4 page: header + 5 car diagrams with
// damage markers overlaid. A marker is a plain red dot; only markers placed
// before the form dropped the damage type (3 Nov 2026) carry a code, and
// only those get a legend.
// ═══════════════════════════════════════════════════════════════
const INSPECTION_DIR = path.join(__dirname, '../../assets/inspection');
const INSPECTION_VIEWS = [
  { key: 'top',   label: 'TOP / ROOF',        file: 'top-roof.png' },
  { key: 'left',  label: 'DRIVER SIDE (LEFT)',     file: 'driver-side.png' },
  { key: 'right', label: 'PASSENGER SIDE (RIGHT)', file: 'passenger-side.png' },
  { key: 'front', label: 'FRONT',             file: 'front.png' },
  { key: 'rear',  label: 'REAR',              file: 'rear.png' },
];
// Legend names (older, coded markers): DAMAGE_CODES (lib/inspection-marks.js),
// the same table as the diagram on screen. Colours match
// components/CarDamageDiagram.jsx, and so does the plain marker's red.
const DAMAGE_COLORS = {
  SH: '#6757e8', WS: '#4f87f7', OX: '#17b890', CF: '#ff8a4c',
  DS: '#ef476f', BD: '#8f62d6', RP: '#26b9d5', UD: '#f3b63f',
  PT: '#6d92ea', PC: '#9e62dc', GS: '#67bd52', GC: '#7bcf86',
  DD: '#ff825c', SS: '#6678e8', CR: '#f45f7c', WD: '#4d91e8',
  GO: '#b77947', LM: '#94a3b8',
};

function renderInspectionPage(doc, order, tenant) {
  // A4 portrait so a workshop can print it on standard paper.
  const A4W = 595.28, A4H = 841.89;
  const M = 32;
  doc.addPage({ margin: 0, size: [A4W, A4H] });
  doc.rect(0, 0, A4W, A4H).fill('#ffffff');

  const _txt = [order.customer_name, order.vehicle_make, order.vehicle_model, tenant?.name].filter(Boolean).join('');
  const FR = hasArabic(_txt) ? 'Amiri' : 'Helvetica';
  const FB = hasArabic(_txt) ? 'Amiri-Bold' : 'Helvetica-Bold';

  const insp = order._inspection || {};
  const marks = Array.isArray(insp.marks) ? insp.marks : [];
  const inspTypeLabel = insp.inspection_type === 'joint' ? 'Joint Inspection'
                      : insp.inspection_type === 'qc' ? 'QC Inspection'
                      : 'Physical Inspection';

  let y = M;

  doc.fillColor('#111827').fontSize(14).font(FB)
     .text('Vehicle Inspection Sheet', M, y);
  doc.fillColor('#6b7280').fontSize(9).font(FR)
     .text(`${inspTypeLabel}   ·   ${order.work_order_number || ''}`, M, y + 18);
  const headerDate = (insp.completed_at || order.created_at)
    ? new Date(insp.completed_at || order.created_at).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })
    : '';
  doc.fillColor('#6b7280').fontSize(9).font(FR)
     .text(headerDate, A4W - M - 120, y + 4, { width: 120, align: 'right' });
  y += 40;
  doc.moveTo(M, y).lineTo(A4W - M, y).strokeColor('#d1d5db').lineWidth(0.5).stroke();
  y += 12;

  const infoCol = (label, val, x, w) => {
    doc.fillColor('#6b7280').fontSize(7).font(FB).text(label, x, y, { width: w });
    doc.fillColor('#111827').fontSize(9.5).font(FB).text(ar(val || '—'), x, y + 10, { width: w, ellipsis: true, lineBreak: false });
  };
  const infoW = (A4W - 2 * M) / 4;
  infoCol('CUSTOMER',  insp.customer_name || order.customer_name || order.customer_full_name, M, infoW);
  infoCol('VEHICLE',   [insp.vehicle_make || order.vehicle_make, insp.vehicle_model || order.vehicle_model, insp.vehicle_year || order.vehicle_year].filter(Boolean).join(' '), M + infoW, infoW);
  infoCol('PLATE',     insp.plate_number || order.vehicle_plate, M + infoW * 2, infoW);
  infoCol('ODOMETER',  insp.odometer ? `${Number(insp.odometer).toLocaleString()} km` : '', M + infoW * 3, infoW);
  y += 30;

  // 5 views in a 3-column x 2-row grid.
  const cols = 3, gap = 10;
  const cellW = (A4W - 2 * M - (cols - 1) * gap) / cols;
  const cellH = cellW * 0.75;
  for (let i = 0; i < INSPECTION_VIEWS.length; i++) {
    const view = INSPECTION_VIEWS[i];
    const r = Math.floor(i / cols), c = i % cols;
    const x = M + c * (cellW + gap);
    const cy = y + r * (cellH + 32);
    doc.rect(x, cy, cellW, cellH).strokeColor('#e5e7eb').lineWidth(0.5).stroke();
    const imgPath = path.join(INSPECTION_DIR, view.file);
    if (fs.existsSync(imgPath)) {
      try {
        // fit inside cell with a 4pt inner margin
        doc.image(imgPath, x + 4, cy + 4, { fit: [cellW - 8, cellH - 8], align: 'center', valign: 'center' });
      } catch (_) {}
    }
    // Overlay marks for this view. The frame is the one doc.image fits the
    // picture into: a picture mark (coord 'img') lands on its spot of the
    // car, as on the form; an older mark sits against the frame, as before.
    const viewMarks = marks.filter(m => m.view === view.key);
    for (const m of viewMarks) {
      if (typeof m.x !== 'number' || typeof m.y !== 'number') continue;
      const { x: mx, y: my } = markPointInFrame(m, { x: x + 4, y: cy + 4, w: cellW - 8, h: cellH - 8 });
      const code = damageCodeOf(m);
      if (code) {
        doc.circle(mx, my, 5).fill(DAMAGE_COLORS[code] || '#dc2626');
        doc.fillColor('#ffffff').fontSize(6).font(FB)
           .text(code, mx - 6, my - 3, { width: 12, align: 'center', lineBreak: false });
      } else {
        // A plain marker: a red dot with a white ring, as on screen.
        doc.circle(mx, my, 4).lineWidth(1.2).fillAndStroke('#dc2626', '#ffffff');
      }
    }
    doc.fillColor('#6b7280').fontSize(7).font(FB)
       .text(view.label, x, cy + cellH + 4, { width: cellW, align: 'center' });
    doc.fillColor('#9ca3af').fontSize(6.5).font(FR)
       .text(`${viewMarks.length} mark${viewMarks.length === 1 ? '' : 's'}`, x, cy + cellH + 15, { width: cellW, align: 'center' });
  }
  y += Math.ceil(INSPECTION_VIEWS.length / cols) * (cellH + 32) + 8;

  // Legend of the codes actually used (older markers), so the printed page is
  // self-contained. Plain markers need none: a dot is damage at that spot.
  const usedCodes = [...new Set(marks.map(damageCodeOf).filter(Boolean))];
  if (usedCodes.length > 0) {
    doc.moveTo(M, y).lineTo(A4W - M, y).strokeColor('#d1d5db').lineWidth(0.5).stroke();
    y += 8;
    doc.fillColor('#6b7280').fontSize(8).font(FB).text('LEGEND', M, y);
    y += 12;
    const chipW = (A4W - 2 * M) / 4;
    usedCodes.forEach((code, i) => {
      const cx = M + (i % 4) * chipW;
      const cy = y + Math.floor(i / 4) * 18;
      doc.circle(cx + 6, cy + 5, 4).fill(DAMAGE_COLORS[code] || '#dc2626');
      doc.fillColor('#111827').fontSize(8.5).font(FB).text(code, cx + 14, cy + 1, { width: 22, lineBreak: false });
      doc.fillColor('#4b5563').fontSize(8).font(FR).text(DAMAGE_CODES[code], cx + 36, cy + 1, { width: chipW - 40, lineBreak: false });
    });
    y += Math.ceil(usedCodes.length / 4) * 18 + 4;
  }

  // Notes + signature line at the bottom of the page.
  if (insp.notes) {
    y += 8;
    doc.fillColor('#6b7280').fontSize(8).font(FB).text('NOTES', M, y);
    y += 10;
    doc.fillColor('#111827').fontSize(9).font(FR).text(ar(insp.notes), M, y, { width: A4W - 2 * M });
  }
  const sigY = A4H - 60;
  doc.moveTo(M, sigY).lineTo(M + 200, sigY).strokeColor('#111827').lineWidth(0.6).stroke();
  doc.fillColor('#6b7280').fontSize(7).font(FR).text('Customer signature', M, sigY + 4);
  doc.moveTo(A4W - M - 200, sigY).lineTo(A4W - M, sigY).strokeColor('#111827').lineWidth(0.6).stroke();
  doc.fillColor('#6b7280').fontSize(7).font(FR).text('Inspector signature', A4W - M - 200, sigY + 4);
}
