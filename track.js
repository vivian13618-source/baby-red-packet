/* 寶寶紅包袋：流量與來源追蹤
   1. Vercel Web Analytics（不用 cookie，只算瀏覽量與來源網站）
   2. 記住客人是從哪個連結來的（utm_*、gclid、外部 referrer），下單時一起存進訂單
   3. Google Ads 轉換追蹤：填好下面 ADS_ID / ADS_LABEL 才會啟用 */
(function () {
  var ADS_ID = '';        // 例如 'AW-1234567890'
  var ADS_LABEL = '';     // 轉換動作的標籤，例如 'AbCdEfGhIjK'
  var KEY = 'bh_src', DAYS = 30;

  // Vercel Web Analytics
  window.va = window.va || function () { (window.vaq = window.vaq || []).push(arguments); };
  var s = document.createElement('script');
  s.defer = true; s.src = '/_vercel/insights/script.js';
  document.head.appendChild(s);

  function get() {
    try {
      var v = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (v && Date.now() - v.ts < DAYS * 864e5) return v;
    } catch (e) {}
    return null;
  }
  function cut(x) { return x ? String(x).slice(0, 80) : ''; }

  // 只在有新的來源資訊時覆蓋（最後一次點擊的來源為準）
  try {
    var q = new URLSearchParams(location.search), src = null;
    if (q.get('utm_source') || q.get('gclid')) {
      src = {
        s: cut(q.get('utm_source') || (q.get('gclid') ? 'google' : '')),
        m: cut(q.get('utm_medium') || (q.get('gclid') ? 'cpc' : '')),
        c: cut(q.get('utm_campaign')), t: cut(q.get('utm_term')), n: cut(q.get('utm_content')),
        g: cut(q.get('gclid'))
      };
    } else if (document.referrer) {
      var h = new URL(document.referrer).hostname.replace(/^www\./, '');
      if (h && h !== location.hostname.replace(/^www\./, '') && !/babyhongbao\.com$/.test(h)) {
        var org = /google\.|bing\.|yahoo\.|duckduckgo\./.test(h);
        src = { s: cut(h), m: org ? 'organic' : 'referral', c: '', t: '', n: '', g: '' };
      }
    }
    if (src) { src.ts = Date.now(); src.land = cut(location.pathname); localStorage.setItem(KEY, JSON.stringify(src)); }
  } catch (e) {}

  // Google Ads 標記（有填 ID 才載入）
  if (ADS_ID) {
    window.dataLayer = window.dataLayer || [];
    window.gtag = function () { dataLayer.push(arguments); };
    gtag('js', new Date()); gtag('config', ADS_ID);
    var g = document.createElement('script');
    g.async = true; g.src = 'https://www.googletagmanager.com/gtag/js?id=' + ADS_ID;
    document.head.appendChild(g);
  }

  // 給頁面用：bhSrc() 取來源；bhTrack('事件', {資料}) 記錄事件
  window.bhSrc = function () { var v = get(); if (!v) return null; var o = {}; for (var k in v) if (k !== 'ts') o[k] = v[k]; return o; };
  window.bhTrack = function (name, data) {
    try { window.va('event', { name: name, data: data || {} }); } catch (e) {}
    if (ADS_ID && ADS_LABEL && name === 'order_paid_report' && window.gtag) {
      gtag('event', 'conversion', {
        send_to: ADS_ID + '/' + ADS_LABEL,
        value: data && data.amount ? +data.amount : 69, currency: 'TWD',
        transaction_id: data && data.id ? String(data.id) : ''
      });
    }
  };
})();
