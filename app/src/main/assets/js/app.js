(() => {
  'use strict';

  const DB_KEY = 'carta-wallet-cards';
  const isAndroid = typeof Android !== 'undefined';
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  const i18n = window.CartaI18n;
  const t = (key, params) => i18n.t(key, params);

  const CATEGORY_KEYS = {
    fedelta: 'category.loyalty',
    trasporti: 'category.ticket',
    documenti: 'category.document',
    altro: 'category.other'
  };

  const FORMAT_KEYS = {
    ean13: 'format.ean13', ean8: 'format.ean8', upc: 'format.upc', upce: 'format.upce',
    code128: 'format.code128', code39: 'format.code39', code93: 'format.code93',
    codabar: 'format.codabar', itf: 'format.itf',
    qr: 'format.qr', pdf417: 'format.pdf417', aztec: 'format.aztec',
    datamatrix: 'format.datamatrix'
  };

  const categoryLabel = category => t(CATEGORY_KEYS[category] || 'category.card');
  const formatLabel = format => FORMAT_KEYS[format] ? t(FORMAT_KEYS[format]) : '';

  const JSBARCODE_FORMATS = {
    ean13: 'EAN13', ean8: 'EAN8', code128: 'CODE128',
    code39: 'CODE39', upc: 'UPC', itf: 'ITF'
  };
  const BWIP_BCID = {
    code128: 'code128', upce: 'upce', code93: 'code93ext', codabar: 'rationalizedCodabar',
    pdf417: 'pdf417', aztec: 'azteccode', datamatrix: 'datamatrix'
  };

  const BACKUP_SCHEMA = 'loya-wallet-backup';
  const BACKUP_VERSION = 1;
  const BACKUP_LIMITS = Object.freeze({
    fileBytes: 64 * 1024 * 1024,
    cards: 1000,
    photos: 2000,
    photosPerCard: 50,
    imageBytes: 12 * 1024 * 1024,
    totalImageBytes: 56 * 1024 * 1024,
    imageSide: 6000,
    imagePixels: 16 * 1024 * 1024,
    sourceImageBytes: 32 * 1024 * 1024,
    sourceImageSide: 16000,
    sourceImagePixels: 80 * 1024 * 1024,
    nameLength: 200,
    codeLength: 16384,
    notesLength: 20000
  });
  const BACKUP_CATEGORIES = new Set(['fedelta', 'trasporti', 'documenti', 'altro']);
  const BACKUP_FORMATS = new Set(['ean13', 'ean8', 'upc', 'upce', 'code128', 'code39', 'code93', 'codabar', 'itf', 'qr', 'pdf417', 'aztec', 'datamatrix']);

  function backupError(code) {
    const error = new Error(code);
    error.code = code;
    return error;
  }

  function isBackupObject(value) {
    return value !== null && typeof value === 'object' && Object.prototype.toString.call(value) === '[object Object]';
  }

  function backupString(value, maxLength, allowEmpty = true) {
    if (typeof value !== 'string' || value.length > maxLength || (!allowEmpty && !value.trim())) {
      throw backupError('invalid');
    }
    return value;
  }

  function base64Bytes(encoded) {
    let binary;
    try { binary = atob(encoded); }
    catch (_) { throw backupError('invalid'); }
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }

  function asciiAt(bytes, offset, length) {
    if (offset < 0 || offset + length > bytes.length) return '';
    let value = '';
    for (let index = 0; index < length; index += 1) value += String.fromCharCode(bytes[offset + index]);
    return value;
  }

  function readUint16BE(bytes, offset) {
    return offset + 1 < bytes.length ? (bytes[offset] << 8) | bytes[offset + 1] : 0;
  }

  function readUint24LE(bytes, offset) {
    return offset + 2 < bytes.length ? bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) : -1;
  }

  function readUint32BE(bytes, offset) {
    if (offset + 3 >= bytes.length) return 0;
    return ((bytes[offset] * 0x1000000) + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]) >>> 0;
  }

  function readUint32LE(bytes, offset) {
    if (offset + 3 >= bytes.length) return -1;
    return (bytes[offset] + bytes[offset + 1] * 0x100 + bytes[offset + 2] * 0x10000 + bytes[offset + 3] * 0x1000000) >>> 0;
  }

  function jpegDimensions(bytes) {
    let offset = 2;
    const startOfFrame = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
    while (offset + 3 < bytes.length) {
      while (offset < bytes.length && bytes[offset] === 0xff) offset += 1;
      if (offset >= bytes.length) break;
      const marker = bytes[offset++];
      if (marker === 0xd9 || marker === 0xda) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
      const length = readUint16BE(bytes, offset);
      if (length < 2 || offset + length > bytes.length) return null;
      if (startOfFrame.has(marker)) {
        if (length < 7) return null;
        return { width: readUint16BE(bytes, offset + 5), height: readUint16BE(bytes, offset + 3) };
      }
      offset += length;
    }
    return null;
  }

  function webpDimensions(bytes) {
    const declaredSize = readUint32LE(bytes, 4);
    if (declaredSize < 4 || declaredSize + 8 !== bytes.length) return null;
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const type = asciiAt(bytes, offset, 4);
      const size = readUint32LE(bytes, offset + 4);
      const data = offset + 8;
      if (size < 0 || data + size > bytes.length) return null;
      if (type === 'VP8X' && size >= 10) {
        return { width: readUint24LE(bytes, data + 4) + 1, height: readUint24LE(bytes, data + 7) + 1 };
      }
      if (type === 'VP8 ' && size >= 10 && asciiAt(bytes, data + 3, 3) === '\u009d\u0001\u002a') {
        return { width: readUint16BE(new Uint8Array([bytes[data + 7], bytes[data + 6]]), 0) & 0x3fff,
          height: readUint16BE(new Uint8Array([bytes[data + 9], bytes[data + 8]]), 0) & 0x3fff };
      }
      if (type === 'VP8L' && size >= 5 && bytes[data] === 0x2f) {
        return {
          width: 1 + bytes[data + 1] + ((bytes[data + 2] & 0x3f) << 8),
          height: 1 + (bytes[data + 2] >> 6) + (bytes[data + 3] << 2) + ((bytes[data + 4] & 0x0f) << 10)
        };
      }
      offset = data + size + (size & 1);
    }
    return null;
  }

  function encodedImageDimensions(mime, bytes) {
    if (mime === 'jpeg') return jpegDimensions(bytes);
    if (mime === 'png') {
      if (bytes.length < 33 || asciiAt(bytes, 12, 4) !== 'IHDR') return null;
      return { width: readUint32BE(bytes, 16), height: readUint32BE(bytes, 20) };
    }
    return webpDimensions(bytes);
  }

  function validateBackupImage(dataUrl) {
    if (typeof dataUrl !== 'string') throw backupError('invalid');
    const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
    if (!match) throw backupError('invalid');
    const mime = match[1];
    const encoded = match[2];
    if (encoded.length % 4 !== 0) throw backupError('invalid');
    const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
    const bytes = (encoded.length / 4) * 3 - padding;
    if (bytes <= 0 || bytes > BACKUP_LIMITS.imageBytes) throw backupError('tooLarge');

    const decoded = base64Bytes(encoded);
    if (decoded.length !== bytes) throw backupError('invalid');
    const byte = index => decoded[index];
    const validMagic = mime === 'jpeg'
      ? byte(0) === 0xff && byte(1) === 0xd8 && byte(2) === 0xff
      : mime === 'png'
        ? byte(0) === 0x89 && asciiAt(decoded, 1, 3) === 'PNG' && byte(4) === 0x0d && byte(5) === 0x0a && byte(6) === 0x1a && byte(7) === 0x0a
        : asciiAt(decoded, 0, 4) === 'RIFF' && asciiAt(decoded, 8, 4) === 'WEBP';
    if (!validMagic) throw backupError('invalid');
    const dimensions = encodedImageDimensions(mime, decoded);
    if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0) throw backupError('invalid');
    if (dimensions.width > BACKUP_LIMITS.imageSide || dimensions.height > BACKUP_LIMITS.imageSide ||
      dimensions.width * dimensions.height > BACKUP_LIMITS.imagePixels) throw backupError('tooLarge');
    return { dataUrl, bytes, mime, width: dimensions.width, height: dimensions.height };
  }

  async function decodeBackupImage(checked) {
    const encoded = checked.dataUrl.slice(checked.dataUrl.indexOf(',') + 1);
    const blob = new Blob([base64Bytes(encoded)], { type: `image/${checked.mime}` });
    let width = 0;
    let height = 0;
    if (typeof createImageBitmap === 'function') {
      let bitmap;
      try {
        bitmap = await createImageBitmap(blob);
        width = bitmap.width;
        height = bitmap.height;
      } catch (_) {
        throw backupError('invalid');
      } finally {
        bitmap?.close?.();
      }
    } else {
      const url = URL.createObjectURL(blob);
      try {
        const dimensions = await new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
          image.onerror = () => reject(backupError('invalid'));
          image.src = url;
        });
        width = dimensions.width;
        height = dimensions.height;
      } finally {
        URL.revokeObjectURL(url);
      }
    }
    if (width <= 0 || height <= 0 || width > BACKUP_LIMITS.imageSide || height > BACKUP_LIMITS.imageSide ||
      width * height > BACKUP_LIMITS.imagePixels) throw backupError('tooLarge');
  }

  async function validateDecodedBackupImages(checked) {
    for (const card of checked.cards) {
      for (const photo of card.photos) await decodeBackupImage(validateBackupImage(photo));
    }
    return checked;
  }

  function validateBackupPayload(payload) {
    if (!isBackupObject(payload)) throw backupError('invalid');
    if (payload.schema !== BACKUP_SCHEMA) throw backupError('invalid');
    if (payload.version !== BACKUP_VERSION) throw backupError('unsupported');
    if (typeof payload.exportedAt !== 'string' || payload.exportedAt.length > 64 || !Number.isFinite(Date.parse(payload.exportedAt))) {
      throw backupError('invalid');
    }
    if (!Array.isArray(payload.cards) || payload.cards.length > BACKUP_LIMITS.cards) throw backupError('tooLarge');

    const ids = new Set();
    let imageCount = 0;
    let imageBytes = 0;
    const cleanCards = payload.cards.map(card => {
      if (!isBackupObject(card)) throw backupError('invalid');
      const id = backupString(card.id, 128, false);
      if (!/^[A-Za-z0-9_-]+$/.test(id) || ids.has(id)) throw backupError('invalid');
      ids.add(id);
      const name = backupString(card.name, BACKUP_LIMITS.nameLength, false);
      const category = backupString(card.category, 20, false);
      if (!BACKUP_CATEGORIES.has(category)) throw backupError('invalid');
      const code = backupString(card.code, BACKUP_LIMITS.codeLength);
      const format = backupString(card.format, 20);
      if (category === 'documenti') {
        if (code || format) throw backupError('invalid');
      } else if (!code || !BACKUP_FORMATS.has(format) || !isValidForFormat(code, format)) {
        throw backupError('invalid');
      }
      const color = backupString(card.color, 7, false);
      if (!/^#[0-9A-Fa-f]{6}$/.test(color)) throw backupError('invalid');
      const notes = backupString(card.notes, BACKUP_LIMITS.notesLength);
      if (!Array.isArray(card.photos) || card.photos.length > BACKUP_LIMITS.photosPerCard) throw backupError('tooLarge');
      const photos = card.photos.map(photo => {
        const checked = validateBackupImage(photo);
        imageCount += 1;
        imageBytes += checked.bytes;
        if (imageCount > BACKUP_LIMITS.photos || imageBytes > BACKUP_LIMITS.totalImageBytes) throw backupError('tooLarge');
        return checked.dataUrl;
      });
      if (!Number.isSafeInteger(card.createdAt) || card.createdAt < 0) throw backupError('invalid');
      return { id, name, category, code, format, color, notes, photos, createdAt: card.createdAt };
    });

    return { cards: cleanCards, cardCount: cleanCards.length, imageCount, imageBytes };
  }

  function parseBackupText(text) {
    if (typeof text !== 'string' || text.length > BACKUP_LIMITS.fileBytes) throw backupError('tooLarge');
    let payload;
    try { payload = JSON.parse(text); }
    catch (_) { throw backupError('invalid'); }
    return validateBackupPayload(payload);
  }

  window.LoyaBackupValidation = Object.freeze({
    schema: BACKUP_SCHEMA,
    version: BACKUP_VERSION,
    limits: BACKUP_LIMITS,
    validateImage: validateBackupImage,
    validateDecodedImages: validateDecodedBackupImages,
    validate: validateBackupPayload,
    parse: parseBackupText
  });

  function loadCards() {
    const raw = localStorage.getItem(DB_KEY);
    try { return JSON.parse(raw || '[]'); }
    catch (_) {
      // Unreadable data: keep a copy aside before a new save writes over it.
      try { localStorage.setItem(`${DB_KEY}-unreadable`, raw); } catch (__) {}
      return [];
    }
  }

  let cards = isAndroid ? [] : normaliseCards(loadCards());
  let currentFilter = 'all';
  let currentCardId = null;
  let editingCardId = null;
  let currentFormKind = 'card';
  let photosData = [];
  let originalPhotosData = [];
  let formNewMedia = new Set();
  let scannerStream = null;
  let scannerAnimation = null;
  let scannerBusy = false;
  let documentScannerBusy = false;
  let chosenFormat = null;
  let toastTimer = null;
  let pendingBackupImport = null;
  let backupImportBusy = false;

  const cardsList = $('#cards-list');
  const emptyState = $('#empty-state');
  const searchInput = $('#search-input');
  const modalAdd = $('#modal-add');
  const modalScanner = $('#modal-scanner');
  const modalDetail = $('#modal-detail');
  const modalConfirm = $('#modal-confirm');
  const modalProject = $('#modal-project');
  const modalBackupImport = $('#modal-backup-import');

  function normaliseCards(input) {
    if (!Array.isArray(input)) return [];
    return input.filter(Boolean).map((card) => ({
      id: card.id || genId(),
      name: String(card.name || t('name.unnamed')),
      category: card.category || 'altro',
      code: String(card.code || ''),
      format: card.format || (card.code ? smartDetectFormat(String(card.code), null) : 'code128'),
      color: card.color || '#123C34',
      notes: String(card.notes || ''),
      photos: Array.isArray(card.photos) ? card.photos.filter(Boolean) : (card.photo ? [card.photo] : []),
      createdAt: card.createdAt || Date.now()
    }));
  }

  window._injectCards = function(json) {
    try { cards = normaliseCards(JSON.parse(json)); }
    catch (_) { cards = []; }
    migrateLegacyImages();
    render();
  };

  function migrateLegacyImages() {
    if (!isAndroid || typeof Android.storeImage !== 'function') return;
    let changed = false;
    cards.forEach(card => {
      card.photos = card.photos.map(src => {
        if (typeof src !== 'string' || !src.startsWith('data:image/')) return src;
        const stored = Android.storeImage(src);
        if (stored) { changed = true; return stored; }
        return src;
      });
    });
    if (changed) save();
  }

  // ---- Durable web storage (PWA) -------------------------------------------
  // localStorage alone is capped at about 5 MB in Safari, so a few document
  // photos were enough to make saves fail on iPhone. The PWA now keeps the
  // wallet in IndexedDB (much larger quota) and mirrors it to localStorage only
  // while it still fits. Android keeps using its native private storage.
  const IDB_NAME = 'loya-wallet';
  const IDB_STORE = 'kv';
  let idbPromise = null;
  let webWriteQueue = Promise.resolve();
  let durableStorageReady = isAndroid;
  let savedBeforeDurableLoad = false;

  function openWalletDb() {
    if (!idbPromise) {
      idbPromise = new Promise((resolve, reject) => {
        if (typeof indexedDB === 'undefined') { reject(new Error('IndexedDB unavailable')); return; }
        const request = indexedDB.open(IDB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(IDB_STORE);
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => { db.close(); idbPromise = null; };
          resolve(db);
        };
        request.onerror = () => reject(request.error || new Error('IndexedDB open failed'));
        request.onblocked = () => reject(new Error('IndexedDB blocked'));
      }).catch(error => { idbPromise = null; throw error; });
    }
    return idbPromise;
  }

  async function idbRequest(mode, run) {
    const db = await openWalletDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, mode);
      const request = run(tx.objectStore(IDB_STORE));
      let result;
      request.onsuccess = () => { result = request.result; };
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error || request.error || new Error('IndexedDB transaction failed'));
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  }

  function mirrorToLocalStorage(json) {
    try {
      localStorage.setItem(DB_KEY, json);
      return true;
    } catch (_) {
      // Too big for localStorage: drop the stale mirror so an old copy can
      // never be shown; IndexedDB holds the authoritative wallet.
      try { localStorage.removeItem(DB_KEY); } catch (__) {}
      return false;
    }
  }

  // Writes are queued so they reach the disk in the order they were made.
  function writeWebStore(json) {
    const write = webWriteQueue.then(async () => {
      let durable = false;
      try {
        await idbRequest('readwrite', store => store.put(json, DB_KEY));
        durable = true;
      } catch (_) { /* fall back to localStorage below */ }
      const mirrored = mirrorToLocalStorage(json);
      if (!durable && !mirrored) {
        const error = new Error('No storage available');
        error.name = 'QuotaExceededError';
        throw error;
      }
    });
    webWriteQueue = write.catch(() => {});
    return write;
  }

  async function initDurableStorage() {
    try {
      const stored = await idbRequest('readonly', store => store.get(DB_KEY));
      if (typeof stored === 'string' && !savedBeforeDurableLoad) {
        const durableCards = normaliseCards(JSON.parse(stored));
        if (JSON.stringify(durableCards) !== JSON.stringify(cards)) {
          cards = durableCards;
          render();
        }
      } else if (typeof stored !== 'string' && cards.length) {
        // First launch after this update: move the existing wallet over.
        await writeWebStore(JSON.stringify(cards));
      }
    } catch (_) { /* IndexedDB unavailable: localStorage stays in use */ }
    durableStorageReady = true;
    render();
    try {
      if (navigator.storage && navigator.storage.persist && !(await navigator.storage.persisted())) {
        await navigator.storage.persist();
      }
    } catch (_) {}
  }

  function save() {
    const json = JSON.stringify(cards);
    if (isAndroid) {
      try { localStorage.setItem(DB_KEY, json); } catch (_) {}
      if (typeof Android.saveData === 'function') Android.saveData(DB_KEY, json);
      return;
    }
    if (!durableStorageReady) savedBeforeDurableLoad = true;
    writeWebStore(json).catch(() => showToast(t('toast.saveFailed')));
  }

  function genId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  }

  function escHtml(value) {
    const node = document.createElement('div');
    node.textContent = value == null ? '' : String(value);
    return node.innerHTML;
  }

  function escAttr(value) {
    return escHtml(value).replace(/`/g, '&#96;');
  }

  function cardPhotos(card) {
    return Array.isArray(card.photos) ? card.photos : (card.photo ? [card.photo] : []);
  }

  function isLocalMedia(src) {
    if (typeof src !== 'string') return false;
    try {
      const url = new URL(src);
      return url.protocol === 'https:'
        && url.hostname === 'media.cartawallet.local'
        && !url.port && !url.username && !url.password
        && !url.search && !url.hash
        && /^\/[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(url.pathname);
    } catch (_) {
      return false;
    }
  }

  function deleteLocalMedia(src) {
    if (isAndroid && isLocalMedia(src) && typeof Android.deleteImage === 'function') {
      Android.deleteImage(src);
    }
  }

  function render() {
    const query = searchInput.value.toLocaleLowerCase(i18n.language).trim();
    const filtered = cards.filter(card => {
      const categoryMatch = currentFilter === 'all' || card.category === currentFilter;
      const haystack = `${card.name} ${card.code || ''} ${card.notes || ''}`.toLocaleLowerCase(i18n.language);
      return categoryMatch && (!query || haystack.includes(query));
    });

    cardsList.querySelectorAll('.wallet-item,.no-results').forEach(node => node.remove());
    cardsList.classList.toggle('document-grid', currentFilter === 'documenti');
    $('#view-eyebrow').textContent = t('library.eyebrow');
    $('#view-title').textContent = currentFilter === 'documenti' ? t('library.documents') : currentFilter === 'trasporti' ? t('library.tickets') : t('library.wallet');
    searchInput.placeholder = currentFilter === 'documenti' ? t('search.documents') : currentFilter === 'trasporti' ? t('search.tickets') : t('search.wallet');
    $('#items-count').textContent = filtered.length === cards.length
      ? `${cards.length} ${t(cards.length === 1 ? 'count.item' : 'count.items')}`
      : t('count.filtered', { shown: filtered.length, total: cards.length });
    // Who already has cards opens Loya to use one: the introduction steps aside.
    document.body.classList.toggle('has-cards', cards.length > 0);

    const walletEmpty = cards.length === 0;
    // Until the PWA has read IndexedDB, "empty" may just mean "not loaded yet".
    emptyState.classList.toggle('hidden', !walletEmpty || !durableStorageReady);
    if (walletEmpty) {
      $('#empty-title').textContent = t('empty.title');
      $('#empty-copy').textContent = t('empty.copy');
      $('#empty-action').textContent = t(currentFilter === 'documenti' ? 'empty.document' : 'empty.first');
    }

    if (!walletEmpty && filtered.length === 0) {
      const noResults = document.createElement('p');
      noResults.className = 'no-results';
      noResults.textContent = currentFilter === 'documenti'
        ? t('results.noDocuments')
        : currentFilter === 'trasporti' ? t('results.noTickets') : t('results.none');
      cardsList.appendChild(noResults);
      return;
    }

    filtered.forEach(card => {
      const isDocument = card.category === 'documenti';
      const item = document.createElement('article');
      item.className = isDocument ? 'document-item wallet-item' : 'card-item wallet-item';
      item.dataset.id = card.id;
      item.tabIndex = 0;
      item.setAttribute('role', 'button');

      if (isDocument) {
        const photos = cardPhotos(card);
        const preview = photos.length
          ? `<img src="${escAttr(photos[0])}" alt="" loading="lazy" decoding="async">`
          : `<span class="document-placeholder"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/></svg></span>`;
        item.innerHTML = `<div class="document-preview">${preview}</div><div class="document-info"><h3>${escHtml(card.name)}</h3><span>${photos.length} ${t(photos.length === 1 ? 'count.page' : 'count.pages')}</span></div>`;
      } else {
        item.style.setProperty('--card-color', readableColor(card.color));
        item.innerHTML = `
          <div class="card-top">
            <span class="card-monogram" aria-hidden="true">${escHtml(card.name.charAt(0))}</span>
            <span class="card-copy"><h3>${escHtml(card.name)}</h3><span>${categoryLabel(card.category)}</span></span>
            <svg class="card-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m9 18 6-6-6-6"/></svg>
          </div>
          <div class="card-code-preview"><span class="fake-bars"></span><small>${escHtml(card.code)}</small></div>`;
      }
      item.addEventListener('click', () => openDetail(card.id));
      item.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openDetail(card.id); }
      });
      cardsList.appendChild(item);
    });
  }

  function markTabs() {
    $$('.tab').forEach(tab => {
      tab.classList.toggle('active', tab.dataset.cat === currentFilter);
      tab.setAttribute('aria-pressed', String(tab.dataset.cat === currentFilter));
    });
  }
  markTabs();
  $$('.tab').forEach(tab => tab.addEventListener('click', () => {
    currentFilter = tab.dataset.cat;
    markTabs();
    render();
  }));
  searchInput.addEventListener('input', render);

  $('#btn-quick-card').addEventListener('click', () => openAdd('card', true));
  $('#btn-quick-document').addEventListener('click', () => openAdd('document', true));
  $('#btn-add').addEventListener('click', () => openAdd(currentFilter === 'documenti' ? 'document' : 'card', false));
  $('#empty-action').addEventListener('click', () => openAdd(currentFilter === 'documenti' ? 'document' : 'card', true));
  $('#btn-project').addEventListener('click', () => modalProject.classList.remove('hidden'));
  $('.close-project').addEventListener('click', () => modalProject.classList.add('hidden'));
  modalProject.addEventListener('click', event => {
    if (event.target === modalProject) modalProject.classList.add('hidden');
  });

  function backupFileName() {
    return `loya-backup-${new Date().toISOString().slice(0, 10)}.json`;
  }

  function setBackupExportBusy(busy) {
    const button = $('#btn-export-backup');
    button.disabled = busy;
    button.textContent = t(busy ? 'backup.exporting' : 'backup.export');
  }

  function backupToastKey(error) {
    if (error?.code === 'tooLarge') return 'toast.backupTooLarge';
    if (error?.code === 'unsupported') return 'toast.backupUnsupported';
    return 'toast.backupReadError';
  }

  async function portablePwaPhoto(photo) {
    try {
      const checked = validateBackupImage(photo);
      await decodeBackupImage(checked);
      return checked.dataUrl;
    } catch (_) {
      if (typeof photo !== 'string' || !/^data:image\//i.test(photo)) throw backupError('invalid');
      return compressImage(photo);
    }
  }

  // The backup format is strict. Cards saved by older versions (or with a very
  // long name) may not fit it exactly: they are adjusted in the exported copy,
  // so that one odd card can never leave the whole wallet without a backup.
  function portableCard(card, usedIds) {
    let id = String(card.id || '');
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(id) || usedIds.has(id)) id = genId();
    usedIds.add(id);
    const code = String(card.code || '').slice(0, BACKUP_LIMITS.codeLength);
    let category = BACKUP_CATEGORIES.has(card.category) ? card.category : 'altro';
    if (!code) category = 'documenti';
    const isDocument = category === 'documenti';
    return {
      id,
      name: String(card.name || '').trim().slice(0, BACKUP_LIMITS.nameLength) || t('name.unnamed'),
      category,
      code: isDocument ? '' : code,
      format: isDocument ? '' : (isValidForFormat(code, card.format) ? card.format : smartDetectFormat(code, null)),
      color: /^#[0-9A-Fa-f]{6}$/.test(card.color) ? card.color : '#123C34',
      notes: [isDocument && code ? code : '', String(card.notes || '')].filter(Boolean).join('\n').slice(0, BACKUP_LIMITS.notesLength),
      createdAt: Number.isSafeInteger(card.createdAt) && card.createdAt >= 0 ? card.createdAt : Date.now()
    };
  }

  async function pwaBackupPayload() {
    const portableCards = [];
    const usedIds = new Set();
    for (const card of cards) {
      const photos = [];
      try {
        for (const photo of cardPhotos(card)) photos.push(await portablePwaPhoto(photo));
      } catch (error) {
        error.cardName = card.name;
        throw error;
      }
      portableCards.push({ ...portableCard(card, usedIds), photos });
    }
    const payload = {
      schema: BACKUP_SCHEMA,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      source: 'pwa',
      cards: portableCards
    };
    const checked = validateBackupPayload(payload);
    await validateDecodedBackupImages(checked);
    payload.cards = checked.cards;
    return payload;
  }

  function downloadBackup(payload) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    if (blob.size > BACKUP_LIMITS.fileBytes) throw backupError('tooLarge');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = backupFileName();
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  $('#btn-export-backup').addEventListener('click', async () => {
    setBackupExportBusy(true);
    if (isAndroid && typeof Android.exportBackup === 'function') {
      let started = false;
      try {
        const usedIds = new Set();
        const portable = cards.map(card => ({ ...portableCard(card, usedIds), photos: cardPhotos(card) }));
        started = Android.exportBackup(JSON.stringify(portable), new Date().toISOString(), backupFileName()) === true;
      } catch (_) {}
      if (!started) {
        setBackupExportBusy(false);
        showToast(t('toast.backupError'));
      }
      return;
    }

    try {
      downloadBackup(await pwaBackupPayload());
      showToast(t('toast.backupCreated'));
    } catch (error) {
      showToast(error?.code === 'tooLarge' ? t('toast.backupTooLarge')
        : error?.cardName ? t('toast.backupCardError', { name: error.cardName }) : t('toast.backupError'));
    } finally {
      setBackupExportBusy(false);
    }
  });

  window._onNativeBackupExported = function() {
    setBackupExportBusy(false);
    showToast(t('toast.backupCreated'));
  };
  window._onNativeBackupExportCancelled = function() {
    setBackupExportBusy(false);
    showToast(t('toast.backupCancelled'));
  };
  window._onNativeBackupExportError = function() {
    setBackupExportBusy(false);
    showToast(t('toast.backupError'));
  };

  function readBackupFile(file) {
    if (typeof file.text === 'function') return file.text();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('read'));
      reader.readAsText(file, 'UTF-8');
    });
  }

  function updateBackupImportSummary() {
    if (!pendingBackupImport) return;
    $('#backup-import-summary').textContent = t('backup.summary', {
      items: pendingBackupImport.cardCount,
      images: pendingBackupImport.imageCount
    });
  }

  function closeBackupImport() {
    pendingBackupImport = null;
    modalBackupImport.classList.add('hidden');
    $('#btn-confirm-import').disabled = false;
    $('#btn-cancel-import').disabled = false;
  }

  $('#btn-import-backup').addEventListener('click', () => {
    if (!backupImportBusy) $('#backup-file-input').click();
  });
  $('#backup-file-input').addEventListener('change', async event => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    if (backupImportBusy) {
      input.value = '';
      return;
    }
    backupImportBusy = true;
    $('#btn-import-backup').disabled = true;
    try {
      if (file.size > BACKUP_LIMITS.fileBytes) throw backupError('tooLarge');
      pendingBackupImport = await validateDecodedBackupImages(parseBackupText(await readBackupFile(file)));
      updateBackupImportSummary();
      modalBackupImport.classList.remove('hidden');
    } catch (error) {
      pendingBackupImport = null;
      showToast(t(backupToastKey(error)));
    } finally {
      input.value = '';
      backupImportBusy = false;
      $('#btn-import-backup').disabled = false;
    }
  });

  $('#btn-cancel-import').addEventListener('click', closeBackupImport);
  async function persistRestoredCards(restoredCards, previousCards) {
    const restoredJson = JSON.stringify(restoredCards);
    if (!isAndroid) {
      // A single IndexedDB put is atomic: on failure the previous wallet stays.
      await writeWebStore(restoredJson);
      return;
    }
    const previousJson = JSON.stringify(previousCards);
    const previousLocalValue = localStorage.getItem(DB_KEY);
    try {
      localStorage.setItem(DB_KEY, restoredJson);
      if (isAndroid && typeof Android.saveData === 'function' && Android.saveData(DB_KEY, restoredJson) !== true) {
        throw backupError('storage');
      }
    } catch (error) {
      try {
        if (previousLocalValue === null) localStorage.removeItem(DB_KEY);
        else localStorage.setItem(DB_KEY, previousLocalValue);
      } catch (_) {}
      if (isAndroid && typeof Android.saveData === 'function') {
        try { Android.saveData(DB_KEY, previousJson); } catch (_) {}
      }
      throw error;
    }
  }

  $('#btn-confirm-import').addEventListener('click', async () => {
    if (!pendingBackupImport) return;
    const confirmButton = $('#btn-confirm-import');
    const cancelButton = $('#btn-cancel-import');
    confirmButton.disabled = true;
    cancelButton.disabled = true;

    const previousCards = cards;
    const newlyStoredMedia = [];
    let restoredCards;
    try {
      restoredCards = pendingBackupImport.cards.map(card => ({
        ...card,
        photos: card.photos.map(dataUrl => {
          if (!isAndroid) return dataUrl;
          if (typeof Android.storeImage !== 'function') throw backupError('storage');
          const stored = Android.storeImage(dataUrl);
          if (!isLocalMedia(stored)) throw backupError('storage');
          newlyStoredMedia.push(stored);
          return stored;
        })
      }));

      await persistRestoredCards(restoredCards, previousCards);
    } catch (error) {
      newlyStoredMedia.forEach(photo => {
        try { deleteLocalMedia(photo); } catch (_) {}
      });
      showToast(t(error?.name === 'QuotaExceededError' ? 'toast.backupStorageFull' : 'toast.backupRestoreError'));
      confirmButton.disabled = false;
      cancelButton.disabled = false;
      return;
    }

    // Persistence is committed at this point. Cleanup and painting are intentionally
    // best-effort: a cosmetic or file-removal error must never report a failed restore.
    cards = restoredCards;
    pendingBackupImport = null;
    modalBackupImport.classList.add('hidden');
    previousCards.forEach(card => cardPhotos(card).forEach(photo => {
      try { deleteLocalMedia(photo); } catch (_) {}
    }));
    try { render(); } catch (_) {}
    showToast(t('toast.backupRestored'));
    confirmButton.disabled = false;
    cancelButton.disabled = false;
  });

  function updateLanguageControls() {
    $('#btn-language').textContent = i18n.language === 'it' ? 'EN' : 'IT';
    $$('.language-options [data-language]').forEach(button => {
      button.classList.toggle('active', button.dataset.language === i18n.language);
      button.setAttribute('aria-pressed', String(button.dataset.language === i18n.language));
    });
  }

  $('#btn-language').addEventListener('click', () => i18n.toggle());
  $$('.language-options [data-language]').forEach(button => {
    button.addEventListener('click', () => i18n.setLanguage(button.dataset.language));
  });

  window.addEventListener('carta:languagechange', () => {
    updateLanguageControls();
    updateBackupImportSummary();
    setBackupExportBusy($('#btn-export-backup').disabled);
    render();
    setFormKind(currentFormKind);
    renderPhotoThumbs();
    setScanBusy(scannerBusy);
    setDocumentScanBusy(documentScannerBusy);
    setDetectedFormat($('#card-format').value);
    if (!modalDetail.classList.contains('hidden') && currentCardId) openDetail(currentCardId);
  });

  function openAdd(kind, startScan) {
    editingCardId = null;
    resetForm();
    setFormKind(kind);
    savedForm = formSnapshot();
    modalAdd.classList.remove('hidden');
    if (startScan) setTimeout(() => kind === 'document' ? startDocumentScan() : startBarcodeScan(), 180);
  }

  function closeAdd(commit = false) {
    if (!commit) {
      formNewMedia.forEach(deleteLocalMedia);
    }
    formNewMedia.clear();
    modalAdd.classList.add('hidden');
    resetForm();
  }

  // Closing the form asks first, but only when something would really be lost.
  let savedForm = '';
  function formSnapshot() {
    return JSON.stringify([
      $('#card-name').value, $('#card-code').value, $('#card-category').value, $('#card-notes').value,
      $('#card-format').value, $('.color-dot.active')?.dataset.color, photosData
    ]);
  }
  function requestCloseAdd() {
    if (formSnapshot() === savedForm) { closeAdd(false); return; }
    askConfirm({
      title: t('discard.title'), copy: t('discard.copy'),
      yes: t('discard.leave'), no: t('discard.stay'),
      action: () => closeAdd(false)
    });
  }

  $('.close-add').addEventListener('click', requestCloseAdd);
  modalAdd.addEventListener('click', event => { if (event.target === modalAdd) requestCloseAdd(); });

  $$('.entry-type').forEach(button => button.addEventListener('click', () => setFormKind(button.dataset.kind)));
  function setFormKind(kind) {
    currentFormKind = kind;
    const isDocument = kind === 'document';
    $$('.entry-type').forEach(button => {
      button.classList.toggle('active', button.dataset.kind === kind);
      button.setAttribute('aria-pressed', String(button.dataset.kind === kind));
    });
    $$('.card-only').forEach(node => node.classList.toggle('hidden', isDocument));
    $('#document-presets').classList.toggle('hidden', !isDocument);
    $('#btn-scan-document').classList.toggle('hidden', !isDocument);
    $('#photo-label').textContent = t(isDocument ? 'form.documentPages' : 'form.imagesOptional');
    $('#form-eyebrow').textContent = t(isDocument ? 'form.newDocumentEyebrow' : 'form.newCardEyebrow');
    $('#form-title').textContent = editingCardId ? t('form.edit') : t(isDocument ? 'form.archiveDocument' : 'form.add');
    $('#btn-save').textContent = editingCardId ? t('form.saveChanges') : t(isDocument ? 'form.saveDocument' : 'form.saveCardTicket');
    $('#card-name').placeholder = t(isDocument ? 'form.documentNamePlaceholder' : 'form.cardNamePlaceholder');
    if (isDocument) $('#card-category').value = 'fedelta';
  }

  $$('#document-presets button').forEach(button => button.addEventListener('click', () => {
    $('#card-name').value = t(`preset.${button.dataset.preset}`);
  }));

  // White text needs a dark enough background: coral and ochre are shown a little
  // deeper. The saved colour does not change.
  const readableColors = new Map();
  function readableColor(color) {
    if (!/^#[0-9A-Fa-f]{6}$/.test(color)) return color;
    if (!readableColors.has(color)) {
      let rgb = [1, 3, 5].map(at => parseInt(color.slice(at, at + 2), 16));
      const contrast = () => {
        const [r, g, b] = rgb.map(value => (value / 255 <= .04045 ? value / 255 / 12.92 : ((value / 255 + .055) / 1.055) ** 2.4));
        return 1.05 / (.2126 * r + .7152 * g + .0722 * b + .05);
      };
      while (contrast() < 4.7) rgb = rgb.map(value => value * .97);
      readableColors.set(color, `rgb(${rgb.map(Math.round).join(',')})`);
    }
    return readableColors.get(color);
  }
  $$('.color-dot').forEach(dot => dot.style.setProperty('--dot', readableColor(dot.dataset.color)));

  function chooseColor(color) {
    $$('.color-dot').forEach(dot => {
      dot.classList.toggle('active', dot.dataset.color === color);
      dot.setAttribute('aria-pressed', String(dot.dataset.color === color));
    });
  }
  $$('.color-dot').forEach(dot => dot.addEventListener('click', () => chooseColor(dot.dataset.color)));

  function resetForm() {
    $('#card-name').value = '';
    $('#card-code').value = '';
    $('#card-category').value = 'fedelta';
    $('#card-notes').value = '';
    $('#card-photo-input').value = '';
    chosenFormat = null;
    setDetectedFormat('');
    photosData = [];
    originalPhotosData = [];
    renderPhotoThumbs();
    chooseColor($('.color-dot').dataset.color);
    setScanBusy(false);
    setDocumentScanBusy(false);
  }

  function renderPhotoThumbs() {
    const container = $('#photos-thumbs');
    container.innerHTML = '';
    photosData.forEach((src, index) => {
      const wrap = document.createElement('div');
      wrap.className = 'photo-thumb';
      const pageLabel = index === 0 ? t('photo.front') : index === 1 ? t('photo.back') : t('photo.page', { number: index + 1 });
      wrap.innerHTML = `<img src="${escAttr(src)}" alt="${escAttr(t('photo.page', { number: index + 1 }))}"><button class="photo-thumb-remove" data-index="${index}" aria-label="${escAttr(t('photo.remove'))}">×</button><span class="photo-thumb-label">${escHtml(pageLabel)}</span>`;
      container.appendChild(wrap);
    });
    container.classList.toggle('hidden', photosData.length === 0);
    $('#photo-count').textContent = photosData.length ? `${photosData.length} ${t(photosData.length === 1 ? 'count.image' : 'count.images')}` : '';
    container.querySelectorAll('.photo-thumb-remove').forEach(button => button.addEventListener('click', event => {
      event.stopPropagation();
      const index = Number(button.dataset.index);
      const removed = photosData.splice(index, 1)[0];
      if (formNewMedia.has(removed)) {
        deleteLocalMedia(removed);
        formNewMedia.delete(removed);
      }
      renderPhotoThumbs();
    }));
  }

  $('#btn-add-photo').addEventListener('click', () => $('#card-photo-input').click());
  $('#card-photo-input').addEventListener('change', async event => {
    const file = event.target.files && event.target.files[0];
    if (!file) return;
    try {
      if (file.size <= 0 || file.size > BACKUP_LIMITS.sourceImageBytes) throw backupError('tooLarge');
      const source = await readFileAsDataUrl(file);
      photosData.push(await compressImage(source));
      renderPhotoThumbs();
    } catch (_) {
      showToast(t('toast.imageReadError'));
    }
    event.target.value = '';
  });

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function compressImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        if (img.naturalWidth <= 0 || img.naturalHeight <= 0 ||
          img.naturalWidth > BACKUP_LIMITS.sourceImageSide || img.naturalHeight > BACKUP_LIMITS.sourceImageSide ||
          img.naturalWidth * img.naturalHeight > BACKUP_LIMITS.sourceImagePixels) {
          reject(backupError('tooLarge'));
          return;
        }
        const maxSide = 1800;
        const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const context = canvas.getContext('2d', { alpha: false });
        if (!context) { reject(backupError('invalid')); return; }
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(img, 0, 0, canvas.width, canvas.height);
        try {
          const normalized = canvas.toDataURL('image/jpeg', .86);
          validateBackupImage(normalized);
          resolve(normalized);
        } catch (error) {
          reject(error);
        }
      };
      img.onerror = () => reject(backupError('invalid'));
      img.src = dataUrl;
    });
  }

  $('#card-name').maxLength = BACKUP_LIMITS.nameLength;
  $('#card-code').maxLength = BACKUP_LIMITS.codeLength;
  $('#card-notes').maxLength = BACKUP_LIMITS.notesLength;
  $('#btn-scan').addEventListener('click', startBarcodeScan);
  $('#card-code').addEventListener('input', () => {
    const value = $('#card-code').value.trim();
    setDetectedFormat(value ? smartDetectFormat(value, chosenFormat) : '');
  });

  // The guess can be wrong (the same digits can be ITF or Code 128): the person
  // holding the real card can choose, as long as the code allows that type.
  $('#card-format-choice').addEventListener('change', event => {
    const value = $('#card-code').value.trim();
    const choice = event.target.value;
    if (choice && value && !isValidForFormat(value, choice)) {
      showToast(t('toast.formatInvalid', { format: formatLabel(choice) }));
      setDetectedFormat($('#card-format').value);
      return;
    }
    chosenFormat = choice || null;
    setDetectedFormat(value ? smartDetectFormat(value, chosenFormat) : choice);
  });

  function setScanBusy(busy) {
    scannerBusy = busy;
    $('#btn-scan').classList.toggle('busy', busy);
    $('#btn-scan span').textContent = t(busy ? 'form.scanning' : 'form.scan');
    $('#scan-status').textContent = t(busy ? 'form.cameraOpen' : 'form.codeHint');
  }

  function startBarcodeScan() {
    if (scannerBusy) return;
    setScanBusy(true);
    if (isAndroid && typeof Android.scanBarcode === 'function') {
      Android.scanBarcode();
      return;
    }
    $('.scanner-content').classList.remove('no-camera');
    $('#scan-hint').textContent = t('scanner.hint');
    $('#btn-scan-photo').textContent = t('scanner.fromPhoto');
    modalScanner.classList.remove('hidden');
    startWebScanner();
  }

  window._onNativeBarcodeScan = function(value, format) {
    setScanBusy(false);
    onCodeScanned(String(value || ''), format || 'code128');
  };
  window._onNativeBarcodeScanCancelled = function() { setScanBusy(false); };

  const SCAN_FORMATS = Object.freeze([
    'ean_13', 'ean_8', 'code_128', 'code_39', 'code_93', 'codabar', 'upc_a', 'upc_e',
    'itf', 'qr_code', 'pdf417', 'aztec', 'data_matrix'
  ]);
  const CORE_SCAN_FORMATS = Object.freeze(['qr_code', 'ean_13', 'code_128']);
  let barcodeDetectorPromise = null;

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = true;
      script.onload = () => resolve();
      script.onerror = () => { script.remove(); reject(new Error(`Cannot load ${src}`)); };
      document.head.appendChild(script);
    });
  }

  // Safari on iPhone/iPad (and Firefox) has no native BarcodeDetector. In that
  // case we load an open-source ZXing-C++ WebAssembly implementation of the same
  // API. Both files are served by this site and cached offline by sw.js: no
  // scanner CDN or third-party server is contacted.
  async function resolveBarcodeDetector() {
    if (typeof window.BarcodeDetector === 'function') {
      try {
        const supported = window.BarcodeDetector.getSupportedFormats
          ? await window.BarcodeDetector.getSupportedFormats()
          : SCAN_FORMATS.slice();
        if (CORE_SCAN_FORMATS.every(format => supported.includes(format))) {
          return {
            Detector: window.BarcodeDetector,
            formats: SCAN_FORMATS.filter(format => supported.includes(format))
          };
        }
      } catch (_) { /* fall back to the bundled engine */ }
    }

    if (!window.BarcodeDetectionAPI) await loadScript('js/barcode-detector-ponyfill.js');
    const api = window.BarcodeDetectionAPI;
    if (!api || typeof api.BarcodeDetector !== 'function') throw new Error('Barcode engine unavailable');
    const wasmBase = new URL('js/', document.baseURI).href;
    await api.prepareZXingModule({
      overrides: {
        locateFile: (path, prefix) => (path.endsWith('.wasm') ? wasmBase + path : prefix + path)
      },
      fireImmediately: true
    });
    return { Detector: api.BarcodeDetector, formats: SCAN_FORMATS.slice() };
  }

  function getBarcodeDetector() {
    if (!barcodeDetectorPromise) {
      barcodeDetectorPromise = resolveBarcodeDetector().catch(error => {
        barcodeDetectorPromise = null;
        throw error;
      });
    }
    return barcodeDetectorPromise;
  }

  async function startWebScanner() {
    const video = $('#scanner-video');
    try {
      scannerStream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 }
        }, audio: false
      });
      video.srcObject = scannerStream;
      await video.play();

      const { Detector, formats } = await getBarcodeDetector();
      const detector = new Detector({ formats });
      let processing = false;
      let lastAnalysis = 0;
      const analyse = async timestamp => {
        if (!scannerStream) return;
        scannerAnimation = requestAnimationFrame(analyse);
        if (processing || timestamp - lastAnalysis < 90 || video.readyState < 2) return;
        processing = true;
        lastAnalysis = timestamp;
        try {
          const results = await detector.detect(video);
          const decoded = results.find(item => item.rawValue);
          if (decoded) onCodeScanned(decoded.rawValue, mapBarcodeFormat(decoded.format));
        } catch (_) {}
        processing = false;
      };
      scannerAnimation = requestAnimationFrame(analyse);
    } catch (_) {
      // No camera or no permission: the window stays, with the other way to do it.
      stopScanner();
      if (modalScanner.classList.contains('hidden')) return;
      $('.scanner-content').classList.add('no-camera');
      $('#scan-hint').textContent = t('scanner.noCamera');
    }
  }

  // Tickets often arrive as a screenshot: the same engine reads them too.
  async function codeFromImage(file) {
    const url = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      const { Detector, formats } = await getBarcodeDetector();
      const detector = new Detector({ formats });
      for (const maxSide of [2000, 1000]) {
        const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        const found = (await detector.detect(canvas)).find(item => item.rawValue);
        if (found) return found;
      }
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  $('#btn-scan-photo').addEventListener('click', () => $('#scan-photo-input').click());
  $('#scan-photo-input').addEventListener('change', async event => {
    const file = event.target.files && event.target.files[0];
    event.target.value = '';
    if (!file) return;
    const hint = $('#scan-hint').textContent;
    $('#btn-scan-photo').disabled = true;
    $('#scan-hint').textContent = t('scanner.reading');
    let found = null;
    try { found = await codeFromImage(file); } catch (_) {}
    $('#btn-scan-photo').disabled = false;
    $('#scan-hint').textContent = hint;
    if (modalScanner.classList.contains('hidden')) return;
    if (found) onCodeScanned(found.rawValue, mapBarcodeFormat(found.format));
    else showToast(t('toast.noCodeInPhoto'));
  });

  function onCodeScanned(code, format) {
    stopScanner();
    modalScanner.classList.add('hidden');
    if (format === 'codabar' && /^[0-9\-\$:/.+]+$/i.test(code)) code = `A${code}A`;
    const detected = smartDetectFormat(code, format);
    chosenFormat = detected;
    $('#card-code').value = code;
    setDetectedFormat(detected);
    const ticketDetected = looksLikeTicket(code, detected);
    if (ticketDetected) $('#card-category').value = 'trasporti';
    setScanBusy(false);
    showToast(t(ticketDetected ? 'toast.ticketRecognized' : 'toast.codeRecognized'));
    if (isAndroid && typeof Android.vibrate === 'function') Android.vibrate(80);
    else if (navigator.vibrate) navigator.vibrate(80);
  }

  function looksLikeTicket(code, format) {
    if (format === 'pdf417' || format === 'aztec') return true;
    return /\b(boarding|flight|ticket|bigliett|prenotazione|booking|pnr|trenitalia|italotreno|trainline)\b/i.test(code)
      || /^M1[A-Z0-9 ]{20,}/.test(code);
  }

  function stopScanner() {
    if (scannerAnimation) cancelAnimationFrame(scannerAnimation);
    scannerAnimation = null;
    if (scannerStream) scannerStream.getTracks().forEach(track => track.stop());
    scannerStream = null;
  }

  $('.close-scanner').addEventListener('click', () => {
    stopScanner(); modalScanner.classList.add('hidden'); setScanBusy(false);
  });
  modalScanner.addEventListener('click', event => {
    if (event.target === modalScanner) {
      stopScanner(); modalScanner.classList.add('hidden'); setScanBusy(false);
    }
  });

  $('#btn-scan-document').addEventListener('click', startDocumentScan);
  function setDocumentScanBusy(busy) {
    documentScannerBusy = busy;
    const button = $('#btn-scan-document');
    button.classList.toggle('busy', busy);
    const label = button.querySelector('strong');
    if (label) label.textContent = t(busy ? 'form.openingScanner' : 'quick.document.title');
  }

  function startDocumentScan() {
    setDocumentScanBusy(true);
    if (isAndroid && typeof Android.scanDocument === 'function') {
      Android.scanDocument();
    } else {
      setDocumentScanBusy(false);
      $('#card-photo-input').click();
    }
  }

  window._onNativeDocumentScan = function(urls) {
    setDocumentScanBusy(false);
    if (!Array.isArray(urls)) return;
    urls.filter(Boolean).forEach(url => {
      photosData.push(url);
      formNewMedia.add(url);
    });
    renderPhotoThumbs();
    showToast(urls.length === 1 ? t('toast.documentCaptured') : t('toast.pagesCaptured', { count: urls.length }));
  };
  window._onNativeDocumentScanError = function(message) {
    setDocumentScanBusy(false);
    if (message) showToast(message);
  };
  window._onNativeDocumentScanCancelled = function() { setDocumentScanBusy(false); };

  function persistPhoto(src) {
    if (!isAndroid || !src.startsWith('data:image/') || typeof Android.storeImage !== 'function') return src;
    return Android.storeImage(src) || src;
  }

  $('#btn-save').addEventListener('click', () => {
    const name = $('#card-name').value.trim();
    const isDocument = currentFormKind === 'document';
    const code = isDocument ? '' : $('#card-code').value.trim();
    if (!name) { shake($('#card-name')); showToast(t('toast.nameRequired')); return; }
    if (!isDocument && !code) { shake($('#card-code')); showToast(t('toast.codeRequired')); return; }
    if (isDocument && photosData.length === 0) {
      shake($('#btn-scan-document'));
      showToast(t('toast.imageRequired'));
      return;
    }

    const persistedPhotos = photosData.map(persistPhoto);
    const category = isDocument ? 'documenti' : $('#card-category').value;
    const format = isDocument ? '' : ($('#card-format').value || smartDetectFormat(code, null));
    const color = $('.color-dot.active')?.dataset.color || '#123C34';
    const notes = $('#card-notes').value.trim();
    const existing = cards.find(card => card.id === editingCardId);

    if (existing) {
      const removed = originalPhotosData.filter(src => !persistedPhotos.includes(src));
      removed.forEach(deleteLocalMedia);
      Object.assign(existing, { name, code, category, format, color, notes, photos: persistedPhotos });
    } else {
      cards.push({ id: genId(), name, code, category, format, color, notes, photos: persistedPhotos, createdAt: Date.now() });
    }

    formNewMedia.clear();
    save();
    render();
    closeAdd(true);
    showToast(t(existing ? 'toast.changesSaved' : (isDocument ? 'toast.documentSaved' : 'toast.cardSaved')));
  });

  function shake(element) {
    element.style.animation = 'none';
    element.offsetHeight;
    element.style.animation = 'shake .3s';
    setTimeout(() => { element.style.animation = ''; }, 500);
  }

  function isDigits(value) { return /^\d+$/.test(value); }
  function eanChecksumValid(code) {
    if (!isDigits(code)) return false;
    const digits = code.split('').map(Number);
    const check = digits.pop();
    let sum = 0;
    digits.reverse().forEach((number, index) => { sum += number * (index % 2 === 0 ? 3 : 1); });
    return ((10 - (sum % 10)) % 10) === check;
  }

  function isValidForFormat(code, format) {
    if (!code) return false;
    switch (format) {
      case 'ean13': return /^\d{13}$/.test(code) && eanChecksumValid(code);
      case 'ean8': return /^\d{8}$/.test(code) && eanChecksumValid(code);
      case 'upc': return /^\d{12}$/.test(code) && eanChecksumValid(code);
      case 'upce': return upceChecksumValid(code);
      case 'itf': return isDigits(code) && code.length % 2 === 0;
      case 'code39': return /^[0-9A-Z\-. $\/+%]+$/.test(code);
      case 'code93': return /^[\x00-\x7F]+$/.test(code);
      case 'codabar': return /^[A-D][0-9\-\$:/.+]+[A-D]$/i.test(code);
      case 'code128': case 'qr': case 'pdf417': case 'aztec': case 'datamatrix': return true;
      default: return false;
    }
  }

  function upceChecksumValid(code) {
    if (!/^\d{7,8}$/.test(code)) return false;
    const numberSystem = code[0];
    if (numberSystem !== '0' && numberSystem !== '1') return false;
    if (code.length === 7) return true;
    const full = code;
    const value = full.slice(1, 7);
    const check = full[7];
    let expanded;
    switch (value[5]) {
      case '0': case '1': case '2':
        expanded = numberSystem + value.slice(0, 2) + value[5] + '0000' + value.slice(2, 5) + check;
        break;
      case '3':
        expanded = numberSystem + value.slice(0, 3) + '00000' + value.slice(3, 5) + check;
        break;
      case '4':
        expanded = numberSystem + value.slice(0, 4) + '00000' + value[4] + check;
        break;
      default:
        expanded = numberSystem + value.slice(0, 5) + '0000' + value[5] + check;
    }
    return eanChecksumValid(expanded);
  }

  function smartDetectFormat(code, hint) {
    if (hint && isValidForFormat(code, hint)) return hint;
    if (/^\d{13}$/.test(code) && eanChecksumValid(code)) return 'ean13';
    if (/^\d{12}$/.test(code) && eanChecksumValid(code)) return 'upc';
    if (/^\d{8}$/.test(code) && eanChecksumValid(code)) return 'ean8';
    if (isDigits(code) && code.length % 2 === 0) return 'itf';
    // Links, long texts and accented letters do not fit in a readable barcode.
    if (/^[a-z][a-z0-9+.-]*:\S/i.test(code) || code.length > 48 || /[^\x00-\x7F]/.test(code)) return 'qr';
    return 'code128';
  }

  function mapBarcodeFormat(format) {
    return ({
      ean_13: 'ean13', ean_8: 'ean8', code_128: 'code128', code_39: 'code39',
      code_93: 'code93', codabar: 'codabar', upc_a: 'upc', upc_e: 'upce',
      itf: 'itf', qr_code: 'qr',
      pdf417: 'pdf417', aztec: 'aztec', data_matrix: 'datamatrix'
    })[format] || 'code128';
  }

  function setDetectedFormat(format) {
    const known = FORMAT_KEYS[format] ? format : '';
    $('#card-format').value = known;
    $('#format-badge-text').textContent = known ? formatLabel(known) : t('form.automatic');
    $('#format-badge').classList.toggle('detected', Boolean(known));
    $('#card-format-choice').value = known;
  }

  function tryRenderQr(container, code) {
    if (typeof QRCode === 'undefined') return false;
    try {
      const wrap = document.createElement('div');
      wrap.className = 'qr-wrap';
      container.appendChild(wrap);
      new QRCode(wrap, { text: code, width: 320, height: 320, colorDark: '#000', colorLight: '#fff', correctLevel: QRCode.CorrectLevel.M });
      return true;
    } catch (_) { container.innerHTML = ''; return false; }
  }

  function tryRenderBarcode(container, code, format) {
    if (typeof JsBarcode === 'undefined') return false;
    try {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      JsBarcode(svg, code, {
        format: JSBARCODE_FORMATS[format] || 'CODE128', width: 3, height: 112,
        displayValue: false, background: '#fff', lineColor: '#000', margin: 10,
        valid: valid => { if (!valid) throw new Error('invalid'); }
      });
      container.innerHTML = '';
      container.appendChild(svg);
      return true;
    } catch (_) { return false; }
  }

  let bwipPromise = null;
  function ensureBwip() {
    if (typeof bwipjs !== 'undefined') return Promise.resolve(true);
    if (bwipPromise) return bwipPromise;
    bwipPromise = new Promise(resolve => {
      const script = document.createElement('script');
      script.src = 'js/bwip-js-min.js';
      script.onload = () => resolve(true);
      script.onerror = () => { bwipPromise = null; resolve(false); };
      document.head.appendChild(script);
    });
    return bwipPromise;
  }

  async function tryRenderMatrix(container, code, format) {
    if (!BWIP_BCID[format] || !await ensureBwip() || typeof bwipjs === 'undefined') return false;
    try {
      let encodedText = code;
      if (format === 'codabar') {
        encodedText = encodedText.toUpperCase();
        if (!/^[A-D]/.test(encodedText)) encodedText = `A${encodedText}`;
        if (!/[A-D]$/.test(encodedText)) encodedText = `${encodedText}A`;
      }
      const wrap = document.createElement('div');
      wrap.className = 'matrix-wrap';
      wrap.innerHTML = bwipjs.toSVG({ bcid: BWIP_BCID[format], text: encodedText, scale: 4, backgroundcolor: 'ffffff', paddingwidth: 8, paddingheight: 8 });
      container.innerHTML = '';
      container.appendChild(wrap);
      return true;
    } catch (_) { return false; }
  }

  async function renderBarcode(container, code, format) {
    container.innerHTML = '';
    if (format === 'qr' && tryRenderQr(container, code)) return 'qr';
    if (BWIP_BCID[format]) {
      if (await tryRenderMatrix(container, code, format)) return format;
      return tryRenderQr(container, code) ? 'qr' : null;
    }
    const candidates = [];
    if (JSBARCODE_FORMATS[format]) candidates.push(format);
    const detected = smartDetectFormat(code, null);
    if (!candidates.includes(detected)) candidates.push(detected);
    if (!candidates.includes('code128')) candidates.push('code128');
    for (const candidate of candidates) if (tryRenderBarcode(container, code, candidate)) return candidate;
    return tryRenderQr(container, code) ? 'qr' : null;
  }

  function openDetail(id) {
    const card = cards.find(item => item.id === id);
    if (!card) return;
    currentCardId = id;
    const isDocument = card.category === 'documenti';
    const detail = $('.detail-content');
    detail.classList.toggle('detail-document', isDocument);
    detail.style.setProperty('--detail-color', isDocument ? '#edece6' : readableColor(card.color));
    $('#detail-name').textContent = card.name;
    $('#detail-category').textContent = categoryLabel(card.category);
    $('.barcode-pass').classList.toggle('hidden', isDocument);
    $('.brightness-hint').classList.toggle('hidden', isDocument);
    $('#detail-code').textContent = card.code || '';
    $('#barcode-display').innerHTML = '';

    if (!isDocument && card.code) {
      const display = $('#barcode-display');
      renderBarcode(display, card.code, card.format).then(drawn => {
        if (!drawn && currentCardId === id) display.textContent = t('detail.noCode');
      });
    }

    const photoContainer = $('#detail-photo-container');
    photoContainer.innerHTML = '';
    const photos = cardPhotos(card);
    photos.forEach((src, index) => {
      const label = document.createElement('p');
      label.className = 'detail-photo-label';
      label.textContent = index === 0 ? t('photo.front') : index === 1 ? t('photo.back') : t('photo.page', { number: index + 1 });
      const img = document.createElement('img');
      img.src = src;
      img.alt = label.textContent;
      img.className = 'detail-photo-img';
      img.tabIndex = 0;
      img.setAttribute('role', 'button');
      img.addEventListener('click', () => openPhotoZoom(src, label.textContent));
      img.addEventListener('keydown', event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openPhotoZoom(src, label.textContent); }
      });
      photoContainer.append(label, img);
    });
    photoContainer.classList.toggle('hidden', photos.length === 0);
    $('#detail-notes').textContent = card.notes || '';
    $('#detail-notes').classList.toggle('hidden', !card.notes);
    modalDetail.classList.remove('hidden');
    if (!isDocument && isAndroid && typeof Android.setMaxBrightness === 'function') Android.setMaxBrightness();
    if (!isAndroid) {
      // A web page cannot raise the brightness, but it can keep the screen on.
      $('.brightness-hint').textContent = t('detail.brightnessWeb');
      if (!isDocument) keepScreenOn();
    }
  }

  let screenLock = null;
  async function keepScreenOn() {
    if (!navigator.wakeLock || screenLock) return;
    try {
      const lock = await navigator.wakeLock.request('screen');
      if (modalDetail.classList.contains('hidden')) { lock.release(); return; }
      screenLock = lock;
      lock.addEventListener('release', () => { if (screenLock === lock) screenLock = null; });
    } catch (_) { /* low battery or not allowed: the code is still shown */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !isAndroid && !modalDetail.classList.contains('hidden')
      && !$('.barcode-pass').classList.contains('hidden')) keepScreenOn();
  });

  function closeDetail() {
    modalDetail.classList.add('hidden');
    screenLock?.release().catch(() => {});
    if (isAndroid && typeof Android.restoreBrightness === 'function') Android.restoreBrightness();
  }
  $('.back-btn').addEventListener('click', closeDetail);

  $('#btn-edit').addEventListener('click', () => {
    const card = cards.find(item => item.id === currentCardId);
    if (!card) return;
    editingCardId = card.id;
    $('#card-name').value = card.name;
    $('#card-code').value = card.code || '';
    $('#card-category').value = card.category === 'documenti' ? 'fedelta' : card.category;
    $('#card-notes').value = card.notes || '';
    chosenFormat = card.format || null;
    setDetectedFormat(card.format);
    chooseColor(card.color);
    photosData = cardPhotos(card).slice();
    originalPhotosData = photosData.slice();
    renderPhotoThumbs();
    closeDetail();
    setFormKind(card.category === 'documenti' ? 'document' : 'card');
    savedForm = formSnapshot();
    modalAdd.classList.remove('hidden');
  });

  // One confirmation window for the two things that cannot be undone.
  let confirmAction = null;
  function askConfirm({ title, copy, yes, no, action }) {
    $('#confirm-title').textContent = title;
    $('#confirm-copy').textContent = copy;
    $('#btn-confirm-delete').textContent = yes;
    $('#btn-cancel-delete').textContent = no;
    confirmAction = action;
    modalConfirm.classList.remove('hidden');
  }
  function closeConfirm() {
    confirmAction = null;
    modalConfirm.classList.add('hidden');
  }
  $('#btn-cancel-delete').addEventListener('click', closeConfirm);
  modalConfirm.addEventListener('click', event => { if (event.target === modalConfirm) closeConfirm(); });
  $('#btn-confirm-delete').addEventListener('click', () => {
    const action = confirmAction;
    closeConfirm();
    if (action) action();
  });

  $('#btn-delete').addEventListener('click', () => {
    const card = cards.find(item => item.id === currentCardId);
    if (!card) return;
    askConfirm({
      title: t('confirm.titleNamed', { name: card.name }), copy: t('confirm.copy'),
      yes: t('delete'), no: t('cancel'),
      action: () => {
        cardPhotos(card).forEach(deleteLocalMedia);
        cards = cards.filter(item => item.id !== card.id);
        save();
        render();
        closeDetail();
        showToast(t('toast.deleted'));
      }
    });
  });

  function openPhotoZoom(src, title) {
    const overlay = document.createElement('div');
    overlay.className = 'photo-zoom-overlay';
    overlay.innerHTML = `<div class="photo-zoom-header"><button class="icon-btn photo-zoom-close" aria-label="${escAttr(t('close'))}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 6 6 18M6 6l12 12"/></svg></button><span class="photo-zoom-title">${escHtml(title)}</span><span class="photo-zoom-hint">${escHtml(t('zoom.hint'))}</span></div><div class="photo-zoom-body"><img class="photo-zoom-img" src="${escAttr(src)}" alt="${escAttr(title)}" draggable="false"></div>`;
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', title);
    document.body.appendChild(overlay);
    syncLayers();
    const body = overlay.querySelector('.photo-zoom-body');
    const img = overlay.querySelector('.photo-zoom-img');
    const pointers = new Map();
    let scale = 1, tx = 0, ty = 0, startScale = 1, startDistance = 0;
    let startX = 0, startY = 0, startTx = 0, startTy = 0, moved = false, lastTap = 0;

    const apply = () => { img.style.transform = `translate(${tx}px,${ty}px) scale(${scale})`; };
    const clamp = () => {
      const rect = body.getBoundingClientRect();
      const maxX = Math.max(0, (scale - 1) * rect.width / 2);
      const maxY = Math.max(0, (scale - 1) * rect.height / 2);
      tx = Math.max(-maxX, Math.min(maxX, tx));
      ty = Math.max(-maxY, Math.min(maxY, ty));
    };
    const distance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
    const reset = () => { scale = 1; tx = 0; ty = 0; apply(); };
    const close = () => { overlay.remove(); syncLayers(); };

    body.addEventListener('pointerdown', event => {
      try { body.setPointerCapture(event.pointerId); } catch (_) {}
      pointers.set(event.pointerId, { x:event.clientX, y:event.clientY });
      moved = false; startX = event.clientX; startY = event.clientY; startTx = tx; startTy = ty;
      if (pointers.size === 2) { const pair=[...pointers.values()]; startDistance=distance(pair[0],pair[1]); startScale=scale; }
    });
    body.addEventListener('pointermove', event => {
      if (!pointers.has(event.pointerId)) return;
      pointers.set(event.pointerId, { x:event.clientX, y:event.clientY });
      const pair=[...pointers.values()];
      if (pair.length >= 2) {
        scale=Math.max(1,Math.min(6,startScale*(distance(pair[0],pair[1])/Math.max(1,startDistance))));
        moved=true;
      } else if (scale > 1) {
        tx=startTx+(event.clientX-startX); ty=startTy+(event.clientY-startY);
        if (Math.abs(event.clientX-startX)>5 || Math.abs(event.clientY-startY)>5) moved=true;
      }
      clamp(); apply();
    });
    const pointerUp = event => {
      pointers.delete(event.pointerId);
      if (pointers.size) { const remaining=[...pointers.values()][0]; startX=remaining.x; startY=remaining.y; startTx=tx; startTy=ty; return; }
      if (scale <= 1.02) reset();
      if (moved) return;
      const now=Date.now();
      if (now-lastTap < 300) {
        img.classList.add('animating');
        if (scale > 1.05) reset(); else { scale=3; apply(); }
        setTimeout(()=>img.classList.remove('animating'),220);
        lastTap=0;
      } else lastTap=now;
    };
    body.addEventListener('pointerup', pointerUp);
    body.addEventListener('pointercancel', event => pointers.delete(event.pointerId));
    overlay.querySelector('.photo-zoom-close').addEventListener('click', close);
  }

  function showToast(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add('hidden'), 2400);
  }

  window._handleAndroidBack = function() {
    const zoom = $('.photo-zoom-overlay');
    if (zoom) { zoom.remove(); syncLayers(); return 'handled'; }
    if (!modalBackupImport.classList.contains('hidden')) { closeBackupImport(); return 'handled'; }
    if (!modalConfirm.classList.contains('hidden')) { closeConfirm(); return 'handled'; }
    if (!modalProject.classList.contains('hidden')) { modalProject.classList.add('hidden'); return 'handled'; }
    if (!modalScanner.classList.contains('hidden')) { stopScanner(); modalScanner.classList.add('hidden'); setScanBusy(false); return 'handled'; }
    if (!modalAdd.classList.contains('hidden')) { requestCloseAdd(); return 'handled'; }
    if (!modalDetail.classList.contains('hidden')) { closeDetail(); return 'handled'; }
    return 'exit';
  };

  // ---- Windows: focus, Esc and the browser "back" button --------------------
  // Every window opens and closes by toggling the class "hidden". Watching that
  // class in one place keeps all of them consistent: focus moves in and comes
  // back, what is underneath cannot be reached, Esc closes the top one.
  const pageParts = ['#header', '#home-scroll', '#bottom-nav'].map($);
  const layers = [];
  function syncLayers() {
    const open = [...$$('.modal:not(.hidden)'), ...$$('.photo-zoom-overlay')];
    const closed = layers.filter(layer => !open.includes(layer.node));
    closed.forEach(layer => layers.splice(layers.indexOf(layer), 1));
    const added = open.filter(node => !layers.some(layer => layer.node === node));
    added.forEach(node => layers.push({ node, from: document.activeElement, cardId: currentCardId }));
    if (!added.length && !closed.length) return;

    const top = layers.length ? layers[layers.length - 1].node : null;
    pageParts.forEach(part => { part.inert = Boolean(top); });
    $$('.modal').forEach(modal => { modal.inert = Boolean(top) && modal !== top; });

    if (added.length) {
      const typing = top === modalAdd && matchMedia('(pointer: fine)').matches && !scannerBusy;
      const target = typing ? $('#card-name') : top === modalConfirm ? $('#btn-cancel-delete')
        : top.querySelector('button:not(:disabled):not(.hidden)');
      target?.focus({ preventScroll: true });
    } else {
      const { from, cardId } = closed[0];
      const visible = from && from.isConnected && from.getClientRects().length ? from
        : !top && cardId ? cardsList.querySelector(`[data-id="${CSS.escape(cardId)}"]`) : null;
      visible?.focus({ preventScroll: true });
    }
    syncHistory();
  }
  const layerObserver = new MutationObserver(syncLayers);
  $$('.modal').forEach(modal => layerObserver.observe(modal, { attributes: true, attributeFilter: ['class'] }));

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && layers.length && !event.isComposing) {
      event.preventDefault();
      window._handleAndroidBack();
    }
  });

  // In the PWA the phone's back button used to leave Loya with a card open.
  // An open window now owns one history entry, so "back" closes the window.
  let historyEntry = false;
  let skipPop = 0;
  function syncHistory() {
    if (isAndroid) return;
    if (layers.length && !historyEntry) {
      history.pushState({ loya: 'window' }, '');
      historyEntry = true;
    } else if (!layers.length && historyEntry) {
      historyEntry = false;
      skipPop += 1;
      history.back();
    }
  }
  window.addEventListener('popstate', () => {
    if (skipPop) { skipPop -= 1; return; }
    if (!historyEntry) return;
    historyEntry = false;
    window._handleAndroidBack();
    if (layers.length) setTimeout(syncHistory, 0);
  });

  i18n.apply();
  updateLanguageControls();
  render();
  if (!isAndroid) initDurableStorage();

  if (!isAndroid && 'serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
    // A new version is ready: use it at once, unless something is open.
    const hadVersion = Boolean(navigator.serviceWorker.controller);
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadVersion || reloaded || layers.length || searchInput.value) return;
      reloaded = true;
      webWriteQueue.then(() => location.reload());
    });
  }
})();
