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
VER = '7.0.4'
TAG = 'v7.0.4'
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
    # 6.9.54 起只发桌面端，不捆 APK：Android 走独立的 android-v5.10.x Release 线，
    # 不再与 PC 版本共用同一个 Release。需要恢复捆绑时把下面这行取消注释即可：
    # ('CinemaVault-v%s-Android.apk' % _android_ver(), ['android-dist', 'out']),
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

## v7.0.4 · 封面搜索三处加固

### 这一版解决的问题

**1. 动漫库搜不到长尾作品（带装饰符的标题）**

- 动漫库的本地文件名常带装饰符：「…編 [720P x264 Hi10P AAC]」「[AsukaiArts] …」，
  而源站目录里存的是去掉这些的干净条目名 —— 只用原关键词搜必然零结果。
- 现在按「去装饰 → 去卷号 → 取首段 → 截前 12 字」逐级放宽地搜，首个命中即停。

**2. 小说库搜索会命中「另一本书」**

- 小说文件名常是 `01.epub` 这种章名，或带 `(z-library.sk, 1lib.sk)` 的源站后缀，
  拿它去搜会搜到毫不相干的书，表现为「书名明明对，搜出来却是别的书」。
- 现在改用**库里的书名**优先搜索，文件名与祖先目录名退为备选。

**3. 同一个作品、两种标题写法会被误判**

- 标题一致性闸门现在同时认 `title` 与 `cleanName` 取高分，
  避免真封面被当成「标题不符」丢掉。

### 升级提醒

- 本版**只改 payload 内的后端文件，未改主进程**，可走增量热更新（`cv-patch-7.0.3-7.0.4.zip`）；
- `CinemaVault-Cache`（海报缓存与库）不会被删；用户数据在 `%APPDATA%/CinemaVault/runtime/`。

## v7.0.3 · 修好三个实际用不了的问题 + 封面补全三处加固

### 这一版解决的问题

**1. Cloudflare「初始化验证」窗口打不开（提示"验证窗口被关闭，已取消"）**

- 拉起浏览器时不再把首个窗口隐藏启动（Node 的 `windowsHide` 会给 GUI 程序加 `CREATE_NO_WINDOW` + `SW_HIDE`，Edge 的第一个窗口是"看不见"打开的）。
- 自动清理本 app 自己的无头 Edge 实例（只匹配 `CinemaVault-Cache/.user-browser-data`，**不会碰你自己的浏览器**）。此前无头实例占着同一个 profile，Edge 是单实例，可见窗口会被转交后立即退出 ⇒ 永远没有窗口。

**2. 沉浸剧场（ORIKA）搜不到影片（名字对也搜不到、繁体搜简体搜不到）**

- FTS 全文检索对中文是"整串当一个词"，搜子串必然落空，繁简各存各的词。
- 现在 FTS 结果不足时自动用与原版工作台同一套模糊匹配补齐，繁简互通。
- 复验：`被寢取的巨乳人妻們` / `被寝取的巨乳人妻们` 各 3 条、`不潔之星` / `不洁之星` 各 4 条，两条接口结果完全一致。

**3. 解锁又上锁后，沉浸剧场 Ctrl+R 强制刷新一片空白**

- 根因：后端先返回 60 条、前端再过滤私密项，而那一页恰好全是私密内容，过滤后剩 0 条。
- 现在私密锁生效时由后端先剔除私密项再分页，刷新后照常显示漫画 / 小说封面（实测 60 条 = comic 46 + novel 14）。

### 其他改进

- **后端自愈**：桌面端存活期间后端静默退出（code=0）时，主进程改按崩溃自动拉起，不会再出现"只剩空界面、后端再也起不来"。
- **封面补全三处加固**：候选按来源轮转挑选；官方横版主视觉不再被误判为抽帧；**新增标题一致性闸门**——拦住模糊搜索返回的不相干条目（实测 kmoe 会把 4 部漫画都匹配成《第十一屆東立漫畫新人獎》），避免批量装上错图。
- **Z-Library 封面改抓原图**：修复镜像前缀 URL 导致的下载超时，缩略图规格升级为原图（实测 299×398/26KB → 600×800/215KB）。
- **91动漫 源**纳入候选并成为新装默认源。

### 升级提醒

- 本版**修改了主进程**，因此**不提供增量热更新补丁**，请直接下载全量安装包覆盖安装。
- `CinemaVault-Cache`（海报缓存与库）不会被删；用户数据在 `%APPDATA%/CinemaVault/runtime/`。

## v7.0.2 · 封堵 4 处弹黑窗的子进程调用

### 这一版解决的问题

桌面版在正常使用中会不定时在桌面上弹出黑色控制台窗口（打断游戏/全屏），这一版把已定位的 4 处子进程调用全部封掉：

- `utils/config.js` —— `execSync('route print -4')`（探测本机路由）补上 `windowsHide: true`。
- `routes/customization.js` —— `execSync('python ...')`（导入自定义壁纸脚本）补上 `windowsHide: true`。
- `utils/crawler/user-browser.js` —— `spawn(browserPath, args)`（刮削时唤起用户浏览器）补上 `windowsHide: true`。
- `utils/updater.js` —— 启动安装包的 `spawn` 从 `windowsHide: false` 改为 `true`。

### 升级提醒

- 本版**只改 payload 内的后端文件，未改主进程**，可走增量热更新（`cv-patch-7.0.1-7.0.2.zip`）；
- `CinemaVault-Cache`（海报缓存与库）不会被删；用户数据在 `%APPDATA%/CinemaVault/runtime/`。

## v7.0.1 · 折纸狐狸新图标 + 修复「重新刮削」整体失效

### 新图标：折纸狐狸

- 桌面端图标换成折纸狐狸：EXE 文件图标、开始菜单与桌面快捷方式、托盘图标、窗口标题栏图标全部同步。
- ⚠️ 图标属于 **EXE 资源**，增量补丁带不到 —— 想换图标请装全量安装包。

### 修复：手动「重新刮削」整体失效

- 根因：`utils/scanner.js` 里 `dirAvidResult` 用 `let` 声明在 `else` 块内，却被块外的「合并数据」逻辑引用
  → 凡是走网络刮削分支的影片都会抛 `ReferenceError`，标题 / 简介 / 海报一步都写不进去
  （实测 649 次重刮有 578 次直接失败）。
- 修复：把声明提到函数作用域。现在手动重刮 / 全量扫描 / 入库自愈都能正常落库。
- 影响面：v7.0.0 的公开版里「重新刮削」是坏的，v7.0.1 修好了。

### 升级提醒

- 本版**未改主进程其它逻辑**，可走增量热更新（`cv-patch-7.0.0-7.0.1.zip`，约 17 KB）；
- 但**要拿到新图标必须装全量包** `CinemaVault-Setup-7.0.1.exe`；
- `CinemaVault-Cache`（海报缓存与库）不会被删；用户数据在 `%APPDATA%/CinemaVault/runtime/`。

## v7.0.0 · ORIKA 沉浸剧场（十二重境主题博物画廊 + 在线优先主舞台）

### 这是什么

- 主入口升级为 **ORIKA 沉浸剧场**（`/stage.html`）：胶片轨主舞台 + 海报墙 + 播单 / 缪斯 /
  标签 / 在线 / 放映室。原版工作台 `library.html` 保留，剧场内可一键返回。

### 十二重境 · 主题博物画廊（13 套）

- 完整还原原版 12 套主题（纸雕 / 宋韵 / 慕夏 / 暖笺 / 墨霄 / 影棚 / 锐刃 / 黑曜 / 鲸渊 /
  棱镜 / 朔月 / 云境）+ 暮蓝剧场。
- 每套主题是一套完整的物理世界观与空间形制：纸雕四层硬边折纸投影与悬停纵向剥离、
  宋韵立轴天青绫裱框与朱砂双细线、影棚 `● REC 24FPS 35MM` 取景框与胶片齿孔导轨、
  鲸渊双层声呐同心雷达环、锐刃 2px 锐角战术框与绯红刀锋横劈、黑曜 28px 精密制图网格。
- **浅色主题对比度铁律**：按钮 / 弹窗 / 下拉框在浅色模式统一为高对比深墨字，
  修复此前「白字浅底看不清」的 bug。
- 主题原生氛围微粒引擎：按主题切换独立物理形态（折纸菱形、金桂花瓣、35mm 放映光束、
  声呐气泡、四角星芒、折射三角、绯红激光、制图十字），关闭即清空画布。

### 在线优先 + 隐私分区

- 主舞台一键「▶ 在线直看」：接入 62 个动漫源 + Kazumi + 8 个漫画/轻小说适配器。
- 右上角隐私锁与 `/api/auth/sections` 联动：上锁立即隐藏 AV 与里番入口，解锁恢复。
- 修复「全部」分类下漫画与小说海报 404。

### 剧场附加工具

- 播放器 `🎞 画质` 滤镜台（5 种滤镜 + 亮度/对比度/饱和度 + PNG 截帧 + A-B 循环）
- `🎫 私人放映票根工坊`（Canvas 实体票根 + 撕票动效 + PNG 导出）
- `🍸 今夜心情特调`、右下角 `放映室时钟 & 护眼番茄钟`

### 修复：沉浸剧场海报碎图

- 根因：新前端把库里的 `localPosterPath`（后端内部相对形式 `cache/posters/<name>`）整段
  拼进 `/api/movie/poster/`，而该路由只接受文件名 → 命中不了 → 满屏 404 碎图。
- 修复：与旧工作台同口径只取文件名作候选，`posterPath` 优先。实测 29 张碎图 → 0。

### 升级提醒

- 本版**未改主进程**（`main.js` 与 6.9.58 字节级一致），**可走增量热更新**
  （`cv-patch-6.9.58-7.0.0.zip`，约 214 KB）；也可用全量安装包覆盖安装。
- `CinemaVault-Cache`（海报缓存与库）不会被删；用户数据在 `%APPDATA%/CinemaVault/runtime/`。

## v6.9.58 · 修复桌面端整页卡顿（空闲 GPU/渲染 CPU 70-100% → 0-1%）

### 深度定位到的三个根因

1. **导航选中图标 nvBreath 无限动画 filter: drop-shadow**
   round-nav-icons.css 对 .nav-item.active .nv-ic 做 filter 呼吸动画，.nav-item:hover .nv-ic 也挂 filter；filter 是非合成属性，每帧触发重绘。
2. **性能层去毛玻璃规则被后续 !important 压掉**
   perf-round89.css 的全局 * { backdrop-filter: none !important } 特异性为 0，被 round-motion-extras / polish / round131-glass-ui / player-v2 等类级 !important 覆盖，实测仍有 **37 个元素在跑 backdrop-filter**（包括隐藏但仍在渲染的整屏 #aiModal blur 12px + 卡片 blur 30px、首页 536×1904 聊天气泡 blur 18px）。任意持续动画都会让 GPU 进程逐帧重算这些模糊，CPU 飙到 70–100%，点击和窗口操作因此延迟约 1 秒。
3. **m1 鲸渊主题大面积声呐环持续动画**
   .hcs-main 上两个大面积径向渐变声呐环（orika-sonar-focus / orika-sonar-subtle）即使只用 transform/opacity，也把 GPU 进程 CPU 拉到约 59%。

### 修复

- nvBreath 改为只动画 opacity（合成器友好），悬停反馈改用 transform: scale(1.08)，去掉 .nv-ic 上的 filter。
- perf-round89.css 用高特异性 :not(#id) 选择器让全局去毛玻璃规则真正生效，并关闭白名单模糊。
- m1 声呐环改为静态低透明度显示，不再持续动画。
- 实测：12 套主题与主要视图 backdrop=0，空闲仅剩 nvBreath(opacity)，渲染/GPU CPU 0–1%；真实窗口点击 settle 8–141ms，长任务 62–141ms。

> **升级提醒**：本版未改主进程，可直接走增量热更新，也可用全量安装包覆盖安装；
> CinemaVault-Cache（海报缓存与库）不会被删。
>
> **本版仅桌面端**：Release 不捆绑 Android APK，Android 走独立的 android-v5.10.x 发布线。

## v6.9.57 · 修复确认按钮白字浅底（12 套主题对比度全部达标）

### 问题

追加的 ORIKA 样式层里，`orika-real-dom-v3.css` 把普通 `.btn` 背景改成了 `--surface-2` 浅底，
但 `palette-v8.css` 的对比度桥仍假设 `.btn` 是实心主色、强制 `color: var(--on-primary)`。
结果浅色主题下「确定 / 确认 / 保存」等普通 `.btn` 变成白字浅底（对比度约 1.0），几乎不可见；
深色主题下则变成深字深底。

### 修复（新增 `orika-buttons-fix.css`，7 页接入）

- 普通 `.btn`（surface-2 底）：文字跟随 `--text`，浅色主题深字、深色主题浅字，悬停同步
- 内联 `background:var(--primary)` 的保存/确认按钮：文字走 `--on-primary`（浅主色主题深字、深主色主题白字）
- 修正 r-paper / m2-gpt / m3-claude / m5-grok / m7-qwen / m9-minimax 的 `--btn-bg` 渐变，`.btn-primary` 与 `.btn-pill--primary` 对比度全部 ≥ 4.5
- 胶囊主按钮与危险按钮悬停保持实底，避免 `.btn:hover` 的 `--surface-3` 盖出白字浅底

### 12 套主题实测

普通按钮、内联主色按钮、`.btn-primary`、胶囊主按钮、危险按钮、次按钮在正常态与悬停态下对比度全部 **≥ 4.5**（最低 4.51）。

> **升级提醒**：本版未改主进程，可直接走增量热更新，也可用全量安装包覆盖安装；
> `CinemaVault-Cache`（海报缓存与库）不会被删。
>
> **本版仅桌面端**：Release 不捆绑 Android APK，Android 走独立的 `android-v5.10.x` 发布线。

## v6.9.56 · ORIKA 收尾轮：6.L 陪伴角色 + 6.P 杂项 + 6.O 响应式微调

**13 轮打磨正式收官，12 套主题的组件族全部闭环。**

### 6.L 陪伴角色（`orika-companion-6l.css`）

- 12 套主题全部保留角色，只换气泡材质/边框/圆角/阴影、关闭按钮形态、舞台投影与显隐过渡
- 不给 `#companionCanvas` 加 blur 或缩放；390px 下舞台底边 772 避开底栏 786
- 触控端关闭按钮放大到 28×28 并常显；`prefers-reduced-motion` / `.low-perf` 全降级

### 6.P 杂项（`orika-misc-6p.css` + 禁用主色清单文档）

- 大数字统一 `tabular-nums lining-nums` + 数字字体，正文不强制等宽
- 长标题单/双行安全截断、空标题显示「未命名」、芯片标签省略号
- 海报/封面/头像纯 CSS 主题斜纹破图占位（无 base64 / 外链图）
- 新增 `docs/ORIKA-6P-禁用主色清单.md`（9 类禁用 `--primary` 场景）

### 6.O 响应式微调（`orika-resp-6o.css`）

- ≥1400px 海报网格列宽护栏（1920 仍 6 列、1440 仍 4 列）
- <640px 普通弹窗内容区 padding 收敛到 18px 16px；详情/AI 底部抽屉与播放器满屏保持原样
- 表格 `overflow-x:auto`、芯片/标签 wrap 防溢出；1920/1440/1280/1024/800/390 六档视口零横向溢出
- 不动 860px 主断点、不动播放器控制条与侧栏 rail 逻辑

### Gemini 第 13 轮验收

- 6.L 陪伴角色：**9.6 / 10**
- 6.P 杂项：**9.5 / 10**
- 6.O 响应式微调：**9.4 / 10**

> **升级提醒**：本版未改主进程，可直接走增量热更新，也可用全量安装包覆盖安装；
> `CinemaVault-Cache`（海报缓存与库）不会被删。
>
> **本版仅桌面端**：Release 不捆绑 Android APK，Android 走独立的 `android-v5.10.x` 发布线。

## v6.9.55 · 6.A 图标 + 6.C 导航外壳 + 样式表截断修复

**这一版先修复一个严重的静默失效，再把 6.A 图标与 6.C 导航外壳补上。**

### 修复：样式表被解析器整段截断

- `orika-player-6e.css:229` 选择器缺少一个闭合 `]`，Chromium 解析到该处后直接停止解析整张样式表，
  6.F 阅读器 / 6.K·6.H 设置页 / 6.J 骨架屏在 6.9.54 中实际未生效。本版补上 `]` 后全部恢复。
- `css-lint.cjs` 新增方括号平衡检查，全库 133 个 CSS 0 问题。

### 新增 6.A 图标系统（`orika-icons-6a.css`）

- 12 套主题线宽 1.20–1.75、端点/拐角按阵营切分（纸墨/悬浮 round、暖笺 butt/miter、锐刃/黑曜 square/miter）
- `--ic-accent` 局部高光入树；悬停轻缩放；不改 `p-*` 分件动效
- 降级：`prefers-reduced-motion` 与 `.low-perf` 关闭过渡与投影

### 新增 6.C 导航与外壳（`orika-shell-6c.css`）

- 顶栏 / 侧栏 / 移动底栏 12 套材质与选中指示器全部差异化
- 纸雕纤维虚线、宋韵双线底边、慕夏金线、鲸渊冷光、云境胶囊、暖笺压实纸边、棱镜双色、锐刃刀锋、朔月银线、墨霄笔锋、黑曜反色块、影棚齿孔
- `.nav-item` 过渡 140ms 零交错；移动底栏 58px 高度与热区不变
- 尊重 `perf-round89.css` 全站去模糊策略，悬浮系以半透明底 + 柔光阴影呈现玻璃感

### Gemini 第 12 轮验收

- 6.A 图标系统：**9.5 / 10**
- 6.C 导航与外壳：**9.4 / 10**

> **升级提醒**：本版未改主进程，可直接走增量热更新，也可用全量安装包覆盖安装；
> `CinemaVault-Cache`（海报缓存与库）不会被删。
>
> **本版仅桌面端**：Release 不捆绑 Android APK，Android 走独立的 `android-v5.10.x` 发布线。

## v6.9.54 · 12 套主题物理与动效人格完整闭环

**12 套主题从「换色」升级为完整的物理与动效人格。**

本轮统一打通 9 个组件族，覆盖 4 个物理阵营：
纸雕/宋韵/慕夏（纸墨系）、云境/棱镜/鲸渊（悬浮系）、锐刃/黑曜（精密系）、影棚（胶片系）。

### 组件族全覆盖

| 族 | 内容 |
| :--- | :--- |
| 6.B 海报卡 | 按真实 `mtb-*` 铭牌体系重建，12 套边框/阴影物理语言 |
| 6.D 弹层 | 12 套进场位姿 + 抽屉模式纯 X 轴修正（防露底） |
| 6.E 播放器 | 进度条增厚 4 档、把手 8 档（锐刃/黑曜矩形游标）、缓冲转速、OSD 快弹 |
| 6.F 阅读器 | 目录侧栏、Toast、长条模式隔离（安全子集） |
| 6.G AI 工作台 | 气泡分流 + 三族流式光标（竖线呼吸 / 圆点脉动 / 方块硬闪） |
| 6.H 设置页 | 外壳 220ms 色值过渡，消除切皮肤闪跳 |
| 6.I 看板 | 今夜主映进场、列表行禁纵向跳、专属焦点位 |
| 6.J 骨架屏 | 三族加载语言（纸墨呼吸 / 柔和流光 / 精密扫描） |
| 6.K 标本卡 | 6 档时长 + 激活动画 + 顶栏主题点 |
| 6.M/6.N | 降级与无障碍 |

### 高频交互手感细节

- **海报卡按物理阵营收缩倾斜**：仅纸本 3 套保留 -0.4°，纸雕四层硬边剥离，锐刃 120ms 刀锋锁边，宋韵无阴影双线框
- **AI 对话三族流式光标**：竖线呼吸 / 圆点脉动 / 方块硬闪
- **播放器把手分化**：锐刃 6×14 直角、黑曜 5×12 圆角 1px，其余圆珠 10–15px
- 修复 OSD 居中位移丢失、缓冲圈旋转被顶掉

### 严谨的无障碍与降级

`prefers-reduced-motion: reduce` 与 `.low-perf` / `[data-perf="low"]` 下所有新增动效与渐变扫光统一静止降级。
阅读器护眼纸张区 `.reader-prose` 与播放器画面区 `.player-stage` 严守零装饰动效。

### 修复两处长期静默丢弃样式的历史 CSS bug

`polish.css` 与 `round31.css` 中各有一处多余的孤立闭合花括号 `}`，
导致解析器深度变负、后续规则被整段吞掉。这两处可能从很早版本就存在。

### 新增全库 CSS 三重校验工具

`css-lint.cjs`：131 个样式文件的括号平衡、注释引号、选择器合法性扫描，当前 **0 问题**。

### Gemini 10 轮验收打分

7.8 → 9.1 → 9.3 → 9.5 → **9.6** → 9.5 → 9.2 → **9.7**

> **升级提醒**：本版未改主进程，可直接走增量热更新，也可用全量安装包覆盖安装；
> `CinemaVault-Cache`（海报缓存与库）不会被删。
>
> **本版仅桌面端**：Release 不再捆绑 Android APK，Android 走独立的 `android-v5.10.x` 发布线。

## v6.9.53 · 12 套主题动效体系

**这一版回答的是「为什么切主题只像换了个颜色」。**

根因：应用原有的动效令牌 `--mv2-d1/d2/d3` 定义在 `:root`，
12 套主题共用同一套节奏 —— 颜色变了，动效的速度、幅度、缓动全都一样。
本版把这套令牌按主题重定义，**约 300 处既有 transition 自动跟随**。

### 新增 4 个动效层（1300+ 行，7 页接入）

| 文件 | 行数 | 内容 |
| :--- | ---: | :--- |
| `orika-cards-6b.css` | 436 | 海报卡族：按真实 `mtb-*` 铭牌体系重建，12 套边框/阴影物理语言 |
| `orika-modal-6d.css` | 241 | 弹层：12 套进场位姿 + 抽屉模式纯 X 轴修正 |
| `orika-chat-6g.css` | 335 | AI 工作台：气泡分流 + 流式光标三族 + 输入框 12 套 |
| `orika-board-6i.css` | 309 | 看板：今夜主映进场 + 列表行克制 + 专属焦点位 |

### 12 套主题分出 4 个物理阵营

- **实体纸本**（r-paper / r3-mucha / m3-claude）：保留 -0.4° 书页倾斜，纸层剥离阴影
- **端正装裱**（r1-song）：0° 端正，天青双线细框，零外部模糊阴影
- **悬浮柔光**（m2-gpt / m4-gemini / m7-qwen）：光晕外扩，轻盈失重
- **精密锐刃**（m5-grok / m8-glm）：0° 倾斜，刀锋线横劈，零过冲急停

节奏跨度：卡片悬停 -2px ~ -6px（5 档），时长 0.15s ~ 0.32s（2.1 倍）。

### 修掉 3 个真实 bug

1. **红纹残留**：扫光动画 `animation-fill-mode` 默认 `none`，260ms 后 `transform` 回退到 `none`，
   而 `::after` 是 `inset:0` 全屏 —— 那条渐变会永久停在卡片正中。
2. **动效生硬**：`perspective(700px) rotateX(2deg)` 配 260ms，视觉上是「卡片歪了一下」
   而不是「纸片被掀起」。已改为纯 `translateY`。
3. **主题差异从未生效**：`--card-lift` 被 `round151-v5-edition.css` 的 `!important` 压住，
   竖版布局下 12 套位移其实都是 -6px。

### 顺带做的逐族审计

`orika-components-v2.css`（2586 行 / 16 族）此前被判定「零引用」停用，判定有误。
逐族核对后发现：原稿的 `.movie-poster-art` / `.movie-title` / `.movie-badges-*` 等
类名在真实 DOM 里 **0 命中** —— 真实卡片用的是 `mtb-*` 铭牌体系，两套命名完全不同。
本版按真实类名重写了 6.B，其余族按需重建。

### Gemini 5 轮验收

| 轮次 | 内容 | 打分 |
| :--- | :--- | :--- |
| 1 | 6.B 海报卡 | 7.8 |
| 2 | 按验收意见改进 | 9.1 |
| 3 | 6.D 弹层 | 9.3 |
| 4 | 6.G AI 工作台 | 9.5 |
| 5 | 6.I 看板 | **9.6** |

终评：「12 套主题在视觉与运动手感上已真正分出四个物理阵营，不再是只换了个颜色。」

> **升级提醒**：本版未改主进程，可直接走**增量热更新**，也可用全量安装包覆盖安装；
> `CinemaVault-Cache`（海报缓存与库）不会被删。

## v6.9.52 · 更名为 ORIKA · 本地 ACGN 典藏库

**界面层的品牌名换了。** 原来的「午夜场 / CINEMA VAULT」改为
「**ORIKA / 本地 ACGN 典藏库**」——取自 ORIKA 设计体系的正式命名。

### 改到的地方

- **顶栏品牌区**：主标题 ORIKA + 副标「本地 ACGN 典藏库」
- **浏览器标签标题**：主应用、登录页、三个阅读器、独立播放、设备连接
- **启动加载门**与**首启功能导览**
- **访问口令弹窗**（含动态文案）
- **登录页**标题与副标
- **年度报告**页 kicker
- **更新提示**弹窗标题
- **移动端**短 Logo、splash 动画页

顺手清掉了 `round191-skins.css` 里给顶栏副标追加英文后缀的旧规则 ——
那些规则按已下线的皮肤 id 匹配，留着会把副标拼成怪名字。

### 刻意没改的地方

| 项目 | 保持 | 原因 |
| :--- | :--- | :--- |
| 安装包文件名 | `CinemaVault-Setup-*.exe` | 保持更新器与旧版兼容 |
| productName | CinemaVault | 同上 |
| 数据目录 | `AppData/Roaming/CinemaVault` | **改名会让 2.74 GB 海报缓存与库「消失」** |

这是按你的选择「只改界面」执行的。如果以后要连系统名一起换，
需要同时做数据目录迁移（把旧目录搬到新名字下），那是另一件事。

> **升级提醒**：本版未改主进程，可直接走**增量热更新**（约 30 KB），
> 也可以用全量安装包覆盖安装；`CinemaVault-Cache`（海报缓存与库）不会被删。

## v6.9.51 · 修复主题标本卡与主题圆点

**这是 6.9.50 引入的回归，两个地方直接坏掉了。**

### 问题一：设置页 12 张主题卡变成灰色空壳

6.9.50 接入 V3 时停用了 `orika-components-v2.css`（它的 112 个 `cv-*` 类在真实 DOM
中确实零引用）。但**标本卡当时正在用这个文件**，40 条样式随之丢失，结果：

- 卡片底色退回 `rgb(240, 240, 240)` 的灰块；
- 主视觉 `.specimen-art` 宽度为 0，12 张卡全都长一样。

本版把标本卡样式按当前设计语言重做并恢复：主视觉铺满整卡、底部渐变承托文字、
悬停微升、选中描边 +「使用中」徽章。12 张卡的主视觉全部用纯 CSS 绘制
（纸雕层叠、宋韵朱砂印点、慕夏鎏金双环、哥特绯红菱格……零图片、零 base64）。

### 问题二：主题圆点宽高为 0

V3 只给了容器 `.v4-skin-switch` 的样式，**按钮本身没有尺寸**。而旧样式里：

- `.v4-skin-btn { width: auto; height: 28px }` 带 `!important`；
- `html body .shell-workspace .v4-skin-switch` 还有一条 `repeat(5)` 网格。

两者叠加，12 个主题被挤成贴边的一团。本版用同等特异性 + `!important` 覆盖，
改成 **3 列 × 4 行胶囊**：每个按钮 108×30，带双色圆点与主题单字，
当前主题用主色高亮描边。

### 新增文件

`orika-components-restore.css`，排在样式链**最末**（overrides 之后），
确保这两块的最终形态由它决定，不会被前面的旧规则盖回去。

> **升级提醒**：本版未改主进程，可直接走**增量热更新**（约 40 KB），
> 也可以用全量安装包覆盖安装；`CinemaVault-Cache`（海报缓存与库）不会被删。

## v6.9.50 · 12 套主题升级到「形态级」

**上一版只是换了颜色，这一版真的换了形态。**

6.9.49 接入 12 套主题后，切换主题只能看到配色变化 —— 圆角、控件大小、间距全都一样。
查下来有两个根因，这一版都修了。

### 根因一：组件类与真实 DOM 脱节

上一版接入的组件库用了 112 个 `cv-*` 虚构类名，在应用的 7 个 HTML 与 70 个 JS 模块中
引用次数为 **0**。所以组件形态、材质、光影语言全都没变，只是它们引用的颜色变量变了。

本版换成 `orika-real-dom-v3.css`，**100% 绑定真实类名**：`.movie-card`、`.btn*`、
`.av-card`、`.player-progress*`、`.hcs-*`、`.home-chat-*`、`.settings-*`、`.stat-card` 等
91 个类，覆盖真实 DOM。

### 根因二：缺少形态与尺度令牌

上一版 47 个令牌全是色彩材质。本版每套主题补到 **62 个**，新增 15 个形态令牌：

| 维度 | 令牌 | 12 套之间的实测差异 |
| :--- | :--- | :--- |
| 圆角 | `--r-1` `--r-2` `--r-pill` | **11 种不同值**：哥特 2px 锐角 ↔ 白龙 16px 大圆角 |
| 控件高度 | `--h-sm` `--h-md` `--h-lg` | 4 档：26px ↔ 29px |
| 间距 | `--s-2` `--s-3` `--s-4` | 疏密有别，哥特/学院紧凑，慕夏宽裕 |
| 字号 | `--t-title` `--t-head` | 7 种：21px ↔ 24px |
| 字体 | `--font-display` | 衬线 / 无衬线 / 等宽三类各自分配 |
| 悬停抬升 | `--card-lift` | 5 档：-2px ↔ -6px |
| 缓动 | `--ease-theme` `--dur-theme` | 9 种曲线，150ms ↔ 320ms |

**哥特（Grok）与学院（GLM）连胶囊按钮也切成方角**，真正「换语言」而不只是换色。

### 修掉的一个隐蔽问题

`round151-v5-edition.css` 里有一条规则：

```css
html:not([data-v4skin="matinee"]) body:not(.dark) .home-chat-card {
  background: linear-gradient(rgba(252,249,242,.94), rgba(246,240,229,.96)) !important;
}
```

它命中所有非「夜」主题，把 AI 工作台和今夜主映写死成暖黄渐变。结果 GPT（冷白瓷）、
GLM（学院蓝白）这些冷色主题里，这两块仍是暖黄色，和整页明显冲突。
本版把修正层提到样式链最末、特异性提到 `0,5,2` 后收回，改为令牌驱动。

### 修掉一个布局 bug：首页 AI 对话框被无限拉长

用户反馈「AI 对话框被无限拉长了，没有做视窗大小位置固定」。复现确认：

- 注入 12 条消息后，AI 卡片 **287px → 1281px**，整个首页 **1150px → 2143px**；
- 根因是 `round151-v5-edition.css` 里首页栅格用了
  `grid-template-rows: auto minmax(440px, auto) auto` —— 中间行的上界是 `auto`，
  意思是「内容多高就多高」，没有封顶；而消息区也没有独立滚动。

修法：给这一行封上限（560px，矮屏 480px），让消息区自己滚动。
现在 25 条长消息下卡片仍稳定在 560px，消息在内部滚动，输入区始终可见。

### 全站统一

7 个页面全部接入 V3：library / novel-reader / comic-reader / cloud-reader /
player-window / login / connect。后三个原本缺 `data-v4skin`，本版补上主题跟随脚本。

> **升级提醒**：本版未改主进程，可直接走**增量热更新**（约 0.5 MB），
> 也可以用全量安装包覆盖安装；`CinemaVault-Cache`（海报缓存与库）不会被删。

## v6.9.49 · 12 套主题：从「换个底色」到「换一套语言」

**这一版把整个界面主题体系换掉了。** 原生 5 套（纸 / 夜 / 鲸 / 墨 / 爱弥斯）
只保留「纸」，其余换成 ORIKA 的 12 套：**3 套文化材质 + 9 套 AI 拟人**。

| 编号 | 主题 | 明暗 | 材质语言 |
| :--- | :--- | :--- | :--- |
| R | 纸雕 · Papercut | 亮 | 四层纸雕景深 · 暖象牙背光 |
| R1 | 宋韵 · Song | 亮 | 宣纸层叠 · 汝窑天青 · 朱砂印泥 |
| R3 | 慕夏 · Mucha | 亮 | 羊皮纸鸢尾拱券 · 鎏金珐琅 |
| M1 | DeepSeek · 深海鲸鱼女仆 | 暗 | 深海靛蓝 · 瓷白蕾丝 · 蓝宝石贝母 |
| M2 | GPT · 圣洁白龙少女 | 亮 | 纯雪白瓷 · 珠光银紫 · 霜蓝云团 |
| M3 | Claude · 古典图书馆星芒 | 亮 | 暖奶油棉纸 · 焦糖陶土 · 复古金星芒 |
| M4 | Gemini · 双子星幻彩棱镜 | 暗 | 暮夜靛蓝 · 玫金异色 · 二向色水晶 |
| M5 | Grok · 哥特暗红女皇 | 暗 | 曜石黑绒 · 绯红彩窗 · 做旧古金 |
| M6 | Kimi · 月之暗面星辰乐师 | 暗 | 深午夜蓝 · 瓷白蕾丝 · 银色谱线 |
| M7 | Qwen · 丁香绫罗与折扇 | 亮 | 丝帛象牙白 · 长春花蓝紫 · 祥云金纹 |
| M8 | GLM · 午夜学术黑猫 | 亮 | 纯白与曜石学院风 · 电光蓝宝菱 |
| M9 | MiniMax · 珊瑚海螺导演工坊 | 亮 | 演播室暖白 · 珊瑚桃粉 · 场记板 |

**这次不只是换色。** 每套主题有自己的描边语言、阴影语言、光泽走向、
卡片层数、圆角策略与装饰元素，开关和滑块的材质也是 12 套各自一套。

### 关键修复（这两条不修，主题等于没生效）

1. **4 套暗色主题底色失效** —— `style.css` 里有一条历史规则
   `body.dark { --bg: #131110 }`，把整套令牌重定义在 body 上，
   特异性高于 `html[data-v4skin]`。结果深海 / 棱镜 / 哥特 / 月面全部
   显示成暖黑底。现在主题令牌在 html 与 body 两层同时给出。
2. **首页残留暖棕色** —— `round151-v5-edition.css` 用 `body.dark` 给
   AI 工作台、气泡、今夜主映、速查表写了一整套暖金材质（带 `!important`）。
   新主题一旦挂上 `body.dark` 这些规则全部命中。已用更高特异性收回，
   只覆盖颜色、不动布局。

### 其他

- 设置页主题卡从 5 张换成 **12 张纯 CSS 标本卡**（零图片、零 base64），
  每张的主视觉都用渐变与内阴影画出来，切主题前就能看出气质。
- **旧偏好平滑迁移**：纸→纸雕、夜→哥特、鲸→深海、墨→慕夏、爱弥斯→海螺，
  老用户升级后不会突然掉回默认。三个阅读器页面同步。
- 对比度实测 11.5–17.35，全部高于 WCAG AA 的 4.5。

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
        'name': 'ORIKA %s · 本地 ACGN 典藏库' % TAG,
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
