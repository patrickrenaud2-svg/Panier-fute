// ==UserScript==
// @name         Panier Futé - Connecteur Carrefour
// @namespace    https://patrickrenaud2-svg.github.io/Panier-fute/
// @version      0.3.0
// @description  Connecteur Carrefour avec diagnostic de communication pour Panier Futé.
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
          notice('Panier Futé : sélectionne un Drive Carrefour précis, puis recharge cette page.'); return;
        }
        GM_setValue(STORE_KEY, serviceId);
        GM_setValue(STORE_LABEL_KEY, 'Drive Carrefour (' + storeRef + ')');
        notice('Panier Futé : Drive Carrefour mémorisé.');
      })
      .catch(e => { console.warn('[Panier Futé]', e); notice('Panier Futé : lecture du Drive impossible (' + e.message + ').'); });
  }
  function extractProducts(json, serviceId) {
    const products = json && json.data && json.data.products;
    if (!Array.isArray(products)) return [];
    return products.map(item => {
      const a = item && item.attributes || {};
      const ean = String(a.ean || '');
      const offer = ean && a.offers && a.offers[ean] && a.offers[ean][serviceId];
      const raw = offer && offer.attributes && offer.attributes.price && offer.attributes.price.price;
      const price = typeof raw === 'number' ? raw : Number(raw);
      if (!ean || !offer || !Number.isFinite(price) || price <= 0) return null;
      return { name: a.title || a.shortTitle || '', brand: a.brand || '', ean, price,
        packaging: a.format || a.packaging || '',
        url: a.slug ? 'https://www.carrefour.fr/p/' + a.slug + '-' + ean : '',
        availability: offer.attributes && offer.attributes.availability && offer.attributes.availability.purchasable === false ? 'unavailable' : 'unknown' };
    }).filter(p => p && p.name);
  }
  function search(query, requestId) {
    const serviceId = GM_getValue(STORE_KEY, '');
    const label = GM_getValue(STORE_LABEL_KEY, 'Drive Carrefour mémorisé');
    if (!serviceId) {
      send({ type: 'PF_CARREFOUR_RESULT', requestId, ok: false, error: 'Aucun Drive mémorisé. Ouvre Carrefour dans Firefox, sélectionne Bosc-le-Hard puis recharge Carrefour.' });
      return;
    }
    const url = 'https://www.carrefour.fr/autocomplete?q=' + encodeURIComponent(query) + '&maxResults=12&productCard=true';
    GM_xmlhttpRequest({ method: 'GET', url, headers: { 'X-Requested-With': 'XMLHttpRequest', Accept: 'application/json' }, timeout: 20000,
      onload: response => {
        try {
          if (response.status < 200 || response.status >= 300) throw new Error('Carrefour répond HTTP ' + response.status);
          const json = JSON.parse(response.responseText);
          const results = extractProducts(json, serviceId);
          send({ type: 'PF_CARREFOUR_RESULT', requestId, ok: true, store: label, results,
            diagnostic: Array.isArray(json && json.data && json.data.products) ? 'catalogue reçu' : 'format de réponse inattendu' });
        } catch (e) { send({ type: 'PF_CARREFOUR_RESULT', requestId, ok: false, error: 'Réponse Carrefour inexploitable : ' + e.message }); }
      },
      onerror: () => send({ type: 'PF_CARREFOUR_RESULT', requestId, ok: false, error: 'Violentmonkey a contacté Carrefour, mais la connexion a échoué.' }),
      ontimeout: () => send({ type: 'PF_CARREFOUR_RESULT', requestId, ok: false, error: 'Carrefour n’a pas répondu dans les 20 secondes.' })
    });
  }

  if (location.hostname === 'www.carrefour.fr') { rememberStore(); return; }
  if (location.origin !== APP_ORIGIN) return;

  // Signal visible dès que le script est chargé sur la page Panier Futé.
  send({ type: 'PF_CARREFOUR_READY', version: '0.3.0' });
  window.addEventListener('message', event => {
    if (event.origin !== APP_ORIGIN) return;
    const data = event.data;
    if (!data || data.source !== APP_SOURCE || data.type !== 'PF_CARREFOUR_SEARCH') return;
    const query = String(data.query || '').trim();
    const requestId = String(data.requestId || '');
    if (!query || !requestId) return;
    // Accusé immédiat : permet de distinguer le pont du problème d'accès à Carrefour.
    send({ type: 'PF_CARREFOUR_ACK', requestId, version: '0.3.0' });
    search(query, requestId);
  });
})();
