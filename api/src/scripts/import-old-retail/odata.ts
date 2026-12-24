// Reads documents from the old retail 1C through its standard OData interface and flattens them
// into rows named like the raw_1c tables (transliterated snake_case), so both sources look alike.

const translit: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z", и: "i", й: "y", к: "k", л: "l", м: "m",
  н: "n", о: "o", п: "p", р: "r", с: "s", т: "t", у: "u", ф: "f", х: "h", ц: "ts", ч: "ch", ш: "sh", щ: "sch",
  ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya"
};

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function snake(name: string): string {
  const latin = [...name].map((c) => translit[c.toLowerCase()] === undefined ? c : (c === c.toLowerCase() ? translit[c]! : capitalize(translit[c.toLowerCase()]!))).join("");
  return latin
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/__+/g, "_")
    .toLowerCase();
}

export type Row = Record<string, unknown>;
export type Flattened = { header: Row; sections: Record<string, Row[]> };

const skipHeaderKeys = /@navigationLinkUrl$|^DataVersion$|_Type$/;

export function flatten(doc: Record<string, unknown>): Flattened {
  const header: Row = {};
  const sections: Record<string, Row[]> = {};
  const ref = String(doc.Ref_Key);
  for (const [key, value] of Object.entries(doc)) {
    if (skipHeaderKeys.test(key)) continue;
    if (Array.isArray(value)) {
      const rows = (value as Record<string, unknown>[]).map((line, index) => {
        const out: Row = { _parent_ref_key: ref, _parent_line_index: index };
        for (const [field, cell] of Object.entries(line)) if (!skipHeaderKeys.test(field) && !Array.isArray(cell)) out[snake(field)] = cell;
        return out;
      });
      sections[snake(key)] = rows;
    } else {
      header[snake(key)] = value;
    }
  }
  return { header, sections };
}

export type ODataConfig = { base: string; user: string; password: string };

// IMPORT_SOURCE=current reads the current 1C (CURRENT_RETAIL_ODATA_*); by default the old one (OLD_RETAIL_ODATA_*).
export function odataConfig(env: NodeJS.ProcessEnv = process.env): ODataConfig {
  const current = env.IMPORT_SOURCE === "current";
  const prefix = current ? "CURRENT_RETAIL_ODATA" : "OLD_RETAIL_ODATA";
  const user = env[`${prefix}_USER`], password = env[`${prefix}_PASSWORD`];
  if (!user || !password) throw new Error(`${prefix}_USER and ${prefix}_PASSWORD are required`);
  const base = env[`${prefix}_URL`] ?? (current ? undefined : "http://100.96.0.197/roznica/odata/standard.odata");
  if (!base) throw new Error(`${prefix}_URL is required`);
  return { base: base.replace(/\/+$/, ""), user, password };
}

export async function odataGet(config: ODataConfig, path: string): Promise<unknown> {
  const auth = Buffer.from(`${config.user}:${config.password}`).toString("base64");
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${config.base}/${path}`, { headers: { Authorization: `Basic ${auth}`, Accept: "application/json" }, signal: AbortSignal.timeout(180_000) });
      if (!response.ok) throw new Error(`OData ${response.status} for ${path.split("?")[0]}`);
      return await response.json();
    } catch (error) {
      if (attempt >= 10) throw error;
      // A dropped VPN link can last minutes: back off up to 60 s between attempts.
      await new Promise((resolve) => setTimeout(resolve, Math.min(1500 * attempt ** 2, 60_000)));
    }
  }
}

const stamp = (d: Date) => d.toISOString().slice(0, 19);

// Documents of [from, to) ordered by date, then ref, in pages of `page` documents.
export async function* readDocuments(config: ODataConfig, entity: string, from: Date, to: Date, page = 100): AsyncGenerator<Record<string, unknown>> {
  const filter = encodeURIComponent(`Date ge datetime'${stamp(from)}' and Date lt datetime'${stamp(to)}'`);
  for (let skip = 0; ; skip += page) {
    const body = await odataGet(config, `${encodeURIComponent(entity)}?$format=json&$top=${page}&$skip=${skip}&$orderby=Date%20asc,Ref_Key%20asc&$filter=${filter}`) as { value: Record<string, unknown>[] };
    yield* body.value;
    if (body.value.length < page) return;
  }
}
