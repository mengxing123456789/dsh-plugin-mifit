# -*- coding: utf-8 -*-
"""用 passToken 免扫码续票，并试多种 Huami 登录参数组合，直到拿到 app_token。

前情：扫码链路已经跑通到 serviceToken（clientSign 签名正确），但
`account.huami.com/v2/client/login` 回 {"error_code":"0100"}。0100 是 Huami 的
通用拒绝码，需要试参数组合（dn / source / app_version / device_model）。

用法：
    python mifit_session.py            # 续票 + 试组合，成功就写 token
    python mifit_session.py --show     # 只预览组合，不发请求
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import sys
import time
import urllib.parse

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import mifit_cloud as mc  # noqa: E402
from http.cookiejar import CookieJar, Cookie

PASS_PATH = os.path.join(os.path.expanduser("~"), ".mifit_passtoken.json")
SVC_PATH = os.path.join(os.path.expanduser("~"), ".mifit_service_token.json")
UA_APP = "MiFit/4.6.0 (iPhone; iOS 14.0.1; Scale/2.00)"
DN_LONG = ("account.huami.com,api-user.huami.com,api-watch.huami.com,"
           "api-analytics.huami.com,app-analytics.huami.com,api-mifit.huami.com")


def load_json(p):
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def save_json(p, d):
    with open(p, "w", encoding="utf-8") as f:
        json.dump(d, f, ensure_ascii=False, indent=2)
    try:
        os.chmod(p, 0o600)
    except Exception:  # noqa: BLE001
        pass


def make_jar(pass_token, user_id, device_id):
    jar = CookieJar()

    def add(name, value, domain="account.xiaomi.com"):
        jar.set_cookie(Cookie(0, name, value, None, False, domain, True, False,
                              "/", True, False, None, False, None, None, {}, False))

    add("passToken", pass_token)
    add("userId", str(user_id))
    add("sdkVersion", "3.9")
    add("deviceId", device_id)
    return jar


def refresh_service_token(pass_token, user_id, device_id="", sid="mihealth"):
    """用 passToken 走 serviceLogin 免密续票，返回 (service_token, info)。"""
    device_id = device_id or hashlib.md5(("mifit-" + str(user_id)).encode()).hexdigest()[:16].upper()
    jar = make_jar(pass_token, user_id, device_id)
    opener, jar = mc.build_opener(jar)
    q = urllib.parse.urlencode({"sid": sid, "_json": "true", "callback": "", "locale": "zh_CN"})
    st, hd, raw = mc.http(opener, "https://account.xiaomi.com/pass/serviceLogin?" + q,
                          headers={"User-Agent": UA_APP})
    j = mc.json_body(raw) or {}
    mc.log("refresh", "serviceLogin code=%s desc=%s" % (j.get("code"), j.get("desc") or j.get("description")))
    if j.get("code") != 0 or not j.get("location"):
        return None, j
    loc, nonce, ssec = j.get("location"), j.get("nonce"), j.get("ssecurity")
    if nonce and ssec:
        nsec = "nonce=%s&%s" % (nonce, ssec)
        sign = base64.b64encode(hashlib.sha1(nsec.encode()).digest()).decode()
        loc = loc + "&clientSign=" + urllib.parse.quote(sign)
    st2, hd2, raw2 = mc.http(opener, loc, headers={"User-Agent": UA_APP})
    cookies = {c.name: c.value for c in jar}
    tok = cookies.get("serviceToken")
    mc.log("refresh", "STS HTTP %s serviceToken=%s" % (st2, "有" if tok else "无"))
    return tok, j


def combos(service_token, user_id, device_id):
    base = {
        "app_name": "com.xiaomi.hm.health",
        "code": service_token,
        "country_code": "CN",
        "device_id": device_id,
        "grant_type": "code",
        "third_name": "xiaomi",
        "allow_registration": "false",
        "lang": "zh_CN",
    }
    out = []
    for name, extra in [
        ("A_short_dn", {"app_version": "3.61.0", "device_model": "android_phone",
                        "dn": "account.huami.com", "source": "account.huami.com"}),
        ("B_long_dn", {"app_version": "3.61.0", "device_model": "android_phone",
                       "dn": DN_LONG, "source": "com.xiaomi.hm.health:3.61.0:361000"}),
        ("C_long_dn_phone", {"app_version": "4.6.0", "device_model": "phone",
                             "dn": DN_LONG, "source": "com.xiaomi.hm.health:4.6.0:406000"}),
        ("D_huami_phone", {"app_version": "4.6.0", "device_model": "android_phone",
                           "dn": DN_LONG, "source": "com.xiaomi.hm.health:4.6.0:406000",
                           "third_name": "huami_phone"}),
        ("E_xiaomi_login_token", {"app_version": "6.3.5", "device_model": "android_phone",
                                  "dn": DN_LONG, "source": "com.xiaomi.hm.health:6.3.5:635000",
                                  "grant_type": "access_token"}),
    ]:
        d = dict(base)
        d.update(extra)
        if "third_name" in extra:
            d["third_name"] = extra["third_name"]
        out.append((name, d))
    return out


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--show", action="store_true")
    ap.add_argument("--sid", default="mihealth")
    a = ap.parse_args(argv)

    if not os.path.isfile(PASS_PATH):
        mc.die("session", "没有 passToken 文件，先扫码一次")
    cred = load_json(PASS_PATH)
    uid = cred["userId"]
    device_id = hashlib.md5(("mifit-" + str(uid)).encode()).hexdigest()[:16].upper()

    tok = None
    if os.path.isfile(SVC_PATH):
        cached = load_json(SVC_PATH)
        if time.time() - cached.get("ts", 0) < 3600:
            tok = cached.get("serviceToken")
            mc.log("session", "复用 1 小时内的 serviceToken")
    if not tok:
        tok, info = refresh_service_token(cred["passToken"], uid, device_id, a.sid)
    if not tok:
        mc.die("session", "passToken 续票失败，需要重新扫码",
               json.dumps(info, ensure_ascii=False)[:600] if info else "")
    save_json(SVC_PATH, {"serviceToken": tok, "userId": uid, "ts": time.time()})

    if a.show:
        for name, d in combos(tok[:8] + "...", uid, device_id):
            print(name, json.dumps(d, ensure_ascii=False))
        return 0

    opener, _jar = mc.build_opener()
    for name, d in combos(tok, uid, device_id):
        st, hd, raw = mc.http(opener, "https://account.huami.com/v2/client/login", data=d,
                              headers={"User-Agent": UA_APP})
        j = mc.json_body(raw) or {}
        ti = (j or {}).get("token_info") or {}
        mc.log("huami", "%s → HTTP %s %s" % (name, st, json.dumps(j, ensure_ascii=False)[:200]))
        if ti.get("app_token"):
            out = {"app_token": ti["app_token"], "login_token": ti.get("login_token"),
                   "user_id": ti.get("user_id"), "region": "cn",
                   "saved_at": time.strftime("%Y-%m-%dT%H:%M:%S"), "combo": name}
            save_json(os.path.join(os.path.expanduser("~"), ".mifit_token.json"), out)
            print("TOKEN_OK combo=%s user_id=%s" % (name, out["user_id"]))
            return 0
    print("ALL_COMBOS_FAILED")
    return 2


if __name__ == "__main__":
    sys.exit(main())