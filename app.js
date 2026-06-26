/**
 * app.js
 * ----------------------------------------------------------------------
 * Application orchestrator. Wires together Scanner, Cart, Print, and
 * BillingAPI against the DOM defined in templates/index.html. This is
 * the only file that touches the DOM directly for cross-cutting concerns
 * (toasts, sheets, haptics); cart.js and print.js stay DOM-free.
 * ----------------------------------------------------------------------
 */

(() => {
  'use strict';

  // ------------------------------------------------------------------
  // DOM references
  // ------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);

  const dom = {
    video: $('scannerVideo'),
    canvas: $('scannerCanvas'),
    scanFrame: $('scanFrame'),
    scannerState: $('scannerState'),
    scannerStateIcon: $('scannerStateIcon'),
    scannerStateText: $('scannerStateText'),
    scannerRetryBtn: $('scannerRetryBtn'),
    scanFeedToast: $('scanFeedToast'),
    engineTag: $('engineTag'),
    torchBtn: $('torchBtn'),
    switchCamBtn: $('switchCamBtn'),
    manualEntryBtn: $('manualEntryBtn'),
    continuousToggle: $('continuousToggle'),

    searchToggleBtn: $('searchToggleBtn'),
    searchCard: $('searchCard'),
    searchInput: $('searchInput'),
    searchClearBtn: $('searchClearBtn'),
    searchResults: $('searchResults'),

    cartToggleBtn: $('cartToggleBtn'),
    cartCountBadge: $('cartCountBadge'),
    cartPanel: $('cartPanel'),
    cartList: $('cartList'),
    cartEmptyState: $('cartEmptyState'),
    clearCartBtn: $('clearCartBtn'),
    summaryItemCount: $('summaryItemCount'),
    summarySubtotal: $('summarySubtotal'),
    summaryGst: $('summaryGst'),
    summaryGrandTotal: $('summaryGrandTotal'),
    discountInput: $('discountInput'),
    holdBillBtn: $('holdBillBtn'),
    checkoutBtn: $('checkoutBtn'),

    cartSheetHandle: $('cartSheetHandle'),
    handleItemCount: $('handleItemCount'),
    handleTotal: $('handleTotal'),

    toastStack: $('toastStack'),

    manualSheetBackdrop: $('manualSheetBackdrop'),
    manualBarcodeInput: $('manualBarcodeInput'),
    manualCancelBtn: $('manualCancelBtn'),
    manualSubmitBtn: $('manualSubmitBtn'),

    settingsBtn: $('settingsBtn'),
    settingsSheetBackdrop: $('settingsSheetBackdrop'),
    settingStoreName: $('settingStoreName'),
    settingGstin: $('settingGstin'),
    settingAddress: $('settingAddress'),
    settingCashier: $('settingCashier'),
    paperWidthSegmented: $('paperWidthSegmented'),
    connectBluetoothBtn: $('connectBluetoothBtn'),
    connectUsbBtn: $('connectUsbBtn'),
    printerStatus: $('printerStatus'),
    settingsSaveBtn: $('settingsSaveBtn'),
    storeNameLabel: $('storeNameLabel'),

    itemSheetBackdrop: $('itemSheetBackdrop'),
    itemSheetImage: $('itemSheetImage'),
    itemSheetName: $('itemSheetName'),
    itemSheetMeta: $('itemSheetMeta'),
    itemSheetQty: $('itemSheetQty'),
    itemSheetMinus: $('itemSheetMinus'),
    itemSheetPlus: $('itemSheetPlus'),
    itemSheetRemoveBtn: $('itemSheetRemoveBtn'),
    itemSheetDoneBtn: $('itemSheetDoneBtn'),

    newProductBackdrop: $('newProductBackdrop'),
    newProductBarcode: $('newProductBarcode'),
    newProductName: $('newProductName'),
    newProductPrice: $('newProductPrice'),
    newProductGst: $('newProductGst'),
    newProductCategory: $('newProductCategory'),
    newProductCancelBtn: $('newProductCancelBtn'),
    newProductSaveBtn: $('newProductSaveBtn'),

    receiptBackdrop: $('receiptBackdrop'),
    receiptPaper: $('receiptPaper'),
    receiptCloseBtn: $('receiptCloseBtn'),
    receiptNewBillBtn: $('receiptNewBillBtn'),
    receiptPrintBtn: $('receiptPrintBtn'),

    scanSound: $('scanSound'),
    successSound: $('successSound'),
  };

  let activeItemSheetBarcode = null;
  let pendingNewProductBarcode = null;
  let lastInvoice = null;
  const SETTINGS_KEY = 'billing_settings_v1';

  // ------------------------------------------------------------------
  // Haptics + sound feedback
  // ------------------------------------------------------------------
  function vibrate(pattern) {
    if (navigator.vibrate) {
      try {
        navigator.vibrate(pattern);
      } catch {
        /* ignore unsupported pattern errors */
      }
    }
  }

  function playSound(audioEl) {
    if (!audioEl) return;
    try {
      audioEl.currentTime = 0;
      audioEl.play().catch(() => {
        /* autoplay can be blocked before first user gesture — non-fatal */
      });
    } catch {
      /* ignore */
    }
  }

  // ------------------------------------------------------------------
  // Toasts
  // ------------------------------------------------------------------
  const TOAST_ICONS = {
    success: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none"><path d="M5 13l4 4L19 7" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    error: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
    warning: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none"><path d="M12 9v4m0 4h.01M10.3 3.9L2.6 17a1.5 1.5 0 001.3 2.2h16.2a1.5 1.5 0 001.3-2.2L13.7 3.9a1.5 1.5 0 00-2.6 0z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>',
    info: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/><path d="M12 11v5m0-8h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  };

  function showToast(message, type = 'info', duration = 2600) {
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.innerHTML = `${TOAST_ICONS[type] || TOAST_ICONS.info}<span>${escapeHtml(message)}</span>`;
    dom.toastStack.appendChild(el);

    setTimeout(() => {
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 260);
    }, duration);
  }

  function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = String(str ?? '');
    return div.innerHTML;
  }

  // ------------------------------------------------------------------
  // Sheet helpers (generic open/close for bottom sheets)
  // ------------------------------------------------------------------
  function openSheet(backdropEl) {
    backdropEl.hidden = false;
    requestAnimationFrame(() => backdropEl.classList.add('open'));
  }

  function closeSheet(backdropEl) {
    backdropEl.classList.remove('open');
    setTimeout(() => {
      backdropEl.hidden = true;
    }, 320);
  }

  document.querySelectorAll('.sheet-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) closeSheet(backdrop);
    });
  });

  // ------------------------------------------------------------------
  // Scanner wiring
  // ------------------------------------------------------------------
  function setScannerState(status, text, options = {}) {
    if (status === 'running') {
      dom.scannerState.hidden = true;
      return;
    }
    dom.scannerState.hidden = false;
    dom.scannerStateText.textContent = text;
    dom.scannerRetryBtn.hidden = !options.showRetry;

    const stateCard = dom.scannerState.querySelector('.state-card');
    if (options.spin === false) {
      stateCard.classList.add('no-spin');
    } else {
      stateCard.classList.remove('no-spin');
    }

    if (options.icon === 'error') {
      dom.scannerStateIcon.innerHTML =
        '<path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>';
    } else if (options.icon === 'camera') {
      dom.scannerStateIcon.innerHTML =
        '<path d="M4 7h3l1.5-2h7L17 7h3a1 1 0 011 1v10a1 1 0 01-1 1H4a1 1 0 01-1-1V8a1 1 0 011-1z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><circle cx="12" cy="13" r="3.2" stroke="currentColor" stroke-width="1.6"/>';
    } else {
      dom.scannerStateIcon.innerHTML = '<circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="2"/>';
    }
  }

  async function initScanner() {
    setScannerState('loading', 'Starting camera…');

    try {
      const engine = await Scanner.init(dom.video, dom.canvas);
      dom.engineTag.textContent = engine === 'native' ? 'Live Detection' : 'ZXing Engine';
    } catch (err) {
      console.error('Scanner engine init failed:', err);
    }

    try {
      await Scanner.start();
      setScannerState('running', '');
      dom.torchBtn.hidden = !Scanner.isTorchSupported();
    } catch (err) {
      handleCameraError(err);
    }
  }

  function handleCameraError(err) {
    console.error('Camera start failed:', err);
    if (err && err.name === 'NotAllowedError') {
      setScannerState(
        'error',
        'Camera permission denied. Enable camera access in your browser settings to scan barcodes.',
        { showRetry: true, icon: 'camera', spin: false }
      );
    } else if (err && err.name === 'NotFoundError') {
      setScannerState(
        'error',
        'No camera found on this device. You can still search products manually.',
        { showRetry: false, icon: 'camera', spin: false }
      );
      dom.searchCard.hidden = false;
    } else if (err && err.name === 'NotSupportedError') {
      setScannerState(
        'error',
        'Camera scanning isn\u2019t supported in this browser. Try Chrome, Safari, or Edge, or search manually.',
        { showRetry: false, icon: 'camera', spin: false }
      );
      dom.searchCard.hidden = false;
    } else {
      setScannerState('error', 'Could not start the camera. Tap to try again.', {
        showRetry: true,
        icon: 'error',
        spin: false,
      });
    }
  }

  dom.scannerRetryBtn.addEventListener('click', initScanner);

  Scanner.on('scan', async ({ code }) => {
    triggerScanFeedback();
    await handleScannedCode(code);
  });

  function triggerScanFeedback() {
    dom.scanFrame.classList.add('success');
    setTimeout(() => dom.scanFrame.classList.remove('success'), 700);
    vibrate(45);
    playSound(dom.scanSound);
  }

  function showScanFeedToast(message) {
    dom.scanFeedToast.textContent = message;
    dom.scanFeedToast.hidden = false;
    dom.scanFeedToast.style.animation = 'none';
    requestAnimationFrame(() => {
      dom.scanFeedToast.style.animation = '';
    });
    clearTimeout(dom.scanFeedToast._hideTimer);
    dom.scanFeedToast._hideTimer = setTimeout(() => {
      dom.scanFeedToast.hidden = true;
    }, 1400);
  }

  dom.torchBtn.addEventListener('click', async () => {
    const on = await Scanner.toggleTorch();
    dom.torchBtn.classList.toggle('active', on);
  });

  dom.switchCamBtn.addEventListener('click', async () => {
    dom.switchCamBtn.disabled = true;
    try {
      await Scanner.switchCamera();
      dom.torchBtn.classList.remove('active');
      dom.torchBtn.hidden = !Scanner.isTorchSupported();
    } catch (err) {
      showToast('Could not switch camera.', 'error');
    } finally {
      dom.switchCamBtn.disabled = false;
    }
  });

  dom.continuousToggle.addEventListener('change', () => {
    if (!dom.continuousToggle.checked) {
      showToast('Single-scan mode — scanner pauses after each item.', 'info', 2200);
    }
  });

  // ------------------------------------------------------------------
  // Core flow: scanned/entered code -> product lookup -> add to cart
  // ------------------------------------------------------------------
  let lookupInFlight = false;

  async function handleScannedCode(code) {
    if (lookupInFlight) return;
    lookupInFlight = true;

    try {
      const response = await BillingAPI.lookupByBarcode(code);
      addProductToCart(response.product);

      if (!dom.continuousToggle.checked) {
        Scanner.stop();
        setScannerState('paused', 'Scan paused — tap to resume', { showRetry: true, icon: 'camera', spin: false });
        dom.scannerRetryBtn.textContent = 'Resume Scanning';
        dom.scannerRetryBtn.onclick = async () => {
          dom.scannerRetryBtn.textContent = 'Try again';
          dom.scannerRetryBtn.onclick = initScanner;
          await initScanner();
        };
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        openNewProductSheet(code);
      } else if (err instanceof ApiError && err.status === 503) {
        showToast('Database unavailable. Check Supabase configuration.', 'error', 3600);
      } else {
        showToast(err.message || 'Could not look up that barcode.', 'error');
      }
    } finally {
      lookupInFlight = false;
    }
  }

  function addProductToCart(product) {
    if (product.stock !== undefined && product.stock !== null && product.stock <= 0) {
      showToast(`${product.product_name} is out of stock.`, 'warning', 3200);
      vibrate([0, 60, 40, 60]);
      return;
    }

    const { isNew } = Cart.addProduct(product, 1);
    playSound(dom.successSound);
    vibrate(isNew ? 70 : [0, 40, 30, 40]);
    showScanFeedToast(isNew ? `Added: ${product.product_name}` : `+1: ${product.product_name}`);
    showToast(
      isNew ? `${product.product_name} added to cart` : `${product.product_name} quantity increased`,
      'success',
      1800
    );
    pulseCartHandle();
  }

  function pulseCartHandle() {
    dom.cartSheetHandle.style.transform = 'scale(1.04)';
    setTimeout(() => {
      dom.cartSheetHandle.style.transform = '';
    }, 180);
  }

  // ------------------------------------------------------------------
  // Manual barcode entry sheet
  // ------------------------------------------------------------------
  dom.manualEntryBtn.addEventListener('click', () => {
    dom.manualBarcodeInput.value = '';
    openSheet(dom.manualSheetBackdrop);
    setTimeout(() => dom.manualBarcodeInput.focus(), 280);
  });

  dom.manualCancelBtn.addEventListener('click', () => closeSheet(dom.manualSheetBackdrop));

  async function submitManualBarcode() {
    const code = dom.manualBarcodeInput.value.trim();
    if (!code) {
      showToast('Enter a barcode first.', 'warning');
      return;
    }
    closeSheet(dom.manualSheetBackdrop);
    Scanner.resetDuplicateGuard();
    await handleScannedCode(code);
  }

  dom.manualSubmitBtn.addEventListener('click', submitManualBarcode);
  dom.manualBarcodeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') submitManualBarcode();
  });

  // ------------------------------------------------------------------
  // New product sheet (barcode not found in catalog)
  // ------------------------------------------------------------------
  function openNewProductSheet(barcode) {
    pendingNewProductBarcode = barcode;
    dom.newProductBarcode.textContent = barcode;
    dom.newProductName.value = '';
    dom.newProductPrice.value = '';
    dom.newProductGst.value = '';
    dom.newProductCategory.value = '';
    openSheet(dom.newProductBackdrop);
    setTimeout(() => dom.newProductName.focus(), 280);
    vibrate([0, 30, 40, 30]);
  }

  dom.newProductCancelBtn.addEventListener('click', () => closeSheet(dom.newProductBackdrop));

  dom.newProductSaveBtn.addEventListener('click', async () => {
    const name = dom.newProductName.value.trim();
    const price = parseFloat(dom.newProductPrice.value);
    const gst = parseFloat(dom.newProductGst.value || '0');
    const category = dom.newProductCategory.value.trim();

    if (!name) {
      showToast('Product name is required.', 'warning');
      return;
    }
    if (!Number.isFinite(price) || price < 0) {
      showToast('Enter a valid price.', 'warning');
      return;
    }

    dom.newProductSaveBtn.disabled = true;
    try {
      const response = await BillingAPI.createProduct({
        barcode: pendingNewProductBarcode,
        product_name: name,
        price,
        gst: Number.isFinite(gst) ? gst : 0,
        category: category || null,
        stock: 999,
      });
      closeSheet(dom.newProductBackdrop);
      addProductToCart(response.product);
    } catch (err) {
      showToast(err.message || 'Could not save product.', 'error');
    } finally {
      dom.newProductSaveBtn.disabled = false;
    }
  });

  // ------------------------------------------------------------------
  // Cart rendering
  // ------------------------------------------------------------------
  function renderCart(summary) {
    dom.cartList.querySelectorAll('.cart-item').forEach((el) => el.remove());
    dom.cartEmptyState.hidden = !summary.isEmpty;

    summary.items.forEach((item) => {
      dom.cartList.appendChild(buildCartItemEl(item));
    });

    dom.summaryItemCount.textContent = summary.itemCount;
    dom.summarySubtotal.textContent = Print.formatMoneyDisplay(summary.subtotal);
    dom.summaryGst.textContent = Print.formatMoneyDisplay(summary.gstTotal);
    dom.summaryGrandTotal.textContent = Print.formatMoneyDisplay(summary.grandTotal);

    dom.cartCountBadge.hidden = summary.itemCount === 0;
    dom.cartCountBadge.textContent = summary.itemCount;

    dom.handleItemCount.textContent = `${summary.itemCount} item${summary.itemCount === 1 ? '' : 's'}`;
    dom.handleTotal.textContent = Print.formatMoneyDisplay(summary.grandTotal);

    dom.clearCartBtn.hidden = summary.isEmpty;
    dom.checkoutBtn.disabled = summary.isEmpty;

    if (document.activeElement !== dom.discountInput) {
      dom.discountInput.value = summary.discount > 0 ? summary.discount.toFixed(2) : '';
    }
  }

  function buildCartItemEl(item) {
    const el = document.createElement('div');
    el.className = 'cart-item';
    el.dataset.barcode = item.barcode;

    const thumb = item.image
      ? `<img src="${escapeHtml(item.image)}" alt="">`
      : placeholderThumbSvg();

    el.innerHTML = `
      <div class="cart-item-swipe-bg">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
      </div>
      <div class="cart-item-thumb">${thumb}</div>
      <div class="cart-item-info" data-action="open-detail">
        <strong>${escapeHtml(item.product_name)}</strong>
        <span class="cart-item-meta">${Print.formatMoneyDisplay(item.price)} · GST ${item.gst}%</span>
      </div>
      <div class="cart-item-controls">
        <div class="qty-stepper">
          <button class="stepper-btn-sm" data-action="decrement" aria-label="Decrease quantity">−</button>
          <span class="cart-item-qty-badge">${item.quantity}</span>
          <button class="stepper-btn-sm" data-action="increment" aria-label="Increase quantity">+</button>
        </div>
        <span class="cart-item-price">${Print.formatMoneyDisplay(item.price * item.quantity)}</span>
        <button class="cart-item-delete" data-action="delete" aria-label="Remove ${escapeHtml(item.product_name)}">
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>
        </button>
      </div>
    `;

    wireCartItemEvents(el, item);
    return el;
  }

  function placeholderThumbSvg() {
    return '<svg viewBox="0 0 24 24" width="20" height="20" fill="none"><path d="M4 7h16v13H4V7zM4 7l2-3h12l2 3" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg>';
  }

  function wireCartItemEvents(el, item) {
    el.querySelector('[data-action="increment"]').addEventListener('click', () => {
      Cart.increment(item.barcode, 1);
      bumpQtyBadge(el);
      vibrate(20);
    });

    el.querySelector('[data-action="decrement"]').addEventListener('click', () => {
      Cart.decrement(item.barcode, 1);
      vibrate(20);
    });

    el.querySelector('[data-action="delete"]').addEventListener('click', () => {
      removeCartItemWithAnimation(el, item.barcode);
    });

    el.querySelector('[data-action="open-detail"]').addEventListener('click', () => {
      openItemSheet(item.barcode);
    });

    wireSwipeToDelete(el, item.barcode);
  }

  function bumpQtyBadge(el) {
    el.classList.add('bump');
    setTimeout(() => el.classList.remove('bump'), 340);
  }

  function removeCartItemWithAnimation(el, barcode) {
    el.classList.add('removing');
    vibrate([0, 30, 30, 30]);
    setTimeout(() => Cart.removeItem(barcode), 220);
  }

  // ------------------------------------------------------------------
  // Swipe-to-delete gesture (touch-based, horizontal swipe left)
  // ------------------------------------------------------------------
  function wireSwipeToDelete(el, barcode) {
    let startX = 0;
    let currentX = 0;
    let dragging = false;
    const threshold = 90;

    const innerTargets = el.querySelectorAll('.cart-item-thumb, .cart-item-info, .cart-item-controls');

    el.addEventListener('touchstart', (e) => {
      startX = e.touches[0].clientX;
      dragging = true;
      el.classList.add('swiping');
    }, { passive: true });

    el.addEventListener('touchmove', (e) => {
      if (!dragging) return;
      currentX = e.touches[0].clientX - startX;
      if (currentX > 0) currentX = 0; // only allow left swipe
      const clamped = Math.max(currentX, -140);
      innerTargets.forEach((t) => {
        t.style.transform = `translateX(${clamped}px)`;
      });
    }, { passive: true });

    el.addEventListener('touchend', () => {
      if (!dragging) return;
      dragging = false;
      el.classList.remove('swiping');

      if (currentX < -threshold) {
        innerTargets.forEach((t) => (t.style.transform = 'translateX(-140%)'));
        removeCartItemWithAnimation(el, barcode);
      } else {
        innerTargets.forEach((t) => (t.style.transform = ''));
      }
      currentX = 0;
    });
  }

  // ------------------------------------------------------------------
  // Cart subscription
  // ------------------------------------------------------------------
  document.addEventListener('cart:change', (e) => renderCart(e.detail));

  dom.clearCartBtn.addEventListener('click', () => {
    if (Cart.isEmpty()) return;
    Cart.clear();
    showToast('Cart cleared', 'info');
  });

  dom.discountInput.addEventListener('input', () => {
    Cart.setDiscount(dom.discountInput.value);
  });

  // ------------------------------------------------------------------
  // Cart panel toggle (mobile bottom sheet behavior)
  // ------------------------------------------------------------------
  function toggleCartPanel(forceOpen) {
    const shouldOpen = forceOpen !== undefined ? forceOpen : !dom.cartPanel.classList.contains('expanded');
    dom.cartPanel.classList.toggle('expanded', shouldOpen);
    dom.cartSheetHandle.classList.toggle('expanded', shouldOpen);
  }

  dom.cartToggleBtn.addEventListener('click', () => toggleCartPanel());
  dom.cartSheetHandle.addEventListener('click', () => toggleCartPanel());

  // ------------------------------------------------------------------
  // Item detail sheet (tap a cart row to open quick qty editor)
  // ------------------------------------------------------------------
  function openItemSheet(barcode) {
    const item = Cart.getItem(barcode);
    if (!item) return;
    activeItemSheetBarcode = barcode;

    dom.itemSheetImage.src = item.image || '';
    dom.itemSheetImage.style.visibility = item.image ? 'visible' : 'hidden';
    dom.itemSheetName.textContent = item.product_name;
    dom.itemSheetMeta.textContent = `${Print.formatMoneyDisplay(item.price)} · GST ${item.gst}%`;
    dom.itemSheetQty.textContent = item.quantity;

    openSheet(dom.itemSheetBackdrop);
  }

  dom.itemSheetMinus.addEventListener('click', () => {
    if (!activeItemSheetBarcode) return;
    Cart.decrement(activeItemSheetBarcode, 1);
    const item = Cart.getItem(activeItemSheetBarcode);
    if (!item) {
      closeSheet(dom.itemSheetBackdrop);
      return;
    }
    dom.itemSheetQty.textContent = item.quantity;
  });

  dom.itemSheetPlus.addEventListener('click', () => {
    if (!activeItemSheetBarcode) return;
    Cart.increment(activeItemSheetBarcode, 1);
    const item = Cart.getItem(activeItemSheetBarcode);
    dom.itemSheetQty.textContent = item.quantity;
  });

  dom.itemSheetRemoveBtn.addEventListener('click', () => {
    if (!activeItemSheetBarcode) return;
    Cart.removeItem(activeItemSheetBarcode);
    closeSheet(dom.itemSheetBackdrop);
  });

  dom.itemSheetDoneBtn.addEventListener('click', () => closeSheet(dom.itemSheetBackdrop));

  // ------------------------------------------------------------------
  // Manual search (fallback when camera unavailable, or quick add)
  // ------------------------------------------------------------------
  dom.searchToggleBtn.addEventListener('click', () => {
    const willShow = dom.searchCard.hidden;
    dom.searchCard.hidden = !willShow;
    if (willShow) setTimeout(() => dom.searchInput.focus(), 100);
  });

  let searchDebounceHandle = null;
  dom.searchInput.addEventListener('input', () => {
    dom.searchClearBtn.hidden = dom.searchInput.value.length === 0;
    clearTimeout(searchDebounceHandle);
    searchDebounceHandle = setTimeout(runSearch, 280);
  });

  dom.searchClearBtn.addEventListener('click', () => {
    dom.searchInput.value = '';
    dom.searchClearBtn.hidden = true;
    dom.searchResults.innerHTML = '';
    dom.searchInput.focus();
  });

  async function runSearch() {
    const query = dom.searchInput.value.trim();
    if (!query) {
      dom.searchResults.innerHTML = '';
      return;
    }

    dom.searchResults.innerHTML = buildSearchSkeleton();

    try {
      const response = await BillingAPI.searchProducts(query);
      renderSearchResults(response.products);
    } catch (err) {
      dom.searchResults.innerHTML = `<div class="search-empty">${escapeHtml(err.message || 'Search failed')}</div>`;
    }
  }

  function buildSearchSkeleton() {
    return Array.from({ length: 3 })
      .map(
        () => `
        <div class="search-result-item" style="pointer-events:none;">
          <div class="search-result-thumb" style="background:linear-gradient(90deg,#eee,#f5f5f5,#eee);"></div>
          <div class="search-result-info">
            <strong style="display:block;width:60%;height:12px;background:#eee;border-radius:4px;"></strong>
            <span style="display:block;width:40%;height:10px;background:#eee;border-radius:4px;margin-top:6px;"></span>
          </div>
        </div>`
      )
      .join('');
  }

  function renderSearchResults(products) {
    if (!products.length) {
      dom.searchResults.innerHTML = '<div class="search-empty">No products found</div>';
      return;
    }

    dom.searchResults.innerHTML = '';
    products.forEach((product) => {
      const el = document.createElement('div');
      el.className = 'search-result-item';
      const thumb = product.image ? `<img src="${escapeHtml(product.image)}" alt="">` : placeholderThumbSvg();
      el.innerHTML = `
        <div class="search-result-thumb">${thumb}</div>
        <div class="search-result-info">
          <strong>${escapeHtml(product.product_name)}</strong>
          <span>${escapeHtml(product.barcode)}</span>
        </div>
        <span class="search-result-price">${Print.formatMoneyDisplay(product.price)}</span>
      `;
      el.addEventListener('click', () => {
        addProductToCart(product);
        dom.searchInput.value = '';
        dom.searchResults.innerHTML = '';
        dom.searchClearBtn.hidden = true;
      });
      dom.searchResults.appendChild(el);
    });
  }

  // ------------------------------------------------------------------
  // Settings sheet
  // ------------------------------------------------------------------
  function loadSettings() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
    } catch {
      saved = {};
    }

    const merged = {
      storeName: saved.storeName || 'Your Store Name',
      gstin: saved.gstin || '22AAAAA0000A1Z5',
      address: saved.address || '123 Market Street, Your City',
      cashier: saved.cashier || 'Counter 1',
      paperWidth: saved.paperWidth || 58,
    };

    Print.configure(merged);
    dom.settingStoreName.value = merged.storeName;
    dom.settingGstin.value = merged.gstin;
    dom.settingAddress.value = merged.address;
    dom.settingCashier.value = merged.cashier;
    dom.storeNameLabel.textContent = merged.storeName;
    setPaperWidthUI(merged.paperWidth);
  }

  function setPaperWidthUI(width) {
    dom.paperWidthSegmented.querySelectorAll('.seg-btn').forEach((btn) => {
      btn.classList.toggle('active', Number(btn.dataset.width) === Number(width));
    });
  }

  dom.paperWidthSegmented.addEventListener('click', (e) => {
    const btn = e.target.closest('.seg-btn');
    if (!btn) return;
    setPaperWidthUI(btn.dataset.width);
  });

  dom.settingsBtn.addEventListener('click', () => openSheet(dom.settingsSheetBackdrop));

  dom.settingsSaveBtn.addEventListener('click', () => {
    const activeWidthBtn = dom.paperWidthSegmented.querySelector('.seg-btn.active');
    const newSettings = {
      storeName: dom.settingStoreName.value.trim() || 'Your Store Name',
      gstin: dom.settingGstin.value.trim(),
      address: dom.settingAddress.value.trim(),
      cashier: dom.settingCashier.value.trim() || 'Counter 1',
      paperWidth: Number(activeWidthBtn ? activeWidthBtn.dataset.width : 58),
    };

    Print.configure(newSettings);
    dom.storeNameLabel.textContent = newSettings.storeName;
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(newSettings));
    } catch {
      /* storage unavailable — settings still apply for this session */
    }

    closeSheet(dom.settingsSheetBackdrop);
    showToast('Settings saved', 'success');
  });

  dom.connectBluetoothBtn.addEventListener('click', async () => {
    try {
      const device = await Print.connectBluetoothPrinter();
      dom.printerStatus.textContent = `Connected: ${device.name}`;
      dom.printerStatus.classList.add('connected');
      showToast('Bluetooth printer connected', 'success');
    } catch (err) {
      showToast(err.message || 'Bluetooth connection failed.', 'error', 3400);
    }
  });

  dom.connectUsbBtn.addEventListener('click', async () => {
    try {
      const device = await Print.connectUsbPrinter();
      dom.printerStatus.textContent = `Connected: ${device.name}`;
      dom.printerStatus.classList.add('connected');
      showToast('USB printer connected', 'success');
    } catch (err) {
      showToast(err.message || 'USB connection failed.', 'error', 3400);
    }
  });

  // ------------------------------------------------------------------
  // Checkout
  // ------------------------------------------------------------------
  dom.holdBillBtn.addEventListener('click', () => {
    if (Cart.isEmpty()) {
      showToast('Nothing to hold — cart is empty.', 'info');
      return;
    }
    showToast('Bill held. Continue scanning for the next customer.', 'info', 3000);
    toggleCartPanel(false);
  });

  dom.checkoutBtn.addEventListener('click', async () => {
    if (Cart.isEmpty()) return;

    dom.checkoutBtn.disabled = true;
    const originalContent = dom.checkoutBtn.innerHTML;
    dom.checkoutBtn.innerHTML = '<span>Processing…</span>';

    try {
      const payload = Cart.toCheckoutPayload(Print.getSettings().cashier);
      const response = await BillingAPI.checkout(payload);
      lastInvoice = response.invoice;

      showReceiptModal(lastInvoice);
      Cart.clear();
      vibrate([0, 50, 60, 80]);
      showToast(`Sale completed — ${lastInvoice.invoice_number}`, 'success', 3200);
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        showToast(err.message, 'warning', 4000);
      } else {
        showToast(err.message || 'Checkout failed. Please try again.', 'error', 3600);
      }
    } finally {
      dom.checkoutBtn.disabled = Cart.isEmpty();
      dom.checkoutBtn.innerHTML = originalContent;
    }
  });

  // ------------------------------------------------------------------
  // Receipt modal
  // ------------------------------------------------------------------
  function showReceiptModal(invoice) {
    dom.receiptPaper.innerHTML = Print.buildHtmlReceipt(invoice);
    openSheet(dom.receiptBackdrop);
    toggleCartPanel(false);
  }

  dom.receiptCloseBtn.addEventListener('click', () => closeSheet(dom.receiptBackdrop));

  dom.receiptNewBillBtn.addEventListener('click', () => {
    closeSheet(dom.receiptBackdrop);
    if (!Scanner.isRunning()) {
      initScanner();
    }
  });

  dom.receiptPrintBtn.addEventListener('click', async () => {
    if (!lastInvoice) return;
    dom.receiptPrintBtn.disabled = true;
    try {
      const result = await Print.print(lastInvoice);
      const label = { bluetooth: 'Bluetooth printer', usb: 'USB printer', browser: 'system print dialog' }[result.method];
      showToast(`Printing via ${label}…`, 'success', 2400);
    } catch (err) {
      showToast(err.message || 'Print failed.', 'error', 3200);
    } finally {
      dom.receiptPrintBtn.disabled = false;
    }
  });

  // ------------------------------------------------------------------
  // Button ripple effect (delegated, applies to every .btn)
  // ------------------------------------------------------------------
  document.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest('.btn');
    if (!btn || btn.disabled) return;

    const rect = btn.getBoundingClientRect();
    const ripple = document.createElement('span');
    const size = Math.max(rect.width, rect.height) * 1.4;
    ripple.className = 'ripple';
    ripple.style.width = `${size}px`;
    ripple.style.height = `${size}px`;
    ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
    ripple.style.top = `${e.clientY - rect.top - size / 2}px`;
    btn.appendChild(ripple);
    setTimeout(() => ripple.remove(), 600);
  });

  // ------------------------------------------------------------------
  // Long-press: hold a cart item briefly to open the detail sheet
  // (in addition to tap — supports accessibility / larger touch targets)
  // ------------------------------------------------------------------
  let longPressTimer = null;
  dom.cartList.addEventListener('touchstart', (e) => {
    const itemEl = e.target.closest('.cart-item');
    if (!itemEl) return;
    longPressTimer = setTimeout(() => {
      vibrate(35);
      openItemSheet(itemEl.dataset.barcode);
    }, 480);
  }, { passive: true });

  ['touchend', 'touchmove', 'touchcancel'].forEach((evt) => {
    dom.cartList.addEventListener(evt, () => clearTimeout(longPressTimer), { passive: true });
  });

  // ------------------------------------------------------------------
  // PWA: service worker registration
  // ------------------------------------------------------------------
  function registerServiceWorker() {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/service-worker.js').catch((err) => {
        console.warn('Service worker registration failed:', err);
      });
    }
  }

  // ------------------------------------------------------------------
  // Keep the layout correct across orientation changes / keyboard open
  // ------------------------------------------------------------------
  function setViewportHeightVar() {
    document.documentElement.style.setProperty('--app-vh', `${window.innerHeight}px`);
  }
  window.addEventListener('resize', setViewportHeightVar);
  window.addEventListener('orientationchange', setViewportHeightVar);
  setViewportHeightVar();

  // Re-render summary instantly on load in case a cart was restored
  // from a previous session via sessionStorage.
  function bootstrapCartFromStorage() {
    renderCart(Cart.getSummary());
  }

  // ------------------------------------------------------------------
  // Bootstrap
  // ------------------------------------------------------------------
  function bootstrap() {
    loadSettings();
    bootstrapCartFromStorage();
    registerServiceWorker();
    initScanner();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap);
  } else {
    bootstrap();
  }
})();
