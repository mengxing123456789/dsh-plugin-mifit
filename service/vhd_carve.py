#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
vhd_carve.py —— 从 Androws 的 data.vhd（动态 VHD）里榨出 SQLite 数据库

背景
    腾讯 Androws 的安卓 guest 把 /data 放在一个动态 VHD 里：
        C:\\Program Files\\Tencent\\AndrowsData\\Component\\Image\\Image\\data.vhd
    adbd 没开（adb 一直 offline），但文件在磁盘上就能离线解析：
      动态 VHD → 按 BAT 展开虚拟磁盘 → 扫 SQLite 魔数 → 按 header 的页数精确切出 DB
      → 用 python 内置 sqlite3 打开，列出表，找运动记录。

安全
    只读**副本**，绝不碰正在被 VM 写的主文件。

用法
    python vhd_carve.py --vhd <副本路径> --outdir <输出目录> [--raw] [--dump-tables]
"""

import argparse
import os
import struct
import sys
import json
import sqlite3

SECTOR = 512
BAT_ENTRY_SIZE = 4  # bytes, in sectors


def log(s):
    print(s, flush=True)


def read_be(buf, off, size):
    return int.from_bytes(buf[off:off + size], "big")


class DynamicVHD:
    """最小可用的动态 VHD 读取器（footer-copy at 0, header at 512）。"""

    def __init__(self, path):
        self.path = path
        self.f = open(path, "rb")
        self.f.seek(0)
        foot = self.f.read(512)
        cookie = foot[0:8]
        if cookie != b"conectix":
            raise SystemExit("不是 VHD（offset 0 没有 conectix）：%r" % cookie)
        self.disk_type = read_be(foot, 60, 4)
        self.current_size = read_be(foot, 48, 8)
        self.f.seek(512)
        head = self.f.read(1024)
        if head[0:8] not in (b"cxsparse", b"conectix"):
            raise SystemExit("512 处既不是 cxsparse 也不是 conectix：%r" % head[0:8])
        self.table_offset = None
        self.max_entries = None
        self.block_size = None
        # 动态盘 header 里：DataOffset(16,8) = BAT 位置；MaxTableEntries(28,4)；
        # BlockSize(32,4)。有些实现把 BAT 位置写在别处，做兼容。
        self.table_offset = read_be(head, 16, 8)
        self.max_entries = read_be(head, 28, 4)
        self.block_size = read_be(head, 32, 4)
        if not (512 <= self.block_size <= 16 * 1024 * 1024):
            self.block_size = 2 * 1024 * 1024
        if not (self.table_offset and self.max_entries):
            raise SystemExit("header 字段异常：table=%s entries=%s block=%s"
                             % (self.table_offset, self.max_entries, self.block_size))
        self.n_blocks = self.max_entries
        self.f.seek(self.table_offset)
        bat = self.f.read(self.n_blocks * 4)
        self.bat = [read_be(bat, i * 4, 4) for i in range(self.n_blocks)]
        present = sum(1 for e in self.bat if e != 0xFFFFFFFF)
        log("VHD: type=%d virtual=%d MB block=%d KB blocks=%d present=%d"
            % (self.disk_type, self.current_size // (1024 * 1024),
               self.block_size // 1024, self.n_blocks, present))

    def iter_present_blocks(self):
        for i, e in enumerate(self.bat):
            if e == 0xFFFFFFFF:
                continue
            vstart = i * self.block_size
            if vstart >= self.current_size:
                break
            self.f.seek(e * SECTOR)
            data = self.f.read(self.block_size)
            yield vstart, data[:min(len(data), self.current_size - vstart)]

    def read_at(self, voff, n):
        """跨块读取虚拟偏移。"""
        out = bytearray()
        while n > 0:
            blk = voff // self.block_size
            off = voff % self.block_size
            if blk >= len(self.bat) or self.bat[blk] == 0xFFFFFFFF:
                # 洞
                step = min(n, self.block_size - off)
                out.extend(b"\x00" * step)
                voff += step
                n -= step
                continue
            self.f.seek(self.bat[blk] * SECTOR + off)
            want = min(n, self.block_size - off)
            chunk = self.f.read(want)
            out.extend(chunk)
            voff += len(chunk)
            n -= len(chunk)
            if not chunk:
                break
        return bytes(out)


SQLITE_MAGIC = b"SQLite format 3\x00"


def scan_sqlite(vhd, chunk=4 * 1024 * 1024):
    """在虚拟磁盘上扫 SQLite 魔数，返回 [(voff, page_size, page_count, dbsize)]。

    注意：不要在这里复用 iter_present_blocks 生成器 —— 生成器与 read_at 共用同一个
    文件句柄，read_at 的 seek 会把生成器的读取位置打乱，导致大量漏检（实测 0 命中 vs
    正确 746 命中）。改成按虚拟偏移分段直线读取。
    """
    hits = []
    pos = 0
    total = vhd.current_size
    while pos < total:
        d = vhd.read_at(pos, chunk)
        if not d:
            break
        i = 0
        while True:
            j = d.find(SQLITE_MAGIC, i)
            if j < 0:
                break
            voff = pos + j
            hdr = vhd.read_at(voff, 100)
            if len(hdr) >= 100 and hdr[0:16] == SQLITE_MAGIC:
                ps = int.from_bytes(hdr[16:18], "big")
                ps = 65536 if ps == 1 else ps
                pc = int.from_bytes(hdr[28:32], "big")
                if 512 <= ps <= 65536 and pc > 0 and ps * pc < 500 * 1024 * 1024:
                    hits.append((voff, ps, pc, ps * pc))
            i = j + 16
        pos += chunk - 16
    return hits


def carve(vhd, voff, dbsize, outpath):
    data = vhd.read_at(voff, dbsize)
    with open(outpath, "wb") as f:
        f.write(data)
    return len(data)


def inspect_db(path):
    """打开切出来的 DB，列出用户表并给行数。"""
    try:
        con = sqlite3.connect("file:%s?mode=ro" % path.replace("\\", "/"), uri=True)
    except Exception as e:  # noqa: BLE001
        return None, str(e)
    try:
        cur = con.cursor()
        cur.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
        tabs = [r[0] for r in cur.fetchall()]
        info = []
        for t in tabs:
            try:
                cur.execute('SELECT COUNT(*) FROM "%s"' % t)
                n = cur.fetchone()[0]
            except Exception:  # noqa: BLE001
                n = -1
            info.append((t, n))
        con.close()
        return info, None
    except Exception as e:  # noqa: BLE001
        try:
            con.close()
        except Exception:  # noqa: BLE001
            pass
        return None, str(e)


KEY_TABLES = ("sport", "run", "track", "activity", "workout", "exercise",
              "record", "step", "heart", "sleep", "band", "device")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--vhd", required=True)
    ap.add_argument("--outdir", required=True)
    ap.add_argument("--raw", action="store_true", help="额外导出整盘 raw（大）")
    ap.add_argument("--dump-tables", action="store_true", help="打印全部表名")
    args = ap.parse_args()

    outdir = os.path.abspath(args.outdir)
    os.makedirs(outdir, exist_ok=True)

    vhd = DynamicVHD(args.vhd)

    if args.raw:
        raw = os.path.join(outdir, "userdata.raw")
        log("导出 raw -> %s（%d MB）" % (raw, vhd.current_size // (1024 * 1024)))
        with open(raw, "wb") as f:
            f.truncate(vhd.current_size)
            for vstart, data in vhd.iter_present_blocks():
                f.seek(vstart)
                f.write(data)
        log("raw 完成")

    log("扫描 SQLite 魔数 ...")
    hits = scan_sqlite(vhd)
    log("命中 %d 个 SQLite 头" % len(hits))

    manifest = []
    for idx, (voff, ps, pc, size) in enumerate(sorted(hits, key=lambda x: -x[3])):
        if size < 1024 or size > 400 * 1024 * 1024:
            continue
        name = "db_%03d_0x%x.sqlite" % (idx, voff)
        path = os.path.join(outdir, name)
        n = carve(vhd, voff, size, path)
        info, err = inspect_db(path)
        rec = {"offset": voff, "page_size": ps, "pages": pc, "bytes": n,
               "file": name, "tables": info[:60] if info else None, "error": err}
        manifest.append(rec)
        flag = ""
        if info:
            names = " ".join(t for t, _ in info).lower()
            if any(k in names for k in KEY_TABLES):
                flag = "  <== 疑似健康/运动库"
        log("  [%02d] 0x%-8x %5d KB  %s%s" % (idx, voff, n // 1024,
             ("%d 表" % len(info)) if info else ("打不开:" + (err or "")[:60]), flag))

    with open(os.path.join(outdir, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=2)
    log("清单 -> %s" % os.path.join(outdir, "manifest.json"))

    if args.dump_tables:
        for rec in manifest:
            if rec["tables"]:
                print("\n== %s (0x%x) ==" % (rec["file"], rec["offset"]))
                for t, n in rec["tables"]:
                    print("   %-40s %8s" % (t, n))


if __name__ == "__main__":
    main()