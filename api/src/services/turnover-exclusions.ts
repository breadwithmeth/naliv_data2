const size = String.raw`(?: \d+(?:[.,]\d+)?(?: ?(?:мл|л))?)?`;
const plasticBottle = new RegExp(String.raw`^(?:пластиковая бутылка|бутылка пластиковая)${size}(?: с крышкой| \+ ручка)?$`, "iu");
const brandedCup = new RegExp(String.raw`^(?:стакан фирменный|фирменный стакан)(?: \(шейкер\)| одноразовый| со льдом(?: и крышкой)?)?${size}$`, "iu");
const brandedMaterialCup = new RegExp(String.raw`^(?:(?:двухслойный )?бумажный стакан(?: крафт)?|стакан пластик)${size} фирменный$`, "iu");
const brandedMaika = /^майка (?:фирменная|ч[её]рная налив)$/iu;
const outletBrushes = /^[её]ршики для \S/iu;
const deliveryService = /^услуга доставки$/iu;

// A supply can follow catalogue modifiers (colour, dimensions, pack count),
// but not another product such as «Сок с трубочкой» or «Шпроты (прозрачная крышка)».
const supplyNoun = /^(?:конт[еэ]йнер(?:ы|а|ов)?|крыш(?:ка|ки|ек|ечка|ечки)|трубоч(?:ка|ки|ек)|соломин(?:ка|ки|ок))$/u;
// Russian adjectives agree with the supply («бордовые матовые крышки»).
// A merchandise noun or a preposition ends the search for the head noun.
const adjective = /(?:ый|ая|ое|ые|ий|яя|ее|ие|ой|ых|их)$/u;
const packToken = /^(?:\d[\dа-яa-z]*|[хx]|мм|см|мл|л|шт|гр?|кг|пп|пэт|pet|pp|крафт|мини|макси|набор|упаковка|комплект)$/u;
const edibleStraw = /(?:вафл|вафел|крем|сгущен|начинк|шоколад|кукуруз|слоен|кондитер|бисквит|пирожн|морожен|пломбир|с молоком)/u;
const ice = /^(?:бар )?(?:(?:пищевой|колотый|кусковой|дробленый|фасованный) )?лед(?: |$)/u;
const packagedIce = /^(?:(?:бар )?стакан со льдом(?: и крышкой)?|(?:кубики|кубик|пакет|мешок) льда)(?: (?:\d[\dа-я]*|шт|мл|л|гр?|кг))*$/u;

function isSupply(title: string): boolean {
  if (!/конт[еэ]йнер|крыш|трубоч|соломин|л[её]д|льд/iu.test(title)) return false;
  const text = title.toLowerCase().replaceAll("ё", "е").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  if (packagedIce.test(text)) return true;
  if (ice.test(text)) return !/(?:фруктов|морожен|эскимо)/u.test(text);
  for (const token of text.split(" ")) {
    if (supplyNoun.test(token)) {
      if (token.startsWith("трубоч") || token.startsWith("соломин")) return !edibleStraw.test(text);
      return true;
    }
    if (!adjective.test(token) && !packToken.test(token)) break;
  }
  return false;
}

// Match standalone catalog names, not references to packaging in other merchandise.
export function isExcludedTurnoverItem(name: string | null | undefined): boolean {
  if (!name) return false;
  const title = name.trim().replace(/\s+/gu, " ");
  return plasticBottle.test(title) || brandedCup.test(title) || brandedMaterialCup.test(title) || brandedMaika.test(title)
    || outletBrushes.test(title) || deliveryService.test(title) || isSupply(title);
}
