# -*- coding: utf-8 -*-
"""
_r23-publish.py —— 用 GitHub REST API 把 git/ 全量推到远端仓库
==========================================================================
为什么不用 git push：
  1) 本机 git 直连 github.com:443 不稳定（ls-remote 超时），而 REST API 走系统代理稳定；
  2) 远端那个 2026-09-20 的旧提交里含 config.json / config.docker.json（个人目录结构、
     内网 IP），必须从 main 分支上撤掉。用「无父提交的孤儿 commit」一次性替换，
     旧提交就从分支上彻底不可达了。

用法：
  python _r23-publish.py check      # 只看要推什么，不写远端
  python _r23-publish.py push       # 推仓库内容
"""
import os
import sys
import json
import time
import base64
import hashlib
import urllib.request
import urllib.error
import subprocess
from concurrent.futures import ThreadPoolExecutor

OWNER = 'INORIergai'
REPO = 'local-acgn-app'
BRANCH = 'main'
TAG = 'v7.0.4'
# 按脚本位置推导（round24）：不写死开发机绝对路径 —— 换台机器 clone 下来就能直接跑，
# 也不会把作者的项目目录带进公开仓库。
# 本脚本要同时兼容两种落点，所以这里做了探测：
#   A) 开发树   <开发根>/packaging/_r23-publish.py  → 要推的是 <开发根>/git/
#   B) 公开仓库 <仓库根>/packaging/_r23-publish.py  → 仓库根自己就是待推内容
_HERE = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.abspath(os.path.join(_HERE, '..'))
PUB = os.path.join(_ROOT, 'git') if os.path.isdir(os.path.join(_ROOT, 'git')) else _ROOT
GIT = os.environ.get('GIT_EXE') or 'C:/Program Files/Git/cmd/git.EXE'
COMMIT_MSG = """v7.0.4：封面搜索三处加固（多关键词兜底 / 书名优先 / 闸门双标题）

- utils/poster-fetcher.js：动漫库搜索加「多关键词兜底」——按去装饰、去卷号、取首段、
  截前 12 字逐级放宽地搜，首个命中即停。长尾标题（如带 [720P x264] 装饰符的）
  在源站目录里存的是干净条目名，原来只用原关键词搜必然零结果。
- utils/poster-fetcher.js：小说库搜索改用库里的书名（cleanName）优先，而不是文件名。
  文件名常是 01.epub 或带 (z-library.sk, 1lib.sk) 后缀，拿它去搜会命中**另一本书**。
- utils/poster-health.js：标题一致性闸门同时认 title 与 cleanName 取高分，
  避免「同一个作品、两种标题写法」被误判成不相干而丢掉真封面。
- 版本号抬到 7.0.4：只改 payload 内的后端文件，未改主进程，可走增量热更新。

v7.0.3：修好 CF 验证窗口 / 沉浸剧场搜索 / 上锁刷新空白，并加固封面补全

- utils/crawler/user-browser.js：可见窗口不再被 windowsHide 隐藏启动（Node 会给 GUI 程序
  加 CREATE_NO_WINDOW + STARTF_USESHOWWINDOW(SW_HIDE)，Edge 的第一个窗口是「隐藏」打开的）；
  同时按命令行清理本 app 自己的无头 Edge 实例（只匹配 CinemaVault-Cache/.user-browser-data，
  不碰用户个人浏览器），解决「同一 user-data-dir 单实例 ⇒ 可见 Edge 被转交给无头实例后
  立即退出 ⇒ 永远没有窗口」。
- routes/movie.js：/api/movie/fts-search 在 FTS 结果不足 10 条时用 fuzzyFilter 模糊回退，
  并支持 privacy=exclude。FTS5 的 unicode61 把整串中文当一个 token，搜子串必然落空，
  繁简各存各的 token —— 沉浸剧场因此搜不到任何影片。
- public/stage/stage.js：私密锁生效时请求带 privacy=exclude，由后端先剔私密再分页。
  旧路径先取 60 条再由前端过滤，那一页正好是 53 jav + 7 anime，过滤后剩 0 条 ⇒ 界面全空。
- packaging/main.js：后端在 APP 存活期间以 code=0 静默退出时改按崩溃处理并自动拉起
  （原判断把 code=0 当正常退出，导致桌面端只剩空界面、后端再也起不来）。
- utils/poster-health.js：竖版/横版健康判定按几何特征细化（官方横版主视觉不再被当抽帧）；
  候选按来源轮转挑选（避免 AniList 独吞坑位）；新增标题一致性闸门，拦下模糊搜索返回的
  错条目（实测 kmoe 会把 4 部漫画都匹配成《第十一屆東立漫畫新人獎》）。
- utils/poster-fetcher.js / config.example.json：91动漫 源纳入候选并成为新装默认源。
- utils/crawler/zlibrary.js：剥掉封面 URL 里的镜像前缀（此前会挂到超时），并把 covers299
  缩略图规格升级为 covers1500 原图（实测 299x398/26KB → 600x800/215KB）。

版本：7.0.3（本版改了主进程，不提供增量补丁，请用全量安装包）

v7.0.2：封堵 4 处弹黑窗的子进程调用

- utils/config.js：execSync('route print -4') 加 windowsHide，探测本机路由不再弹控制台黑窗。
- routes/customization.js：execSync('python ...') 加 windowsHide，自定义壁纸导入不再弹黑窗。
- utils/crawler/user-browser.js：spawn(浏览器) 加 windowsHide，抓取时唤起浏览器不再闪黑框。
- utils/updater.js：安装包启动的 spawn 改 windowsHide:true，升级时不再闪黑框。
- 版本号抬到 7.0.2：主进程未改，可走增量热更新（cv-patch-7.0.1-7.0.2.zip）。


- 新图标：折纸狐狸（icon/最新.png 设计稿 → 7 档 PNG → icon.ico），
  EXE 的 PE 图标 / 开始菜单与桌面快捷方式 / 托盘 / 窗口标题栏图标全部同步。
- 修复 utils/scanner.js 的 dirAvidResult ReferenceError：声明在 else 块内却被块外引用，
  导致所有走网络刮削分支的影片在「合并数据」那一步整体崩溃
  （实测 649 次重刮有 578 次直接失败，标题/简介/封面一步都写不进去）。
  修复后手动重刮 / 全量扫描 / 入库自愈都能正常落库。
- 顺手把 3 个开发验证页 + 1 份验收清单迁出 public/（进 archive/public-cleanup），
  不再随包发布。
- 版本号抬到 7.0.1：可走增量热更新（cv-patch-7.0.0-7.0.1.zip，约 17 KB）；
  但新图标属于 EXE 资源，补丁带不到 —— 想换图标请装全量安装包。

版本：7.0.1

以下为 7.0.0 的内容：
v7.0.0：ORIKA 沉浸剧场大版本（十二重境主题博物画廊 + 在线优先主舞台）

- 主入口升级为 ORIKA 沉浸剧场（public/stage.html），根路径 / 自动进入；
  原版工作台 library.html 保留为兜底入口，剧场内可一键返回。
- 十二重境主题博物画廊：完整还原 12 套原版主题 + 暮蓝剧场（共 13 套），
  每套一套独立物理形制（纸雕折角、宋韵立轴朱印、影棚取景框、鲸渊声呐环、
  锐刃战术框、黑曜制图网格…），并修复浅色主题按钮白字浅底的对比度问题。
- 主题原生氛围微粒引擎：按主题切换独立物理形态（折纸菱形、金桂花瓣、
  35mm 放映光束、声呐气泡、四角星芒、折射三角、绯红激光、制图十字）。
- 在线优先：主舞台一键「在线直看」，接入 62 个动漫源 + Kazumi + 8 个漫画/轻小说适配器；
  修复「全部」分类下漫画与小说海报 404。
- 隐私分区锁联动 /api/auth/sections：上锁立即隐藏 AV 与里番入口。
- 播放器画质滤镜台、PNG 截帧、A-B 循环、私人放映票根工坊、心情特调、
  放映室时钟与护眼番茄钟。
- 修复：沉浸剧场把后端内部相对路径 cache/posters/<name> 整段拼进 /api/movie/poster/
  （该路由只吃 basename）→ 满屏碎图；改为只取文件名，posterPath 优先。
- 版本号抬到 7.0.0：本版**未改主进程**（main.js 与 6.9.58 字节级一致），可走增量热更新。

版本：7.0.0

以下为 7.0.0 的内容：
v6.9.58：修复桌面端整页卡顿（GPU/渲染空闲 CPU 70-100% → 0-1%）

- 根因 1：round-nav-icons.css 的 nvBreath 对 filter: drop-shadow 做无限动画，
  且悬停 .nav-item:hover .nv-ic 仍挂 filter；非合成属性每帧触发重绘。
  修复：nvBreath 改为只动画 opacity（合成器友好），悬停改用 transform 轻放大。
- 根因 2：perf-round89.css 的全局去毛玻璃规则特异性为 0，被后续类级 !important 压掉，
  实测仍有 37 个元素在跑 backdrop-filter（隐藏的整屏 #aiModal blur(12px)+卡片 blur(30px)、
  首页 536×1904 聊天气泡 blur(18px)），任意动画都会让 GPU 进程 CPU 飙到 70-100%。
  修复：用高特异性 :not(#id) 选择器让性能层真正生效，白名单也关闭模糊。
- 根因 3：m1-deepseek 在 .hcs-main 上两个大面积径向渐变声呐环持续动画，GPU 约 59%；
  修复：改为静态声呐环（保留视觉层次）。
- 实测：12 套主题/主要视图 backdrop=0，空闲仅 nvBreath(opacity)，CPU 0-1%；
  真实窗口点击 settle 8-141ms，长任务 62-141ms。
- 版本号抬到 6.9.58：本版**未改主进程**，可走增量热更新。

版本：6.9.58

以下为 6.9.57 的内容：
v6.9.57：修复确认类按钮白字浅底（12 套主题按钮对比度全部 ≥ 4.5）

- 根因：palette-v8 对比度桥假设 .btn 是实心主色，强制 color: var(--on-primary)；
  orika-real-dom-v3 把普通 .btn 背景改成 --surface-2 浅底 → 浅色主题白字浅底（对比度约 1.0）。
- 新增 orika-buttons-fix.css：
  · 普通 .btn（surface-2 底）文字跟随 --text（浅色深字 / 深色浅字）；
  · 内联 background:var(--primary) 的确认/保存按钮文字走 --on-primary；
  · 修正 6 套主题 --btn-bg 渐变，btn-primary / btn-pill--primary 对比度 ≥ 4.5；
  · 胶囊主按钮与危险按钮悬停保持实底，避免 .btn:hover 的 surface-3 盖出白字浅底。
- 12 套主题实测：普通 / 内联主色 / 主按钮 / 胶囊 / 危险 / 次按钮 正常+悬停全部 ≥ 4.5。
- 版本号抬到 6.9.57：本版**未改主进程**，可走增量热更新。

版本：6.9.57

以下为 6.9.56 的内容：
v6.9.56：ORIKA 收尾轮 —— 6.L 陪伴角色 + 6.P 杂项 + 6.O 响应式微调

- 6.L 陪伴角色：12 套主题气泡材质/边框/圆角/阴影/关闭按钮/舞台投影全部差异化，
  所有主题保留角色、不碰 canvas；窄屏避让底栏，触控关闭钮 28×28。
- 6.P 杂项：大数字 tabular-nums 等宽对齐、长标题单/双行安全截断、空标题兜底、
  纯 CSS 破图斜纹占位、9 类禁用主色清单文档；未写 @media print。
- 6.O 响应式微调：≥1400px 宽屏网格列宽护栏、<640px 弹窗内容区 padding 收敛、
  表格/芯片防横向溢出；1920-390 六档视口零横向溢出，不动 860 主断点。
- Gemini 第 13 轮验收：6.L 9.6 / 10，6.P 9.5 / 10，6.O 9.4 / 10，同意发版。
- 版本号抬到 6.9.56：本版**未改主进程**，可走增量热更新。

版本：6.9.56

以下为 6.9.55 的内容：
v6.9.55：6.A 图标系统 + 6.C 导航外壳上线；修复样式表被截断的严重 bug

- 修复 orika-player-6e.css:229 选择器缺少闭合 ]，导致浏览器从该处起停止解析整张样式表，
  6.F 阅读器 / 6.K·6.H 设置页 / 6.J 骨架屏在 6.9.54 实际 0 生效；现已恢复。
- 新增 orika-icons-6a.css：6.A 图标系统 12 套线宽/端点/拐角/缩放/高光，
  --ic-accent 局部高光，不触碰 p-* 分件动效。
- 新增 orika-shell-6c.css：6.C 顶栏/侧栏/移动底栏 12 套材质与选中指示器，
  .nav-item 140ms 零交错，移动底栏 58px 高度与热区不变。
- css-lint.cjs 增加方括号平衡检查，全库 133 个 CSS 0 问题。
- Gemini 第 12 轮验收：6.A 9.5 / 10，6.C 9.4 / 10，同意发版。
- 版本号抬到 6.9.55：本版**未改主进程**，可走增量热更新。

版本：6.9.55

以下为 6.9.54 的内容：
v6.9.54：12 套主题物理与动效人格完整闭环（10 轮 Gemini 验收）

- 新增 6 个动效层，累计 10 层 2919 行 CSS，7 页全部接入：
  · orika-player-6e.css（246 行）播放器：进度条/把手/缓冲/OSD 12 套
  · orika-reader-6f.css（167 行）阅读器：侧栏/Toast/strip 隔离
  · orika-settings-6k.css（84 行）标本卡 + 设置页切主题
  · orika-skeleton-6j.css（123 行）骨架屏三族加载语言
- 12 套主题分出 4 个物理阵营：纸墨系（r-paper/r1-song/r3-mucha/m3-claude）、
  悬浮系（m1/m2/m4/m6/m7/m9）、精密系（m5/m8）、胶片系（m9）。
- 高频交互细节：海报卡仅纸本 3 套保留 -0.4° 倾斜；AI 对话三族流式光标；
  播放器锐刃 6×14 直角游标 / 黑曜 5×12 圆角 1px；纸雕四层硬边剥离；锐刃 120ms 刀锋锁边。
- 修复两处长期静默丢弃样式的历史 CSS bug：polish.css 与 round31.css
  各有一处多余的孤立闭合花括号 }，导致后续规则被解析器整段吞掉。
- 新增 css-lint.cjs：131 个 CSS 的括号平衡 / 注释引号 / 选择器合法性扫描，0 问题。
- Gemini 10 轮验收：7.8 → 9.1 → 9.3 → 9.5 → 9.6 → 9.5 → 9.2 → 9.7。
- 版本号抬到 6.9.54：本版**未改主进程**，可走增量热更新。

版本：6.9.54


以下为 6.9.53 的内容：
v6.9.53：12 套主题动效体系（5 轮 Gemini 验收）

- 新增 4 个主题动效层，共 1300+ 行 CSS，7 个页面全部接入：
  · orika-cards-6b.css（436 行）海报卡族：按真实 mtb-* 铭牌体系重建
  · orika-modal-6d.css（241 行）弹层：12 套进场位姿 + 抽屉纯 X 轴修正
  · orika-chat-6g.css（335 行）AI 工作台：气泡分流 + 流式光标三族
  · orika-board-6i.css（309 行）看板：今夜主映进场 + 列表行克制
- 核心改动：动效时长/缓动/位移从固定值改为主题令牌驱动。
  应用原有 --mv2-d1/d2/d3 定义在 :root，12 套共用一套节奏；
  现在按主题重定义，约 300 处既有 transition 自动跟随。
- 12 套分出 4 个物理阵营：实体纸本（r-paper/r3-mucha/m3-claude，保留 -0.4° 倾斜）、
  端正装裱（r1-song，0° + 天青双线框）、悬浮柔光（m2/m4/m7，光晕外扩）、
  精密锐刃（m5/m8，0° + 刀锋线 + 零过冲）。
- 修掉 3 个真实 bug：扫光 fill-mode 默认 none 导致红纹残留；
  3D 掀角 perspective+rotateX(2deg) 生硬改纯位移；
  --card-lift 被 round151 !important 压住导致 12 套位移从未生效。
- 逐族审计 orika-components-v2.css（2586 行 / 16 族）：
  原稿 .movie-poster-art / .movie-title / .movie-badges-* 在真实 DOM 里 0 命中，
  真实卡片用 mtb-* 铭牌体系，按真实类名重写 6.B。
- Gemini 5 轮验收：7.8 → 9.1 → 9.3 → 9.5 → 9.6，
  终评「12 套已真正分出四个物理阵营，不再是只换了个颜色」。
- 版本号抬到 6.9.53：本版**未改主进程**，可走增量热更新。

版本：6.9.53


以下为 6.9.52 的内容：
v6.9.52：应用更名为 ORIKA · 本地 ACGN 典藏库

- 按用户确认，界面层品牌从「午夜场 / CINEMA VAULT」改为
  「ORIKA / 本地 ACGN 典藏库」（取自 ORIKA 设计体系的正式命名）。
- 覆盖位置：
  · 顶栏品牌区（strong + small 副标）与隐藏 h1
  · 浏览器标签标题（library / login / 三个阅读器 / player-window / connect）
  · 启动加载门（boot-gate）与首启功能导览
  · 访问口令弹窗（gate.js 的模板与动态文案两处）
  · 登录页标题与副标、设备连接页文案
  · 年度报告页 kicker（ORIKA · ANNUAL WRAPPED）
  · 更新提示弹窗标题（ORIKA v…）
  · 移动端短 Logo（SHORT_LOGO）
  · splash 动画页标题
- 清掉 round191-skins.css 里给顶栏副标追加英文后缀的旧规则
  （那些规则按已下线的皮肤 id 匹配，且会把副标拼成怪名字）。
- **系统层名字保持不变**（用户明确要求）：安装包仍为 CinemaVault-Setup、
  productName 仍为 CinemaVault、数据目录仍是 AppData/Roaming/CinemaVault。
  这是刻意保留——数据目录改名会让用户 2.74 GB 的海报缓存与库「消失」。
- 版本号抬到 6.9.52：本版**未改主进程**，可走增量热更新（payload 改动）。

版本：6.9.52


以下为 6.9.47 的内容：
v6.9.47：多选 + 一键处理（桌面端终于有多选了）

- 桌面端补上多选入口：工具栏「☑ 批量」按钮 + 卡片左上角悬停勾选框；
  勾选后批量栏弹出，Shift 连选、Ctrl+A 全选、Esc 退出。
  此前 selectedMovies / batchToolbar 这套骨架只有移动端在用（toggleSelect 只在
  mobile-nav.js 被调用），桌面端点卡片永远是「打开详情」，批量栏永远不弹。
- 批量动作统一改成「设为语义」：新增 POST /api/movie/batch，
  action= favorite/watched/tag-add/tag-remove/remove/cover-repair。
  原来的「⭐ 收藏 / ✓ 标记已看」是逐条 toggle，混合状态下会把已收藏的又取消，
  现在是「要收藏就都收藏、要已看就都已看」，另配取消收藏 / 标记未看。
- 批量栏新增：反选、取消收藏、标记未看、标签、刮封面、移出。
- 批量刮削封面走异步任务，进度显示在批量栏并挂到右上角任务中心。
- 批量移出默认只删记录、保留本地文件（要连文件删必须二次确认）。
- 新增 public/js/batch-ops.js 与 public/css/batch-ops.css。
- 版本号抬到 6.9.47：本版**未改主进程**，可走增量热更新（payload 改动）。

版本：6.9.47


以下为 6.9.46 的内容：
v6.9.46：修掉「另一个实例还在运行」的误报弹窗

- packaging/main.js copyTree()：新增 sameContent()（sha256 内容比对）。
  之前文件被 Windows 独占锁住就一律记进 locked/pending —— 但运行目录里那份
  原生模块与 payload 其实字节相同（只是 mtime 不同），根本不需要更新，
  却导致每次启动都重试、每次都弹「另一个实例（或残留后台进程）还在运行」。
  实测占用者就是应用自己的后台任务（刮削封面时加载了 runtime 的
  better_sqlite3.node），用户被无辜指控「开了两个实例」。
- copyTree() L2 幂等判断补一层：大小相同、mtime 不同 ⇒ 先比内容哈希，
  一致就当已同步，不做无谓拷贝。
- 弹窗文案改成真实原因：Windows 独占锁住「已被加载使用」的原生模块，
  占用者通常是本应用的后台任务或上次没退干净的后端进程；并说明影响范围
  与「任务跑完 / 完全退出后重开即自动补齐」。
- 版本号抬到 6.9.46：本版含主进程改动，只发全量安装包，不发增量补丁。

版本：6.9.46


以下为 6.9.45 的内容：
v6.9.45：外壳同步 + 主进程版本判定与降级保护修复

- packaging/main.js runtimeMatchesExePayload()：先比 runtime/package.json 与
  payload/package.json 的版本号，再比哨兵文件内容。旧实现只比 public/js/app.js
  与 server.js 两个哨兵 —— 实测 6.9.41→6.9.43 这两个文件一个字节都没变
  （补丁只换 runtime，EXE 自带的 payload 还是旧的），于是补丁升上来的新版
  runtime 被误判成「就是本 EXE 的代码」。
- packaging/main.js ensureRuntime()：降级保护改按「运行目录真实版本」
  （app-version.json）判断，而不是 EXE 的 build stamp。增量热更新只换 runtime
  文件、EXE 不换，stamp 永远停在旧版本号 ⇒ 这道闸门在补丁升级后等于没开：
  实测补丁升到 6.9.43 后，用 6.9.41 的 EXE 启动会把运行目录覆盖回 6.9.41 的
  代码，新版前端全丢。
- 版本号抬到 6.9.45：本版含主进程改动，按项目铁律只发全量安装包，不发增量补丁。
  6.9.44 的全部 payload 修复（海报路径口径统一、缺失封面回填、进度可视化、
  最近阅读、书架排版、交互层）仍可用 cv-patch-6.9.43-6.9.44.zip 走增量下发。

版本：6.9.45


以下为 6.9.44 的内容：

v6.9.44：海报不再损坏 + 阅读进度可视化 + 书架排版/交互

海报（这版主线）：
- 新增 utils/poster-paths.js：全项目统一口径 —— 数据库只记文件名，
  文件统一放缓存根（cache/posters/<name>），不再记绝对路径。
- utils/scanner.js / comic-scanner.js / novel-scanner.js 不再往库里写绝对路径，
  也不再写「扫描目录里的原图路径」（漫画/小说的封面记录以前直接指向媒体库里的原图，
  媒体库一挪一清就全废）—— 统一写 cache/posters/<name>。
- utils/db.js 新增启动迁移 normalizePosterPaths()：把历史绝对路径/反斜杠路径
  归一成 cache/posters/<name>；缓存里确实没有、原路径仍在的保留为离线重建源。
- routes/movie.js 删封面改为按「缓存根 + basename」删，不再用
  path.join(__dirname,'../', localPosterPath) 拼绝对路径（拼出来是不存在的路径，
  删不掉，缓存只增不减）。
- utils/poster-recover.js：自愈恢复判据从「路径里有没有 cache/posters」改成
  「解析后的绝对路径在不在当前缓存根」—— 旧缓存目录的绝对路径原先被误判成
  「已经在缓存里」而跳过恢复，而那恰恰是缓存被搬走后仅存的副本。
- 前端：漫画/小说书卡与「继续阅读」的封面加载失败时露出「书名文字封面」占位，
  不再是浏览器裂图或空白框；app.js 的海报 URL 补转义（中文/空格/#）。

阅读体验（本次一并发布）：
- 全库统一进度可视化（public/js/progress-view.js）：状态角标 + 海报底边进度条，
  漫画/小说/影视/追番墙都看得到读到哪儿了；列表模式整行一条。
- 修「最近阅读」漏记：读到最后一页被判 done 后整本从最近阅读消失，
  现在在读/已读/搁浅都收，按最后阅读时间倒序。
- 书架改为填满视窗（--rw-max 1280 → 1760），1920 宽屏两侧死白 208px → 26px，
  主网格 3 列 → 9 列；系列轨道改固定宽度，杜绝单项被拉成巨幅。
- 新增 public/css/interaction.css：统一圆角/按压反馈/焦点环/禁用态，
  排在样式链最末，避免被既有规则盖回去。

数据侧（本机已修好，升级后无需操作）：
- 回填 2510 条缺失封面文件（开发缓存同名旧图 1531 + 媒体目录 sidecar 820），154 条标记 missing。
- 9359 条 localPosterPath 全部归一为相对路径，绝对路径残留 0。

说明：本版主进程未改动，可发增量包；安装/便携全量包同时提供。
版本：6.9.44


以下为 6.9.43 的内容：

v6.9.43：封面按需重建（漫画/小说打开即出图）

修 6.9.37 安装器误删 CinemaVault-Cache 留下的后遗症：
- routes/movie.js 海报路由 404 前先尝试本地恢复（utils/poster-recover.js）：
  localPosterPath 指向的真实文件、视频同目录 sidecar（-poster.jpg / poster.jpg）。
- utils/enrich-covers.js 的「缺封面」查询不再只看 posterPath 是否为空，
  还检查缓存文件是否真的存在；对「有 posterPath 但文件没了」的记录用
  autoCover(force:true) 重新生成（EPUB/CBZ 解压、PDF 首页渲染），
  DB 里的文件名保持不变。
- utils/cover-fallback.js：安装版没有 Playwright Chromium，Windows 上
  回退到系统 Edge（Chromium 内核）渲染 PDF 首页，否则 PDF 封面永远失败。

实测：空缓存下启动，漫画 PDF 封面按 58 张/秒重新生成，接口返回 200 JPEG。

以下为 6.9.41 的安装器修复：

修 6.9.37 的两个回归：
- 安装器卸载旧版时会删除整个安装目录，而缓存根 <安装目录>/CinemaVault-Cache
  就在里面 —— 一次全量更新会把 3GB 海报缓存与 user-browser profile 一起删掉。
- customInstall 在安装器还没退出时就 Exec 新 exe，且旧的 quit-for-install.json
  未清理，拉起的应用会立即退出，表现为「装完没自动打开」。

修法（packaging/installer-custom.nsh）：
- customInit：先 taskkill CinemaVault.exe、清掉命令行含缓存目录的 msedge，
  再把 CinemaVault-Cache 同盘 rename 到安装目录同级的 .preserve；
  然后照旧走静默安装（auto-install.txt）。
- customInstall：把 .preserve 改回安装目录；静默模式先删 quit-for-install.json，
  再用 WMI Win32_Process.Create 启动应用 —— 安装器运行在 Job Object 里，
  Exec/ExecShell 拉起的进程会随安装器退出被结束；WMI 服务创建的进程不受影响。
- 旧后端拉起安装包时仍走普通向导；缓存暂存/恢复与浏览器清理同样生效。

说明：6.9.37 已经删过一次缓存的用户，海报会按需重新生成，库数据不受影响。
本版安装器有变化，只发全量包。

版本：6.9.44"""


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
    print('✗ 取不到 GitHub 凭据')
    sys.exit(1)
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler())


def api(method, path, body=None, timeout=90, retries=5):
    """带重试的 GitHub API 调用。

    round25 实测：本机走宿主代理时，长连接偶发
      `SSL: UNEXPECTED_EOF_WHILE_READING` / `Tunnel connection failed: 502`
    —— 属于**瞬时**故障（同一路径立刻重试就好了）。原来一次性返回 0，
    导致 149 个 blob 全传完、最后「创建 commit」这一步被打断，白跑 8 分钟。
    这里对网络类异常与 5xx 做指数退避重试；4xx 直接返回（重试无意义）。
    """
    url = path if path.startswith('http') else 'https://api.github.com' + path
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
            if (e.code >= 500 or (e.code == 400 and 'malformed request' in txt)) and attempt < retries:
                last = (e.code, txt)
            else:
                return e.code, txt
        except Exception as e:
            last = (0, '%s: %s' % (type(e).__name__, str(e)[:220]))
            if attempt >= retries:
                return last
        wait = min(2 ** (attempt + 1), 20)
        print('  ! %s .../%s 失败（%s）→ %ds 后重试 %d/%d'
              % (method, path.rstrip('/').split('/')[-1], str(last[1])[:70], wait, attempt + 1, retries))
        sys.stdout.flush()
        time.sleep(wait)
    return last


# ---------------------------------------------------------------- 收集文件
def collect():
    out = []
    SKIP_DIRS = {'.git', '.mimosa'}
    for dp, dns, fns in os.walk(PUB):
        dns[:] = [d for d in dns if d not in SKIP_DIRS]
        for f in fns:
            p = os.path.join(dp, f)
            rel = os.path.relpath(p, PUB).replace('\\', '/')
            out.append((p, rel))
    return sorted(out, key=lambda x: x[1])


files = collect()
total_bytes = sum(os.path.getsize(p) for p, _ in files)

print('=' * 66)
print('仓库   : %s/%s  分支 %s' % (OWNER, REPO, BRANCH))
print('来源   : %s' % PUB)
print('文件数 : %d  合计 %.1f MB' % (len(files), total_bytes / 1048576))
print('=' * 66)
tops = {}
for _, rel in files:
    tops[rel.split('/')[0]] = tops.get(rel.split('/')[0], 0) + 1
for k in sorted(tops):
    print('  %-24s %d 个文件' % (k, tops[k]))

# ---------------------------------------------------------------- 当前远端状态
s, r = api('GET', '/repos/%s/%s' % (OWNER, REPO))
if s != 200:
    print('✗ 读仓库失败：%s %s' % (s, r))
    sys.exit(1)
print('\n远端默认分支: %s  |  private=%s' % (r.get('default_branch'), r.get('private')))
s, old = api('GET', '/repos/%s/%s/git/ref/heads/%s' % (OWNER, REPO, BRANCH))
old_sha = old.get('object', {}).get('sha') if s == 200 else None
print('旧 main sha: %s' % (old_sha or '(取不到)'))

# ---------------------------------------------------------------- 远端 tree 快照
# ★6.9.26 性能修复：原来是无脑上传全部 blob（639 个文件 / 60MB），
#   到建 tree 那一步才跳过没变的 —— 实测跑了 25 分钟还没传完（CPU 时间只有 2 秒，
#   全卡在网络往返上）。GitHub 的 blob sha 就是 git 的 sha1("blob <len>\0<content>")，
#   可以本地算，这样只上传真正变了的十几个文件。
base_tree_sha = None
old_map = {}
if old_sha:
    _s0, _oc = api('GET', '/repos/%s/%s/git/commits/%s' % (OWNER, REPO, old_sha), timeout=60)
    if _s0 == 200:
        base_tree_sha = (_oc.get('tree') or {}).get('sha')
    if base_tree_sha:
        _s0, _ot = api('GET', '/repos/%s/%s/git/trees/%s?recursive=1' % (OWNER, REPO, base_tree_sha), timeout=120)
        if _s0 == 200:
            for _it in (_ot.get('tree') or []):
                if _it.get('type') == 'blob':
                    old_map[_it['path']] = _it['sha']
print('\n远端快照: base_tree=%s  远端文件 %d 个' % (base_tree_sha or '(无)', len(old_map)))


def git_blob_sha(raw):
    """git 对象 ID = sha1("blob <len>\\0<content>")。
    ⚠ 这里必须用 SHA1：它不是加密/防篡改用途，而是 git 的对象寻址协议本身，
    换成 SHA-256 就和 GitHub 返回的 blob sha 对不上，跳过未变文件的优化会失效。
    （与 B 站 wbi 签名必须用 MD5 是同一类「协议规定」而非「安全选择」。）"""
    h = hashlib.sha1()
    h.update(b'blob ' + str(len(raw)).encode('ascii') + b'\x00')
    h.update(raw)
    return h.hexdigest()


print('计算本地 blob sha ...')
local_sha = {}
todo = []
for p, rel in files:
    with open(p, 'rb') as fh:
        raw = fh.read()
    sh = git_blob_sha(raw)
    local_sha[rel] = sh
    if old_map.get(rel) != sh:
        todo.append((p, rel, raw))
print('本地 %d 个文件，需上传 %d 个（未变跳过 %d）' % (len(files), len(todo), len(files) - len(todo)))

# check 模式：只对比，不写远端（放在算完 sha 之后，这样能看到到底要推多少）
if len(sys.argv) > 1 and sys.argv[1] == 'check':
    if todo:
        print('\n待上传清单（最多 40 条）：')
        for _p, _rel, _raw in todo[:40]:
            print('    ~ %s' % _rel)
    print('\n(check 模式，未写远端)')
    sys.exit(0)

# ---------------------------------------------------------------- 建 blob（只传变化的）
print('\n上传 blob ...')
results = dict(local_sha)      # 未变的直接沿用本地 sha
errors = []
done = [0]


def make_blob(item):
    p, rel, raw = item
    body = {'content': base64.b64encode(raw).decode('ascii'), 'encoding': 'base64'}
    st, res = 0, ''
    for attempt in range(5):
        st, res = api('POST', '/repos/%s/%s/git/blobs' % (OWNER, REPO), body)
        if st in (200, 201) and isinstance(res, dict) and res.get('sha'):
            break
        # 走系统代理偶尔会 RemoteDisconnected / 5xx，退避重试
        if st in (0, 429, 500, 502, 503, 504):
            time.sleep(1.2 * (attempt + 1))
            continue
        break
    done[0] += 1
    if st in (200, 201) and isinstance(res, dict) and res.get('sha'):
        results[rel] = res['sha']
    else:
        errors.append('%s -> %s %s' % (rel, st, res))
    if done[0] % 10 == 0 or done[0] == len(todo):
        print('  %d/%d' % (done[0], len(todo)))


if todo:
    with ThreadPoolExecutor(max_workers=4) as ex:
        list(ex.map(make_blob, todo))

if errors:
    print('  ! %d 个 blob 需重试，转为单线程串行重试...' % len(errors))
    failed_rels = set(e.split(' -> ')[0] for e in errors)
    errors.clear()
    for item in todo:
        if item[1] in failed_rels:
            time.sleep(0.4)
            make_blob(item)

if errors:
    print('✗ 有 %d 个 blob 失败：' % len(errors))
    for e in errors[:8]:
        print('   ', e)
    sys.exit(1)
print('  ✅ %d 个 blob 就绪（本次新传 %d）' % (len(results), len(todo)))

# ---------------------------------------------------------------- 建 tree
print('\n创建 tree ...')
local_paths = set(rel for _, rel in files)
tree = []
for _p, rel in files:
    if base_tree_sha and old_map.get(rel) == results[rel]:
        continue
    tree.append({'path': rel, 'mode': '100644', 'type': 'blob', 'sha': results[rel]})
for _p in old_map:
    if _p not in local_paths:
        tree.append({'path': _p, 'mode': '100644', 'type': 'blob', 'sha': None})
_body = {'tree': tree}
if base_tree_sha:
    _body['base_tree'] = base_tree_sha
print('  base_tree=%s 变化项=%d' % (base_tree_sha or '(全量)', len(tree)))
s, res = api('POST', '/repos/%s/%s/git/trees' % (OWNER, REPO), _body, timeout=180)
if s not in (200, 201):
    print('✗ 建 tree 失败：%s %s' % (s, res))
    sys.exit(1)
tree_sha = res['sha']
print('  tree = %s' % tree_sha)

# ---------------------------------------------------------------- 建 commit
# ★round152：原来是「无父提交的孤儿 commit」，当初是为了把含 config.json 的旧提交
# 从 main 上彻底抹掉（一次性清理）。现在历史已经干净了，再砍父提交等于每次发布都把
# main 的历史清零 —— 改成「接在远端 main 后面」，保留完整提交历史。
print('\n创建 commit（父提交 = 远端 main %s）...' % (old_sha or '(无)'))
_commit_body = {'message': COMMIT_MSG, 'tree': tree_sha}
if old_sha:
    _commit_body['parents'] = [old_sha]
s, res = api('POST', '/repos/%s/%s/git/commits' % (OWNER, REPO), _commit_body, timeout=120)
if s not in (200, 201):
    print('✗ 建 commit 失败：%s %s' % (s, res))
    sys.exit(1)
new_sha = res['sha']
print('  commit = %s' % new_sha)

# ---------------------------------------------------------------- 更新分支
print('\n更新 %s 分支 ...' % BRANCH)
s, res = api('PATCH', '/repos/%s/%s/git/refs/heads/%s' % (OWNER, REPO, BRANCH),
             {'sha': new_sha, 'force': True}, timeout=120)
if s not in (200, 201):
    print('✗ 更新分支失败：%s %s' % (s, res))
    sys.exit(1)
print('  ✅ %s 已指向 %s' % (BRANCH, res.get('object', {}).get('sha', new_sha)))

# ---------------------------------------------------------------- 打 tag
print('\n创建 tag %s ...' % TAG)
s, res = api('GET', '/repos/%s/%s/git/ref/tags/%s' % (OWNER, REPO, TAG))
if s == 200:
    print('  tag 已存在，改为指向新 commit ...')
    s, res = api('PATCH', '/repos/%s/%s/git/refs/tags/%s' % (OWNER, REPO, TAG),
                 {'sha': new_sha, 'force': True}, timeout=60)
else:
    s, res = api('POST', '/repos/%s/%s/git/refs' % (OWNER, REPO),
                 {'ref': 'refs/tags/' + TAG, 'sha': new_sha}, timeout=60)
if s in (200, 201):
    print('  ✅ tag %s -> %s' % (TAG, new_sha))
else:
    print('  ! tag 创建失败：%s %s' % (s, res))

print('\n' + '=' * 66)
print('✅ 仓库内容推送完成')
print('   https://github.com/%s/%s' % (OWNER, REPO))
print('   上一条 main: %s' % (old_sha or '?'))
print('=' * 66)
