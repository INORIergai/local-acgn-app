# -*- coding: utf-8 -*-
"""_r23-release.py —— 建 GitHub Release 并上传两个 exe 到 Releases 页"""
import os
import sys
import json
import time
import urllib.request
import urllib.parse
import urllib.error
import subprocess

OWNER = 'INORIergai'
REPO = 'local-acgn-app'
VER = '6.9.31'
TAG = 'v6.9.31'
# 按脚本位置推导（round24）：与 _r23-publish.py 同理，不写死开发机绝对路径。
_HERE = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.abspath(os.path.join(_HERE, '..'))
EXE = os.path.join(_ROOT, 'exe')


def _android_ver():
    """当前 Android 发行包版本号：优先 android-dist/android-version.json，回退 build.gradle。"""
    try:
        with open(os.path.join(_ROOT, 'android-dist', 'android-version.json'), encoding='utf-8') as f:
            v = str(json.load(f).get('versionName') or '').strip()
            if v:
                return v
    except Exception:
        pass
    try:
        import re
        with open(os.path.join(_ROOT, 'android', 'app', 'build.gradle'), encoding='utf-8') as f:
            m = re.search(r'versionName\s*=?\s*["\']([^"\']+)["\']', f.read())
            return m.group(1) if m else ''
    except Exception:
        return ''
# 成品落点（按顺序找第一个存在的）：
#   exe\<子目录>\    ← 整理后的自用区（round24 起本地只留免安装版，安装版/便携版通常不在这儿）
#   packaging\dist\ ← electron-builder 的默认产出目录（刚打完包就在这）
ASSETS = [
    ('CinemaVault-Setup-%s.exe' % VER, ['安装版', 'dist']),
    ('CinemaVault-Portable-%s.exe' % VER, ['便携版', 'dist']),
    # Android 安装包：与 PC 同一 Release 下发。版本号从 android-version.json 动态读，
    # 避免发新版 APK 时还得回来改这里（曾因写死 v5.1.0 导致上传被跳过）。
    ('CinemaVault-v%s-Android.apk' % _android_ver(), ['android-dist', 'out']),
]

# 增量热更新产物：发布者在跑本脚本前手动执行
#   python _cv_patch.py gen-manifest --root <root> --version <VER> --out out/cv-manifest-<VER>.json
#   python _cv_patch.py gen-patch --root <root> --baseline ... --target ... --out out/cv-patch-<from>-<to>.zip
# 脚本只识别并上传已生成的文件，不自动跑生成器（避免误发半成品）。
_OUT = os.path.join(_HERE, 'out')


def _extra_assets():
    """已生成的 manifest / patch 才加入上传清单（沿用下方上传/重试/跳过逻辑）。"""
    extra = []
    manifest = 'cv-manifest-%s.json' % VER
    if os.path.exists(os.path.join(_OUT, manifest)):
        extra.append((manifest, ['out']))
    if os.path.isdir(_OUT):
        for name in sorted(os.listdir(_OUT)):
            # 只上传目标版本的 patch，避免把历史 patch 一并带进来变成多余附件
            if name.startswith('cv-patch-') and name.endswith('-%s.zip' % VER) \
                    and os.path.isfile(os.path.join(_OUT, name)):
                extra.append((name, ['out']))
    return extra


ASSETS += _extra_assets()


def asset_path(name, subs):
    for sub in subs:
        if sub == 'dist':
            p = os.path.join(_HERE, 'dist', name)
        elif sub == 'out':
            p = os.path.join(_OUT, name)
        elif sub == 'android-dist':
            p = os.path.join(_ROOT, 'android-dist', name)
        else:
            p = os.path.join(EXE, sub, name)
        if os.path.exists(p):
            return p
    # 兼容根目录 exe/ 下直接命名的文件
    p_direct = os.path.join(EXE, name)
    if os.path.exists(p_direct):
        return p_direct
    return None
GIT = os.environ.get('GIT_EXE') or 'C:/Program Files/Git/cmd/git.EXE'

BODY = """本地优先的私人媒体库：AV / 里番 / 影视 / 动漫 / 漫画 / 小说 / 网文 七库合一。数据全部留在本机。

## v6.9.31 · B 站影视全面接入（电影/电视剧/纪录片/综艺）

**B 站不再只是一个「番剧源」**

之前只接了番剧（`media_bangumi`）。这次把 **影视（`media_ft`）** 也接上：

| 类型 | season_type | 入口 |
|---|---|---|
| 电影 | 2 | 追剧页新增「哔哩哔哩影视」源 |
| 电视剧 | 5 | 同上 |
| 纪录片 | 3 | 同上 |
| 综艺 | 7 | 同上 |
| 番剧 / 国创 | 1 / 4 | 追番页（原有） |

搜索「流浪地球」会同时给出 `[电影] 流浪地球2`（B站官方采购）和 `[UP主]` 的解说视频，
点电影进详情能选集、能播。

**修了一个会让用户以为播放器坏了的 bug**

B 站大会员内容在未登录/非会员时，**照样返回一个可播地址，但只有 3~6 分钟**。
之前的代码只判断「有没有播放地址」，于是会员电影静默播 6 分钟就断 ——
很多人会以为播放器坏了。现在会明确提示：

> 本集为大会员试看 · 只能播放前 6 分钟（完整约 132 分钟）· 登录大会员账号后可看完整

实测数据：《让子弹飞》完整 7915 秒，试看段 **361 秒**，判定准确。

**顺带修的三个问题**

- **B 站源定义里的 `media` 被忽略** —— engine 里写死「非 maccms 就是 anime」，
  导致新加的影视源挂不到追剧页
- **集名拼错** —— 电影只有一集时标题是「正片」，原来会拼成「第 正片 集」
- **花絮被当正片** —— 详情接口的 `section` 里是花絮/预告，现在只取 `section_type=0` 的正片

**技术上做了什么**

- 新增 `searchFt()`（影视搜索）、`getIndex()`（分类/地区/年份/评分筛选）、
  `getIndexConditions()`（筛选选项）、`getSeasonFull()`（完整详情）
- 新增 `detectPreview()`：双判据识别试看（`is_preview=1` 或 分段总长 < 完整时长 95%）
- 播放画质、可选档位、试看时长全部透传到前端

**说明**

- 只做在线播放：不下载、不转存、不分享。
- 大会员内容**不能绕过**，没有会员就是 6 分钟试看，这是 B 站服务端的策略。
- 免费内容未登录可看（实测 360P~480P）。

验收：`.runtime/verify-bili-api.js` **55 项全绿**。

## v6.9.30 · 登录态显示修准了，网盘入口不再隐身

**修的两个真 bug**

1. **Kmoe 登录了还显示「未登录」**
   判断依据写错了 —— 用的是「主页有没有退出按钮」，而 kzo.moe 压根没有这个词（登录后也没有）。
   现在改成和漫画爬虫同一套判据：主页出现 `/u/` 个人主页链接 + 「主頁」入口。
   顺带把「登录」按钮指向真正的登录页 `/login.php`（原来是主页，用户还得自己找入口）。

2. **ESJ Zone 打开是黑的**
   不是渲染问题 —— 是 `www.esjzone.cc` 在国内 **DNS 被污染**（解析到 `199.59.149.204`
   这类假 IP），连接压根建不起来，Electron 只能显示一个黑窗口。
   现在窗口里会直接告诉你「连接超时 · 该域名可能被墙或被 DNS 污染」，
   并给出两条出路：配代理，或用手动填 Cookie。

**网盘入口不再隐身**

123 云盘和百度网盘的接入一直是有的，但只有「已授权」或「已绑定目录」时才显示卡片 ——
没授权时整块是空的，看起来像不支持。现在未授权也会显示卡片，点「去授权」直接跳到
授权入口（123 云盘支持「⚡ 一键快速授权」，不需要自建应用）。

**新增：用本机浏览器验证**

国内一些站点（ESJ、Cloudflare 保护的站）直连必失败。账号列表里现在有
「用本机浏览器验证」按钮 —— 它会复用你本机 Chrome / Edge / ego-lite 的登录态与真实指纹，
用真实浏览器去访问一次再判定。首次可能需要几秒到几十秒。

这个能力应用里其实早就有（抓海报、过 Cloudflare 都在用），只是没接到账号中心。
它不会自动跑（会弹窗），只有你点按钮才触发。

**说明**

- 需要代理才能打开的站点（如 ESJ），请在「设置 → 代理」里配好代理再用。
- 这一版主进程有改动（登录窗的错误提示），建议用全量安装包。"""


def get_token():
    r = subprocess.run([GIT, 'credential', 'fill'],
                       input='protocol=https\nhost=github.com\n\n',
                       capture_output=True, text=True,
                       encoding='utf-8', errors='replace')
    for line in r.stdout.splitlines():
        if line.startswith('password='):
            return line.split('=', 1)[1].strip()
    return None


TOKEN = get_token()
if not TOKEN:
    print('✗ 取不到凭据')
    sys.exit(1)

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler())


def api(method, url, body=None, timeout=120, retries=5):
    """带重试的 GitHub API 调用（round25 加）。

    本机走宿主代理时偶发 `SSL: UNEXPECTED_EOF_WHILE_READING` / 502 Bad Gateway，
    属瞬时故障；对网络异常与 5xx 做指数退避重试，4xx 直接返回。
    """
    if not url.startswith('http'):
        url = 'https://api.github.com' + url
    data = json.dumps(body).encode('utf-8') if body is not None else None
    last = (0, '')
    for attempt in range(retries + 1):
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header('Authorization', 'Bearer ' + TOKEN)
        req.add_header('Accept', 'application/vnd.github+json')
        req.add_header('User-Agent', 'cinema-vault-release')
        if data:
            req.add_header('Content-Type', 'application/json')
        try:
            r = OPENER.open(req, timeout=timeout)
            raw = r.read().decode('utf-8')
            return r.status, (json.loads(raw) if raw.strip() else {})
        except urllib.error.HTTPError as e:
            txt = e.read().decode('utf-8', 'replace')[:500]
            if e.code >= 500 and attempt < retries:
                last = (e.code, txt)
            else:
                return e.code, txt
        except Exception as e:
            last = (0, '%s: %s' % (type(e).__name__, str(e)[:250]))
            if attempt >= retries:
                return last
        wait = min(2 ** (attempt + 1), 20)
        print('  ! %s .../%s 失败（%s）→ %ds 后重试 %d/%d'
              % (method, url.rstrip('/').split('/')[-1], str(last[1])[:70], wait, attempt + 1, retries))
        sys.stdout.flush()
        time.sleep(wait)
    return last


# ------------------------------------------------------- 1) 建 / 取 release
s, rel = api('GET', '/repos/%s/%s/releases/tags/%s' % (OWNER, REPO, TAG))
if s == 200:
    print('release %s 已存在（id=%s）' % (TAG, rel['id']))
    release = rel
else:
    print('创建 release %s ...' % TAG)
    s, rel = api('POST', '/repos/%s/%s/releases' % (OWNER, REPO), {
        'tag_name': TAG,
        'target_commitish': 'android-native-v5-handoff',
        'name': 'Cinema Vault %s · 午夜场' % TAG,
        'body': BODY,
        'draft': False,
        'prerelease': False,
    })
    if s not in (200, 201):
        print('✗ 建 release 失败：%s %s' % (s, rel))
        sys.exit(1)
    release = rel
    print('  ✅ release id=%s  tag=%s' % (rel['id'], rel['tag_name']))

print('  URL: %s' % release.get('html_url'))

# ------------------------------------------------------- 2) 上传附件
existing = {a['name']: a['size'] for a in release.get('assets', [])}
print('\n现有附件:', existing or '(无)')

upload_url = release['upload_url'].split('{')[0]

for name, subs in ASSETS:
    p = asset_path(name, subs) or os.path.join(_HERE, 'dist', name)
    # Android APK 的回退：android-dist 里通常只留 `CinemaVault-Android.apk`（构建脚本的产出名），
    # 没有带版本号的那份。找不到时回退到不带版本的名字，但仍按带版本号的名字上传。
    if not os.path.exists(p) and name.startswith('CinemaVault-v') and name.endswith('-Android.apk'):
        p = asset_path('CinemaVault-Android.apk', subs) or p
    if not os.path.exists(p):
        print('✗ 找不到 %s（已找过 exe\\%s 与 packaging\\dist）' % (name, '/exe\\'.join(subs)))
        continue
    size = os.path.getsize(p)
    if name in existing:
        print('\n[跳过] %s 已存在（%.1f MB）' % (name, existing[name] / 1048576))
        continue

    print('\n上传 %s（%.1f MB）...' % (name, size / 1048576))
    with open(p, 'rb') as fh:
        data = fh.read()

    url = '%s?name=%s' % (upload_url, urllib.parse.quote(name))
    req = urllib.request.Request(url, data=data, method='POST')
    req.add_header('Authorization', 'Bearer ' + TOKEN)
    req.add_header('Content-Type', 'application/octet-stream')
    req.add_header('User-Agent', 'cinema-vault-release')

    ok = False
    for attempt in range(3):
        t0 = time.time()
        try:
            r = OPENER.open(req, timeout=3600)
            res = json.loads(r.read().decode('utf-8'))
            print('  ✅ 完成 %.1fs  下载地址: %s' % (time.time() - t0, res.get('browser_download_url')))
            ok = True
            break
        except urllib.error.HTTPError as e:
            body = e.read().decode('utf-8', 'replace')[:300]
            print('  ✗ HTTP %s %s' % (e.code, body))
            if e.code in (422, 400):
                break
            time.sleep(5 * (attempt + 1))
        except Exception as e:
            print('  ✗ %s: %s' % (type(e).__name__, str(e)[:200]))
            time.sleep(5 * (attempt + 1))
    if not ok:
        print('  ⚠ %s 上传未成功，可在网页端手动补传' % name)

# ------------------------------------------------------- 3) 汇总
s, rel2 = api('GET', '/repos/%s/%s/releases/tags/%s' % (OWNER, REPO, TAG))
print('\n' + '=' * 66)
print('Release: %s' % rel2.get('html_url'))
print('标签   : %s' % rel2.get('tag_name'))
for a in rel2.get('assets', []):
    print('  %-34s %8.1f MB  %s' % (a['name'], a['size'] / 1048576, a['browser_download_url']))
print('=' * 66)
