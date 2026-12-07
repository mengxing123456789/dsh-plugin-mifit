#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ext4_read.py —— 只读 ext4 解析器（够用来把 App 数据库整份拉出来）

场景
    Androws 的 data.vhd（动态 VHD，64GB 虚拟盘）里是一整个 ext4 分区：
        分区起点 0x200，superblock 0x600，block size 4096，label "userdata"
    adbd 没开，所以改走磁盘：VHD → ext4 → 按 inode 读文件，绕开"整段切出来"的做法
    （carved 出来的库大多 malformed，因为 ext4 的块在虚拟盘上是离散的）。

用法
    python ext4_read.py --vhd <data.vhd> --ls /data/data/com.xiaomi.hm.health
    python ext4_read.py --vhd <data.vhd> --cat /data/data/.../databases/xxx.db --out x.db
    python ext4_read.py --vhd <data.vhd> --find hm.health        # 全盘按名字找路径
"""

import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from vhd_carve import DynamicVHD  # noqa: E402

FS_BASE = 0x200          # ext4 分区起点（实测）
EXTENT_MAGIC = 0xF30A


class Ext4:
    def __init__(self, vhd, fs_base=FS_BASE):
        self.v = vhd
        self.base = fs_base
        sb = self.read(1024, 1024)
        if sb[56:58] != b"\x53\xef":
            raise SystemExit("superblock 魔数不对：%r" % sb[56:58])
        self.inodes_count = int.from_bytes(sb[0:4], "little")
        self.blocks_count = int.from_bytes(sb[4:8], "little")
        self.first_data_block = int.from_bytes(sb[20:24], "little")
        self.log_block_size = int.from_bytes(sb[24:28], "little")
        self.block_size = 1024 << self.log_block_size
        self.blocks_per_group = int.from_bytes(sb[32:36], "little")
        self.inodes_per_group = int.from_bytes(sb[40:44], "little")
        self.rev = int.from_bytes(sb[76:80], "little")
        self.inode_size = int.from_bytes(sb[88:90], "little") or 128
        self.feature_incompat = int.from_bytes(sb[96:100], "little")
        self.is64 = bool(self.feature_incompat & 0x80)
        self.desc_size = (int.from_bytes(sb[254:256], "little") or 32) if self.is64 else 32
        if self.desc_size < 32:
            self.desc_size = 32
        label = sb[120:136].rstrip(b"\x00").decode("latin1", "replace")
        print("[ext4] label=%r block=%d blocks=%d inodes=%d ipg=%d isz=%d 64bit=%s"
              % (label, self.block_size, self.blocks_count, self.inodes_count,
                 self.inodes_per_group, self.inode_size, self.is64))

    # ---- 底层读取 ----
    def read(self, off, n):
        return self.v.read_at(self.base + off, n)

    def read_block(self, blkno, nblocks=1):
        return self.read(blkno * self.block_size, self.block_size * nblocks)

    # ---- 组描述符 ----
    def group_desc(self, grp):
        gdt = (self.first_data_block + 1) * self.block_size
        off = gdt + grp * self.desc_size
        d = self.read(off, self.desc_size)
        inode_table = int.from_bytes(d[8:12], "little")
        if self.is64:
            inode_table |= int.from_bytes(d[40:44], "little") << 32
        return {"inode_table": inode_table}

    # ---- inode ----
    def inode(self, ino):
        grp = (ino - 1) // self.inodes_per_group
        idx = (ino - 1) % self.inodes_per_group
        tbl = self.group_desc(grp)["inode_table"]
        off = tbl * self.block_size + idx * self.inode_size
        raw = self.read(off, self.inode_size)
        mode = int.from_bytes(raw[0:2], "little")
        size = int.from_bytes(raw[4:8], "little") | (int.from_bytes(raw[108:112], "little") << 32)
        flags = int.from_bytes(raw[32:36], "little")
        i_block = raw[40:100]
        return {"ino": ino, "mode": mode, "size": size, "flags": flags, "i_block": i_block,
                "is_dir": (mode & 0xF000) == 0x4000,
                "is_reg": (mode & 0xF000) == 0x8000, "raw": raw}

    # ---- extent 树 ----
    def extents(self, node, out, depth_left=6):
        if len(node) < 12:
            return
        magic, entries, maxe, depth = (int.from_bytes(node[0:2], "little"),
                                       int.from_bytes(node[2:4], "little"),
                                       int.from_bytes(node[4:6], "little"),
                                       int.from_bytes(node[6:8], "little"))
        if magic != EXTENT_MAGIC:
            # legacy 间接块（老格式），只处理单级
            for i in range(12):
                b = int.from_bytes(node[i * 4:(i + 1) * 4], "little")
                if b:
                    out.append((i * self.block_size, b, self.block_size))
            return
        if depth == 0:
            for i in range(entries):
                e = node[12 + i * 12: 12 + (i + 1) * 12]
                if len(e) < 12:
                    break
                lblk = int.from_bytes(e[0:4], "little")
                ln = int.from_bytes(e[4:6], "little")
                hi = int.from_bytes(e[6:8], "little")
                lo = int.from_bytes(e[8:12], "little")
                pblk = (hi << 32) | lo
                if ln > 32768:  # uninitialized
                    ln -= 32768
                out.append((lblk * self.block_size, pblk, ln * self.block_size))
        else:
            for i in range(entries):
                # 索引节点布局与叶子不同：ei_block(4) + ei_leaf_lo(4) + ei_leaf_hi(2) + ei_unused(2)
                e = node[12 + i * 12: 12 + (i + 1) * 12]
                if len(e) < 12:
                    break
                lo = int.from_bytes(e[4:8], "little")
                hi = int.from_bytes(e[8:10], "little")
                child = (hi << 32) | lo
                blk = self.read_block(child)
                if len(blk) != self.block_size:
                    continue
                self.extents(blk, out, depth_left - 1)

    def file_bytes(self, ino_obj):
        out = []
        node = ino_obj["i_block"]
        if ino_obj["flags"] & 0x80000:  # EXT4_EXTENTS_FL
            self.extents(node, out)
        else:
            self.extents(node, out)
        data = bytearray()
        for lblk_off, pblk, ln in sorted(out):
            chunk = self.read_block(pblk, max(1, ln // self.block_size))
            if lblk_off > len(data):
                data.extend(b"\x00" * (lblk_off - len(data)))
            data.extend(chunk)
        return bytes(data[:ino_obj["size"]])

    # ---- 目录 ----
    def listdir(self, ino_obj):
        data = self.file_bytes(ino_obj)
        ent = []
        pos = 0
        while pos + 8 <= len(data):
            ino = int.from_bytes(data[pos:pos + 4], "little")
            reclen = int.from_bytes(data[pos + 4:pos + 6], "little")
            name_len = data[pos + 6]
            ftype = data[pos + 7]
            if reclen < 8 or pos + reclen > len(data):
                break
            if ino:
                name = data[pos + 8: pos + 8 + name_len].decode("utf-8", "replace")
                ent.append((name, ino, ftype))
            pos += reclen
        return ent

    def resolve(self, path):
        parts = [p for p in path.strip("/").split("/") if p]
        cur = self.inode(2)
        for p in parts:
            if not cur["is_dir"]:
                return None
            hit = None
            for name, ino, _ft in self.listdir(cur):
                if name == p:
                    hit = ino
                    break
            if not hit:
                return None
            cur = self.inode(hit)
        return cur


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--vhd", required=True)
    ap.add_argument("--fs-base", default=None, help="分区起点，默认 0x200")
    ap.add_argument("--ls")
    ap.add_argument("--cat")
    ap.add_argument("--out")
    ap.add_argument("--find")
    ap.add_argument("--maxdepth", type=int, default=6)
    args = ap.parse_args()

    fb = int(args.fs_base, 0) if args.fs_base else FS_BASE
    vhd = DynamicVHD(args.vhd)
    fs = Ext4(vhd, fb)

    if args.ls:
        node = fs.resolve(args.ls)
        if not node:
            print("没有这个路径:", args.ls)
            sys.exit(1)
        for name, ino, ft in sorted(fs.listdir(node)):
            child = fs.inode(ino)
            kind = "d" if child["is_dir"] else ("f" if child["is_reg"] else "?")
            print("%s %10d  ino=%-8d %s" % (kind, child["size"], ino, name))
        return

    if args.cat:
        node = fs.resolve(args.cat)
        if not node:
            print("没有这个文件:", args.cat)
            sys.exit(1)
        data = fs.file_bytes(node)
        if args.out:
            with open(args.out, "wb") as f:
                f.write(data)
            print("写出 %d 字节 -> %s" % (len(data), args.out))
        else:
            sys.stdout.write(data.decode("utf-8", "replace"))

    if args.find:
        want = args.find.lower()
        hits = []

        def walk(node, path, depth):
            if depth > args.maxdepth:
                return
            for name, ino, ft in fs.listdir(node):
                p = path.rstrip("/") + "/" + name
                if want in name.lower():
                    hits.append(p)
                    if len(hits) >= 200:
                        return
                if ft == 2:
                    try:
                        walk(fs.inode(ino), p, depth + 1)
                    except Exception:  # noqa: BLE001
                        pass

        walk(fs.inode(2), "/", 0)
        print("命中 %d 条：" % len(hits))
        for h in hits:
            print("  ", h)


if __name__ == "__main__":
    main()