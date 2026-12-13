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
VER = '6.9.48'
TAG = 'v6.9.48'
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

## v6.9.48 · 书架铺满视窗 + 系列/合集全局聚合 + 新增显示控件

**漫画库 / 小说库这次把「看着别扭」的几处一起收拾了。**

1. **系列栏以前只认得出 1 个系列** —— 因为聚类只在「当前文件夹里的直接文件」里做，
   而且要求同名 ≥3 本才算系列。2435 本漫画里只有「魔女之旅」达标。
   现在改成**全库范围聚类**：取名优先用 NFO / 文件夹名（displayTitle），
   自动去掉「卷01 / 第12话 / vol.3」这类卷次尾巴，**同名 2 本即成系列**。
   漫画库现在识别出 **134 个系列**（Q 全知读者视角 259 本、日月同错 178 本、
   黑丨化吧！圣女大人 134 本……），小说库 49 个。
2. **合集分栏同理** —— 以前只列当前这一层的文件夹，现在**递归列出全库所有文件夹**
   （含子目录，共 32 个），子目录会标出属于哪个上层目录；
   页头一个开关就能切回「只显示本层」。
3. **视窗铺满** —— 书架不再被限死在 1760px 宽，宽屏能真正用满；
   页头新增「铺满视窗 / 阅读宽度」开关，想看窄栏时随时切回来。
4. **新增显示控件**：卡片密度（紧凑 / 标准 / 大卡）、**封面墙**视图（只留封面排一墙）、
   **系列下拉**（全库系列一览，带本数，点一下直接筛出该系列）、
   合集层级开关 —— 全部记住在本机，下次打开还是你调好的样子。

> **升级提醒**：本版未改主进程，可直接走**增量热更新**，
> 也可以用全量安装包覆盖安装；`CinemaVault-Cache`（海报缓存与库）不会被删。

## v6.9.47 · 多选 + 一键处理

**桌面端终于有多选了。**

以前这套批量操作的骨架其实早就写在代码里（`selectedMovies` + 底部批量栏），
但入口只接在**移动端**（长按卡片 / 托盘的「批量管理」），桌面端点卡片永远是
「打开详情」，批量栏永远不弹出来 —— 看上去就像「这软件没有多选」。

这版补齐了桌面端，并顺手把批量动作做对：

1. **入口**：工具栏右上「☑ 批量」按钮；卡片左上角悬停出现圆框，点一下就选中
   （不用先进批量模式）。批量模式下点卡片本体 = 切换选中，不会误开详情。
   `Shift` 连选、`Ctrl+A` 全选当前页、`Esc` 退出。
2. **动作全部改成「设为语义」**：原来的「⭐ 收藏 / ✓ 标记已看」是**逐条 toggle** ——
   选中的条目里有的已收藏、有的没收藏时，点一下会把已收藏的又取消掉，越批量越乱。
   现在是「要收藏就都收藏，要已看就都已看」，并补了「取消收藏 / 标记未看」。
3. **新增动作**：反选、批量打标签 / 去标签、批量刮封面（异步，进度实时显示，
   同时挂到右上角任务中心）、批量移出媒体库（默认**只删记录、保留本地文件**，
   要连磁盘文件一起删会二次确认）。
4. **连续操作**：做完一个动作**不清空选择**，可以接着做第二件事（先标记已看、
   再收藏、再打标签）；要清空按「完成 / 取消」。

> **升级提醒**：本版未改主进程，可直接走**增量热更新**（约 600KB），
> 也可以用全量安装包覆盖安装；`CinemaVault-Cache`（海报缓存与库）不会被删。
## v6.9.46 · 修掉「另一个实例还在运行」的误报

**这版改的是主进程，所以只发全量安装包。**

启动时那个黄色警告 ——「代码更新未完全生效 … 另一个 Cinema Vault 实例（或残留的
后台进程）还在运行」—— 让人以为开了两个实例。真相比弹窗说的普通得多：

Windows 会**独占锁住「已经被加载使用」的文件**（原生模块 `.node` / dll / exe）。
占用者通常就是**应用自己的后台任务**（刮削封面、扫描媒体库、批量重建……）——
它们加载了运行目录里的 `better_sqlite3.node`，这份文件在启动同步时就写不进去。

更关键的是：运行目录里那份与新版**内容其实一模一样**（只是 mtime 不同），
本来根本不需要更新，却因为「写不进去」被记成待更新 → 每次启动都重试 →
每次都弹窗。于是你被无辜地告知「你开了两个实例」。

这版做了两件事：

1. **锁住 ≠ 需要更新**：同步前先比内容哈希（sha256），内容一致就直接跳过，
   不再惊动你；只有真的存在差异的文件才算「待更新」。
2. **文案说实话**：万一真的需要更新，弹窗会说明真实原因（后台任务或上次没退干净的
   后端进程占着原生模块）、影响范围（数据与界面不受影响），以及怎么处理
   （任务跑完或在托盘里完全退出后重开，就会自动补齐）。

> **安装提醒**：本版含主进程改动，**只发全量安装包，不提供增量补丁**。
> 请用 `CinemaVault-Setup-6.9.46.exe` 或 `CinemaVault-Portable-6.9.46.exe` 覆盖安装，
> 你的 `CinemaVault-Cache`（海报缓存与库）不会被删。

## v6.9.45 · 外壳同步 + 主进程版本判定与降级保护修复

**这版改的是主进程，所以只发全量安装包。**

- **版本号不再自相矛盾**：启动时判断「运行目录里的代码是不是本 EXE 自带的那份」，
  以前只比 `public/js/app.js` 与 `server.js` 两个哨兵文件 —— 而 6.9.41→6.9.43 之间
  这两个文件一个字节都没变（补丁只换 runtime，EXE 自带的 payload 还是旧的），
  于是补丁升上来的新版 runtime 被误判成旧代码，`app-version.json` 被改回旧版本号。
  现在改成先比 `package.json` 的版本号（每次发布必变），再比哨兵内容。
- **降级保护重新生效**：补丁热更新只换 runtime 文件、不换 EXE，
  `.build-stamp` 里的版本号永远停在旧 EXE 版本 —— 用它判断「运行目录是否比 EXE 新」，
  等于这道闸门在补丁升级后一直没开，旧 EXE 启动会把更新的运行目录覆盖回旧代码。
  现在按运行目录的真实版本（`app-version.json`）判断。

> **安装提醒**：本版含主进程改动，**只发全量安装包，不提供增量补丁**。
> 请用 `CinemaVault-Setup-6.9.45.exe` 或 `CinemaVault-Portable-6.9.45.exe` 覆盖安装，
> 你的 `CinemaVault-Cache`（海报缓存与库）不会被删。
> 6.9.44 的功能修复仍可先走增量（`cv-patch-6.9.43-6.9.44.zip`，约 600KB），
> 想一步到位就直接装 6.9.45 全量包。

## v6.9.44 · 海报不再损坏 + 阅读进度看得见 + 书架排版

**海报为什么坏了（先说结论）**

不是搬应用搬丢的。真凶是 6.9.37 的安装器误删过一次 `CinemaVault-Cache`：
数据库里的封面文件名还在，文件没了 —— 记录没坏，图没了。
旧缓存目录和现在的 `CinemaVault-Cache` 文件名集合完全一致，迁移是整份拷贝，没丢东西。

这次做了三件事：

1. **口径归一**：数据库现在只存 `cache/posters/<名字>`，不再存绝对路径，
   也不再存「扫描目录里的原图路径」。海报文件统一放缓存根（跟着安装目录走），
   应用搬到别的盘、缓存跟着走，不会坏。
2. **缺失回填**：已把 2510 条丢失的封面找回来（1531 张来自旧缓存、820 张来自
   媒体目录旁边的同名封面），剩 154 条确实没有源文件的已标记为「缺失」。
3. **优雅降级**：封面加载失败时露出「书名文字封面」占位，不再是浏览器的裂图。

**阅读进度**

以前每本漫画看不到读到哪儿了。现在全库统一：卡片右上角状态角标 + 海报底边进度条，
列表模式整行一条。

**最近阅读**

从搜索结果进去读的书，之前读完/在读都进不了「最近阅读」—— 现在在读/已读/搁浅都收，
按最后阅读时间倒序。

**书架排版**

1920 宽屏下主页面两侧死白从 208px 收到 26px，主网格从 3 列变 9 列；
系列轨道改固定宽度，不再出现单项被拉成巨幅。

**交互反馈**

新增一套统一交互层：圆角、按压反馈、键盘焦点环、禁用态都一致了。

> 安装建议：用 `CinemaVault-Setup-6.9.44.exe` 或 `CinemaVault-Portable-6.9.44.exe`
> 覆盖安装即可，`CinemaVault-Cache`（海报缓存和你的库）不会被删。
> 本版主进程未改动，同时提供增量热更新。

## v6.9.43 · 封面按需重建（漫画/小说打开即出图）

6.9.37 的安装器误删过一次 `CinemaVault-Cache`，海报文件没了，但数据库里仍留着
文件名 —— 首页/书架于是只显示黑块占位，卡片从封面取的环境色也没了。

这版加了两层恢复：

1. **按需恢复**：海报接口 404 前先找本地源文件（`localPosterPath`、视频同目录的
   `-poster.jpg` / `poster.jpg`），找到就复制回缓存并正常返回。
2. **后台重建**：「缺封面」任务不再只看数据库字段，而是检查缓存文件是否真的存在；
   对「有 posterPath 但文件丢了」的记录强制重新生成封面 ——
   EPUB/CBZ 解压内嵌图、PDF 渲染首页（Windows 回退到系统 Edge 渲染）。
   任务在启动后自动跑，封面会陆续回来，不需要你手动清库或重扫。

实测：空缓存下启动，漫画 PDF 封面按约 58 张/秒重新生成，接口返回 200 + JPEG。

## v6.9.41 · 修全量更新删缓存 + 装完自动打开

6.9.37 把「自动退出 → 静默安装」做出来了，但实测踩到两个回归，这版修掉：

**1）全量更新会连海报缓存一起删掉**

旧版卸载器删除安装目录时，会把 `CinemaVault-Cache`（海报 / 番剧封面 /
user-browser 登录 profile）整个删掉。缓存根在安装目录里，卸载器不会区分。

现在安装器在卸载前先把它**同盘改名**到安装目录同级的 `CinemaVault-Cache.preserve`
（秒级完成），装完再改回来 —— 卸载器只看到安装目录，缓存完全不受影响。

**2）装完没有自动打开**

6.9.37 在安装器还没退出时就启动新 exe，而且旧的 `quit-for-install.json`
没有清掉，新进程一启动就看到退出信号，立刻退出。

现在安装器收尾时先删掉退出信号，再通过 Windows 的 **WMI（Win32_Process.Create）**
启动应用：进程由系统 WMI 服务创建，不属于安装器的 Job Object，安装器退出时
不会被连带结束，所以「点立即安装 → 自动退出 → 静默安装 → 自动打开」是完整闭环。

说明：
- 6.9.37 已经删过一次缓存的用户，海报会按需重新生成，库数据（电影/漫画/小说/进度）
  不受影响。
- 本版安装器有变化，只发全量安装包。
"""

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
