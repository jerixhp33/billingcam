/**
 * scanner.js
 * ----------------------------------------------------------------------
 * Camera-based barcode scanning.
 *
 * Strategy:
 *   1. Try the native BarcodeDetector API (fast, hardware-accelerated
 *      on supporting Chromium browsers — Chrome, Edge, Samsung Internet,
 *      Brave on Android).
 *   2. If BarcodeDetector is unavailable (Safari/iOS, Firefox), fall
 *      back to the ZXing library (loaded via CDN script tag in
 *      index.html) running against canvas frames grabbed from <video>.
 *
 * Exposes a small event-driven API so app.js doesn't need to know which
 * engine is active. Permission is requested exactly once per session;
 * subsequent calls reuse the granted camera stream.
 * ----------------------------------------------------------------------
 */

const Scanner = (() => {
  const SUPPORTED_FORMATS = [
    'ean_13',
    'ean_8',
    'upc_a',
    'upc_e',
    'code_128',
    'code_39',
    'qr_code',
  ];

  let videoEl = null;
  let canvasEl = null;
  let stream = null;
  let detector = null; // native BarcodeDetector instance
  let zxingReader = null; // ZXing fallback reader
  let engine = null; // 'native' | 'zxing'
  let rafHandle = null;
  let zxingIntervalHandle = null;
  let running = false;
  let torchOn = false;
  let currentFacingMode = 'environment';
  let availableDevices = [];
  let currentDeviceId = null;

  let lastCode = null;
  let lastScanTime = 0;
  const DUPLICATE_WINDOW_MS = 1500; // suppress identical re-scans within this window

  const listeners = {
    scan: [],
    error: [],
    stateChange: [],
  };

  function on(event, cb) {
    if (listeners[event]) listeners[event].push(cb);
  }

  function emit(event, payload) {
    (listeners[event] || []).forEach((cb) => {
      try {
        cb(payload);
      } catch (err) {
        console.error(`Scanner listener error on '${event}':`, err);
      }
    });
  }

  // ------------------------------------------------------------------
  // Engine detection
  // ------------------------------------------------------------------
  function detectEngine() {
    if ('BarcodeDetector' in window) {
      engine = 'native';
      return 'native';
    }
    engine = 'zxing';
    return 'zxing';
  }

  // ------------------------------------------------------------------
  // Initialization
  // ------------------------------------------------------------------
  async function init(videoElement, canvasElement) {
    videoEl = videoElement;
    canvasEl = canvasElement;
    detectEngine();

    if (engine === 'native') {
      try {
        const supported = await window.BarcodeDetector.getSupportedFormats();
        const formats = SUPPORTED_FORMATS.filter((f) => supported.includes(f));
        detector = new window.BarcodeDetector({
          formats: formats.length ? formats : SUPPORTED_FORMATS,
        });
      } catch (err) {
        console.warn('Native BarcodeDetector init failed, falling back to ZXing:', err);
        engine = 'zxing';
      }
    }

    if (engine === 'zxing') {
      await initZXing();
    }

    return engine;
  }

  async function initZXing() {
    // ZXing is loaded globally via CDN script as `ZXing`.
    if (!window.ZXing) {
      await waitFor(() => !!window.ZXing, 4000);
    }
    if (!window.ZXing) {
      throw new Error('ZXing library failed to load.');
    }
    const hints = new Map();
    const formats = [
      window.ZXing.BarcodeFormat.EAN_13,
      window.ZXing.BarcodeFormat.EAN_8,
      window.ZXing.BarcodeFormat.UPC_A,
      window.ZXing.BarcodeFormat.UPC_E,
      window.ZXing.BarcodeFormat.CODE_128,
      window.ZXing.BarcodeFormat.CODE_39,
      window.ZXing.BarcodeFormat.QR_CODE,
    ];
    hints.set(window.ZXing.DecodeHintType.POSSIBLE_FORMATS, formats);
    zxingReader = new window.ZXing.BrowserMultiFormatReader(hints);
  }

  function waitFor(predicate, timeoutMs) {
    return new Promise((resolve) => {
      const start = Date.now();
      const check = () => {
        if (predicate() || Date.now() - start > timeoutMs) {
          resolve();
        } else {
          setTimeout(check, 100);
        }
      };
      check();
    });
  }

  // ------------------------------------------------------------------
  // Camera lifecycle
  // ------------------------------------------------------------------
  async function enumerateCameras() {
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      availableDevices = devices.filter((d) => d.kind === 'videoinput');
    } catch {
      availableDevices = [];
    }
    return availableDevices;
  }

  /**
   * Requests camera permission (once) and starts the preview + scan loop.
   * Throws on permission denial or no-camera-found so app.js can show
   * the appropriate state card.
   */
  async function start(options = {}) {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      throw new DOMException('Camera API not supported on this browser.', 'NotSupportedError');
    }

    emit('stateChange', { status: 'requesting-permission' });

    const constraints = {
      audio: false,
      video: {
        facingMode: options.facingMode || currentFacingMode,
        width: { ideal: 1280 },
        height: { ideal: 720 },
        advanced: [{ focusMode: 'continuous' }],
      },
    };

    if (options.deviceId) {
      delete constraints.video.facingMode;
      constraints.video.deviceId = { exact: options.deviceId };
    }

    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      emit('error', { type: 'permission', error: err });
      throw err;
    }

    videoEl.srcObject = stream;
    await videoEl.play().catch(() => {
      /* autoplay might need a user gesture on some browsers; video element
         has muted+playsinline so this should succeed in practice */
    });

    currentDeviceId = getActiveDeviceId();
    await enumerateCameras();

    running = true;
    emit('stateChange', { status: 'running', engine });

    if (engine === 'native') {
      scanLoopNative();
    } else {
      scanLoopZXing();
    }
  }

  function getActiveDeviceId() {
    if (!stream) return null;
    const track = stream.getVideoTracks()[0];
    if (!track) return null;
    const settings = track.getSettings();
    return settings.deviceId || null;
  }

  function stop() {
    running = false;
    if (rafHandle) cancelAnimationFrame(rafHandle);
    if (zxingIntervalHandle) clearInterval(zxingIntervalHandle);
    rafHandle = null;
    zxingIntervalHandle = null;

    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
    if (videoEl) {
      videoEl.srcObject = null;
    }
    torchOn = false;
  }

  async function restart(options = {}) {
    stop();
    await start(options);
  }

  // ------------------------------------------------------------------
  // Scan loops
  // ------------------------------------------------------------------
  function scanLoopNative() {
    if (!running) return;

    const tick = async () => {
      if (!running) return;
      if (videoEl.readyState >= 2) {
        try {
          const barcodes = await detector.detect(videoEl);
          if (barcodes && barcodes.length > 0) {
            handleDetection(barcodes[0].rawValue, barcodes[0].format);
          }
        } catch {
          /* transient decode errors are normal between frames */
        }
      }
      rafHandle = requestAnimationFrame(tick);
    };
    rafHandle = requestAnimationFrame(tick);
  }

  function scanLoopZXing() {
    if (!running) return;
    const ctx = canvasEl.getContext('2d', { willReadFrequently: true });

    zxingIntervalHandle = setInterval(() => {
      if (!running || videoEl.readyState < 2) return;
      const w = videoEl.videoWidth;
      const h = videoEl.videoHeight;
      if (!w || !h) return;

      canvasEl.width = w;
      canvasEl.height = h;
      ctx.drawImage(videoEl, 0, 0, w, h);

      try {
        const luminanceSource = new window.ZXing.HTMLCanvasElementLuminanceSource(canvasEl);
        const binaryBitmap = new window.ZXing.BinaryBitmap(
          new window.ZXing.HybridBinarizer(luminanceSource)
        );
        const result = zxingReader.decodeBitmap(binaryBitmap);
        if (result) {
          handleDetection(result.getText(), result.getBarcodeFormat());
        }
      } catch {
        /* NotFoundException on frames with no barcode — expected, ignore */
      }
    }, 180); // ~5-6 scans/sec is plenty for a held-still barcode and keeps CPU low
  }

  function handleDetection(rawValue, format) {
    if (!rawValue) return;
    const now = Date.now();

    if (rawValue === lastCode && now - lastScanTime < DUPLICATE_WINDOW_MS) {
      return; // duplicate suppression
    }

    lastCode = rawValue;
    lastScanTime = now;
    emit('scan', { code: rawValue, format: String(format || '').toLowerCase() });
  }

  /** Allows app.js to explicitly clear duplicate suppression (e.g. after manual entry of the same code). */
  function resetDuplicateGuard() {
    lastCode = null;
    lastScanTime = 0;
  }

  // ------------------------------------------------------------------
  // Torch (flashlight)
  // ------------------------------------------------------------------
  function isTorchSupported() {
    if (!stream) return false;
    const track = stream.getVideoTracks()[0];
    if (!track) return false;
    const capabilities = track.getCapabilities ? track.getCapabilities() : {};
    return !!capabilities.torch;
  }

  async function toggleTorch() {
    if (!stream) return false;
    const track = stream.getVideoTracks()[0];
    if (!track) return false;

    try {
      torchOn = !torchOn;
      await track.applyConstraints({ advanced: [{ torch: torchOn }] });
      return torchOn;
    } catch (err) {
      torchOn = !torchOn; // revert
      console.warn('Torch toggle failed:', err);
      return torchOn;
    }
  }

  // ------------------------------------------------------------------
  // Camera switching (front/back)
  // ------------------------------------------------------------------
  async function switchCamera() {
    await enumerateCameras();

    if (availableDevices.length > 1) {
      const currentIndex = availableDevices.findIndex((d) => d.deviceId === currentDeviceId);
      const nextIndex = (currentIndex + 1) % availableDevices.length;
      const nextDevice = availableDevices[nextIndex];
      await restart({ deviceId: nextDevice.deviceId });
      return;
    }

    // Fallback: toggle facingMode if device enumeration doesn't help
    // (some browsers report generic device labels without permission).
    currentFacingMode = currentFacingMode === 'environment' ? 'user' : 'environment';
    await restart({ facingMode: currentFacingMode });
  }

  function getEngine() {
    return engine;
  }

  function isRunning() {
    return running;
  }

  return {
    on,
    init,
    start,
    stop,
    restart,
    toggleTorch,
    isTorchSupported,
    switchCamera,
    getEngine,
    isRunning,
    resetDuplicateGuard,
  };
})();

window.Scanner = Scanner;
