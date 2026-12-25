/** The visible mark of figures that include legacy days. */
export function legacyNote(liveFrom: string): string {
  return `Данные до ${liveFrom.split("-").reverse().join(".")} взяты из архивной выгрузки 1С и не сверены с 1С построчно.`;
}
