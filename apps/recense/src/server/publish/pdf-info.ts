// biome-ignore-all lint/suspicious/noControlCharactersInRegex: PDF token delimiters include NUL.
import { inflateSync } from "node:zlib";
import { LIMITS } from "@recense/contract";
import { cleanDocTitle } from "@recense/core";

type Ref = { id: number; generation: number };
type Value = number | string | Ref | { text: string } | Value[] | Map<string, Value>;
type Dict = Map<string, Value>;
type Entry = { type: number; address: number; index: number };
const invalid = (): never => {
  throw new Error("Unreadable PDF metadata");
};
class MetadataLimit extends Error {}
class BrokenReference extends Error {}
const limit = (): never => {
  throw new MetadataLimit();
};
const integer = (n: unknown): number => (typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : invalid());
const dict = (v: Value): Dict => (v instanceof Map ? v : invalid());
const ref = (v: Value | undefined): Ref => (typeof v === "object" && "id" in v ? v : invalid());
const numbers = (v: Value | undefined): number[] => (Array.isArray(v) ? v.map(integer) : invalid());

// Latin-1 keeps byte offsets valid while tokenizing. Read only the objects on the metadata paths.
class Cursor {
  readonly data: string;
  pos: number;
  readonly spend: (bytes?: number) => void;
  constructor(data: string, pos: number, spend: (bytes?: number) => void) {
    this.data = data;
    this.pos = pos;
    this.spend = spend;
  }
  // Only short, fixed-size tokens use match. Variable-length runs stop at the work limit.
  match(re: RegExp): string | undefined {
    re.lastIndex = this.pos;
    const match = re.exec(this.data);
    this.spend(1 + (match?.[0].length ?? 0));
    if (!match) return;
    this.pos = re.lastIndex;
    return match[0];
  }
  run(character: RegExp, max = Infinity): string {
    const start = this.pos;
    while (this.pos < this.data.length) {
      this.spend();
      if (!character.test(this.data.charAt(this.pos))) break;
      if (this.pos - start >= max) limit();
      this.pos++;
    }
    return this.data.slice(start, this.pos);
  }
  space() {
    this.run(/[\x00\t\n\f\r ]/);
    while (this.match(/%/y)) {
      this.run(/[^\r\n]/);
      this.run(/[\x00\t\n\f\r ]/);
    }
  }
  word(): string {
    this.space();
    return this.run(/[^\x00\t\n\f\r ()<>[\]{}/%]/) || invalid();
  }
  number(): number {
    const s = this.word();
    return /^\d+$/.test(s) ? integer(Number(s)) : invalid();
  }
  expect(s: string) {
    if (this.word() !== s) invalid();
  }
  value(depth = 0): Value {
    this.spend();
    if (depth > 32) limit();
    this.space();
    if (this.match(/<</y)) {
      const result = new Map<string, Value>();
      this.space();
      while (!this.match(/>>/y)) {
        const name = this.name();
        result.set(name, this.value(depth + 1));
        this.space();
      }
      return result;
    }
    if (this.match(/\[/y)) {
      const result: Value[] = [];
      this.space();
      while (!this.match(/\]/y)) {
        result.push(this.value(depth + 1));
        this.space();
      }
      return result;
    }
    if (this.data[this.pos] === "/") return this.name();
    if (this.match(/\(/y)) {
      let nesting = 1;
      let text = "";
      const start = this.pos;
      while (this.pos < this.data.length) {
        if (this.pos - start > 65536) limit();
        this.spend();
        let c = this.data.charAt(this.pos++);
        if (c === "\\") {
          const octal = this.match(/[0-7]{1,3}/y);
          if (octal) c = String.fromCharCode(parseInt(octal, 8) & 255);
          else if (this.match(/\r\n?|\n/y)) continue;
          else {
            this.spend();
            const escaped = this.data[this.pos++] ?? invalid();
            c = ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" } as Record<string, string>)[escaped] ?? escaped;
          }
        } else if (c === "(" && ++nesting > 32) limit();
        else if (c === ")" && --nesting === 0) return { text };
        else if (c === "\r") {
          this.match(/\n/y);
          c = "\n";
        }
        if (text.length >= 65536) limit();
        text += c;
      }
      return invalid();
    }
    if (this.match(/</y)) {
      const hex = this.run(/[0-9a-fA-F\x00\t\n\f\r ]/, 131072);
      if (!this.match(/>/y)) invalid();
      return { text: Buffer.from(`${hex.replace(/[\x00\t\n\f\r ]/g, "")}0`, "hex").toString("latin1") };
    }
    const token = this.word();
    if (!/^[+-]?\d+$/.test(token)) return token;
    const n = Number(token);
    const end = this.pos;
    this.space();
    const generation = this.run(/\d/);
    if (generation) {
      this.space();
      if (this.match(/R(?=$|[\s()[\]<>/%])/y)) return { id: integer(n), generation: integer(Number(generation)) };
    }
    this.pos = end;
    return n;
  }
  private name(): string {
    if (!this.match(/\//y)) return invalid();
    return this.run(/[^\x00\t\n\f\r ()<>[\]{}/%]/).replace(/#([0-9a-f]{2})/gi, (_, h: string) =>
      String.fromCharCode(parseInt(h, 16)),
    );
  }
}

function titleText(text: string) {
  const bytes = Buffer.from(text, "latin1");
  if (bytes[0] === 254 && bytes[1] === 255) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) return new TextDecoder().decode(bytes);
  const low = "˘ˇˆ˙˝˛˚˜";
  const high = "•†‡…—–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž";
  return Array.from(bytes, (b) =>
    b >= 24 && b < 32
      ? low[b - 24]
      : b >= 128 && b < 159
        ? high[b - 128]
        : b === 160
          ? "€"
          : b === 127 || b === 159 || b === 173
            ? ""
            : String.fromCharCode(b),
  ).join("");
}

// Undo PNG row filters in place. Xref fields contain byte samples.
function predictor(bytes: Buffer, parms: Value | undefined) {
  if (!(parms instanceof Map)) return bytes;
  const mode = integer(parms.get("Predictor") ?? 1);
  if (mode === 1) return bytes;
  if (mode < 10 || mode > 15) invalid();
  const colors = integer(parms.get("Colors") ?? 1);
  const bits = integer(parms.get("BitsPerComponent") ?? 8);
  const columns = integer(parms.get("Columns") ?? 1);
  const width = Math.ceil((columns * colors * bits) / 8);
  const stride = Math.ceil((colors * bits) / 8);
  if (!width || !stride || bytes.length % (width + 1)) invalid();
  let src = 0,
    dest = 0;
  while (src < bytes.length) {
    const filter = bytes.readUInt8(src++);
    if (filter > 4) invalid();
    for (let x = 0; x < width; x++) {
      if (!filter) {
        bytes[dest++] = bytes.readUInt8(src++);
        continue;
      }
      const a = x >= stride ? bytes.readUInt8(dest - stride) : 0;
      const b = dest >= width ? bytes.readUInt8(dest - width) : 0;
      const c = dest >= width && x >= stride ? bytes.readUInt8(dest - width - stride) : 0;
      let delta = a;
      if (filter === 2) delta = b;
      if (filter === 3) delta = Math.floor((a + b) / 2);
      if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a),
          pb = Math.abs(p - b),
          pc = Math.abs(p - c);
        delta = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      bytes[dest++] = bytes.readUInt8(src++) + delta;
    }
  }
  return bytes.subarray(0, dest);
}

export function pdfInfo(bytes: Uint8Array): { title: string | null; pages: number | null } {
  const result = { title: null as string | null, pages: null as number | null };
  if (bytes.length > LIMITS.assetBytes) return result;
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  let remaining = 32 * 1024 * 1024,
    steps = 2_000_000,
    objectReads = 0;
  const spend = (cost = 1) => {
    steps -= cost;
    if (steps < 0) limit();
  };
  const lastMarker = (word: string, end: number) => {
    const begin = Math.max(0, end - steps);
    const index = data.slice(begin, end).lastIndexOf(word);
    spend(end - begin - Math.max(index, 0));
    if (index < 0 && begin > 0) limit();
    return index < 0 ? -1 : begin + index;
  };
  const at = (pos: number, source = data) => {
    if (pos < 0 || pos >= source.length) invalid();
    return new Cursor(source, pos, spend);
  };
  let xrefSections = 0;
  const chargeSection = () => {
    if (++xrefSections > 1000) limit();
  };
  const entries = new Map<number, Entry>();
  const trailer = new Map<string, Value>();
  const merge = (d: Dict) => {
    for (const [k, v] of d) if (!trailer.has(k)) trailer.set(k, v);
  };
  const stream = (cursor: Cursor, d: Dict) => {
    cursor.expect("stream");
    cursor.run(/[ \t]/);
    if (!cursor.match(/\r\n?|\n/y)) invalid();
    const length = integer(d.get("Length"));
    if (length > data.length - cursor.pos) invalid();
    spend(length);
    let body = Buffer.from(data.slice(cursor.pos, cursor.pos + length), "latin1");
    const filters = d.get("Filter");
    if (filters === undefined) return body;
    if (Array.isArray(filters) ? filters.length !== 1 || filters[0] !== "FlateDecode" : filters !== "FlateDecode")
      invalid();
    if (!remaining) limit();
    try {
      body = inflateSync(body, { maxOutputLength: Math.min(steps || 1, remaining) });
    } catch {
      return limit();
    }
    spend(body.length);
    remaining -= body.length;
    const parms = d.get("DecodeParms");
    return predictor(body, Array.isArray(parms) ? parms[0] : parms);
  };
  const add = (id: number, entry: Entry) => {
    spend();
    if (entries.size >= 300000) limit();
    if (!entries.has(id)) entries.set(id, entry);
  };
  function section(offset: number): Dict {
    chargeSection();
    const cur = at(offset);
    if (cur.match(/xref\b/y)) {
      cur.space();
      while (!cur.match(/trailer\b/y)) {
        const first = cur.number(),
          count = cur.number();
        for (let i = 0; i < count; i++) {
          const address = cur.number(),
            index = cur.number(),
            flag = cur.word();
          if (flag !== "n" && flag !== "f") invalid();
          add(first + i, { type: flag === "n" ? 1 : 0, address, index });
        }
        cur.space();
      }
      return dict(cur.value());
    }
    cur.number();
    cur.number();
    cur.expect("obj");
    const d = dict(cur.value());
    if (d.get("Type") !== "XRef") invalid();
    const widths = numbers(d.get("W"));
    if (widths.length !== 3 || widths.some((w) => w > 8) || !widths.some(Boolean)) invalid();
    const ranges = numbers(d.get("Index") ?? [0, integer(d.get("Size"))]);
    if (ranges.length % 2) invalid();
    const body = stream(cur, d);
    let pos = 0;
    const field = (width: number, fallback: number) => {
      if (!width) return fallback;
      let value = 0;
      for (let byte = 0; byte < width; byte++) value = value * 256 + body.readUInt8(pos++);
      return integer(value);
    };
    const [typeWidth = 0, addressWidth = 0, indexWidth = 0] = widths;
    for (let i = 0; i < ranges.length; i += 2) {
      const first = integer(ranges[i]),
        count = integer(ranges[i + 1]);
      for (let j = 0; j < count; j++)
        add(first + j, { type: field(typeWidth, 1), address: field(addressWidth, 0), index: field(indexWidth, 0) });
    }
    return d;
  }
  const header = (r: Ref) => {
    const entry = entries.get(r.id);
    if (!entry) throw new BrokenReference();
    if (entry.type !== 1 || entry.index !== r.generation) return invalid();
    try {
      const c = at(entry.address);
      if (c.number() !== r.id || c.number() !== r.generation) invalid();
      c.expect("obj");
      return c;
    } catch (error) {
      if (error instanceof MetadataLimit) throw error;
      throw new BrokenReference();
    }
  };
  // Catalog, page tree and Info often share one compressed object stream.
  let packed: { id: number; body: string; first: number; count: number } | undefined;
  const read = (r: Ref): Value => {
    const entry = entries.get(r.id);
    if (entry?.type !== 2) return header(r).value();
    if (r.generation) invalid();
    if (++objectReads > 10000) limit();
    if (packed?.id !== entry.address) {
      const cursor = header({ id: entry.address, generation: 0 });
      const d = dict(cursor.value());
      if (d.get("Type") !== "ObjStm") invalid();
      packed = {
        id: entry.address,
        first: integer(d.get("First")),
        count: integer(d.get("N")),
        body: stream(cursor, d).toString("latin1"),
      };
    }
    const { body, first, count } = packed;
    if (entry.index >= count) invalid();
    const index = at(0, body);
    for (let i = 0; i <= entry.index; i++) {
      const id = index.number(),
        offset = index.number();
      if (i === entry.index && id === r.id && index.pos <= first) return at(first + offset, body).value();
    }
    return invalid();
  };
  const metadata = () => {
    const catalog = dict(read(ref(trailer.get("Root"))));
    const count = dict(read(ref(catalog.get("Pages")))).get("Count");
    const pages = typeof count === "number" ? count : read(ref(count));
    if (typeof pages === "number" && pages >= 1 && pages <= 100000) result.pages = pages;
  };
  let rebuilt = false;
  const rebuild = () => {
    rebuilt = true;
    packed = undefined;
    entries.clear();
    spend(data.length);
    for (const m of data.matchAll(/(?<!\S)(\d{1,12})\s+(\d{1,6})\s+obj\b/g)) {
      spend();
      if (entries.size >= 300000) limit();
      entries.set(Number(m[1]), { type: 1, address: m.index, index: Number(m[2]) });
    }
    // A broken startxref can still leave intact trailers. Newer keys take precedence.
    let before = data.length;
    while (before > 0) {
      const index = lastMarker("trailer", before);
      if (index < 0) break;
      before = index;
      chargeSection();
      merge(dict(at(index + 7).value()));
    }
    if (!trailer.has("Root"))
      for (const [id, e] of entries) {
        const r = { id, generation: e.index };
        const c = header(r);
        c.space();
        if (!data.startsWith("<<", c.pos)) continue;
        const d = dict(c.value());
        if (d.get("Type") === "XRef") merge(d);
        if (d.get("Type") === "Catalog") trailer.set("Root", r);
      }
  };
  try {
    try {
      const start = lastMarker("startxref", data.length);
      if (start < 0) invalid();
      let offset = at(start + 9).number();
      const visited = new Set<number>();
      while (!visited.has(offset)) {
        visited.add(offset);
        const d = section(offset);
        merge(d);
        if (!d.has("Prev")) break;
        offset = integer(d.get("Prev"));
      }
      if (!trailer.has("Root")) invalid();
    } catch (error) {
      if (error instanceof MetadataLimit) throw error;
      rebuild();
    }
    const readOptional = (lookup: () => void) => {
      try {
        lookup();
      } catch (error) {
        if (error instanceof MetadataLimit) throw error;
        if (rebuilt || !(error instanceof BrokenReference)) return;
        rebuild();
        try {
          lookup();
        } catch (retryError) {
          if (retryError instanceof MetadataLimit) throw retryError;
        }
      }
    };
    readOptional(metadata);
    readOptional(() => {
      if (trailer.has("Encrypt") || !trailer.has("Info")) return;
      const title = dict(read(ref(trailer.get("Info")))).get("Title");
      if (typeof title === "object" && "text" in title)
        result.title = cleanDocTitle(titleText(title.text), LIMITS.titleChars) || null;
    });
  } catch (error) {
    if (error instanceof MetadataLimit) return { title: null, pages: null };
    /* Metadata is optional, including for newer or damaged PDFs. */
  }
  return result;
}
