import { getQuarterLabel } from './format.js';

export const ADMIN_USERS = ['Opheys', 'Heidkamp'];

export const CASH_CATEGORIES = [
  'Küchenutensilien / Backpapier / Töpfe',
  'Getränkeeinkauf',
  'Sonstiges',
];

export const COFFEE_MODES = {
  SPONSORED: 'sponsored',
  FLAT_RATE: 'flat_rate',
  PER_CUP: 'per_cup',
};

export const INITIAL_MEMBER_NAMES = [
  'Akalan',
  'Berisha',
  'Demir',
  'Hank',
  'Heidkamp',
  'Jedamski',
  'Lensen',
  'Lorenz',
  'Opheys',
];

export function createDefaultState(now = new Date()) {
  const isoNow = now.toISOString();
  return {
    version: 1,
    settings: {
      startBalance: 729.07,
      currentQuarterName: getQuarterLabel(now),
      quarterStartDate: isoNow,
      coffeeMode: COFFEE_MODES.SPONSORED,
      coffeeFlatRate: 4.0,
      coffeeCupPrice: 0.5,
      adminPin: '2026',
    },
    members: INITIAL_MEMBER_NAMES.map((name) => ({
      id: `m_${name.toLowerCase().replace(/[^a-z0-9]/g, '')}`,
      name,
      status: 'active',
      coffeeAbo: false,
      createdAt: isoNow,
    })),
    drinks: [
      {
        id: 'd_cola',
        name: 'Cola',
        ek: 0.55,
        vk: 1.0,
        stock: 24,
        minStock: 6,
        active: true,
      },
      {
        id: 'd_spezi',
        name: 'Spezi',
        ek: 0.55,
        vk: 1.0,
        stock: 24,
        minStock: 6,
        active: true,
      },
      {
        id: 'd_energy',
        name: 'Energy',
        ek: 0.7,
        vk: 1.2,
        stock: 24,
        minStock: 6,
        active: true,
      },
    ],
    bookings: [],
    cashEntries: [],
    quarterPayments: [],
    quarterArchives: [],
  };
}
