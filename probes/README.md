# probes — Playwright 动效/功能回归探针

跑法: `cd probes && node tgs-verify.mjs`(需本机 Chrome for Testing + playwright)。
/tmp 会被系统周期清理, 探针统一存这里。按主题拆文件, 每个文件自包含。

- **公共测试底座 `probes/_lib/harness.mjs`**：统一封装 Playwright/Chromium 启动引导与临时用户目录自动清理，支持环境变量覆盖：`TGS_REPO`（扩展仓库根目录）、`TGS_CHROME_EXE`（Chrome/Chromium 可执行路径）、`TGS_PLAYWRIGHT_PATH`（Playwright 模块入口）。
- **宣传与官网截图脚本已迁至 `scripts/site/`**：`build-assets.sh`、`comic-shots.mjs`、`keyboard-comic-shots.mjs`、`loop-shots.mjs`、`redact.py`、`shots.mjs`、`snapshot.mjs` 不再属于回归探针清单。

| 探针 | 守什么 | 当前 |
|---|---|---|
| `tgs-verify.mjs` | 入场 row-settle 0.5s / 揭纱 ink-in / ⬇️ 不重启 / 帮助卡键帽 / 设置行键帽组不拆分 / 快捷键命令只剩 2 个 / 主题不透明底 / wave-icon | 11/11 |
| `tgs-drop.mjs` | 级联压缩 650ms 上限 / 帧拍 ≥10ms / 单调不倒退 | 5/5 |
| `tgs-flicker.mjs` | ⬇️ 重启后 80/300/600ms 无 row-settle 重播 | 4/4 |
| `tgs-flash.mjs` | 独立窗口开关(setPopup(''))时无弹窗闪帧 | 3/3 |
| `tgs-anchor.mjs` | 独立窗口定位(指针优先 / 居中兜底 / 只记 w·h) | 3/3 |
| `tgs-mouse.mjs` | content.js 鼠标位置跟随 | 3/3 |
| `tgs-blur.mjs` | 独立窗口失焦自关的守卫(设置/分组弹层期间不自关) | 2/2 |
| `tgs-discard.mjs` | 休眠(discarded)tab 被点击 → 显式 reload, 不落空白帧 | 2/2 |
| `tgs-close-copy.mjs` | 删除收起动画(height 340ms 过渡 / 焦点先换行 / 连按不吞键 / 批量 70ms 错峰 / reduced-motion 退化) + ⌘C 行内浮标(三主题 token: ink 墨点底 / sky 徽章 12px 圆角且**无**云朵底图 / **浮标是遮罩不是让位**(文字零位移 + mask 渐隐 + 无 padding 过渡) / 2s 自动消失 / **无选中行时不复制不弹浮标也不吞键**) | 76/76 |
| `tgs-multiselect.mjs` | Shift 多选删除: ⇧点击勾选/取消 + ⇧↑↓ 区间(可扩可收) + ⌘⌫ 批量关闭(70ms 错峰、副本同行一起关、撤销条) + Esc 取消 + 单行删除不变 + 三主题底色走 token | 39/39 |
| `tgs-caret.mjs` | 滑行光标: 原生 caret 透明 / 细竖线 2px / 位置=插入点文本宽 / 位移 90ms 补间(中间帧存在非端点 x) / 打字不闪+停手 420ms 慢闪 / blur 隐藏 / 拼音组合交还原生 caret | 15/15 |
| `tgs-undo-expand.mjs` | 撤销删除(⌘Z)的展开动画: 行以 `.expanding` 从 0 高展开(340ms, 与收起同参) + 淡入 + 从右侧滑回 / 批量 70ms 错峰且 ≤420ms / 演完摘类 + 抹干净内联样式 / reduced-motion 不演 | 15/15 |
| `tgs-group-order.mjs` | 删除 / 撤销后**分组排序**: 删组内非最新一条不动组序 / 删整组后撤销回原位 / 删组内最新一条(组时间戳降级)后撤销回到删除前的名次 / 撤销的行回到组内原位 | 5/5 |
| `tgs-multiselect-order.mjs` | 跨分组多选关闭的排序: 剩下的组相对次序不变 / 撤销后每一行回到原位(整组清空也回原座) / 撤销的展开动画在恢复行上演 / 换激活标签不把组钉到第一位 / 记账本随撤销凭证跨 popup 恢复 | 19/19 |
| `tgs-dup-groups.mjs` | 同窗口同名组(异常态)的可见与可合: 两个同名组头都带「重名」徽章 + title 提示 / 跨窗口同名**不**标记且菜单无合并项 / 右键「合并同名分组」→ 标签并进第一组、空组消失、徽章消失、toast 回报 | 18/18 |
| `tgs-group-collapse-toggle.mjs` | 分组折叠/展开带动画: 点组头收起 → 行挂 .closing + height 过渡在跑 + 旧组头箭头当场转 / 收起完重绘(行 0、新头带 collapsed、邻组不受影响) / 再点展开 → 3 行挂 .expanding + 箭头从收起位转回 / 键盘 → 同一套动画 + 收起后焦点跳剩余行 + ← 对未收起组无操作 / 收起中反向再点 = 最终展开(状态先落地) / 减弱动态不演直接重绘 / **收起窗口内 navUnits 无幽灵行(↓ 落不到 .closing 上)** / **强行开+系统减弱: JS 动画照演(与 CSS 同口径)** / **未表态启动不写 localStorage 镜像(P0-1 回归守卫)** | 24/24 |
| `tgs-group-header-collapse.mjs` | 组里最后一个标签被删时分组头跟着行一起收: 单行删除清空组 → 头挂 `.closing` + 高度过渡 / 组内仍有其余行时头不动 / ⌘⌫ 跨组整组多选删除时对应组头跟着收 / 收起期间头留在 DOM 退场、演完重绘后消失 / 减弱动态直接重绘 | — |
| `tgs-undo-stack-banner.mjs` | 撤销条叠加: 连删 3 个只有**一条**撤销条(不再反复弹、不跳) + 角标 +3 递增(纯显示) + **展开箭头**(独立按钮, 展开转 180°; 文案主体也可点) / 展开列表(最近关的在上) / 单独撤销中间一条只恢复它(角标 -1、已撤的不在列表) / 单撤后列表自动收起、点文案也能重新展开 / 「撤销全部」恢复剩余 + 条目消失 | 15/15 |
| `tgs-close-settle.mjs` | 删除后光标落点的稳定性: 删空组 → 落下一分组首行后不再没操作自己下移一格(旧索引兜底病) / 组内连删两下停一拍 → 光标轨迹单调, 收尾不先回上一个/别的组再去下一个(ghost 类型失配 + 过期 pred 抢光标) / 组内删到边界(紧邻都在收) → 落本组最近活行, 不跳组 / 组头随行消失 / 未删空时原「后继→前驱」规则不变 | 10/10 |
| `tgs-archive-restore.mjs` | 归档「重新打开」的收场: 落点窗口 = 最后聚焦的普通窗口(独立窗口里不能用面板自己) / 回到分组窗口且弹窗不关 / 恢复的分组已展开 + 归档卡焚毁 / 先刷列表后收面板 | 12/12 |
| `tgs-archive-live.mjs` | 归档「重新打开」在**真实扩展环境**里(不 stub chrome.*): 面板窗口不失焦自关 / 恢复的标签真的进了同名原生组 / 归档卡焚毁 / 面板收起且列表里有恢复的分组 / **恢复期间失焦后把面板窗口提回前台**(`windows.update({focused:true})`) / 收场宽限期内 blur 不调 `window.close` | 12/12 |
| `tgs-archive-popup.mjs` | 弹窗模式的「重新打开」(真 popup, CDP 直连 Target): 弹窗在动作途中被关掉(模拟失焦自关)也**不半途而废** —— 标签建齐归组 / 归档卡焚毁 / worker 把弹窗**唤回来**(`action.openPopup`)且落在恢复的分组上(分组照样展开, 不被旧的收起记忆压回去) + 补「已重新打开」回报 / 弹窗活着时不许多开一个 | 15/15 |
| `tgs-ctx-tab-live.mjs` | 标签行右键菜单 + 「新建分组…」在真实扩展环境(不 stub `chrome.*`): 菜单结构/禁用态/焦点与关闭交互 / 建组隔离性(不拉入无关标签) / 同名静默并入、通配符、`tidy` 误合并与同 URL 副本语义 / 「移出分组」与 `manualTabIds` 保护 / 行菜单批量关闭与撤销、行菜单归档 | — |
| `tgs-ctx-group-live.mjs` | 分组头右键菜单在真实扩展环境(不 stub `chrome.*`): 跨窗口同名组实例隔离 / 编辑分组改名改色与同窗口撞名拒绝 / 解散分组退回未分组并进 `manualTabIds` / 同窗口重名组「合并同名分组」/ 组头归档 | — |
| `tgs-site-group.mjs` | 「按网站自动分组」纯函数单测 + 真实扩展 E2E: 三层优先级(自定义规则 > 按网站自动分组 > Others 兜底)、子域拆分根域推断与实时调和、组头右键拆分/合并 | — |
| `tgs-backup-manual.mjs` | 配置备份回归: 无 `downloads` 权限 / 旧键与旧 schema `backupState` 清理 / 一键 Blob 导出与白名单字段 / 折叠与视图不污染指纹 / 面板内拖放与粘贴恢复弹层、历史版本选择、恶意键过滤与重载 | — |
| `tgs-updater.mjs` | 设置面板「版本更新」专项: `compareVersions` 与 `buildUpdateCommands` / `#optAutoCheckUpdate` 持久化 / 形态 B(未连接本地桥)与形态 A(已连接本地桥)弹层切换、一键更新、磁盘 `diskReady` 检测、三主题适配与 Esc 守卫 | — |
| `tgs-group-jump.mjs` | 方案 A+C 分组快捷目录浮层与全部收起/展开: 入口显示条件(≥2 组)/ 左键独占展开并滚入视口 / 右键保留展开 / 全部收起与全部展开状态闭环 / 单分组渐进式隐藏 | — |
| `tgs-view-tabs-toggle.mjs` | 顶部主视图 Tab 显隐开关端到端: 开关持久化与 `Tab` 循环范围同步 / 隐藏当前视图自动回退 / 至少保留一个视图护栏 / 三主题隐藏态与备份 `tgs-enabled-views` 包含检查 | — |
| `tgs-wakeup-health.mjs` | MV3 SW 冷启性能、保活与弹窗抗阻塞: `alarms` 0.5min 保活闹钟 / `applyActionMode` 幂等 / `groupExistingTabs` 跳过已归组标签 / 120ms `get-snapshot` 超时直查渲染与首帧 0 阻塞探测 / `content.js` 重注入幂等与可见预热 | — |
| `tgs-p0-regression.mjs` | P0 关键回归集合（跨核心路径基线守卫） | — |
| `tgs-native-scripts.mjs` | 本机脚本与 Native Messaging 协议回归（`native-host.*` / `update.*` 契约与消息处理） | — |
