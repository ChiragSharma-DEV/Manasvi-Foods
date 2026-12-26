import React, { createContext, useContext, useState } from 'react';

export type Lang = 'en' | 'hi';

const DICTIONARY = {
  en: {
    orderFood: 'Order Food',
    myToken: 'My Token',
    tvBoard: 'TV Board',
    staffCounter: 'Staff Counter',
    admin: 'Admin & Analytics',
    orderHeadline: 'Order Online — Skip the Queue',
    searchPlaceholder: 'Search dosa, chai, samosa...',
    allCategories: 'All',
    add: '+ Add',
    unavailable: 'Unavailable',
    soldOut: 'SOLD OUT',
    viewCartPay: 'View Cart & Pay →',
    confirmOrder: 'Confirm Your Order',
    yourName: 'Your Name',
    phoneLabel: 'Phone (for READY SMS / WhatsApp alert)',
    pickupSlotLabel: 'Pickup Time Slot (optional pre-order)',
    proceedToPay: 'Proceed to Pay',
    studentSignIn: 'Student Sign In (OTP)',
    signOut: 'Sign out',
    reorderLast: 'Reorder Last Order',
    dailyToken: 'DAILY TOKEN',
    readyAlert: 'Your order is READY! Show your Student Collect QR code below at the pickup counter.',
    studentCopy: 'STUDENT COPY (COLLECT COUPON)',
    kitchenCopy: 'Kitchen Copy (ORDER Coupon)',
    placeAnother: '+ Place Another Order',
    cancelRefund: 'Cancel & Refund',
    offlineBanner: 'Offline mode — showing cached menu. Live ordering resumes when connected.',
    menuOutdatedNotice: 'Offline: menu may be outdated',
    installApp: 'Install Manasvi Foods App',
    installAction: 'Install',
    counterDashboard: 'Counter Dashboard',
    liveQueue: 'Live Queue',
    cashOrder: '+ Cash Order',
    printJobs: 'Print Jobs',
    dailySummary: 'Daily Summary',
    verifyCollectTitle: 'Verify & Mark COLLECTED (Shortcut: /)',
    lookup: 'Lookup',
    emptyQueueTitle: 'All caught up!',
    emptyQueueDesc: 'New paid orders will appear here automatically with a chime.',
    stepPaid: 'PAID',
    stepPreparing: 'PREPARING',
    stepReady: 'READY',
    stepCollected: 'COLLECTED',
    instantBadge: 'No Coupon · Instant',
    instantShowStaff: 'PAID — SHOW TO COUNTER STAFF',
    instantDoneBadge: 'DONE — HANDED OVER',
    instantNoCouponHint: 'No coupon printed. Show this paid screen at the counter — staff will tap DONE when handing over your items.',
    staffOnlyDoneBtn: 'Staff Only: DONE ✓',
    staffConfirmTitle: 'Staff Confirmation Required',
    staffConfirmBody: 'Please hand your phone to counter staff. Confirm all items have been handed over to the student. This cannot be undone.',
    staffConfirmAction: 'Confirm DONE ✓',
    cancelAction: 'Cancel',
  },
  hi: {
    orderFood: 'खाना ऑर्डर करें',
    myToken: 'मेरा टोकन',
    tvBoard: 'टीवी बोर्ड',
    staffCounter: 'स्टाफ काउंटर',
    admin: 'एडमिन और एनालिटिक्स',
    orderHeadline: 'ऑनलाइन ऑर्डर करें — लाइन से बचें',
    searchPlaceholder: 'डोसा, चाय, समोसा खोजें...',
    allCategories: 'सभी',
    add: '+ जोड़ें',
    unavailable: 'उपलब्ध नहीं',
    soldOut: 'खत्म हो गया',
    viewCartPay: 'कार्ट देखें और भुगतान करें →',
    confirmOrder: 'अपना ऑर्डर कन्फर्म करें',
    yourName: 'आपका नाम',
    phoneLabel: 'मोबाइल नंबर (READY अलर्ट के लिए)',
    pickupSlotLabel: 'पिकअप समय स्लॉट (वैकल्पिक)',
    proceedToPay: 'भुगतान करें',
    studentSignIn: 'छात्र लॉगिन (OTP)',
    signOut: 'लॉग आउट',
    reorderLast: 'पिछला ऑर्डर दोहराएं',
    dailyToken: 'दैनिक टोकन',
    readyAlert: 'आपका ऑर्डर तैयार है! काउंटर पर नीचे दिया गया QR कोड दिखाएं।',
    studentCopy: 'छात्र कॉपी (कलेक्ट कूपन)',
    kitchenCopy: 'रसोई कॉपी (ऑर्डर कूपन)',
    placeAnother: '+ नया ऑर्डर दें',
    cancelRefund: 'रद्द करें और रिफंड लें',
    offlineBanner: 'ऑफलाइन मोड — कैश्ड मेनू दिख रहा है। इंटरनेट आने पर ऑर्डर शुरू होंगे।',
    menuOutdatedNotice: 'ऑफ़लाइन: मेनू पुराना हो सकता है',
    installApp: 'Manasvi Foods ऐप इंस्टॉल करें',
    installAction: 'इंस्टॉल',
    counterDashboard: 'काउंटर डैशबोर्ड',
    liveQueue: 'लाइव कतार',
    cashOrder: '+ कैश ऑर्डर',
    printJobs: 'प्रिंट कतार',
    dailySummary: 'दैनिक सारांश',
    verifyCollectTitle: 'सत्यापित करें और डिलीवर चिह्नित करें (शॉर्टकट: /)',
    lookup: 'खोजें',
    emptyQueueTitle: 'कोई लंबित ऑर्डर नहीं!',
    emptyQueueDesc: 'नए पेड ऑर्डर घंटी के साथ यहां अपने आप दिखाई देंगे।',
    stepPaid: 'भुगतान हुआ',
    stepPreparing: 'बन रहा है',
    stepReady: 'तैयार है',
    stepCollected: 'डिलीवर हुआ',
    instantBadge: 'बिना कूपन · तुरंत',
    instantShowStaff: 'भुगतान हुआ — काउंटर स्टाफ को दिखाएं',
    instantDoneBadge: 'डिलीवर हो गया ✓',
    instantNoCouponHint: 'कूपन नहीं छपेगा। काउंटर पर यह स्क्रीन दिखाएं — सामान देते समय स्टाफ DONE दबाएगा।',
    staffOnlyDoneBtn: 'केवल स्टाफ: DONE ✓',
    staffConfirmTitle: 'स्टाफ पुष्टि आवश्यक',
    staffConfirmBody: 'कृपया फोन काउंटर स्टाफ को दें। पुष्टि करें कि सारा सामान छात्र को दे दिया गया है। इसे बदला नहीं जा सकता।',
    staffConfirmAction: 'DONE कन्फर्म करें ✓',
    cancelAction: 'रद्द करें',
  },
} as const;

export type TranslationKey = keyof typeof DICTIONARY.en;

interface I18nContextValue {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (key: TranslationKey) => string;
}

const I18nContext = createContext<I18nContextValue>({
  lang: 'en',
  setLang: () => undefined,
  t: (k) => DICTIONARY.en[k],
});

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [lang, setLangState] = useState<Lang>(() => {
    const saved = localStorage.getItem('mf_lang');
    return saved === 'hi' ? 'hi' : 'en';
  });

  const setLang = (next: Lang) => {
    localStorage.setItem('mf_lang', next);
    setLangState(next);
  };

  const t = (key: TranslationKey) => DICTIONARY[lang][key] ?? DICTIONARY.en[key];

  return <I18nContext.Provider value={{ lang, setLang, t }}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  return useContext(I18nContext);
}
