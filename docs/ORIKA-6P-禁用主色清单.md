# ORIKA · 6.P 禁用主色清单

> 目的：避免整页只剩一种主色（--primary），保证语义状态与危险操作可辨。

| 场景 | 禁止 | 应使用 |
| :--- | :--- | :--- |
| 危险 / 破坏性操作（删除、清空、重置） | `--primary` | `--danger` / `--on-danger` |
| 成功 / 警告 / 信息状态徽章 | `--primary` | `--success` / `--warning` / `--info` |
| 阅读器正文与护眼纸区（.reader-prose） | 任何主题色 | 阅读器自带纸色/字色变量 |
| 播放器画面区（.player-stage） | 任何装饰色 | 原生画面，不加装饰 |
| 大面积背景铺底 | `--primary` 实色 | `--bg` / `--surface-1` / 低比例 color-mix |
| 图标大面积填充 | `--primary` 铺满 | 描边 currentColor + `--ic-accent` 小面积高光 |
| 正文与长文本 | `--primary` | `--text` / `--muted` |
| 禁用态 / 只读态 | `--primary` 高亮 | 降低对比 + 结构差异（边框/底纹） |
| 表格斑马纹 / 分隔线 | `--primary` | `--border` / `--surface-2` |

允许使用 `--primary` 的位置：主按钮、选中态、焦点环（`--focus-ring` 独立令牌）、进度条、当前导航指示器、少量强调线。
