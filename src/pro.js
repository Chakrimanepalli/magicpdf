// MagicPDF Pro (one-time Google Play purchase) and the home-screen banner ad for free users.
import { Capacitor } from '@capacitor/core';
import { NativePurchases, PURCHASE_TYPE } from '@capgo/native-purchases';
import { AdMob, BannerAdSize, BannerAdPosition, BannerAdPluginEvents } from '@capacitor-community/admob';
import { PRO_PRODUCT_ID, BANNER_AD_ID, ADS_TESTING, TEST_BANNER_AD_ID, PRO_PRICE_FALLBACK } from './monetize-config.js';

const native = Capacitor.isNativePlatform();
const KEY = 'magicpdf-pro';
// The web version has no Play payments, so it has everything and no ads.
// "?free" in the address turns that off, to try the free version in a browser.
const webFree = !native && /[?&]free\b/.test(location.search);
let pro = native ? localStorage.getItem(KEY) === '1' : !webFree;
let price = PRO_PRICE_FALLBACK;
const listeners = new Set();

export const isPro = () => pro;
export const proPrice = () => price;
export const onProChange = (fn) => listeners.add(fn);
function setPro(v) {
  if (v === pro) return;
  pro = v;
  if (native) localStorage.setItem(KEY, v ? '1' : '0');
  listeners.forEach((fn) => fn(v));
  updateBanner();
}
const owns = (purchases) => purchases.some((p) => p.productIdentifier === PRO_PRODUCT_ID && (p.purchaseState === undefined || p.purchaseState === '1'));

// Checks Google Play for an earlier purchase (also after a reinstall). Offline, the last answer is kept.
export async function refreshPro() {
  if (!native) return pro;
  try {
    const { purchases } = await NativePurchases.getPurchases({ productType: PURCHASE_TYPE.INAPP });
    setPro(owns(purchases));
  } catch (e) { /* offline or Play unavailable */ }
  return pro;
}
async function loadPrice() {
  if (!native) return;
  try {
    const { product } = await NativePurchases.getProduct({ productIdentifier: PRO_PRODUCT_ID, productType: PURCHASE_TYPE.INAPP });
    if (product?.priceString) price = product.priceString;
  } catch (e) { /* product not set up yet, or offline */ }
}

// Returns a message for the user.
export async function buyPro() {
  if (!native) return 'Pro can be bought in the Android app.';
  try {
    const t = await NativePurchases.purchaseProduct({ productIdentifier: PRO_PRODUCT_ID, productType: PURCHASE_TYPE.INAPP, quantity: 1 });
    if (t.purchaseState === '0') return 'Payment is pending. Pro turns on once Google Play confirms it.';
    setPro(true);
    return 'Thank you! Pro is on.';
  } catch (e) {
    const m = String(e?.message || e);
    if (/already own|ITEM_ALREADY_OWNED|already/i.test(m)) { await refreshPro(); return pro ? 'Pro is on again.' : 'Google Play says you own Pro. Tap Restore.'; }
    if (/cancel/i.test(m)) return 'Purchase cancelled.';
    if (/not found|unavailable|item_unavailable|Product/i.test(m)) return 'Pro isn’t available yet. Try again later.';
    return 'Purchase didn’t go through: ' + m.slice(0, 80);
  }
}
export async function restorePro() {
  if (!native) return 'Nothing to restore here.';
  try { await NativePurchases.restorePurchases(); } catch (e) { /* not needed on Android */ }
  const before = pro;
  await refreshPro();
  return pro ? (before ? 'Pro is already on.' : 'Pro restored.') : 'No Pro purchase found for this Google account.';
}

// ---------- Banner ad: only on the home screen, only for free users, only on the phone ----------
let adsReady = false, wantBanner = false, bannerShown = false, bannerLoading = false;
export async function initMonetize() {
  if (!native) return;
  NativePurchases.addListener?.('transactionUpdated', (t) => { if (t.productIdentifier === PRO_PRODUCT_ID && (t.purchaseState === undefined || t.purchaseState === '1')) setPro(true); }).catch?.(() => {});
  refreshPro().then(loadPrice);
  try {
    await AdMob.initialize({ initializeForTesting: ADS_TESTING });
    // Consent form for places that need one (EU, UK and similar); elsewhere this does nothing.
    try {
      const info = await AdMob.requestConsentInfo();
      if (info.isConsentFormAvailable && info.status === 'REQUIRED') await AdMob.showConsentForm();
    } catch (e) { /* offline */ }
    AdMob.addListener(BannerAdPluginEvents.SizeChanged, (s) => document.documentElement.style.setProperty('--ad-h', (s?.height || 0) + 'px'));
    adsReady = true;
    updateBanner();
  } catch (e) { /* no ads, app works the same */ }
}
export function setBannerWanted(v) { wantBanner = v; updateBanner(); }
async function updateBanner() {
  if (!adsReady || bannerLoading) return;
  const show = wantBanner && !pro;
  let ok = true;
  bannerLoading = true;
  try {
    if (show && !bannerShown) {
      await AdMob.showBanner({ adId: ADS_TESTING ? TEST_BANNER_AD_ID : BANNER_AD_ID, adSize: BannerAdSize.ADAPTIVE_BANNER, position: BannerAdPosition.BOTTOM_CENTER, margin: 0, isTesting: ADS_TESTING });
      bannerShown = true;
    } else if (!show && bannerShown) {
      if (pro) await AdMob.removeBanner(); else await AdMob.hideBanner();
      bannerShown = false;
      document.documentElement.style.setProperty('--ad-h', '0px');
    }
  } catch (e) { ok = false; } // offline: no ad; tried again next time home opens
  finally { bannerLoading = false; }
  // The screen may have changed while the ad was loading.
  if (ok && (wantBanner && !pro) !== bannerShown) updateBanner();
}
