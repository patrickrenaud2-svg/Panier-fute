// ==UserScript==
// @name         Panier Futé - Connecteur Carrefour
// @namespace    https://patrickrenaud2-svg.github.io/Panier-fute/
// @version      0.2.0
// @description  Recherche les prix Carrefour du Drive sélectionné et transmet les résultats à Panier Futé (lecture seule).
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

  const STORE_KEY = 'pf_carrefour_basket_service_id';
  const STORE_LABEL_KEY = 'pf_carrefour_store_label';
  const APP_ORIGIN = 'https://patrickrenaud2-svg.github.io';

  function sendToPanierFute(payload) {
    // Cette fonction n'est appelée que depuis la page Panier Futé.
    window.postMessage({ source: 'panier-fute-carrefour-userscript', ...payload }, APP_ORIGIN);
  }

  function rememberSelectedDrive() {
    fetch('/api/cart', {
      credentials: 'same-origin',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        'Accept': 'application/json'
      }
    })
      .then(response => {
        if (!response.ok) throw new Error('Carrefour répond HTTP ' + response.status);
        return response.json();
      })
      .then(data => {
        const cart = data && data.cart;
        const serviceId = cart && cart.facilityServiceId;
        const storeRef = cart && String(cart.storeRef || '');

        // Ne jamais conserver un ancien magasin si Carrefour n'a pas de vrai Drive actif.
        if (!serviceId || typeof serviceId !== 'string' || !storeRef || storeRef === '6' || serviceId.endsWith('-6')) {
          GM_deleteValue(STORE_KEY);
          GM_deleteValue(STORE_LABEL_KEY);
          showNotice('Panier Futé : sélectionne un vrai Drive Carrefour avant de comparer.');
          return;
        }

        let storeLabel = '';
        try {
          const selected = window.__INITIAL_STATE__?.pinia?.offline?.offlineStore;
          if (selected && selected.basketServiceId === serviceId) {
            storeLabel = [selected.name, selected.address].filter(Boolean).join(' · ');
          }
        } catch (_) {}

        GM_setValue(STORE_KEY, serviceId);
        if (storeLabel) GM_setValue(STORE_LABEL_KEY, storeLabel);
        else GM_setValue(STORE_LABEL_KEY, 'Drive Carrefour (' + (cart.storeRef || 'magasin sélectionné') + ')');
        showNotice('Panier Futé : Drive Carrefour mémorisé.');
      })
      .catch(error => {
        console.warn('[Panier Futé Carrefour]', error);
        showNotice('Panier Futé : impossible de lire le Drive Carrefour. Recharge Carrefour après avoir choisi ton magasin.');
      });
  }

  function showNotice(message) {
    const old = document.getElementById('pf-carrefour-notice');
    if (old) old.remove();
    const badge = document.createElement('div');
    badge.id = 'pf-carrefour-notice';
    badge.textContent = message;
    badge.style.cssText = 'position:fixed;z-index:2147483647;bottom:12px;right:12px;max-width:85vw;background:#173f2b;color:white;padding:10px 12px;border-radius:9px;font:13px/1.35 sans-serif;box-shadow:0 2px 8px #0004';
    document.body.appendChild(badge);
    window.setTimeout(() => badge.remove(), 4500);
  }

  function extractStoreProducts(json, serviceId) {
    const products = json?.data?.products;
    if (!Array.isArray(products)) return [];

    return products.map(item => {
      const a = item?.attributes || {};
      const ean = String(a.ean || '');
      if (!ean) return null;

      // Prix strictement rattaché au Drive mémorisé. Aucun prix national ou autre magasin en secours.
      const offer = a.offers?.[ean]?.[serviceId];
      const rawPrice = offer?.attributes?.price?.price;
      const price = typeof rawPrice === 'number' ? rawPrice : Number(rawPrice);
      if (!offer || !Number.isFinite(price) || price <= 0) return null;

      return {
        name: a.title || a.shortTitle || '',
        brand: a.brand || '',
        ean,
        price,
        packaging: a.format || a.packaging || '',
        url: a.slug ? 'https://www.carrefour.fr/p/' + a.slug + '-' + ean : '',
        // La disponibilité positive de l'autocomplete peut être optimiste : elle n'est pas affichée comme garantie.
        availability: offer.attributes?.availability?.purchasable === false ? 'unavailable' : 'unknown'
      };
    }).filter(product => product && product.name);
  }

  function searchCarrefour(query, requestId) {
    const serviceId = GM_getValue(STORE_KEY, '');
    const label = GM_getValue(STORE_LABEL_KEY, 'Drive Carrefour mémorisé');
    if (!serviceId) {
      sendToPanierFute({
        type: 'PF_CARREFOUR_RESULT', requestId, ok: false,
        error: 'Aucun Drive Carrefour mémorisé. Ouvre Carrefour dans Firefox, sélectionne le Drive de Bosc-le-Hard puis recharge Carrefour.'
      });
      return;
    }

    const url = 'https://www.carrefour.fr/autocomplete?q=' + encodeURIComponent(query) + '&maxResults=12&productCard=true';
    GM_xmlhttpRequest({
      method: 'GET',
      url,
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        'Accept': 'application/json'
      },
      timeout: 20000,
      onload: response => {
        try {
          if (response.status < 200 || response.status >= 300) {
            throw new Error('Carrefour répond HTTP ' + response.status);
          }
          const json = JSON.parse(response.responseText);
          const results = extractStoreProducts(json, serviceId);
          sendToPanierFute({ type: 'PF_CARREFOUR_RESULT', requestId, ok: true, store: label, results });
        } catch (error) {
          sendToPanierFute({ type: 'PF_CARREFOUR_RESULT', requestId, ok: false, error: error.message || 'Réponse Carrefour illisible.' });
        }
      },
      onerror: () => sendToPanierFute({ type: 'PF_CARREFOUR_RESULT', requestId, ok: false, error: 'La connexion à Carrefour a échoué.' }),
      ontimeout: () => sendToPanierFute({ type: 'PF_CARREFOUR_RESULT', requestId, ok: false, error: 'La recherche Carrefour a dépassé le délai autorisé.' })
    });
  }

  if (location.hostname === 'www.carrefour.fr') {
    rememberSelectedDrive();
    return;
  }

  if (location.origin !== APP_ORIGIN) return;

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== APP_ORIGIN) return;
    const data = event.data;
    if (!data || data.source !== 'panier-fute' || data.type !== 'PF_CARREFOUR_SEARCH') return;
    const query = String(data.query || '').trim();
    const requestId = String(data.requestId || '');
    if (!query || !requestId) return;
    searchCarrefour(query, requestId);
  });
})();
