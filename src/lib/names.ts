const ADJECTIVES = [
  "Amber", "Azure", "Bright", "Calm", "Clever", "Coral", "Crisp", "Dusty",
  "Eager", "Gentle", "Golden", "Hazel", "Indigo", "Jade", "Keen", "Lunar",
  "Maple", "Mellow", "Nimble", "Olive", "Quiet", "Rustic", "Silver", "Swift",
];
const NOUNS = [
  "Badger", "Cedar", "Comet", "Falcon", "Harbor", "Heron", "Juniper", "Kestrel",
  "Lantern", "Marten", "Meadow", "Otter", "Pebble", "Quartz", "Raven", "Summit",
  "Thistle", "Tundra", "Willow", "Wren",
];

export function generateName(random: () => number = Math.random): string {
  const pick = <T,>(list: T[]): T => list[Math.floor(random() * list.length)] as T;
  return `${pick(ADJECTIVES)} ${pick(NOUNS)}`;
}

const STORAGE_KEY = "debdrop:name";

export function getStoredName(): string {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return saved;
    const name = generateName();
    localStorage.setItem(STORAGE_KEY, name);
    return name;
  } catch {
    return generateName();
  }
}
