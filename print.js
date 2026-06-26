/**
 * print.js
 * ----------------------------------------------------------------------
 * Receipt rendering + printing for 58mm/80mm thermal printers.
 *
 * Three printing paths, tried in this priority order:
 *   1. Web Bluetooth — if a printer was paired via the Settings sheet,
 *      send raw ESC/POS bytes over a known SPP-style GATT characteristic
 *      (most cheap thermal printers expose a single writable characteristic).
 *   2. WebUSB — if a printer was paired via the Settings sheet, write raw
 *      ESC/POS bytes to the device's OUT endpoint.
 *   3. Browser print() — fallback. Renders an HTML receipt styled to the
 *      configured paper width and calls window.print().
 *
 * Also generates the on-screen HTML receipt preview shown in the modal,
 * which is reused as the source for the browser-print path.
 * ----------------------------------------------------------------------
 */

const Print = (() => {
  let btDevice = null;
  let btCharacteristic = null;
  let usbDevice = null;
  let usbInterfaceNumber = null;
  let usbEndpointOut = null;

  const settings = {
    storeName: 'Your Store Name',
    gstin: '22AAAAA0000A1Z5',
    address: '123 Market Street, Your City',
    cashier: 'Counter 1',
    paperWidth: 58, // 58 | 80 (mm)
  };

  function configure(newSettings) {
    Object.assign(settings, newSettings);
  }

  function getSettings() {
    return { ...settings };
  }

  // ------------------------------------------------------------------
  // ESC/POS byte builders (used for both Bluetooth and USB paths)
  // ------------------------------------------------------------------
  const ESC = 0x1b;
  const GS = 0x1d;

  function textEncode(str) {
    return new TextEncoder().encode(str);
  }

  function concatBytes(arrays) {
    const total = arrays.reduce((sum, a) => sum + a.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const arr of arrays) {
      out.set(arr, offset);
      offset += arr.length;
    }
    return out;
  }

  function escposInit() {
    return new Uint8Array([ESC, 0x40]); // ESC @  — initialize printer
  }

  function escposAlign(align) {
    // 0 = left, 1 = center, 2 = right
    return new Uint8Array([ESC, 0x61, align]);
  }

  function escposBold(on) {
    return new Uint8Array([ESC, 0x45, on ? 1 : 0]);
  }

  function escposDoubleSize(on) {
    return new Uint8Array([GS, 0x21, on ? 0x11 : 0x00]);
  }

  function escposFeed(lines = 1) {
    return new Uint8Array([ESC, 0x64, lines]);
  }

  function escposCut() {
    return new Uint8Array([GS, 0x56, 0x01]);
  }

  function escposLine(text = '') {
    return concatBytes([textEncode(text), textEncode('\n')]);
  }

  /**
   * Builds the full ESC/POS byte sequence for an invoice, formatted to
   * fit the configured paper width (32 chars for 58mm, 48 for 80mm at
   * standard thermal font density).
   */
  function buildEscPosReceipt(invoice) {
    const width = settings.paperWidth === 80 ? 48 : 32;
    const parts = [escposInit()];

    parts.push(escposAlign(1));
    parts.push(escposDoubleSize(true), escposBold(true));
    parts.push(escposLine(settings.storeName));
    parts.push(escposDoubleSize(false), escposBold(false));
    if (settings.address) parts.push(escposLine(settings.address));
    if (settings.gstin) parts.push(escposLine(`GSTIN: ${settings.gstin}`));
    parts.push(escposLine('-'.repeat(width)));

    parts.push(escposAlign(0));
    parts.push(escposLine(`Invoice: ${invoice.invoice_number}`));
    parts.push(escposLine(`Date: ${invoice.date}  Time: ${invoice.time}`));
    parts.push(escposLine(`Cashier: ${invoice.cashier}`));
    parts.push(escposLine('-'.repeat(width)));

    invoice.items.forEach((item) => {
      parts.push(escposBold(true));
      parts.push(escposLine(truncate(item.product_name, width)));
      parts.push(escposBold(false));
      const qtyPrice = `${item.quantity} x ${formatMoney(item.unit_price)}`;
      const lineTotal = formatMoney(item.line_total);
      parts.push(escposLine(padBetween(qtyPrice, lineTotal, width)));
    });

    parts.push(escposLine('-'.repeat(width)));
    parts.push(escposLine(padBetween('Subtotal', formatMoney(invoice.subtotal), width)));
    parts.push(escposLine(padBetween('GST', formatMoney(invoice.gst_total), width)));
    if (invoice.discount > 0) {
      parts.push(escposLine(padBetween('Discount', `-${formatMoney(invoice.discount)}`, width)));
    }
    parts.push(escposLine('-'.repeat(width)));

    parts.push(escposDoubleSize(true), escposBold(true));
    parts.push(escposLine(padBetween('TOTAL', formatMoney(invoice.grand_total), Math.floor(width / 2))));
    parts.push(escposDoubleSize(false), escposBold(false));
    parts.push(escposLine('-'.repeat(width)));

    parts.push(escposAlign(1));
    parts.push(escposLine('Thank you for shopping with us!'));
    parts.push(escposLine('Visit again soon'));
    parts.push(escposFeed(3));
    parts.push(escposCut());

    return concatBytes(parts);
  }

  function truncate(str, max) {
    if (str.length <= max) return str;
    return `${str.slice(0, max - 1)}…`;
  }

  function padBetween(left, right, width) {
    const space = Math.max(1, width - left.length - right.length);
    return `${left}${' '.repeat(space)}${right}`;
  }

  function formatMoney(value) {
    return `Rs.${Number(value).toFixed(2)}`;
  }

  function formatMoneyDisplay(value) {
    return `₹${Number(value).toFixed(2)}`;
  }

  // ------------------------------------------------------------------
  // HTML receipt (used for the on-screen preview AND browser print)
  // ------------------------------------------------------------------
  function buildHtmlReceipt(invoice) {
    const itemsHtml = invoice.items
      .map(
        (item) => `
          <div class="r-item-name">${escapeHtml(item.product_name)}</div>
          <div class="r-item-sub">
            <span>${item.quantity} × ${formatMoneyDisplay(item.unit_price)} (GST ${item.gst_percent}%)</span>
            <span>${formatMoneyDisplay(item.line_total)}</span>
          </div>`
      )
      .join('');

    const qrDataUrl = buildQrPlaceholderSvg(invoice.invoice_number);

    return `
      <div class="r-center r-logo">🧾</div>
      <div class="r-center r-store-name">${escapeHtml(settings.storeName)}</div>
      ${settings.address ? `<div class="r-center r-line">${escapeHtml(settings.address)}</div>` : ''}
      ${settings.gstin ? `<div class="r-center r-line">GSTIN: ${escapeHtml(settings.gstin)}</div>` : ''}
      <div class="r-divider"></div>
      <div class="r-row"><span>Invoice</span><span class="r-bold">${escapeHtml(invoice.invoice_number)}</span></div>
      <div class="r-row"><span>Date</span><span>${escapeHtml(invoice.date)}</span></div>
      <div class="r-row"><span>Time</span><span>${escapeHtml(invoice.time)}</span></div>
      <div class="r-row"><span>Cashier</span><span>${escapeHtml(invoice.cashier)}</span></div>
      <div class="r-divider"></div>
      ${itemsHtml}
      <div class="r-divider"></div>
      <div class="r-row"><span>Subtotal</span><span>${formatMoneyDisplay(invoice.subtotal)}</span></div>
      <div class="r-row"><span>GST</span><span>${formatMoneyDisplay(invoice.gst_total)}</span></div>
      ${invoice.discount > 0 ? `<div class="r-row"><span>Discount</span><span>-${formatMoneyDisplay(invoice.discount)}</span></div>` : ''}
      <div class="r-divider"></div>
      <div class="r-grand"><span>TOTAL</span><span>${formatMoneyDisplay(invoice.grand_total)}</span></div>
      <div class="r-divider"></div>
      <div class="r-qr">${qrDataUrl}</div>
      <div class="r-center r-thanks">Thank you for shopping with us!</div>
      <div class="r-center r-line">Visit again soon</div>
    `;
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = String(str ?? '');
    return div.innerHTML;
  }

  /**
   * Generates a simple scannable-looking QR placeholder as inline SVG
   * encoding the invoice number, without any external dependency or
   * network call. This is a deterministic pseudo-QR pattern — visually
   * communicates "scan me" on the printed receipt for invoice lookup
   * support staff can reference, not a spec-compliant ISO/IEC 18004 code.
   */
  function buildQrPlaceholderSvg(seedText) {
    const size = 11;
    const cell = 6;
    let hash = 0;
    for (let i = 0; i < seedText.length; i++) {
      hash = (hash * 31 + seedText.charCodeAt(i)) & 0xffffffff;
    }
    let rects = '';
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const isCorner =
          (x < 3 && y < 3) || (x > size - 4 && y < 3) || (x < 3 && y > size - 4);
        let on;
        if (isCorner) {
          on = !(x === 1 || y === 1) || x === 0 || y === 0;
        } else {
          hash = (hash * 1103515245 + 12345) & 0x7fffffff;
          on = hash % 2 === 0;
        }
        if (on) {
          rects += `<rect x="${x * cell}" y="${y * cell}" width="${cell}" height="${cell}"/>`;
        }
      }
    }
    const px = size * cell;
    return `<svg width="84" height="84" viewBox="0 0 ${px} ${px}" fill="#111" xmlns="http://www.w3.org/2000/svg">${rects}</svg>`;
  }

  // ------------------------------------------------------------------
  // Web Bluetooth printing
  // ------------------------------------------------------------------
  // Common SPP-over-BLE service/characteristic UUIDs used by budget
  // thermal printers (varies by vendor; this list covers the majority
  // of generic ESC/POS BLE printers on the market).
  const BT_CANDIDATE_SERVICES = [
    '000018f0-0000-1000-8000-00805f9b34fb',
    '49535343-fe7d-4ae5-8fa9-9fafd205e455',
  ];

  async function connectBluetoothPrinter() {
    if (!navigator.bluetooth) {
      throw new Error('Web Bluetooth is not supported on this browser.');
    }

    btDevice = await navigator.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: BT_CANDIDATE_SERVICES,
    });

    const server = await btDevice.gatt.connect();

    let foundCharacteristic = null;
    for (const serviceUuid of BT_CANDIDATE_SERVICES) {
      try {
        const service = await server.getPrimaryService(serviceUuid);
        const characteristics = await service.getCharacteristics();
        foundCharacteristic =
          characteristics.find((c) => c.properties.write || c.properties.writeWithoutResponse) ||
          null;
        if (foundCharacteristic) break;
      } catch {
        continue; // service not present on this device, try next candidate
      }
    }

    if (!foundCharacteristic) {
      throw new Error('No writable printer characteristic found on this device.');
    }

    btCharacteristic = foundCharacteristic;
    return { name: btDevice.name || 'Bluetooth Printer' };
  }

  async function printViaBluetooth(invoice) {
    if (!btCharacteristic) {
      throw new Error('No Bluetooth printer connected.');
    }
    const bytes = buildEscPosReceipt(invoice);
    const CHUNK = 180; // most BLE characteristics cap MTU around 180-512 bytes
    for (let i = 0; i < bytes.length; i += CHUNK) {
      const chunk = bytes.slice(i, i + CHUNK);
      if (btCharacteristic.properties.writeWithoutResponse) {
        await btCharacteristic.writeValueWithoutResponse(chunk);
      } else {
        await btCharacteristic.writeValue(chunk);
      }
    }
  }

  function isBluetoothConnected() {
    return !!(btDevice && btDevice.gatt && btDevice.gatt.connected && btCharacteristic);
  }

  // ------------------------------------------------------------------
  // WebUSB printing
  // ------------------------------------------------------------------
  async function connectUsbPrinter() {
    if (!navigator.usb) {
      throw new Error('WebUSB is not supported on this browser.');
    }

    usbDevice = await navigator.usb.requestDevice({ filters: [] });
    await usbDevice.open();

    if (usbDevice.configuration === null) {
      await usbDevice.selectConfiguration(1);
    }

    const iface = usbDevice.configuration.interfaces.find((i) =>
      i.alternates.some((alt) => alt.endpoints.some((e) => e.direction === 'out'))
    );
    if (!iface) {
      throw new Error('No usable OUT endpoint found on this USB device.');
    }

    usbInterfaceNumber = iface.interfaceNumber;
    await usbDevice.claimInterface(usbInterfaceNumber);

    const alternate = iface.alternates.find((alt) =>
      alt.endpoints.some((e) => e.direction === 'out')
    );
    const outEndpoint = alternate.endpoints.find((e) => e.direction === 'out');
    usbEndpointOut = outEndpoint.endpointNumber;

    return { name: usbDevice.productName || 'USB Printer' };
  }

  async function printViaUsb(invoice) {
    if (!usbDevice || usbEndpointOut === null) {
      throw new Error('No USB printer connected.');
    }
    const bytes = buildEscPosReceipt(invoice);
    await usbDevice.transferOut(usbEndpointOut, bytes);
  }

  function isUsbConnected() {
    return !!(usbDevice && usbDevice.opened && usbEndpointOut !== null);
  }

  // ------------------------------------------------------------------
  // Browser print fallback
  // ------------------------------------------------------------------
  function printViaBrowser(invoice) {
    const printArea = document.getElementById('printArea');
    const widthMm = settings.paperWidth === 80 ? 80 : 58;

    printArea.innerHTML = `
      <style>
        @media print {
          @page { size: ${widthMm}mm auto; margin: 0; }
          #printArea {
            width: ${widthMm}mm;
            font-family: 'Courier New', monospace;
            color: #000;
            padding: 4mm 3mm;
            font-size: ${widthMm === 80 ? '12px' : '10.5px'};
          }
          #printArea .r-center { text-align: center; }
          #printArea .r-bold { font-weight: 700; }
          #printArea .r-store-name { font-size: ${widthMm === 80 ? '16px' : '14px'}; font-weight: 800; }
          #printArea .r-line { font-size: 10px; }
          #printArea .r-divider { border-top: 1px dashed #000; margin: 4px 0; }
          #printArea .r-row { display: flex; justify-content: space-between; }
          #printArea .r-item-name { font-weight: 700; margin-top: 4px; }
          #printArea .r-item-sub { display: flex; justify-content: space-between; }
          #printArea .r-grand { display: flex; justify-content: space-between; font-size: ${widthMm === 80 ? '15px' : '13px'}; font-weight: 800; }
          #printArea .r-qr { display: flex; justify-content: center; margin: 6px 0; }
          #printArea .r-thanks { font-weight: 700; margin-top: 6px; }
          #printArea .r-logo { font-size: 18px; }
        }
      </style>
      ${buildHtmlReceipt(invoice)}
    `;

    window.print();
  }

  // ------------------------------------------------------------------
  // Unified print() — picks the best available path
  // ------------------------------------------------------------------
  async function print(invoice) {
    if (isBluetoothConnected()) {
      try {
        await printViaBluetooth(invoice);
        return { method: 'bluetooth' };
      } catch (err) {
        console.warn('Bluetooth print failed, falling back:', err);
      }
    }

    if (isUsbConnected()) {
      try {
        await printViaUsb(invoice);
        return { method: 'usb' };
      } catch (err) {
        console.warn('USB print failed, falling back:', err);
      }
    }

    printViaBrowser(invoice);
    return { method: 'browser' };
  }

  return {
    configure,
    getSettings,
    buildHtmlReceipt,
    connectBluetoothPrinter,
    connectUsbPrinter,
    isBluetoothConnected,
    isUsbConnected,
    print,
    formatMoneyDisplay,
  };
})();

window.Print = Print;
