export interface EditorialDishMeta {
  indexLabel: string;
  eyebrow: string;
  titleLine1: string;
  titleLine2: string;
  matchName: string;
  shortLabel: string;
  badgeTag: string;
  editorialHeading: string;
  overviewText: string;
  ingredientsText: string;
  prepNote: string;
  ribbonColor: string;
  badgeBg: string;
  image: string;
}

const DISH_IMAGE_BY_KEYWORD: Array<{ match: RegExp; src: string }> = [
  { match: /masala\s*dosa|dosa/i, src: '/images/dishes/dish-f85958191.jpg' },
  { match: /idli|vada/i, src: '/images/dishes/dish-f40988782.jpg' },
  { match: /chole|bhature/i, src: '/images/dishes/dish-f104459056.jpg' },
  { match: /samosa/i, src: '/images/dishes/dish-f40874034.jpg' },
  { match: /paneer.*roll|tikka.*roll/i, src: '/images/dishes/dish-f103643427.jpg' },
  { match: /egg.*roll|bhurji/i, src: '/images/dishes/dish-f40879478.jpg' },
  { match: /fried\s*rice|manchurian/i, src: '/images/dishes/dish-f139595910.jpg' },
  { match: /sandwich|cheese/i, src: '/images/dishes/dish-f78711222.jpg' },
  { match: /masala\s*chai|chai|tea/i, src: '/images/dishes/dish-f12700779.jpg' },
  { match: /cold\s*coffee|coffee/i, src: '/images/dishes/dish-f141133109.jpg' },
  { match: /lime\s*soda|soda|nimbu/i, src: '/images/dishes/dish-f110014976.jpg' },
];

const CATEGORY_IMAGE_FALLBACK: Record<string, string> = {
  'South Indian': '/images/dishes/dish-f85958191.jpg',
  Snacks: '/images/dishes/dish-f40874034.jpg',
  'Rolls & Combos': '/images/dishes/dish-f103643427.jpg',
  Meals: '/images/dishes/dish-f104459056.jpg',
  Beverages: '/images/dishes/dish-f12700779.jpg',
};

export function findMenuMatch<T extends { name: string }>(
  menu: T[],
  matchName: string
): T | undefined {
  const needle = matchName.toLowerCase();
  return menu.find((m) => m.name.toLowerCase().includes(needle));
}

export function resolveDishPhoto(name: string, category: string, customImageUrl?: string): string {
  if (customImageUrl && customImageUrl.trim().length > 0) {
    return customImageUrl;
  }
  for (const entry of DISH_IMAGE_BY_KEYWORD) {
    if (entry.match.test(name)) {
      return entry.src;
    }
  }
  return CATEGORY_IMAGE_FALLBACK[category] ?? '/images/dishes/dish-f85958191.jpg';
}

export const HERO_EDITORIAL_SLIDES: EditorialDishMeta[] = [
  {
    indexLabel: '01',
    eyebrow: '01 / SOUTH INDIAN CLASSIC',
    titleLine1: 'MASALA',
    titleLine2: 'DOSA',
    matchName: 'Masala Dosa',
    shortLabel: 'Masala Dosa',
    badgeTag: 'MADE FRESH DAILY',
    editorialHeading: 'Crisp, golden, timeless.',
    overviewText:
      'Fermented rice-and-lentil batter griddled crisp around warm turmeric potato masala, paired with hot sambar and fresh coconut chutney.',
    ingredientsText:
      'Parboiled rice, urad dal, tempered potato masala, mustard seeds, curry leaves, roasted chana dal chutney, house sambar.',
    prepNote: 'Griddled to order · ~4 min',
    ribbonColor: '#DDE6D5',
    badgeBg: '#CDD9C2',
    image: '/images/dishes/dish-f85958191.jpg',
  },
  {
    indexLabel: '02',
    eyebrow: '02 / CAMPUS FAVOURITE',
    titleLine1: 'CHOLE',
    titleLine2: 'BHATURE',
    matchName: 'Chole Bhature',
    shortLabel: 'Chole Bhature',
    badgeTag: 'MADE WITH CHARACTER',
    editorialHeading: 'A midday favourite.',
    overviewText:
      'Rich, slow-simmered Amritsari chickpeas spiced with roasted cumin and amchur, served alongside two pillowy golden bhaturas and crisp onion rings.',
    ingredientsText:
      'Kabuli chana, black tea infusion, roasted coriander, pomegranate seeds, leavened wheat dough, pickled onions, green chili.',
    prepNote: 'Puffed fresh per batch · ~5 min',
    ribbonColor: '#EEDCC6',
    badgeBg: '#E4C8A5',
    image: '/images/dishes/dish-f104459056.jpg',
  },
  {
    indexLabel: '03',
    eyebrow: '03 / GRILL & WRAP',
    titleLine1: 'PANEER',
    titleLine2: 'TIKKA ROLL',
    matchName: 'Paneer Tikka Roll',
    shortLabel: 'Paneer Roll',
    badgeTag: 'SMOKY & HANDHELDS',
    editorialHeading: 'Charred spice in a wrap.',
    overviewText:
      'Flaky tawa-seared paratha wrapped around yogurt-marinated paneer tikka, crisp pickled onions, and cooling garden mint chutney.',
    ingredientsText:
      'Fresh cottage cheese, hung curd marinade, Kashmiri chili, ajwain paratha, red onion slivers, coriander-mint chutney.',
    prepNote: 'Tawa-seared · ~4 min',
    ribbonColor: '#EBD5CE',
    badgeBg: '#E0BFB4',
    image: '/images/dishes/dish-f103643427.jpg',
  },
  {
    indexLabel: '04',
    eyebrow: '04 / CRISPY TEA-TIME',
    titleLine1: 'SAMOSA',
    titleLine2: 'PLATE',
    matchName: 'Samosa Plate (2 pcs)',
    shortLabel: 'Samosa Plate',
    badgeTag: 'COUNTER STAPLE',
    editorialHeading: 'Warm pastry, bright chutneys.',
    overviewText:
      'Two blistered golden pastry triangles filled with cumin-toasted potatoes and green peas, plated with emerald mint and sweet tamarind chutneys.',
    ingredientsText:
      'Crushed coriander seeds, roasted cumin, mashed potato, green peas, whole wheat-maida crust, mint & tamarind chutneys.',
    prepNote: 'Ready in warmers · ~2 min',
    ribbonColor: '#EFE4C8',
    badgeBg: '#E5D3A7',
    image: '/images/dishes/dish-f40874034.jpg',
  },
];
