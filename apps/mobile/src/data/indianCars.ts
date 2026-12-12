/**
 * Car brands and models on Indian roads, for the make/model pickers. Includes brands that left India
 * (Ford, Chevrolet, Fiat…) because their cars are still driven and serviced. Curated by hand, not
 * exhaustive: every picker keeps "type it myself" for anything missing. Add models here as they launch.
 */
export const INDIAN_CARS: Record<string, string[]> = {
  'Maruti Suzuki': [
    'Alto', 'Alto K10', 'S-Presso', 'Celerio', 'Wagon R', 'Swift', 'Dzire', 'Baleno', 'Ignis', 'Fronx',
    'Brezza', 'Ertiga', 'XL6', 'Ciaz', 'Grand Vitara', 'Jimny', 'Invicto', 'Eeco', 'e Vitara',
    'Ritz', 'Zen', 'Zen Estilo', 'A-Star', 'Esteem', 'S-Cross', 'Gypsy', 'Omni', '800',
  ],
  Hyundai: [
    'Grand i10 Nios', 'i10', 'i20', 'Aura', 'Exter', 'Venue', 'Creta', 'Creta Electric', 'Alcazar',
    'Verna', 'Tucson', 'Kona Electric', 'Ioniq 5', 'Santro', 'Eon', 'Xcent', 'Elantra', 'Getz', 'Accent',
  ],
  Tata: [
    'Tiago', 'Tiago EV', 'Tigor', 'Tigor EV', 'Altroz', 'Punch', 'Punch EV', 'Nexon', 'Nexon EV', 'Curvv',
    'Curvv EV', 'Harrier', 'Harrier EV', 'Safari', 'Sierra', 'Nano', 'Indica', 'Indigo', 'Zest', 'Bolt',
    'Hexa', 'Sumo', 'Aria',
  ],
  Mahindra: [
    'Thar', 'Thar Roxx', 'Scorpio-N', 'Scorpio Classic', 'Scorpio', 'XUV 3XO', 'XUV300', 'XUV400',
    'XUV500', 'XUV700', 'Bolero', 'Bolero Neo', 'BE 6', 'XEV 9e', 'Marazzo', 'KUV100', 'TUV300', 'Xylo',
    'Quanto', 'e2o',
  ],
  Kia: ['Sonet', 'Syros', 'Seltos', 'Carens', 'Carens Clavis', 'Carnival', 'EV6', 'EV9'],
  Toyota: [
    'Glanza', 'Urban Cruiser Taisor', 'Urban Cruiser Hyryder', 'Rumion', 'Innova Crysta', 'Innova Hycross',
    'Fortuner', 'Fortuner Legender', 'Hilux', 'Camry', 'Vellfire', 'Land Cruiser', 'Etios', 'Etios Liva',
    'Corolla Altis', 'Yaris', 'Innova', 'Qualis',
  ],
  Honda: ['Amaze', 'City', 'City e:HEV', 'Elevate', 'Jazz', 'WR-V', 'BR-V', 'Brio', 'Mobilio', 'Civic', 'Accord'],
  Renault: ['Kwid', 'Triber', 'Kiger', 'Duster', 'Lodgy', 'Scala', 'Pulse', 'Captur'],
  Nissan: ['Magnite', 'Micra', 'Sunny', 'Terrano', 'Kicks', 'X-Trail'],
  Datsun: ['redi-GO', 'GO', 'GO+'],
  Skoda: ['Kylaq', 'Kushaq', 'Slavia', 'Kodiaq', 'Superb', 'Octavia', 'Rapid', 'Fabia', 'Laura'],
  Volkswagen: ['Virtus', 'Taigun', 'Tiguan', 'Polo', 'Vento', 'Ameo', 'Jetta', 'Passat'],
  MG: ['Comet EV', 'Windsor EV', 'Astor', 'Hector', 'Hector Plus', 'ZS EV', 'Gloster'],
  Jeep: ['Compass', 'Meridian', 'Wrangler', 'Grand Cherokee'],
  Citroen: ['C3', 'eC3', 'Basalt', 'Aircross', 'C5 Aircross'],
  Ford: ['Figo', 'Figo Aspire', 'Freestyle', 'EcoSport', 'Endeavour', 'Fiesta', 'Ikon'],
  Chevrolet: ['Beat', 'Spark', 'Sail', 'Enjoy', 'Cruze', 'Tavera', 'Aveo', 'Optra', 'Captiva'],
  Fiat: ['Punto', 'Linea', 'Palio', 'Avventura'],
  Mitsubishi: ['Pajero Sport', 'Outlander', 'Lancer', 'Cedia'],
  Isuzu: ['D-Max V-Cross', 'MU-X'],
  'Force Motors': ['Gurkha', 'Trax', 'Traveller'],
  BYD: ['Atto 3', 'Seal', 'eMAX 7', 'Sealion 7'],
  'Mercedes-Benz': ['A-Class', 'C-Class', 'E-Class', 'S-Class', 'GLA', 'GLC', 'GLE', 'GLS', 'EQS'],
  BMW: ['2 Series Gran Coupe', '3 Series', '5 Series', '7 Series', 'X1', 'X3', 'X5', 'X7', 'iX'],
  Audi: ['A4', 'A6', 'A8', 'Q3', 'Q5', 'Q7', 'Q8', 'e-tron'],
  Volvo: ['XC40', 'XC60', 'XC90', 'S90'],
  Jaguar: ['XE', 'XF', 'F-Pace'],
  'Land Rover': ['Defender', 'Discovery Sport', 'Range Rover Evoque', 'Range Rover Velar', 'Range Rover Sport', 'Range Rover'],
  Lexus: ['ES', 'NX', 'RX', 'LX'],
  Mini: ['Cooper', 'Countryman'],
  Porsche: ['Macan', 'Cayenne', '911'],
  'Hindustan Motors': ['Ambassador'],
};

/** Brands, most common in India first, then A–Z. */
const POPULAR = ['Maruti Suzuki', 'Hyundai', 'Tata', 'Mahindra', 'Kia', 'Toyota', 'Honda'];
export const CAR_MAKES: string[] = [
  ...POPULAR,
  ...Object.keys(INDIAN_CARS)
    .filter((make) => !POPULAR.includes(make))
    .sort((a, b) => a.localeCompare(b)),
];

/** Models for a brand typed or picked in any spelling ("maruti" → Maruti Suzuki); [] if unknown. */
export function modelsFor(make: string): string[] {
  const key = findMake(make);
  return key ? INDIAN_CARS[key] : [];
}

/** The listed brand a typed name refers to, if any (case-insensitive, also matches the first word). */
export function findMake(make: string): string | undefined {
  const typed = make.trim().toLowerCase();
  if (!typed) return undefined;
  return (
    CAR_MAKES.find((m) => m.toLowerCase() === typed) ??
    CAR_MAKES.find((m) => m.toLowerCase().split(/[\s-]/)[0] === typed)
  );
}

/** Model years the app accepts: next year down to 1980 (matches the request form's check). */
export function carYears(now = new Date()): string[] {
  const top = now.getFullYear() + 1;
  return Array.from({ length: top - 1980 + 1 }, (_, i) => String(top - i));
}
