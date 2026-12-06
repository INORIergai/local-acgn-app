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
TAG = 'v6.9.31'
# 按脚本位置推导（round24）：不写死开发机绝对路径 —— 换台机器 clone 下来就能直接跑，
# 也不会把作者的项目目录带进公开仓库。
# 本脚本要同时兼容两种落点，所以这里做了探测：
#   A) 开发树   <开发根>/packaging/_r23-publish.py  → 要推的是 <开发根>/git/
#   B) 公开仓库 <仓库根>/packaging/_r23-publish.py  → 仓库根自己就是待推内容
_HERE = os.path.dirname(os.path.abspath(__file__))
_ROOT = os.path.abspath(os.path.join(_HERE, '..'))
PUB = os.path.join(_ROOT, 'git') if os.path.isdir(os.path.join(_ROOT, 'git')) else _ROOT
GIT = os.environ.get('GIT_EXE') or 'C:/Program Files/Git/cmd/git.EXE'
COMMIT_MSG = """v6.9.31：B 站影视全面接入（电影/电视剧/纪录片/综艺）

- utils/bilibili.js 新增：
  · searchFt()：search_type=media_ft（影视），返回 seasonType 2电影/3纪录/5电视剧/7综艺
  · getIndex()：pgc/season/index/result —— 支持 area/style_id/year/release_date/
    season_status/order/sort，等价于 B 站官方索引页的筛选
  · getIndexConditions()：筛选选项（缓存 6h；不传 type=1 会 -400）
  · getSeasonFull()：完整详情（评分/地区/类型/演职员/多季/权限），
    只保留 section_type=0 的正片，集名走 show_title||long_title||title
  · detectPreview()：★ 双判据识别「试看片段」
    （is_preview=1 或 durl 总长 < timelength*0.95）
- 修 bug：playPgc/playUgc 之前只判断「有没有 durl」，大会员内容在未登录时
  会静默播 3~6 分钟试看就断（用户以为播放器坏了）。
  现在 isPreview/previewMs/fullMs/acceptQuality 一路透传到 /resolve 和前端提示。
  实测《让子弹飞》完整 7915s、试看 361s，判定准确。
- 修 bug：engine.loadSources 里 `media: isMacCms ? ... : 'anime'` 写死，
  导致源定义的 arguments.media 被忽略 → 新增影视源挂不到追剧页
- 新增 utils/media-sources/subs/api/bilibili-ft.json（media=drama, scope=ft）
- bilibili-source.js：
  · searchOn 按 scope 分流（ft → searchFt + searchUgc）
  · 新增 bili://season/<id> scheme（与 bangumi 等价，语义区分影视）
  · episodesOf 改用 getSeasonFull，集时长毫秒→秒
  · resolveVideo 透传 isPreview/previewSeconds/fullSeconds/acceptQuality
- routes/media-source.js /resolve 返回 preview/previewSeconds/fullSeconds/
  quality/acceptQuality
- public/js/series-view.js 播放前对试看内容弹明确提示

验收：.runtime/verify-bili-api.js 55 项全绿（含试看识别端到端实测）

版本：6.9.31"""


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
