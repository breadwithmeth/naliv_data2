export type Args = {
  from: Date;
  to: Date;
  out: string;
  tolerance: number;
  lineLimit: number;
};

function parseDate(value: string, flag: string): Date {
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`${flag} должен быть датой вида YYYY-MM-DD, получено «${value}»`);
  }
  return parsed;
}

export function parseArgs(argv: string[]): Args {
  const values = new Map<string, string>();
  for (const entry of argv) {
    const match = /^--([a-z-]+)=(.*)$/.exec(entry);
    if (!match) {
      throw new Error(`Аргумент «${entry}» не распознан; ожидается --ключ=значение.`);
    }
    values.set(match[1], match[2]);
  }

  const today = new Date();
  const defaultTo = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1));
  const defaultFrom = new Date(defaultTo.getTime() - 30 * 24 * 60 * 60 * 1000);
  const from = values.has("from") ? parseDate(values.get("from")!, "--from") : defaultFrom;
  const to = values.has("to") ? parseDate(values.get("to")!, "--to") : defaultTo;
  if (from >= to) {
    throw new Error("--from должен быть раньше --to.");
  }

  return {
    from,
    to,
    out: values.get("out") ?? "verify-out",
    tolerance: Number(values.get("tolerance") ?? "0.25"),
    lineLimit: Number(values.get("lines") ?? "2000")
  };
}
