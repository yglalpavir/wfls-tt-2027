# 对阵表核心库的同步约定（js/draws-core.js · js/draws-viewer.js）

这两个文件是从社团主站 `yglalpavir/wfls-tt-club` **整文件拷贝**过来的，不是 fork：

| 文件 | 上游 | 拷贝时的上游提交 |
|---|---|---|
| `js/draws-core.js` | `yglalpavir/wfls-tt-club` | `86c512d` |
| `js/draws-viewer.js` | `yglalpavir/wfls-tt-club` | `86c512d` |

## 为什么用拷贝而不是 CDN / submodule

- **CDN 直连**：本站会依赖另一个仓库的运行期可用性，上游改名或 404 会直接让晋级图消失。
- **submodule**：GitHub Pages 的 Actions 检出需要额外 `submodules: true` 配置，且更新时容易忘记推进指针。
- **拷贝**：部署最简单，代价是两端可能漂移——所以用本文件登记每次同步。

## 改动规则

1. **上游先改**：bracket 几何、v3 数据模型、缩放/平移、弹窗等逻辑的修复，先提交到 `wfls-tt-club`，再同步过来。
2. **同步时更新本文件的提交号**，并在提交信息里写明同步了哪一版。
3. **本文件的头部注释**保留 `synced from …@<sha>` 一行，改完源码要一起改它。
4. 本站特有的需求（例如仅淘汰赛的 `layout: "auto"` 用法）**不要**改这两个文件，改 `tools/build_derived.py` 生成的数据即可。

## 本站对上游数据模型的使用范围

- 只用 v3 的 `cards` / `connections` / `roundLabels` / `layout: "auto"`。
- 卡片类型只用 `match`（另有 `note`、`champion` 未被生成器使用）。
- `winner` 由生成器按结果写入（`1` / `2` / `null`），不由前端推断。
- `theme.showLegend` 保持开启，`showSeeds` 关闭（本站不用种子角标，改用小组积分表表达）。

## 已知差异（刻意保留）

- 上游把查看器挂在 `detail.html` 的对阵区里、容器随内容自适应高度；
  本站给查看器一个固定高度的容器（`tournament.css` 的 `.tt-draw-box`），因为视口的 `height: calc(100% - 56px)`
  需要一个确定高度的父级，否则缩放计算会拿到 0 并整块塌陷。
