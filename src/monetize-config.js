// ---- Money settings. Change these three lines when your real AdMob and Play Console items exist. ----
//
// 1. Pro product id: create a one-time in-app product with exactly this id in Play Console
//    (Monetize > Products > In-app products), price ₹299.
export const PRO_PRODUCT_ID = 'magicpdf_pro';
//
// 2. Your AdMob banner ad unit (Apps > MagicPDF > Ad units). The AdMob app id is in
//    android/app/src/main/res/values/strings.xml (admob_app_id).
export const BANNER_AD_ID = 'ca-app-pub-7609124423504360/8976943403';
//
// 3. Test ads: the test APKs that GitHub builds set VITE_ADS_TEST=1, so they show Google's test
//    ads and you never tap your own live ads. A normal `npm run build` (your Play build) shows real ads.
export const ADS_TESTING = import.meta.env.VITE_ADS_TEST === '1';
export const TEST_BANNER_AD_ID = 'ca-app-pub-3940256099942544/9214589741'; // Google's official test banner
//
// Shown before the Play price loads (or when offline).
export const PRO_PRICE_FALLBACK = '₹299';
