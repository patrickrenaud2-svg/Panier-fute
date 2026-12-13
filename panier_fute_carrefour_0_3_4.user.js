
// ==UserScript==
// @name         Panier Futé - Connecteur Carrefour
// @namespace    https://patrickrenaud2-svg.github.io/Panier-fute/
// @version      0.3.4
// @description  Recherche Carrefour avec classement des équivalences par marque, désignation et format.
// @match        https://www.carrefour.fr/*
// @match        https://patrickrenaud2-svg.github.io/Panier-fute/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @connect      www.carrefour.fr
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  const APP_ORIGIN = 'https://patrickrenaud2-svg.github.io';
  const APP_SOURCE = 'panier-fute';
  const SCRIPT_SOURCE = 'panier-fute-carrefour-userscript';
  const STORE_KEY = 'pf_carrefour_basket_service_id';
  const STORE_LABEL_KEY = 'pf_carrefour_store_label';

  function send(payload) {
    window.postMessage({ source: SCRIPT_SOURCE, ...payload }, APP_ORIGIN);
  }
  function notice(message) {
    const old = document.getElementById('pf-carrefour-notice');
    if (old) old.remove();
    const node = document.createElement('div');
    node.id = 'pf-carrefour-notice';
    node.textContent = message;
    node.style.cssText = 'position:fixed;z-index:2147483647;bottom:12px;right:12px;max-width:85vw;background:#173f2b;color:white;padding:10px 12px;border-radius:9px;font:13px/1.35 sans-serif;box-shadow:0 2px 8px #0004';
    document.body.appendChild(node);
    setTimeout(() => node.remove(), 5000);
  }
  function rememberStore() {
    fetch('/api/cart', { credentials: 'same-origin', headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' } })
      .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
      .then(data => {
        const cart = data && data.cart;
        const serviceId = cart && cart.facilityServiceId;
        const storeRef = cart && String(cart.storeRef || '');
        if (!serviceId || typeof serviceId !== 'string' || !storeRef || storeRef === '6' || serviceId.endsWith('-6')) {
          GM_deleteValue(STORE_KEY); GM_deleteValue(STORE_LABEL_KEY);
          notice('Panier Futé : sélecti un Drive Carrefour précis, puis recharge cette page.'); return;
        }
        GM_setValue(STORE_KEY, serviceId);
        GM_setValue(STORE_LABEL_KEY, 'Drive Carrefour (' + storeRef + ')');
        notice('Panier Futé : Drive Carrefour mémorisé.');
      })
    onne  .catch(e => { console.warn('[Panier Futé]', e); notice('Panier Futé : lecture du Drive impossible (' + e.message + ').'); });
  }
  function normalize(value) {
    return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ').trim().replace(/\s+/g, ' ');
  }
  const STOP = new Set(['de','du','des','la','le','les','et','au','aux','en','pour','avec','sans','un','une','d','l','g','kg','ml','cl']);
  function tokens(value) {
    return normalize(value).split(' ').filter(t => t.length > 1 && !STOP.has(t) && !/^\d+$/.test(t));
  }
  function sizeSignature(value) {
    const s = normalize(value);
    const found = [];
    const re = /(\d+(?:[.,]\d+)?)\s*(kg|g|l|cl|ml)\b/g;
    let m;
    while ((m = re.exec(s))) {
      let amount = Number(m[1].replace(',', '.'));
      let unit = m[2];
      if (unit === 'kg') { amount *= 1000; unit = 'g'; }
      if (unit === 'kg') { amount *= 1000; unit = 'g'; }
      if (unit === 'l') { amount *= 1000; unit = 'ml'; }
      if (unit === 'cl') { amount *= 10; unit = 'ml'; }
      found.push(unit + ':' + amount);
    }
    return found;
  }
  function relevance(query, product) {
    const q = normalize(query);
    const name = normalize([product.name, product.brand, product.packaging].join(' '));
    const qTokens = tokens(query);
    const pTokens = new Set(tokens([product.name, product.brand, product.packaging].join(' ')));
    let score = 0;
    for (const token of qTokens) if (pTokens.has(token)) score += token.length >= 6 ? 3 : 2;
    const brand = normalize(product.brand);
    const brandTokens = tokens(brand);
    if (brandTokens.length && brandTokens.every(t => qTokens.includes(t))) score += 12;
    if (q && name.includes(q)) score += 10;
    const qSizes = sizeSignature(query);
    const pSizes = sizeSignature([product.name, product.packaging].join(' '));
    if (qSizes.length && pSizes.length) {
      if (qSizes.some(s => pSizes.includes(s))) score += 9;
      else score -= 7;
    }
    const qWords = qTokens.filter(t => t.length >= 4);
    const overlap = qWords.length ? qWords.filter(t => pTokens.has(t)).length / qWords.length : 0;
    score += Math.round(overlap * 10);
    return score;
  }
  function extractProducts(json, serviceId, query) {
    const products = json && json.data && json.data.products;
    if (!Array.isArray(products)) return [];
    return products.map(item => {
      const a = item && item.attributes || {};
      const ean = String(a.ean || '');
      const offer = ean && a.offers && a.offers[ean] && a.offers[ean][serviceId];
      const raw = offer && offer.attributes && offer.attributes.price && offer.attributes.price.price;
      const price = typeof raw === 'number' ? raw : Number(raw);
      if (!ean || !offer || !Number.isFinite(price) || price <= 0) return null;
      const product = {
        name: a.title || a.shortTitle || '', brand: a.brand || '', ean, price,
        packaging: a.format || a.packaging || '',
        url: a.slug ? 'https://www.carrefour.fr/p/' + a.slug + '-' + ean : '',
        availability: offer.attributes && offer.attributes.availability && offer.attributes.availability.purchasable === false ? 'unavailable' : 'unknown'
      };
      product.matchScore = relevance(query, product);
      return product;
    }).filter(p => p && p.name)
      .sort((a, b) => b.matchScore - a.matchScore || a.price - b.price)
      .slice(0, 3);
  }
  function search(query, requestId) {
    const serviceId = GM_getValue(STORE_KEY, '');
    const label = GM_getValue(STORE_LABEL_KEY, 'Drive Carrefour mémorisé');
    if (!serviceId) {
      send({ type: 'PF_CARREFOUR_RESULT', requestId, ok: false, error: 'Aucun Drive mémorisé. Ouvre Carrefour dans Firefox, sélectionne Bosc-le-Hard puis recharge Carrefour.' });
      return;
    }
    const url = 'https://www.carrefour.fr/autocomplete?q=' + encodeURIComponent(query) + '&maxResults=12&productCard=true';
    console.info('[Panier Futé 0.3.4] Recherche Carrefour lancée:', query, 'magasin:', label);
    const request = attempt => {
      GM_xmlhttpRequest({ method: 'GET', url, headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' }, timeout: 20000,
        onload: response => {
          console.info('[Panier Futé 0.3.4] Réponse Carrefour reçue:', response.status, 'tentative:', attempt);
          if ((response.status === 429 || response.status >= 500) && attempt < 2) {
            console.warn('[Panier Futé 0.3.4] Carrefour temporairement indisponible (HTTP ' + response.status + '), nouvel essai.');
            setTimeout(() => request(attempt + 1), 1800); return;
          }
          try {
            if (response.status < 200 || response.status >= 300) throw new Error('Carrefour répond HTTP ' + response.status);
            const json = JSON.parse(response.responseText);
            const results = extractProducts(json, serviceId, query);
            send({ type: 'PF_CARREFOUR_RESULT', requestId, ok: true, store: label, results,
              diagnostic: Array.isArray(json && json.data && json.data.products) ? 'catalogue reçu et résultats classés par ressemblance' : 'format de réponse inattendu' });
          } catch (e) { send({ type: 'PF_CARREFOUR_RESULT', requestId, ok: false, error: 'Réponse Carrefour inexploitable : ' + e.message }); }
        },
        onerror: error => {
          console.error('[Panier Futé 0.3.4] Erreur réseau Carrefour:', error, 'tentative:', attempt);
          if (attempt < 2) { setTimeout(() => request(attempt + 1), 1800); return; }
          send({ type: 'PF_CARREFOUR_RESULT', requestId, ok: false, error: 'La connexion à Carrefour a échoué après deux tentatives. Vérifie le réseau ou un éventuel blocage de la requête.' });
        },
        ontimeout: () => {
          console.error('[Panier Futé 0.3.4] Délai Carrefour dépassé, tentative:', attempt);
          if (attempt < 2) { setTimeout(() => request(attempt + 1), 1800); return; }
          send({ type: 'PF_CARREFOUR_RESULT', requestId, ok: false, error: 'Carrefour n’a pas répondu après deux tentatives de 20 secondes.' });
        }
      });
    };
    request(1);
  }

  if (location.hostname === 'www.carrefour.fr') { rememberStore(); return; }
  if (location.origin !== APP_ORIGIN) return;
  send({ type: 'PF_CARREFOUR_READY', version: '0.3.4' });
  window.addEventListener('message', event => {
    if (event.origin !== APP_ORIGIN) return;
    const data = event.data;
    if (!data || data.source !== APP_SOURCE || data.type !== 'PF_CARREFOUR_SEARCH') return;
    const query = String(data.query || '').trim();
    const requestId = String(data.requestId || '');
    if (!query || !requestId) return;
    send({ type: 'PF_CARREFOUR_ACK', requestId, version: '0.3.4' });
    search(query, requestId);
  });
})();
