import assert from "node:assert/strict";
import { test } from "node:test";
import { isExcludedTurnoverItem } from "../src/services/turnover-exclusions.js";

test("turnover excludes standalone plastic bottles, branded cups and branded майка items", () => {
  for (const name of [
    "Пластиковая бутылка 0.5",
    "Пластиковая бутылка 1л",
    "  ПЛАСТИКОВАЯ  БУТЫЛКА 1,5\u00a0л с крышкой  ",
    "Пластиковая бутылка 3л + ручка",
    "Двухслойный бумажный стакан КРАФТ 250 мл Фирменный ",
    "Двухслойный бумажный стакан КРАФТ 450 мл Фирменный",
    "Стакан пластик 375 мл Фирменный",
    "Стакан фирменный (шейкер) 0.5",
    "Стакан фирменный одноразовый 0.5",
    "Стакан фирменный со льдом и крышкой 0.7",
    "Майка фирменная",
    "Майка черная Налив",
    "Майка чёрная Налив"
  ]) {
    assert.equal(isExcludedTurnoverItem(name), true, name);
  }
});

test("turnover keeps ordinary packaging and products sold in or with bottles or cups", () => {
  for (const name of [
    "Майка большая",
    "Майка черная (16тг)",
    "Крафт пакет с лого двойной",
    "Стакан одноразовый 0.2",
    "Держатель для стаканов КРАФТ",
    "Крафт пакет винный двойной",
    "Мороженое Золотой стандарт Стакан Клубника 85гр.",
    "Виски Jameson Irish Whiskey 40% 0.7 + 2 стакана",
    "Напиток Фирменный, пластиковая бутылка 1л",
    "Пластиковая бутылка 1л с лимонадом",
    "Стакан фирменный со льдом и крышкой 0.7 + виски",
    "Пиво розлив Фирменное Налив светлое 1л 4%"
  ]) {
    assert.equal(isExcludedTurnoverItem(name), false, name);
  }
});

test("standalone containers, lids, drinking straws and ice are not turnover merchandise", () => {
  for (const name of [
    "Крышки для контейнеров", "Крышки", "Фирменные крышки", "Крышка под контейнер 108*32*3",
    "Контейнеры", "Контейнер для еды", "Контейнер под фасовку крафт с крышкой",
    "Красный белый 20х44мм контейнер", "Чёрная крышечка 90 мм", "Набор контейнеров 5 шт.",
    "Бордовые матовые крышки D90", "Тонкие гибкие трубочки 5*240", "Контейнер 0.610",
    "Трубочки", "Трубочки для коктейлей", "Бумажные трубочки чёрные 100 шт.", "Соломинки для напитков",
    "лёд", "ЛЕД пищевой, 1 кг", "Пищевой лёд кубиками", "Кубики льда", "Бар Лед весовой", "Бар Стакан со льдом и крышкой шт."
  ]) assert.equal(isExcludedTurnoverItem(name), true, name);
});

test("packaging references, edible straws and ice flavours do not exclude the actual merchandise", () => {
  for (const name of [
    "Консерва Шпроты в масле (прозрачная крышка) 160г", "Сок натуральный с трубочкой Junior яблоко 0,2",
    "Пирожное СвитКомпани Вафельные трубочки с молоком, кг", "Трубочки вафельные с кремом",
    "Трубочки со сгущёнкой", "Папиросы Богатыри с трубочным табаком №1",
    "Салат в контейнере 200г", "Лимонад клубника-лёд", "Водка Северный лёд 40%", "Леденцы мята",
    "Жидкость HUSKY DOUBLE ICE Salt (Гранат со льдом)", "Арбузный лёд", "Мороженое Трубочка пломбир", "Мороженое Трубочка 74 г",
    "Форма для льда", "Пакеты для льда", "Щипцы для льда", "Мороженое Фруктовый лёд", "Фруктовый лёд манго",
    "Держатель для крышек", "Напиток с трубочками", "Напиток в бутылке с крышкой"
  ]) assert.equal(isExcludedTurnoverItem(name), false, name);
});

test("turnover does not exclude items without a recognizable catalog name", () => {
  assert.equal(isExcludedTurnoverItem(null), false);
  assert.equal(isExcludedTurnoverItem(undefined), false);
});

test("outlet cleaning brushes and delivery services do not enter turnover", () => {
  for (const name of [
    "Ёршики для Маркса", "Ершики для Сатпаева 21",
    "  ЁРШИКИ  ДЛЯ\u00a0Гоголя 57 ", "Услуга доставки", " УСЛУГА  ДОСТАВКИ "
  ]) assert.equal(isExcludedTurnoverItem(name), true, name);
  for (const name of [
    "Ершик для колбы Black", 'Ершик для шахты "Толстый"', "Рыба ВЯЛ Берш потрошеный кг.",
    "Набор с услугой доставки", "Ёршики"
  ]) assert.equal(isExcludedTurnoverItem(name), false, name);
});
