<h1 align="center">
  <img src="icons/icon128.png" width="84" alt="Tab Group Search"><br>
  Tab Group Search (Tidy)
</h1>

<p align="center">
  <b>搜索切换 · 自动分组 · 整组归档</b> — 一个弹窗管好几百个 Chrome 标签页<br>
  <sub>Manifest V3 · 原生 JS 零依赖 · 全量拼音离线检索 · Linear / Ink / Sky 三套主题</sub>
</p>

<p align="center">
  <a href="#-搜索与命令">搜索与命令</a> ·
  <a href="#-自动分组与子域拆分">自动分组</a> ·
  <a href="#-批量清理与归档">批量清理与归档</a> ·
  <a href="#-三套主题">三套主题</a> ·
  <a href="#-配置备份与版本更新">备份与更新</a> ·
  <a href="#-安装与一键更新">安装与更新</a> ·
  <a href="#-快捷键">快捷键</a>
</p>

<table align="center">
  <tr>
    <td align="center" width="50%">
      <img src="docs/media/shot-theme-linear.png" width="380" alt="Linear 浅色模式"><br>
      <sub><b>Linear 浅色</b> · 分组视图、重复份数角标、休眠降权与音浪提示</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/media/shot-hero-dark.png" width="380" alt="Linear 深色模式"><br>
      <sub><b>Linear 深色</b> · 跟随系统暗色，高对比选中态清晰可读</sub>
    </td>
  </tr>
</table>

---

## 🔍 搜索与命令

<p align="center">
  <img src="docs/media/demo-search.gif" width="760" alt="全量拼音秒搜与 Slash 命令演示">
</p>

- **分层匹配 & 全量拼音**：标题 > 拼音 > 组名 > 域名 > URL；内置 20,924 字离线码点表，输 `zhihu` / `dingdan` / 首字母直接命中，组名精确匹配自动置顶
- **Slash 命令模式**：`/b` 搜书签、`/h` 搜历史（同 URL 折叠）、`/r` 搜最近关闭快照；支持点击搜索框右侧图标一键切换
- **三视图自由显隐**：分组 / 最近使用 / 当前窗口（`Tab` 循环切换），可在「设置 → 功能」隐藏不常用视图
- **细节顺手**：重复标签自动折叠计数、休眠页 💤 收拢降权、输入法选字期间回车不误触、行内一键播控/静音/画中画

---

## 🗂 自动分组与子域拆分

<table align="center">
  <tr>
    <td align="center" width="46%">
      <img src="docs/media/shot-auto-group.png" width="360" alt="设置面板：三层自动分组与按子域拆分的根域">
    </td>
    <td valign="top" width="54%">
      <br>
      <b>三层分层路由，按优先级自动归位：</b>
      <br><br>
      <table>
        <tr>
          <th align="left">层级</th>
          <th align="left">规则与行为</th>
        </tr>
        <tr>
          <td><b>1. 自定义规则</b><br><sub>最高优先级</sub></td>
          <td>按域名与路径前缀归组（支持 <code>*.bilibili.com</code> 显式通配与 <code>github.com/user</code> 路径细分）；支持芯片编辑、搜索与 JSON 导入导出。</td>
        </tr>
        <tr>
          <td><b>2. 按网站自动分组</b><br><sub>可选开关</sub></td>
          <td>未命中规则时，同窗同一站点 ≥2 个标签自动成组（如 <code>mail/docs.google.com → google</code>）。<br><b>按子域拆分的根域</b>：填入公司域如 <code>sankuai.com</code> 后，<code>multica.sankuai.com → multica</code>、<code>x.awp.sankuai.com → awp</code>；支持自动推断预填及组头右键一键拆分/合并。</td>
        </tr>
        <tr>
          <td><b>3. Others 兜底</b></td>
          <td>未命中且未成组的散标签可选归入 <code>Others</code> 或保持独立。</td>
        </tr>
      </table>
      <br>
      <sub>还支持手动新建/改名/解散分组、拖拽跨组移动（拖出面板外新建窗口），且引擎不会破坏用户手动建的组。</sub>
    </td>
  </tr>
</table>

---

## 🖱 批量清理与归档

### 右键批量关闭 & 多选清理

<p align="center">
  <img src="docs/media/demo-batch-undo.gif" width="760" alt="右键批量关闭与撤销演示">
</p>

- **标签行 / 分组头右键**：关闭本组其余标签、关闭下方标签、关闭整组、编辑/解散分组，均带真实数量预告
- **多选 & 叠层撤销**：`⇧ 点击` / `⇧ ↑ ↓` 连续多选后 `⌘⌫` 批量关闭；6 秒内 `⌘Z` 整批原位救回（连分组还原），连续关闭自动叠加计数并支持逐条撤回

### 整组归档 & 随时还原

<p align="center">
  <img src="docs/media/demo-archive.gif" width="760" alt="整组归档收纳与一键还原演示">
</p>

- 暂时不用的项目分组可一键**整组归档**为轻量快照并关闭标签，收进「设置 → 已归档」释放内存；随时点「还原打开」按原组名原序重新加载

---

## 🎨 三套主题

<table align="center">
  <tr>
    <td align="center" width="33%">
      <img src="docs/media/shot-theme-linear.png" width="250" alt="Linear 极简现代主题"><br>
      <b>极简现代 (Linear)</b><br>
      <sub>冷灰阶梯 · 跟随明暗 · 五档强调色</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/media/shot-theme-ink.png" width="250" alt="Ink 水墨古风主题"><br>
      <b>水墨古风 (Ink)</b><br>
      <sub>宣纸肌理 · 朱印衬线 · 墨晕计数角标</sub>
    </td>
    <td align="center" width="33%">
      <img src="docs/media/shot-theme-sky.png" width="250" alt="Sky 蓝天颗粒主题"><br>
      <b>蓝天颗粒 (Sky)</b><br>
      <sub>天蓝溶解渐变 · 胶片颗粒 · 云缘分隔线</sub>
    </td>
  </tr>
</table>

---

## 💾 配置备份与版本更新

<table align="center">
  <tr>
    <td align="center" width="50%">
      <img src="docs/media/shot-settings-func.png" width="380" alt="设置功能页：配置备份与版本更新"><br>
      <sub><b>配置备份 & 版本更新</b> · 零权限一键导出 JSON、面板内拖拽恢复、新版蓝点提醒</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/media/shot-update-modal.png" width="380" alt="扩展内更新指引弹层"><br>
      <sub><b>更新扩展弹层</b> · 按系统一键复制更新 / 自动更新命令，跑完点「重载扩展」立即生效</sub>
    </td>
  </tr>
</table>

- **配置备份（纯本地）**：一键导出 `tab_group_rule_bak.json`（含分组规则、所有开关、子域拆分表、视图显隐与外观偏好），配置变动时亮琥珀小点提醒，无需任何云端账号与 `downloads` 权限
- **版本更新提醒**：开启「自动检查更新」后每天静默比对 GitHub 最新版本，有新版自动在「功能」Tab 亮蓝点，点开弹层即可复制更新脚本并一键热重载扩展

---

## 📦 安装与一键更新

> **为什么需要本地解压安装？**
> 暂未购买 Chrome Web Store 开发者账号上架商店，扩展通过 Chrome 开发者模式免费安装使用。**请解压到一个固定目录后不要移动**——Chrome 按目录路径计算扩展 ID，目录不变则后续覆盖更新不会丢失任何规则、设置或归档。

### 1. 首次安装

1. 克隆本仓库（推荐）或点击右上角 `Code → Download ZIP` 解压到固定目录（例如 `~/extensions/tab-group-search`）：
   ```bash
   git clone https://github.com/cheney12138/tab-group-control.git ~/extensions/tab-group-search
   ```
2. 打开 `chrome://extensions/`，开启右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择该固定目录
4. 打开 `chrome://extensions/shortcuts` 确认快捷键（默认 `⌘E` 唤起弹窗，`⌥Q` 返回上一标签）
5. **（推荐，仅需 1 次）安装本地助手**，解锁「弹窗内一键更新」与「备份原地追加历史不产生 `(1).json` 副本」：
   - macOS / Linux：`cd ~/extensions/tab-group-search && ./update.sh --install-bridge`
   - Windows (PowerShell)：`cd <扩展目录>; powershell -ExecutionPolicy Bypass -File .\update.ps1 -InstallBridge`
   - 也可以在安装后随时在扩展 **「设置 → 功能 → 配置备份 / 版本更新」** 里一键复制自动寻址命令执行（无需自己找目录）。

### 2. 弹窗内一键更新 & 命令行自动寻址更新

- **已安装本地助手（推荐）**：有新版本时弹窗右上角设置齿轮会自动亮提示点，点开 **「设置 → 功能 → 版本更新」** 直接点 **「一键更新」** 即可自动拉取覆盖并热重载生效，还能直接在弹窗内开关每 6 小时后台静默自动更新；同时导出配置备份会直接原地追加到 `~/Downloads/tab_group_rule_bak.json`（保留最近 50 条历史版本，恢复时可任选版本回滚）。
- **未装本地助手 / 命令行直接更新**（脚本自动扫描本机 Chrome / Edge / Arc / Brave 配置定位扩展目录，免手动找路径）：
  - **macOS / Linux**：
    ```bash
    # 任意目录一键自动寻址并原地更新
    curl -fsSL https://raw.githubusercontent.com/cheney12138/tab-group-control/main/update.sh | bash

    # 或在扩展目录内运行
    ./update.sh                  # 原地更新
    ./update.sh --install-bridge # 注册/更新本地助手（--uninstall-bridge 卸载）
    ./update.sh --auto           # 开启每 6 小时后台定时自动更新（--unauto 取消）
    ./update.sh --status         # 查看本地版本、自动更新与本地助手状态
    ```
  - **Windows (PowerShell)**：
    ```powershell
    # 任意目录一键自动寻址并安装本地助手
    & ([scriptblock]::Create((irm https://raw.githubusercontent.com/cheney12138/tab-group-control/main/update.ps1))) -InstallBridge

    # 或在扩展目录内运行
    powershell -ExecutionPolicy Bypass -File .\update.ps1
    powershell -ExecutionPolicy Bypass -File .\update.ps1 -Check           # 仅检查版本与 SHA
    powershell -ExecutionPolicy Bypass -File .\update.ps1 -Status          # 查看本地版本、自动更新与本地助手状态
    powershell -ExecutionPolicy Bypass -File .\update.ps1 -InstallBridge   # 注册/更新本地助手（-UninstallBridge 卸载）
    powershell -ExecutionPolicy Bypass -File .\update.ps1 -Auto            # 开启每 6 小时后台定时自动更新（-Unauto 取消）
    ```

---

## ⌨️ 快捷键

| 按键 | 作用 |
|---|---|
| `⌘E` | 打开弹窗（全局，可在 `chrome://extensions/shortcuts` 自定义） |
| `⌥Q` | 返回上一个标签（跨窗口 A/B 互跳） |
| `↑ ↓` / `← →` | 上下选择（跨分组，落到折叠组自动展开）；左右收起 / 展开当前分组 |
| `Tab` | 在已启用的视图间循环切换（分组 / 最近使用 / 当前窗口） |
| `Enter` / `⌘C` | 切换到选中标签 / 复制选中标签 URL |
| `⌘⌫` | 关闭选中项（重复标签逐份去重；多选时批量关闭；触发键可在设置修改） |
| `⇧ 点击` / `⇧ ↑ ↓` | 多选标签 |
| `⌘Z` | 撤销刚才的关闭（6 秒内连分组原位还原） |
| `⌘⇧K` | 清理 7 天未打开的陈旧标签（可撤销） |
| `Esc` | 分层退出：关弹层 → 关设置 → 退出多选 → 清空搜索 → 关闭弹窗 |

> Windows 下 `⌘` 对应 `Ctrl`，`⌥` 对应 `Alt`。

---

<details>
<summary><b>已知限制与技术栈</b></summary>

- **Chrome 原生「已保存的标签组」**：扩展 API 不可见，`tabGroups` 仅覆盖当前打开的分组
- **多音字**：取常用音（「重」按 `zhong` 收录），首字母与原文匹配兜底
- **自动折叠**：开启后切走标签会自动收起其他分组
- **技术栈**：原生 JavaScript (ES Modules) + DOM + CSS System Tokens（`docs/theming.md`），零构建、零框架、零运行时依赖，Manifest V3；所需权限：`tabs` / `tabGroups` / `sessions` / `favicon` / `bookmarks` / `history` / `storage` / `activeTab` / `scripting` / `nativeMessaging`（可选，用于本地助手一键更新与备份原地追加历史）/ `alarms`（MV3 Service Worker 定时保活）；已移除 `downloads` 权限
- **开发规范**：提交信息禁止出现 AI 助手署名尾注（见 `docs/adr/0008`，钩子位于 `git-hooks/`，换机运行 `./git-hooks/install.sh`）

</details>
