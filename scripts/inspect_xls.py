import argparse
import json
import math
import struct
from collections import Counter, defaultdict


END_OF_CHAIN = 0xFFFFFFFE
FREE_SECTOR = 0xFFFFFFFF
FAT_SECTOR = 0xFFFFFFFD
MINI_STREAM_CUTOFF = 4096


def u16(data, offset):
    return struct.unpack_from("<H", data, offset)[0]


def u32(data, offset):
    return struct.unpack_from("<I", data, offset)[0]


def i32(data, offset):
    return struct.unpack_from("<i", data, offset)[0]


def parse_dir_name(raw):
    name_len = u16(raw, 64)
    if name_len < 2:
        return ""
    return raw[: name_len - 2].decode("utf-16le", errors="replace")


class CompoundFile:
    def __init__(self, data):
        self.data = data
        if data[:8] != bytes.fromhex("D0CF11E0A1B11AE1"):
            raise ValueError("Not an OLE compound file")
        self.sector_size = 1 << u16(data, 30)
        self.mini_sector_size = 1 << u16(data, 32)
        self.first_dir_sector = u32(data, 48)
        self.first_mini_fat_sector = u32(data, 60)
        self.num_mini_fat_sectors = u32(data, 64)
        self.first_difat_sector = u32(data, 68)
        self.num_difat_sectors = u32(data, 72)
        self.difat = []
        for off in range(76, 76 + 109 * 4, 4):
            sid = u32(data, off)
            if sid != FREE_SECTOR:
                self.difat.append(sid)
        self.fat = self._load_fat()
        self.dir_entries = self._load_directory()
        self.root = next((e for e in self.dir_entries if e["type"] == 5), None)
        self.mini_fat = self._load_mini_fat()
        self.mini_stream = self._read_chain(self.root["start"], self.root["size"]) if self.root else b""

    def sector_offset(self, sid):
        return 512 + sid * self.sector_size

    def sector(self, sid):
        off = self.sector_offset(sid)
        return self.data[off : off + self.sector_size]

    def _load_fat(self):
        fat = []
        for sid in self.difat:
            if sid in (FREE_SECTOR, END_OF_CHAIN, FAT_SECTOR):
                continue
            sec = self.sector(sid)
            fat.extend(struct.unpack("<" + "I" * (self.sector_size // 4), sec))
        return fat

    def _chain(self, start):
        out = []
        sid = start
        seen = set()
        while sid not in (END_OF_CHAIN, FREE_SECTOR) and sid < len(self.fat) and sid not in seen:
            seen.add(sid)
            out.append(sid)
            sid = self.fat[sid]
        return out

    def _read_chain(self, start, size=None):
        chunks = [self.sector(sid) for sid in self._chain(start)]
        blob = b"".join(chunks)
        return blob[:size] if size is not None else blob

    def _load_directory(self):
        blob = self._read_chain(self.first_dir_sector)
        entries = []
        for idx in range(0, len(blob), 128):
            raw = blob[idx : idx + 128]
            if len(raw) < 128:
                break
            name = parse_dir_name(raw)
            obj_type = raw[66]
            start = u32(raw, 116)
            size = struct.unpack_from("<Q", raw, 120)[0]
            if obj_type:
                entries.append({"name": name, "type": obj_type, "start": start, "size": size})
        return entries

    def _load_mini_fat(self):
        if self.first_mini_fat_sector in (FREE_SECTOR, END_OF_CHAIN) or not self.num_mini_fat_sectors:
            return []
        blob = self._read_chain(self.first_mini_fat_sector, self.num_mini_fat_sectors * self.sector_size)
        return list(struct.unpack("<" + "I" * (len(blob) // 4), blob))

    def _mini_chain(self, start):
        out = []
        sid = start
        seen = set()
        while sid not in (END_OF_CHAIN, FREE_SECTOR) and sid < len(self.mini_fat) and sid not in seen:
            seen.add(sid)
            out.append(sid)
            sid = self.mini_fat[sid]
        return out

    def read_stream(self, name):
        entry = next((e for e in self.dir_entries if e["name"].lower() == name.lower()), None)
        if not entry:
            raise KeyError(name)
        if entry["size"] < MINI_STREAM_CUTOFF and self.mini_stream and self.mini_fat:
            chunks = []
            for sid in self._mini_chain(entry["start"]):
                off = sid * self.mini_sector_size
                chunks.append(self.mini_stream[off : off + self.mini_sector_size])
            return b"".join(chunks)[: entry["size"]]
        return self._read_chain(entry["start"], entry["size"])


def read_xl_unicode(data, offset, cch):
    if cch == 0:
        return "", offset
    flags = data[offset]
    offset += 1
    is_16 = flags & 0x01
    has_ext = flags & 0x04
    has_rich = flags & 0x08
    rt = u16(data, offset) if has_rich else 0
    if has_rich:
        offset += 2
    ext = u32(data, offset) if has_ext else 0
    if has_ext:
        offset += 4
    byte_len = cch * (2 if is_16 else 1)
    raw = data[offset : offset + byte_len]
    offset += byte_len
    text = raw.decode("utf-16le" if is_16 else "latin1", errors="replace")
    offset += rt * 4 + ext
    return text, offset


def rk_value(raw):
    mult100 = raw & 0x01
    is_int = raw & 0x02
    if is_int:
        val = struct.unpack("<i", struct.pack("<I", raw & 0xFFFFFFFC))[0] >> 2
    else:
        packed = struct.pack("<II", 0, raw & 0xFFFFFFFC)
        val = struct.unpack("<d", packed)[0]
    return val / 100 if mult100 else val


def add_cell(sheets, sheet_index, row, col, value):
    sheets[sheet_index][(row, col)] = value


def parse_biff(workbook):
    pos = 0
    boundsheets = []
    records = []
    while pos + 4 <= len(workbook):
        rt = u16(workbook, pos)
        ln = u16(workbook, pos + 2)
        payload = workbook[pos + 4 : pos + 4 + ln]
        records.append((pos, rt, payload))
        if rt == 0x0085 and len(payload) >= 8:
            off = u32(payload, 0)
            cch = payload[6]
            name, _ = read_xl_unicode(payload, 7, cch)
            boundsheets.append({"offset": off, "name": name})
        pos += 4 + ln

    sheet_offsets = sorted((b["offset"], idx) for idx, b in enumerate(boundsheets))
    def sheet_for(offset):
        current = 0
        for start, idx in sheet_offsets:
            if offset >= start:
                current = idx
            else:
                break
        return current

    sst = []
    sheets = defaultdict(dict)
    current_sheet = 0
    for rec_offset, rt, payload in records:
        if rt == 0x0809:
            current_sheet = sheet_for(rec_offset)
        elif rt == 0x00FC and len(payload) >= 8:
            p = 8
            total = u32(payload, 4)
            for _ in range(total):
                if p + 3 > len(payload):
                    break
                cch = u16(payload, p)
                p += 2
                text, p = read_xl_unicode(payload, p, cch)
                sst.append(text)
        elif rt == 0x00FD and len(payload) >= 10:
            row, col, _xf, si = struct.unpack_from("<HHHI", payload, 0)
            add_cell(sheets, current_sheet, row, col, sst[si] if si < len(sst) else f"#SST{si}")
        elif rt == 0x0203 and len(payload) >= 14:
            row, col = u16(payload, 0), u16(payload, 2)
            val = struct.unpack_from("<d", payload, 6)[0]
            add_cell(sheets, current_sheet, row, col, val)
        elif rt == 0x027E and len(payload) >= 10:
            row, col = u16(payload, 0), u16(payload, 2)
            add_cell(sheets, current_sheet, row, col, rk_value(u32(payload, 6)))
        elif rt == 0x00BD and len(payload) >= 6:
            row, first_col, last_col = u16(payload, 0), u16(payload, 2), u16(payload, 4)
            p = 6
            for col in range(first_col, last_col + 1):
                if p + 6 > len(payload):
                    break
                raw = u32(payload, p + 2)
                add_cell(sheets, current_sheet, row, col, rk_value(raw))
                p += 6
        elif rt in (0x0204, 0x00D6) and len(payload) >= 8:
            row, col, _xf, cch = struct.unpack_from("<HHHH", payload, 0)
            raw = payload[8:]
            try:
                text = raw.decode("latin1", errors="replace")[:cch]
            except Exception:
                text = ""
            add_cell(sheets, current_sheet, row, col, text)

    return boundsheets, sheets


def norm_number(value):
    if value is None or value == "":
        return None
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        return float(value)
    s = str(value).strip().replace(".", "").replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


def norm_code(value):
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def classify(rows):
    if not rows:
        return {}
    header = [str(v).strip() if v is not None else "" for v in rows[0]]
    idx = {name: i for i, name in enumerate(header)}
    result = []
    generic = []
    issues = []
    dup_counts = Counter()
    for n, row in enumerate(rows[1:], start=2):
        get = lambda name: row[idx[name]] if name in idx and idx[name] < len(row) else None
        code = norm_code(get("COD. BARRAS") or get("Codigo") or get("CODIGO"))
        name = str(get("DESCRIPCION") or get("Descripcion") or "").strip()
        price = norm_number(get("PRECIO_VTA") or get("PRECIO VTA") or get("PRECIO"))
        stock = norm_number(get("EXISTENCIA"))
        cost = norm_number(get("COSTO"))
        if code:
            dup_counts[("code", code)] += 1
        if name:
            dup_counts[("name", name.upper())] += 1
        valid = bool(code and name and price is not None and price > 0)
        if valid:
            rec = {
                "row": n,
                "code": code,
                "name": name,
                "price": price,
                "stock": stock,
                "cost": cost,
            }
            result.append(rec)
            if code in {"1", "2", "3", "4", "6", "7", "9"}:
                generic.append(rec)
        else:
            issues.append({"row": n, "code": code, "name": name, "price": price, "reason": "missing required code/name/positive price"})
        if valid and stock is not None and stock < 0:
            issues.append({"row": n, "code": code, "name": name, "reason": "negative stock", "stock": stock})
        if valid and cost is None:
            issues.append({"row": n, "code": code, "name": name, "reason": "missing cost"})

    duplicates = []
    for (kind, key), count in dup_counts.items():
        if count > 1:
            duplicates.append({"kind": kind, "value": key, "count": count})
    return {
        "header": header,
        "valid_count": len(result),
        "invalid_count": len(issues),
        "generic": generic,
        "issues_sample": issues[:50],
        "issues_by_reason": Counter(i["reason"] for i in issues),
        "duplicates": duplicates[:50],
        "stock_negative_count": sum(1 for r in result if r["stock"] is not None and r["stock"] < 0),
        "stock_zero_count": sum(1 for r in result if r["stock"] == 0),
        "stock_positive_count": sum(1 for r in result if r["stock"] is not None and r["stock"] > 0),
        "cost_missing_count": sum(1 for r in result if r["cost"] is None),
        "sample": result[:10],
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("xls")
    args = parser.parse_args()
    data = open(args.xls, "rb").read()
    cf = CompoundFile(data)
    stream_name = "Workbook"
    if not any(e["name"].lower() == "workbook" for e in cf.dir_entries):
        stream_name = "Book"
    workbook = cf.read_stream(stream_name)
    sheets, cells = parse_biff(workbook)
    output = {
        "streams": [{"name": e["name"], "type": e["type"], "size": e["size"]} for e in cf.dir_entries],
        "sheets": [{"index": i, "name": s["name"], "offset": s["offset"]} for i, s in enumerate(sheets)],
        "sheet_summaries": [],
    }
    for i, sheet in enumerate(sheets):
        grid = cells.get(i, {})
        if not grid:
            continue
        max_row = max(r for r, c in grid)
        max_col = max(c for r, c in grid)
        rows = []
        for r in range(max_row + 1):
            rows.append([grid.get((r, c)) for c in range(max_col + 1)])
        output["sheet_summaries"].append({
            "index": i,
            "name": sheet["name"],
            "rows": len(rows),
            "cols": max_col + 1,
            "first_rows": rows[:5],
            "classification": classify(rows),
        })
    print(json.dumps(output, ensure_ascii=False, indent=2, default=lambda x: dict(x)))


if __name__ == "__main__":
    main()
