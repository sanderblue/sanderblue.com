// Google Analytics for the homepage and /mountain-house/: page views, plus a click_<name> event per data-social link.
// Live site only, so local dev, the cabin tests and the PDF print send nothing.
if (/^(www\.)?sanderblue\.com$/.test(location.hostname)) {
  const id = 'G-GBYX0QZW76';
  window.dataLayer = window.dataLayer || [];
  // Google's script only reads real `arguments` objects, not arrays.
  function gtag() { dataLayer.push(arguments); }

  // No ad tracking anywhere, and no analytics cookies in the EEA, UK or Switzerland, where they need a yes first.
  const ads = { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' };
  gtag('consent', 'default', { ...ads, analytics_storage: 'granted' });
  gtag('consent', 'default', { ...ads, analytics_storage: 'denied', region: 'AT BE BG CH CY CZ DE DK EE ES FI FR GB GR HR HU IE IS IT LI LT LU LV MT NL NO PL PT RO SE SI SK'.split(' ') });
  gtag('js', new Date());
  gtag('config', id);

  // The name is in the event itself, so each link has its own row in the Events report with no setup there.
  document.addEventListener('click', (e) => {
    const link = e.target.closest('[data-social]');
    if (link) gtag('event', 'click_' + link.dataset.social);
  });

  const script = document.createElement('script');
  script.async = true;
  script.src = 'https://www.googletagmanager.com/gtag/js?id=' + id;
  document.head.append(script);
}
