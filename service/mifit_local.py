#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
mifit_local.py —— 从本机 Androws 的 Android 镜像里直接读小米运动健康的运动记录

为什么这么做
    小米运动健康（com.mi.health）没有可用的导出入口；Androws 的 adbd 没授权（端口 5555
    开着但 offline）；云端 API 需要 apptoken。数据其实就躺在
    C:\\Program Files\\Tencent\\Androws\\Image\\data.vhd 这个 64GB 的 ext4 分区里：
        /data/com.mi.health/files/fitness/<uid>/sport/p32/<起始秒>_<运动类型>_record
        /data/com.mi.health/files/fitness/<uid>/sport/p32/<起始秒>_<运动类型>_gps
    本脚本 = vhd_carve.DynamicVHD + ext4_read.Ext4 + 记录头解析 + 统一 CSV。

能稳定拿到的字段（已用 2026-11-15 那次户外跑交叉验证）
    日期/开始时间   文件名里的 epoch 秒
    运动类型        文件名后缀（22 = 户外跑步）
    时长            record 头 0x11 处 u32（2722 s = 45:22 ✓）
    距离            record 头 0x1A 处 u16，单位米（8368 m = 8.37 km ✓）
    配速            由距离与时长反算（5:25/km ✓）
拿不到（Zepp 私有二进制流，尚未解出，不猜）
    平均/最大心率、步频、卡路里、GPS 轨迹

用法
    python mifit_local.py                      # 找活盘 → 抽全部记录 → 写 activities.csv
    python mifit_local.py --list               # 只列记录，不写文件
    python mifit_local.py --vhd <data.vhd>     # 指定镜像
    python mifit_local.py --manual <csv>       # 合并手工补充（心率/步频/卡路里/RPE）
    python mifit_local.py --out <csv>
"""

import argparse
import csv
import glob
import os
import struct
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from vhd_carve import DynamicVHD            # noqa: E402
from ext4_read import Ext4                  # noqa: E402

# 数据根目录：插件拉起时注入 MIFIT_HOME；单独跑时用当前目录。
HOMEDIR = os.environ.get("MIFIT_HOME") or os.getcwd()

SPORT = {
    22: "户外跑步", 23: "跑步机", 24: "健走", 25: "户外骑行",
    26: "室内骑行", 1: "跑步", 8: "游泳", 9: "徒步",
}

VHD_CANDIDATES = [
    r"C:\Program Files\Tencent\Androws\Image\data.vhd",
    r"C:\Program Files\Tencent\AndrowsData\Component\Image\Image\data.vhd",
]
APP_ROOT = "/data/com.mi.health"
# OUT_DEFAULT 是「云端权威档」路径，mifit_mcp.py 会 import 它当 CSV_PATH，
# 本机扫描绝不能写进去（否则本机的 2 条会把云端 237 条污染）。本机自己的落盘用 OUT_LOCAL。
OUT_DEFAULT = os.path.join(HOMEDIR, "athlete", "日志", "导出", "activities.csv")
OUT_LOCAL = os.path.join(HOMEDIR, "athlete", "日志", "导出", "local", "activities_local.csv")

COLS = ["date", "time", "type", "distance_km", "duration_s", "pace_s_per_km",
        "avg_hr", "max_hr", "cadence", "calories", "source"]


def find_vhd(explicit=None):
    if explicit:
        return explicit
    best, best_m = None, -1
    for p in VHD_CANDIDATES:
        if os.path.exists(p):
            m = os.path.getmtime(p)
            if m > best_m:
                best, best_m = p, m
    return best


def pick_live(fs):
    """优先 chose 最近有写的 record 文件所在的 sport 目录"""
    roots = []
    try:
        for name, ino, ft in fs.listdir(fs.resolve(APP_ROOT + "/files/fitness")):
            if ft == 2:
                roots.append(APP_ROOT + "/files/fitness/" + name + "/sport")
    except Exception:  # noqa: BLE001
        pass
    found = []
    for r in roots:
        try:
            for name, ino, ft in fs.listdir(fs.resolve(r)):
                if ft == 2:
                    sub = r + "/" + name
                    for fname, fino, ftype in fs.listdir(fs.resolve(sub)):
                        if ftype == 1 and fname.endswith("_record"):
                            found.append((sub + "/" + fname, fname, os.path.basename(r) + "/" + name))
        except Exception:  # noqa: BLE001
            pass
    return found


def parse_record_name(fname):
    stem = fname[:-len("_record")] if fname.endswith("_record") else fname
    parts = stem.split("_")
    if len(parts) < 2:
        return None
    try:
        ts = int(parts[0])
        mode = int(parts[1])
    except ValueError:
        return None
    return ts, mode


def _plausible(hr, cad, step):
    """判断一段 13 字节行是不是「真的逐秒数据」（用于定位分块头）。"""
    if not hr:
        return False
    n = len(hr)
    h = sum(1 for x in hr if 30 <= x <= 220) / n
    c = sum(1 for x in cad if 100 <= x <= 230) / n
    s = sum(1 for x in step if 40 <= x <= 160) / n
    return h >= 0.6 and c >= 0.3 and s >= 0.3


def _struct_score(buf, off, n):
    """行结构完整度：用于在多个候选块头之间选对的那个。

    合法行：r[12]==1、r[5..9] 全 0、r[0] ∈ {0,3,0x12,0x13}。
    错位 4 字节时这些字段大面积被破坏（实测 r5-9==0 从 1.000 掉到 0.999，
    差别虽小但稳定，配合「先短后长」的顺序就能选中真块头）。
    """
    if n <= 0:
        return (0.0, 0.0)
    z12 = z59 = 0
    for i in range(n):
        r = buf[off + i * 13: off + i * 13 + 13]
        if len(r) < 13:
            break
        z12 += (r[12] == 1)
        z59 += (r[5] == 0 and r[6] == 0 and r[7] == 0 and r[8] == 0 and r[9] == 0)
    return (z59 / float(n), z12 / float(n))


def _rows(buf, off, n):
    hr, cad, step = [], [], []
    for i in range(n):
        r = buf[off + i * 13: off + (i + 1) * 13]
        hr.append(r[1])
        step.append(r[4])
        cad.append(r[10])
    return hr, cad, step


def parse_samples(buf, dur_hint=None):
    """解出逐秒样本 → (心率序列, 步频序列, 步幅cm序列, 说明)

    单块格式（2026-11-15 户外跑，35416 B / 2722 s）：
        30 字节头 + N × 13 字节，N == 时长（秒）
        行内：c0 标志 | c1 心率 | c4 步幅 cm | c10 步频 spm | c12 常量 1，其余补零

    **分块格式（2026-11-30 发现，务必注意）**：
        长时间记录会被切成多块，块与块之间插一个 4~30 字节的块头，
        且**文件头的 dur/dist 只描述第一块**，不是全程。
        例：11-30 那条 39,710 B = 30 + 2287×13 + 17 + 764×13，
            头里 dur=2287、dist=6131 m，全程实为 3051 s / 8.154 km。
        11-21 那条 43,571 B = 30 + 136×13 + 4 + 3213×13，
            头里 dur=136（残值），云端实为 3348 s / 10.119 km。
        块头长度不固定，只能靠「余数能被 13 整除 + 三列数值合理性
        + 行结构完整度」反推，不能硬编码。

    踩过的坑：按单块硬读到底会在第 n1 个样本之后整段错位，
        读出「心率 172–183、步频全 0、步幅 5」这类**伪影**。
        判据：末段步频整段为 0 而心率仍平滑 → 一定是错位，不是传感器掉线。
    """
    head = 30
    n1 = (len(buf) - head) // 13
    rem = len(buf) - head - n1 * 13

    # 情况 1：单块（最常见）
    if rem == 0 and n1 > 0:
        hr, cad, step = _rows(buf, head, n1)
        if dur_hint and n1 != dur_hint:
            return None, None, None, "样本数 %d 与时长 %d 不符" % (n1, dur_hint)
        return hr, cad, step, "30+%d*13" % n1

    # 情况 2：文件头给出的 dur 就是第一块长度（分块）
    if dur_hint and 0 < dur_hint * 13 + head < len(buf):
        n1 = dur_hint
    if n1 <= 0:
        return None, None, None, "长度不满足 30+N*13"

    hr, cad, step = _rows(buf, head, n1)
    off = head + n1 * 13
    blocks = [(0, n1)]

    # 逐块解析。**块头固定 17 字节，其 +4 处的 u16 就是本块样本数**（实测两例命中：
    # 11-30 → 764、11-21 → 3212，加总后与云端时长完全一致）。
    # 拿不到就退回「余数整除 + 数值合理 + 行结构分」扫描。
    guard = 0
    while off + 17 <= len(buf) and guard < 16:
        guard += 1
        n2 = struct.unpack_from("<H", buf, off + 4)[0]
        if 0 < n2 <= 20000 and off + 17 + n2 * 13 <= len(buf):
            st = off + 17
            h2, c2, s2 = _rows(buf, st, n2)
            if _plausible(h2, c2, s2):
                hr += h2
                cad += c2
                step += s2
                blocks.append((17, n2))
                off = st + n2 * 13
                continue
        best = None
        for hdr in range(0, 41):
            st = off + hdr
            if st >= len(buf):
                break
            rest = len(buf) - st
            if rest % 13:
                continue
            nn = rest // 13
            if nn <= 0:
                continue
            h3, c3, s3 = _rows(buf, st, nn)
            if not _plausible(h3, c3, s3):
                continue
            sc = _struct_score(buf, st, nn)
            if best is None or sc > best[0]:
                best = (sc, hdr, nn, h3, c3, s3)
        if not best:
            break
        _, hdr, nn, h3, c3, s3 = best
        hr += h3
        cad += c3
        step += s3
        blocks.append((hdr, nn))
        off += hdr + nn * 13

    if len(blocks) == 1:
        if not _plausible(hr, cad, step):
            return None, None, None, "长度不满足 30+N*13"
        return hr, cad, step, "30+%d*13" % n1

    note = "30+%d*13" % blocks[0][1] + "".join(
        " + %d+%d*13" % (h, n) for h, n in blocks[1:])
    return hr, cad, step, note + "（分块，共 %d 秒）" % len(hr)




def parse_header(buf):
    """返回 (duration_s, distance_m, 置信说明)"""
    dur = None
    if len(buf) >= 0x15:
        dur = struct.unpack_from("<I", buf, 0x11)[0]
        if not (60 <= dur <= 86400 * 3):
            dur = None
    dist = None
    note = ""
    if len(buf) >= 0x1C:
        d = struct.unpack_from("<H", buf, 0x1A)[0]
        if 500 <= d <= 400000:
            dist = d
            note = "off=0x1A"
    if dist is None and dur:
        # 退路：在头 96 字节里找一个让配速落在 2:30~12:00/km 的 u16
        cands = []
        for off in range(0x0C, 0x60):
            for fmt, mul in (("<H", 1), ("<I", 1)):
                if off + struct.calcsize(fmt) > len(buf):
                    continue
                v = struct.unpack_from(fmt, buf, off)[0]
                if not (800 <= v <= 120000):
                    continue
                pace = dur * 1000.0 / v
                if 150 <= pace <= 720:
                    cands.append((abs(pace - 330), off, fmt, v))
        if cands:
            cands.sort()
            _, off, fmt, v = cands[0]
            dist = v
            note = "scan off=0x%x fmt=%s" % (off, fmt)
    return dur, dist, note


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--vhd")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--out", default=OUT_LOCAL)
    ap.add_argument("--manual", help="手工补充 CSV：date,avg_hr,max_hr,cadence,calories,rpe,note")
    ap.add_argument("--no-write", action="store_true")
    ap.add_argument("--series", help="把逐秒心率/步频/步幅另存到该目录")
    args = ap.parse_args()

    vhd_path = find_vhd(args.vhd)
    if not vhd_path or not os.path.exists(vhd_path):
        print("找不到 Androws 的 data.vhd，请用 --vhd 指定")
        sys.exit(1)
    print("镜像:", vhd_path, "mtime", time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(os.path.getmtime(vhd_path))))

    vhd = DynamicVHD(vhd_path)
    fs = Ext4(vhd, 0x200)

    files = pick_live(fs)
    print("发现 %d 个 record 文件" % len(files))

    rows = []
    for path, fname, sub in files:
        meta = parse_record_name(fname)
        if not meta:
            continue
        ts, mode = meta
        try:
            node = fs.resolve(path)
            buf = fs.file_bytes(node)
        except Exception as e:  # noqa: BLE001
            print("  读取失败", path, e)
            continue
        dur, dist, note = parse_header(buf[:4096])
        hr_s, cad_s, step_s, snote = parse_samples(buf, dur)
        # 分块记录：文件头的 dur/dist 只描述第一块 → 用样本总数还原全程时长，
        # 距离按「第一块配速不变」等比放大（与云端差 0.3% 以内，够用）。
        chunked = bool(hr_s) and dur and len(hr_s) != dur
        if chunked:
            scale = len(hr_s) / float(dur)
            if dist:
                dist = int(round(dist * scale))
            dur = len(hr_s)
            note = (note + " / 距离按时长等比放大") if note else "分块估算"
        lt = time.localtime(ts)
        row = {
            "date": time.strftime("%Y-%m-%d", lt),
            "time": time.strftime("%H:%M:%S", lt),
            "type": SPORT.get(mode, "type%d" % mode),
            "distance_km": round(dist / 1000.0, 3) if dist else "",
            "duration_s": dur or "",
            "pace_s_per_km": int(round(dur * 1000.0 / dist)) if (dur and dist) else "",
            "avg_hr": "", "max_hr": "", "cadence": "", "calories": "",
            "source": "vhd:" + sub,
        }
        if hr_s:
            valid = [x for x in hr_s if x > 40]
            if valid:
                row["avg_hr"] = int(round(sum(valid) / len(valid)))
                row["max_hr"] = max(valid)
            cad_v = [x for x in cad_s if x > 40]
            if cad_v:
                row["cadence"] = int(round(sum(cad_v) / len(cad_v)))
            if hr_s and len(hr_s) >= 60:
                half = len(hr_s) // 2
                h1 = [x for x in hr_s[:half] if x > 40]
                h2 = [x for x in hr_s[half:] if x > 40]
                if h1 and h2:
                    row["note"] = "前半/后半心率 %.0f→%.0f" % (sum(h1)/len(h1), sum(h2)/len(h2))
        if args.series and hr_s:
            os.makedirs(args.series, exist_ok=True)
            sp = os.path.join(args.series, "%d_%d_series.csv" % (ts, mode))
            with open(sp, "w", encoding="utf-8", newline="") as f:
                w2 = csv.writer(f)
                w2.writerow(["sec", "hr", "cadence", "stride_cm"])
                for i in range(len(hr_s)):
                    w2.writerow([i + 1, hr_s[i], cad_s[i], step_s[i]])
        rows.append(row)
        print("  %s %s  %-6s %8s km  %5s s  %5s  HR %s/%s  cad %s  [%s] %s" % (
            row["date"], row["time"], row["type"],
            row["distance_km"], row["duration_s"],
            fmt_pace(row["pace_s_per_km"]),
            row["avg_hr"] or "-", row["max_hr"] or "-", row["cadence"] or "-",
            note, snote))

    if args.manual and os.path.exists(args.manual):
        import csv as _csv
        with open(args.manual, encoding="utf-8-sig") as f:
            for m in _csv.DictReader(f):
                for r in rows:
                    if r["date"] == m.get("date"):
                        for k in ("avg_hr", "max_hr", "cadence", "calories"):
                            if m.get(k):
                                r[k] = m[k]
        print("已合并手工补充:", args.manual)

    if args.list or args.no_write or not rows:
        return

    os.makedirs(os.path.dirname(args.out), exist_ok=True)
    old = []
    if os.path.exists(args.out):
        with open(args.out, encoding="utf-8-sig") as f:
            old = list(csv.DictReader(f))
    key = lambda r: tuple(str(r.get(k, "")) for k in ("date", "time", "type", "distance_km"))  # noqa: E731
    old_by_key, dedup_old = {}, []
    for r in old:
        k = key(r)
        if k in old_by_key:
            for c in COLS:
                if not old_by_key[k].get(c) and r.get(c):
                    old_by_key[k][c] = r[c]
        else:
            old_by_key[k] = dict(r)
            dedup_old.append(old_by_key[k])
    added = 0
    for r in rows:
        k = key(r)
        if k in old_by_key:
            tgt = old_by_key[k]
            for c in COLS:                     # 新数据只补空，不覆盖已填
                if not tgt.get(c) and r.get(c):
                    tgt[c] = r[c]
        else:
            old_by_key[k] = dict(r)
            dedup_old.append(old_by_key[k])
            added += 1
    merged = dedup_old
    with open(args.out, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=COLS)
        w.writeheader()
        for r in merged:
            w.writerow({k: r.get(k, "") for k in COLS})
    print("\n新增 %d 条（累计 %d 条）-> %s" % (added, len(merged), args.out))


def fmt_pace(sec):
    if not sec:
        return "-"
    return "%d:%02d" % (sec // 60, sec % 60)


if __name__ == "__main__":
    main()